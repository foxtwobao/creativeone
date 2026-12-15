import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowUpRight, Columns2, PanelsTopLeft, Rows2 } from "lucide-react";
import { WorkCanvasModal, type CanvasResult } from "@/pages/assets/work-canvas-modal";
import styles from "@/layouts/creation-workbench.module.css";

type Result = { status: "success" | "pending" | "failed" };
type Recent = Result & { id: string; title: string; detail: string; open(): void };

export function CreationResults({ kind, history, results, media, elapsed, status, actions, recent, onHistory, children }: {
    kind: "image" | "video" | "audio";
    history?: boolean;
    results?: Result[];
    media?: CanvasResult["media"];
    elapsed?: string;
    status?: string;
    actions?: ReactNode;
    recent?: Recent[];
    onHistory(): void;
    children: ReactNode;
}) {
    const [canvas, setCanvas] = useState<CanvasResult | null>(null);
    const [large, setLarge] = useState(false);
    const total = results?.length ?? 0;
    const multiple = total > 1;
    const completed = results?.filter(item => item.status === "success").length;
    const failed = results?.filter(item => item.status === "failed").length;
    const progress = elapsed ? `生成中 · ${elapsed}` : results?.some(item => item.status === "pending") ? "待完成" : "";
    const summary = status || [multiple ? `完成 ${completed}/${total}` : completed ? "已完成" : "",
        failed ? (multiple ? `${failed} 项失败` : "生成失败") : "", progress].filter(Boolean).join(" · ");
    return <section aria-label="本次生成结果" className={styles.output}>
        <header className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="mr-auto">
                <h2 className="text-base font-semibold">{history ? "历史作品" : "生成结果"}</h2>
                <div role="status" className="mt-1 text-xs text-muted-foreground">{summary}</div>
            </div>
            {actions}
            {kind !== "audio" && !!media?.length && !progress && <button type="button" className="studio-chip"
                onClick={() => setCanvas({ kind, media, title: kind === "image" ? "图片作品" : "视频作品" })}>
                <PanelsTopLeft size={14}/>添加到画布{media.length > 1 ? `（${media.length}）` : ""}
            </button>}
            {multiple && <button type="button" className="studio-chip" onClick={() => setLarge(!large)}>
                {large ? <><Columns2 size={14}/>网格</> : <><Rows2 size={14}/>大图</>}
            </button>}
            <Link className="studio-chip !text-foreground" to={`/assets?kind=${kind}`}>全部作品<ArrowUpRight size={14}/></Link>
        </header>
        <div className={multiple && !large ? styles.gallery : "grid min-w-0 grid-cols-1 gap-4"}>{children}</div>
        <div className={styles.history}>
            <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-medium">{recent ? "最近创作" : "创作历史"}</h3>
                <button type="button" className="studio-chip" onClick={onHistory}>全部记录</button>
            </div>
            {recent && <div className="grid gap-2 sm:grid-cols-2">{recent.map(item =>
                <button key={item.id} type="button" className="min-w-0 rounded-xl border border-border p-3 text-left hover:bg-accent" onClick={item.open}>
                    <span className="block truncate text-sm">{item.title}</span>
                    <span className="mt-1 block truncate text-xs text-muted-foreground">{item.detail} · {item.status === "success" ? "已完成" : item.status === "pending" ? "待完成" : "失败"}</span>
                </button>)}</div>}
            {recent?.length === 0 && <p className="text-xs text-muted-foreground">暂无创作记录</p>}
        </div>
        {canvas && <WorkCanvasModal work={canvas} onClose={() => setCanvas(null)} />}
    </section>;
}
