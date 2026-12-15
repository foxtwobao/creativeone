import type { CanvasNodeData } from "@/types/canvas";
import { nodeBounds } from "../../../../shared/canvas-groups";

export const arrangements = {
    left: "左对齐", center: "水平居中", right: "右对齐",
    top: "顶对齐", middle: "垂直居中", bottom: "底对齐",
    horizontal: "水平等距", vertical: "垂直等距",
};
export type Arrangement = keyof typeof arrangements;

export function arrangementTargets(selected: CanvasNodeData[]) {
    const ids = new Set(selected.map(node => node.id));
    const targets = selected.filter(node => !node.metadata?.groupId || !ids.has(node.metadata.groupId));
    return targets.every(node => node.metadata?.groupId === targets[0].metadata?.groupId) ? targets : [];
}

export function alignSelection(nodes: CanvasNodeData[], ids: Set<string>, mode: Arrangement) {
    const targets = arrangementTargets(nodes.filter(node => ids.has(node.id)));
    const distribute = mode === "horizontal" || mode === "vertical";
    if (targets.length < (distribute ? 3 : 2)) return nodes;
    const horizontal = ["left", "right", "center", "horizontal"].includes(mode);
    const axis = horizontal ? "x" : "y";
    const size = horizontal ? "width" : "height";
    const bounds = nodeBounds(targets);
    const start = horizontal ? bounds.left : bounds.top;
    const end = horizontal ? bounds.right : bounds.bottom;
    const factor = mode === "left" || mode === "top" ? 0 : mode === "right" || mode === "bottom" ? 1 : 0.5;
    const shifts = new Map<string, number>();
    if (distribute) targets.sort((a, b) => a.position[axis] - b.position[axis]);
    const gap = (end - start - targets.reduce((sum, node) => sum + node[size], 0)) / (targets.length - 1);
    let cursor = start;
    for (const node of targets) {
        const next = distribute ? cursor : start + (end - start - node[size]) * factor;
        shifts.set(node.id, next - node.position[axis]);
        cursor += node[size] + gap;
    }
    return nodes.map(node => {
        const shift = shifts.get(node.id) ?? shifts.get(node.metadata?.groupId ?? "");
        return shift ? { ...node, position: { ...node.position, [axis]: node.position[axis] + shift } } : node;
    });
}
