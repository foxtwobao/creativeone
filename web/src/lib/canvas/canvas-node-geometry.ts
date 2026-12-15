import { CanvasNodeType, type CanvasConnection, type CanvasNodeData, type ConnectionHandle } from "@/types/canvas";

export { nodeBounds, findGroupDropTarget, snapNodesIntoGroup, GROUP_WRAP_PADDING, GROUP_WRAP_TOP_PADDING, collectGroupMemberNodes, getGroupWrapRect, canGroupSelectedNodes, canUngroupSelectedNodes, applyGroupSelection, applyUngroupSelection, findContainingGroupId } from "../../../../shared/canvas-groups";

export function getConnectionTargetAnchor(node: CanvasNodeData, current: ConnectionHandle) {
    return {
        x: current.handleType === "source" ? node.position.x : node.position.x + node.width,
        y: node.position.y + node.height / 2,
    };
}

export function normalizeConnection(firstNodeId: string, secondNodeId: string, nodes: CanvasNodeData[], firstHandleType: "source" | "target") {
    const first = nodes.find((node) => node.id === firstNodeId);
    const second = nodes.find((node) => node.id === secondNodeId);
    if (!first || !second || first.id === second.id) return null;
    if (second.type === CanvasNodeType.Group) return null;
    if (first.type === CanvasNodeType.Config && second.type === CanvasNodeType.Config) return null;
    if (second.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    if (first.type === CanvasNodeType.Config && firstHandleType === "target") return { fromNodeId: second.id, toNodeId: first.id };
    if (first.type === CanvasNodeType.Config) return { fromNodeId: first.id, toNodeId: second.id };
    return { fromNodeId: first.id, toNodeId: second.id };
}

// Adapted from Infinite Canvas v1.0.0 (MIT). Only the node scales with the viewport.
export function focusViewportForNode(node:Pick<CanvasNodeData,"position"|"width"|"height">,size:{width:number;height:number},
    {above=0,below=0,bottomInset=0}={}) {
    const usable = Math.max(0,size.height-bottomInset);
    const room = usable*0.92-above-below;
    const k = Math.min(1,Math.max(0.05,Math.min(size.width*0.6/node.width,size.height*0.6/node.height,room/node.height)));
    const slack = usable-above-below-node.height*k;
    return {x:size.width/2-(node.position.x+node.width/2)*k,
        y:above+slack*(below>0 && slack>0?0.75:0.5)-node.position.y*k,k};
}
