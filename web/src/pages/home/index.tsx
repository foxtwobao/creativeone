// Workbench home and composer adapted from basketikun/infinite-canvas v1.0.0 (MIT).
import { Suspense, useEffect, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate } from "react-router-dom";
import { App, Button, Drawer, Spin } from "antd";
import { ArrowUpRight, History, Plus } from "lucide-react";
import { motion } from "motion/react";
import { useTranslation } from "react-i18next";
import { useCreationSession } from "./use-creation-session";
import { CreationFeed } from "./creation-feed";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import { openCreationCanvas, type CreationEntry } from "@/services/api/creation-sessions";
import { modelAudioTypeOf, useConfigStore } from "@/stores/use-config-store";
import { defaultMusicInput } from "../../../../shared/audio";
import { greeting } from "@/lib/greeting";
import { cn } from "@/lib/utils";
import { CreationAgentActions } from "./creation-agent-actions";
import { CreationHistory } from "@/components/layout/creation-history";
import { WorkbenchHistory } from "@/components/layout/workbench-history";
import { useCopyText } from "@/hooks/use-copy-text";
import { PromptDetailDialog } from "@/pages/prompts/components/prompt-detail-dialog";
import { useAssetStore } from "@/stores/use-asset-store";
import { CreationComposer, type CreationMode } from "./creation-composer";
import { reusedSettings } from "./use-creation-config";
import { useCreationFields, type MediaControls } from "./creation-fields";
import { useCloudStore } from "@/stores/use-cloud-store";
import { lazyWithReload } from "@/lib/lazy-with-reload";
import { usePromptList } from "@/components/prompts/use-prompt-list";
import { ALL_PROMPTS_OPTION, type Prompt } from "@/services/api/prompts";
import type { AgentAttachment } from "@/services/api/server-agent";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
const pages = {
    image: lazyWithReload(() => import("@/pages/image")),
    video: lazyWithReload(() => import("@/pages/video")),
    audio: lazyWithReload(() => import("@/pages/audio")),
};

