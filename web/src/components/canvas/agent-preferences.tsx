import { useState } from "react";
import { InputNumber, Popover, Select, Switch } from "antd";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import { SlidersHorizontal } from "lucide-react";
import { useConfigStore } from "@/stores/use-config-store";

const levels = [["auto", "自动"], ["low", "低"], ["medium", "中"], ["high", "高"], ["xhigh", "超高"]];

type Preference = {effort?:string; mode?:string; window?:number};
function preferences(value:string):Record<string,Preference> {
    try {
        const parsed=JSON.parse(value);
        if(parsed && typeof parsed==="object" && !Array.isArray(parsed))return parsed;
    } catch { /* Invalid personal settings fall back to the account defaults. */ }
    return {};
}

export function agentPreferences(model:string) {
    const {agentModels,agentEffort,systemPrompt,compressionMode}=useConfigStore.getState().config;
    const saved=preferences(agentModels)[model];
    const level=saved?.effort ?? agentEffort;
    return {contextWindow:saved?.window,confirmCompression:(saved?.mode ?? compressionMode)==="ask" || undefined,
        effort:level==="auto" ? undefined : level,style:systemPrompt.trim() || undefined};
}

export function AgentPreferences({model}:{model:string}) {
    const {agentModels,agentEffort,compressionMode}=useConfigStore(state=>state.config);
    const range=useServerAgentStore(state=>state.config?.modelContexts?.[model]??state.config?.context);
    const saved=preferences(agentModels)[model];
    const level=saved?.effort ?? agentEffort;
    const auto=(saved?.mode ?? compressionMode)!=="ask";
    const [draft,setDraft]=useState<number|null|undefined>();
    const [custom,setCustom]=useState(false);
    const standard=range && Math.min(range.maximum,Math.max(range.minimum,276000));
    const value=draft===undefined ? saved?.window : draft;
    const invalid=!!range && value!=null && (!Number.isSafeInteger(value)||value<range.minimum||value>range.maximum);
    const change=(patch:Preference)=>{
        const store=useConfigStore.getState(),all=preferences(store.config.agentModels);
        store.updateConfig("agentModels",JSON.stringify({...all,[model]:{...all[model],...patch}}));
    };
    return <Popover trigger="click" placement="top" onOpenChange={()=>setDraft(undefined)} content={<div className="w-64 max-w-[76vw] space-y-3">
        <div><p className="break-all text-sm font-medium">{model}</p><p className="text-xs text-muted-foreground">仅此模型 · 两个助手从下次发送起共用</p></div>
        <label className="flex items-center justify-between text-sm">思考强度
            <Select aria-label="思考强度" className="w-28" value={level} onChange={effort=>change({effort})}
                options={levels.map(([value,label])=>({value,label}))}/>
        </label>
        {range && <div className="space-y-1.5 border-t border-border pt-2">
            <label className="flex items-center justify-between gap-2 text-sm">上下文窗口
                <Select aria-label="上下文档位" className="!w-40" value={custom?"custom":saved?.window==null?"default":saved.window===standard?"standard":saved.window===range.maximum?"long":"custom"}
                    options={[{value:"default",label:"跟随推荐"},{value:"standard",label:"标准 · "+standard?.toLocaleString()},
                        {value:"long",label:"长上下文 · "+range.maximum.toLocaleString(),disabled:standard===range.maximum},{value:"custom",label:"自定义"}]}
                    onChange={choice=>{
                        setDraft(undefined);setCustom(choice==="custom");
                        if(choice!=="custom")change({window:choice==="standard"?standard:choice==="long"?range.maximum:undefined});
                    }}/>
            </label>
            {(custom||invalid||saved?.window!=null&&saved.window!==standard&&saved.window!==range.maximum) &&
                <InputNumber<number> aria-label="上下文窗口" className="!w-full" controls={false} value={value ?? null}
                    placeholder={String(range.recommended)} status={invalid?"error":undefined}
                    onChange={setDraft} onPressEnter={e=>e.currentTarget.blur()}
                    onBlur={()=>{if(!invalid && draft!==undefined){change({window:draft ?? undefined});setDraft(undefined);}}}/>}
            <p className="text-xs leading-5 text-muted-foreground">{invalid ? `可用范围 ${range.minimum} 至 ${range.maximum}，请重新选择窗口。` :
                `窗口 ${(value??range.recommended).toLocaleString()} · 达到 ${((value??range.recommended)-range.reserve).toLocaleString()} 时压缩，安全预留 ${range.reserve.toLocaleString()} token。`}</p>
        </div>}
        <div className="flex items-center justify-between border-t border-border pt-2 text-sm">自动压缩
            <Switch size="small" aria-label="自动压缩" checked={auto} onChange={enabled=>change({mode:enabled?"auto":"ask"})}/>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">{auto?"达到阈值后自动生成摘要，可能计费。":"达到阈值后暂停，确认再生成摘要。"}指定思考强度可能增加费用。</p>
    </div>}>
        <button type="button" disabled={!model} aria-label="助手设置" className="inline-flex shrink-0 items-center gap-1 rounded-md p-1.5 text-xs text-muted-foreground hover:bg-muted">
            <SlidersHorizontal size={15}/>{level!=="auto" && levels.find(([value])=>value===level)?.[1]}
        </button>
    </Popover>;
}
