import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { PersonalLogin } from "./personal.js";
import { createServer } from "./server.js";

const config = { origin: "https://creative.test", issuer: "https://id.test", discovery: "https://id.test", clientId: "public-mcp" };
const info = { name: "test", version: "1" };
const image = { operationId: randomUUID(), model: "id-image", preset: "default", prompt: "海报" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6swAAAABJRU5ErkJggg==", "base64");
const webp = Buffer.from("UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoCAAIAAUAmJaACdLoB+AADsAD+8ut//NgVzXPv9//S4P0uD9Lg/9KQAAA=", "base64");
const price = {
    status: "available", currency: "USD", queriedAt: "2026-08-22T00:00:00Z",
    tiers: [{ condition: "2K", metrics: [{ metric: "image", label: "输出图片", minAmount: "0.125000000000000001", maxAmount: "0.25", unit: "image", unitLabel: "张" }] }],
};

test("真实 stdio 子进程可发现全部工具，无需登录或已打开网页", async t => {
    const client = new Client(info);
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({
        command: process.execPath, args: [fileURLToPath(new URL("../creativeone.mjs", import.meta.url))],
        env: { CREATIVEONE_ORIGIN: config.origin },
    }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), ["login", "list_models", "get_model_options", "get_model_price", "upload_reference", "generate_image", "generate_video", "generate_music", "get_job", "preview_output", "download_output", "confirm_action"].sort());
    assert.match(tools.find(tool => tool.name === "login")!.description!, /MCP 接入.*creativeone-mcp login/);
    for (const tool of tools) {
        assert.equal(tool.inputSchema.additionalProperties, false);
        assert.doesNotMatch(JSON.stringify(tool.inputSchema), /confirm|token|apiKey/i);
        if (tool.name === "confirm_action") {
            assert.deepEqual(Object.keys(tool.inputSchema.properties ?? {}).sort(), ["decision", "previewId"]);
            assert.deepEqual(tool.inputSchema.required?.slice().sort(), ["decision", "previewId"]);
        } else assert.doesNotMatch(JSON.stringify(tool.inputSchema), /previewId|decision/);
    }
});

