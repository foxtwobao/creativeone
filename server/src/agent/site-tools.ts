import { attachModelProfiles } from "../model-profiles.js";
import { audioInputSchema, audioSnapshot } from "../audio.js";
import { audioPrompt } from "../../../shared/audio.js";
import { readAgentConfig } from "./config.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { findCanvasProject } from "../business.js";
import { readAccountData } from "../account-data.js";
import { readAssets, storedFileInfo, addTextOrImageAsset, assertReferenceImages } from "../storage.js";
import { assertVideoDurations } from "../ai.js";
import { HttpError } from "../http.js";
import { modelProvider } from "../tokenone.js";
import { imageRequestCapabilityError, videoRequestCapabilityError } from "../model-capabilities.js";
import { canvasRequestBody } from "../../../shared/canvas-request.js";
import { videoTaskPath } from "../../../shared/video-tasks.js";
import { channelImageConfig, channelImageProfile } from "../../../shared/image-models.js";
import { channelVideoConfig, channelVideoProfile } from "../../../shared/video-models.js";
import { searchPrompts, promptSearchPageSize } from "../prompts.js";
import { optionalToolParam, mediaParams, videoToolParameterError, mediaModelAllowed, ToolParameterError } from "./schema.js";
import { digest, getNode, setState, type Client, type Run } from "./state.js";

