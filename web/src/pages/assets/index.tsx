import { normalizeMediaFile } from "@/lib/media-source";
import { WorkFolders } from "./work-folders";
import { Copy, Download, PencilLine, Search, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, App, Button, Card, Drawer, Empty, Form, Image, Input, Modal, Pagination, Select, Space, Tabs, Tag, Typography } from "antd";
import { useSearchParams } from "react-router-dom";
import { saveAs } from "file-saver";
import { useTranslation } from "react-i18next";

import { useAudioPlayback } from "@/hooks/use-audio-playback";
import { useCopyText } from "@/hooks/use-copy-text";
import { formatBytes, readFileAsDataUrl } from "@/lib/image-utils";
import { getMediaBlob } from "@/services/file-storage";
import { getImageBlob, getImagePreviewRevision, subscribeImagePreviews, uploadImage } from "@/services/image-storage";
import { cn } from "@/lib/utils";
import { archiveMedia, assetCoverUrl, useAssetStore, type Asset, type AssetKind, type ImageAsset } from "@/stores/use-asset-store";
import { exportAssets, readAssetPackage } from "./asset-transfer";
import { workKinds, type Work, type WorkKind } from "./works";
import { AudioWorkCard } from "@/pages/audio/audio-work-card";
import { TaskCard } from "./task-card";
import { useWorkTasks } from "./use-work-tasks";
import { removeTaskFromWorks } from "@/services/api/tasks";
import { exportSelectedWorks } from "@/services/api/assets";
import { WorkCanvasModal } from "./work-canvas-modal";
import { features } from "@/constant/features";

type AssetFormValues = {
    kind: AssetKind;
    title: string;
    coverUrl: string;
    tags: string[];
    source?: string;
    note?: string;
    content?: string;
};

type ImageDraft = ImageAsset["data"] | null;

const kindOptions = ["all", "image", "video", "audio", "text"] as const;

