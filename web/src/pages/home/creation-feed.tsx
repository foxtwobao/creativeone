import { CopyErrorButton } from "@/components/copy-error-button";
// Adapted from Infinite Canvas v1.0.0 CreateEntry (MIT). Tasks remain owned by the cloud account.
import { useLayoutEffect, useRef, useState } from "react";
import { App, Image, Modal } from "antd";
import { useQuery } from "@tanstack/react-query";
import { modelPricingQuery } from "@/services/api/account-pricing";
import { modelMatchesCapability, useEffectiveConfig } from "@/stores/use-config-store";
import { CreationPrice } from "@/components/creation-price";
import { RefreshCw, Check, Circle, CircleDashed, Clapperboard, Download, FolderPlus, ImagePlus, LoaderCircle, PanelsTopLeft, RotateCcw } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { useDownloadFile } from "@/hooks/use-download-file";
import { useAudioPlayback } from "@/hooks/use-audio-playback";
import { imagePreviewUrl } from "@/services/image-storage";
import { queryVideoTask } from "@/services/api/tasks";
import type { CreationEntry } from "@/services/api/creation-sessions";
import { useAssetStore } from "@/stores/use-asset-store";
import { taskMedia, mergeWorks, taskLabels, type Work, type WorkMedia } from "../../../../shared/works";
import { taskSettings } from "../../../../shared/task-settings";
import { AudioWorkCard } from "@/pages/audio/audio-work-card";
import { WorkCanvasModal, type CanvasResult } from "@/pages/assets/work-canvas-modal";
import type { SendingTurn } from "./use-creation-session";
import { AgentCard } from "@/components/canvas/agent-interaction";
import { RunUsage } from "@/components/canvas/agent-run-controls";
import CanvasServerAgentTimeline from "@/components/canvas/canvas-server-agent-timeline";
import type { AgentThread } from "@/services/api/server-agent";
import { creationGroups, generatedReference, type PlanStep } from "./creation-turns";
import type { ReferenceImage } from "@/types/image";

const action = "inline-flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50";
const resultButton = "inline-flex h-7 min-w-0 items-center justify-center gap-1 rounded-md border border-border bg-card px-1.5 text-[11px] hover:bg-muted disabled:opacity-50 [&_svg]:shrink-0";
const metaKeys = new Set(["size","aspect_ratio","ratio","resolution","quality","duration","seconds","background"]);

function Output({ entry, file, image, onReference }: {
    entry: CreationEntry; file: WorkMedia; image?: ReferenceImage; onReference: (image: ReferenceImage) => void;
}) {
    const { message } = App.useApp();
    const [saving, setSaving] = useState(false);
    const download = useDownloadFile();
    const video = entry.capability === "video";
    const name = video ? "视频" : "图片";
    const save = async () => {
        setSaving(true);
        try {
            const { url, storageKey, width = 0, height = 0, bytes = 0, mimeType } = file;
            const info = { storageKey, width, height, bytes, mimeType: mimeType || (video ? "video/mp4" : "image/png") };
            const common = { title: entry.prompt || name, tags: [], source: name + "创作", metadata: { prompt: entry.prompt, taskId: entry.id, sourceUrl: url } };
            await useAssetStore.getState().addAsset(video
                ? { ...common, kind: "video", coverUrl: "", data: { ...info, url } }
                : { ...common, kind: "image", coverUrl: url, data: { ...info, dataUrl: url } });
            message.success("已加入素材库");
        } catch (error) { message.error(error instanceof Error ? error.message : "保存失败"); }
        finally { setSaving(false); }
    };
    return <div className="flex min-w-0 flex-col gap-1.5">
        {video ? <video controls preload="none" playsInline poster={imagePreviewUrl(file.url)} src={file.url} className="max-h-[60dvh] w-full rounded-xl bg-muted"/>
            : <div className="aspect-square overflow-hidden rounded-xl bg-muted [&_.ant-image]:size-full">
                <Image loading="lazy" width="100%" height="100%" alt="查看生成结果" className="!object-contain" src={imagePreviewUrl(file.url)} preview={{ src: file.url }}/>
            </div>}
        <p className="truncate px-1 text-[11px] tabular-nums text-muted-foreground">
            {[image?.name, file.width && file.height && file.width + " × " + file.height, file.bytes && Math.ceil(file.bytes / 1024) + " KB"].filter(Boolean).join(" · ")}
        </p>
        <div className="flex gap-1">
            <button className={resultButton} disabled={saving} onClick={save} title="加入素材" aria-label="加入素材"><FolderPlus size={13}/><span className="truncate max-sm:hidden">素材</span></button>
            {image && <button className={resultButton} onClick={() => onReference(image)} title="加入参考" aria-label="加入参考"><ImagePlus size={13}/><span className="truncate max-sm:hidden">参考</span></button>}
            <button className={resultButton} title="下载" aria-label="下载" onClick={() => void download(file.url, name + "." + (file.mimeType?.split("/")[1] || (video ? "mp4" : "png")))}><Download size={13}/><span className="truncate max-sm:hidden">下载</span></button>
        </div>
    </div>;
}

