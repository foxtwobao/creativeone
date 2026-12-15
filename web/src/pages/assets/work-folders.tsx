import { App, Button, Input, Modal, Select } from "antd";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { FolderPlus, PencilLine, Trash2 } from "lucide-react";
import { cloudSession } from "@/services/api/cloud";
import { changeWorkFolder,fetchWorkFolders } from "@/services/api/tasks";

export function WorkFolders({folder,open,selected,select,sort,setSort}:{sort:string;setSort:(value:string)=>void;folder:string;open:(id:string)=>void;selected:string[]|null;select:(ids:string[]|null)=>void}){
    const {message,modal}=App.useApp(),client=useQueryClient();
    const queryKey=["work-folders",cloudSession?.user.id];
    const query=useQuery({queryKey,queryFn:({signal})=>fetchWorkFolders(signal)});
    const folders=query.data?.folders??[],byId=new Map(folders.map(f=>[f.id,f]));
    const current=byId.get(folder);
    const [dialog,setDialog]=useState<"create"|"rename"|"move"|"reparent">(),[name,setName]=useState(""),[to,setTo]=useState("unfiled"),[busy,setBusy]=useState(false);
    const isMove=dialog==="move"||dialog==="reparent";
    const destinations=[{label:"顶层目录",value:"unfiled"}];
    const options=folders.map(f=>{
        let label=f.title,parent=f.parentId,blocked=f.id===folder;
        while(parent){const item=byId.get(parent);if(!item)break;blocked ||= item.id===folder;label=item.title+" / "+label;parent=item.parentId;}
        if(!blocked)destinations.push({label,value:f.id});
        return {label,value:f.id};
    });
    options.unshift({label:"未分类",value:"unfiled"});
    const save=async(change:Parameters<typeof changeWorkFolder>[0])=>{
        setBusy(true);
        try{
            await changeWorkFolder(change);
            if(change.action==="delete")open("");
            setDialog(undefined);select(null);
            await Promise.all([client.invalidateQueries({queryKey}),client.invalidateQueries({queryKey:["works"]})]);
        }catch(error){message.error(error instanceof Error?error.message:"文件夹操作失败");}
        finally{setBusy(false);}
    };
    return <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="作品文件夹" className="w-48" value={folder} onChange={open} loading={query.isPending} options={[{value:"",label:"全部文件夹"},...options]}/>
        <Select aria-label="作品排序" className="w-32" value={sort} onChange={setSort}
            options={[{value:"newest",label:"最新添加"},{value:"oldest",label:"最早添加"},{value:"name",label:"按名称排序"}]}/>
        <Button icon={<FolderPlus size={15}/>} onClick={()=>{setName("");setDialog("create");}}>{current?"新建子文件夹":"新建文件夹"}</Button>
        {current && <>
            <Button aria-label="重命名文件夹" icon={<PencilLine size={15}/>} onClick={()=>{setName(current.title);setDialog("rename");}}/>
            <Button onClick={()=>{setTo(current.parentId??"unfiled");setDialog("reparent");}}>移动文件夹</Button>
            <Button aria-label="删除文件夹" icon={<Trash2 size={15}/>} onClick={()=>modal.confirm({title:"删除「"+current.title+"」？",content:"作品回到未分类，子文件夹移到顶层。不会删除作品。",okText:"删除",cancelText:"取消",onOk:()=>save({action:"delete",id:current.id})})}/>
        </>}
        <Button onClick={()=>select(selected?null:[])}>{selected?"取消选择":"批量整理"}</Button>
        {selected && <Button type="primary" disabled={!selected.length} onClick={()=>{setTo("unfiled");setDialog("move");}}>移动 {selected.length} 项</Button>}
        {query.isError && <Button onClick={()=>query.refetch()}>重新加载文件夹</Button>}
        <Modal open={!!dialog} title={dialog==="reparent"?"移动文件夹到":dialog==="move"?"移动到":dialog==="rename"?"重命名文件夹":"新建文件夹"} confirmLoading={busy}
            onCancel={()=>setDialog(undefined)} okText="确定" cancelText="取消" okButtonProps={{disabled:!isMove&&!name.trim()||dialog==="reparent"&&to===(current?.parentId??"unfiled")}}
            onOk={()=>dialog==="reparent"?save({action:"reparent",id:folder,parentId:to==="unfiled"?null:to}):dialog==="move"?save({action:"move",works:selected!,folderId:to==="unfiled"?null:to}):dialog==="rename"?save({action:"rename",id:folder,title:name}):save({action:"create",title:name,parentId:current?.id??null})}>
            {isMove?<Select aria-label="目标目录" className="w-full" options={dialog==="reparent"?destinations:options} value={to} onChange={setTo}/>:<Input aria-label="文件夹名称" value={name} onChange={e=>setName(e.target.value)}/>}
        </Modal>
    </div>;
}
