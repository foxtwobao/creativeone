import { useState } from "react";
import { Button, Image, Input, Pagination, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ChevronDown, Database, RefreshCw } from "lucide-react";
import { fetchStorageUsage, type StoredMedia } from "@/services/api/storage-usage";
import { cloudSession } from "@/services/api/cloud";
import { formatBytes } from "@/lib/image-utils";
import { useConfigStore } from "@/stores/use-config-store";

const kinds=["图片","视频","音频","其他"];
const kindOf=(file:StoredMedia)=>file.mimeType.startsWith("image/")?"图片":file.mimeType.startsWith("video/")?"视频":file.mimeType.startsWith("audio/")?"音频":"其他";

export function StorageUsage(){
    const [open,setOpen]=useState(false),[kind,setKind]=useState("全部"),[keyword,setKeyword]=useState("");
    const [page,setPage]=useState(1),[size,setSize]=useState(10);
    const query=useQuery({queryKey:["storage-usage",cloudSession?.user.id],enabled:open,queryFn:({signal})=>fetchStorageUsage(signal)});
    const files=query.data?.files ?? [];
    const filtered=files.filter(f=>(kind==="全部"||kindOf(f)===kind)&&[f.key,...f.locations.map(l=>l.title)].some(t=>t.toLowerCase().includes(keyword.trim().toLowerCase())));
    const current=Math.min(page,Math.ceil(filtered.length/size)||1);
    return <section className="min-w-0 rounded-2xl border border-border/60 p-4">
        <button type="button" aria-expanded={open} onClick={()=>setOpen(!open)} className="flex w-full items-center gap-2 text-sm font-medium">
            <Database size={16}/>云端存储<span className="ml-auto text-xs text-muted-foreground">{query.data?formatBytes(files.reduce((n,f)=>n+f.bytes,0))||"0 B":"查看占用和引用位置"}</span>
            <ChevronDown size={15} className={open?"rotate-180":""}/>
        </button>
        {open && <div className="mt-4 space-y-3">
            {query.isLoading && <Spin/>}
            {query.isError && <p role="alert">暂时无法读取存储用量</p>}
            <div className="flex flex-wrap gap-2">{["全部",...kinds].map(label=>{
                const subset=label==="全部"?files:files.filter(f=>kindOf(f)===label);
                return <button type="button" key={label} aria-pressed={kind===label} onClick={()=>{setKind(label);setPage(1);}}
                    className="flex-1 whitespace-nowrap rounded-lg px-3 py-2 text-left text-xs hover:bg-muted aria-pressed:bg-muted">
                    {label} · {subset.length}<strong className="block pt-1 tabular-nums">{formatBytes(subset.reduce((n,f)=>n+f.bytes,0))||"0 B"}</strong>
                </button>;
            })}</div>
            <div className="flex gap-2"><Input allowClear placeholder="搜索文件标识、画布或对话名称" value={keyword} onChange={e=>{setKeyword(e.target.value);setPage(1);}}/>
                <Button loading={query.isFetching} onClick={()=>void query.refetch()} icon={<RefreshCw size={14}/>}>刷新</Button></div>
            <div className="divide-y divide-border">{filtered.slice((current-1)*size,current*size).map(file=>
                <div key={file.url} className="flex items-start gap-3 py-3 text-xs">
                    {kindOf(file)==="图片" ? <Image width={44} height={44} src={file.url+"?preview=1"} preview={{src:file.url}} alt="文件预览" className="rounded-md object-cover"/> :
                        <span className="grid size-11 shrink-0 place-items-center rounded-md bg-muted">{kindOf(file)}</span>}
                    <div className="min-w-0 flex-1"><div className="flex justify-between gap-2"><a className="truncate hover:underline" title={file.key} href={file.url} target="_blank" rel="noreferrer">{file.key}</a>
                        <span className="shrink-0 tabular-nums">{formatBytes(file.bytes)}</span></div>
                        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">{file.locations.length ? file.locations.map(loc=>
                            <Link key={loc.to} className="max-w-full truncate hover:text-foreground hover:underline" title={loc.title} to={loc.to}
                                onClick={()=>useConfigStore.getState().setConfigDialogOpen(false)}>{loc.kind} · {loc.title} ↗</Link>) : "未发现可打开的画布、对话或素材引用"}</div>
                    </div>
                </div>)}</div>
            {!filtered.length && query.data && <p className="text-center text-sm text-muted-foreground">没有匹配文件</p>}
            <Pagination size="small" hideOnSinglePage total={filtered.length} pageSize={size} current={current} onChange={(n,s)=>{setPage(n);setSize(s);}}/>
            <p className="text-xs leading-5 text-muted-foreground">按当前账号的原文件统计，同一文件被多处引用只计算一次。历史任务和撤销记录也可能保留文件。</p>
        </div>}
    </section>;
}
