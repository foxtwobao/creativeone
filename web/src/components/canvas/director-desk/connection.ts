import { dequal } from "dequal";
import { nanoid } from "nanoid";
import { createCanvasNode, imageMetadata, videoMetadata } from "@/lib/canvas/canvas-node-factory";
import { fitNodeSize } from "@/lib/canvas/canvas-node-size";
import type { CanvasDocumentOp } from "@/lib/canvas/canvas-session";
import type { UploadedFile } from "@/services/file-storage";
import { flushCanvasPersistence, useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { CanvasNodeType } from "@/types/canvas";
import type { DeskAction, Attachment } from "./lib/desk-messages";
import { DIRECTOR_NODE, type DirectorScene } from "./node";

export type DirectorHost = { projectId: string; nodeId: string; commit(ops: CanvasDocumentOp[]): Promise<void>; onClose(): void };

export function connectDirector(port: MessagePort, { projectId, nodeId, commit, onClose }: DirectorHost, storage: { storeFile(file: Blob): Promise<UploadedFile>; readFile(key: string): Promise<Blob> }) {
    const sceneId = `canvas:${projectId}:${nodeId}`;
    let live = true;
    const current = () => {
        const project = useCanvasStore.getState().openProject(projectId);
        const node = project?.nodes.find(item => item.id === nodeId && item.type === DIRECTOR_NODE);
        if (!live || !project || !node) throw new Error("导演台已关闭");
        return { project, node };
    };
    const stored = new Map<string, string>();
    const uploads = new Map<string, UploadedFile>();
    async function upload({ key, file }: Attachment) {
        const previous = uploads.get(key);
        if (previous) return previous;
        const result = await storage.storeFile(file);
        uploads.set(key, result);
        stored.set(key, result.storageKey);
        return result;
    }
    let saved: DirectorScene | undefined;
    async function handle(data: DeskAction) {
        const { project, node } = current();
        const scene = node.metadata?.directorScene;
        switch (data.action) {
            case "load": {
                const files = [];
                for (const { key, storageKey } of scene?.files ?? []) {
                    stored.set(key, storageKey);
                    files.push({ key, file: await storage.readFile(storageKey) });
                }
                saved = scene;
                return { scene: scene ?? null, files, sceneId };
            }
            case "background": {
                const sources = new Set(project.connections.filter(edge => edge.toNodeId === nodeId).map(edge => edge.fromNodeId));
                const image = project.nodes.find(item => sources.has(item.id) && item.type === CanvasNodeType.Image);
                if (!image?.metadata?.storageKey) throw new Error("请先连接一张图片");
                return { name: image.title, file: await storage.readFile(image.metadata.storageKey) };
            }
            case "save": {
                for (const item of data.added) await upload(item);
                const files = data.scene.keys.map(key => {
                    const storageKey = stored.get(key);
                    if (!storageKey) throw new Error("场景文件尚未上传");
                    return { key, storageKey };
                });
                // JSONB reorders keys and drops undefined fields. Compare the serialized values.
                const directorScene: DirectorScene = JSON.parse(JSON.stringify({ ...data.scene, files }));
                const latest = current().node.metadata?.directorScene;
                if (dequal(latest, directorScene)) {
                    await flushCanvasPersistence();
                } else {
                    if (!dequal(latest, saved)) throw new Error("场景已在其他页面修改");
                    try {
                        await commit([{ type: "update_node", id: nodeId, metadata: { directorScene } }]);
                    } finally {
                        // A failed flush may still leave our edit in the cloud store's pending queue.
                        if (dequal(current().node.metadata?.directorScene, directorScene)) saved = directorScene;
                    }
                }
                saved = directorScene;
                return;
            }
            case "recording":
            case "captures": {
                const results = [];
                for (const item of data.action === "recording" ? [data] : data.items) {
                    results.push({ ...item, media: await upload(item) });
                }
                const { node: owner, project: graph } = current();
                let y = owner.position.y;
                const children = new Set(graph.connections.filter(edge => edge.fromNodeId === nodeId).map(edge => edge.toNodeId));
                for (const child of graph.nodes) if (children.has(child.id)) y = Math.max(y, child.position.y + child.height + 36);
                const ops: CanvasDocumentOp[] = [];
                const ids = new Set(graph.nodes.map(item => item.id));
                for (const { key, name, media } of results) {
                    const id = `shot-${nodeId}-${key}`;
                    if (ids.has(id)) continue;
                    ids.add(id);
                    const size = fitNodeSize(media.width || owner.width, media.height || owner.height);
                    const video = data.action === "recording";
                    const metadata = video ? videoMetadata(media) : imageMetadata({ ...media, width: media.width!, height: media.height! });
                    const output = createCanvasNode(video ? CanvasNodeType.Video : CanvasNodeType.Image, owner.position, metadata);
                    const position = { x: owner.position.x + owner.width + 80, y };
                    ops.push({ type: "add_node", node: { ...output, ...size, id, title: name, position } },
                        { type: "connect_nodes", connection: { id: nanoid(), fromNodeId: nodeId, toNodeId: id } });
                    y += size.height + 36;
                }
                if (ops.length) await commit(ops);
                else await flushCanvasPersistence();
                return;
            }
            case "close":
                onClose();
                return;
        }
    }
    // A screenshot can also be referenced by an autosave. Serialize both against the same file map.
    let writes = Promise.resolve();
    port.onmessage = ({ data }) => {
        if (!data?.id || !live) return;
        writes = writes.then(async () => {
            try {
                const value = await handle(data);
                if (live) port.postMessage({ id: data.id, ok: true, value });
            } catch {
                if (live) port.postMessage({ id: data.id, ok: false });
            }
        });
    };
    return () => {
        live = false;
        port.close();
    };
}
