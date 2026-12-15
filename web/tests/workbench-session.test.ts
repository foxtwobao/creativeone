import { focusViewportForNode } from "../src/lib/canvas/canvas-node-geometry";
import { alignSelection } from "../src/lib/canvas/align-selection";
import assert from "node:assert/strict";
import { openSession, saveAndClose } from "../src/components/canvas/director-desk/studio/editor/io/session";
import { expect, test } from "bun:test";
import { applyOps, cloneFragment, copyFragment } from "../src/lib/canvas/canvas-session";
import { DIRECTOR_NODE } from "../src/components/canvas/director-desk/node";
import { createDefaultDirectorProject } from "../src/components/canvas/director-desk/studio/editor/store/directorStore";
import type { DeskAction } from "../src/components/canvas/director-desk/lib/desk-messages";
import type { CanvasNodeData } from "../src/types/canvas";
import type { CanvasProject } from "../src/stores/canvas/use-canvas-store";

function node(id: string, type = "text"): CanvasNodeData {
    return { id, type, title: id, position: { x: 0, y: 0 }, width: 320, height: 180 };
}

test("a graph transaction removes incident edges, detaches group children and keeps the original snapshot", () => {
    const child = { ...node("child"), metadata: { groupId: "group" } };
    const graph = { nodes: [node("group", "group"), child, node("source")], connections: [] };
    const connection = { id: "edge", fromNodeId: "source", toNodeId: "child" };
    const linked = applyOps(graph, [{ type: "connect_nodes", connection }, { type: "connect_nodes", connection }]);
    expect(linked.connections).toHaveLength(1);
    const result = applyOps(linked, [{ type: "delete_node", ids: new Set(["group", "source"]) }]);
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0].metadata?.groupId).toBeUndefined();
    expect(result.connections).toHaveLength(0);
    expect(child.metadata.groupId).toBe("group");
    expect(graph.connections).toHaveLength(0);
});

test("a pasted selection keeps incoming links, remaps its own references and never clones a submitted task", () => {
    const source = node("source");
    const target = { ...node("target", "image"), metadata: { generationTaskId: "paid", prompt: "@[node:source]" } };
    const graph = { nodes: [source, target], connections: [{ id: "edge", fromNodeId: source.id, toNodeId: target.id }] };
    const part = copyFragment(graph, new Set(["target"]));
    expect(cloneFragment(part, [], 0, 0).connections).toHaveLength(0);
    const incoming = cloneFragment(part, [source], 1, 2);
    expect(incoming.connections[0].fromNodeId).toBe("source");
    expect(incoming.nodes[0].position).toEqual({ x: 1, y: 2 });
    expect(incoming.nodes[0].metadata?.generationTaskId).toBeUndefined();
    const both = cloneFragment(copyFragment(graph, new Set(["source", "target"])), [], 0, 0);
    expect(both.nodes[1].metadata?.prompt).toBe(`@[node:${both.nodes[0].id}]`);
    expect(both.connections[0].toNodeId).toBe(both.nodes[1].id);
    expect(both.connections[0].fromNodeId).toBe(both.nodes[0].id);
});

test("director captures and autosave share one upload, retry preserves the node, and external changes are protected", async () => {
    const previous = globalThis.localStorage;
    if (!previous) Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => null, setItem: () => {} } });
    const { useCanvasStore } = await import("../src/stores/canvas/use-canvas-store");
    const { connectDirector } = await import("../src/components/canvas/director-desk/connection");
    const old = useCanvasStore.getState();
    const project: CanvasProject = { id: "one", title: "one", createdAt: "", updatedAt: "", contentRevision: 1, generationRevision: 0,
        nodes: [node("desk", DIRECTOR_NODE)], connections: [], chatSessions: [], activeChatId: null,
        backgroundMode: "lines", showImageInfo: true, viewport: { x: 0, y: 0, k: 1 } };
    old.acceptProject(project);
    const channel = new MessageChannel();
    const file = new Blob(["shot"], { type: "image/png" });
    let uploads = 0, loseReceipt = true;
    const disconnect = connectDirector(channel.port1, {
        projectId: "one", nodeId: "desk", onClose() {},
        async commit(ops) {
            const current = useCanvasStore.getState().current!;
            old.acceptProject({ ...current, ...applyOps(current, ops) });
            if (loseReceipt) { loseReceipt = false; throw new Error("response lost"); }
        },
    }, {
        async storeFile() { uploads++; return { storageKey: "image:shot", width: 800, height: 400, mimeType: "image/png", bytes: file.size, url: "/api/files/image_files/image:shot" }; },
        async readFile() { return file; },
    });
    let id = 0;
    const request = (action: DeskAction) => new Promise<{ ok: boolean; value: any }>(resolve => {
        channel.port2.onmessage = event => resolve(event.data);
        channel.port2.postMessage({ id: ++id, ...action });
    });
    try {
        expect((await request({ action: "load" })).value.scene).toBeNull();
        const shot = { key: "shot", file, name: "镜头" };
        const capture = { action: "captures" as const, items: [shot] };
        expect((await request(capture)).ok).toBeFalse();
        expect((await request(capture)).ok).toBeTrue();
        const saved = createDefaultDirectorProject();
        saved.cameras[0].lastCaptureUrl = shot.key;
        const save = { action: "save" as const, scene: { keys: [shot.key], project: saved }, added: [shot] };
        expect((await request(save)).ok).toBeTrue();
        const current = useCanvasStore.getState().current!;
        expect(current.nodes).toHaveLength(2);
        expect(current.connections).toHaveLength(1);
        expect(current.connections[0].toNodeId).toBe(current.nodes[1].id);
        expect(current.nodes[1].width / current.nodes[1].height).toBe(2);
        expect(uploads).toBe(1);
        const reopened = (await request({ action: "load" })).value;
        expect(reopened.scene.files).toEqual([{ key: "shot", storageKey: "image:shot" }]);
        expect(reopened.files[0].key).toBe("shot");
        old.acceptProject(project);
        expect((await request(save)).ok).toBeFalse();
    } finally {
        disconnect();
        channel.port2.close();
        useCanvasStore.setState(old, true);
        if (!previous) Reflect.deleteProperty(globalThis, "localStorage");
    }
});

