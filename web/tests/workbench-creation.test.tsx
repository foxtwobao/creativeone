import type { AgentThread } from "../src/services/api/server-agent";
import { creationGroups, creationTurns, imageHistory, resolveImageEdit } from "../src/pages/home/creation-turns";
import type { CreationEntry } from "../src/services/api/creation-sessions";
import { refreshCreationFeed } from "../src/services/api/creation-sessions";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { CreationResults } from "@/components/creation-results";
import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ModelPrice } from "../../shared/account-pricing";
import { CreationPrice } from "@/components/creation-price";
import { removeReferenceMention } from "@/pages/home/creation-fields";

test("助手提交后丢弃尚未返回的首次会话查询，迟到的排队状态不覆盖补充问题", async () => {
    const client = new QueryClient();
    const queryKey = ["creation-feed","user","session"];
    const first = Promise.withResolvers<string>();
    let initial: AbortSignal | undefined;
    const observer = new QueryObserver(client, { queryKey, queryFn: ({signal}) => {
        if (initial) return "waiting_input";
        initial = signal;
        return first.promise;
    } });
    const unsubscribe = observer.subscribe(() => {});
    try {
        const refresh = refreshCreationFeed(client,queryKey);
        expect(initial?.aborted).toBe(true);
        await refresh;
        first.resolve("queued");
        await first.promise;
        expect(client.getQueryData(queryKey)).toBe("waiting_input");
    } finally {
        unsubscribe();
        client.clear();
    }
});

test("创作时间线按对话和轮次保留最新计划，任务回填只替代原生成回执", () => {
    const item = (itemId: string, text: string, result: object) => ({
        itemId, threadId: "a", turnId: "r", role: "tool", text, detail: { result }, createdAt: "2026-01-01T00:00:00Z",
    });
    const completed = [{ title: "配音", status: "completed" }];
    const thread = { id: "a", runs: [{ id: "r" }, { id: "next" }], items: [
        item("init", "update_plan", { steps: [{ title: "配音", status: "pending" }] }),
        item("submit", "workbench_audio_generate", { taskIds: ["t"] }),
        item("query", "wait_for_tasks", { taskIds: ["t"] }),
        item("end", "update_plan", { steps: completed }),
        { ...item("other", "update_plan", { steps: [] }), threadId: "b" },
        { ...item("live", "update_plan", { steps: completed }), turnId: "next", createdAt: undefined },
    ] } as AgentThread;
    const before = creationGroups(thread, []);
    expect(before.groups.flatMap(g => g.messages.map(m => m.itemId))).toEqual(["submit", "query"]);
    const turn = [{ id: "t", created_at: "2026-01-01T00:00:01Z" } as CreationEntry];
    const { groups, generated } = creationGroups(thread, [turn]);
    expect(generated.has("t")).toBe(true);
    expect(groups.filter(g => g.plan).map(g => [g.planId, g.plan])).toEqual([["r", completed], ["next", completed]]);
    expect(groups.flatMap(g => g.messages.map(m => m.itemId))).toEqual(["query"]);
    expect(groups.filter(g => g.media).map(g => g.media)).toEqual([turn]);
    expect(groups.filter(g => g.usage).map(g => g.usage!.id)).toEqual(["r"]);
});

test("连续改图按轮次和槽位选择最近一批首张成功图片，跳过失败、未完成和其他媒体", () => {
    const entry = (turnId: string, slot: number, status = "succeeded", capability = "image") =>
        ({ turnId, slot, capability, status, result: { data: [{ url: "/" + turnId + slot }] } } as CreationEntry);
    const history = imageHistory(creationTurns([
        entry("a", 1), entry("a", 0), entry("b", 2), entry("b", 0, "failed"), entry("b", 1),
        entry("c", 0, "running"), entry("d", 0, "succeeded", "video"), entry("e", 0, "failed"),
    ]));
    expect(history.images.map(item => item.dataUrl)).toEqual(["/a0", "/a1", "/b1", "/b2"]);
    expect(resolveImageEdit(history, "裙子改为红色").reference?.dataUrl).toBe("/b1");
    expect(resolveImageEdit(history, "把第二张海报改为蓝色").reference?.dataUrl).toBe("/b1");
    expect(resolveImageEdit(history, "回到第二张，改成夜景")).toEqual({reference: history.images[1], prompt: "使用所附参考图，改成夜景"});
    expect(resolveImageEdit(history, "把第 1 张图换成白色").reference?.dataUrl).toBe("/a0");
    expect(resolveImageEdit(history, "回到第十张").error).toContain("第 10 张");
    expect(resolveImageEdit(history, "回到第二十三张").error).toContain("第 23 张");
    expect(resolveImageEdit(history, "回到第0张").reference).toBeUndefined();
    expect(resolveImageEdit(imageHistory([]), "一束花").reference).toBeUndefined();
    expect(resolveImageEdit(imageHistory([]), "回到第一张，改成夜景").error).toContain("第 1 张");
});

