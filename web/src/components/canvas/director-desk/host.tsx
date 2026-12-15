import { workbenchPalette } from "@/lib/workbench-palettes";
import type { CanvasPluginAi } from "@/types/canvas-plugin";
import { sceneSummarySchema } from "./api/camera-layouts";
import { CameraPlanner, type PlanningSession } from "./camera-planner";
// Cloud host for basketikun/infinite-canvas v1.0.0 director-desk. The editor only receives its own MessagePort.
import { uploadImage, getImageBlob } from "@/services/image-storage";
import { getMediaBlob, uploadMediaFile, type UploadedFile } from "@/services/file-storage";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import studioDocument from "virtual:director-studio";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { connectDirector, type DirectorHost } from "./connection";

async function storeFile(file: Blob): Promise<UploadedFile> {
    if (file.type.startsWith("image/")) {
        const image = await uploadImage(file);
        if (!image.storageKey) throw new Error("截图未保存");
        return { ...image, storageKey: image.storageKey };
    }
    return uploadMediaFile(file.type.startsWith("video/") ? file : file.slice(0, file.size, "application/octet-stream"));
}

async function readFile(storageKey: string) {
    const file = await (storageKey.startsWith("image:") ? getImageBlob(storageKey) : getMediaBlob(storageKey));
    if (!file) throw new Error("场景文件已移除");
    return file;
}

export default function DirectorDesk({ projectId, nodeId, commit, onClose, ai }: DirectorHost & { ai: CanvasPluginAi }) {
    const [planner, setPlanner] = useState<PlanningSession>();
    const container = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    close.current = onClose;
    useEffect(() => {
        const frame = document.createElement("iframe");
        frame.title = "3D 导演台";
        frame.className = "block h-full w-full border-0";
        frame.setAttribute("sandbox", "allow-scripts allow-downloads");
        const { port1: port, port2 } = new MessageChannel();
        const disconnect = connectDirector(port, { projectId, nodeId, commit, onClose: () => close.current() }, { storeFile, readFile });
        port.addEventListener("message", ({ data }) => {
            if (data?.action !== "plan" || data.scene?.sceneId !== `canvas:${projectId}:${nodeId}`) return;
            const scene = sceneSummarySchema.safeParse(data.scene);
            if (scene.success) setPlanner({ port, scene: scene.data, requestId: data.requestId });
        });
        const sendTheme = () => {
            const { theme, palette } = useThemeStore.getState();
            const selected = workbenchPalette(palette);
            const { canvas, node } = canvasThemes[theme];
            const colors = { background: canvas.background, surface: node.fill, panel: node.panel,
                border: node.stroke, text: node.text, muted: node.muted, accent: node.activeStroke };
            port.postMessage({ theme, colors: selected ?? Object.fromEntries(Object.entries(colors).map(([key, value]) =>
                [key, value.replace(/^var\([^,]+, (.*)\)$/, "$1")])) });
        };
        const unsubscribe = useThemeStore.subscribe(sendTheme);
        frame.onload = () => {
            frame.contentWindow?.postMessage("director-desk:open", "*", [port2]);
            sendTheme();
            frame.focus();
        };
        frame.srcdoc = studioDocument;
        container.current!.append(frame);
        return () => {
            unsubscribe();
            disconnect();
            frame.onload = null;
            frame.remove();
        };
    }, [projectId, nodeId, commit]);
    return createPortal(<div role="dialog" aria-modal="true" aria-label="3D 导演台" className="fixed inset-0 z-[2000] bg-background">
        <div ref={container} inert={Boolean(planner)} className="h-full" />
        {planner && <CameraPlanner key={planner.requestId} ai={ai} session={planner} onClose={() => setPlanner(undefined)} />}
    </div>, document.body);
}