const keyword=z.object({keyword:optionalToolParam(z.string())}).strict();
const generation=z.object({model:z.string().min(1).describe("使用 get_config 返回的 model 原值"),prompt:z.string().trim().min(1),count:optionalToolParam(z.number().int().positive(),1),action:z.enum(["fill_form","request_generation"]).default("request_generation").describe("fill_form 仅填入工作台；request_generation 请求生成，展示参数并等待用户确认后才受理任务。默认 request_generation。"),references:optionalToolParam(z.array(z.string()),[])}).strict();
const sitePaths=["/","/studio","/image","/video","/audio","/canvas","/assets","/prompts","/config"] as const;
export const creationOnlySchemas={
    update_plan:z.object({steps:z.array(z.object({title:z.string().trim().min(1),status:z.enum(["pending","in_progress","completed"])}).strict()).min(1)}).strict(),
    read_creation_images:z.object({attachmentNumbers:z.array(z.number().int().positive()).min(1)}).strict(),
    workbench_audio_generate:z.object({model:z.string().min(1),parameters:z.object({audioInput:audioInputSchema}).strict()}).strict(),
};
export const siteToolSchemas={
    ...creationOnlySchemas,
    site_navigate:z.object({path:z.union([z.enum(sitePaths),z.templateLiteral(["/canvas/",z.uuid()])])}).strict(),
    canvas_list_projects:keyword,
    read_project:z.object({projectId:z.uuid()}).strict(),
    prompts_search:keyword.extend({page:optionalToolParam(z.number().int().positive()),pageSize:optionalToolParam(promptSearchPageSize),category:optionalToolParam(z.string())}),
    assets_list:keyword.extend({kind:optionalToolParam(z.enum(["all","text","image","video","audio"]),"all")}),
    assets_add:z.object({source:z.union([z.object({nodeId:z.string().min(1)}).strict(),z.object({content:z.string().min(1)}).strict(),z.object({imageUrl:z.string().min(1)}).strict()]),title:optionalToolParam(z.string()),tags:optionalToolParam(z.array(z.string()),[])}).strict(),
    workbench_image_get_config:z.object({}).strict(),workbench_video_get_config:z.object({}).strict(),
    workbench_image_generate:generation.extend({parameters:optionalToolParam(mediaParams.pick({size:true,quality:true,background:true}),{})}),workbench_video_generate:generation.extend({parameters:optionalToolParam(mediaParams.pick({videoSize:true,vquality:true,seconds:true,videoMode:true,generateAudio:true,watermark:true,fastMode:true}),{})}),
    select_nodes:z.object({nodeIds:z.array(z.string().min(1))}).strict(),
    set_viewport:z.object({x:z.number().finite(),y:z.number().finite(),k:z.number().finite().positive()}).strict(),
    get_browser_actions:z.object({ids:z.array(z.uuid()).min(1)}).strict(),
};
export const siteToolDescriptions={
    update_plan:"记录多步创作计划。每次提交全部步骤和当前进度，只依据真实结果标记已完成。计划不授予执行权限。",
    read_creation_images:"按当前轮 attachmentNumber 读取指定图片的画面，不创建节点。",
    workbench_audio_generate:"在当前对话准备音频生成卡片。先查 get_model_capabilities。配音使用 text、voice 及两个 speakers，音乐只用 description。须用户核对后生成。",
    get_browser_actions:"读取真实浏览器操作的排队、完成或失败回执，只访问当前账号与本次浏览器。不要循环查询；queued 不能声称已经执行。",site_navigate:"打开本站页面或所属画布；仅向本次提交的浏览器发送导航，不代表浏览器已经执行。",canvas_list_projects:"查询账号自己的画布标题、节点数量和更新时间，不读取其他账号。",read_project:"只读账号其他画布的节点正文和连线；修改前先导航到该画布并在其会话发起新目标。",prompts_search:"使用现有提示词库接口搜索账号已启用来源，按需同步缓存，支持原接口分页；不调用模型或下载原始媒体。",assets_list:"搜索账号素材及服务端缩略图；文本返回正文，媒体返回所属文件引用。",assets_add:"将已读取的文本／图片节点，或直接提供的正文／所属图片文件保存为账号素材。source 内三选一：{nodeId:真实节点ID}、{content:完整正文} 或 {imageUrl:所属图片文件}，不在顶层填写这些字段；相同内容与来源复用。",workbench_image_get_config:"读取图片工作台已配置模型的公开能力和账号参数。",workbench_video_get_config:"读取视频工作台已配置模型的公开能力和账号参数。",workbench_image_generate:"仅在用户明确要求打开、跳转或使用图片工作台填表时调用；此工具会导航到图片工作台，不会在当前画布创建生成节点。action=fill_form 只填表，action=request_generation 展示准确参数并等待用户确认后受理后台任务。count 为独立请求数，仍遵守媒体批次上限；引用必须为所属账号真实文件。画布内生图请使用 prepare_media_nodes 和 submit_generation。",workbench_video_generate:"仅在用户明确要求打开、跳转或使用视频工作台填表时调用；此工具会导航到视频工作台，不会在当前画布创建生成节点。action=fill_form 只填表，action=request_generation 必须等待用户具体确认后受理后台任务，不能自动重发。画布内生视频请使用 prepare_media_nodes 和 submit_generation。",select_nodes:"在本次提交的浏览器选择当前画布的真实节点，不修改正文。",set_viewport:"在本次提交的浏览器设置当前画布视口，不移动节点。"};

