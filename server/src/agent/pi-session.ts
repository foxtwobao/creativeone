import { createAgentSession, createExtensionRuntime, CURRENT_SESSION_VERSION, SessionManager, SettingsManager, type FileEntry, type ModelRuntime, type ToolDefinition, type AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import { HttpError } from "../http.js";

export const deferredToolReason="前序操作正在等待确认或结果，本项尚未执行。";
export type PiSnapshot={version:1;signature:string;entries:FileEntry[]};
export interface PiSessionPersistence {
    load():Promise<PiSnapshot|undefined>;
    append(snapshot:PiSnapshot,expectedLength:number):Promise<void>;
}
export function validatePiSnapshot(snapshot:PiSnapshot) {
    if(snapshot.version!==1||!snapshot.signature||!Array.isArray(snapshot.entries))throw new HttpError(409,"AGENT_STORAGE_VERSION");
    const [header,...entries]=snapshot.entries;
    if(header?.type!=="session"||header.version!==CURRENT_SESSION_VERSION||!header.id)throw new HttpError(409,"AGENT_STORAGE_VERSION");
    const types=new Set(["message","thinking_level_change","model_change","usage","compaction","context_edit","custom","custom_message","session_info","label"]);
    const ids=new Set<string>();let parent:string|null=null;
    for(const entry of entries){
        if(entry.type==="session"||!types.has(entry.type)||!entry.id||ids.has(entry.id)||entry.parentId!==parent)throw new HttpError(409,"AGENT_CONTEXT_CHECKPOINT_INVALID");
        if(entry.type==="context_edit"&&!ids.has(entry.targetId))throw new HttpError(409,"AGENT_CONTEXT_CHECKPOINT_INVALID");
        ids.add(entry.id);parent=entry.id;
    }
}

// Pi entries are append-only. Seal each saved object once, including nested tool arguments.
function sealEntry(value:unknown){
    if(!value || typeof value!=="object" || Object.isFrozen(value))return;
    Object.freeze(value);
    for(const child of Object.values(value))sealEntry(child);
}

// The host owns persistence and request policy; Pi owns the transcript and tool loop.
export async function createCreativeSession(options:{
    cwd:string;signature:string;system:string;runtime:ModelRuntime;
    model:NonNullable<Parameters<typeof createAgentSession>[0]>["model"];
    tools:ToolDefinition<any>[];persistence:PiSessionPersistence;stream:StreamFn;
    signal?:AbortSignal;
    endTurn?:()=>Promise<boolean>;
    prepareResult?:(message:Extract<AgentMessage,{role:"toolResult"}>,context:{waiting:boolean;invalid?:string})=>Promise<void>;
    validateDecision:(message:AgentMessage)=>string|undefined;
    onEvent?:(event:AgentSessionEvent)=>void;
}) {
    const saved=await options.persistence.load();
    if(saved){validatePiSnapshot(saved);if(saved.signature!==options.signature)throw new HttpError(409,"AGENT_SESSION_CONFIG_CHANGED");}
    const manager=SessionManager.inMemory(options.cwd,undefined,saved?.entries.slice());
    let durable=saved?.entries??[],failure:unknown,invalid:string|undefined,waiting=false;
    durable.forEach(sealEntry);
    const assertActive=()=>{if(failure)throw failure;options.signal?.throwIfAborted();};
    const flush=async()=>{
        assertActive();
        try{
            const header=manager.getHeader()!;
            if(durable.length===manager.getEntryCount()+1 && header===durable[0] && manager.getLeafId()===(durable.length>1?durable.at(-1)!.id:null))return;
            const entries=[header,...manager.getEntries()];
            if(durable.some((entry,index)=>entries[index]!==entry))throw new HttpError(409,"AGENT_CONTEXT_CHECKPOINT_INVALID");
            entries.slice(durable.length).forEach(sealEntry);
            await options.persistence.append({version:1,signature:options.signature,entries},durable.length);
            durable=entries;
        }catch(error){failure=error;throw error;}
    };
    const open=(sessionManager:SessionManager)=>createAgentSession({
        cwd:options.cwd,model:options.model,modelRuntime:options.runtime,thinkingLevel:"off",
        sessionManager,settingsManager:SettingsManager.inMemory({compaction:{enabled:false},retry:{enabled:false,provider:{maxRetries:0}},cacheWarming:"off"}),
        tools:options.tools.map(tool=>tool.name),customTools:options.tools.map(tool=>({...tool,executionMode:"sequential",constrainedSampling:false,
            execute:async(...args:Parameters<typeof tool.execute>)=>{
                assertActive();await flush();
                let result;try{result=await tool.execute(...args);}catch(error){failure=error;throw error;}
                if(result.terminate)waiting=true;return result;
            },
        })),
        resourceLoader:{
            getExtensions:()=>({extensions:[],errors:[],runtime:createExtensionRuntime()}),
            getSkills:()=>({skills:[],diagnostics:[]}),getPrompts:()=>({prompts:[],diagnostics:[]}),
            getThemes:()=>({themes:[],diagnostics:[]}),getAgentsFiles:()=>({agentsFiles:[]}),
            getSystemPrompt:()=>options.system,getSystemPromptSource:()=>undefined,
            getAppendSystemPrompt:()=>[],getAppendSystemPromptSources:()=>[],extendResources:()=>{},reload:async()=>{},
        },
    });
    const {session}=await open(manager);
    session.agent.toolExecution="sequential";
    session.agent.streamFunction=async(...args)=>{
        assertActive();await flush();
        try{
            const stream=await options.stream(...args),iterate=stream[Symbol.asyncIterator].bind(stream);
            stream[Symbol.asyncIterator]=async function*(){try{yield* {[Symbol.asyncIterator]:iterate};}catch(error){failure=error;throw error;}};
            return stream;
        }catch(error){failure=error;throw error;}
    };
    session.agent.subscribe(async event=>{
        assertActive();
        if(event.type==="message_start"&&event.message.role==="toolResult")await options.prepareResult?.(event.message,{waiting,invalid});
        if(event.type==="message_end"){
            if(event.message.role==="assistant"){
                invalid=options.validateDecision(event.message);
            }
            await flush();
            if(event.message.role==="assistant"&&["error","aborted","length"].includes(event.message.stopReason)){
                failure=new HttpError(409,event.message.stopReason==="length"?"AGENT_MODEL_OUTPUT_LIMIT":"AGENT_INVALID_MODEL_RESPONSE");throw failure;
            }
        }
    });
    const before=session.agent.beforeToolCall,finish=session.agent.finishTurn;
    session.agent.beforeToolCall=async(context,signal)=>{
        assertActive();
        if(invalid||waiting)return {block:true,reason:invalid||deferredToolReason,terminate:waiting};
        return before?.(context,signal);
    };
    session.agent.finishTurn=async(context,signal)=>waiting||await options.endTurn?.()?{action:"end"}:finish?.(context,signal);
    const abort=()=>session.agent.abort();options.signal?.addEventListener("abort",abort,{once:true});
    if(options.onEvent)session.subscribe(options.onEvent);
    const settle=async(work:()=>Promise<void>)=>{
        assertActive();waiting=false;
        try{await work();assertActive();await flush();}catch(error){failure=error;throw error;}
    };
    return {
        session,flush,
        async previewUsage(inputs:Parameters<typeof session.sendCustomMessage>[0][],fresh=false){
            // Preview pending inputs in Pi without committing them to the history being compacted.
            const copy=SessionManager.inMemory(options.cwd,undefined,fresh?undefined:[manager.getHeader()!,...manager.getEntries()]);
            for(const input of inputs)copy.appendCustomMessageEntry(input.customType,input.content,input.display,input.details);
            const probe=await open(copy);
            try{return probe.session.getContextUsage();}finally{probe.session.dispose();}
        },
        prompt:(text:string)=>settle(()=>session.prompt(text,{expandPromptTemplates:false})),
        send:(message:Parameters<typeof session.sendCustomMessage>[0],triggerTurn=true)=>settle(()=>session.sendCustomMessage(message,{triggerTurn})),
        resume:()=>settle(()=>session.agent.continue()),
        notify:(content:string,details?:unknown)=>settle(()=>session.sendCustomMessage({customType:"creativeone.business_result",content,details,display:true},{triggerTurn:true})),
        dispose:()=>{options.signal?.removeEventListener("abort",abort);session.dispose();},
    };
}
