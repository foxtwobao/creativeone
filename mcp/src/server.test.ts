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
    assert.deepEqual(tools.map(t => t.name).sort(), ["login", "list_models", "get_model_options", "upload_reference", "generate_image", "generate_video", "generate_music", "get_job", "download_output"].sort());
    assert.match(tools.find(tool => tool.name === "login")!.description!, /MCP 接入.*creativeone-mcp login/);
    for (const tool of tools) {
        assert.equal(tool.inputSchema.additionalProperties, false);
        assert.doesNotMatch(JSON.stringify(tool.inputSchema), /confirm|token|apiKey/i);
    }
});

async function setup(t: TestContext, form = true, personal = false) {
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
    const state = { answer: "yes", response: "ok" };
    const approvals: string[] = [], writes: Request[] = [];
    const ids = [randomUUID(), randomUUID()];
    if (form) client.setRequestHandler(ElicitRequestSchema, ({ params }) => {
        approvals.push(params.message);
        if (state.answer === "switch") user.subject = "bob";
        if (state.answer === "replace") user.accessToken = "new-access-secret";
        if (state.answer === "cancel") return { action: "cancel" };
        if (state.answer === "empty") return { action: "accept" };
        return { action: "accept", content: { confirm: state.answer !== "no" } };
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    t.after(() => client.close());
    await Promise.all([server.connect(a), client.connect(b)]);
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
        const req = new Request(url, init);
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
                    presets: kind === "music" ? ["song", "instrumental"].map(mode => ({ id: mode, parameters: { mode } })) : [{ id: "default", parameters: { quality: "high" } }],
                    defaultPreset: kind === "music" ? "song" : "default",
                })),
                defaults: { image: image.model }, submission: { maxReferenceImageBytes: png.length, maxReferenceMediaBytes: png.length },
            });
        }
        if (req.method !== "GET") writes.push(req);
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
    return { root, call, state, approvals, writes, ids };
}

test("个人令牌由终端管理，MCP 只校验当前账号，撤销和确认时换令牌均阻止提交", async t => {
    const { call, state, approvals, writes } = await setup(t, true, true);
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
    const { call, state, writes, approvals, root } = await setup(t);
    await call("generate_image", { ...image, confirmed: true }, true);
    await call("generate_video", image, true);
    await call("generate_image", { ...image, preset: "stale" }, true);
    assert.equal(approvals.length, 0);
    await writeFile(join(root, "ref.png"), png);
    state.answer = "no";
    await call("upload_reference", { path: "ref.png" }, true);
    for (const answer of ["cancel", "empty", "no", "switch"]) {
        state.answer = answer;
        await call("generate_image", image, true);
    }
    assert.equal(approvals.length, 5);
    assert.equal(writes.length, 0);
});

test("客户端无表单能力时不提交", async t => {
    const { call, writes } = await setup(t, false);
    assert.match(await call("generate_image", image, true), /不支持/);
    assert.equal(writes.length, 0);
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
