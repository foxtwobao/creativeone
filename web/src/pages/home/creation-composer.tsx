import { normalizeMediaFile } from "@/lib/media-source";
import { useImageGallery } from "@/hooks/use-image-gallery";
import { AgentPreferences } from "@/components/canvas/agent-preferences";
// Adapted from Infinite Canvas v1.0.0 CreateComposer (MIT), using CreativeONE cloud media and billing.
import { useRef, useState } from "react";
import { taskLabels } from "../../../../shared/works";
import { defaultMusicInput } from "../../../../shared/audio";
import { App, Button, Input, Modal, Popover, Select } from "antd";
import { CanvasPromptChipInput } from "@/components/canvas/canvas-prompt-chip-input";
import { Maximize2, ArrowUp, BookOpen, Check, FolderOpen, LoaderCircle, Plus, SlidersHorizontal, X } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { nanoid } from "nanoid";
import { motion } from "motion/react";
import { ModelPicker } from "@/components/model-picker";
import { PromptSelectDialog } from "@/components/prompts/prompt-select-dialog";
import { AssetPickerModal, type InsertAssetPayload } from "@/components/canvas/asset-picker-modal";
import { agentFileAttachment, attachmentFromAsset, clipboardFiles } from "@/components/canvas/canvas-server-agent-attachments";
import { CreationPrice } from "@/components/creation-price";
import { useCreationConfig } from "./use-creation-config";
import { modelOptionName } from "@/stores/use-config-store";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import { modelPricingQuery } from "@/services/api/account-pricing";
import { imagePreviewUrl, uploadImage } from "@/services/image-storage";
import { archiveMedia } from "@/stores/use-asset-store";
import { imageReferenceLabel } from "@/lib/image-reference-prompt";
import { cn } from "@/lib/utils";
import { features } from "@/constant/features";
import { removeReferenceMention, type CreationFields, type MediaControls } from "./creation-fields";
import type { AgentAttachment } from "@/services/api/server-agent";

const types = { agent: "助手", image: "图片", video: "视频", audio: "音频" };
export type CreationMode = keyof typeof types;

