import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { App, Empty, Input, Modal, Pagination, Tag } from "antd";
import { useQuery } from "@tanstack/react-query";
import { cloudSession } from "@/services/api/cloud";
import { fetchWorkFolders, fetchWorks } from "@/services/api/tasks";
import { generationPrompt } from "../../../../shared/generation-request";
import { taskMedia, workKinds, type Work } from "../../../../shared/works";
import { imagePreviewUrl } from "@/services/image-storage";
import { ArrowLeft, Folder, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { getImagePreviewRevision, subscribeImagePreviews } from "@/services/image-storage";
import { assetCoverUrl, useAssetStore, type Asset } from "@/stores/use-asset-store";

export type InsertAssetPayload = { kind: "text"; content: string; title: string } | { kind: "image"; dataUrl: string; title: string; storageKey?: string } | { kind: "audio"; url: string; title: string; storageKey?: string; mimeType?: string; durationMs?: number; bytes?: number } | { kind: "video"; url: string; title: string; storageKey?: string; width?: number; height?: number; durationMs?:number; mimeType?:string };

type Props = {
    open: boolean;
    defaultTab?: string;
    includeAudio?: boolean;
    onInsert: (payload: InsertAssetPayload) => void;
    onClose: () => void;
};

export function AssetPickerModal({ open, onInsert, onClose, includeAudio = false }: Props) {
    const { t } = useTranslation();
    return (
        <Modal title={t("canvas.assetPicker.title")} open={open} onCancel={onClose} footer={null} width={860} destroyOnHidden styles={{ body: { padding: "0 24px 24px", minHeight: 480 } }}>
            <WorkSource onInsert={onInsert} includeAudio={includeAudio}>
                <MyAssetsTab onInsert={onInsert} includeAudio={includeAudio} />
            </WorkSource>
        </Modal>
    );
}

export function buildInsertPayload(asset: Asset): InsertAssetPayload {
    if (asset.kind === "audio") return { kind: "audio", title: asset.title, ...asset.data };
    if (asset.kind === "text") return { kind: "text", content: asset.data.content, title: asset.title };
    if (asset.kind === "video") return { kind: "video", title: asset.title, ...asset.data };
    return { kind: "image", dataUrl: asset.data.dataUrl, storageKey: asset.data.storageKey, title: asset.title };
}

const PAGE_SIZE = 8;

function workFiles(work:Work):InsertAssetPayload[]{
    if(work.asset)return [buildInsertPayload(work.asset)];
    const task=work.task;
    if(!task)return [];
    const title=task.title||generationPrompt(task.request||{})||task.model;
    if(work.kind==="text")return task.result?.text?[{kind:"text",title,content:task.result.text}]:[];
    return taskMedia(task).map(file=>work.kind==="image"
        ? {kind:"image",title,dataUrl:file.url,storageKey:file.storageKey}
        : {kind:work.kind as "video"|"audio",title,...file});
}

export function WorkSource({onInsert,includeAudio,children}:{onInsert:Props["onInsert"];includeAudio:boolean;children:React.ReactNode}){
    const [browse,setBrowse]=useState(false);
    return <div className="flex h-full min-h-0 flex-col">
        <div className="mx-2 mb-3 flex gap-4 border-b border-border text-sm">
            {["我的素材","作品文件夹"].map((label,index)=><button key={label} type="button" aria-pressed={browse===!!index}
                className={cn("border-b-2 py-2",browse===!!index?"border-current font-medium":"border-transparent text-muted-foreground hover:text-foreground")}
                onClick={()=>setBrowse(!!index)}>{label}</button>)}
        </div>
        {browse?<FolderContents includeAudio={includeAudio} onInsert={onInsert}/>:children}
    </div>;
}

function FolderContents({onInsert,includeAudio}:Required<Pick<Props,"onInsert"|"includeAudio">>){
    const user=cloudSession?.user.id;
    const [folder,setFolder]=useState(""),[page,setPage]=useState(1),[keyword,setKeyword]=useState("");
    const folders=useQuery({queryKey:["work-folders",user],queryFn:({signal})=>fetchWorkFolders(signal)});
    const params=new URLSearchParams({view:"works",page:String(page),pageSize:String(PAGE_SIZE),keyword,...folder?{folder}:{}});
    const works=useQuery({queryKey:["works","picker",user,params.toString()],queryFn:({signal})=>fetchWorks(params,signal)});
    const open=(id:string)=>{setFolder(id);setPage(1);setKeyword("");};
    const nodes=folders.data?.folders??[],current=nodes.find(f=>f.id===folder);
    const children=nodes.filter(f=>(f.parentId??"")===folder);
    const files=works.data?.works.flatMap(workFiles)??[];
    const total=works.data?.total??0;
    return <div className="@container min-h-0 flex-1 space-y-3 overflow-y-auto px-2 pb-3 text-sm">
        <div className="flex items-center gap-2">
            {folder && <button type="button" aria-label="上一级文件夹" onClick={()=>open(current?.parentId??"")}><ArrowLeft size={16}/></button>}
            <span className="min-w-0 flex-1 truncate font-medium">{current?.title||(folder==="unfiled"?"未分类":"全部作品")}</span>
            {works.data && <span className="text-xs text-muted-foreground">{total} 项</span>}
        </div>
        <Input placeholder="搜索作品" allowClear value={keyword} onChange={e=>{setKeyword(e.target.value);setPage(1);}}/>
        <div className="grid gap-1 @md:grid-cols-2">
            {(folder?children:[...children,{title:"未分类",id:"unfiled"}]).map(child=><button type="button" key={child.id}
                className="flex min-w-0 items-center gap-2 rounded-md p-2 text-left hover:bg-muted" onClick={()=>open(child.id)}>
                <Folder size={15} className="shrink-0"/><span className="truncate">{child.title}</span>
            </button>)}
        </div>
        {folders.isError||works.isError?<button type="button" onClick={()=>{void folders.refetch();void works.refetch();}}>加载失败，重试</button>:
            works.isPending?<p>加载中…</p>:!files.length?<p className="text-muted-foreground">暂无作品</p>:null}
        <div className="grid grid-cols-2 gap-2 @md:grid-cols-4">
            {files.map((file,index)=>{
                const url=file.kind==="image"?file.dataUrl:file.kind==="video"?file.url:undefined;
                return <button key={index} type="button" title={file.title} disabled={!includeAudio && file.kind==="audio"}
                    onClick={()=>onInsert(file)} className="min-w-0 rounded-lg p-1 text-left hover:bg-muted disabled:opacity-50">
                    {url?<img loading="lazy" src={imagePreviewUrl(url)} className="aspect-[4/3] w-full rounded-md object-cover" alt={workKinds[file.kind]}/>:
                        <span className="grid aspect-[4/3] place-items-center rounded-md border border-border text-xs">{workKinds[file.kind]}</span>}
                    <span className="mt-1 block truncate text-xs">{file.title}</span>
                </button>;
            })}
        </div>
        <Pagination simple size="small" hideOnSinglePage current={page} total={total} pageSize={PAGE_SIZE} onChange={setPage}/>
    </div>;
}

const kindOptions = ["all", "text", "image", "video", "audio"];

function PickerCard({ title, kind, cover, onClick }: { title: string; kind: string; cover: string; onClick: () => void }) {
    const { t } = useTranslation();
    return (
        <button
            type="button"
            className="group relative cursor-pointer overflow-hidden rounded-lg border border-stone-200 bg-white text-left transition hover:border-stone-400 hover:shadow-md dark:border-stone-700 dark:bg-stone-900 dark:hover:border-stone-500"
            onClick={onClick}
        >
            {cover ? (
                <img src={cover} alt={title} className="aspect-[4/3] w-full object-cover" />
            ) : (
                <div className="flex aspect-[4/3] items-center justify-center bg-stone-100 p-3 text-center text-xs leading-5 text-stone-500 dark:bg-stone-800 dark:text-stone-400">{title}</div>
            )}
            <div className="p-2.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="line-clamp-1 text-xs font-medium text-stone-800 dark:text-stone-200">{title}</span>
                    <Tag className="m-0 shrink-0 text-[10px]">{t(`assets.kinds.${kind}`)}</Tag>
                </div>
            </div>
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-stone-950/0 text-sm font-medium text-white opacity-0 transition group-hover:bg-stone-950/55 group-hover:opacity-100">{t("canvas.assetPicker.insert")}</div>
        </button>
    );
}

function MyAssetsTab({ onInsert, includeAudio }: { onInsert: (payload: InsertAssetPayload) => void; includeAudio: boolean }) {
    const { message } = App.useApp();
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const assets = useAssetStore((state) => state.assets);
    const load = useAssetStore((state) => state.load);
    useEffect(() => { void load().catch((error) => message.error(error instanceof Error ? error.message : "素材加载失败")); }, [load, message]);
    const [keyword, setKeyword] = useState("");
    const [kindFilter, setKindFilter] = useState("all");
    const [page, setPage] = useState(1);

    const filtered = useMemo(() => {
        const query = keyword.trim().toLowerCase();
        return assets
            .filter((a) => includeAudio || a.kind !== "audio")
            .filter((a) => kindFilter === "all" || a.kind === kindFilter)
            .filter((a) => !query || [a.title, ...(a.tags || [])].join(" ").toLowerCase().includes(query));
    }, [assets, keyword, kindFilter, includeAudio]);

    const visible = useMemo(() => filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), [filtered, page]);

    useEffect(() => {
        const maxPage = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
        setPage((v) => Math.min(v, maxPage));
    }, [filtered.length]);

    const handleInsert = (asset: Asset) => onInsert(buildInsertPayload(asset));

    return (
        <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
                <Input
                    className="w-56"
                    size="small"
                    prefix={<Search className="size-3.5 text-stone-400" />}
                    placeholder={t("canvas.assetPicker.search")}
                    value={keyword}
                    allowClear
                    onChange={(e) => {
                        setPage(1);
                        setKeyword(e.target.value);
                    }}
                />
                <div className="flex gap-1.5">
                    {kindOptions.filter((kind) => includeAudio || kind !== "audio").map((option) => (
                        <Tag.CheckableTag
                            key={option}
                            checked={kindFilter === option}
                            className={cn("prompt-filter-tag", kindFilter === option && "is-active")}
                            onChange={() => {
                                setPage(1);
                                setKindFilter(option);
                            }}
                        >
                            {option === "all" ? t("common.all") : t(`assets.kinds.${option}`)}
                        </Tag.CheckableTag>
                    ))}
                </div>
            </div>

            {visible.length ? (
                <div className="grid grid-cols-4 gap-3">
                    {visible.map((asset) => (
                        <PickerCard key={asset.id} title={asset.title} kind={asset.kind} cover={assetCoverUrl(asset)} onClick={() => handleInsert(asset)} />
                    ))}
                </div>
            ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("canvas.assetPicker.empty")} className="py-12" />
            )}

            {filtered.length > PAGE_SIZE && (
                <div className="flex justify-center">
                    <Pagination size="small" current={page} pageSize={PAGE_SIZE} total={filtered.length} onChange={setPage} showSizeChanger={false} />
                </div>
            )}
        </div>
    );
}
