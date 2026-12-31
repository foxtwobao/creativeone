import { directorSummary } from "./director.js";
import { DIRECTOR_NODE, DOCUMENT_NODE, PANORAMA_NODE } from "../../../shared/director.js";
import { attachModelProfiles } from "../model-profiles.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { tool } from "ai";
import { db } from "../db.js";
import { findCanvasProject } from "../business.js";
import { acceptCanvasGeneration } from "../ai.js";
import { audioInputSchema } from "../audio.js";
import { HttpError } from "../http.js";
import { imageRequestCapabilityError, videoRequestCapabilityError } from "../model-capabilities.js";
import { readAssets, storedFileInfo } from "../storage.js";
import { canvasRequestBody } from "../../../shared/canvas-request.js";
import { parsePixelSize, parseAspectRatio } from "../../../shared/media-size.js";
import { videoTaskPath } from "../../../shared/video-tasks.js";
import { channelVideoConfig, channelVideoProfile } from "../../../shared/video-models.js";
import { channelImageConfig, channelImageProfile } from "../../../shared/image-models.js";
import { audioVoices, audioRequestBody } from "../../../shared/audio.js";
import { readAgentConfig,type AgentConfig } from "./config.js";
import { agentImageInputNotice, agentPhases } from "../../../shared/agent.js";
import { optionalToolParam, mediaParams, reasoningEffort, strictToolInput, videoToolParameterError, mediaModelAllowed, ToolParameterError } from "./schema.js";
export { ToolParameterError } from "./schema.js";
import { loadSkill, readSkillFile } from "./skill-store.js";
import { canvasToolSchemas, canvasToolDescriptions, executeCanvasTool } from "./canvas-edit.js";
import { creativeStateSchema, readCreativeState, saveCreativeState } from "./creative-state.js";
import { creationOnlySchemas, siteToolSchemas, siteToolDescriptions, executeSiteTool } from "./site-tools.js";
import { digest, sourceHash, setState, getNode, command, saveReceipt, finishStep, item, type Client, type Run } from "./state.js";
import type { Channel } from "../tokenone.js";

const ids = z.array(z.string().min(1)).min(1);
const nodeId=optionalToolParam(z.string().min(1)).describe("修改已有助手节点时传其实际 ID；先 read_nodes 读取当前节点，媒体配置和输出须一起读取。新建或复用时填 null。");
const copyMode=z.enum(["reuse","new_copy"]).default("reuse").describe("默认 reuse：复用相同内容与来源，无匹配时创建；传 nodeId 时原位修改。仅用户明确要求额外副本或多个版本时传 new_copy，不能同时传 nodeId。");
const textNodeFields={nodeId,copyMode,title:z.string(),sourceNodeIds:z.array(z.string())};
const textNodes=z.array(z.union([
    z.object({...textNodeFields,text:z.string().min(1).describe("此节点的完整正文；使用本结构时不传 shots。")}).strict(),
    z.object({...textNodeFields,shots:z.array(z.object({number:z.number().int().positive(),seconds:z.number().positive(),scene:z.string().min(1),camera:z.string(),sound:z.string(),materials:z.string()}).strict()).min(1).describe("此文本节点内的镜头数组；镜头字段仅放在 nodes[].shots[]，使用本结构时不传 text。")}).strict(),
])).min(1);
const textNodeHint='顶层只传 nodes 数组；每个节点内二选一：text（完整正文）或 shots（镜头数组）。number、seconds、scene、camera、sound、materials 只能放在 nodes[].shots[]。每个节点必须传 copyMode：通常用 reuse，仅用户明确要求额外副本或多个版本时用 new_copy。正文示例：{"nodes":[{"nodeId":null,"copyMode":"reuse","title":"正文","text":"完整正文","sourceNodeIds":[]}]}。分镜示例：{"nodes":[{"nodeId":null,"copyMode":"reuse","title":"镜头一","shots":[{"number":1,"seconds":3,"scene":"画面动作","camera":"固定镜头","sound":"环境声","materials":"所需素材"}],"sourceNodeIds":[]}]}。实际来源须填写已读取的真实节点 ID；修正仅处理未完成内容，不重复已成功节点。';
const mediaNodeFields={nodeId,copyMode,title:z.string(),model:z.string().min(1).describe("填写 get_model_capabilities 返回的 model 原值；不要使用 modelId"),prompt:z.string().min(1),sourceNodeIds:z.array(z.string()),referenceNodeIds:z.array(z.string())};
const preparedMediaNode=z.discriminatedUnion("kind",[
    z.object({...mediaNodeFields,kind:z.literal("image"),parameters:mediaParams.pick({size:true,quality:true,background:true})}).strict(),
    z.object({...mediaNodeFields,kind:z.literal("video"),parameters:mediaParams.pick({videoSize:true,vquality:true,seconds:true,videoMode:true,generateAudio:true,watermark:true,fastMode:true})}).strict(),
    z.object({...mediaNodeFields,kind:z.literal("audio"),parameters:z.object({audioInput:audioInputSchema}).strict()}).strict(),
]);
export const toolSchemas = {
    ...canvasToolSchemas,
    ...siteToolSchemas,
    create_primary_script_node:z.object({title:z.string().min(1),content:z.string().min(1),projectTitle:z.string().min(1),sourceNodeIds:z.array(z.string())}).strict(),
    create_attachment_nodes:z.object({attachmentNumbers:z.array(z.number().int().positive()).min(1)}).strict(),
    create_asset_nodes:z.object({assetIds:z.array(z.string().min(1)).min(1)}).strict(),
    set_agent_state:creativeStateSchema,read_agent_state:z.object({}).strict(),
    read_skill_file:z.object({skillId:z.string().min(1),path:z.string().min(1)}).strict(),
    load_skill:z.object({ name:z.string().min(1) }).strict(),
    read_canvas:z.object({}).strict(),
    canvas_export_snapshot:z.object({}).strict(),
    find_nodes:z.object({ query:optionalToolParam(z.string()), type:optionalToolParam(z.enum(["text","config","image","video","audio","group",DIRECTOR_NODE,PANORAMA_NODE,DOCUMENT_NODE])) }).strict(),
    read_nodes:z.object({ nodeIds:ids }).strict(),
    read_node_images:z.object({ nodeIds:ids }).strict(),
    get_model_capabilities:z.object({}).strict(),
    create_text_nodes:z.object({nodes:textNodes}).strict(),
    prepare_media_nodes:z.object({ nodes:z.array(preparedMediaNode).min(1) }).strict(),
    prepare_text_generation:z.object({nodes:z.array(z.object({...mediaNodeFields,parameters:mediaParams.pick({reasoningEffort:true})}).strict()).min(1)}).strict(),
    connect_nodes:z.object({ connections:z.array(z.object({ fromNodeId:z.string(), toNodeId:z.string() }).strict()).min(1) }).strict(),
    submit_generation:z.object({ nodeIds:ids }).strict(),
    read_task_results:z.object({ taskIds:z.array(z.uuid()).min(1) }).strict(),
    wait_for_tasks:z.object({ taskIds:z.array(z.uuid()).min(1) }).strict(),
    request_user_input:z.object({questions:z.array(z.object({id:z.string().min(1),question:z.string().min(1),options:optionalToolParam(z.array(z.object({label:z.string().min(1),description:optionalToolParam(z.string())}).strict()))}).strict()).min(1).refine(questions=>new Set(questions.map(question=>question.id)).size===questions.length,"问题 ID 不能重复")}).strict(),
};
const creationStateSchema=creativeStateSchema.omit({referenceNodeIds:true,approvedNodeIds:true});
export const toolInputSchema=(name:keyof typeof toolSchemas,creation:boolean)=>creation&&name==="set_agent_state"?creationStateSchema:toolSchemas[name];
const creationTools=new Set(["request_user_input","update_plan","get_model_capabilities","prompts_search","assets_list","assets_add",
    "workbench_image_get_config","workbench_video_get_config","workbench_image_generate","workbench_video_generate","workbench_audio_generate",
    "read_creation_images","wait_for_tasks","read_task_results","read_agent_state","set_agent_state"]);
