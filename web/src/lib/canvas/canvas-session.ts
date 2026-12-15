// Adapted from basketikun/infinite-canvas v1.0.0, CanvasSession and canvas/ops/apply (MIT).
// React batches graph edits. The cloud command store owns history, revisions and save receipts.
import { useCallback, useState, type SetStateAction } from "react";
import type { CanvasNodeData, CanvasConnection, CanvasNodeMetadata } from "@/types/canvas";
import { remapCanvasGraph } from "../../../../shared/canvas-archive";
import { nanoid } from "nanoid";

export type CanvasGraph = { nodes: CanvasNodeData[]; connections: CanvasConnection[] };
export type CanvasDocumentOp =
    | { type: "add_node"; node: CanvasNodeData }
    | { type: "update_node"; id: string; metadata: CanvasNodeMetadata }
    | { type: "delete_node"; ids: Set<string> }
    | { type: "connect_nodes"; connection: CanvasConnection }
    | { type: "delete_connections"; ids: Set<string> }
    | { type: "replace_graph"; graph: CanvasGraph };

export function applyOps(graph: CanvasGraph, ops: CanvasDocumentOp[]): CanvasGraph {
    let { nodes, connections } = graph;
    for (const op of ops) {
        switch (op.type) {
            case "replace_graph":
                nodes = op.graph.nodes;
                connections = op.graph.connections;
                break;
            case "add_node":
                if (nodes.some(node => node.id === op.node.id)) throw new Error("画布节点已存在");
                nodes = [...nodes, op.node];
                break;
            case "update_node":
                if (!nodes.some(node => node.id === op.id)) break;
                nodes = nodes.map(node => node.id === op.id ? { ...node, metadata: { ...node.metadata, ...op.metadata } } : node);
                break;
            case "delete_node":
                nodes = nodes.filter(node => !op.ids.has(node.id)).map(node =>
                    node.metadata?.groupId && op.ids.has(node.metadata.groupId) ? { ...node, metadata: { ...node.metadata, groupId: undefined } } : node);
                connections = connections.filter(edge => !op.ids.has(edge.fromNodeId) && !op.ids.has(edge.toNodeId));
                break;
            case "delete_connections":
                connections = connections.filter(edge => !op.ids.has(edge.id));
                break;
            case "connect_nodes": {
                const edge = op.connection;
                if (edge.fromNodeId === edge.toNodeId || !nodes.some(node => node.id === edge.fromNodeId) || !nodes.some(node => node.id === edge.toNodeId)) {
                    break;
                }
                if (connections.some(item => item.fromNodeId === edge.fromNodeId && item.toNodeId === edge.toNodeId)) break;
                connections = [...connections, edge];
                break;
            }
        }
    }
    return nodes === graph.nodes && connections === graph.connections ? graph : { nodes, connections };
}

export function useCanvasSession() {
    const [graph, setGraph] = useState<CanvasGraph>({ nodes: [], connections: [] });
    const transact = useCallback((ops: CanvasDocumentOp[]) => setGraph(current => applyOps(current, ops)), []);
    const setNodes = useCallback((action: SetStateAction<CanvasNodeData[]>) => setGraph(current => {
        const nodes = typeof action === "function" ? action(current.nodes) : action;
        return nodes === current.nodes ? current : { ...current, nodes };
    }), []);
    const setConnections = useCallback((action: SetStateAction<CanvasConnection[]>) => setGraph(current => {
        const connections = typeof action === "function" ? action(current.connections) : action;
        return connections === current.connections ? current : { ...current, connections };
    }), []);
    return { ...graph, transact, setNodes, setConnections };
}

// v1 clipboard semantics: keep incoming references, remap only copied sources.
export function copyFragment(graph: CanvasGraph, selected: Set<string>): CanvasGraph {
    return {
        nodes: graph.nodes.filter(node => selected.has(node.id)),
        connections: graph.connections.filter(edge => selected.has(edge.toNodeId)),
    };
}

export function cloneFragment(fragment: CanvasGraph, current: CanvasNodeData[], dx: number, dy: number) {
    const { nodes, connections } = remapCanvasGraph(fragment.nodes, [], nanoid);
    const ids = new Map(fragment.nodes.map((source, index) => [source.id, nodes[index].id]));
    const available = new Set(current.map(node => node.id));
    for (const edge of fragment.connections) {
        const fromNodeId = ids.get(edge.fromNodeId) ?? edge.fromNodeId;
        const toNodeId = ids.get(edge.toNodeId);
        if (toNodeId && (ids.has(edge.fromNodeId) || available.has(fromNodeId))) connections.push({ id: nanoid(), fromNodeId, toNodeId });
    }
    return {
        nodes: nodes.map(node => ({ ...node, title: node.title.endsWith(" 副本") ? node.title : node.title + " 副本",
            position: { x: node.position.x + dx, y: node.position.y + dy } })),
        connections,
    };
}
