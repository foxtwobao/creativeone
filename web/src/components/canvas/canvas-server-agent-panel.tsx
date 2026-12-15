import { isPlainEnterKey } from "@/lib/keyboard-event";
import { AgentPreferences, agentPreferences } from "@/components/canvas/agent-preferences";
import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useParams, useSearchParams, Link } from "react-router-dom";
import { App, Button, Input, Popover, Select, Spin } from "antd";
import { AgentRunControls } from "./agent-run-controls";
import { ArrowDown, Bot, Layers, PanelLeftClose, Plus, Send, Square, Sparkles, X } from "lucide-react";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { getAgentPanelWidthBounds, useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import { agentPhases, agentPresets } from "../../../../shared/agent";
import CanvasServerAgentAttachments, { agentFileAttachment, clipboardFiles } from "./canvas-server-agent-attachments";
import CanvasServerAgentSessions from "./canvas-server-agent-sessions";
import type { AgentAttachment } from "@/services/api/server-agent";
import CanvasServerAgentSkills from "./canvas-server-agent-skills";
import CanvasServerAgentTimeline from "./canvas-server-agent-timeline";
import { nodeLabels } from "./canvas-server-agent-format";
import { CloudError } from "@/services/api/cloud";
import { creationHistory, cancelAgentRun, createAgentThread, getAgentThread, listenAgentThread, mergeAgentEvent, mergeAgentSnapshot, listAgentThreads, submitAgentRun, type AgentThread } from "@/services/api/server-agent";
export default function CanvasServerAgentPanel({selectedNodeIds,onFlush,onFocusNode,standalone=false}:{standalone?:boolean;selectedNodeIds:string[];onFlush:() => Promise<void>;onFocusNode:(id:string) => void}) {
    const projectId=useParams<{id:string}>().id || "";
    const {modal}=App.useApp();
    const theme=canvasThemes[useThemeStore(state => state.theme)];
    const queryClient = useQueryClient();
    const panelOpen = useServerAgentStore(state => state.open);
    const open = standalone || panelOpen;
    const toggle=useServerAgentStore(state => state.toggle);
    const width=useServerAgentStore(state=>state.width),setWidth=useServerAgentStore(state=>state.setWidth),saveWidth=useServerAgentStore(state=>state.saveWidth);
    const {min:panelMinWidth,max:panelMaxWidth}=getAgentPanelWidthBounds();
    const resizeStart=useRef<{x:number;width:number}|null>(null);
    const threadId=useServerAgentStore(state => state.threadIds[projectId]);
    const [params, setParams] = useSearchParams();
    const requested = params.get("thread");
    const pending=useServerAgentStore(state => state.pending[projectId]);
    const entryGoal=useServerAgentStore(state => state.entryGoal);
    const config=useServerAgentStore(state=>state.config);
    const [threads,setThreads]=useState<Array<{id:string;title:string}>>([]);
    const [thread,setThread]=useState<AgentThread>();
    // Only a thread returned for this account and project may be restored from the URL.
    const previousThread = useRef(threadId);
    useEffect(() => {
        const changed = previousThread.current !== threadId;
        previousThread.current = threadId;
        if ((!standalone && !requested) || requested === (threadId || null)) return;
        if (!changed && requested && !pending) {
            if (threads.some(item => item.id === requested)) useServerAgentStore.getState().select(projectId, requested);
            return;
        }
        setParams(current => {
            if (threadId) current.set("thread",threadId);
            else current.delete("thread");
            return current;
        }, { replace: true });
    }, [standalone, requested, threadId, threads, projectId, pending, setParams]);
    const [draft,setDraft]=useState(""),[model,setModel]=useState(""),[selectedSkills,setSelectedSkills]=useState<string[]>([]),[presetsOpen,setPresetsOpen]=useState(false);
    const [busy,setBusy]=useState(false),[error,setError]=useState("");
    const [attachments,setAttachments]=useState<AgentAttachment[]>([]),[referenceIds,setReferenceIds]=useState<string[]>([]);
    const canvasNodes=useCanvasStore(state=>state.current?.id===projectId?state.current.nodes:undefined)||[];
    const listRef=useRef<HTMLDivElement>(null),contentRef=useRef<HTMLDivElement>(null),followRef=useRef(true);
    const scrollTopRef=useRef(0);
    const [showLatest,setShowLatest]=useState(false);
    const scrollToLatest=useCallback(()=>{
        const list=listRef.current;if(!list)return;
        followRef.current=true;list.scrollTop=list.scrollHeight;scrollTopRef.current=list.scrollTop;setShowLatest(false);
    },[]);
    const trackScroll=()=>{
        const list=listRef.current;if(!list)return;
        // Delayed scroll events after content growth must not be mistaken for reading history.
        if(list.scrollHeight-list.scrollTop-list.clientHeight<=48)followRef.current=true;
        else if(list.scrollTop<scrollTopRef.current)followRef.current=false;
        scrollTopRef.current=list.scrollTop;
        setShowLatest(!followRef.current);
    };
    useEffect(()=>{
        followRef.current=true;scrollTopRef.current=0;setShowLatest(false);
        const list=listRef.current,content=contentRef.current;
        if(!open||!list||!content)return;
        let frame=0;
        const observer=new ResizeObserver(()=>{
            cancelAnimationFrame(frame);
            frame=requestAnimationFrame(()=>{
                if (!followRef.current) return;
                const card=content.querySelector<HTMLElement>("[data-interaction]");
                if (card && card.offsetHeight > list.clientHeight) {
                    list.scrollTop += card.getBoundingClientRect().top - list.getBoundingClientRect().top;
                    scrollTopRef.current = list.scrollTop;
                    followRef.current = false;
                    setShowLatest(true);
                } else scrollToLatest();
            });
        });
        observer.observe(list);observer.observe(content);
        return()=>{observer.disconnect();cancelAnimationFrame(frame);};
    },[open,projectId,threadId,scrollToLatest]);
    useEffect(()=>{
        const updateWidth=()=>setWidth(useServerAgentStore.getState().width);
        window.addEventListener("resize",updateWidth);
        return()=>window.removeEventListener("resize",updateWidth);
    },[setWidth]);
    const request=useRef(0),mutating=useRef(false);
    const active=thread?.runs.find(run => run.id === thread?.activeRunId);
    const threadRef=useRef(threadId);threadRef.current=threadId;
    const mounted = useRef(true);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; request.current++; };
    }, []);
    const refresh=useCallback(async (signal?:AbortSignal) => {
        const id=threadRef.current;
        if (!id || !mounted.current) return;
        const version=++request.current;
        const snapshot=await getAgentThread(id,signal);
        if (version !== request.current || threadRef.current !== id || snapshot.projectId !== projectId) return;
        setThread(current=>mergeAgentSnapshot(current,snapshot));
        const held=useServerAgentStore.getState().pending[projectId];
        if (held?.threadId === id && snapshot.runs.some(run => run.submissionId === held.input.submissionId)) {useServerAgentStore.getState().hold(projectId,null);setDraft("");setAttachments([]);setReferenceIds([]);}
        // Merge external graph changes through the existing serialized persistence path.
        await useCanvasStore.getState().refreshProject(projectId);
        if (version === request.current && threadRef.current === id) setError("");
    },[projectId]);
    useEffect(() => {
        if (!open) return;
        let live=true;
        Promise.all([useServerAgentStore.getState().loadConfig(),listAgentThreads(projectId)]).then(([next,list]) => {
            if (!live) return;
            setThreads(list.threads);useServerAgentStore.setState({lastProjectId:projectId,pollIntervalMs:next.enabled?next.pollIntervalMs:undefined});
            setModel(current => next.models.includes(current) ? current : next.models[0] || "");
            const store = useServerAgentStore.getState();
            if (!store.threadIds[projectId] && list.threads[0]) {
                const restored = list.threads.find(item => item.id === requested);
                store.select(projectId, restored?.id ?? list.threads[0].id);
            }
        }).catch(error => {if (live) setError(error.message);});
        return () => {live=false;};
    },[open,projectId]);
    useEffect(() => {
        request.current++;setThread(undefined);setError("");
        if (!open || !threadId) return;
        const controller=new AbortController();
        void refresh(controller.signal).catch(error => {if (!controller.signal.aborted) setError(error.message);});
        return () => controller.abort();
    },[open,threadId,refresh]);
    const polling=Boolean(active && ["queued","running","waiting_tasks"].includes(active.status));
    useEffect(() => {
        if (!open || !threadId || !polling || !config?.pollIntervalMs) return;
        const controller=new AbortController();let inFlight=false;
        const tick=async () => {
            if (document.hidden || inFlight || mutating.current) return;
            inFlight=true;
            try {await Promise.all([refresh(controller.signal),useServerAgentStore.getState().loadConfig(controller.signal)]);} catch (error) {if (!controller.signal.aborted) setError((error as Error).message);} finally {inFlight=false;}
        };
        const timer=setInterval(() => void tick(),config.pollIntervalMs);
        const visible=() => {if (!document.hidden) void tick();};
        document.addEventListener("visibilitychange",visible);
        return () => {clearInterval(timer);document.removeEventListener("visibilitychange",visible);controller.abort();};
    },[open,threadId,polling,config?.pollIntervalMs,refresh]);
    useEffect(()=>{
        if(!open||!threadId||!polling)return;
        let close:(()=>void)|undefined;
        const connect=()=>{close?.();if(document.hidden)return;close=listenAgentThread(threadId,item=>setThread(current=>mergeAgentEvent(current,item)));};
        connect();document.addEventListener("visibilitychange",connect);
        return()=>{close?.();document.removeEventListener("visibilitychange",connect);};
    },[open,threadId,polling]);
    const act=async (operation:() => Promise<unknown>) => {
        if (mutating.current) return;
        mutating.current=true;setBusy(true);setError("");
        try {await operation();useServerAgentStore.setState({actionWatchId:crypto.randomUUID()});await refresh();} catch (error) {request.current++;setError((error as Error).message);} finally {mutating.current=false;setBusy(false);}
    };
    const createThread=async (title=draft.trim() || "画布创作") => {
        const created=await createAgentThread(projectId,title);
        useServerAgentStore.getState().select(projectId,created.id);
        void queryClient.invalidateQueries({ queryKey: creationHistory.queryKey });
        setThreads((await listAgentThreads(projectId)).threads);
        return created.id;
    };
    const submit=async (id:string,input:Parameters<typeof submitAgentRun>[1]) => {
        try {
            const result = await submitAgentRun(id,input);
            void queryClient.invalidateQueries({ queryKey: creationHistory.queryKey });
            return result;
        } catch (error) {
            if (error instanceof CloudError && [400,403,404,409].includes(error.status)) useServerAgentStore.getState().hold(projectId,null);
            throw error;
        }
    };
    const startGoal=async(goal:string,selection:string[],files:AgentAttachment[],chosenModel:string,skills=selectedSkills)=>{
        if(!config?.models.includes(chosenModel))throw new Error("原推理模型当前不可用，请重新选择");
        if(config.inputCharacters && goal.length+(agentPreferences(chosenModel).style?.length||0)+files.reduce((sum,file)=>sum+file.title.length+(file.kind==="text"?file.text.length:0),0)>config.inputCharacters)throw new Error(`目标与附件正文合计最多 ${config.inputCharacters.toLocaleString("zh-CN")} 字符，请缩小内容，不会自动截断。`);
        await onFlush();
        if (!mounted.current || threadId !== useServerAgentStore.getState().threadIds[projectId]) throw new Error("会话已切换，请在当前会话重新发送");
        const current=useCanvasStore.getState().openProject(projectId);
        if(!current)throw new Error("请先保存并打开当前画布");
        const id=threadId || await createThread(goal);
        if (!mounted.current || id !== useServerAgentStore.getState().threadIds[projectId]) throw new Error("会话已切换，请重新发送");
        const input={...agentPreferences(chosenModel),submissionId:crypto.randomUUID(),goal,selectedNodeIds:selection,model:chosenModel,skillIds:[...skills],attachments:files,clientId:useServerAgentStore.getState().clientId,baseRevision:current.contentRevision,baseGenerationRevision:current.generationRevision};
        useServerAgentStore.getState().hold(projectId,{threadId:id,input});
        await submit(id,input);useServerAgentStore.getState().hold(projectId,null);setDraft("");setAttachments([]);setReferenceIds([]);
    };
    const send=() => void act(async () => {
        scrollToLatest();
        const held=useServerAgentStore.getState().pending[projectId];
        if(held){await submit(held.threadId,held.input);useServerAgentStore.getState().hold(projectId,null);setDraft("");setAttachments([]);setReferenceIds([]);return;}
        if(draft.trim()&&model)await startGoal(draft.trim(),[...new Set([...selectedNodeIds,...referenceIds])],[...attachments],model);
    });
    useEffect(()=>{
        if(!open || entryGoal?.projectId!==projectId || !config || mutating.current)return;
        // Consume once before starting; uncertain submissions keep the existing pending receipt.
        useServerAgentStore.setState({entryGoal:null});
        setDraft(entryGoal.goal);setModel(entryGoal.model);setAttachments(entryGoal.attachments);
        void act(()=>startGoal(entryGoal.goal,[],entryGoal.attachments,entryGoal.model,[]));
    },[open,entryGoal,projectId,config,act,startGoal]);
    const retry=(entry:AgentThread["items"][number])=>{
        const original=thread?.items.find(item=>item.turnId===entry.turnId&&item.role==="user"),run=thread?.runs.find(run=>run.id===entry.turnId);
        if(!original||!run||active||pending)return;
        modal.confirm({title:"重新尝试这次目标？",content:"会重新请求推理模型，可能产生费用。已完成节点会复用；生成任务仍须逐批确认，不会自动重发原任务。",okText:"重新尝试",cancelText:"取消",onOk:()=>act(()=>startGoal(original.text,original.detail?.selectedNodeIds||[],original.detail?.attachments||[],run.model,original.detail?.skills?.map((skill:any)=>skill.id)||[]))});
    };
    const pasteFiles=async(files:File[])=>{
        if(busy||active||pending)return;setBusy(true);setError("");
        try{const next:AgentAttachment[]=[];for(const file of files)next.push(await agentFileAttachment(file));setAttachments(current=>[...current,...next]);}catch(error){setError((error as Error).message);}finally{setBusy(false);}
    };
    const choosePreset=(preset:typeof agentPresets[number]) => {
        const apply=()=>{setDraft(preset.goal);setSelectedSkills([...preset.skills]);setPresetsOpen(false);};
        if (draft.trim() && draft!==preset.goal) modal.confirm({title:"替换当前未发送的目标？",content:"会填入所选创作方向，你可以继续修改，之后再点击发送。",okText:"替换",cancelText:"保留",onOk:apply});else apply();
    };
    if (!open) return null;
    const button="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40";
    const composing = !active;
    const handoff = thread?.handoff;
    const presetButtons=<div className="grid grid-cols-2 gap-1">{agentPresets.map(preset=><button key={preset.id} type="button" disabled={busy||Boolean(active)||Boolean(pending)} className={`${button} flex-col items-start py-2 text-left`} onClick={()=>choosePreset(preset)}><span className="font-medium">{preset.title}</span><span className="text-[11px]" style={{color:theme.node.muted}}>{preset.description}</span></button>)}</div>;
    return <aside aria-label={standalone ? "创作对话" : "画布全能助手"} className={standalone ? "relative flex h-full min-h-0 w-full min-w-0 flex-col" : "relative z-20 flex h-full min-h-0 min-w-0 shrink-0 max-w-[90vw] lg:max-w-[50%] flex-col border-r max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:z-[70]"} style={{width:standalone ? undefined : width,background:theme.node.panel,borderColor:theme.node.stroke,color:theme.node.text}}>
        {!standalone && <div role="separator" aria-label="调整全能助手宽度" aria-orientation="vertical" aria-valuemin={panelMinWidth} aria-valuemax={panelMaxWidth} aria-valuenow={width} tabIndex={0} className="group absolute inset-y-0 right-0 z-20 w-3 translate-x-1/2 touch-none cursor-col-resize select-none focus-visible:outline focus-visible:outline-1" onPointerDown={event=>{if(event.button!==0)return;event.preventDefault();event.stopPropagation();event.currentTarget.setPointerCapture(event.pointerId);resizeStart.current={x:event.clientX,width};}} onPointerMove={event=>{if(resizeStart.current){event.stopPropagation();setWidth(resizeStart.current.width+event.clientX-resizeStart.current.x);}}} onPointerUp={event=>{event.stopPropagation();event.currentTarget.releasePointerCapture(event.pointerId);}} onLostPointerCapture={()=>{resizeStart.current=null;saveWidth();}} onKeyDown={event=>{const next=event.key==="Home"?panelMinWidth:event.key==="End"?panelMaxWidth:event.key==="ArrowLeft"?width-1:event.key==="ArrowRight"?width+1:undefined;if(next!==undefined){event.preventDefault();setWidth(next);saveWidth();}}}><span aria-hidden="true" className="pointer-events-none absolute inset-y-1/2 left-1/2 h-12 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" style={{background:theme.toolbar.itemHover}}/></div>}
        <header className="flex h-14 shrink-0 items-center gap-2 px-4"><Bot className="size-4"/><strong className="flex-1 text-sm">{standalone ? "创作对话" : "全能助手"}</strong>
            <Link className={button} onClick={() => useServerAgentStore.setState({ open: true })} to={standalone ? `/canvas/${projectId}` : `/create/${projectId}`}>{standalone ? "打开画布" : "对话视图"}</Link><CanvasServerAgentSessions disabled={busy||Boolean(pending)} onChanged={async()=>{
                void queryClient.invalidateQueries({ queryKey: creationHistory.queryKey });
                setThreads((await listAgentThreads(projectId)).threads);
            }}/><button type="button" title="新建会话" aria-label="新建会话" disabled={busy || Boolean(pending)} className={button} onClick={() => void act(createThread)}><Plus className="size-4"/></button>{!standalone && <button type="button" title="折叠全能助手" aria-label="折叠全能助手" className={button} onClick={toggle}><PanelLeftClose className="size-4"/></button>}</header>
        <div className="px-4 pb-3"><Select className="w-full" variant="borderless" showSearch optionFilterProp="label" aria-label="创作会话" placeholder="新会话" value={threadId} disabled={busy || Boolean(pending)} options={threads.map(item => ({label:item.title,value:item.id}))} onChange={id => useServerAgentStore.getState().select(projectId,id)}/></div>
        {handoff && <details className="mx-4 mb-3 max-h-[26vh] shrink-0 overflow-auto text-xs" style={{color:theme.node.muted}}>
            <summary className="cursor-pointer py-1">来自创作对话 · {handoff.references} 份参考 · {handoff.works} 件作品</summary>
            <div className="space-y-1.5 whitespace-pre-wrap break-words py-2 leading-5">
                {handoff.sessionId ? <Link className="underline underline-offset-2" to={`/create?session=${handoff.sessionId}&type=agent`}>{handoff.title} ↗</Link> : <p>{handoff.title}</p>}
                {handoff.brief?.brief && <p>{handoff.brief.brief}</p>}
                {handoff.brief?.approvedPlan && <p>{handoff.brief.approvedPlan}</p>}
                {handoff.plan?.map((step,index)=><p key={index}>{step.status==="completed" ? "已完成" : step.status==="in_progress" ? "进行中" : "待办"} · {step.title}</p>)}
                <p>可让助手按需把素材放到画布上。生成前仍需确认。</p>
            </div>
        </details>}
        {thread?.creativeState ? <details className="mx-4 mb-3 text-xs" style={{color:theme.node.muted}}><summary className="cursor-pointer">创作备忘 · {agentPhases[thread.creativeState.phase as keyof typeof agentPhases] || "待确认"}</summary><div className="space-y-1 pt-2 whitespace-pre-wrap">{thread.creativeState.brief?<p>{thread.creativeState.brief}</p>:null}{thread.creativeState.targetDurationSeconds?<p>目标时长：{thread.creativeState.targetDurationSeconds} 秒</p>:null}{thread.creativeState.approvedPlan?<p>{thread.creativeState.approvedPlan}</p>:null}</div></details> : null}
        <div ref={listRef} role="log" aria-label="助手对话" className={standalone ? "min-h-0 flex-1 overflow-y-auto px-4 pb-5 sm:px-8" : "min-h-0 flex-1 overflow-y-auto px-4 pb-4"} style={{overflowAnchor:"none"}} onScroll={trackScroll} aria-live="polite">
            <div ref={contentRef} className={standalone ? "space-y-6" : "space-y-4"}>
            {!thread?.items.length && handoff ? <p className="py-3 text-sm leading-6">可以接着「{handoff.title}」继续创作了。接下来想在画布上做什么？</p> : !thread?.items.length ? <div className="space-y-4 py-3"><div><p className="text-base font-medium">从一个想法开始</p><p className="mt-1 text-xs leading-6" style={{color:theme.node.muted}}>选中文本、图片或已有作品，再告诉我这次想完成什么。也可以选择一个方向开始。</p></div>{presetButtons}<p className="text-[11px]" style={{color:theme.node.muted}}>选择方向只填入目标，生成媒体前仍会展示具体确认。</p></div> : null}
            <CanvasServerAgentTimeline items={thread?.items||[]} onFocusNode={onFocusNode} onRetry={!active&&!pending&&!busy?retry:undefined}/>
            {thread && <AgentRunControls thread={thread} busy={busy || !!pending} act={act} onFocusNode={onFocusNode}
                draft={draft} afterAnswer={()=>setDraft("")} scrollToLatest={scrollToLatest}/>}
            </div>
        </div>
        <footer onDragOver={event=>{if(event.dataTransfer.types.includes("Files"))event.preventDefault();}} onDrop={event=>{if(event.dataTransfer.files.length){event.preventDefault();void pasteFiles(Array.from(event.dataTransfer.files));}}} className="space-y-2 border-t p-3" style={{borderColor:theme.node.stroke}}>
            {error ? <p role="alert" className="text-xs leading-5">{error}</p> : null}
            {pending ? <p className="text-xs">原提交尚未确认。已保留提交标识，请查询原会话或使用同一提交重试。</p> : null}
            {composing && selectedNodeIds.length > 0 || showLatest || active ? <div className="flex items-center justify-end gap-2 text-xs" style={{color:theme.node.muted}}>{composing && selectedNodeIds.length > 0 ? <span className="flex-1">已选 {selectedNodeIds.length} 个节点，将随消息引用</span> : null}{showLatest ? <button type="button" className={`${button} shrink-0`} onClick={scrollToLatest}><ArrowDown className="size-3"/>回到最新</button> : null}{active ? <button type="button" className={button} disabled={busy} onClick={() => void act(() => cancelAgentRun(active.id))}><Square className="size-3"/>停止助手</button> : null}</div> : null}
            {composing && <><div className="rounded-2xl border px-3 py-2.5" style={{borderColor:theme.node.stroke,background:theme.node.panel}}>
                    {referenceIds.length ? <div className="mb-2 flex flex-wrap gap-1">{referenceIds.map(id=>{const node=canvasNodes.find(node=>node.id===id);const title=node?.title||nodeLabels[node?.type||""]||"未命名节点";return <span key={id} className="inline-flex max-w-full items-center gap-1 rounded border border-current/15 px-1.5 py-1 text-[11px]" title={title}><Layers className="size-3 shrink-0"/><span className="max-w-40 truncate">{title}</span><button type="button" aria-label={`移除节点引用 ${title}`} disabled={busy||Boolean(active)||Boolean(pending)} onClick={()=>setReferenceIds(current=>current.filter(item=>item!==id))}><X className="size-3"/></button></span>;})}</div> : null}
                    {attachments.some(file=>file.kind==="image")&&!config?.imageModels.includes(model)?<p className="mb-2 text-[11px] leading-5" style={{color:theme.node.muted}}>当前推理模型不能读取图片画面；附件仍可作为生成参考，不会自动换模型。</p>:null}
                <Input.TextArea onKeyDown={event=>{
                    event.stopPropagation();
                    if(!isPlainEnterKey(event))return;
                    event.preventDefault();
                    if(!event.repeat && !busy && !active && !pending && config?.enabled && draft.trim() && model)send();
                }} onPaste={event=>{const files=clipboardFiles(event.clipboardData);if(files.length){event.preventDefault();void pasteFiles(files);}}} variant="borderless" aria-label="创作目标或补充信息" autoSize={{minRows:2,maxRows:6}} value={draft} disabled={busy || Boolean(pending)} onChange={event => setDraft(event.target.value)} placeholder={"告诉我这次要完成什么…  Shift + Enter 换行"}/>
                <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1">
                    <CanvasServerAgentAttachments value={attachments} onChange={setAttachments} disabled={busy||Boolean(active)||Boolean(pending)} inputCharacters={config?.inputCharacters} onBusyChange={setBusy}/>
                    <Popover trigger="click" placement="topLeft" content={<div className="w-64 max-w-[75vw]"><p className="mb-2 text-xs">选择要交给助手参考的画布节点</p><Select mode="multiple" size="small" className="w-full" aria-label="引用画布节点" placeholder="搜索并选择节点" value={referenceIds} disabled={busy||Boolean(active)||Boolean(pending)} optionFilterProp="label" options={canvasNodes.map(node=>({value:node.id,label:node.title||nodeLabels[node.type]||"未命名节点"}))} onChange={setReferenceIds}/></div>}>
                        <button type="button" title="引用画布节点" aria-label="引用画布节点" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40" disabled={busy||Boolean(active)||Boolean(pending)}><Layers className="size-4"/>{referenceIds.length ? <span className="text-[10px]">{referenceIds.length}</span> : null}</button>
                    </Popover>
                    <CanvasServerAgentSkills value={selectedSkills} onChange={setSelectedSkills} disabled={busy||Boolean(active)||Boolean(pending)}/>
                    <Popover trigger="click" placement="topLeft" open={presetsOpen} onOpenChange={setPresetsOpen} content={<div className="w-72 max-w-[75vw]" style={{color:theme.node.text}}>{presetButtons}</div>}><button type="button" title="选择创作方向" aria-label="创作方向" className="inline-flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40" disabled={busy||Boolean(active)||Boolean(pending)}><Sparkles className="size-4"/></button></Popover>
                    <AgentPreferences key={model} model={model}/>
                    <Select className="min-w-[92px] max-w-48 flex-1" size="small" variant="borderless" aria-label="助手推理模型" placeholder="推理模型" value={model || undefined} options={config?.models.map(value => ({label:value,value}))} onChange={setModel} disabled={busy || Boolean(pending)}/>
                    <Button shape="circle" className="!ml-auto !h-9 !w-9 !min-w-9 shrink-0" type="primary" aria-label={pending?"同一提交重试":"发送"} title={pending?"同一提交重试":"发送"} icon={<Send className="size-4"/>} disabled={busy || !config?.enabled || !pending && (!draft.trim() || !model)} onClick={send}/>
                </div>
            </div>
            <p className="text-[11px] leading-4" style={{color:theme.node.muted}}>{standalone ? "创作记录和画布按账号保存，生成前请核对参数和费用。" : "关闭面板后，助手仍会继续运行"}</p></>}
            {pending ? <button type="button" disabled={busy} className={button} onClick={() => void act(() => refresh())}>查询原提交</button> : null}
        </footer>
    </aside>;
}
