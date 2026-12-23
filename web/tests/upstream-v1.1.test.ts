import { expect, test } from "bun:test";
import { computeNodeAlignment } from "../src/lib/canvas/alignment-guides";
import { canvasGroupMembers, canvasNeighbors, canvasNodeIndex } from "../src/lib/canvas/graph-index";
import { normalizeMediaFile } from "../src/lib/media-source";
import { findGroupDropTarget } from "../../shared/canvas-groups";
import type { CanvasNodeData } from "../src/types/canvas";

const node = (id: string, x: number, y: number, extra: Partial<CanvasNodeData> = {}): CanvasNodeData => ({
    id, type: "image", title: id, position: { x, y }, width: 100, height: 100, ...extra,
});

test("drag alignment snaps to the nearest edges and keeps guides on the final position", () => {
    const nodes = [node("moving", 0, 0), node("target", 200, 300)];
    const start = new Map([["moving", { x: 0, y: 0 }]]);
    const result = computeNodeAlignment(nodes, start, 96, 297, 1);
    expect([result.dx, result.dy]).toEqual([100, 300]);
    expect(result.guides).toEqual(expect.arrayContaining([
        expect.objectContaining({ axis: "x", position: 200 }),
        expect.objectContaining({ axis: "y", position: 300 }),
    ]));
    const preview = [node("moving", result.dx, result.dy), nodes[1]];
    expect(computeNodeAlignment(preview, start, 96, 297, 1)).toEqual(result);
});

test("Alt bypasses snapping and a far-away node has no guides", () => {
    const nodes = [node("moving", 0, 0), node("target", 200, 300)];
    const start = new Map([["moving", { x: 0, y: 0 }]]);
    expect(computeNodeAlignment(nodes, start, 96, 297, 1, true)).toEqual({ dx: 96, dy: 297, guides: [] });
    expect(computeNodeAlignment(nodes, start, 10, 10, 1)).toEqual({ dx: 10, dy: 10, guides: [] });
});

test("snap distance follows viewport zoom and never snaps a selection to itself", () => {
    const nodes = [node("moving", 0, 0), node("target", 200, 300)];
    const start = new Map([["moving", { x: 0, y: 0 }]]);
    expect(computeNodeAlignment(nodes, start, 90, 290, 0.5).dx).toBe(100);
    expect(computeNodeAlignment(nodes, start, 90, 290, 2).dx).toBe(90);
    expect(computeNodeAlignment(nodes.slice(0, 1), start, 3, 3, 1)).toEqual({ dx: 3, dy: 3, guides: [] });
});

test("multi-selection alignment uses one bounding box and keeps member offsets", () => {
    const nodes = [node("a", 0, 0), node("b", 150, 0), node("target", 400, 300)];
    const start = new Map([["a", { x: 0, y: 0 }], ["b", { x: 150, y: 0 }]]);
    expect(computeNodeAlignment(nodes, start, 146, 297, 1).dx).toBe(150);
});

test("graph indexes preserve connection order, duplicate links and ignore missing nodes", () => {
    const nodes = [node("a", 0, 0), node("b", 0, 0), node("out", 0, 0)];
    const connections = ["b", "a", "b", "missing"].map((fromNodeId, i) => ({ id: String(i), fromNodeId, toNodeId: "out" }));
    const graph = { nodes, connections };
    expect(canvasNeighbors(graph, "out", "upstream", "connection").map(n => n.id)).toEqual(["b", "a", "b"]);
    expect(canvasNeighbors(graph, "out", "upstream", "node").map(n => n.id)).toEqual(["a", "b"]);
    expect(canvasNeighbors(graph, "a", "downstream", "connection").map(n => n.id)).toEqual(["out"]);
});

test("new node and edge snapshots invalidate the appropriate indexes", () => {
    const nodes = [node("a", 0, 0), node("b", 0, 0)];
    const connections = [{ id: "ab", fromNodeId: "a", toNodeId: "b" }];
    const first = canvasNodeIndex(nodes);
    expect(canvasNodeIndex(nodes)).toBe(first);
    const next = [node("a", 100, 100), nodes[1]];
    expect(canvasNodeIndex(next)).not.toBe(first);
    expect(canvasNeighbors({ nodes: next, connections }, "b", "upstream", "connection")[0].position.x).toBe(100);
    expect(canvasNeighbors({ nodes: next, connections: [] }, "b", "upstream", "connection")).toEqual([]);
});

test("group membership follows the current immutable snapshot", () => {
    const child = node("child", 0, 0, { metadata: { groupId: "one" } });
    const nodes = [child];
    expect(canvasGroupMembers(nodes, "one")).toEqual([child]);
    const next = [{ ...child, metadata: { groupId: "two" } }];
    expect(canvasGroupMembers(next, "one")).toEqual([]);
    expect(canvasGroupMembers(next, "two")).toEqual(next);
});

test("drop pruning retains the frontmost containing group and inclusive boundaries", () => {
    const moving = node("moving", 0, 0);
    const group = node("group", 50, 50, { type: "group", width: 300, height: 300 });
    const front = { ...group, id: "front" };
    const far = node("far", 900, 900, { type: "group" });
    expect(findGroupDropTarget(new Set([moving.id]), [moving, group, front, far])?.id).toBe("front");
    expect(findGroupDropTarget(new Set([group.id]), [moving, group])).toBeNull();
});

test("media import infers missing or generic MIME without changing file content or identity fields", async () => {
    for (const [name, type] of [["IMAGE.PNG", "image/png"], ["clip.MOV", "video/quicktime"], ["voice.m4a", "audio/mp4"]]) {
        const file = new File(["original content"], name, { type: "application/octet-stream", lastModified: 123 });
        const normalized = normalizeMediaFile(file);
        expect(normalized.type).toBe(type);
        expect(normalized.name).toBe(name);
        expect(normalized.lastModified).toBe(123);
        expect(await normalized.text()).toBe(await file.text());
    }
    expect(normalizeMediaFile(new File(["png"], "empty.png")).type).toBe("image/png");
});

test("media import keeps explicit MIME and leaves unsupported files for the existing validator", () => {
    const explicit = new File(["x"], "video.mp4", { type: "audio/mpeg" });
    const unknown = new File(["x"], "archive.zip");
    expect(normalizeMediaFile(explicit)).toBe(explicit);
    expect(normalizeMediaFile(unknown)).toBe(unknown);
});