test("removing an image reindexes only valid references, including two-digit mentions", () => {
    const labels = Array.from({length:10}, (_,i) => "图片" + (i + 1));
    expect(removeReferenceMention("@图片1 @图片2 @图片10 @图片2 @图片11 mail@example.com", 1, labels))
        .toBe("@图片1  @图片9  @图片11 mail@example.com");
});

const price: ModelPrice = { model:"test", capability:"image", description:"", status:"available",
    tiers:[{ condition:"", metrics:[{ metric:"request", label:"按次", minAmount:"0.1", maxAmount:"0.2", unit:"request", unitLabel:"次" }] }] };
function render(model:ModelPrice, count=3, compact=false) {
    return renderToStaticMarkup(createElement(CreationPrice, {kind:"image",model:"test",count,compact,
        pricing:{models:[model],currency:"USD",queriedAt:""}}));
}
test("only simple per-request or per-image prices yield estimates", () => {
    expect(render(price)).toContain("预计费用 CNY 0.3–0.6");
    expect(render(price,0)).toContain("复用已有任务");
    expect(render({...price,status:"partial"})).not.toContain("预计费用");
    expect(render({...price,tiers:[{...price.tiers[0],condition:"高清"}]})).not.toContain("预计费用");
    expect(render({...price,tiers:[{condition:"",metrics:[{...price.tiers[0].metrics[0],unit:"second"}]}]})).not.toContain("预计费用");
});

test("home folds detailed prices and only combines equivalent units", () => {
    const tier = price.tiers[0];
    const high = { condition:"高清", metrics:[{ ...tier.metrics[0], maxAmount:"0.8" }] };
    const model = { ...price, tiers:[tier, high] };
    const html = render(model, 1, true);
    expect(html).not.toContain("<details open");
    expect(html.split("</summary>")[0]).toContain("单价 CNY 0.1–0.8 / 次");
    expect(html.split("</summary>")[1]).toContain("高清");
    expect(render(model)).not.toContain("<details");
    expect(render({...model,status:"partial"},1,true)).toContain("报价不完整");
    expect(render({...model,tiers:[tier,{...high, metrics:[{...high.metrics[0],unit:"second",unitLabel:"秒"}]}]},1,true)).toContain("按用量计费");
});

test("多图部分失败保留成功数量和画布入口，生成中不发送未完成的批次", () => {
    const render = (elapsed?: string) => renderToStaticMarkup(<MemoryRouter>
        <CreationResults kind="image" elapsed={elapsed} results={[{ status: "success" }, { status: "failed" }]}
            media={[{ url: "/api/files/image_files/demo" }]} onHistory={() => {}}>作品</CreationResults>
    </MemoryRouter>);
    expect(render("00:05")).not.toContain("添加到画布");
    const html = render();
    expect(html).toContain("完成 1/2");
    expect(html).toContain("1 项失败");
    expect(html).toContain("添加到画布");
    expect(html).toContain("大图");
    expect(html).toContain("/assets?kind=image");
});

test("creation feed groups the same turn by slot and keeps identical prompts from separate turns distinct", () => {
    const entry = (id: string, turnId: string, slot: number, capability: string) =>
        ({ id, turnId, slot, capability, prompt: "海边" }) as CreationEntry;
    const entries = [entry("second", "a", 1, "image"), entry("clip", "b", 0, "video"), entry("first", "a", 0, "image"), entry("music","c",0,"audio")];
    expect(creationTurns(entries).map(turn => turn.map(item => item.id))).toEqual([["first","second"],["clip"],["music"]]);
    expect(entries[0].id).toBe("second");
});