function CreationPlan({steps}:{steps:PlanStep[]}){
    const done=steps.filter(step=>step.status==="completed").length;
    return <details open={done!==steps.length} className="rounded-2xl border border-border bg-card px-4 py-3 text-sm">
        <summary className="cursor-pointer font-medium">创作计划 <span className="ml-2 text-xs tabular-nums text-muted-foreground">助手记录 · {done}/{steps.length}</span></summary>
        <ol className="mt-3 space-y-2.5">{steps.map((step,i)=>{
            const finished=step.status==="completed",current=step.status==="in_progress";
            const Icon=finished?Check:current?CircleDashed:Circle;
            return <li key={i} className={"flex items-start gap-2 "+(current?"font-medium":"text-muted-foreground")}>
                <Icon aria-label={finished?"已完成":current?"进行中":"待处理"} className="mt-0.5 shrink-0" size={15}/>
                <span className={finished?"line-through":""}>{step.title}</span>
            </li>;
        })}</ol>
    </details>;
}

function RecoverTask({item,refresh}:{item:CreationEntry;refresh:()=>Promise<void>}){
    const [busy,setBusy]=useState(false);
    const {message}=App.useApp();
    const resume=async()=>{
        setBusy(true);
        try{await queryVideoTask(item,true);await refresh();message.success("已恢复原视频任务的后台处理");}
        catch(error){message.error(error instanceof Error?error.message:"恢复失败");}
        finally{setBusy(false);}
    };
    return <div className="space-y-1 text-xs">
        <p>结果待核对，请勿重复提交</p>
        {item.capability==="video" && item.upstream_id && <button className={action} disabled={busy} onClick={resume}>{busy?"正在恢复…":"恢复原视频任务"}</button>}
        <Link className={action} to="/assets?view=tasks">核对原任务</Link>
    </div>;
}

type Regenerate = (items:CreationEntry[],turnId:string)=>Promise<void>;

function RegenerateDialog({items,submit,close}:{items:CreationEntry[];submit:Regenerate;close:()=>void}) {
    const [turnId]=useState(()=>crypto.randomUUID());
    const [sending,setSending]=useState(false);
    const [error,setError]=useState("");
    const inFlight=useRef(false);
    const {data:pricing,isPending}=useQuery(modelPricingQuery());
    const config=useEffectiveConfig();
    const entry=items[0];
    const available=items.every(item=>modelMatchesCapability(config,item.channel_id+"::"+item.model,item.capability));
    const confirm=async()=>{
        if(inFlight.current || !available)return;
        inFlight.current=true;setSending(true);setError("");
        try { await submit(items,turnId);close(); }
        catch(reason){setError(reason instanceof Error?reason.message:"请核对提交结果");}
        finally{inFlight.current=false;setSending(false);}
    };
    const settings=taskSettings(entry.request || {}).filter(item=>metaKeys.has(item.key)||["images","videos","audios","mode","generate_audio","watermark","fast_mode"].includes(item.key));
    return <Modal open title="重新生成" onOk={confirm} confirmLoading={sending} okText={error?"按原提交重试":"确认生成"}
        okButtonProps={{disabled:!available || isPending}} onCancel={()=>{if(!sending)close();}} cancelText="取消" cancelButtonProps={{disabled:sending}} closable={!sending}>
        <div className="space-y-3 py-2 [overflow-wrap:anywhere]">
            <p className="font-medium">{entry.model} · {items.length} 项</p>
            <p className="text-xs leading-5 text-muted-foreground">{settings.map(s=>s.label+" "+s.children).join(" · ")}</p>
            <p className="max-h-[25dvh] overflow-auto whitespace-pre-wrap rounded-xl bg-muted p-3">{entry.prompt}</p>
            {!!entry.references.length && <Image.PreviewGroup><div className="flex flex-wrap gap-2">{entry.references.map(ref=>
                <Image key={ref.id} width={60} height={60} className="rounded-lg object-cover" alt={ref.name} src={imagePreviewUrl(ref.dataUrl)} preview={{src:ref.dataUrl}}/>)}</div></Image.PreviewGroup>}
            <CreationPrice pricing={pricing} kind={entry.capability} model={entry.model} count={items.length}/>
            <p className="text-xs text-muted-foreground">沿用本轮原参数和素材，新建一轮并单独计费。保留原结果和输入框内容。</p>
            {!available && <p role="alert">原模型已不可用，请使用「复用提示词」另选模型。</p>}
            {error && <p role="alert" className="text-destructive">{error}。请核对任务记录，重试会沿用同一提交标识。</p>}
        </div>
    </Modal>;
}

