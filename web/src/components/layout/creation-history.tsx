import { useState } from "react";
import { App, Button, Checkbox, Input, Spin } from "antd";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PencilLine, Trash2 } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { cloudSession } from "@/services/api/cloud";
import { changeCreationSessions, fetchCreationSessions } from "@/services/api/creation-sessions";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";

export function useSessionActions(close?:()=>void,onChanged?:()=>void){
    const [params]=useSearchParams(),navigate=useNavigate();
    const user=cloudSession?.user.id,client=useQueryClient();
    const {modal,message}=App.useApp();
    const [busy,setBusy]=useState(false);
    const queryKey=["creation-sessions",user];
    const change=async(action:Parameters<typeof changeCreationSessions>[0])=>{
        setBusy(true);
        try{
            await changeCreationSessions(action);
            const current=params.get("session");
            if(action.action==="archive" && current && action.ids.includes(current)){navigate("/create",{replace:true});close?.();}
            await Promise.all([client.invalidateQueries({queryKey}),client.invalidateQueries({queryKey:["creation-feed",user,current]})]);
            onChanged?.();
        }catch(e){message.error(e instanceof Error?e.message:"操作失败");}
        finally{setBusy(false);}
    };
    const remove=(ids:string[])=>modal.confirm({title:"从创作记录移除 "+ids.length+" 条对话？",content:"移除后无法从列表恢复，已提交任务、作品和画布仍保留。",okText:"移除",okType:"danger",cancelText:"取消",onOk:()=>change({action:"archive",ids})});
    const rename=(id:string,current:string)=>{
        let title=current;
        modal.confirm({title:"重命名对话",icon:null,okText:"保存",cancelText:"取消",
            content:<Input autoFocus aria-label="对话名称" defaultValue={current} onChange={e=>{title=e.target.value.trim();}}/>,
            onOk:()=>{if(!title){message.warning("请输入对话名称");return Promise.reject();}return change({action:"rename",id,title});}});
    };
    return {change,rename,remove,busy,queryKey};
}

export function CreationHistory({close}:{close:()=>void}) {
    const [search,setSearch]=useState(""),[editing,setEditing]=useState(""),[title,setTitle]=useState("");
    const [selected,setSelected]=useState<string[]>([]);
    const held=useServerAgentStore(s=>s.pending);
    const {queryKey,change,busy,remove}=useSessionActions(close,()=>{setSelected([]);setEditing("");});
    const query=useQuery({queryKey,queryFn:({signal})=>fetchCreationSessions(signal),refetchOnMount:"always"});
    const rows=query.data?.sessions.filter(item=>item.title.toLowerCase().includes(search.trim().toLowerCase()))??[];
    return <div className="space-y-3">
        <div className="flex items-center gap-2">
            <Input placeholder="搜索对话标题" allowClear value={search} onChange={e=>{setSearch(e.target.value);setSelected([]);}}/>
            <Button danger disabled={!selected.length||busy} onClick={()=>remove(selected)}>移除{selected.length?" ("+selected.length+")":""}</Button>
        </div>
        {query.isPending?<Spin/>:query.isError?<Button onClick={()=>query.refetch()}>加载失败，重试</Button>:!rows.length?<p className="py-8 text-center text-muted-foreground">暂无匹配对话</p>:null}
        {rows.map(item=>{
            const locked=!!item.activeRunId||busy||Object.values(held).some(p=>p.threadId===item.threadId);
            return <div key={item.id} className="flex items-center gap-2 border-b border-border py-2">
                <Checkbox aria-label={"选择 "+item.title} disabled={locked} checked={selected.includes(item.id)} onChange={e=>setSelected(e.target.checked?[...selected,item.id]:selected.filter(x=>x!==item.id))}/>
                {editing===item.id?<form className="flex min-w-0 flex-1 gap-1" onSubmit={e=>{e.preventDefault();if(title.trim()&&!busy)void change({action:"rename",id:item.id,title:title.trim()});}}>
                    <Input autoFocus value={title} aria-label="对话名称" onChange={e=>setTitle(e.target.value)}/>
                    <Button htmlType="submit" loading={busy}>保存</Button><Button onClick={()=>setEditing("")}>取消</Button>
                </form>:<>
                    <Link className="min-w-0 flex-1" onClick={close} to={"/create?session="+item.id+"&type="+item.kind}>
                        <p className="truncate font-medium">{item.title}</p>
                        <p className="text-xs text-muted-foreground">{new Date(item.updated).toLocaleString()} · {item.turns} 轮生成{item.activeRunId?" · 助手处理中":""}</p>
                    </Link>
                    <Button type="text" icon={<PencilLine size={15}/>} aria-label="重命名" onClick={()=>{setTitle(item.title);setEditing(item.id);}}/>
                    <Button type="text" icon={<Trash2 size={15}/>} aria-label="移除对话" disabled={locked} onClick={()=>remove([item.id])}/>
                </>}
            </div>;
        })}
    </div>;
}
