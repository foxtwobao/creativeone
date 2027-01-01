import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("真实 stdio 子进程可发现全部工具，无需登录或已打开网页", async t => {
    const client = new Client(info);
    t.after(() => client.close());
    await client.connect(new StdioClientTransport({
        command: process.execPath, args: [fileURLToPath(new URL("../creativeone.mjs", import.meta.url))],
        env: { CREATIVEONE_ORIGIN: config.origin },
    }));
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(t => t.name).sort(), ["login", "list_models", "get_model_options", "upload_reference", "generate_image", "generate_video", "generate_music", "get_job", "download_output", "confirm_action"].sort());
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

async function setup(t: TestContext, mode: "form" | "chat" | "auto" = "auto", { form = true, personal = false, name = info.name } = {}) {
    const root = await mkdtemp(join(tmpdir(), "creativeone-test-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const user = { subject: "alice", name: "Alice", accessToken: "access-secret", refreshToken: "refresh-secret" };
    const auth = personal ? new PersonalLogin({ origin: config.origin }, {
        getPassword: () => JSON.stringify({ ...user, accessToken: "co_pat_" + user.accessToken }),
        setPassword() { assert.fail("MCP 工具无权保存个人令牌"); },
        deletePassword() { assert.fail("MCP 工具无权清除个人令牌"); },
    }) : { config, login: async () => user, session: async () => ({ ...user }) };
    const server = createServer(auth, root, mode === "auto" ? undefined : mode);
    const client = new Client({ ...info, name }, { capabilities: form ? { elicitation: { form: {} } } : {} });
    const state = { answer: "yes", response: "ok" };
    const approvals: string[] = [], writes: Request[] = [];
    const ids = [randomUUID(), randomUUID()];
    if (form) client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
        approvals.push(params.message);
        if (state.answer === "switch") user.subject = "bob";
        if (state.answer === "replace") user.accessToken = "new-access-secret";
        if (state.answer === "cancel") return { action: "cancel" };
        if (state.answer === "decline") return { action: "decline" };
        if (state.answer === "error") throw new Error("private-upstream-error");
        if (state.answer === "malformed") return { action: "accept", content: { confirm: "true" } };
        if (state.answer === "empty") return { action: "accept" };
        return { action: "accept", content: { confirm: state.answer !== "no" } };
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
        if (path === "references") return Response.json({ id: ids[0], kind: "image", bytes: png.length, mimeType: "image/png" }, { status: 201 });
        const [, operationId, , outputId] = path.split("/");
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
    return { root, call, state, approvals, writes, ids, client, user, submit };
}

test("个人令牌由终端管理，MCP 只校验当前账号，撤销和确认时换令牌均阻止提交", async t => {
    const { call, state, approvals, writes } = await setup(t, "form", { personal: true });
    await call("login", { token: "co_pat_access-secret" }, true);
    assert.deepEqual(await call("login", {}), { name: "Alice", status: "signed_in" });
    assert.equal((await call("generate_image", image)).status, "queued");
    assert.doesNotMatch(approvals[0], /access-secret/);
    state.response = "revoked";
    for (const name of ["login", "list_models"]) assert.match(await call(name, {}, true), /已撤销.*MCP 接入.*creativeone-mcp login/);
    state.response = "ok";
    state.answer = "replace";
    assert.match(await call("generate_image", { ...image, operationId: randomUUID() }, true), /凭据发生变化/);
    assert.equal(writes.length, 1);
});

test("登录、模型选择、真实文件字节、图像和视频、歌曲和纯音乐、查询与下载", async t => {
    const { call, writes, root, approvals, ids } = await setup(t);
    assert.deepEqual(await call("login", {}), { status: "signed_in", name: "Alice" });
    assert.deepEqual((await call("list_models", { kind: "image" })).models.map((m: { id: string }) => m.id), [image.model]);
    const options = await call("get_model_options", { model: image.model });
    assert.equal(options.model.defaultPreset, image.preset);
    await writeFile(join(root, "ref.png"), png);
    const ref = await call("upload_reference", { path: "ref.png" });
    assert.equal(ref.id, ids[0]);
    assert.deepEqual(Buffer.from(await writes[0].arrayBuffer()), png);
    const result = await call("generate_image", { ...image, operationId: options.operationId, references: [ref.id] });
    assert.equal(result.status, "queued");
    assert.equal(result.operationId, options.operationId);
    assert.ok(writes[1].url.endsWith("/jobs/" + options.operationId));
    assert.deepEqual((await writes[1].json()).references, [ref.id]);
    assert.match(approvals[1], /high/);
    assert.match(approvals[1], /收费/);
    assert.match(approvals[1], /海报/);
    const parameters = { seconds: 6, seed: 0, generateAudio: false };
    await call("generate_video", { ...image, operationId: randomUUID(), model: "id-video", parameters, references: ids });
    assert.deepEqual((await writes[2].json()).parameters, parameters);
    for (const mode of ["song", "instrumental"]) {
        await call("generate_music", { operationId: randomUUID(), model: "id-music", mode, description: "轻快" });
        assert.deepEqual(await writes.at(-1)!.json(), { model: "id-music", preset: mode, kind: "music", parameters: { mode }, prompt: "轻快", references: [] });
    }
    const { outputs } = await call("get_job", { operationId: result.operationId });
    assert.equal(outputs.length, 2);
    const saved = await call("download_output", { operationId: result.operationId, outputId: outputs[1].id, path: "out/image" });
    assert.deepEqual(await readFile(saved.path), png);
});

test("不能以模型参数、取消、空确认、否定或切换账号绕过确认", async t => {
    const { call, state, writes, approvals, root } = await setup(t, "form");
    await call("generate_image", { ...image, confirmed: true }, true);
    await call("generate_video", image, true);
    await call("generate_image", { ...image, preset: "stale" }, true);
    assert.equal(approvals.length, 0);
    await writeFile(join(root, "ref.png"), png);
    state.answer = "no";
    await call("upload_reference", { path: "ref.png" }, true);
    for (const [answer, reason] of Object.entries({
        cancel: /客户端返回取消/, decline: /拒绝/, empty: /未返回有效/, no: /未勾选/,
        error: /表单调用失败/, malformed: /错误码 -32602/, switch: /账号或凭据发生变化/,
    })) {
        state.answer = answer;
        assert.match(await call("generate_image", image, true), reason);
    }
    assert.equal(approvals.length, 8);
    assert.equal(writes.length, 0);
});

test("严格表单模式下客户端无表单能力时不提交", async t => {
    const { call, writes } = await setup(t, "form", { form: false });
    assert.match(await call("generate_image", image, true), /不支持/);
    assert.equal(writes.length, 0);
});

test("显式表单模式只提供 9 个工具，不允许走对话确认", async t => {
    const { client, submit, call, approvals, writes } = await setup(t, "form", { name: "antigravity-client" });
    const { tools } = await client.listTools();
    assert.equal(tools.length, 9);
    assert.ok(!tools.some(tool => tool.name === "confirm_action"));
    await submit(randomUUID(), true);
    assert.equal(writes.length, 0);
    assert.equal((await call("generate_image", image)).status, "queued");
    assert.equal(approvals.length, 1);
});

test("默认优先使用原生表单，拒绝和未勾选均停止，表单调用异常才改为预览", async t => {
    const { call, state, submit, writes, approvals } = await setup(t, "auto", { name: "codex" });
    state.answer = "decline";
    assert.match(await call("generate_image", image, true), /拒绝/);
    state.answer = "no";
    assert.match(await call("generate_image", image, true), /未勾选/);
    state.answer = "error";
    const preview = await call("generate_image", image);
    assert.equal(preview.status, "awaiting_confirmation");
    assert.equal(approvals.length, 3);
    assert.equal(writes.length, 0);
    assert.equal((await submit(preview.previewId)).operationId, image.operationId);
    assert.equal(writes.length, 1);
    assert.equal(approvals.length, 3);
});

test("客户端静默取消时停止，同一操作再次发起时只给预览，不影响其他操作", async t => {
    const { call, state, submit, approvals, writes } = await setup(t, "auto", { name: "antigravity-client" });
    state.answer = "cancel";
    assert.match(await call("generate_image", image, true), /客户端返回取消.*改用对话确认/);
    const preview = await call("generate_image", image);
    assert.equal(preview.status, "awaiting_confirmation");
    assert.equal(preview.details.操作ID, image.operationId);
    assert.equal(approvals.length, 1);
    assert.equal(writes.length, 0);
    assert.equal((await submit(preview.previewId)).operationId, image.operationId);
    state.answer = "yes";
    const fresh = await call("generate_image", { ...image, operationId: randomUUID() });
    assert.equal(fresh.status, "queued");
    assert.equal(approvals.length, 2);
    assert.equal(writes.length, 2);
});

test("表单缺少确认值只给预览，预设或文件被替换时不会提交", async t => {
    const { call, state, submit, root, writes } = await setup(t);
    state.answer = "empty";
    const preview = await call("generate_image", image);
    assert.match(preview.reason, /未返回有效/);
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

test("显式对话模式下，即使支持表单，上传和各类生成均在对话确认后执行", async t => {
    const { root, call, submit, ids, approvals, writes } = await setup(t, "chat", { name: "codex", personal: true });
    await writeFile(join(root, "ref.png"), png);
    const ref = await call("upload_reference", { path: "ref.png" });
    assert.equal(ref.status, "awaiting_confirmation");
    assert.match(ref.details.文件, /ref\.png$/);
    assert.equal(writes.length, 0);
    assert.equal((await submit(ref.previewId)).id, ids[0]);
    assert.deepEqual(Buffer.from(await writes[0].arrayBuffer()), png);
    for (const kind of ["image", "video", "music"]) {
        const operationId = randomUUID(), model = "id-" + kind, before = writes.length;
        const args = kind === "music" ? { operationId, model, mode: "song", description: "轻快" }
            : { ...image, operationId, model, references: [ids[0]] };
        const preview = await call("generate_" + kind, args);
        assert.equal(preview.status, "awaiting_confirmation");
        assert.match(preview.action, /收费/);
        assert.match(preview.instructions, /用户/);
        assert.equal(preview.details.账号, "Alice");
        assert.equal(preview.details.操作ID, operationId);
        assert.equal(preview.details.模型, kind);
        assert.deepEqual(preview.details.参数, kind === "music" ? { mode: "song" } : { quality: "high" });
        assert.equal(writes.length, before);
        assert.equal((await submit(preview.previewId)).operationId, operationId);
        const body = await writes[before].json();
        assert.equal(body.prompt, kind === "music" ? "轻快" : image.prompt);
        assert.equal(body.prompt, preview.details.内容);
        assert.deepEqual(body.references, kind === "music" ? [] : [ids[0]]);
    }
    assert.equal(approvals.length, 0);
});

test("无表单客户端默认可取消预览，拒绝旧版、伪造、篡改和并发重放", async t => {
    const { client, call, submit, writes } = await setup(t, "auto", { name: "antigravity-client", form: false });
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
    const { call, submit, user, state, writes } = await setup(t, "chat", { name: "claude-code", personal: true });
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
    const { call, state, writes } = await setup(t);
    state.response = "lost";
    assert.ok((await call("generate_image", image, true)).includes(image.operationId));
    assert.equal((await call("get_job", { operationId: image.operationId })).status, "unknown");
    assert.equal(writes.length, 1);
    state.response = "conflict";
    assert.match(await call("generate_image", image, true), /operation_conflict/);
    assert.equal(writes[0].url, writes[1].url);
    state.response = "503";
    assert.match(await call("list_models", {}, true), /authentication_unavailable/);
});
