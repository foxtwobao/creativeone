import { useMemo, useState } from "react";
import { Code2, Download, PencilLine } from "lucide-react";
import { App, Modal } from "antd";
import DOMPurify from "dompurify";
import { saveAs } from "file-saver";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { CanvasNodeData, CanvasNodeMetadata } from "@/types/canvas";
import { getNodeDefinition } from "@/lib/canvas/node-registry";

const formats = { markdown: "Markdown", html: "HTML", svg: "SVG" };
type Format = keyof typeof formats;

function Preview({ format, source }: { format: Format; source: string }) {
    const markup = useMemo(() => {
        if (format === "markdown") return "";
        const safe = DOMPurify.sanitize(source, {
            USE_PROFILES: { html: format === "html", svg: true, svgFilters: true },
            FORBID_TAGS: ["a", "form", "animate", "set", "foreignObject", "meta", "link", "base"],
            FORBID_ATTR: ["href", "xlink:href", "action", "srcset"],
        });
        return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"><style>body{font:14px/1.6 system-ui;overflow-wrap:anywhere;color-scheme:light dark}svg,img{max-width:100%;height:auto}</style>${safe}`;
    }, [format, source]);
    if (!source) return <div className="grid h-full place-content-center justify-items-center gap-2 text-sm opacity-70"><Code2 size={20}/>编辑内容或连接文本</div>;
    return format === "markdown"
        ? <div className="agent-streamdown h-full overflow-auto p-4 text-sm [overflow-wrap:anywhere] [&_h1]:text-xl [&_h2]:text-lg [&_li]:ml-4 [&_li]:list-disc [&_pre]:whitespace-pre-wrap">
            <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{ img: ({alt}) => <span>{alt}</span>, a: ({children}) => <span>{children}</span> }}>{source}</Markdown>
        </div>
        : <iframe sandbox="" referrerPolicy="no-referrer" title={formats[format] + " 预览"} className="size-full border-0" srcDoc={markup}/>;
}

export default function DocumentNode({ node, inputs, update }: {
    node: CanvasNodeData; inputs?: CanvasNodeData[]; update(id: string, patch: Partial<CanvasNodeMetadata>): void;
}) {
    const { message } = App.useApp();
    const content = node.metadata?.content || "";
    const format = node.metadata?.format || "markdown";
    const [draft, setDraft] = useState<{ source: string; format: Format; original: string; originalFormat: Format }>();
    const input = inputs?.flatMap(item => {
        const resource = getNodeDefinition(item.type)?.resource?.(item);
        return resource?.kind === "text" ? [resource.text] : [];
    }).join("\n") || "";
    const render = (value: string) => value ? value.replaceAll("{{input}}", () => input) : input;
    const edit = () => setDraft({ source: content, format, original: content, originalFormat: format });
    const save = () => {
        if (!draft) return;
        if (draft.original !== content || draft.originalFormat !== format) return message.warning("节点内容已变化，请复制草稿并重新打开。");
        update(node.id, { format: draft.format, content: draft.source });
        setDraft(undefined);
    };
    return <div className="relative size-full overflow-hidden" onDoubleClick={event => { event.stopPropagation(); edit(); }}>
        <div className="pointer-events-none size-full" inert><Preview format={format} source={render(content)}/></div>
        <button type="button" className="absolute right-2 bottom-2 flex items-center gap-1 rounded-lg bg-background/90 p-2 text-xs text-foreground hover:bg-accent"
            onMouseDown={e => e.stopPropagation()} onPointerDown={e => e.stopPropagation()} onClick={edit}><PencilLine size={14}/>编辑 {formats[format]}</button>
        {draft && <Modal open width="min(1100px,96vw)" title="内容渲染" onCancel={() => setDraft(undefined)} onOk={save} okText="应用到节点" cancelText="取消">
            <div data-canvas-shortcuts-ignore onMouseDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
                <div className="my-3 flex flex-wrap items-center gap-1">
                    {(Object.keys(formats) as Format[]).map(key => <button key={key} type="button" aria-pressed={key === draft.format}
                        className="rounded-md px-3 py-1 text-sm hover:bg-accent aria-pressed:bg-accent" onClick={() => setDraft({ ...draft, format: key })}>{formats[key]}</button>)}
                    <button type="button" className="ml-auto inline-flex items-center gap-1 text-xs" onClick={() => saveAs(new Blob([draft.source], { type: "text/plain;charset=utf-8" }), node.title + "." + (draft.format === "markdown" ? "md" : draft.format))}><Download size={14}/>下载源码</button>
                </div>
                <div className="grid h-[55vh] grid-rows-2 gap-3 sm:grid-cols-2 sm:grid-rows-1">
                    <textarea aria-label="编辑源码" className="size-full resize-none rounded-xl border border-border bg-background p-3 font-mono text-sm" value={draft.source} placeholder="用 {{input}} 引入上游文本" onChange={event => setDraft({ ...draft, source: event.target.value })}/>
                    <div className="min-h-0 overflow-hidden rounded-xl border border-border"><Preview format={draft.format} source={render(draft.source)}/></div>
                </div>
                <p className="mt-3 text-xs text-muted-foreground">用 {"{{input}}"} 引入上游文本。预览禁用脚本和外部资源，下载保留原始源码。</p>
            </div>
        </Modal>}
    </div>;
}
