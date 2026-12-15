import { useEffect, useRef, useState } from "react";
import { App, Button } from "antd";
import { useNavigate } from "react-router-dom";
import { AgentRunControls } from "@/components/canvas/agent-run-controls";
import { cancelAgentRun, type AgentThread, type AgentSubmission } from "@/services/api/server-agent";

export function CreationAgentActions({thread,pending,refresh,retry}:{
    thread:AgentThread;pending?:{input:AgentSubmission};refresh:()=>Promise<void>;retry:()=>Promise<void>;
}){
    const {message}=App.useApp();
    const navigate=useNavigate();
    const lock=useRef(false),bottom=useRef<HTMLDivElement>(null);
    const [busy,setBusy]=useState(false);
    const active=thread.runs.find(run=>run.id===thread.activeRunId);
    useEffect(()=>{bottom.current?.scrollIntoView({block:"nearest"});},[active?.id,active?.waitVersion]);
    const act=async(action:()=>Promise<unknown>)=>{
        if(lock.current)return;
        lock.current=true;setBusy(true);
        try{await action();}catch(error){message.error(error instanceof Error?error.message:"操作失败");}
        finally{try{await refresh();}finally{lock.current=false;setBusy(false);}}
    };
    return <div className="my-4 space-y-3" ref={bottom}>
        {thread.creativeState && <details className="space-y-2 text-sm">
            <summary className="cursor-pointer text-muted-foreground">创作备忘</summary>
            {thread.creativeState.brief && <p className="whitespace-pre-wrap">{thread.creativeState.brief}</p>}
            {thread.creativeState.targetDurationSeconds && <p>目标时长 {thread.creativeState.targetDurationSeconds} 秒</p>}
            {thread.creativeState.approvedPlan && <p className="whitespace-pre-wrap">{thread.creativeState.approvedPlan}</p>}
        </details>}
        <AgentRunControls thread={thread} busy={busy||!!pending} act={act}
            onFocusNode={id=>navigate("/canvas/"+thread.projectId+"?node="+encodeURIComponent(id))}/>
        {active && <Button size="small" disabled={busy} onClick={()=>act(()=>cancelAgentRun(active.id))}>停止助手</Button>}
        {pending && <div className="flex items-center gap-3 text-sm">助手提交待核对
            <Button disabled={busy} onClick={refresh}>查询原提交</Button>
            <Button disabled={busy} onClick={()=>act(retry)}>同一提交重试</Button>
        </div>}
    </div>;
}