export function CreationFeed({ regenerate, thread, turns, pending, reuse, reference, refresh, locked }: {
    regenerate: Regenerate; thread?: AgentThread; turns: CreationEntry[][]; pending?: SendingTurn; reuse: (entry: CreationEntry, count?: number) => void;
    reference: (image: ReferenceImage) => void; refresh: () => Promise<void>; locked: boolean;
}) {
    const [repeat,setRepeat]=useState<CreationEntry[]>();
    const [canvas, setCanvas] = useState<CanvasResult | Work | null>(null);
    const assets = useAssetStore(state => state.assets);
    const onPlay = useAudioPlayback();
    const navigate=useNavigate();
    const { groups, generated, messages } = creationGroups(thread, turns);
    const bottom = useRef<HTMLDivElement>(null);
    const last = pending?.turnId || turns.at(-1)?.[0].turnId;
    let imageNumber = 0;
    useLayoutEffect(() => { bottom.current?.scrollIntoView({ block: "end" }); }, [last, turns.length, messages.at(-1)?.itemId]);
    return <div role="region" className="flex flex-col gap-10" aria-label="本次生成结果" onPlayCapture={onPlay}>
        <Image.PreviewGroup>
        {groups.flatMap(group => {
            const chat=group.messages.length && thread ? <div className="space-y-4" key={"agent:"+group.messages[0].itemId}>
                <CanvasServerAgentTimeline detached items={group.messages} onFocusNode={id=>navigate("/canvas/"+thread.projectId+"?node="+encodeURIComponent(id))}/>
            </div> : null;
            if(group.plan)return [chat,<CreationPlan key={"plan:"+group.planId} steps={group.plan}/>];
            if(group.usage)return [chat,<RunUsage key={"usage:"+group.usage.id} run={group.usage} items={messages}/>];
            const items=group.media;
            if(!items)return [chat];
            const entry = items[0];
            const kind = entry.capability;
            const files = items.flatMap(item => item.status === "succeeded" ? taskMedia(item) : []);
            const active = items.some(item => ["pending","running"].includes(item.status));
            const summary = taskSettings(entry.request || {}).filter(setting => metaKeys.has(setting.key));
            const fromAgent=generated.has(entry.id);
            const content=<article key={entry.turnId} className="@container min-w-0">
                <div className={fromAgent?"mb-1":"mb-1 ml-auto max-w-[85%] sm:max-w-[72%]"}>
                    {!!entry.references.length && <Image.PreviewGroup><div className="mb-2 ml-auto flex max-w-[360px] flex-wrap justify-end gap-2">
                        {entry.references.map(ref => <Image key={ref.id} width={80} height={80} loading="lazy" className="rounded-xl !object-cover" src={imagePreviewUrl(ref.dataUrl)} preview={{src:ref.dataUrl}} alt={ref.name}/>)}
                    </div></Image.PreviewGroup>}
                    {fromAgent && !active ? <details className="group/prompt rounded-lg bg-muted/50 px-3 py-2 text-sm">
                        <summary className="cursor-pointer truncate"><span className="group-open/prompt:hidden">{entry.prompt || "查看提示词"}</span><span className="hidden group-open/prompt:inline">收起提示词</span></summary>
                        <p className="mt-2 whitespace-pre-wrap break-words">{entry.prompt}</p>
                    </details> : <p className={"whitespace-pre-wrap px-1 text-[15px] leading-7 text-foreground/90 [overflow-wrap:anywhere] "+(fromAgent?"":"text-right")}>{entry.prompt}</p>}
                </div>
                {(entry.referenceVideos.length > 0 || entry.referenceAudios.length > 0) && <div className="mb-2 flex flex-wrap justify-end gap-2">
                    {[...entry.referenceVideos, ...entry.referenceAudios].map(clip =>
                        <a href={clip.url} key={clip.name} target="_blank" rel="noreferrer" className={resultButton}>{clip.name}</a>)}
                </div>}
                <div className={"mb-3 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground "+(fromAgent?"":"justify-end")}>
                    <time>{new Date(entry.created_at).toLocaleString("zh-CN",{hour12:false})}</time>
                    <span className="max-w-full truncate">{entry.model}</span>
                    {summary.map(item => <span key={item.key}>{item.children}</span>)}
                    <button className={action} disabled={locked} onClick={() => reuse(entry, items.length)}><RotateCcw size={13}/>复用提示词</button>
                    {!active && !items.some(item=>item.status==="unknown") && <button className={action} disabled={locked || !!thread?.activeRunId}
                        onClick={()=>setRepeat(items)}><RefreshCw size={13}/>重新生成</button>}
                </div>
                <div className={kind === "audio" ? "grid max-w-[560px] gap-3" : kind === "video" ? "grid max-w-[640px] gap-3" :
                    items.length >= 5 ? "grid grid-cols-2 gap-2 @2xl:grid-cols-3 @4xl:grid-cols-4 @6xl:grid-cols-5" :
                    items.length === 4 ? "grid max-w-[1080px] grid-cols-2 gap-2 @2xl:grid-cols-3 @4xl:grid-cols-4" :
                    items.length === 3 ? "grid max-w-[800px] grid-cols-2 gap-2 @2xl:grid-cols-3" :
                    items.length === 2 ? "grid max-w-[540px] grid-cols-2 gap-2" : "grid max-w-[280px]"}>
                    {items.map(item => {
                        if (kind === "audio") {
                            const work = mergeWorks(assets, [item]).find(value => value.task?.id === item.id);
                            return work && <AudioWorkCard key={item.id} work={work} onRefresh={refresh} onCanvas={setCanvas} onReuse={() => { if (!locked) reuse(item); }}/>;
                        }
                        const outputs = item.status === "succeeded" ? taskMedia(item) : [];
                        return outputs.length ? outputs.map(file => <Output key={file.url} entry={item} file={file}
                            image={kind === "image" ? generatedReference(file, ++imageNumber) : undefined} onReference={reference}/>) :
                            <div role="status" key={item.id} className="grid min-h-36 place-content-center justify-items-center gap-2 rounded-xl border border-dashed border-border bg-card/80 p-4 text-center text-sm">
                                {["pending","running"].includes(item.status) && <LoaderCircle className="animate-spin" size={18}/>}
                                <span>{taskLabels[item.status] || item.status}</span>
                                {item.error_message && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.error_message}</p>}
                                {item.error_message && <CopyErrorButton task={item} />}
                                {item.status === "failed" && <button className={action} disabled={locked} onClick={() => reuse(item)}>修改后重试</button>}
                                {item.status === "unknown" && <RecoverTask item={item} refresh={refresh}/>}
                            </div>;
                    })}
                </div>
                <footer className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {items.length > 1 && <span>完成 {items.filter(item => item.status === "succeeded").length}/{items.length}</span>}
                    {kind !== "audio" && !!files.length && !active && <button className={action} onClick={() => setCanvas({kind,media:files,title:entry.prompt})}><PanelsTopLeft size={14}/>添加到画布{files.length > 1 ? "（" + files.length + "）" : ""}</button>}
                    <Link className={action} to={"/assets?kind=" + kind}>全部作品</Link>
                </footer>
            </article>;
            if(!fromAgent)return [chat,content];
            const status=active?"生成中":items.some(item=>item.status==="unknown")?"待核对":
                items.every(item=>item.status==="succeeded")?"已完成":items.some(item=>item.status==="succeeded")?"部分完成":items.some(item=>item.status==="failed")?"生成失败":taskLabels[entry.status] ?? "待核对";
            return [chat,<AgentCard key={entry.turnId} title={{image:"图片生成",video:"视频生成",audio:"音频生成"}[kind]}
                icon={<Clapperboard size={17}/>} status={status} controls={null}>{content}</AgentCard>];
        })}
        </Image.PreviewGroup>
        {pending && !turns.some(items => items[0].turnId === pending.turnId) && <article>
            <p className="ml-auto max-w-[72%] whitespace-pre-wrap text-right text-[15px] leading-7 [overflow-wrap:anywhere]">{pending.prompt}</p>
            <p className="my-2 text-right text-xs text-muted-foreground">{pending.model}</p>
            <div role="status" className="flex flex-wrap gap-2">
                {Array.from({ length: pending.count }, (_, i) => <div key={i} className="flex aspect-square w-[min(46%,220px)] items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/50 text-sm text-muted-foreground">
                    <LoaderCircle size={16} className="animate-spin"/>正在生成…
                </div>)}
            </div>
        </article>}
        {repeat && <RegenerateDialog items={repeat} submit={regenerate} close={()=>setRepeat(undefined)}/>}
        <div ref={bottom}/>
    </div>;
}