async function setup(t: TestContext, { form = true, personal = false } = {}) {
    const root = await mkdtemp(join(tmpdir(), "creativeone-test-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const user = { subject: "alice", name: "Alice", accessToken: "access-secret", refreshToken: "refresh-secret" };
    const auth = personal ? new PersonalLogin({ origin: config.origin }, {
        getPassword: () => JSON.stringify({ ...user, accessToken: "co_pat_" + user.accessToken }),
        setPassword() { assert.fail("MCP 工具无权保存个人令牌"); },
        deletePassword() { assert.fail("MCP 工具无权清除个人令牌"); },
    }) : { config, login: async () => user, session: async () => ({ ...user }) };
    const server = createServer(auth, root);
    const client = new Client(info, { capabilities: form ? { elicitation: { form: {} } } : {} });
    const state = { formRequests: 0, response: "ok", price: "available" };
    const writes: Request[] = [];
    const ids = [randomUUID(), randomUUID()];
    if (form) client.setRequestHandler(ElicitRequestSchema, () => {
        state.formRequests++;
        return { action: "decline" };
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    t.after(() => client.close());
    await Promise.all([server.connect(a), client.connect(b)]);
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        const req = new Request(url, init);
        if (req.method !== "GET") writes.push(req);
        const base = config.origin + "/api/integrations/v1/";
        assert.ok(url.startsWith(base));
        assert.equal(req.headers.get("authorization"), personal ? "Bearer co_pat_access-secret" : "Bearer access-secret");
        assert.equal(req.headers.get("X-Expected-User"), personal ? "alice" : null);
        assert.equal(req.redirect, "error");
        const path = url.slice(base.length);
        if (state.response === "revoked") return Response.json({ error: { code: "authentication_required", message: user.accessToken } }, { status: 401 });
        if (path === "me") return Response.json({ id: user.subject, name: user.name, private: user.accessToken });
        if (path === "capabilities") {
            if (state.response === "503") return Response.json({ error: { code: "authentication_unavailable", message: "private-upstream-error" } }, { status: 503 });
            return Response.json({
                models: ["video", "image", "music"].map(kind => ({
                    kind, name: kind, id: "id-" + kind, inputs: {}, constraints: {}, parameters: { type: "object" },
                    presets: kind === "music" ? ["song", "instrumental"].map(mode => ({ id: mode, parameters: { mode } })) : [{ id: "default", parameters: { quality: state.response === "changed" ? "low" : "high" } }],
                    defaultPreset: kind === "music" ? "song" : "default",
                })),
                defaults: { image: image.model }, submission: { maxReferenceImageBytes: png.length, maxReferenceMediaBytes: png.length },
            });
        }
        if (/^models\/[^/]+\/pricing$/.test(path)) {
            return Response.json(state.price === "unavailable" ? { status: "unavailable", tiers: [], note: "暂无公开报价" }
                : { ...price, status: state.price, internal: "private-upstream-error" });
        }
        if (path === "references") return Response.json({ id: ids[0], kind: "image", bytes: png.length, mimeType: "image/png" }, { status: 201 });
        const [, operationId, , outputId, view] = path.split("/");
        if (view === "preview") {
            if (outputId !== ids[1]) return Response.json({ error: { code: "not_found" } }, { status: 404 });
            return new Response(webp, { headers: { "content-type": "image/webp" } });
        }
        if (outputId) {
            assert.equal(outputId, ids[1]);
            return new Response(png, { headers: { "content-type": "image/png" } });
        }
        if (req.method === "PUT") {
            if (state.response === "lost") throw new Error("private-upstream-error");
            if (state.response === "conflict") return Response.json({ error: { code: "operation_conflict" } }, { status: 409 });
            return Response.json({ operationId, status: "queued", outputs: [] }, { status: 202 });
        }
        const outputs = ids.map(id => ({ id, name: id + ".png", mimeType: "image/png" }));
        return Response.json({ operationId, status: state.response === "lost" ? "unknown" : "succeeded", outputs });
    });
    async function call(name: string, args: object, fail = false) {
        const res = await client.callTool({ name, arguments: { ...args } }) as CallToolResult;
        const first = res.content[0];
        assert.ok(first.type === "text");
        assert.doesNotMatch(first.text, /access-secret|refresh-secret|private-upstream-error/);
        assert.equal(!!res.isError, fail, first.text);
        return fail ? first.text : JSON.parse(first.text);
    }
    const submit = (previewId: string, fail = false) => call("confirm_action", { previewId, decision: "submit" }, fail);
    return { root, call, state, writes, ids, client, user, submit };
}

test("个人令牌由终端管理，MCP 只校验当前账号并报告撤销", async t => {
    const { call, state, writes, submit } = await setup(t, { personal: true });
    await call("login", { token: "co_pat_access-secret" }, true);
    assert.deepEqual(await call("login", {}), { name: "Alice", status: "signed_in" });
    const preview = await call("generate_image", image);
    assert.equal(preview.status, "awaiting_confirmation");
    assert.equal(writes.length, 0);
    assert.equal((await submit(preview.previewId)).status, "queued");
    state.response = "revoked";
    for (const name of ["login", "list_models"]) assert.match(await call(name, {}, true), /已撤销.*MCP 接入.*creativeone-mcp login/);
    assert.equal(writes.length, 1);
});

test("客户端即使声明表单能力，上传和各类生成也只在聊天确认后执行", async t => {
    const { call, writes, root, state, ids, submit, client } = await setup(t);
    assert.ok((await client.listTools()).tools.some(tool => tool.name === "confirm_action"));
    assert.deepEqual(await call("login", {}), { status: "signed_in", name: "Alice" });
    assert.deepEqual((await call("list_models", { kind: "image" })).models.map((m: { id: string }) => m.id), [image.model]);
    const options = await call("get_model_options", { model: image.model });
    assert.equal(options.model.defaultPreset, image.preset);
    await writeFile(join(root, "ref.png"), png);
    const upload = await call("upload_reference", { path: "ref.png" });
    assert.equal(upload.status, "awaiting_confirmation");
    assert.match(upload.details.文件, /ref\.png$/);
    assert.equal(writes.length, 0);
    const ref = await submit(upload.previewId);
    assert.equal(ref.id, ids[0]);
    assert.deepEqual(Buffer.from(await writes[0].arrayBuffer()), png);
    const preview = await call("generate_image", { ...image, operationId: options.operationId, references: [ref.id] });
    assert.equal(preview.status, "awaiting_confirmation");
    assert.equal(preview.details.账号, "Alice");
    assert.equal(preview.details.操作ID, options.operationId);
    assert.equal(preview.details.内容, image.prompt);
    assert.deepEqual(preview.details.参数, { quality: "high" });
    assert.deepEqual(preview.details.报价, price);
    assert.match(preview.action, /收费/);
    assert.match(preview.instructions, /聊天.*下一条/);
    assert.equal(writes.length, 1);
    const result = await submit(preview.previewId);
    assert.equal(result.status, "queued");
    assert.equal(result.operationId, options.operationId);
    assert.match(result.instructions, /get_job.*下载所有原件/);
    assert.ok(writes[1].url.endsWith("/jobs/" + options.operationId));
    assert.deepEqual((await writes[1].json()).references, [ref.id]);
    const parameters = { seconds: 6, seed: 0, generateAudio: false };
    const video = await call("generate_video", { ...image, operationId: randomUUID(), model: "id-video", parameters, references: ids });
    assert.equal(video.status, "awaiting_confirmation");
    assert.equal(writes.length, 2);
    await submit(video.previewId);
    assert.deepEqual((await writes[2].json()).parameters, parameters);
    for (const mode of ["song", "instrumental"]) {
        const before = writes.length;
        const operationId = randomUUID();
        const music = await call("generate_music", { operationId, model: "id-music", mode, description: "轻快" });
        assert.equal(music.status, "awaiting_confirmation");
        assert.equal(writes.length, before);
        assert.equal((await submit(music.previewId)).operationId, operationId);
        assert.deepEqual(await writes[before].json(), { model: "id-music", preset: mode, kind: "music", parameters: { mode }, prompt: "轻快", references: [] });
    }
    const { outputs } = await call("get_job", { operationId: result.operationId });
    assert.equal(outputs.length, 2);
    const saved = await call("download_output", { operationId: result.operationId, outputId: outputs[1].id, path: "out/image" });
    assert.deepEqual(await readFile(saved.path), png);
    assert.equal(state.formRequests, 0);
});

test("聊天报价保留公开币种、档位和精度，无报价不报零且不创建任务", async t => {
    const { call, state, writes } = await setup(t);
    assert.deepEqual(await call("get_model_price", { model: image.model }), price);
    state.price = "partial";
    const partial = await call("generate_image", image);
    assert.deepEqual(partial.details.报价, { ...price, status: "partial" });
    state.price = "unavailable";
    assert.deepEqual((await call("generate_image", image)).details.报价,
        { status: "unavailable", tiers: [], note: "暂无公开报价" });
    assert.equal(writes.length, 0);
});

test("直接在聊天返回已有作品的 WebP 图片内容，不写文件或提交任务", async t => {
    const { call, client, ids, root, writes } = await setup(t);
    const input = { operationId: image.operationId, outputId: ids[1] };
    const result = await client.callTool({ name: "preview_output", arguments: input }) as CallToolResult;
    assert.ok(!result.isError);
    assert.deepEqual(result.content[1], { type: "image", mimeType: "image/webp", data: webp.toString("base64") });
    assert.ok(result.content[0].type === "text" && result.content[0].text.includes("不代表图片已在聊天中显示"));
    assert.match(await call("preview_output", { ...input, outputId: randomUUID() }, true), /not_found/);
    assert.deepEqual(await readdir(root), []);
    assert.equal(writes.length, 0);
});

test("生成成功提供保存及正文嵌图步骤，状态查询与仅预览不会下载", async t => {
    const { call, ids, root, writes, state } = await setup(t);
    const input = { operationId: image.operationId };
    const actions = ids.map(outputId => ({ ...input, outputId }));
    const job = await call("get_job", input);
    assert.deepEqual(job.outputActions, actions.map(args => ({ download: args, preview: args })));
    assert.match(job.instructions, /download_output.*无需再次确认.*!\[生成图片\]/);
    assert.equal(job.worksUrl, config.origin + "/assets?view=tasks");
    const previewOnly = await call("get_job", { ...input, outputMode: "preview_only" });
    assert.deepEqual(previewOnly.outputActions, actions.map(args => ({ preview: args })));
    assert.equal((await call("get_job", { ...input, outputMode: "status_only" })).outputActions, undefined);
    state.response = "lost";
    assert.equal((await call("get_job", input)).outputActions, undefined);
    assert.deepEqual(await readdir(root), []);
    const download = job.outputActions[1].download;
    const saved = await call("download_output", download);
    assert.equal(saved.path, join(root, ids[1] + ".png"));
    assert.match(saved.instructions, /实际绝对路径/);
    assert.deepEqual(await readFile(saved.path), png);
    assert.match(await call("download_output", download, true), /已存在/);
    assert.deepEqual(await readFile(saved.path), png);
    assert.equal(writes.length, 0);
});

test("不能用模型参数绕过聊天确认，非法选择不会提交", async t => {
    const { call, writes } = await setup(t);
    await call("generate_image", { ...image, confirmed: true }, true);
    await call("generate_video", image, true);
    await call("generate_image", { ...image, preset: "stale" }, true);
    assert.equal(writes.length, 0);
});

test("预览后的预设或文件被替换时不会提交", async t => {
    const { call, state, submit, root, writes } = await setup(t);
    const preview = await call("generate_image", image);
    state.response = "changed";
    assert.match(await submit(preview.previewId, true), /预设发生变化/);
    const path = join(root, "ref.png");
    await writeFile(path, png);
    const file = await call("upload_reference", { path });
    await rm(path);
    await writeFile(path, "changed");
    assert.match(await submit(file.previewId, true), /素材发生变化/);
    assert.equal(writes.length, 0);
});

test("无表单客户端可取消预览，拒绝旧版、伪造、篡改和并发重放", async t => {
    const { client, call, submit, writes } = await setup(t, { form: false });
    const old = await call("generate_image", image);
    const { previewId } = await call("generate_image", { ...image, prompt: "新内容" });
    await submit(old.previewId, true);
    await submit(randomUUID(), true);
    await call("confirm_action", { previewId, decision: "submit", prompt: "偷换" }, true);
    assert.equal((await call("confirm_action", { previewId, decision: "cancel" })).status, "cancelled");
    await submit(previewId, true);
    assert.equal(writes.length, 0);
    const next = await call("generate_image", image);
    const request = { name: "confirm_action", arguments: { previewId: next.previewId, decision: "submit" } };
    const results = await Promise.all([client.callTool(request), client.callTool(request)]);
    assert.equal(results.filter(r => !r.isError).length, 1);
    await submit(next.previewId, true);
    assert.equal(writes.length, 1);
});

test("对话模式换号、替换个人令牌和丢响应均使原预览失效", async t => {
    const { call, submit, user, state, writes } = await setup(t, { personal: true });
    for (const field of ["subject", "accessToken"] as const) {
        const { previewId } = await call("generate_image", image);
        const before = user[field];
        user[field] = "changed";
        assert.match(await submit(previewId, true), /账号或凭据发生变化/);
        user[field] = before;
        await submit(previewId, true);
    }
    assert.equal(writes.length, 0);
    const { previewId } = await call("generate_image", image);
    state.response = "lost";
    assert.ok((await submit(previewId, true)).includes(image.operationId));
    await submit(previewId, true);
    assert.equal(writes.length, 1);
});

test("丢响应和冲突保留原 ID，unknown 不重提，身份服务异常不泄露原始错误", async t => {
    const { call, state, writes, submit } = await setup(t);
    state.response = "lost";
    const first = await call("generate_image", image);
    assert.ok((await submit(first.previewId, true)).includes(image.operationId));
    assert.equal((await call("get_job", { operationId: image.operationId })).status, "unknown");
    assert.equal(writes.length, 1);
    state.response = "conflict";
    const next = await call("generate_image", image);
    assert.match(await submit(next.previewId, true), /operation_conflict/);
    assert.equal(writes[0].url, writes[1].url);
    state.response = "503";
    assert.match(await call("list_models", {}, true), /authentication_unavailable/);
});
