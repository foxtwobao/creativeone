// Adapted from the v1 workbench sidebar. The server owns both lists and all conversation content.
import { App, Drawer, Dropdown } from "antd";
import { CreationHistory, useSessionActions } from "./creation-history";
import { useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, MessageSquare, PanelsTopLeft, Ellipsis, Plus, PencilLine, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { cloudSession } from "@/services/api/cloud";
import { fetchCreationSessions } from "@/services/api/creation-sessions";
import { creationHistory } from "@/services/api/server-agent";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";

const item = "flex h-9 items-center gap-2 rounded-md px-2 text-sm text-muted-foreground transition hover:bg-foreground/[0.045] hover:text-foreground";
const active = "bg-foreground/[0.07] font-medium text-foreground";

export function WorkbenchHistory({ section, onSelect }: { section?: "create" | "canvas"; onSelect?: () => void }) {
    const navigate = useNavigate();
    const {message}=App.useApp();
    const [all,setAll]=useState(false);
    const {rename,remove,busy}=useSessionActions(onSelect);
    const [creating,setCreating]=useState(false);
    const createCanvas=async()=>{
        if(creating)return;
        setCreating(true);
        try{
            const canvas=useCanvasStore.getState();
            const id=await canvas.createProject("画布 "+(canvas.projects.length+1));
            navigate("/canvas/"+id);onSelect?.();
        }catch(error){message.error(error instanceof Error?error.message:"新建画布失败");}
        finally{setCreating(false);}
    };
    const { pathname, search } = useLocation();
    const currentSession = new URLSearchParams(search).get("session");
    const sessions = useQuery({
        queryKey: ["creation-sessions", cloudSession?.user.id], enabled: section !== "canvas",
        queryFn: ({ signal }) => fetchCreationSessions(signal),
    });
    const history = useQuery({ ...creationHistory, queryKey: [...creationHistory.queryKey, cloudSession?.user.id], enabled: section !== "canvas" });
    const selected = useServerAgentStore(state => state.threadIds);
    const held = useServerAgentStore(state => state.pending);
    const projects = useCanvasStore(state => state.projects);
    const hydrated = useCanvasStore(state => state.hydrated);
    const sorted = useMemo(() => [...projects].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [projects]);
    const deleted = useCanvasStore(state => state.deletedProjects);
    const threads = history.data?.threads.filter(thread => !deleted.some(project => project.id === thread.projectId));
    const list = section ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3" : "max-h-48 overflow-y-auto";
    return <div className={section ? "rounded-2xl border border-border bg-background p-4" : "mt-5 space-y-4 px-1"}>
        {section !== "canvas" && <section>
            <div className="mb-1 flex items-center gap-2 pl-2 text-xs font-medium text-muted-foreground">
                <Link to="/create" onClick={onSelect} className="flex-1 py-2 hover:text-foreground">创作对话</Link>
                <button aria-label="查看全部创作对话" onClick={()=>setAll(true)} className="hover:text-foreground">全部</button>
                <Link aria-label="新建创作对话" title="新建创作对话" to="/create" onClick={onSelect} className="rounded-md p-1.5 hover:bg-muted hover:text-foreground"><Plus size={15}/></Link>
            </div>
            {all && <Drawer open title="创作记录" size="min(480px, 100vw)" onClose={()=>setAll(false)}>
                <CreationHistory close={()=>{setAll(false);onSelect?.();}}/>
            </Drawer>}
            <div className={list}>
                {sessions.isError && <button className={item} onClick={() => void sessions.refetch()}>重新加载创作记录</button>}
                {sessions.data?.sessions?.map(session => <div key={session.id} className={cn("group flex min-w-0 items-center rounded-md hover:bg-muted",currentSession===session.id && active)}>
                    <Link title={session.title} onClick={onSelect} className={cn(item,"min-w-0 flex-1 hover:bg-transparent")}
                        to={"/create?session=" + session.id + "&type=" + session.kind}>
                        <MessageSquare size={14} className="shrink-0"/>
                        <span className="min-w-0 flex-1 truncate">{session.title}</span>
                        {!!session.turns && <span className="text-xs tabular-nums opacity-60">{session.turns}</span>}
                    </Link>
                    <Dropdown trigger={["click"]} menu={{items:[
                        {key:"rename",label:"重命名",icon:<PencilLine size={14}/>,disabled:busy},
                        {key:"remove",label:"移除对话",icon:<Trash2 size={14}/>,danger:true,
                            disabled:busy||!!session.activeRunId||Object.values(held).some(p=>p.threadId===session.threadId)},
                    ],onClick:({key})=>{if(key==="rename")rename(session.id,session.title);else remove([session.id]);}}}>
                        <button type="button" className="mr-1 rounded-md p-1.5 text-muted-foreground hover:bg-background hover:text-foreground" aria-label={"管理对话 "+session.title}><Ellipsis size={16}/></button>
                    </Dropdown>
                </div>)}
                {history.isError ? <button className={item} onClick={() => void history.refetch()}>加载失败，重试</button> : threads?.length ? threads.map(thread => {
                    const to = `/create/${thread.projectId}`;
                    const locked = held[thread.projectId] && held[thread.projectId].threadId !== thread.id;
                    return <button key={thread.id} disabled={locked} title={locked ? "请先确认该画布上次提交的结果" : thread.title}
                        className={cn(item, "w-full min-w-0 text-left disabled:opacity-50", pathname === to && selected[thread.projectId] === thread.id && active)}
                        onClick={() => {
                            useServerAgentStore.getState().select(thread.projectId, thread.id);
                            onSelect?.();
                            navigate(to + "?thread=" + encodeURIComponent(thread.id));
                        }}>
                        <MessageSquare className="size-3.5 shrink-0 opacity-55" />
                        <span className="min-w-0 flex-1 truncate">{thread.title || "新对话"}</span>
                    </button>;
                }) : sessions.data?.sessions?.length ? null : <p className={item}>{history.isPending ? "加载中…" : "还没有创作对话"}</p>}
            </div>
        </section>}
        {section !== "create" && <section>
            <div className="mb-1 flex items-center gap-2 pl-2 text-xs font-medium text-muted-foreground">
                <Link to="/canvas?library=1" onClick={onSelect} className="flex flex-1 items-center gap-1 py-2 hover:text-foreground">最近画布<ArrowUpRight size={14}/></Link>
                <button type="button" disabled={creating||!hydrated} aria-label="快速新建画布" title="新建画布" className="rounded-md p-1.5 hover:bg-muted hover:text-foreground" onClick={createCanvas}><Plus size={15}/></button>
            </div>
            <div className={list}>
                {sorted.length ? sorted.map(project => <Link key={project.id} to={`/canvas/${project.id}`} className={cn(item, "min-w-0")} title={project.title}>
                    <PanelsTopLeft className="size-3.5 shrink-0 opacity-55" />
                    <span className="min-w-0 flex-1 truncate">{project.title}</span>
                    <span className="text-xs tabular-nums opacity-60">{project.nodeCount}</span>
                </Link>) : <p className={item}>{hydrated ? "还没有画布" : "加载中…"}</p>}
            </div>
        </section>}
    </div>;
}
