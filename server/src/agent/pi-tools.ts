import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { validateToolCall } from "@earendil-works/pi-ai";
import { descriptions, toolAllowed, toolSchemas, toolArgumentErrors } from "./tools.js";
import { toolJsonSchema } from "./schema.js";

export const piReadOnlyTools=new Set(["read_creation_images","read_agent_state","read_skill_file","load_skill","read_canvas","canvas_export_snapshot","find_nodes","read_nodes","read_node_images","get_model_capabilities","read_task_results","read_connections","get_browser_actions","canvas_list_projects","read_project","prompts_search","assets_list","workbench_image_get_config","workbench_video_get_config"]);
type CreativeCall={toolCallId:string;toolName:string;input:unknown;argumentsError?:string};
export function creativePiInput(call:CreativeCall,tools:ToolDefinition<any>[]) {
    return piReadOnlyTools.has(call.toolName)?validateToolCall(tools,{type:"toolCall",id:call.toolCallId,name:call.toolName,arguments:call.input as any,argumentsError:call.argumentsError}):call.input;
}
export function creativePiArgumentErrors(calls:CreativeCall[],tools:ToolDefinition<any>[],creation=false) {
    return calls.flatMap(call=>{
        if(!tools.some(tool=>tool.name===call.toolName))return [{callId:call.toolCallId,toolName:call.toolName,problems:[{field:"tool",message:"当前会话不可使用此工具"}]}];
        try{return toolArgumentErrors([{...call,input:creativePiInput(call,tools)}],creation);}
        catch(error){const errors=toolArgumentErrors([call],creation);return errors.length?errors:[{callId:call.toolCallId,toolName:call.toolName,problems:[{field:"arguments",message:error instanceof Error?error.message:String(error)}]}];}
    });
}

const creationDescriptions:Record<string,string>={
    workbench_image_generate:"在本对话准备图片生成卡片，action 使用 request_generation。references 填当前用户的参考图 URL。等待用户确认。",
    workbench_video_generate:"在本对话准备视频生成卡片，action 使用 request_generation。references 填当前用户的素材 URL。等待用户确认。",
    get_model_capabilities:"查询可用模型、正式参数、音频模式与音色，及公开价格。",
};
export function creativePiTools(execute:(call:{toolCallId:string;toolName:string;input:unknown},signal?:AbortSignal)=>ReturnType<ToolDefinition<any>["execute"]>,creation=false):ToolDefinition<any>[] {
    return Object.entries(toolSchemas).filter(([name])=>toolAllowed(name,creation)).map(([name,schema])=>({
        name,label:name,description:creation && creationDescriptions[name] || descriptions[name as keyof typeof descriptions],parameters:toolJsonSchema(schema,false),
        constrainedSampling:false,executionMode:"sequential",
        execute:(id,input,signal)=>execute({toolCallId:id,toolName:name,input},signal),
    }));
}
export function validateCreativePiDecision(message:AgentMessage,tools:ToolDefinition<any>[],creation=false){
    if(message.role!=="assistant")return;
    const calls=message.content.filter(part=>part.type==="toolCall").map(part=>({toolCallId:part.id,toolName:part.name,input:part.arguments,argumentsError:part.argumentsError}));
    if(new Set(calls.map(call=>call.toolCallId)).size!==calls.length)return "工具调用 ID 重复，本次决定全部未执行，请重新规划。";
    const errors=creativePiArgumentErrors(calls,tools,creation);
    if(errors.length)return `本次决定全部未执行，请依据同一份工具定义修正参数：${JSON.stringify(errors)}`;
}
