import { openSession, planCameras } from "@/components/canvas/director-desk/studio/editor/io/session";
import { expect, spyOn, test } from "bun:test";
import { cameraPrompt, orbitPlan, parseCameraPlan } from "@/components/canvas/director-desk/api/plan";
import { getSceneSummary } from "@/components/canvas/director-desk/studio/editor/schema/cameraLayouts";
import { createDefaultDirectorProject, useDirectorStore } from "@/components/canvas/director-desk/studio/editor/store/directorStore";

const project = createDefaultDirectorProject();
const scene = getSceneSummary(project, [], "canvas:private:node");
const subject = scene.objects.find(object => object.focusTarget)!;
const shot = { name: "近景", position: [0, 1, 2], fov: 45, target: [0, 0, 0], targetObjectId: subject.id };

test("机位助手只发送摘要并由宿主绑定场景和主体焦点", () => {
    const prompt = cameraPrompt(scene, "侧面近景");
    expect(prompt).not.toContain(scene.sceneId);
    expect(prompt).not.toContain("lastCaptureUrl");
    expect(prompt).toContain("侧面近景");
    const plan = parseCameraPlan(scene, "```json\n" + JSON.stringify({ shots: [shot] }) + "\n```");
    expect(plan.sceneId).toBe(scene.sceneId);
    expect(plan.shots[0].target).toEqual(subject.focusTarget!);
});

test("拒绝错场景、空批次、未知目标、退化机位和部分无效的批次", () => {
    const invalid = [{ sceneId: "other", shots: [shot] }, { shots: [] },
        ...[{ fov: 180 }, { targetObjectId: "unknown" }, { position: subject.focusTarget }, { fov: "45" }].map(patch => ({ shots: [shot, { ...shot, ...patch }] }))];
    for (const input of invalid) expect(() => parseCameraPlan(scene, JSON.stringify(input))).toThrow();
    expect(() => parseCameraPlan(scene, "无效内容")).toThrow();
});

test("追加整组机位保留原镜头，一次撤销恢复原场景", () => {
    const before = useDirectorStore.getState();
    try {
        before.replaceProject(project);
        const plan = parseCameraPlan(scene, JSON.stringify({ shots: [shot, { ...shot, name: "侧面", position: [2, 1, 0] }] }));
        useDirectorStore.getState().applyCameraLayout(plan);
        const cameras = useDirectorStore.getState().project.cameras;
        expect(cameras.map(camera => camera.name)).toEqual([...project.cameras.map(camera => camera.name), "近景", "侧面"]);
        useDirectorStore.getState().undo();
        expect(useDirectorStore.getState().project.cameras).toEqual(project.cameras);
    } finally { useDirectorStore.setState(before, true); }
});

test("导演台拒绝场景变更前的机位方案", async () => {
    const { port1, port2 } = new MessageChannel();
    const before = useDirectorStore.getState();
    const receipt = Promise.withResolvers<boolean>();
    const reported = spyOn(console, "error").mockImplementation(() => {});
    const subscription = spyOn(useDirectorStore, "subscribe").mockImplementation(() => () => {});
    try {
        port1.onmessage = ({ data }) => {
            if (data.action === "load") port1.postMessage({ id: data.id, ok: true, value: { scene: null, files: [], sceneId: scene.sceneId } });
            if (data.action === "plan") {
                useDirectorStore.getState().replaceProject(createDefaultDirectorProject());
                port1.postMessage({ requestId: data.requestId, sceneId: scene.sceneId, action: "apply-layout",
                    result: { sceneId: scene.sceneId, shots: [{ ...shot, targetObjectId: null }] } });
            }
            if (data.requestId && data.action !== "plan") receipt.resolve(data.ok);
        };
        await openSession(port2);
        planCameras();
        expect(await receipt.promise).toBeFalse();
        expect(reported.mock.calls[0]?.[2]?.message).toBe("LAYOUT_REQUEST_INVALID");
        expect(useDirectorStore.getState().project.cameras).toHaveLength(project.cameras.length);
    } finally {
        useDirectorStore.setState(before, true);
        subscription.mockRestore();
        reported.mockRestore();
        port1.close();
        port2.close();
    }
});

test("本地环绕机位从正 Z 开始，允许负高度并拒绝无效目标和数量",()=>{
    const [x,y,z]=subject.focusTarget!;
    const {shots}=orbitPlan(scene,subject.id,3,-1,4);
    expect(shots.length).toBe(4);
    expect(shots[0].position).toEqual([x,y-1,z+3]);
    expect(shots[1].position[0]).toBeCloseTo(x+3);
    expect(shots[2].position[2]).toBeCloseTo(z-3);
    expect(shots[3].position[0]).toBeCloseTo(x-3);
    expect(shots.every(s=>s.targetObjectId===subject.id)).toBe(true);
    expect(()=>orbitPlan(scene,"missing",1,0,1)).toThrow();
    expect(()=>orbitPlan(scene,subject.id,0,0,1)).toThrow();
    expect(()=>orbitPlan(scene,subject.id,1,0,1.5)).toThrow();
});