export async function queueUiAction(client:Client,run:Run,payload:unknown) {
    if (!run.input.clientId) return {browserStatus:"unavailable",message:"本次运行没有关联浏览器，请手动打开目标页面。"};
    const id=randomUUID();await client.query("INSERT INTO agent_ui_actions(id,run_id,user_id,client_id,payload) VALUES($1,$2,$3,$4,$5)",[id,run.id,run.user_id,run.input.clientId,JSON.stringify(payload)]);
    return {uiActionId:id,browserStatus:"queued"};
}
export async function workbenchManifest(client:Client,run:Run,name:string,input:any) {
    const kind=name === "workbench_audio_generate" ? "audio" : name === "workbench_image_generate" ? "image" : "video";
    if (!mediaModelAllowed(run,await readAgentConfig(client),input.model)) throw new HttpError(400,"AGENT_MODEL_UNAVAILABLE");
    if (input.count>run.model_config.limits.mediaBatch) throw new HttpError(400,"AGENT_BATCH_LIMIT");
    const channel=(await attachModelProfiles((await client.query("SELECT * FROM channels WHERE enabled AND capability=$1 AND models ? $2 ORDER BY id",[kind,input.model])).rows, client))[0];
    if(!channel)throw new HttpError(400,"AGENT_MODEL_UNAVAILABLE");
    if(kind==="audio"){
        const type=channel.audio_types?.[input.model];
        if(!type)throw new HttpError(400,"MODEL_CAPABILITY_INVALID");
        const sound=input.parameters.audioInput;
        const request=audioSnapshot(input.model,type,sound);
        const data={kind,channelId:channel.id,model:input.model,path:"chat/completions",request,count:1,prompt:audioPrompt(sound),references:[],parameters:input.parameters};
        return {...data,hash:digest(data)};
    }
    const family=kind === "image" ? channel.image_types[input.model] : channelVideoProfile(channel, input.model).family;
    if(!family)throw new HttpError(400,"MODEL_CAPABILITY_INVALID");
    const parameterError=kind === "video" ? videoToolParameterError(channelVideoProfile(channel,input.model),input.parameters) : "";
    if(parameterError)throw new ToolParameterError(parameterError);
    const referenceMedia=[];
    const references={images:[] as string[],videos:[] as string[],audios:[] as string[]};
    for(const url of input.references){const file=await storedFileInfo(run.user_id,url,client);const target=file.mimeType.startsWith("image/")?references.images:file.mimeType.startsWith("video/")?references.videos:file.mimeType.startsWith("audio/")?references.audios:null;if(!target)throw new HttpError(400,"INVALID_FILE_REFERENCE");target.push(file.url);referenceMedia.push({url,mimeType:file.mimeType,durationMs:file.durationMs});}
    if(kind === "image" && (references.videos.length || references.audios.length))throw new HttpError(400,"MODEL_CAPABILITY_INVALID");
    let request:ReturnType<typeof canvasRequestBody>;
    try {request=canvasRequestBody(input.model,kind,family,{...input.parameters,prompt:input.prompt},references,"","",kind === "video" ? channelVideoConfig(channel,input.model) : undefined,kind === "image" ? channelImageConfig(channel,input.model) : undefined);}
    catch(error){throw new ToolParameterError(error instanceof Error ? error.message : "媒体参数不完整");}
    const error=kind === "image" ? imageRequestCapabilityError(input.model,channelImageConfig(channel,input.model),request) : videoRequestCapabilityError(input.model,channelVideoConfig(channel,input.model),request);
    if(error)throw new ToolParameterError(error);
    await assertReferenceImages(run.user_id,request,client);
    if(kind === "video")await assertVideoDurations(run.user_id,input.model,channelVideoConfig(channel,input.model),references,client);
    const path=kind === "video" ? videoTaskPath(channelVideoConfig(channel,input.model).callType) : references.images.length && family !== "banana" ? "images/edits" : "images/generations";
    const data={kind,channelId:channel.id,model:input.model,path,request,count:input.count,prompt:input.prompt,references:input.references,parameters:input.parameters};
    return {...data,referenceMedia,hash:digest(data)};
}
export async function executeSiteTool(client:Client,run:Run,call:any,external:{groupId?:string;pricing?:unknown}) {
    const name=call.toolName as keyof typeof siteToolSchemas,input:any=siteToolSchemas[name].parse(call.input);
    const project=await findCanvasProject(run.user_id,run.project_id,client);
    if(name==="update_plan")return {steps:input.steps};
    if(name==="read_creation_images"){
        const files=[...(run.input.attachments||[]),...(run.model_config.creationFiles||[])];
        if(!run.model_config.imageInput || !(await readAgentConfig(client)).verifiedModels.some(m=>m.model===run.model_config.model&&m.imageInput))
            return {images:[],notice:"当前模型不支持图片理解"};
        const images=await Promise.all([...new Set<number>(input.attachmentNumbers)].map(async number=>{
            const file=files[number-1];
            if(file?.kind!=="image")throw new ToolParameterError("请根据本轮附件和历史图片清单选择有效的图片编号，不要使用旧轮次的编号。","INVALID_FILE_REFERENCE");
            const original=await storedFileInfo(run.user_id,file.url,client);
            if(!original.mimeType.startsWith("image/"))throw new HttpError(400,"INVALID_FILE_REFERENCE");
            return original.url;
        }));
        return {images};
    }
    if(name === "get_browser_actions")return {actions:(await client.query("SELECT id,acknowledged,error FROM agent_ui_actions WHERE user_id=$1 AND client_id=$2 AND id=ANY($3::uuid[])",[run.user_id,run.input.clientId || null,input.ids])).rows.map(row=>({id:row.id,status:!row.acknowledged ? "queued" : row.error ? "failed" : "completed",error:row.error}))};
    if(name === "canvas_list_projects")return {projects:(await client.query("SELECT id,title,jsonb_array_length(nodes) AS nodes,jsonb_array_length(connections) AS connections,updated_at FROM canvas_projects WHERE user_id=$1 AND deleted_at IS NULL AND title ILIKE $2 ORDER BY updated_at DESC,id",[run.user_id,`%${input.keyword || ""}%`])).rows};
    if(name === "read_project"){const target=await findCanvasProject(run.user_id,input.projectId,client);return {id:target.id,title:target.title,nodes:target.nodes,connections:target.connections,readOnly:target.id !== run.project_id};}
    if(name === "prompts_search")return searchPrompts(run.user_id,input);
    if(name === "assets_list")return {assets:(await readAssets(run.user_id,client)).filter(asset=>(input.kind === "all" || asset.kind === input.kind) && (!input.keyword || `${asset.title} ${asset.tags.join(" ")} ${asset.kind === "text" ? asset.data.content : ""}`.includes(input.keyword)))};
    if(name === "assets_add"){
        const source=input.source,node=source.nodeId ? getNode(project,source.nodeId) : {type:source.imageUrl ? "image" : "text",title:input.title || (source.imageUrl ? "图片素材" : "文本素材"),metadata:{content:source.content || source.imageUrl}};
        if(source.nodeId && run.sources[node.id]!==digest({id:node.id,type:node.type,metadata:node.metadata,title:node.title}))throw new HttpError(409,"AGENT_CANVAS_NOT_READ");
        if(!["text","image"].includes(node.type))throw new HttpError(400,"INVALID_FILE_REFERENCE");
        const data=node.type === "text" ? {content:node.metadata?.content || ""} : await storedFileInfo(run.user_id,node.metadata?.content,client);
        if(node.type === "image" && !(data as any).mimeType.startsWith("image/"))throw new HttpError(400,"INVALID_FILE_REFERENCE");
        const existing=(await readAssets(run.user_id,client)).find(asset=>asset.kind===node.type && (asset.kind === "text" ? asset.data.content===(data as any).content && asset.title===(input.title || node.title) : asset.data.storageKey===(data as any).storageKey));
        if(existing)return {asset:existing,reused:true};
        const asset=await addTextOrImageAsset(run.user_id,{kind:node.type,title:input.title || node.title,tags:input.tags,coverUrl:node.type === "image" ? `${(data as any).url}?preview=1` : "",data:node.type === "text" ? data : {storageKey:(data as any).storageKey,dataUrl:(data as any).url,width:(data as any).width,height:(data as any).height,bytes:(data as any).bytes,mimeType:(data as any).mimeType}},client);return {asset};
    }
    if(name === "select_nodes")return queueUiAction(client,run,{type:name,projectId:run.project_id,nodeIds:input.nodeIds.map((id:string)=>getNode(project,id).id)});
    if(name === "set_viewport")return queueUiAction(client,run,{type:name,projectId:run.project_id,viewport:input});
    if(name === "site_navigate"){
        if(input.path.startsWith("/canvas/"))await findCanvasProject(run.user_id,input.path.slice("/canvas/".length),client);
        return queueUiAction(client,run,{type:name,path:input.path});
    }
    if(name.endsWith("_get_config")){
        const kind=name === "workbench_image_get_config" ? "image" : "video",config=await readAgentConfig(client),channels=await attachModelProfiles((await client.query("SELECT * FROM channels WHERE enabled AND capability=$1",[kind])).rows, client);
        const saved=await readAccountData(run.user_id,"infinite-canvas:ai_config_store",{config:{}} as any,"preferences");
        const selection=String(saved.config[kind === "image" ? "imageModel" : "videoModel"] || saved.config.model || ""),separator=selection.indexOf("::"),selectedModel=separator<0 ? selection : selection.slice(separator+2);
        const channel=channels.find(channel=>channel.models.includes(selectedModel)&&mediaModelAllowed(run,config,selectedModel)),model=channel ? selectedModel : null,profile=channel && kind === "video" ? channelVideoProfile(channel,selectedModel) : undefined;
        const fields:Record<string,string>=kind === "image" ? {size:"size",quality:"quality",background:"background"} : {videoSize:"videoSize",vquality:"vquality",seconds:"videoSeconds",videoMode:"videoMode",generateAudio:"videoGenerateAudio",watermark:"videoWatermark",fastMode:"videoFastMode"};
        const parameters=model ? Object.fromEntries(Object.entries(fields).filter(([key,field])=>saved.config[field]!==undefined && !(key === "fastMode" && saved.config[field] === "") && (!profile || !videoToolParameterError(profile,{[key]:saved.config[field]}))).map(([key,field])=>[key,saved.config[field]])) : {};
        const count=kind === "video" ? 1 : Number(saved.config.count);
        return {model,count:Number.isInteger(count)&&count>0 ? count : null,parameters,limits:{maxCount:run.model_config.limits.mediaBatch},models:channels.flatMap(channel=>channel.models.filter((model:string)=>mediaModelAllowed(run,config,model)).map((model:string)=>{const {family,...capabilities}=kind === "image" ? channelImageProfile(channel,model) : channelVideoProfile(channel, model);return {model,capabilities};}))};
    }
    if(run.wait?.type==="workbench" && run.wait.callId===call.toolCallId && run.wait.approved && run.wait.revised)
        Object.assign(input,siteToolSchemas[name].parse(run.wait.revised));
    const manifest=await workbenchManifest(client,run,name,input),ui={type:"workbench",submitted:false,kind:manifest.kind,model:input.model,prompt:input.prompt,parameters:input.parameters,count:input.count,references:input.references};
    if(input.action === "fill_form"){
        if(run.model_config.creationSessionId)throw new ToolParameterError("创作对话使用 request_generation 准备确认卡片。");
        return queueUiAction(client,run,ui);
    }
    if(run.wait?.type !== "workbench" || run.wait.callId !== call.toolCallId || !run.wait.approved){await setState(client,run,"waiting_confirmation",{type:"workbench",callId:call.toolCallId,manifest,pricing:external.pricing});return;}
    if(run.wait.manifest.hash !== manifest.hash)throw new HttpError(409,"AGENT_CONFIRMATION_CHANGED");
    if(!external.groupId)throw new HttpError(403,"TOKENONE_KEY_UNAVAILABLE");
    const taskIds=[];
    for(let index=0;index<manifest.count;index++){
        const id=randomUUID();await client.query("INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,request,title) VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10)",[id,run.user_id,manifest.channelId,external.groupId,input.model,manifest.kind,manifest.path,modelProvider,JSON.stringify({...manifest.request,user_prompt:manifest.prompt}),manifest.prompt]);taskIds.push(id);
    }
    await client.query("UPDATE agent_runs SET wait=NULL WHERE id=$1",[run.id]);run.wait=null;
    if(run.model_config.creationSessionId)return {taskIds};
    return {taskIds,...await queueUiAction(client,run,{...ui,submitted:true,taskIds})};
}