export default function AssetsPage() {
    const { message, modal } = App.useApp();
    const queryClient = useQueryClient();
    const { t } = useTranslation();
    const copyText = useCopyText();
    const [form] = Form.useForm<AssetFormValues>();
    const coverInputRef = useRef<HTMLInputElement>(null);
    const imageInputRef = useRef<HTMLInputElement>(null);
    const onPlay = useAudioPlayback();
    const assetInputRef = useRef<HTMLInputElement>(null);
    const mediaInputRef = useRef<HTMLInputElement>(null);
    const addAsset = useAssetStore((state) => state.addAsset);
    const updateAsset = useAssetStore((state) => state.updateAsset);
    const removeAsset = useAssetStore((state) => state.removeAsset);
    const [keyword, setKeyword] = useState("");
    const [searchParams, setSearchParams] = useSearchParams();
    const requestedKind = searchParams.get("kind");
    const kindFilter = kindOptions.includes(requestedKind as typeof kindOptions[number]) ? requestedKind as WorkKind | "all" : "all";
    const setKindFilter = (kind: WorkKind | "all") => setSearchParams((params) => { const next = new URLSearchParams(params); if (kind === "all") next.delete("kind"); else next.set("kind", kind); return next; });
    const taskView = searchParams.get("view") === "tasks";
    const [audioCategory, setAudioCategory] = useState("all");
    const [dragging,setDragging]=useState(false);
    const [exporting,setExporting]=useState(false);
    const [progress,setProgress]=useState("");
    const [failures,setFailures]=useState<{file:File;reason:string}[]>([]);
    const [retryFolder,setRetryFolder]=useState("");
    const importing=useRef(false);
    const [statusFilter, setStatusFilter] = useState("all");
    const [sourceFilter, setSourceFilter] = useState<Work["source"] | "all">("all");
    const [canvasWork, setCanvasWork] = useState<Work | null>(null);
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(10);
    const [editingAsset, setEditingAsset] = useState<Asset | null>(null);
    const [isAssetOpen, setIsAssetOpen] = useState(false);
    const [previewAsset, setPreviewAsset] = useState<Asset | null>(null);
    const [deletingAsset, setDeletingAsset] = useState<Asset | null>(null);
    const [formKind, setFormKind] = useState<AssetKind>("text");
    const [imageDraft, setImageDraft] = useState<ImageDraft>(null);
    const coverUrl = Form.useWatch("coverUrl", form) || "";
    const title = Form.useWatch("title", form) || "";
    const tags = Form.useWatch("tags", form) || [];
    const content = Form.useWatch("content", form) || "";

    const [folder,setFolder]=useState("");
    const [selectedWorks,selectWorks]=useState<Work[]|null>(null);
    const [sort,setSort]=useState("newest");
    useEffect(()=>selectWorks(null),[taskView,kindFilter,audioCategory,sourceFilter,keyword,folder]);
    const worksQuery = new URLSearchParams({ sort:taskView?"newest":sort, ...(!taskView&&folder?{folder}:{}), page: String(page), pageSize: String(pageSize), view: taskView ? "tasks" : "works", kind: kindFilter, audioCategory: kindFilter === "audio" ? audioCategory : "all", status: statusFilter, source: sourceFilter, keyword }).toString();
    const { works: visibleAssets, total: totalWorks, activeTasks, error: taskError, loading: tasksLoading, load: loadTasks } = useWorkTasks(worksQuery);
    const processingCount = activeTasks.length;
    useEffect(() => { if (!tasksLoading && !taskError) setPage((value) => Math.min(value, Math.max(1, Math.ceil(totalWorks/pageSize)))); }, [totalWorks, pageSize, tasksLoading, taskError]);

    const openCreate = () => {
        setEditingAsset(null);
        setImageDraft(null);
        setFormKind("text");
        form.setFieldsValue({ kind: "text", title: "", coverUrl: "", tags: [], source: t("assets.manual"), note: "", content: "" });
        setIsAssetOpen(true);
    };

    const refreshWorks = async () => {
        try {
            await loadTasks();
        } catch (error) { message.error(error instanceof Error ? error.message : "作品刷新失败"); }
    };

    const importMedia=async(files:File[],target=folder)=>{
        if(!files.length || importing.current)return;
        importing.current=true;
        setRetryFolder(target);
        setFailures([]);
        const failed:{file:File;reason:string}[]=[];
        let reused=0;
        try {
            for(const [i,entry] of files.entries()){
                const file=normalizeMediaFile(entry);
                setProgress(`正在导入 ${i+1}/${files.length} · ${file.name}`);
                try {
                    if(!/^(image|video|audio)\//.test(file.type))throw new Error("仅支持图片、视频和音频");
                    if((await archiveMedia(file,"导入",file.name,target)).reused)reused++;
                } catch(error){failed.push({file,reason:error instanceof Error?error.message:"上传失败"});}
            }
            setFailures(failed);
            const added=files.length-failed.length-reused;
            if(added || reused){
                message.info(`已导入 ${added} 项`+(reused?`，${reused} 项已存在，保留原位置`:""));
                setPage(1);setSourceFilter("all");setAudioCategory("all");setKeyword("");setKindFilter("all");
                await queryClient.invalidateQueries({queryKey:["works"]});
            }
        } finally {importing.current=false;setProgress("");}
    };
    const exportSelection=async()=>{
        if(!selectedWorks?.length || exporting)return;
        setExporting(true);
        try { saveAs(await exportSelectedWorks(selectedWorks.map(w=>w.id)),"CreativeONE 作品.zip"); }
        catch(error){message.error(error instanceof Error?error.message:"导出失败，请重试");}
        finally {setExporting(false);}
    };

    const openEdit = (asset: Asset) => {
        setEditingAsset(asset);
        setFormKind(asset.kind);
        setImageDraft(asset.kind === "image" ? asset.data : null);
        form.setFieldsValue({
            kind: asset.kind,
            title: asset.title,
            coverUrl: asset.coverUrl,
            tags: asset.tags || [],
            source: asset.source,
            note: asset.note,
            content: asset.kind === "text" ? asset.data.content : "",
        });
        setIsAssetOpen(true);
    };

    const saveAssetChanges = async (asset: Parameters<typeof addAsset>[0]) => {
        if (!editingAsset) return addAsset(asset);
        const patch = Object.fromEntries(Object.entries(asset).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(editingAsset[key as keyof Asset])));
        if (Object.keys(patch).length) await updateAsset(editingAsset.id, patch);
    };

    const saveAsset = async () => {
        const values = await form.validateFields();
        const base = {
            title: values.title.trim(),
            coverUrl: values.coverUrl?.trim() || (values.kind === "image" && imageDraft ? imageDraft.dataUrl : ""),
            tags: values.tags || [],
            source: values.source?.trim(),
            note: values.note?.trim(),
            metadata: editingAsset?.metadata || { source: "manual" },
        };

        if (values.kind === "text") {
            const asset = { ...base, kind: "text" as const, data: { content: (values.content || "").trim() } };
            await saveAssetChanges(asset);
        } else {
            if (!imageDraft) {
                message.error(t("assets.selectImage"));
                return;
            }
            const asset = { ...base, kind: "image" as const, data: imageDraft };
            await saveAssetChanges(asset);
        }

        message.success(editingAsset ? t("assets.updated") : t("assets.saved"));
        setIsAssetOpen(false);
        await loadTasks();
    };

    const readCoverFile = async (file?: File) => {
        if (!file) return;
        const dataUrl = await readFileAsDataUrl(file);
        form.setFieldValue("coverUrl", dataUrl);
    };

    const readImageFile = async (file?: File) => {
        if (!file || !file.type.startsWith("image/")) return;
        const image = await uploadImage(file);
        const draft = { dataUrl: image.url, storageKey: image.storageKey, width: image.width, height: image.height, bytes: image.bytes, mimeType: image.mimeType };
        setImageDraft(draft);
        if (!form.getFieldValue("coverUrl")) form.setFieldValue("coverUrl", draft.dataUrl);
        if (!form.getFieldValue("title")) form.setFieldValue("title", file.name);
    };

    const copyAssetText = async (asset: Asset) => {
        if (asset.kind !== "text") return;
        copyText(asset.data.content, t("assets.textCopied"));
    };

    const downloadImage = async (asset: Asset) => {
        if (asset.kind !== "image" && asset.kind !== "video") return;
        try {
            const blob = await readAssetMediaBlob(asset);
            if (!blob) {
                message.error(t("assets.downloadFailed"));
                return;
            }
            const ext = asset.data.mimeType?.split("/")[1]?.split("+")[0] || (asset.kind === "video" ? "mp4" : "png");
            saveAs(blob, `${asset.title || "asset"}.${ext}`);
        } catch {
            message.error(t("assets.downloadFailed"));
        }
    };

    const exportAllAssets = async () => {
        exportAssets();
    };

    const importAssetZip = async (file?: File) => {
        if (!file) return;
        try {
            const importedAssets = await readAssetPackage(file);
            for (const asset of importedAssets) {
                const payload = { ...asset } as Record<string, unknown>;
                delete payload.id;
                delete payload.createdAt;
                delete payload.updatedAt;
                await addAsset(payload as Parameters<typeof addAsset>[0]);
            }
            message.success(t("assets.imported", { count: importedAssets.length }));
            await loadTasks();
        } catch {
            message.error(t("assets.importFailed"));
        } finally {
            if (assetInputRef.current) assetInputRef.current.value = "";
        }
    };

    const removeSelection = (works: Work[]) => modal.confirm({
        title: `从我的作品移除 ${works.length} 项？`,
        content: "同时移除选中作品的关联收藏。生成历史和画布中已使用的文件会保留。此操作无法撤销。",
        okText: "移除", okType: "danger", cancelText: "取消",
        onOk: async () => {
            let done=0;
            try {
                for(const work of works){
                    for(const asset of work.assets)await removeAsset(asset.id);
                    if(work.task)await removeTaskFromWorks(work.task.id);
                    done++;
                }
                message.success(`已移除 ${done} 项作品`);
            } catch (error) {
                message.error(`已移除 ${done} 项，操作中断。请刷新核对剩余作品及收藏。${error instanceof Error ? error.message : ""}`);
            } finally {
                selectWorks(null);
                await queryClient.invalidateQueries({queryKey:["works"]});
            }
        },
    });

    const removeWork = (work: Work) => modal.confirm({
        title: taskView ? "移除此任务记录？" : "从我的作品移除？",
        content: "将移除此作品及关联的素材收藏。生成记录、历史记录和画布中已使用的文件会保留。",
        okText: "移除", cancelText: "取消",
        onOk: async () => {
            if (work.task) await removeTaskFromWorks(work.task.id);
            await Promise.all(work.assets.map((asset) => removeAsset(asset.id)));
            await loadTasks();
            message.success("已从我的作品移除");
        },
    });

    const confirmDelete = async () => {
        if (!deletingAsset) return;
        await removeAsset(deletingAsset.id);
        message.success(t("assets.deleted"));
        await loadTasks();
        setDeletingAsset(null);
    };

    return (
        <div className="flex h-full flex-col overflow-hidden bg-background text-stone-900 dark:text-stone-100">
            <main className="relative min-h-0 flex-1 overflow-y-auto px-4 py-8 sm:px-6"
                onDragOver={e=>{if(!taskView && e.dataTransfer.types.includes("Files")){e.preventDefault();setDragging(!importing.current);}}}
                onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node|null))setDragging(false);}}
                onDrop={e=>{if(taskView)return;e.preventDefault();setDragging(false);void importMedia(Array.from(e.dataTransfer.files));}}>
                {dragging && <div className="pointer-events-none fixed inset-4 z-50 grid place-items-center rounded-2xl border-2 border-dashed border-foreground/40 bg-background/90 text-lg font-medium">松开导入当前文件夹</div>}
                <div className="pb-8">
                    <div className="mx-auto max-w-5xl text-center">
                        <h1 className="text-4xl font-semibold tracking-tight text-stone-950 dark:text-stone-100">我的作品</h1>
                        <p className="mt-3 text-sm text-stone-500 dark:text-stone-400">收藏与生成结果随时取用，生成进度在任务中查看。</p>
                    </div>

                    <div className="mx-auto mt-6 max-w-6xl">
                        <Tabs activeKey={taskView ? "tasks" : "works"} onChange={(key) => { setPage(1); setSearchParams((params) => { const next = new URLSearchParams(params); if (key === "tasks") next.set("view", "tasks"); else next.delete("view"); return next; }); }} items={[{ key: "works", label: "我的作品" }, { key: "tasks", label: `生成任务${processingCount ? ` · ${processingCount} 进行中` : ""}` }]} />
                    </div>

                    <div className="mx-auto mt-8 w-full max-w-2xl">
                        <Input.Search
                            className="w-full"
                            size="large"
                            allowClear
                            prefix={<Search className="size-4 text-stone-400" />}
                            value={keyword}
                            placeholder={taskView ? "搜索模型、任务 ID 或失败原因" : "搜索作品名称、模型、标签或内容"}
                            onChange={(event) => {
                                setPage(1);
                                setKeyword(event.target.value);
                            }}
                            onSearch={(value) => {
                                setPage(1);
                                setKeyword(value);
                            }}
                        />
                    </div>

                    <div className="mx-auto mt-6 grid max-w-6xl gap-3 text-left">
                        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                            <div className="grid gap-2 sm:grid-cols-[56px_minmax(0,1fr)] sm:items-center">
                                <div className="text-xs font-medium text-stone-500 dark:text-stone-400">{t("assets.type")}</div>
                                <div className="flex flex-wrap gap-2">
                                    {kindOptions.map((option) => (
                                        <Tag.CheckableTag
                                            key={option}
                                            checked={kindFilter === option}
                                            className={cn("prompt-filter-tag", kindFilter === option && "is-active")}
                                            onChange={() => {
                                                setPage(1);
                                                setKindFilter(option);
                                            }}
                                        >
                                            {option === "all" ? t("common.all") : workKinds[option]}
                                        </Tag.CheckableTag>
                                    ))}
                                </div>
                            </div>
                            <div className="flex flex-wrap items-center gap-4">
                                <Button type="text" loading={tasksLoading} onClick={() => void refreshWorks()}>刷新</Button>
                                {!taskView && <Button icon={<Upload size={15}/>} loading={!!progress} onClick={()=>mediaInputRef.current?.click()}>批量导入</Button>}
                                <button
                                    hidden={taskView}
                                    type="button"
                                    className="cursor-pointer text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline dark:text-stone-300"
                                    onClick={() => void exportAllAssets()}
                                >
                                    导出收藏素材
                                </button>
                                <button
                                    hidden={taskView}
                                    type="button"
                                    className="cursor-pointer text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline dark:text-stone-300"
                                    onClick={() => assetInputRef.current?.click()}
                                >
                                    导入素材包
                                </button>
                                <button
                                    hidden={taskView}
                                    type="button"
                                    className="cursor-pointer text-sm font-medium text-stone-700 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline dark:text-stone-300"
                                    onClick={openCreate}
                                >
                                    {t("assets.add")}
                                </button>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-3">
                            {taskView ? <Select aria-label="任务状态" value={statusFilter} className="min-w-36" onChange={(value) => { setStatusFilter(value); setPage(1); }} options={[{ value: "all", label: "全部状态" }, { value: "processing", label: "生成中" }, { value: "unknown", label: "需处理" }, { value: "failed", label: "生成失败" }, { value: "succeeded", label: "已完成" }, { value: "cancelled", label: "已取消" }, { value: "expired", label: "已过期" }]} /> : <Select aria-label="作品来源" value={sourceFilter} className="min-w-36" onChange={(value) => { setSourceFilter(value); setPage(1); }} options={[{ value: "all", label: "全部来源" }, { value: "generated", label: "AI 生成" }, { value: "uploaded", label: "上传 / 手动添加" }]} />}
                            {kindFilter === "audio" ? <Select aria-label="音频分类" value={audioCategory} className="min-w-32" onChange={(value) => { setAudioCategory(value); setPage(1); }} options={[{ value: "all", label: "全部音频" }, { value: "music", label: "音乐" }, { value: "speech", label: "配音" }]} /> : null}
                            <span className="text-xs text-muted-foreground">共 {totalWorks} {taskView ? "个任务" : "件作品"}</span>
                        </div>
                    </div>
                </div>

                <div className="mx-auto flex max-w-7xl flex-col gap-5">
                    {!taskView && <div className="my-3 text-xs text-muted-foreground" role="status">
                        <p className="truncate">{progress || "可拖入图片、视频和音频，重复文件保留原位置。"}</p>
                        {!!failures.length && <div className="mt-2 rounded-xl border border-border px-3 py-2">
                            <div className="flex flex-wrap items-center gap-3">
                                <strong className="text-destructive">{failures.length} 项导入失败</strong>
                                <Button size="small" onClick={()=>void importMedia(failures.map(f=>f.file),retryFolder)}>重试失败项</Button>
                                <Button size="small" type="text" onClick={()=>setFailures([])}>关闭</Button>
                            </div>
                            <ul className="mt-1 max-h-36 overflow-auto break-all">{failures.map(({file,reason},i)=><li key={i}>{file.name} · {reason}</li>)}</ul>
                        </div>}
                    </div>}
                    {!taskView && <WorkFolders folder={folder} open={id=>{setFolder(id);setPage(1);selectWorks(null);}} selected={selectedWorks?.map(work=>work.id)??null} select={value=>selectWorks(value===null?null:[])}
                        sort={sort} setSort={value=>{setSort(value);setPage(1);}}/>}
                    {!taskView && selectedWorks && <div className="flex flex-wrap items-center gap-2 text-xs">
                        <Button disabled={tasksLoading||!visibleAssets.length} onClick={()=>selectWorks([...new Map([...selectedWorks,...visibleAssets].map(w=>[w.id,w])).values()])}>全选本页</Button>
                        <Button disabled={!selectedWorks.length} onClick={()=>selectWorks([])}>清空选择</Button>
                        <Button loading={exporting} disabled={!selectedWorks.length||tasksLoading} icon={<Download size={14}/>} onClick={()=>void exportSelection()}>导出所选 ZIP</Button>
                        <Button danger disabled={!selectedWorks.length||tasksLoading} onClick={()=>removeSelection(selectedWorks)}>移除所选（{selectedWorks.length}）</Button>
                    </div>}
                    {taskError ? <Alert type="warning" title="生成任务暂时无法更新" description={taskError} /> : null}
                    <div className={taskView ? "flex flex-col gap-3" : "grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"} onPlayCapture={onPlay}>
                        {visibleAssets.map((work) => {
                            const card=work.kind === "audio" ? <AudioWorkCard key={work.id} work={work} onRefresh={loadTasks} onCanvas={setCanvasWork} /> : work.task ? (
                            <TaskCard key={`${taskView}:${work.id}`} compact={taskView} work={work} onRefresh={loadTasks} onRemove={() => removeWork(work)} onEdit={openEdit} onCanvas={() => setCanvasWork(work)} />
                        ) : work.asset ? (
                            <AssetCard key={work.id} asset={work.asset} onOpen={() => setPreviewAsset(work.asset!)} onEdit={() => openEdit(work.asset!)} onCopy={copyAssetText} onDownload={downloadImage} onDelete={() => setDeletingAsset(work.asset!)} onCanvas={() => setCanvasWork(work)} />
                        ) : null;
                            if(taskView||!selectedWorks)return card;
                            return <div key={work.id} className="min-w-0 space-y-2"><label className="inline-flex cursor-pointer items-center gap-2 text-sm">
                                <input type="checkbox" disabled={tasksLoading} checked={selectedWorks.some(item=>item.id===work.id)} onChange={e=>selectWorks(e.target.checked?[...selectedWorks,work]:selectedWorks.filter(item=>item.id!==work.id))}/>选择作品
                            </label>{card}</div>;
                        })}
                    </div>

                    {!visibleAssets.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={tasksLoading ? "正在加载…" : taskView ? "暂无符合条件的任务" : "暂无符合条件的作品"} className="py-20" /> : null}

                    <div className="flex justify-center">
                        <Pagination
                            current={page}
                            pageSize={pageSize}
                            total={totalWorks}
                            showSizeChanger
                            pageSizeOptions={[10, 20, 50, 100]}
                            onChange={(nextPage, nextPageSize) => {
                                setPage(nextPage);
                                setPageSize(nextPageSize);
                            }}
                        />
                    </div>
                </div>
            </main>

            <WorkCanvasModal work={canvasWork} onClose={() => setCanvasWork(null)} />
            <Modal title={editingAsset ? t("assets.edit") : t("assets.add")} open={isAssetOpen} width={980} onCancel={() => setIsAssetOpen(false)} onOk={() => saveAsset().catch((error) => message.error(error.message))} okText={t("common.save")} cancelText={t("common.cancel")} destroyOnHidden>
                <div className="grid gap-6 pt-1 lg:grid-cols-[minmax(0,1fr)_320px]">
                    <Form form={form} layout="vertical" requiredMark={false} initialValues={{ kind: "text", tags: [] }}>
                        <Form.Item name="kind" label={t("assets.type")}>
                            <Select
                                options={[
                                    { label: t("assets.kinds.text"), value: "text" },
                                    { label: t("assets.kinds.image"), value: "image" },
                                ]}
                                onChange={(value) => setFormKind(value)}
                            />
                        </Form.Item>
                        <Form.Item name="title" label={t("assets.fields.title")} rules={[{ required: true, message: t("assets.fields.titleRequired") }]}>
                            <Input size="large" placeholder={t("assets.fields.titlePlaceholder")} />
                        </Form.Item>
                        <Form.Item name="coverUrl" label={t("assets.fields.coverUrl")}>
                            <Space.Compact className="w-full">
                                <Input placeholder={t("assets.fields.coverPlaceholder")} />
                                <Button icon={<Upload className="size-3.5" />} onClick={() => coverInputRef.current?.click()}>
                                    {t("common.upload")}
                                </Button>
                            </Space.Compact>
                        </Form.Item>
                        <Form.Item name="tags" label={t("assets.fields.tags")}>
                            <Select mode="tags" tokenSeparators={[",", "，"]} placeholder={t("assets.fields.tagsPlaceholder")} />
                        </Form.Item>
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Form.Item name="source" label={t("assets.fields.source")}>
                                <Input placeholder={t("assets.fields.sourcePlaceholder")} />
                            </Form.Item>
                            <Form.Item name="note" label={t("assets.fields.note")}>
                                <Input placeholder={t("assets.fields.optional")} />
                            </Form.Item>
                        </div>
                        {formKind === "text" ? (
                            <Form.Item name="content" label={t("assets.fields.textContent")} rules={[{ required: true, message: t("assets.fields.textRequired") }]}>
                                <Input.TextArea rows={8} placeholder={t("assets.fields.textPlaceholder")} />
                            </Form.Item>
                        ) : (
                            <Form.Item label={t("assets.fields.imageContent")} required>
                                <div className="rounded-lg border border-dashed border-stone-300 p-4 dark:border-stone-700">
                                    <Button icon={<Upload className="size-4" />} onClick={() => imageInputRef.current?.click()}>
                                        {t("assets.selectImageFile")}
                                    </Button>
                                    {imageDraft ? (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {imageDraft.width}x{imageDraft.height} · {formatBytes(imageDraft.bytes)}
                                        </Typography.Text>
                                    ) : (
                                        <Typography.Text type="secondary" className="ml-3 text-xs">
                                            {t("assets.noImageSelected")}
                                        </Typography.Text>
                                    )}
                                </div>
                            </Form.Item>
                        )}
                    </Form>
                    <div className="rounded-xl border border-stone-200 bg-stone-50 p-4 dark:border-stone-800 dark:bg-stone-950">
                        <Typography.Text strong>{t("assets.preview")}</Typography.Text>
                        <div className="mt-3 overflow-hidden rounded-lg border border-stone-200 bg-background dark:border-stone-800">
                            {coverUrl || imageDraft?.dataUrl ? (
                                <img src={coverUrl || imageDraft?.dataUrl} alt="" className="aspect-[4/3] w-full object-cover" />
                            ) : (
                                <div className="flex aspect-[4/3] items-center justify-center bg-stone-100 p-5 text-center text-sm text-stone-500 dark:bg-stone-900">{content || t("assets.noCover")}</div>
                            )}
                            <div className="p-4">
                                <Typography.Text strong ellipsis className="block">
                                    {title || t("assets.untitled")}
                                </Typography.Text>
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                    {tags.length ? (
                                        tags.map((tag) => (
                                            <Tag key={tag} className="m-0">
                                                {tag}
                                            </Tag>
                                        ))
                                    ) : (
                                        <Tag className="m-0">{t("assets.untagged")}</Tag>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readCoverFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
                <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(event) => {
                        void readImageFile(event.target.files?.[0]);
                        event.target.value = "";
                    }}
                />
            </Modal>

            <AssetDrawer asset={previewAsset} onClose={() => setPreviewAsset(null)} onCopy={copyAssetText} onDownload={downloadImage} />

            <input ref={assetInputRef} type="file" accept="application/zip,.zip" className="hidden" onChange={(event) => void importAssetZip(event.target.files?.[0])} />
            <input ref={mediaInputRef} type="file" multiple accept="image/*,video/*,audio/*,.m4a" className="hidden" onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value="";void importMedia(files);}}/>

            <Modal title={t("assets.deleteTitle")} open={Boolean(deletingAsset)} onCancel={() => setDeletingAsset(null)} onOk={() => confirmDelete().catch((error) => message.error(error.message))} okText={t("common.delete")} okButtonProps={{ danger: true }} cancelText={t("common.cancel")}>
                {t("assets.deleteConfirm", { name: deletingAsset?.title })}
            </Modal>
        </div>
    );
}