// Director-desk v1.0.0 scene-data regression cases (MIT).
test("读取节点场景失败后关闭不会写入空场景", async () => {
    const channel = new MessageChannel();
    try {
        const actions: string[] = [];
        channel.port1.onmessage = ({ data }) => {
            actions.push(data.action);
            channel.port1.postMessage({ id: data.id, ok: data.action === "close" });
        };
        await assert.rejects(openSession(channel.port2));
        await saveAndClose();
        assert.deepEqual(actions, ["load", "close"]);
    } finally { channel.port1.close(); channel.port2.close(); }
});

test("正常关闭等待保存回执；失败保留编辑器，重试保存成功才关闭", async () => {
    const channel = new MessageChannel();
    try {
        const actions: string[] = [];
        const saving = Promise.withResolvers<void>();
        const saved = Promise.withResolvers<void>();
        channel.port1.onmessage = async ({ data }) => {
            if (data.ready) return;
            actions.push(data.action);
            if (data.action === "load") channel.port1.postMessage({ id: data.id, ok: true, value: { scene: null, files: [], sceneId: "canvas:one:desk" } });
            else if (data.action === "save" && actions.length === 2) channel.port1.postMessage({ id: data.id, ok: false });
            else {
                if (data.action === "save") { saving.resolve(); await saved.promise; }
                channel.port1.postMessage({ id: data.id, ok: true });
            }
        };
        await openSession(channel.port2);
        await saveAndClose();
        assert.deepEqual(actions, ["load", "save"]);
        const closing = saveAndClose();
        await saving.promise;
        assert.deepEqual(actions, ["load", "save", "save"]);
        saved.resolve();
        await closing;
        assert.deepEqual(actions, ["load", "save", "save", "close"]);
    } finally { channel.port1.close(); channel.port2.close(); }
});

test("aligning a group moves its children once and keeps the source snapshot intact", () => {
    const group = { ...node("g", "group"), position: { x: 180, y: 30 } };
    const member = { ...node("child"), position: { x: 220, y: 100 }, metadata: { groupId: group.id } };
    const nodes = [node("outside"), group, member];
    const aligned = alignSelection(nodes, new Set(nodes.map(item => item.id)), "left");
    expect(aligned.map(item => item.position.x)).toEqual([0, 0, 40]);
    expect(member.position.x).toBe(220);
    expect(alignSelection(nodes, new Set(["outside", "child"]), "left")).toBe(nodes);
});

test("distribute preserves edge positions and gives different sized nodes equal gaps", () => {
    const items = [node("start"), { ...node("end"), position: { x: 800, y: 0 } }, { ...node("mid"), width: 80, position: { x: 335, y: 12 } }];
    const result = alignSelection(items, new Set(items.map(item => item.id)), "horizontal");
    expect(result.map(item => item.position.x)).toEqual([0, 800, 520]);
    expect(result[2].position.y).toBe(12);
});

test("focus keeps the fixed-height panel and toolbar visible above the dock",()=>{
    const target={position:{x:-500,y:1200},width:500,height:920};
    const size={width:1080,height:720};
    const plain=focusViewportForNode(target,size);
    expect(plain.y+(target.position.y+target.height/2)*plain.k).toBeCloseTo(360);
    const frame={above:62,below:230,bottomInset:112};
    const {x,y,k}=focusViewportForNode(target,size,frame);
    expect(x+(target.position.x+target.width/2)*k).toBeCloseTo(540);
    expect(y+target.position.y*k).toBeGreaterThan(frame.above);
    expect(y+(target.position.y+target.height)*k+frame.below).toBeLessThan(size.height-frame.bottomInset);
});