export const toolAllowed=(name:string,creation:boolean)=>creation?creationTools.has(name):!Object.hasOwn(creationOnlySchemas,name);
const agentStateHint=`phase 必须使用固定阶段标识，不能自造或使用中文名称：${JSON.stringify(agentPhases)}。其他字段传 null 或省略表示保留已保存值；明确清空文字或节点列表时使用空字符串或空数组。创作备忘不授予生成权限，也不代表任务实际完成。`;
export const descriptions:Record<keyof typeof toolSchemas,string> = {
    ...siteToolDescriptions,
    create_primary_script_node:"新创作首次保存正式主剧本；固定主剧本尺寸，复用已有主剧本，不重复创建。空的未命名画布按 projectTitle 命名，已有自定义画布标题保留。已有主剧本修改走相应受控修改工具。",
    prepare_text_generation:"准备独立文本模型任务的配置和空文本输出，不是直接保存助手写好的正文。model 从 get_model_capabilities 中 generation=true 的文本模型选择，可与助手推理模型不同；prompt 必须包含完整任务和必要原文，来源连线不自动拼接正文。referenceNodeIds 仅允许真实图片，且目标文本模型须启用图片理解。每个节点必须传 copyMode：通常用 reuse，仅用户明确要求额外副本或多个版本时用 new_copy。可选 reasoningEffort 沿用画布文本参数。相同请求复用，未提交的助手配对可先读取后用 nodeId 修改；已有正文和已提交任务保留。随后 submit_generation 展示本批确认，wait_for_tasks 等待独立任务。",
    create_attachment_nodes:"按本次附件编号（从 1 开始）把上传图片、视频、音频或文本保存为真实画布节点；相同文件或正文复用，不发起媒体生成。",
    create_asset_nodes:"将账号素材库中的指定真实素材放到当前画布，先 assets_list 查询 ID；已有相同文件或正文复用，不调用模型生成。",
    canvas_export_snapshot:"读取当前画布的结构化布局快照，含节点位置、尺寸和连线；不是截图或已生成图片。",
    ...canvasToolDescriptions,set_agent_state:"保存创作阶段、已确认方案和真实节点引用；该备忘不代表生成授权或完成。",read_agent_state:"读取本会话已保存的创作阶段与备忘，不推断任务状态。",read_skill_file:"读取已加载 Skill 快照中的相对文本附属文件；不能读取服务器文件系统或执行内容。",
    load_skill:"加载内置创作规则及版本，不能执行外部代码。",read_canvas:"读取当前画布摘要及本次固定选区。",find_nodes:"按标题、正文关键词或类型查找节点摘要，不读取全画布原媒体。",read_nodes:"按实际 ID 读取当前节点正文、参数和文件信息，不读取图片画面。只传 nodeIds；需要看图时调用 read_node_images。节点 width/height 是画布尺寸，原图像素见 file.width/height。",read_node_images:"按实际 ID 读取节点信息和图片画面，只传确有视觉需求的 nodeIds，不读取其他节点图片。当前推理模型 imageInput=true 时使用；仅需正文或参数时使用 read_nodes。不支持识图时只返回节点信息并说明限制，不发送图片。",get_model_capabilities:"读取已配置模型的公开能力和价格摘要；文本模型 generation 表示可用于独立任务，imageInput 表示该目标模型能否接收图片，与助手推理模型分别判断。",create_text_nodes:"写用户要求保存的正文或分镜，不把方案说明、进度和总结另建节点。text 与 shots 二选一；修改助手已有普通文本先读取再传 nodeId，省略时相同内容和来源复用原节点；每个节点必须传 copyMode：通常用 reuse，明确要求额外副本时用 new_copy。",prepare_media_nodes:"准备配置与媒体输出，不生成媒体。先查找已有镜头；改提示词、画幅、时长时先 read_nodes 读取配置和输出，再传输出 nodeId 原位更新未提交的助手节点，不重建整组。已提交或有作品的节点不可覆盖；省略 nodeId 时相同内容与来源复用。每个节点必须传 copyMode：通常用 reuse，仅用户明确要求额外版本时用 new_copy。参数按 kind 分类：视频画幅用 videoSize，分辨率用 vquality，时长 seconds 为整数字符串；图片尺寸才用 size。先读取模型能力，不得为试探字段创建临时节点。",connect_nodes:"为真实直接生产依赖连线。",submit_generation:"请求生成已准备的文本、图片、视频或音频输出，服务端展示参数并等待用户确认，不能自行授权。已有文本任务只返回原任务，不重复计费；额外文本版本先按用户明确要求准备新输出。",read_task_results:"读取原任务真实状态和已保存作品，不重新生成。",wait_for_tasks:"持久保存本运行关联任务并暂停，由后台唤醒；不要轮询。",request_user_input:"保存必要问题并暂停，等待用户在原运行回复。",
};
descriptions.create_text_nodes+=` ${textNodeHint}`;
descriptions.set_agent_state+=` ${agentStateHint}`;
descriptions.request_user_input+=" 统一使用 questions 数组，单个问题也用数组；每项须有唯一 id、question，未提供选项时 options 填 null。";
const argumentHints:Record<string,string>={read_nodes:"只传 nodeIds 数组，不传 includeImages；读取图片画面请调用 read_node_images，同样只传 nodeIds。",read_node_images:"只传 nodeIds 数组，不传 includeImages；本工具直接请求读取图片画面，仍须满足当前模型的图片理解能力。",create_text_nodes:textNodeHint,prepare_text_generation:descriptions.prepare_text_generation,workbench_image_generate:siteToolDescriptions.workbench_image_generate,workbench_video_generate:siteToolDescriptions.workbench_video_generate,set_agent_state:agentStateHint,assets_add:siteToolDescriptions.assets_add,request_user_input:descriptions.request_user_input,prepare_media_nodes:"每个节点必须传 copyMode：通常用 reuse，仅用户明确要求额外版本时用 new_copy。按 kind 使用对应参数。视频使用 videoSize、vquality、seconds、videoMode、generateAudio、watermark；seconds 为整数字符串，不能用 2.5 秒。未设置或模型不支持的可选参数填 null；合法取值以模型能力为准。"};
const unknownFields=(issues:z.ZodIssue[])=>issues.reduce((count,issue)=>count+(issue.code === "unrecognized_keys" ? issue.keys.length : 0),0);
function toolIssues(issues:z.ZodIssue[],path:PropertyKey[]=[]):z.ZodIssue[] {
    return issues.flatMap(issue=>issue.code === "invalid_union" && issue.errors.length
        ? toolIssues([...issue.errors].sort((a,b)=>unknownFields(a)-unknownFields(b)||a.length-b.length)[0],[...path,...issue.path])
        : [{...issue,path:[...path,...issue.path]}]);
}
export function toolArgumentErrors(calls:Array<{toolCallId:string;toolName:string;input:unknown;argumentsError?:string}>,creation=false) {
    return calls.flatMap(call => {
        if(call.argumentsError)return [{callId:call.toolCallId,toolName:call.toolName,problems:[{field:"arguments",message:"不是合法的 JSON 对象，请检查字符串双引号、逗号和括号。"}],hint:call.argumentsError}];
        const schema=Object.hasOwn(toolSchemas,call.toolName) ? toolInputSchema(call.toolName as keyof typeof toolSchemas,creation) : undefined;
        const parsed=schema?.safeParse(call.input);
        if (parsed?.success) {
            if(call.toolName==="set_agent_state"){
                const problems=["referenceNodeIds","approvedNodeIds"].flatMap(field=>((parsed.data as any)[field]||[]).flatMap((id:string,index:number)=>
                    /^(image|video|audio):|^\/api\/files\//.test(id)?[{field:`${field}.${index}`,message:"请填写从画布读取的节点 ID，不要填写文件标识或素材地址。"}]:[]));
                if(problems.length)return [{callId:call.toolCallId,toolName:call.toolName,problems}];
            }
            return [];
        }
        const problems=parsed && !parsed.success ? toolIssues(parsed.error.issues).flatMap(issue => issue.code === "unrecognized_keys" ? issue.keys.map(key => ({field:[...issue.path,key].join("."),message:`工具不支持字段 ${key}`})) : [{field:issue.path.join("."),message:issue.code === "invalid_value" ? `只支持以下取值：${issue.values.map(String).join("、")}` : issue.code === "invalid_type" ? `应为${({boolean:"布尔值（true 或 false）",string:"字符串",number:"数字",array:"数组",object:"对象"} as Record<string,string>)[issue.expected] || issue.expected}，请按工具定义填写` : issue.message}]) : [{field:"tool",message:"工具未登记"}];
        const hint=creation && call.toolName==="set_agent_state" ? "创作对话没有画布节点，请省略 referenceNodeIds 和 approvedNodeIds。参考图 URL 填入生成工具的 references，任务 ID 只用于查询或等待任务。"
            : call.toolName==="request_user_input" ? 'options 使用对象数组，例如 [{"label":"继续","description":null}]，没有选项填 null。'
            : call.toolName==="create_attachment_nodes" ? "只传 attachmentNumbers 数组，序号从 1 开始。" : argumentHints[call.toolName];
        return [{callId:call.toolCallId,toolName:call.toolName,problems,...(hint ? {hint} : {})}];
    });
}
export async function recordToolArgumentFailure(client:Client,run:Run,step:any,errors=toolArgumentErrors(step.decision.calls)) {
    for(const call of step.decision.calls)if(!(await client.query("SELECT 1 FROM agent_tool_receipts WHERE run_id=$1 AND call_id=$2",[run.id,call.toolCallId])).rowCount)
        await saveReceipt(client,run,{...call,input:call.input??null},{error:"AGENT_INVALID_TOOL_ARGUMENTS",message:"本次决定未执行，请依据工具 schema 修正；不要重复之前已成功的节点。",details:errors.find(error=>error.callId===call.toolCallId)||{message:errors.length ? "同一决定含无效参数，当前调用也未执行，请重新规划。" : "工具定义已更新，原决定仍未执行；请按当前定义重新规划，不重做已成功内容。"}});
    await finishStep(client,run,step);
}
export const agentTools = Object.fromEntries(Object.entries(toolSchemas).filter(([name])=>toolAllowed(name,false)).map(([name,inputSchema]) => {
    return [name,tool({description:descriptions[name as keyof typeof descriptions],inputSchema:strictToolInput(inputSchema),strict:true})];
}));
export const publicNode = (node:any, full=false) => ({ id:node.entityId || node.id,type:node.type,title:node.title,...(full ? { position:node.position,width:node.width,height:node.height,groupId:node.metadata?.groupId,status:node.metadata?.status,taskId:node.metadata?.generationTaskId,content:node.metadata?.content,prompt:node.metadata?.prompt,parameters:publicParameters(node),file:node.metadata?.storageKey ? { url:node.metadata.content,storageKey:node.metadata.storageKey,mimeType:node.metadata.mimeType,width:node.metadata.naturalWidth,height:node.metadata.naturalHeight } : undefined } : {}) });
export const publicParameters = (node:any) => ({ ...Object.fromEntries(Object.keys(mediaParams.shape).filter(key => node.metadata?.[key] !== undefined).map(key => [key,node.metadata[key]])),model:node.metadata?.model?.split("::").slice(1).join("::") });
export async function assertSources(run:Run,project:any) {
    for (const [id,hash] of Object.entries(run.sources)) if (sourceHash(getNode(project,id)) !== hash) throw new HttpError(409,"AGENT_SOURCE_CHANGED");
}
// Refresh only at a planning checkpoint: pending old effects are receipted as skipped.
export async function refreshSources(client:Client,run:Run,project:any,force=false,text="") {
    const current=Object.keys(run.sources).flatMap(id=>{const node=project.nodes.find((node:any)=>node.id===id||node.entityId===id);return node?[node]:[];});
    const removed=Object.keys(run.sources).filter(id=>!project.nodes.some((node:any)=>node.id===id||node.entityId===id));
    const changed=current.filter((node:any)=>sourceHash(node)!==run.sources[node.id]).map((node:any)=>node.id);
    if(!force&&!removed.length&&!changed.length)return false;
    const step=(await client.query("SELECT * FROM agent_steps WHERE run_id=$1 AND status='decided' AND kind='decision' ORDER BY step DESC LIMIT 1",[run.id])).rows[0];
    if(step){
        for(const call of step.decision.calls)if(!(await client.query("SELECT 1 FROM agent_tool_receipts WHERE run_id=$1 AND call_id=$2",[run.id,call.toolCallId])).rowCount)await saveReceipt(client,run,call,{error:"AGENT_SOURCE_CHANGED",message:"画布已更新，此项旧决定未执行；将基于当前画布重新规划。"});
        await finishStep(client,run,step);
    }
    const sources=Object.fromEntries(current.map((node:any)=>[node.id,sourceHash(node)]));
    const data={sources:current.map((node:any)=>publicNode(node,true)),removedNodeIds:removed,nodes:project.nodes.map((node:any)=>publicNode(node)),connections:project.connections.map((edge:any)=>({fromNodeId:publicNode(getNode(project,edge.fromNodeId)).id,toNodeId:publicNode(getNode(project,edge.toNodeId)).id}))};
    await client.query("UPDATE agent_steps SET request=jsonb_set(request,'{retry,pending}','false') WHERE run_id=$1 AND request#>>'{retry,pending}'='true'",[run.id]);
    await client.query("UPDATE agent_runs SET sources=$2,revision=$3,generation_revision=$4,wait=NULL WHERE id=$1",[run.id,JSON.stringify(sources),project.content_revision,project.generation_revision]);
    run.sources=sources;run.revision=project.content_revision;run.generation_revision=project.generation_revision;run.wait=null;
    await item(client,run,"system",`画布更新已同步，将基于当前内容继续规划；已有成果保留，生成和受控修改仍需确认。${text}`,{kind:"source_refresh",changedNodeIds:changed,removedNodeIds:removed,canvas:data});
    return true;
}
async function rememberSources(client:Client,run:Run,project:any,nodes:any[]) {
    const sources = { ...run.sources,...Object.fromEntries(nodes.map(node => [node.id,sourceHash(node)])) };
    await client.query("UPDATE agent_runs SET sources=$2 WHERE id=$1",[run.id,JSON.stringify(sources)]);
    run.sources=sources;
}
async function modelChannel(client:Client,kind:string,model:string):Promise<Channel> {
    const channel = (await attachModelProfiles((await client.query("SELECT * FROM channels WHERE capability=$1 AND enabled AND models ? $2",[kind,model])).rows, client))[0];
    if (!channel || kind === "image" && !channel.image_types?.[model] || kind === "audio" && !channel.audio_types?.[model]) throw new HttpError(400,"MODEL_NOT_ALLOWED");
    return channel;
}
const textGenerationModel=(run:Run,model:string,agentConfig:AgentConfig)=>{
    const saved=run.model_config.limits.verifiedModels.find((entry:{model:string;imageInput:boolean})=>entry.model===model),current=agentConfig?.verifiedModels.find(entry=>entry.model===model);
    return saved&&current ? {imageInput:saved.imageInput&&current.imageInput} : undefined;
};
export async function generationModels(client:Client,run:Run,config:AgentConfig){
    const models:Record<string,string[]>={image:[],video:[],audio:[],text:[]};
    const channels=await client.query("SELECT capability,models,model_capabilities FROM channels WHERE enabled ORDER BY capability,id");
    for(const {capability,models:names,model_capabilities} of channels.rows)for(const model of names){
        if(!model_capabilities[model]?.agentEnabled || !models[capability])continue;
        if(capability==="text" ? !textGenerationModel(run,model,config) : !mediaModelAllowed(run,config,model))continue;
        if(!models[capability].includes(model))models[capability].push(model);
    }
    return models;
}
async function referenceFiles(client:Client,userId:string,nodes:any[]) {
    const refs = { images:[] as string[],videos:[] as string[],audios:[] as string[] };
    for (const node of nodes) {
        if (node.metadata?.status === "loading" || !node.metadata?.storageKey || !node.metadata?.content) throw new HttpError(409,"CANVAS_REFERENCE_NOT_READY");
        const file = await storedFileInfo(userId,node.metadata.content,client);
        const target = file.mimeType.startsWith("image/") ? refs.images : file.mimeType.startsWith("video/") ? refs.videos : file.mimeType.startsWith("audio/") ? refs.audios : undefined;
        if (!target) throw new HttpError(400,"INVALID_FILE_REFERENCE");
        target.push(node.metadata.content);
    }
    return refs;
}
export async function mediaManifest(client:Client,run:Run,nodeIds:string[]) {
    const currentConfig=await readAgentConfig(client);if(!currentConfig.enabled)throw new HttpError(503,"AGENT_DISABLED");
    const project = await findCanvasProject(run.user_id,run.project_id,client,true);
    await assertSources(run,project);
    if (new Set(nodeIds).size !== nodeIds.length || nodeIds.length > run.model_config.limits.mediaBatch) throw new HttpError(400,"AGENT_BATCH_LIMIT");
    const nodes = [];
    for (const id of nodeIds) {
        const node=getNode(project,id);
        if (!["text","image","video","audio"].includes(node.type) || !node.metadata?.prompt?.trim()) throw new HttpError(400,"MODEL_CAPABILITY_INVALID");
        const [channelId,...parts]=(node.metadata.model || "").split("::"),model=parts.join("::");
        const channel=await modelChannel(client,node.type,model);
        if (channel.id !== channelId) throw new HttpError(409,"CANVAS_GENERATION_CHANGED");
        const upstream = project.connections.filter((edge:any) => edge.toNodeId === node.id).map((edge:any) => getNode(project,edge.fromNodeId));
        let taskId:string|undefined;
        if(node.type === "text"){
            const modelConfig=textGenerationModel(run,model,currentConfig);
            if(!modelConfig)throw new HttpError(400,"AGENT_MODEL_UNAVAILABLE");
            if(node.metadata.generationMode!=="text" || node.metadata.texts?.length || !node.metadata.generationTaskId && (node.metadata.content || node.metadata.generationId))throw new ToolParameterError("已有正文或生成结果不能覆盖；请按用户明确的新版本要求准备独立文本输出。","AGENT_NODE_NOT_EDITABLE");
            for(const url of node.metadata.references || [])if(!modelConfig.imageInput || !(await storedFileInfo(run.user_id,url,client)).mimeType.startsWith("image/"))throw new ToolParameterError("目标文本模型未启用图片理解，或引用不是图片；本次未提交生成。");
            if(node.metadata.generationTaskId){
                const previous=(await client.query("SELECT id,request FROM generation_tasks WHERE id=$1 AND user_id=$2 AND canvas_project_id=$3 AND canvas_node_id=$4 AND canvas_output_id IS NULL AND capability='text' AND channel_id=$5 AND model=$6",[node.metadata.generationTaskId,run.user_id,run.project_id,node.entityId || node.id,channel.id,model])).rows[0];
                const {user_prompt,canvas_source,canvas_submission,...body}=previous?.request || {};
                if(!previous || !isDeepStrictEqual(body,canvasRequestBody(model,"text",undefined as any,node.metadata,{images:node.metadata.references || [],videos:[],audios:[]})))throw new ToolParameterError("文本任务已提交，不能修改请求后覆盖；需要新版本时请准备新输出。","AGENT_NODE_NOT_EDITABLE");
                taskId=previous.id;
            }
            upstream.push(...project.connections.filter((edge:any)=>upstream.some((source:any)=>source.id===edge.toNodeId)).map((edge:any)=>getNode(project,edge.fromNodeId)));
        }
        // Include all actual graph inputs and account file metadata in the grant fingerprint.
        const files=[];
        for (const reference of node.metadata.references || []) files.push(await storedFileInfo(run.user_id,reference,client));
        nodes.push({ id:node.entityId || node.id,title:node.title,kind:node.type,prompt:node.metadata.prompt,parameters:publicParameters(node),references:node.metadata.references || [],referenceMedia:files.map(file=>({url:file.url,mimeType:file.mimeType,durationMs:file.durationMs})),...(taskId?{taskId}:{}),sources:upstream.map((source:any) => publicNode(source)),fingerprint:digest({node,upstream,files,connections:project.connections.filter((edge:any) => edge.toNodeId === node.id)}) });
    }
    return { nodes,hash:digest(nodes.map(({referenceMedia,...node})=>node)) };
}
export async function taskResults(client:Client,userId:string,taskIds:string[]) {
    const rows=(await client.query("SELECT id,status,result,error FROM generation_tasks WHERE user_id=$1 AND id=ANY($2::uuid[])",[userId,taskIds.map(id => z.uuid().parse(id))])).rows;
    if (rows.length !== new Set(taskIds).size) throw new HttpError(404,"TASK_NOT_FOUND");
    return rows.map(row => ({ id:row.id,status:row.status,error:row.error,result:row.result ? {
        text:row.result.text,
        files:[row.result.file,...row.result.data?.map((item:any) => item.file) || [],...row.result.audios?.map((item:any) => item.file) || []].filter(Boolean),
    } : null }));
}
export async function associatedTasks(client:Client,run:Run) {
    const receipts=(await client.query("SELECT result FROM agent_tool_receipts WHERE run_id=$1 AND name IN ('submit_generation','workbench_image_generate','workbench_video_generate','workbench_audio_generate')",[run.id])).rows;
    return receipts.flatMap(row => row.result.taskIds || []).filter((id:string) => !run.excluded_tasks.includes(id)) as string[];
}

export async function executeTool(client:Client,run:Run,call:any,external:{ groupId?:string; pricing?:unknown }={}):Promise<any> {
    const currentConfig=await readAgentConfig(client);if(!currentConfig.enabled)throw new HttpError(503,"AGENT_DISABLED");
    const name=call.toolName as keyof typeof toolSchemas;
    if (!Object.hasOwn(toolSchemas,name) || !toolAllowed(name,!!run.model_config.creationSessionId)) throw new HttpError(400,"AGENT_INVALID_TOOL");
    const input:any=toolInputSchema(name,!!run.model_config.creationSessionId).parse(call.input);
    const limits=run.model_config.limits;
    const project=await findCanvasProject(run.user_id,run.project_id,client,true);
    await assertSources(run,project);
    if (name === "load_skill") {
        const snapshot=Object.hasOwn(run.skills,input.name) ? run.skills[input.name] : await loadSkill(client,run.user_id,input.name);
        run.skills={...run.skills,[input.name]:snapshot};
        await client.query("UPDATE agent_runs SET skills=$2 WHERE id=$1",[run.id,JSON.stringify(run.skills)]);
        const {files,...root}=snapshot;return {...root,filePaths:Object.keys(files || {})};
    }
    if (Object.hasOwn(canvasToolSchemas,name)) return executeCanvasTool(client,run,call);
    if (Object.hasOwn(siteToolSchemas,name)) return executeSiteTool(client,run,call,external);
    if (name === "create_primary_script_node") {
        const existing=project.nodes.find((node:any)=>node.type === "text" && node.metadata?.primaryScript);
        if(existing)return {nodes:[publicNode(existing)],reusedNodeIds:[publicNode(existing).id],createdNodeIds:[]};
        const result=await executeTool(client,run,{...call,toolName:"create_text_nodes",input:{nodes:[{title:input.title,text:input.content,sourceNodeIds:input.sourceNodeIds}]}});
        const current=await findCanvasProject(run.user_id,run.project_id,client),node=getNode(current,result.nodes[0].id);
        const saved=await command(client,run,`${call.toolCallId}:primary`,[{type:"put_node",node:{...node,width:550,height:600,metadata:{...node.metadata,primaryScript:true}}}],!project.nodes.length && project.title === "未命名画布" ? {title:input.projectTitle} : {});
        const final=getNode(saved,node.id);await rememberSources(client,run,saved,[final]);
        return {...result,nodes:[publicNode(final)],primaryScriptNodeId:publicNode(final).id,projectTitle:saved.title};
    }
    if (name === "create_attachment_nodes" || name === "create_asset_nodes") {
        const assets=name === "create_asset_nodes" ? await readAssets(run.user_id,client) : [];
        const attachments=name === "create_asset_nodes" ? input.assetIds.map((id:string)=>{const asset=assets.find(asset=>asset.id===id);if(!asset)throw new HttpError(404,"ASSET_NOT_FOUND");return asset.kind === "text" ? {kind:asset.kind,title:asset.title,text:asset.data.content} : {kind:asset.kind,title:asset.title,url:asset.kind === "image" ? asset.data.dataUrl : asset.data.url};}) : [...(run.input.attachments || []),...(run.model_config.creationFiles || [])];
        if(name === "create_asset_nodes")input.attachmentNumbers=attachments.map((_:any,index:number)=>index+1);
        const numbers=[...new Set<number>(input.attachmentNumbers)];if(numbers.length>limits.nodeBatch)throw new HttpError(400,"AGENT_BATCH_LIMIT");
        const results:any[]=[],edits:any[]=[],reused:string[]=[];
        const x=Math.max(0,...project.nodes.map((node:any)=>node.position.x+node.width))+80;
        for(const number of numbers){
            const file=attachments?.[number-1];if(!file)throw new HttpError(400,"INVALID_FILE_REFERENCE");
            const metadata=file.kind === "text" ? {content:file.text} : await storedFileInfo(run.user_id,file.url,client);
            const previous=[...project.nodes,...results].find((node:any)=>node.type === file.kind && (file.kind === "text" ? node.metadata?.content===file.text : node.metadata?.storageKey===(metadata as any).storageKey));
            if(previous){results.push(previous);reused.push(previous.id);continue;}
            const ratio=(metadata as any).width && (metadata as any).height ? (metadata as any).width/(metadata as any).height : 1;
            const node={id:randomUUID(),type:file.kind,title:file.title,position:{x,y:results.length*340},width:360,height:file.kind === "image" ? 360/ratio : 260,metadata:file.kind === "text" ? metadata : {content:(metadata as any).url,storageKey:(metadata as any).storageKey,naturalWidth:(metadata as any).width,naturalHeight:(metadata as any).height,bytes:(metadata as any).bytes,mimeType:(metadata as any).mimeType,durationMs:(metadata as any).durationMs,status:"success"}};
            edits.push({type:"put_node",node});results.push(node);
        }
        const saved=edits.length ? await command(client,run,call.toolCallId,edits) : project,nodes=results.map(node=>getNode(saved,node.id));await rememberSources(client,run,saved,nodes);
        return {nodes:nodes.map(node=>publicNode(node)),createdNodeIds:nodes.filter(node=>!reused.includes(node.id)).map(node=>publicNode(node).id),reusedNodeIds:nodes.filter(node=>reused.includes(node.id)).map(node=>publicNode(node).id)};
    }
    if (name === "read_skill_file") return readSkillFile(run,input.skillId,input.path);
    if (name === "read_agent_state") return await readCreativeState(client,run.thread_id) ?? {state:null};
    if (name === "set_agent_state") return saveCreativeState(client,run,input);
    if (name === "read_canvas" || name === "canvas_export_snapshot") return { title:project.title,viewport:project.viewport,agentCapabilities:{model:run.model_config.model,imageInput:Boolean(run.model_config.imageInput)},selectedNodeIds:run.input.selectedNodeIds,nodes:project.nodes.map((node:any) => ({...publicNode(node),position:node.position,width:node.width,height:node.height})),connections:project.connections.map((edge:any) => ({id:edge.entityId || edge.id,fromNodeId:publicNode(getNode(project,edge.fromNodeId)).id,toNodeId:publicNode(getNode(project,edge.toNodeId)).id})) };
    if (name === "find_nodes") return {nodes:project.nodes.filter((node:any) => (!input.type || node.type === input.type) && (!input.query || `${node.title}\n${node.metadata?.content || ""}\n${node.metadata?.prompt || ""}`.includes(input.query))).map((node:any) => publicNode(node))};
    if (name === "read_nodes" || name === "read_node_images") {
        const nodes=input.nodeIds.map((id:string) => getNode(project,id));
        const supported=Boolean(run.model_config.imageInput),requested=name === "read_node_images";
        await rememberSources(client,run,project,nodes.filter((node:any) => node.metadata?.status !== "loading"));
        const images=[];
        if (requested && supported) for (const node of nodes.filter((node:any) => node.type === "image" && node.metadata?.storageKey)) images.push((await storedFileInfo(run.user_id,node.metadata.content,client)).url);
        return { nodes:nodes.map((node:any) => ({...publicNode(node,true),...node.type === DIRECTOR_NODE ? {director:directorSummary(node)} : {},groupId:node.metadata?.groupId ? publicNode(getNode(project,node.metadata.groupId)).id : undefined})),images,vision:{supported,requested,provided:images.length},...requested && !supported ? {notice:agentImageInputNotice} : {} };
    }
    if (name === "get_model_capabilities") {
        const channels=await attachModelProfiles((await client.query("SELECT * FROM channels WHERE enabled")).rows, client);
        return { models:channels.flatMap(channel => channel.models.filter((model:string)=>channel.capability === "text" || mediaModelAllowed(run,currentConfig,model)).map((model:string) => {
            let capabilities:unknown,parameters:unknown;
            if (channel.capability === "text") {const target=textGenerationModel(run,model,currentConfig);capabilities={generation:Boolean(target),imageInput:Boolean(target?.imageInput)};parameters={reasoningEffort:reasoningEffort.options};}
            if (channel.capability === "image" && channel.image_types[model]) {const {family,...profile}=channelImageProfile(channel,model);capabilities=profile;}
            if (channel.capability === "video") { const {family,...profile}=channelVideoProfile(channel, model); capabilities=profile;parameters={videoSize:profile.ratios,vquality:profile.resolutions,...profile.durationConfigurable?{seconds:{...profile.duration,integer:true,valueType:"string"}}:{},videoMode:profile.modes,...profile.audioOptions?{generateAudio:["true","false"],watermark:["true","false"]}:{},...profile.fastModeOptions ? {fastMode:profile.fastModeOptions.filter(Boolean)} : {}}; }
            if (channel.capability === "audio" && channel.audio_types[model]) capabilities={modes:channel.audio_types[model] === "gemini-tts" ? ["single","duo"] : ["song","instrumental"],voices:channel.audio_types[model] === "gemini-tts" ? audioVoices : []};
            return {model,capability:channel.capability,description:channel.model_descriptions[model] || "",capabilities,parameters};
        })),limits:{nodeBatch:limits.nodeBatch,mediaBatch:limits.mediaBatch},pricing:external.pricing || {note:"公开价格暂不可用，实际金额以账单为准"} };
    }
    if (name === "create_text_nodes" || name === "prepare_media_nodes" || name === "prepare_text_generation") {
        if (input.nodes.length * (name === "create_text_nodes" ? 1 : 2) > limits.nodeBatch) throw new HttpError(400,"AGENT_BATCH_LIMIT");
        const owned=new Set((await client.query("SELECT DISTINCT node->>'id' AS id FROM agent_tool_receipts a JOIN agent_runs r ON r.id=a.run_id JOIN agent_threads t ON t.id=r.thread_id CROSS JOIN LATERAL jsonb_array_elements(a.result->'nodes') node WHERE t.project_id=$1 AND r.user_id=$2 AND a.name=ANY($3::text[]) AND node->>'id'=ANY($4::text[])",[run.project_id,run.user_id,["create_text_nodes","prepare_media_nodes","prepare_text_generation","create_primary_script_node"],project.nodes.map((node:any) => node.entityId || node.id)])).rows.map(row => row.id));
        const results:any[]=[],edits:any[]=[],updated:any[]=[],reused:any[]=[],created:any[]=[];
        const incoming=(node:any) => project.connections.filter((edge:any) => edge.toNodeId === node.id);
        const sameSources=(node:any,sources:any[]) => isDeepStrictEqual(incoming(node).map((edge:any) => edge.fromNodeId).sort(),[...new Set(sources.map(source => source.id))].sort());
        const pair=(target:any,kind:string) => {
            const config=target.type === "config" ? target : incoming(target).length === 1 ? project.nodes.find((node:any) => node.id === incoming(target)[0].fromNodeId) : undefined;
            const outputs=config ? project.connections.filter((edge:any) => edge.fromNodeId === config.id).map((edge:any) => getNode(project,edge.toNodeId)) : [];
            return config?.type === "config" && config.metadata?.generationMode === kind && outputs.length === 1 && outputs[0].type === kind && incoming(outputs[0]).length === 1 ? [config,outputs[0]] : undefined;
        };
        const editable=async (nodes:any[]) => {
            if (nodes.some(node => !owned.has(node.entityId || node.id))) throw new ToolParameterError("只能修改助手创建的节点，原始剧本或其他节点保留。","AGENT_NODE_NOT_EDITABLE");
            if (nodes.some(node => run.sources[node.id] !== sourceHash(node))) throw new ToolParameterError("请先用 read_nodes 读取要修改的当前节点；媒体配置与输出都须读取。本次没有新建副本。","AGENT_NODE_NOT_EDITABLE");
            if (nodes.some(node => {const m=node.metadata || {};return m.generationId || m.generationTaskId || m.storageKey || ["loading","success"].includes(m.status) || m.images?.length || m.texts?.length || node.type !== "text" && m.content;}) || (await client.query("SELECT 1 FROM generation_tasks WHERE user_id=$1 AND canvas_project_id=$2 AND canvas_node_id=ANY($3::text[]) LIMIT 1",[run.user_id,run.project_id,nodes.map(node => node.entityId || node.id)])).rowCount) throw new ToolParameterError("节点已提交生成或已有作品，不能原位覆盖；请保留结果，按用户明确的新版本要求另行准备。","AGENT_NODE_NOT_EDITABLE");
        };
        const write=(nodes:any[],sources:any[],target:any) => {
            if (sources.some(source => nodes.some(node => node.id === source.id))) throw new ToolParameterError("节点不能以自身或其配对节点作为来源。","AGENT_NODE_NOT_EDITABLE");
            for (const node of nodes) {
                if (edits.some(edit => edit.type === "put_node" && edit.node.id === node.id)) throw new ToolParameterError("同一批中不能重复修改同一节点。","AGENT_NODE_NOT_EDITABLE");
                edits.push({type:"put_node",node});
                project.nodes=project.nodes.filter((current:any) => current.id !== node.id).concat(node);
                owned.add(node.entityId || node.id);
            }
            const wanted=[...new Set(sources.map(source => source.id))];
            for (const edge of incoming(target)) if (!wanted.includes(edge.fromNodeId)) {edits.push({type:"delete_connection",id:edge.id});project.connections=project.connections.filter((current:any) => current.id !== edge.id);}
            for (const id of wanted) if (!incoming(target).some((edge:any) => edge.fromNodeId === id)) {
                const connection={id:randomUUID(),fromNodeId:id,toNodeId:target.id};edits.push({type:"put_connection",connection});project.connections.push(connection);
            }
        };
        const x=Math.max(0,...project.nodes.map((node:any) => node.position.x+node.width))+80;
        for (const [index,spec] of (name === "prepare_text_generation" ? input.nodes.map((node:any)=>({...node,kind:"text"})) : input.nodes).entries()) {
            if (spec.nodeId && spec.copyMode === "new_copy") throw new ToolParameterError("nodeId 原位修改与 copyMode=new_copy 不能同时使用。","AGENT_NODE_NOT_EDITABLE");
            const sources=spec.sourceNodeIds.map((id:string) => getNode(project,id));
            const text=spec.text || spec.shots?.map((shot:any) => `镜头 ${shot.number} · ${shot.seconds} 秒\n画面：${shot.scene}\n镜头：${shot.camera}\n声音：${shot.sound}\n素材：${shot.materials}`).join("\n\n");
            const base={id:randomUUID(),type:"text",title:spec.title,position:{x,y:index*340},width:360,height:260,metadata:{content:text}};
            if (name === "create_text_nodes") {
                const existing=spec.nodeId ? getNode(project,spec.nodeId) : spec.copyMode === "new_copy" ? undefined : project.nodes.find((node:any) => owned.has(node.entityId || node.id) && node.type === "text" && node.metadata?.content === text && sameSources(node,sources));
                if (existing && !spec.nodeId) {results.push(existing);reused.push(existing);continue;}
                const conflict=!spec.nodeId && spec.copyMode === "reuse" && project.nodes.find((node:any) => owned.has(node.entityId || node.id) && node.type === "text" && node.title === spec.title && sameSources(node,sources));
                if (conflict) throw new ToolParameterError(`已有同名同来源文本 ${publicNode(conflict).id}，请先读取并传 nodeId 修改；用户明确要额外版本时才用 copyMode=new_copy。`,"AGENT_NODE_EXISTS");
                if (existing) {if (existing.type !== "text") throw new ToolParameterError("nodeId 必须指向普通文本节点。","AGENT_NODE_NOT_EDITABLE");await editable([existing]);}
                const node=existing ? {...existing,title:spec.title,metadata:{...existing.metadata,content:text}} : base;
                write([node],sources,node);results.push(node);(existing ? updated : created).push(node);continue;
            }
            if(spec.kind !== "text" && !mediaModelAllowed(run,currentConfig,spec.model))throw new HttpError(400,"AGENT_MODEL_UNAVAILABLE");
            const channel=await modelChannel(client,spec.kind,spec.model);
            const referenceNodes=spec.referenceNodeIds.map((id:string) => getNode(project,id));
            const refs=await referenceFiles(client,run.user_id,referenceNodes);
            if(spec.kind === "text"){
                const target=textGenerationModel(run,spec.model,currentConfig);
                if(!target)throw new HttpError(400,"AGENT_MODEL_UNAVAILABLE");
                if(refs.videos.length || refs.audios.length || refs.images.length && !target.imageInput)throw new ToolParameterError("独立文本任务只接收图片参考，且目标文本模型须启用图片理解；本次未创建节点。");
            }
            if (spec.kind === "audio" && referenceNodes.length) throw new HttpError(400,"MODEL_CAPABILITY_INVALID");
            const metadata={...spec.parameters,prompt:spec.prompt,composerContent:spec.prompt,generationMode:spec.kind,model:`${channel.id}::${spec.model}`,references:[...refs.images,...refs.videos,...refs.audios],status:"idle"};
            const family=spec.kind === "text" ? undefined : spec.kind === "image" ? channel.image_types![spec.model] : spec.kind === "video" ? channelVideoProfile(channel, spec.model).family : channel.audio_types![spec.model];
            const parameterError=spec.kind === "video" ? videoToolParameterError(channelVideoProfile(channel,spec.model),spec.parameters) : "";
            if(parameterError)throw new ToolParameterError(parameterError);
            let request:ReturnType<typeof canvasRequestBody>;
            try {request=canvasRequestBody(spec.model,spec.kind,family as any,metadata as any,refs,"","",spec.kind === "video" ? channelVideoConfig(channel,spec.model) : undefined,spec.kind === "image" ? channelImageConfig(channel,spec.model) : undefined);} catch (error) {throw new ToolParameterError(error instanceof Error ? error.message : "媒体参数不完整");}
            const error=spec.kind === "image" ? imageRequestCapabilityError(spec.model,channelImageConfig(channel,spec.model),request) : spec.kind === "video" ? videoRequestCapabilityError(spec.model,channelVideoConfig(channel,spec.model),request) : undefined;
            if (error) throw new ToolParameterError(error);
            const inputs=[...sources,...referenceNodes];
            const upstreamBody=(body:any) => spec.kind === "audio" ? audioRequestBody(spec.model,family as any,body.audio_input,body.audio_context) : body;
            const expected=upstreamBody(request);
            const matches=(node:any) => {
                if (node.metadata?.model !== metadata.model || !isDeepStrictEqual(node.metadata?.references || [],metadata.references)) return false;
                try {return isDeepStrictEqual(upstreamBody(canvasRequestBody(spec.model,spec.kind,family as any,node.metadata,refs,"","",spec.kind === "video" ? channelVideoConfig(channel,spec.model) : undefined,spec.kind === "image" ? channelImageConfig(channel,spec.model) : undefined)),expected);} catch {return false;}
            };
            const existing=spec.nodeId ? pair(getNode(project,spec.nodeId),spec.kind) : spec.copyMode === "new_copy" ? undefined : project.nodes.filter((node:any) => node.type === spec.kind).map((node:any) => pair(node,spec.kind)).find((nodes:any) => nodes?.every((node:any) => owned.has(node.entityId || node.id) && matches(node)) && sameSources(nodes[0],inputs));
            if (spec.nodeId && !existing) throw new ToolParameterError("未找到唯一的同类型配置与输出配对，请先读取当前画布，不会自动新建副本。","AGENT_NODE_NOT_EDITABLE");
            if (existing && !spec.nodeId) {results.push(...existing);reused.push(...existing);continue;}
            const conflict=!spec.nodeId && spec.copyMode === "reuse" && project.nodes.filter((node:any) => node.type === spec.kind && node.title === spec.title).map((node:any) => pair(node,spec.kind)).find((nodes:any) => nodes?.every((node:any) => owned.has(node.entityId || node.id)) && sameSources(nodes[0],inputs));
            if (conflict) throw new ToolParameterError(`已有同名同来源输出 ${publicNode(conflict[1]).id} 与配置 ${publicNode(conflict[0]).id}，请先读取两者并传 nodeId 修改；用户明确要额外版本时才用 copyMode=new_copy。`,"AGENT_NODE_EXISTS");
            if (existing) await editable(existing);
            const merge=(node:any) => ({...Object.fromEntries(Object.entries(node?.metadata || {}).filter(([key]) => !Object.hasOwn(mediaParams.shape,key))),...metadata});
            const config=existing ? {...existing[0],title:spec.title,metadata:merge(existing[0])} : {...base,type:"config",metadata};
            const dimensions=["text","audio"].includes(spec.kind) || existing?.[1].metadata?.freeResize ? undefined : parsePixelSize(spec.parameters.size || "") || parseAspectRatio(spec.kind === "image" ? spec.parameters.size || "1:1" : spec.parameters.videoSize || "16:9");
            const ratio=dimensions ? dimensions.width/dimensions.height : 1;
            const node={...(existing?.[1] || base),id:existing?.[1].id || randomUUID(),type:spec.kind,title:spec.title,...(!existing ? {position:{x:x+440,y:index*340}} : {}),...(dimensions ? {width:360*Math.min(ratio,1),height:360/Math.max(ratio,1)} : {}),metadata:{...merge(existing?.[1]),content:""}};
            write([config,node],inputs,config);
            if (!existing) {const connection={id:randomUUID(),fromNodeId:config.id,toNodeId:node.id};edits.push({type:"put_connection",connection});project.connections.push(connection);}
            results.push(config,node);(existing ? updated : created).push(config,node);
        }
        const saved=edits.length ? await command(client,run,call.toolCallId,edits) : project;
        if (updated.length) await rememberSources(client,run,saved,updated.map(node => getNode(saved,node.id)));
        const formal=(nodes:any[]) => [...new Set(nodes.map(node => publicNode(getNode(saved,node.id)).id))];
        const createdNodeIds=formal(created),updatedNodeIds=formal(updated);
        return {nodes:[...new Map(results.map(node => {const current=publicNode(getNode(saved,node.id),true);return [current.id,current];})).values()],createdNodeIds,updatedNodeIds,reusedNodeIds:formal(reused).filter(id => !createdNodeIds.includes(id) && !updatedNodeIds.includes(id))};
    }
    if (name === "connect_nodes") {
        if (input.connections.length > limits.nodeBatch) throw new HttpError(400,"AGENT_BATCH_LIMIT");
        const edges:any[]=[];
        for (const entry of input.connections) {
            const from=getNode(project,entry.fromNodeId).id,to=getNode(project,entry.toNodeId).id;
            const previous=project.connections.find((edge:any) => edge.fromNodeId === from && edge.toNodeId === to) || edges.find(edge => edge.fromNodeId === from && edge.toNodeId === to);
            if (!previous) edges.push({id:randomUUID(),fromNodeId:from,toNodeId:to});
        }
        const saved=edges.length ? await command(client,run,call.toolCallId,edges.map(connection => ({type:"put_connection",connection}))) : project;
        return {connections:input.connections.map((entry:any) => {const from=getNode(saved,entry.fromNodeId).id,to=getNode(saved,entry.toNodeId).id,edge=saved.connections.find((edge:any) => edge.fromNodeId === from && edge.toNodeId === to);return {id:edge.entityId || edge.id,fromNodeId:publicNode(getNode(saved,from)).id,toNodeId:publicNode(getNode(saved,to)).id};})};
    }
    if (name === "submit_generation") {
        const manifest=await mediaManifest(client,run,input.nodeIds);
        const agentConfig=currentConfig;
        if (manifest.nodes.some(node => node.kind!=="text" && (!run.model_config.limits.verifiedMediaModels.includes(node.parameters.model) || !agentConfig?.verifiedMediaModels.includes(node.parameters.model || "")))) throw new HttpError(400,"AGENT_MEDIA_UNVERIFIED");
        const reusedTaskIds=manifest.nodes.flatMap(node=>node.taskId?[node.taskId]:[]),reuseOnly=reusedTaskIds.length===manifest.nodes.length;
        if (!reuseOnly && (run.wait?.type !== "media" || run.wait.callId !== call.toolCallId || !run.wait.approved)) {
            await setState(client,run,"waiting_confirmation",{type:"media",callId:call.toolCallId,manifest,pricing:external.pricing || null});
            return undefined;
        }
        if (!reuseOnly && run.wait.manifest.hash !== manifest.hash) throw new HttpError(409,"AGENT_CONFIRMATION_CHANGED");
        const taskIds=[];
        for (const [index,id] of input.nodeIds.entries()) {
            const previous=manifest.nodes[index].taskId;
            if(previous){taskIds.push(previous);continue;}
            if (!external.groupId) throw new HttpError(403,"APP_USER_AUTHORIZATION_REQUIRED");
            const current=await findCanvasProject(run.user_id,run.project_id,client,true),node=getNode(current,id);
            const model=node.metadata.model.split("::").slice(1).join("::"),channel=await modelChannel(client,node.type,model);
            const generationId=randomUUID();
            await command(client,run,`${call.toolCallId}:${node.id}`,[{type:"put_node",node:{...node,metadata:{...node.metadata,generationId,generationTaskId:undefined,status:"loading"}}}]);
            const family=node.type === "image" ? channel.image_types![model] : node.type === "video" ? channelVideoProfile(channel, model).family : undefined;
            const path=node.type === "text" ? "responses" : node.type === "audio" ? "chat/completions" : node.type === "video" ? videoTaskPath(channelVideoConfig(channel,model).callType) : node.metadata.references?.length && family !== "banana" ? "images/edits" : "images/generations";
            const task=await acceptCanvasGeneration(run.user_id,channel,path,{model},{projectId:run.project_id,nodeId:node.id,generationId},external.groupId,{},client);
            taskIds.push(task.id);
        }
        const sources={...run.sources};for(const id of input.nodeIds)delete sources[getNode(project,id).id];
        await client.query("UPDATE agent_runs SET sources=$2,wait=NULL WHERE id=$1",[run.id,JSON.stringify(sources)]);run.sources=sources;run.wait=null;
        return {taskIds,...(reusedTaskIds.length?{reusedTaskIds}:{})};
    }
    if (name === "read_task_results") return {tasks:await taskResults(client,run.user_id,input.taskIds)};
    if (name === "wait_for_tasks") {
        const allowed=await associatedTasks(client,run);
        if (input.taskIds.some((id:string) => !allowed.includes(id))) throw new HttpError(403,"AGENT_TASK_NOT_ASSOCIATED");
        const tasks=await taskResults(client,run.user_id,input.taskIds);
        if (tasks.every(task => task.status === "succeeded")) return {tasks};
        await setState(client,run,"waiting_tasks",{type:"tasks",callId:call.toolCallId,taskIds:input.taskIds});
        return undefined;
    }
    await setState(client,run,"waiting_input",{type:"question",callId:call.toolCallId,questions:input.questions});
    return undefined;
}