export default function HomePage({ initialMode }: { initialMode?: CreationMode }) {
    const { message, modal } = App.useApp();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const location = useLocation();
    const history = location.pathname === "/create";
    const requested = new URLSearchParams(location.search).get("type");
    const requestedMode = requested === "agent" || requested === "audio" || requested === "image" || requested === "video" ? requested : undefined;
    const copy=useCopyText();
    const [detail,setDetail]=useState<Prompt|null>(null);
    const [records, setRecords] = useState(false);
    const fields = useCreationFields();
    const feed = useCreationSession(fields);
    const docked = !!feed.session;
    const unconfirmed = !!fields.audioPending[0];
    const blocked = useBlocker(unconfirmed);
    useEffect(() => {
        if (blocked.state === "blocked") {
            message.warning("请先确认原音频提交，再切换对话。");
            blocked.reset();
        }
    }, [blocked, message]);
    const [tab, setMode] = useState<"create" | "canvas">("create");
    const mode = history ? "create" : tab;
    const defaultMode = useServerAgentStore<CreationMode | undefined>(({ enabled, config }) =>
        enabled === undefined ? undefined : enabled && config?.models.length ? "agent" : "image");
    const [selectedMode, setType] = useState<CreationMode | undefined>(() => {
        const resume = useCloudStore.getState().authorizationResume;
        const draft = resume?.draft as { creationMode?: string } | undefined;
        if (resume?.returnTo === location.pathname + location.search && draft?.creationMode === "video") return "video";
        if (resume?.returnTo === location.pathname + location.search && draft?.creationMode === "image") return "image";
        return undefined;
    });
    const sessionMode = feed.thread ? "agent" : feed.turns.at(-1)?.[0]?.capability;
    const type = selectedMode ?? requestedMode ?? initialMode ?? sessionMode ?? defaultMode;
    const [prompt, setPrompt] = type === "audio" ? fields.audioPrompt : fields.prompt;
    const [uploading, setUploading] = useState(false);
    const [busy, setBusy] = useState(false);
    const lock = useRef(false);
    const composer = useRef<HTMLElement>(null);
    const { items, query } = usePromptList({ keyword: "", tags: [], category: ALL_PROMPTS_OPTION, enabled: !history && !initialMode && !docked && mode === "create" });
    const start = async (model?: string, attachments: AgentAttachment[] = []) => {
        if (lock.current || uploading) return;
        lock.current = true;
        setBusy(true);
        try {
            const canvas = useCanvasStore.getState();
            const title = t("canvas.defaultTitle", { count: canvas.projects.length + 1 });
            if (model) await feed.sendAgent(model,attachments);
            else navigate(`/canvas/${await canvas.createProject(title)}`);
        } catch (error) {
            message.error(error instanceof Error ? error.message : "创作启动失败");
        } finally {
            lock.current = false;
            setBusy(false);
        }
    };
    const enterCanvas = async () => {
        if (!feed.session || lock.current) return;
        lock.current = true;
        setBusy(true);
        try {
            const {projectId,threadId} = await openCreationCanvas(feed.session);
            const store = useServerAgentStore.getState();
            if (store.pending[projectId] && store.pending[projectId].threadId !== threadId) {
                message.warning("请先核对画布助手的原提交");
                return;
            }
            store.select(projectId,threadId);
            useServerAgentStore.setState({open:true});
            navigate(`/canvas/${projectId}?thread=${threadId}`);
        } catch (error) {
            message.error((error as Error).message);
        } finally {
            lock.current = false;
            setBusy(false);
        }
    };
    const fill = (text: string) => {
        const apply = () => {
            setPrompt(text);
            composer.current?.scrollIntoView({ block: "center" });
            composer.current?.querySelector<HTMLElement>("textarea,[contenteditable=true]")?.focus();
        };
        if (prompt.trim() && prompt !== text) modal.confirm({ title: "用这段灵感替换当前内容？", okText: "替换", cancelText: "取消", onOk: apply });
        else apply();
    };

    const locked = busy || uploading || feed.busy || unconfirmed || !!feed.pendingRun;
    const clearDraft = () => {
        fields.options[1]({});
        fields.prompt[1](""); fields.audioPrompt[1](""); fields.attachments[1]([]);
        fields.images[1]([]); fields.videos[1]([]); fields.audios[1]([]);
        fields.followImage[1](true);
        fields.audioTaskId[1](undefined);
        fields.title[1](""); fields.speech[1](undefined); fields.music[1]({ ...defaultMusicInput });
    };
    const previous = useRef(feed.session);
    useEffect(() => {
        const changed = previous.current !== feed.session;
        previous.current = feed.session;
        if (changed && !feed.pending && !lock.current) {
            setType(undefined);
            clearDraft();
        }
    }, [feed.session]);
    const reuse = (entry: CreationEntry, count = 1) => {
        const apply = () => {
            if (locked) return;
            const kind = entry.capability;
            changeMode(kind);
            const { config } = useConfigStore.getState();
            if (kind === "audio") {
                fields.audioTaskId[1](undefined);
                const input = entry.request?.audio_input;
                if (input && ("text" in input) !== (modelAudioTypeOf(config, config.audioModel) === "gemini-tts"))
                    message.info("已保留当前模型，切换到对应音频类型可使用原参数。");
                if (input && "text" in input) fields.speech[1](input);
                else if (input) fields.music[1](input);
                fields.title[1](entry.title || "");
                fields.audioPrompt[1](entry.prompt);
            } else {
                const options = reusedSettings(entry, count, config);
                fields.options[1](current => ({ ...current, ...options }));
                fields.prompt[1](entry.prompt);
                fields.images[1](entry.references);
                fields.followImage[1](false);
                fields.videos[1](entry.referenceVideos);
                fields.audios[1](entry.referenceAudios);
            }
            composer.current?.querySelector<HTMLElement>("textarea,[contenteditable=true]")?.focus();
        };
        const draft = (entry.capability === "audio" ? fields.audioPrompt : fields.prompt)[0];
        if (draft.trim() && draft !== entry.prompt) modal.confirm({ title: "替换当前提示词、参考素材和生成参数？", okText: "替换", cancelText: "取消", onOk: apply });
        else apply();
    };
    const changeMode = (next: CreationMode) => {
        setType(next);
        if (feed.session) navigate(location.pathname + "?session=" + encodeURIComponent(feed.session) + "&type=" + next, { replace: true });
    };
    const acceptedId = fields.audioTaskId[0];
    const accepted = acceptedId && feed.turns.flat().find(item => item.id === acceptedId);
    const render = (media?: MediaControls) => <CreationComposer fields={fields} media={media} changeMode={changeMode}
        fill={fill} busy={busy || uploading || feed.busy || feed.loading || !!feed.pendingRun || (type === "agent" && !!feed.activeRun)} setUploading={setUploading} startAgent={start} docked={docked}
        onSubmit={feed.submit} audioStatus={accepted ? accepted.status : undefined}/>;
    const Page = type && type !== "agent" ? pages[type] : null;
    const loading = <div className="grid min-h-40 place-items-center"><Spin/></div>;
    const input = <section ref={composer} className="mx-auto w-full max-w-5xl xl:max-w-6xl 2xl:max-w-[1280px]" hidden={mode !== "create"} aria-label="开始创作">
        {!type ? loading : Page ? <Suspense fallback={loading}><Page home={{ ...fields, imageHistory: feed.imageHistory, render }}/></Suspense> : render()}
    </section>;
    const recordButton = <button type="button" className="studio-chip shrink-0" disabled={locked} onClick={() => setRecords(true)}><History size={15}/>创作记录</button>;
    const first = feed.turns[0]?.[0];
    return <main className="relative flex h-full min-w-0 flex-col overflow-hidden bg-background bg-[radial-gradient(#e5e7eb_1px,transparent_1px)] [background-size:16px_16px] dark:bg-[radial-gradient(rgba(245,245,244,.16)_1px,transparent_1px)] text-foreground">
        {docked ? <>
            <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-4 pt-6 sm:px-6 md:px-8 xl:px-10 lg:pt-10">
                <div className="mx-auto w-full max-w-5xl xl:max-w-6xl 2xl:max-w-[1280px]">
                    <header className="mb-10 flex items-center justify-between gap-3 max-[700px]:pl-10 max-[520px]:flex-col max-[520px]:items-start">
                        <h2 className="max-w-full truncate text-xl font-semibold tracking-[-0.03em] sm:text-[26px]">{feed.title || first?.prompt || feed.pending?.prompt || "新对话"}</h2>
                        <div className="flex shrink-0 items-center gap-2">
                            <button className="studio-chip" disabled={locked || !type} onClick={() => {
                                clearDraft();
                                navigate(location.pathname + "?type=" + type);
                            }}><Plus size={15}/>新建对话</button>
                            {(feed.thread || first) && <button type="button" className="studio-chip" disabled={locked || !!feed.activeRun || feed.generating}
                                title={feed.activeRun || feed.generating ? "请先完成当前对话或生成" : "带着创作要求、参考和作品进入全能画布"}
                                onClick={enterCanvas}>进入画布</button>}
                            {recordButton}
                        </div>
                    </header>
                    {feed.error && <Button onClick={feed.refresh}>创作记录加载失败，重试</Button>}
                    {feed.loading && !feed.pending && <Spin/>}
                    {!feed.error && !feed.loading && !feed.pending && !feed.thread && !first && <p className="text-center text-sm text-muted-foreground">暂无已保存的生成记录</p>}
                    <CreationFeed key={feed.session} regenerate={feed.regenerate} thread={feed.thread} turns={feed.turns} pending={feed.pending} reuse={reuse} refresh={feed.refresh} locked={locked}
                        reference={ref => {
                            if (locked) return;
                            if (type === "audio") changeMode("image");
                            fields.images[1](items => items.some(item => item.dataUrl === ref.dataUrl) ? items : [...items, ref]);
                            message.success("已加入参考");
                        }}/>
                    {feed.thread && <CreationAgentActions key={feed.thread.id} thread={feed.thread} refresh={feed.refresh}
                        pending={feed.pendingRun} retry={()=>feed.sendAgent(feed.pendingRun!.input.model,feed.pendingRun!.input.attachments||[])}/>}
                </div>
            </div>
            {!(type === "agent" && (feed.activeRun || feed.pendingRun)) && <div className="thin-scrollbar max-h-[55%] shrink-0 overflow-y-auto bg-gradient-to-t from-background via-background to-transparent px-3 pb-3 pt-5 sm:px-6 sm:pb-5 md:px-8 xl:px-10">
                {input}
            </div>}
        </> : <div className="thin-scrollbar min-h-0 flex-1 overflow-y-auto">
        <div className={cn("w-full px-4 pb-16 pt-9 sm:px-6 sm:pt-14 md:px-8 xl:px-10", initialMode && "flex min-h-full flex-col justify-center")}>
            <div className="mb-3 flex justify-end">{recordButton}</div>
            <header className="text-center">
                <h1 className="text-balance text-3xl font-semibold tracking-tight sm:text-[38px]">
                    {greeting()}，今天想要<span className="text-primary">创作</span>什么？
                </h1>
                {!history && !initialMode && <div className="relative mt-8 inline-flex items-center rounded-full border border-border bg-foreground/[0.03] p-1" aria-label="首页模式">
                    {(["create", "canvas"] as const).map((item) => <button key={item} type="button" aria-pressed={mode === item}
                        className={cn("relative h-9 min-w-32 rounded-full px-6 text-sm transition-colors", mode === item ? "font-medium text-background" : "text-muted-foreground hover:text-foreground")}
                        disabled={busy || uploading} onClick={() => setMode(item)}>
                        {mode === item ? <motion.span layoutId="home-mode-indicator" className="absolute inset-0 rounded-full bg-foreground shadow-sm" transition={{ type: "spring", stiffness: 420, damping: 34 }} /> : null}
                        <span className="relative z-10" style={mode === item ? {color:"var(--background)"} : undefined}>{item === "create" ? "创作" : "画布"}</span>
                    </button>)}
                </div>}
            </header>
            <div className="mt-8">{input}</div>
            {mode === "canvas" ? <section className="mt-8 space-y-4">
                <Button type="primary" icon={<Plus size={16} />} disabled={uploading} loading={busy} onClick={() => void start()}>新建空白画布</Button>
                <WorkbenchHistory section="canvas" />
            </section> : history ? <div className="mt-8"><WorkbenchHistory section="create" /></div> : initialMode ? null :
                <section className="mt-14">
                    <div className="mb-4 flex items-center justify-between"><h2 className="text-lg font-semibold">灵感广场</h2><Link to="/prompts" className="flex items-center gap-1 text-sm text-muted-foreground">查看全部<ArrowUpRight size={14} /></Link></div>
                    {query.isError && <Button onClick={() => void query.refetch()}>重新加载灵感</Button>}
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,224px),1fr))] gap-4">
                        {items.map(item => <button key={item.sourceId + ":" + item.id} disabled={busy} className="group min-w-0 overflow-hidden rounded-2xl border border-border bg-background text-left" onClick={() => setDetail(item)}>
                            {item.coverUrl ? <img src={item.coverUrl} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-[4/3] w-full object-cover" /> : <p className="line-clamp-4 p-4 text-sm text-muted-foreground">{item.prompt}</p>}
                            <span className="block truncate p-3 text-sm font-medium group-hover:text-primary">{item.title}</span>
                        </button>)}
                    </div>
                </section>}
        </div>
        </div>}
        <PromptDetailDialog prompt={detail} onClose={()=>setDetail(null)} onCopy={value=>copy(value,t("common.promptCopied"))}
            onUse={value=>{setDetail(null);fill(value);}}
            onSaveAsset={async item=>{
                try{await useAssetStore.getState().addAsset({kind:"text",title:item.title,coverUrl:item.coverUrl,tags:item.tags,source:item.category,data:{content:item.prompt}});message.success("已加入素材库");}
                catch(error){message.error(error instanceof Error?error.message:"保存失败");}
            }}/>
        <Drawer open={records} onClose={() => setRecords(false)} title="创作记录" size="min(480px, 100vw)">
            {records && <CreationHistory close={()=>setRecords(false)}/>}
        </Drawer>
    </main>;
}