export function CreationComposer({ fields, media, changeMode, fill, busy, setUploading, startAgent, onSubmit, docked, audioStatus }: {
    audioStatus?: string; docked: boolean; onSubmit: (media: MediaControls) => Promise<void>;
    fields: CreationFields; media?: MediaControls; changeMode: (mode: CreationMode) => void; fill: (text: string) => void;
    busy: boolean; setUploading: (busy: boolean) => void; startAgent: (model:string, attachments:AgentAttachment[]) => Promise<void>;
}) {
    const { message } = App.useApp();
    const type = media?.kind ?? "agent";
    const [prompt, setPrompt] = type === "audio" ? fields.audioPrompt : fields.prompt, [images, setImages] = fields.images;
    const [videos, setVideos] = fields.videos, [audios, setAudios] = fields.audios;
    const [attachments, setAttachments] = fields.attachments;
    const [selected, setSelected] = fields.agentModel;
    const { config, updateConfig: update } = useCreationConfig(fields.options);
    const agent = useServerAgentStore(s => s.config);
    const model = media?.model ?? (agent?.models.includes(selected) ? selected : agent?.models[0] || "");
    const file = useRef<HTMLInputElement>(null);
    const lock = useRef(false);
    const [dialog, setDialog] = useState<"assets" | "prompts" | "review" | "expand">();
    const gallery=useImageGallery();
    const [drag, setDrag] = useState(false);
    const [uploading, setLocalUpload] = useState(false);
    const [sending, setSending] = useState(false);
    const locked = busy || uploading || sending || Boolean(media?.busy || media?.unconfirmed);
    const disabled = locked || Boolean(media?.lockedTasks) || !prompt.trim() || !model || (media ? media.disabled : !agent?.enabled);
    const { data: pricing, isPending } = useQuery({ ...modelPricingQuery(), enabled: Boolean(media) });
    const available = media?.canUpload;
    const accept = !media ? "image/*,video/*,audio/*,.txt,.md" :
        [available?.image && "image/*", available?.video && "video/*", available?.audio && "audio/*"].filter(Boolean).join(",");
    const automatic = media?.imageEdit?.reference;
    const visibleImages = automatic ? [automatic] : type === "audio" ? [] : images;
    const clips = type === "video" ? [...videos, ...audios] : [];
    const extras = !media ? attachments : [];
    const upload = async (items: (File | InsertAssetPayload)[]) => {
        if (locked || lock.current || !items.length) return;
        lock.current = true;
        setUploading(true); setLocalUpload(true);
        try {
            for (const entry of items) {
                const item = entry instanceof File ? normalizeMediaFile(entry) : entry;
                const local = item instanceof File;
                const kind = local ? item.type.split("/")[0] : item.kind;
                if (kind === "text" && !local && item.kind === "text" && media) { fill(item.content); continue; }
                if (kind === "image" && (local || item.kind === "image") && (!media || available?.image)) {
                    const stored = local ? await archiveMedia(item) : await uploadImage(item.dataUrl);
                    const ref = { id:nanoid(), name:local ? item.name : item.title, type:stored.mimeType, dataUrl:stored.url, storageKey:stored.storageKey };
                    setImages(current => [...current,ref]);
                } else if (!media) {
                    const attachment = local ? await agentFileAttachment(item) : attachmentFromAsset(item);
                    setAttachments(current => [...current,attachment]);
                } else if (type === "video" && (kind === "video" || kind === "audio") && available?.[kind] && (local || item.kind==="audio" || item.kind==="video")) {
                    const stored = local ? await archiveMedia(item) : item;
                    const ref = { id:nanoid(), name:local?item.name:item.title, type:local?item.type:item.mimeType||"", url:stored.url, storageKey:stored.storageKey, durationMs:stored.durationMs };
                    if (kind === "video") setVideos(current => [...current, ref]);
                    else setAudios(current => [...current, ref]);
                } else message.warning(type === "audio" ? "音频创作支持从素材库填入文本" : "当前模式或模型不支持此素材，请选择其他文件");
            }
        } catch (error) { message.error(error instanceof Error ? error.message : "素材添加失败"); }
        finally { lock.current = false; setLocalUpload(false); setUploading(false); }
    };
    const submit = async () => {
        if (disabled || lock.current) return;
        if (media && dialog !== "review") { setDialog("review"); return; }
        lock.current = true; setSending(true);
        setDialog(undefined);
        try {
            if (media) await onSubmit(media);
            else await startAgent(model, [...images.map(item => ({kind:"image" as const, title:item.name, url:item.dataUrl})),...attachments]);
        } catch (error) { message.error(error instanceof Error ? error.message : "创作提交失败"); }
        finally { lock.current = false; setSending(false); }
    };
    const close = () => setDialog(undefined);
    const names = visibleImages.map((_,index) => imageReferenceLabel(index));
    const removeImage = (index:number) => {
        setPrompt(text => removeReferenceMention(text, index, names));
        if (type === "image") fields.followImage[1](false);
        setImages(current => current.filter((_,i) => i !== index));
    };
    const thumbs = visibleImages.map((item,i) => <div className="relative shrink-0" key={item.id}>
        <button type="button" aria-label={"预览" + names[i]} title={item.name} onClick={() => gallery.show(visibleImages.map(image=>image.dataUrl),i)}
            className="relative block h-[72px] w-16 overflow-hidden rounded-xl border border-border bg-muted">
            <img className="size-full object-cover" src={imagePreviewUrl(item.dataUrl)} alt={item.name}/>
            <span className="absolute inset-x-0 bottom-0 bg-background/90 text-[11px] leading-5">{automatic ? item.name : names[i]}</span>
        </button>
        {dialog !== "review" && <button type="button" aria-label={"移除" + names[i]} disabled={locked} onClick={() => removeImage(i)}
            style={{color:"var(--background)"}} className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-foreground text-background"><X size={12}/></button>}
    </div>);
    const placeholder = automatic ? "描述要改的地方，或输入「回到第 1 张，改成夜景」…" : type === "agent" ? "描述创作目标，助手会先给出方案或生成卡片…" : type === "video" ? "描述镜头运动、主体动作和画面变化，输入 @ 引用参考图…" : "描述画面主体、风格和构图，输入 @ 引用参考图…";
    const editor=(expanded:boolean)=><CanvasPromptChipInput ariaLabel="创作内容" value={prompt} onChange={setPrompt}
        references={visibleImages.map((ref,index)=>({id:ref.id,nodeId:ref.id,kind:"image",active:true,title:ref.name,label:"@"+names[index],previewUrl:imagePreviewUrl(ref.dataUrl)}))}
        className={cn("px-3 py-2 text-base leading-6",expanded?"h-[50dvh]":docked?"min-h-16 max-h-52":"min-h-24 max-h-52")}
        placeholder={placeholder} onSubmit={()=>{if(!disabled){if(expanded)setDialog(undefined);void submit();}}}/>;
    const price = (compact: boolean) => media && (isPending ? <span className="text-xs">正在读取价格…</span> :
        <CreationPrice compact={compact} pricing={pricing} kind={media.kind} model={modelOptionName(model)} count={media.count}/>);
    const modeButtons = <div className="relative flex shrink-0 rounded-full border border-border bg-muted/60 p-0.5" aria-label="创作类型">
                    {(Object.keys(types) as CreationMode[]).filter(key => key !== "video" || features.video).map(key =>
                        <button key={key} type="button" disabled={locked} aria-pressed={type === key} onClick={() => changeMode(key)}
                            className={cn("relative h-8 rounded-full px-2 text-sm transition-colors sm:px-3", type === key ? "text-foreground" : "text-muted-foreground hover:text-foreground")}>
                            {type === key && <motion.span layoutId="create-type" className="absolute inset-0 rounded-full bg-background shadow-sm"/>}
                            <span className="relative">{types[key]}</span>
                        </button>)}
                </div>;
    if (type === "audio" && fields.audioTaskId[0]) return <div className="flex flex-wrap items-center gap-3 rounded-[24px] border border-border bg-card p-3 shadow-lg">
        {modeButtons}
        <button type="button" className="ml-auto text-sm text-muted-foreground" disabled>{taskLabels[audioStatus || "pending"] || "已受理"}</button>
        <button className="studio-chip" disabled={locked} onClick={() => {
            fields.audioTaskId[1](undefined);
            fields.audioPrompt[1](""); fields.speech[1](undefined); fields.music[1]({ ...defaultMusicInput }); fields.title[1]("");
        }}><Plus size={15}/>新建创作</button>
    </div>;
    return <>
        {media?.lockedTasks}
        {media?.unconfirmed && !busy && !media.busy && <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-border bg-card p-3 text-sm">
            <span>音频提交结果待确认，原提交标识已保留。</span>
            <Button type="primary" disabled={busy} onClick={() => void onSubmit(media)}>确认原提交</Button>
        </div>}
        <div inert={locked} className={cn("rounded-[24px] border border-border bg-card p-3 shadow-[0_16px_50px_rgba(0,0,0,.09)] transition-shadow focus-within:shadow-[0_14px_44px_rgba(0,0,0,.1)] sm:p-4", drag && "ring-2 ring-primary")}
            onDragOver={e => { if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); setDrag(true); } }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDrag(false); }}
            onDrop={e => { e.preventDefault(); setDrag(false); void upload(Array.from(e.dataTransfer.files)); }}
            onPasteCapture={e => { const files = clipboardFiles(e.clipboardData); if (files.length) { e.preventDefault(); e.stopPropagation(); void upload(files); } }}>
            {(accept || visibleImages.length > 0) && <div className="thin-scrollbar flex min-h-[88px] items-center gap-3 overflow-x-auto px-2 py-2">
                {accept && <button type="button" disabled={locked} title="点击上传，或直接拖入、粘贴素材" aria-label={media ? "添加参考素材" : "上传附件"} onClick={() => file.current?.click()}
                    className="grid h-[70px] w-14 shrink-0 -rotate-6 place-items-center rounded-lg border border-dashed border-current/30 bg-muted/60 text-muted-foreground transition hover:rotate-0 hover:text-foreground focus-visible:rotate-0">
                    {uploading ? <LoaderCircle size={20} className="animate-spin"/> : <Plus size={21}/>}
                </button>}
                <input ref={file} type="file" multiple hidden accept={accept} onChange={e => { void upload(Array.from(e.target.files || [])); e.target.value=""; }}/>
                {thumbs}
                {automatic && <div className="shrink-0 text-xs leading-5 text-muted-foreground">
                    <p className="font-medium text-foreground">接着改这张</p>
                    <button type="button" className="hover:text-foreground hover:underline" onClick={() => removeImage(0)}>不带参考，重新画</button>
                </div>}
            </div>}
            {(extras.length > 0 || clips.length > 0) && <div className="flex flex-wrap gap-2 p-2">
                {[...clips.map(x => x.name),...extras.map(x => x.title)].map((name,i) => <button key={i} type="button" disabled={locked}
                    aria-label={"移除 " + name} className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2 py-1 text-xs"
                    onClick={() => {
                        if (!media) setAttachments(prev => prev.filter((_,index) => index !== i));
                        else { const id = clips[i].id; setVideos(prev => prev.filter(v => v.id !== id)); setAudios(prev => prev.filter(a => a.id !== id)); }
                    }}><span className="truncate">{name}</span><X size={13}/></button>)}
            </div>}
            {type === "audio" ? <Input.TextArea className="!text-base placeholder:!text-muted-foreground" variant="borderless" aria-label="音频创作内容" value={prompt} disabled={locked} autoSize={{minRows:docked ? 2 : 3,maxRows:8}} onChange={e => setPrompt(e.target.value)} placeholder="输入配音文案、对话剧本或音乐描述…"/> :
                <div className="relative pr-8">
                    {editor(false)}
                    <button type="button" className="absolute right-0 top-1 rounded-full p-2 text-muted-foreground hover:bg-muted" disabled={locked}
                        aria-label="放大编辑" title="放大编辑" onClick={()=>setDialog("expand")}><Maximize2 size={15}/></button>
                </div>}
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
                {modeButtons}
                <div className="basis-full sm:hidden"/>
                {media ? <ModelPicker config={config} capability={media.kind} value={model} className="max-w-[min(55vw,240px)] max-sm:!max-w-[calc(100%-10.5rem)]"
                    onChange={value => update(media.kind === "image" ? "imageModel" : media.kind === "video" ? "videoModel" : "audioModel",value)}/> :
                    <Select aria-label="助手模型" variant="borderless" className="min-w-0 max-w-56 flex-1" disabled={locked || !agent?.enabled} value={model || undefined}
                        placeholder="选择助手模型" onChange={setSelected} options={agent?.models.map(value => ({value,label:value}))}/>}
                {!media && <AgentPreferences key={model} model={model}/>}
                {docked && media && media.kind !== "audio" && <Popover trigger="click" placement="top" content={<div className="max-h-[50dvh] w-[min(480px,82vw)] overflow-auto [&>section]:!mt-0 [&>section]:!border-0">{media.settings}</div>}>
                    <button className="flex h-8 min-w-0 items-center gap-1.5 rounded-full px-2 text-xs hover:bg-muted" type="button" title={media.summary} aria-label="生成参数">
                        <SlidersHorizontal size={15}/><span className="max-w-36 truncate max-lg:hidden">{media.summary}</span>
                    </button>
                </Popover>}
                <button className="studio-icon" type="button" aria-label="提示词库" title="提示词库" disabled={locked} onClick={() => setDialog("prompts")}><BookOpen size={16}/></button>
                <button className="studio-icon" type="button" aria-label="我的素材" title="我的素材" disabled={locked} onClick={() => setDialog("assets")}><FolderOpen size={16}/></button>
                <Button type="primary" shape="circle" className="!ml-auto !size-9 shrink-0" icon={<ArrowUp size={18}/>} loading={busy || sending} disabled={disabled}
                    aria-label={media ? "核对生成" : "发送给助手"} title={media ? "核对生成" : "发送给助手"} onClick={submit}/>
            </div>
        </div>
        {media ? <div inert={locked} className={cn("px-1 text-xs leading-5", docked ? "mt-1.5 flex flex-wrap items-start justify-center gap-x-4 gap-y-1 [&_section]:!mt-0" : "mt-3 space-y-2")}>
            {(!docked || media.kind === "audio") && media.settings}
            <div className="min-w-0 px-2 text-muted-foreground">{media.notice}</div>
            <div className="min-w-0 px-2">{price(true)}</div>
        </div> : <p className="mt-3 text-center text-xs text-muted-foreground">{!agent?.enabled ? "助手当前不可用，可直接选择图片、视频或音频。" : images.length && !agent.imageModels.includes(model) ? "当前助手模型无法理解图片，图片仍可用作生成参考。" : "发送会调用推理模型，生成作品前需确认参数和费用。"}</p>}
        {dialog==="expand" && <Modal title="编辑提示词" open width={760} onCancel={close} onOk={close} okText="完成" cancelButtonProps={{style:{display:"none"}}}>
            <div className="rounded-xl border border-border">{editor(true)}</div>
            <p className="mt-2 text-xs text-muted-foreground">输入 @ 引用参考图 · Shift + Enter 换行 · Enter {media?"核对生成":"发送给助手"}</p>
        </Modal>}
        {dialog === "prompts" && <PromptSelectDialog open onOpenChange={close} onSelect={fill}/>}
        {dialog === "assets" && <AssetPickerModal open includeAudio={!media||!!available?.audio} onClose={close} onInsert={asset => { close(); void upload([asset]); }}/>}
        {media && <Modal open={dialog === "review"} title={"确认" + types[type] + "生成"} onCancel={close} okText="确认生成" cancelText="返回修改"
            okButtonProps={{ icon:<Check size={15}/>, disabled }} onOk={submit} keyboard={!sending}>
            <div className="space-y-3 py-2 [overflow-wrap:anywhere]">
                <p className="font-medium">{modelOptionName(model)}</p>
                <p className="text-xs leading-5 text-muted-foreground">{media.summary}</p>
                <div className="max-h-[30dvh] overflow-auto whitespace-pre-wrap rounded-xl bg-muted p-3">{prompt}</div>
                {!!thumbs.length && <div className="flex flex-wrap gap-2">{thumbs}</div>}
                {clips.map(item => <p key={item.id}>{item.name}</p>)}
                {price(false)}
                <p className="text-xs text-muted-foreground">确认后将提交 {media.count} 项创作请求，费用以实际账单为准。</p>
            </div>
        </Modal>}
        {gallery.preview}
    </>;
}
