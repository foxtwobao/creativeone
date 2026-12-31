import { CopyErrorButton } from "@/components/copy-error-button";
import { Globe } from "lucide-react";
import { previewUrlFor } from "@/services/image-storage";
import { CanvasNodeType, type CanvasNodeData } from "@/types/canvas";

export { PANORAMA_NODE } from "../../../../../shared/director";

export function PanoramaNode({ node, inputs, open }: { node: CanvasNodeData; inputs?: CanvasNodeData[]; open(node: CanvasNodeData, imageId?: string): void }) {
    const outputs = node.metadata?.images || [];
    const images = outputs.filter(item => item.status === "success" && item.content);
    const sources = images.length ? images.map(image => ({ source: node, key: image.storageKey, imageId: image.id }))
        : (inputs || []).filter(item => item.type === CanvasNodeType.Image && item.metadata?.content)
            .map(source => ({ source, key: source.metadata?.storageKey, imageId: undefined }));
    const pending = outputs.filter(item => item.status === "loading").length;
    const error = outputs.find(item => item.status === "error");
    return <div className="relative flex size-full overflow-hidden">
        {!sources.length && <div className="grid size-full place-content-center gap-2 text-center text-sm">
            <Globe className="mx-auto" />
            {pending ? "正在生成全景…" : "输入场景描述生成，或连接一张 2:1 全景图"}
        </div>}
        {sources.map(({ source, key, imageId }) => {
            const preview = previewUrlFor(key);
            return <div key={imageId || source.id} className="relative grid h-full min-w-0 flex-1 place-items-center" onDoubleClick={event => { event.stopPropagation(); open(source, imageId); }}>
                {preview && <img src={preview} draggable={false} className="pointer-events-none absolute size-full object-cover" alt="" />}
                <button type="button" title={source.title} className="relative flex items-center gap-1 rounded-lg bg-background/90 px-3 py-2 text-sm text-foreground hover:bg-background"
                    onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onClick={() => open(source, imageId)}>
                    <Globe size={16}/>查看全景
                </button>
            </div>;
        })}
        {(error || pending > 0) && <div role="status" className="absolute inset-x-0 bottom-0 bg-background/90 px-3 py-1 text-xs text-foreground">
            {pending ? `生成中 · ${outputs.length - pending}/${outputs.length}` : error?.errorDetails || "全景生成失败"}
            {!pending && error && <CopyErrorButton node={node} slot={error} />}
        </div>}
    </div>;
}