function AssetCard({ asset, onOpen, onEdit, onCopy, onDownload, onDelete, onCanvas }: { asset: Asset; onOpen: () => void; onEdit: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void; onDelete: () => void; onCanvas: () => void }) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const cover = assetCoverUrl(asset);
    const summary = assetSummary(asset);
    return (
        <Card
            hoverable
            className="overflow-hidden"
            styles={{ body: { padding: 0 } }}
            cover={
                <button type="button" className="block w-full text-left" onClick={onOpen}>
                    {cover ? (
                        <img src={cover} loading="lazy" alt={asset.title} className="aspect-[4/3] w-full object-cover" />
                    ) : (
                        <div className="flex aspect-[4/3] items-center justify-center bg-stone-100 p-5 text-center text-sm leading-6 text-stone-600 dark:bg-stone-900 dark:text-stone-300">{asset.kind === "text" ? asset.data.content : t("assets.noCover")}</div>
                    )}
                </button>
            }
        >
            <button type="button" className="block w-full text-left" onClick={onOpen}>
                <div className="p-4">
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <h2 className="line-clamp-1 text-sm font-semibold text-stone-950 dark:text-stone-100">{asset.title}</h2>
                            <Typography.Text type="secondary" className="mt-1 block text-xs">
                                {asset.source || t("assets.unknownSource")}
                            </Typography.Text>
                        </div>
                        <Tag className="m-0 shrink-0 text-[11px]">{t(`assets.kinds.${asset.kind}`)}</Tag>
                    </div>
                    <Typography.Paragraph type="secondary" ellipsis={{ rows: 3 }} className="!mb-0 !mt-2 !text-xs !leading-5">
                        {summary}
                    </Typography.Paragraph>
                    <div className="mt-3 flex flex-wrap gap-1.5">
                        {(asset.tags || []).slice(0, 3).map((tag) => (
                            <Tag key={tag} className="m-0 text-[11px]">
                                {tag}
                            </Tag>
                        ))}
                        {!asset.tags?.length ? <Tag className="m-0 text-[11px]">{t("assets.noTags")}</Tag> : null}
                    </div>
                </div>
            </button>
            <div className="flex flex-wrap items-center gap-2 px-4 pb-4">
                <Button size="small" onClick={onOpen}>
                    {t("common.view")}
                </Button>
                {asset.kind !== "video" ? (
                    <Button size="small" icon={<PencilLine className="size-3.5" />} onClick={onEdit}>
                        {t("common.edit")}
                    </Button>
                ) : null}
                {asset.kind === "text" ? (
                    <Button size="small" icon={<Copy className="size-3.5" />} onClick={() => void onCopy(asset)}>
                        {t("common.copy")}
                    </Button>
                ) : null}
                {asset.kind === "image" || asset.kind === "video" ? (
                    <Button size="small" icon={<Download className="size-3.5" />} onClick={() => onDownload(asset)}>
                        {t("common.download")}
                    </Button>
                ) : null}
                {features.canvas ? <Button size="small" onClick={onCanvas}>添加到画布</Button> : null}
                <Button size="small" danger icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
                    {t("common.delete")}
                </Button>
            </div>
        </Card>
    );
}

