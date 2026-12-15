import { randomUUID } from "node:crypto";
import { z } from "zod";
import { cameraTransform, createDefaultDirectorProject, DIRECTOR_NODE } from "../../../shared/director.js";
import type { CanvasNodeData } from "../../../web/src/types/canvas.js";
import { ToolParameterError } from "./schema.js";

export const cameraInput = z.object({
    nodeId: z.string().min(1),
    shots: z.array(z.object({
        name: z.string().trim().min(1), targetObjectId: z.string().min(1),
        angle: z.number().finite(), distance: z.number().finite().positive(),
        height: z.number().finite(), fov: z.number().finite().min(10).max(120),
    }).strict()).min(1),
}).strict();

function sceneOf(node: CanvasNodeData) {
    if (node.type !== DIRECTOR_NODE) throw new ToolParameterError("请选择 3D 导演台节点。");
    return node.metadata?.directorScene ?? { project: createDefaultDirectorProject(), files: [], keys: [] };
}

export function directorSummary(node: CanvasNodeData) {
    const { objects, cameras } = sceneOf(node).project;
    return {
        targets: objects.filter(item => item.visible && item.kind !== "camera" && item.kind !== "panorama")
            .map(({ id, name, transform, kind }) => ({ id, name, kind, position: transform.position })),
        cameras: cameras.map(({ id, name, transform, targetObjectId, fov }) => ({ id, name, position: transform.position, targetObjectId, fov })),
    };
}

// Host computes coordinates. No model-supplied scene, asset key or script is accepted.
export function appendCameras(node: CanvasNodeData, input: z.infer<typeof cameraInput>) {
    const scene = structuredClone(sceneOf(node));
    const { targets } = directorSummary(node);
    const { cameras, objects } = scene.project;
    const added = [];
    for (const shot of input.shots) {
        const target = targets.find(item => item.id === shot.targetObjectId);
        if (!target) throw new ToolParameterError("对焦对象不存在或已隐藏，请重新读取导演台。");
        const [x, y, z] = target.position;
        const angle = (shot.angle % 360) * Math.PI / 180;
        const transform = cameraTransform([x + Math.sin(angle) * shot.distance, y + shot.height, z + Math.cos(angle) * shot.distance]);
        if (!transform.position.every(Number.isFinite)) throw new ToolParameterError("机位坐标无效。");
        if (cameras.some(camera => camera.targetObjectId === target.id && camera.fov === shot.fov &&
            camera.transform.position.every((value, i) => value === transform.position[i]))) continue;
        const id = randomUUID();
        cameras.push({ id, name: shot.name, transform, targetMode: "object", targetObjectId: target.id, target: target.position,
            fov: shot.fov, lastCaptureUrl: null, captures: [] });
        objects.push({ id: randomUUID(), name: shot.name, kind: "camera", visible: true, locked: false, linkedCameraId: id, transform });
        scene.project.activeCameraId = id;
        added.push({ ...shot, targetName: target.name, id });
    }
    return { added, node: { ...node, metadata: { ...node.metadata, directorScene: scene } } };
}
