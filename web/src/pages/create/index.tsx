import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Spin } from "antd";
import { PanelsTopLeft } from "lucide-react";
import CanvasServerAgentPanel from "@/components/canvas/canvas-server-agent-panel";
import { flushCanvasPersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { previewUrlFor } from "@/services/image-storage";
import { CanvasNodeType } from "@/types/canvas";

export default function CreatePage() {
    const { id = "" } = useParams();
    const navigate = useNavigate();
    const project = useCanvasStore(state => state.current?.id === id ? state.current : null);
    const [loaded, setLoaded] = useState("");
    const [error, setError] = useState("");
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        let live = true;
        setError("");
        setLoaded("");
        useCanvasStore.getState().refreshProject(id).then(() => {
            if (live) setLoaded(id);
        }).catch(reason => { if (live) setError(reason.message); });
        return () => { live = false; };
    }, [id, retry]);

    if (error) return <Alert className="m-12" type="error" title={error} action={<Button onClick={() => setRetry(value => value + 1)}>重试</Button>} />;
    if (!project || loaded !== id) return <div className="grid h-full place-items-center"><Spin /></div>;
    const focusUrl = (node: string) => `/canvas/${id}?node=${encodeURIComponent(node)}`;
    return <main className="mx-auto flex h-full max-w-5xl flex-col px-2 pt-2 sm:px-6 sm:py-4">
        <div className="flex h-12 shrink-0 items-center gap-3 px-3 max-[700px]:pl-12">
            <Link className="flex min-w-0 shrink items-center gap-2 text-sm font-medium" to={`/canvas/${id}`}>
                <PanelsTopLeft size={16} className="shrink-0" /><span className="truncate">{project.title}</span>
            </Link>
            <nav className="flex min-w-0 flex-1 justify-start gap-2 overflow-x-auto" aria-label="定位画布节点">
                {project.nodes.map(node => {
                    const preview = node.type === CanvasNodeType.Image && previewUrlFor(node.metadata?.storageKey);
                    return <Link key={node.id} to={focusUrl(node.id)} title={node.title} className="flex h-9 max-w-36 shrink-0 items-center gap-2 rounded-lg bg-foreground/5 px-2 text-xs hover:bg-foreground/10">
                        {preview && <img src={preview} loading="lazy" alt="" className="size-7 shrink-0 rounded object-cover" />}
                        <span className="truncate">{node.title}</span>
                    </Link>;
                })}
            </nav>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden rounded-2xl border border-border">
            <CanvasServerAgentPanel key={id} standalone selectedNodeIds={[]} onFlush={flushCanvasPersistence} onFocusNode={node => navigate(focusUrl(node))} />
        </div>
    </main>;
}