function AssetDrawer({ asset, onClose, onCopy, onDownload }: { asset: Asset | null; onClose: () => void; onCopy: (asset: Asset) => void; onDownload: (asset: Asset) => void }) {
    const { t } = useTranslation();
    useSyncExternalStore(subscribeImagePreviews, getImagePreviewRevision);
    const cover = asset ? asset.coverUrl || (asset.kind === "image" ? asset.data.dataUrl : "") : "";
    return (
        <Drawer title={t("assets.details")} open={Boolean(asset)} size="large" onClose={onClose}>
            {asset ? (
                <div className="space-y-5">
                    {cover ? (
                        <Image src={assetCoverUrl(asset)} preview={{ src: cover }} alt={asset.title} className="rounded-lg" />
                    ) : (
                        <div className="rounded-lg border border-stone-200 bg-stone-50 p-5 text-sm leading-6 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300">{asset.kind === "text" ? asset.data.content : t("assets.noCover")}</div>
                    )}
                    <div>
                        <Typography.Title level={4} className="!mb-2">
                            {asset.title}
                        </Typography.Title>
                        <Space size={[4, 4]} wrap>
                            <Tag>{t(`assets.kinds.${asset.kind}`)}</Tag>
                            {(asset.tags || []).map((tag) => (
                                <Tag key={tag}>{tag}</Tag>
                            ))}
                        </Space>
                    </div>
                    <div className="rounded-lg border border-stone-200 p-4 dark:border-stone-800">
                        <Typography.Text type="secondary" className="block text-xs">
                            {t("assets.fields.textContent")}
                        </Typography.Text>
                        {asset.kind === "text" ? (
                            <Typography.Paragraph className="mt-2 whitespace-pre-wrap">{asset.data.content}</Typography.Paragraph>
                        ) : asset.kind === "audio" ? <p>请在音频作品卡片中试听。</p> : asset.kind === "video" ? (
                            <video src={asset.data.url} controls preload="none" className="mt-2 aspect-video w-full rounded-lg bg-black" />
                        ) : (
                            <Typography.Text className="mt-2 block">
                                {asset.data.width}x{asset.data.height} · {formatBytes(asset.data.bytes)} · {asset.data.mimeType}
                            </Typography.Text>
                        )}
                    </div>
                    {asset.note ? (
                        <div>
                            <Typography.Text type="secondary">{t("assets.fields.note")}</Typography.Text>
                            <Typography.Paragraph className="mt-1">{asset.note}</Typography.Paragraph>
                        </div>
                    ) : null}
                    <Space>
                        {asset.kind === "text" ? (
                            <Button type="primary" icon={<Copy className="size-4" />} onClick={() => onCopy(asset)}>
                                {t("assets.copyText")}
                            </Button>
                        ) : null}
                        {asset.kind === "image" || asset.kind === "video" ? (
                            <Button type="primary" icon={<Download className="size-4" />} onClick={() => onDownload(asset)}>
                                {asset.kind === "video" ? t("assets.downloadVideo") : t("assets.downloadImage")}
                            </Button>
                        ) : null}
                    </Space>
                </div>
            ) : null}
        </Drawer>
    );
}

async function readAssetMediaBlob(asset: Extract<Asset, { kind: "image" | "video" | "audio" }>) {
    const storageKey = asset.data.storageKey;
    if (storageKey) {
        const stored = asset.kind === "image" ? await getImageBlob(storageKey) : await getMediaBlob(storageKey);
        if (stored) return stored;
    }
    const url = asset.kind === "image" ? asset.data.dataUrl || asset.coverUrl : asset.data.url;
    if (!url) return null;
    const response = await fetch(url);
    return response.ok ? response.blob() : null;
}

function assetSummary(asset: Asset) {
    if (asset.kind === "text") return asset.data.content;
    return `${asset.data.width}x${asset.data.height} · ${formatBytes(asset.data.bytes)} · ${asset.data.mimeType}`;
}
