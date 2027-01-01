import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { spawn } from "node:child_process";
import { unzipSync } from "fflate";
import { createFile } from "mp4box";
import sharp from "sharp";

const database = process.env.TEST_DATABASE_URL;
if (!database || !new URL(database).pathname.endsWith("_test")) throw new Error("Provide TEST_DATABASE_URL pointing at an isolated *_test database");
const media = await mkdtemp(join(tmpdir(), "creativeone-api-test-"));
const adminSubject = randomUUID();
Object.assign(process.env, {
    DATABASE_URL: database, APP_ORIGIN: "http://localhost:3001", APP_ORIGINS: '["http://localhost:3001"]', IDONE_ISSUER: "https://idone.test", IDONE_CLIENT_ID: "test", IDONE_CLIENT_SECRET: "test",
    IDONE_DISCOVERY_URL: "", IDONE_ALLOW_HTTP: "false", MEDIA_DOWNLOAD_HOSTS: "",
    ADMIN_SUBJECTS: adminSubject, ENHANCER_BASE_URL: "https://enhancer.test", ENHANCER_APP_CREDENTIAL: "app-test-credential", TOKENONE_BASE_URL: "https://tokenone.test",
    SESSION_SECONDS: "604800", MAX_MEDIA_BYTES: "104857600", MAX_JSON_BYTES: "20971520", MEDIA_DIR: media,
});
const { app } = await import("./index.js");
const { db } = await import("./db.js");
const { env, loginSites } = await import("./config.js");
const { processVideoTask, startVideoWorker } = await import("./video-tasks.js");
const { finishCanvasTask } = await import("./canvas-tasks.js");
let server: Server, base: string;
const admin = randomUUID(), alice = randomUUID(), bob = randomUUID(), unverified = randomUUID();
let imageChannel: string, textChannel: string;
const realFetch = globalThis.fetch;
const ensures: any[] = [];
const forwardedKeys: string[] = [];
const forwardedRequests: Array<{ url: string; body: any }> = [];
let denyGroup = false;
let modelFailure: { status: number; code: string } | undefined;
let videoChannel: string;
let videoCreateResponse: any = { id: "task-video", status: "queued" };
let videoQueryResponse: any = { status: "queued" };
let videoDownloadFails = false;
let videoDownloads = 0;
let videoContentHandler: (() => Response) | undefined;
const fixture = createFile();
fixture.addTrack({ type: "avc1", width: 960, height: 960, timescale: 1000, media_duration: 4000, duration: 4000 });
const videoBytes = new Uint8Array(fixture.getBuffer().buffer);
const jpegBytes = new Uint8Array(await sharp({ create: { width: 1, height: 1, channels: 3, background: "white" } }).jpeg().toBuffer());
let promptFetches = 0;
let promptFails = false;
let videoQueryHandler: (() => Promise<Response>) | undefined;
globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (["https://raw.githubusercontent.com/test/prompts.json", "https://raw.githubusercontent.com/test/other-prompts.json"].includes(url)) {
        promptFetches++;
        return promptFails ? new Response("offline", { status: 503 }) : Response.json(Array.from({length: 25}, (_, i) => ({id: String(i), title: `test prompt ${i}`, prompt: `draw ${i}`, tags: ["test"], coverUrl: "https://images.invalid/cover.jpg", referenceImageUrls: ["https://images.invalid/reference.jpg"]})));
    }
    if (url.startsWith("https://images.invalid/")) assert.fail("Prompt refresh must not download images");
    if (url.startsWith("https://enhancer.test")) {
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer app-test-credential");
        if (url.endsWith("/groups")) return Response.json({ app_id: "creativeone", groups: [{ id: "8", name: "应用默认组", status: "active", is_default: true }] });
        assert.equal(url, "https://enhancer.test/api/apps/keys/ensure");
        const body = JSON.parse(String(init?.body)); ensures.push(body);
        if (denyGroup) return Response.json({ error: "TOKENONE_GROUP_FORBIDDEN" }, { status: 403 });
        return Response.json({ status: "ready", tokenone_user_id: "42", api_key: { id: "701", key: `sk-${body.identity.subject}-8`, group_id: "8", status: "active" } });
    }
    if (url === "https://tokenone.test/banana-result.jpg") {
        assert.equal(new Headers(init?.headers).get("Authorization"), null);
        return new Response(jpegBytes, { headers: { "Content-Type": "image/jpeg" } });
    }
    if (url === "https://tokenone.test/video-result.mp4") {
        assert.fail("Video results must be downloaded through the authenticated public task endpoint");
    }
    if (url.startsWith("https://tokenone.test")) {
        forwardedKeys.push(new Headers(init?.headers).get("Authorization") || "");
        forwardedRequests.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
        if (modelFailure) return Response.json({ code: modelFailure.code, message: "private upstream details" }, { status: modelFailure.status });
        if (/\/v1\/videos\/[^/]+\/content$/.test(url)) {
            videoDownloads++;
            assert.equal(init?.method, "GET");
            assert.equal(new Headers(init?.headers).get("Authorization"), `Bearer sk-${alice}-8`);
            assert.equal(init?.redirect, "error");
            if (videoContentHandler) return videoContentHandler();
            return new Response(videoBytes, { status: videoDownloadFails ? 503 : 200, headers: { "Content-Type": "video/mp4" } });
        }
        if (url.endsWith("/v1/videos") || url.endsWith("/doubao/api/v3/contents/generations/tasks")) return Response.json(videoCreateResponse);
        if (/\/(?:videos|contents\/generations\/tasks)\/task-[\w-]+$/.test(url)) return videoQueryHandler ? videoQueryHandler() : Response.json({ id: url.split("/").pop(), ...videoQueryResponse });
        if (forwardedRequests.at(-1)?.body?.model === "banana2-2k") return Response.json({ data: [{ url: "https://tokenone.test/banana-result.jpg" }] });
        if (forwardedRequests.at(-1)?.body?.model === "grok-imagine-image") return Response.json({ data: [{ url: "https://tokenone.test/banana-result.jpg", b64_json: "" }] });
        if (url.endsWith("/responses")) return new Response('event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"你好"}\n\nevent: response.completed\ndata: {"type":"response.completed"}\n\n', { headers: { "Content-Type": "text/event-stream" } });
        return Response.json({ data: [{ b64_json: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6swAAAABJRU5ErkJggg==" }] });
    }
    return realFetch(input, init);
};
const headers = (id: string) => ({ Host: "localhost:3001", Cookie: `creativeone=${id}`, Origin: "http://localhost:3001", "X-CSRF-Token": `csrf-${id}`, "Content-Type": "application/json" });
const call = (path: string, id = alice, method = "GET", body?: unknown) => realFetch(`${base}/api${path}`, { method, headers: headers(id), body: body === undefined ? undefined : JSON.stringify(body) });
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => { resolve = done; });
    return { promise, resolve };
}
before(async () => {
    for (const id of [admin, alice, bob, unverified]) {
        await db.query("INSERT INTO users VALUES ($1,'https://idone.test',$2,$3,$4,$2,$2,'')", [id, id === admin ? adminSubject : id, `${id}@example.test`, id !== unverified]);
        await db.query("INSERT INTO sessions (id_hash,user_id,csrf,expires_at,origin) VALUES ($1,$2,$3,now()+interval '1 day','http://localhost:3001')", [createHash("sha256").update(id).digest("hex"), id, `csrf-${id}`]);
    }
    server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    loginSites.set(new URL(base).host, { origin: "http://localhost:3001" });
});
after(async () => {
    globalThis.fetch = realFetch;
    server?.close();
    await db.end();
    await rm(media, { recursive: true, force: true });
});

test("anonymous requests and forged callback cannot access the application", async () => {
    assert.equal((await realFetch(`${base}/api/channels`)).status, 401);
    const forged = await realFetch(`${base}/api/auth/callback?code=forged&state=forged`, { redirect: "manual" });
    assert.equal(forged.status, 400);
    assert.equal(forged.headers.get("location"), null);
});
test("admin role and CSRF protect channel configuration", async () => {
    assert.equal((await call("/admin/groups")).status, 403);
    assert.equal((await call("/admin/groups", admin)).status, 200);
    const body = { models: ["gpt-image-2"], image_types: { "gpt-image-2": "openai" }, image_presets: { "gpt-image-2": "gpt-image-2" }, default_model: "gpt-image-2", enabled: true };
    const missing = await realFetch(`${base}/api/admin/channels/image`, { method: "PUT", headers: { Host: "localhost:3001", Cookie: `creativeone=${admin}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(missing.status, 403);
    const image = await call("/admin/channels/image", admin, "PUT", body);
    assert.equal(image.status, 200);
    imageChannel = (await image.json() as any).channel.id;
    const text = await call("/admin/channels/text", admin, "PUT", { models: ["gpt-5.5"], default_model: "gpt-5.5", enabled: true });
    assert.equal(text.status, 200);
    textChannel = (await text.json() as any).channel.id;
    assert.equal((await call("/admin/channels/image", admin, "PUT", { ...body, default_model: "not-allowed" })).status, 400);
    const updated = await (await call("/admin/channels/image", admin, "PUT", body)).json() as any;
    assert.equal(updated.channel.id, imageChannel);
});
test("feature and model cannot bypass channel capability and model routing", async () => {
    const count = ensures.length;
    assert.equal((await call(`/ai/${imageChannel}/v1/responses`, alice, "POST", { model: "gpt-image-2" })).status, 403);
    assert.equal((await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "not-allowed" })).status, 403);
    assert.equal(ensures.length, count);
});
test("image types are explicit, persisted and validated independently of model names", async () => {
    const original = { models: ["gpt-image-2"], image_types: { "gpt-image-2": "openai" }, image_presets: { "gpt-image-2": "gpt-image-2" }, default_model: "gpt-image-2", enabled: true };
    const config = { models: ["banana-looking-alias", "custom-image"], image_types: { "banana-looking-alias": "openai", "custom-image": "banana" }, image_presets: { "banana-looking-alias": "openai-default", "custom-image": "banana-default" }, default_model: "custom-image", enabled: true };
    try {
        assert.equal((await call("/admin/channels/image", admin, "PUT", { ...config, image_types: {} })).status, 400);
        assert.equal((await call("/admin/channels/image", admin, "PUT", { ...config, image_types: { ...config.image_types, ghost: "grok" } })).status, 400);
        assert.equal((await call("/admin/channels/image", admin, "PUT", { ...config, image_types: { ...config.image_types, "custom-image": "unknown" } })).status, 400);
        assert.equal((await call("/admin/channels/text", admin, "PUT", config)).status, 400);
        assert.equal((await call("/admin/channels/image", alice, "PUT", config)).status, 403);
        assert.equal((await call("/admin/channels/image", admin, "PUT", config)).status, 200);
        for (const path of ["/channels", "/admin/channels"]) {
            const { channels } = await (await call(path, admin)).json() as any;
            const channel = channels.find((item: any) => item.id === imageChannel);
            assert.deepEqual(channel.image_types, config.image_types);
            assert.deepEqual(channel.models, ["custom-image", "banana-looking-alias"]);
        }
        const edited = { ...config, models: ["custom-image"], image_types: { "custom-image": "grok" }, image_presets: { "custom-image": "grok-default" } };
        const response = await (await call("/admin/channels/image", admin, "PUT", edited)).json() as any;
        assert.deepEqual(response.channel.image_types, { "custom-image": "grok" });
        await db.query("UPDATE channels SET image_types='{}' WHERE id=$1", [imageChannel]);
        const before = ensures.length;
        const request = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "custom-image", prompt: "猫" });
        assert.equal(request.status, 400);
        assert.equal((await request.json() as any).error, "INVALID_IMAGE_MODEL_TYPES");
        assert.equal(ensures.length, before);
    } finally { await call("/admin/channels/image", admin, "PUT", original); }
});
let savedUrl = "";
test("each user's image request uses their verified identity and application group; no Key reaches the client", async () => {
    for (const id of [alice, bob]) {
        const response = await call(`/ai/${imageChannel}/v1/images/generations`, id, "POST", { model: "gpt-image-2", prompt: "test", group_id: 999, identity: { subject: "forged" } });
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.ok(!text.includes("sk-") && !text.includes("app-test-credential"));
        assert.equal(ensures.at(-1).identity.subject, id);
        assert.deepEqual(ensures.at(-1), { identity: { issuer: "https://idone.test", subject: id } });
        assert.equal(forwardedKeys.at(-1), `Bearer sk-${id}-8`);
        if (id === alice) savedUrl = JSON.parse(text).data[0].url;
    }
    assert.equal((await realFetch(`${base}${savedUrl}`, { headers: headers(alice) })).status, 200);
    assert.equal((await realFetch(`${base}${savedUrl}`, { headers: headers(bob) })).status, 404);
});
test("unverified email and forbidden groups fail without creating a replacement or calling the model", async () => {
    const before = forwardedKeys.length;
    assert.equal((await call(`/ai/${imageChannel}/v1/images/generations`, unverified, "POST", { model: "gpt-image-2" })).status, 403);
    denyGroup = true;
    const count = ensures.length;
    assert.equal((await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "gpt-image-2" })).status, 403);
    assert.equal(ensures.length, count + 1);
    assert.equal(forwardedKeys.length, before);
    denyGroup = false;
});
test("streamed text shares the application group and is saved for its owner", async () => {
    const response = await call(`/ai/${textChannel}/v1/responses`, alice, "POST", { model: "gpt-5.5", stream: true });
    assert.match(await response.text(), /你好/);
    assert.equal(forwardedKeys.at(-1), `Bearer sk-${alice}-8`);
    const { tasks } = await (await call("/tasks")).json() as any;
    assert.ok(tasks.some((task: any) => task.result?.text === "你好" && task.status === "succeeded"));
    const bobTasks = await (await call("/tasks", bob)).json() as any;
    assert.ok(!bobTasks.tasks.some((task: any) => task.result?.text === "你好"));
});
test("plugin key-value records are owner scoped and server serializes writes without client versions", async () => {
    const path = "/storage/app_state/shared-key";
    assert.equal((await call(path, alice, "PUT", { value: { title: "A" }, deleted: false })).status, 200);
    const conflict = await call(path, alice, "PUT", { value: { title: "stale" }, deleted: false });
    assert.equal(conflict.status, 200);
    assert.equal((await call(path, bob, "PUT", { value: { title: "B" }, deleted: false })).status, 200);
    const own = await (await call("/storage/app_state")).json() as any;
    assert.equal(own.entries.find((entry: any) => entry.key === "shared-key").value.title, "stale");
    assert.equal((await call(path, alice, "PUT", { value: null, deleted: true })).status, 200);
    assert.equal((await call(path, alice, "PUT", { value: { title: "resurrect" }, deleted: false })).status, 200);
});
test("documents cannot claim other users' media or browser-only object URLs", async () => {
    assert.equal((await call("/storage/app_state/foreign-file", bob, "PUT", { value: { url: savedUrl }, deleted: false })).status, 409);
    assert.equal((await call("/storage/app_state/blob", alice, "PUT", { value: JSON.stringify({ url: "blob:local-only" }), deleted: false })).status, 400);
});
test("encoded media references survive deletion requests and immutable file keys cannot be overwritten", async () => {
    const key = `image:${randomUUID()}`, path = `/files/image_files/${encodeURIComponent(key)}`;
    const upload = (bytes: string) => realFetch(`${base}/api${path}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "image/png" }, body: bytes });
    assert.equal((await upload("original")).status, 200);
    assert.equal((await upload("replacement")).status, 409);
    assert.ok(((await (await call("/files/image_files", alice)).json()) as any).keys.includes(key));
    assert.ok(!((await (await call("/files/image_files", bob)).json()) as any).keys.includes(key));
    assert.equal((await call("/storage/app_state/encoded-media", alice, "PUT", { value: { url: `/api${path}` }, deleted: false })).status, 200);
    assert.equal((await call(path, alice, "DELETE")).status, 200);
    assert.ok(!((await (await call("/files/image_files", alice)).json()) as any).keys.includes(key));
    assert.equal((await call(path)).status, 200);
    assert.equal((await call("/storage/app_state/encoded-media", alice, "PUT", { value: null, deleted: true })).status, 200);
    await call(path, alice, "DELETE");
    assert.equal((await call(path)).status, 404);
});
test("malformed JSON is rejected without a model request", async () => {
    const before = forwardedKeys.length;
    const response = await realFetch(`${base}/api/ai/${imageChannel}/v1/images/generations`, { method: "POST", headers: headers(alice), body: "{" });
    assert.equal(response.status, 400);
    assert.equal(forwardedKeys.length, before);
});
test("model failures return friendly messages and request IDs, retain specific task errors and never retry", async () => {
    for (const [status, code] of [[403, "INSUFFICIENT_BALANCE"], [401, "API_KEY_DISABLED"]] as const) {
        modelFailure = { status, code };
        const before = forwardedKeys.length;
        try {
            const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "gpt-image-2" });
            const body = await response.json() as any;
            assert.equal(response.status, 422); // Durable task failure; the specific provider code remains in the body.
            assert.equal(body.error, code);
            assert.ok(body.message);
            assert.equal(body.requestId, response.headers.get("X-Request-Id"));
            assert.doesNotMatch(JSON.stringify(body), /private upstream details/);
            assert.equal(forwardedKeys.length, before + 1);
            const task = (await db.query("SELECT status,error FROM generation_tasks WHERE id=$1", [response.headers.get("X-Generation-Task-Id")])).rows[0];
            assert.equal(task.status, "failed");
            assert.equal(task.error, code);
        } finally { modelFailure = undefined; }
    }
});
test("Banana OpenAI requests preserve parameters, image permissions, user Key and URL result storage", async () => {
    await call("/admin/channels/image", admin, "PUT", { models: ["gpt-image-2", "banana2-2k", "grok-imagine-image"], image_types: { "gpt-image-2": "openai", "banana2-2k": "banana", "grok-imagine-image": "grok" }, image_presets: { "gpt-image-2": "gpt-image-2", "banana2-2k": "banana2-2k", "grok-imagine-image": "grok-imagine-image" }, default_model: "gpt-image-2", enabled: true });
    const before = forwardedKeys.length;
    assert.equal((await call(`/ai/${imageChannel}/v1/chat/completions`, alice, "POST", { model: "banana2-2k" })).status, 403);
    assert.equal((await call(`/ai/${textChannel}/v1/images/generations`, alice, "POST", { model: "banana2-2k" })).status, 403);
    assert.equal(forwardedKeys.length, before);
    for (const images of [[], ["data:image/png;base64,YQ=="], ["data:image/png;base64,YQ==", "data:image/jpeg;base64,Yg=="]]) {
        const body = { model: "banana2-2k", prompt: "猫", size: "16:9", response_format: "url", n: 1, ...(images.length ? { images } : {}) };
        const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", body);
        assert.equal(response.status, 200);
        assert.deepEqual(forwardedRequests.at(-1), { url: "https://tokenone.test/v1/images/generations", body });
        assert.equal(forwardedKeys.at(-1), `Bearer sk-${alice}-8`);
        const result = await response.json() as any;
        assert.ok(result.data[0].url.startsWith("/api/files/"));
        assert.ok(!JSON.stringify(result).includes("sk-"));
        const file = await realFetch(`${base}${result.data[0].url}`, { headers: headers(alice) });
        assert.equal(file.status, 200);
        assert.match(file.headers.get("Content-Type") || "", /^image\/jpeg/);
        const task = (await db.query("SELECT status,capability,path FROM generation_tasks WHERE id=$1", [response.headers.get("X-Generation-Task-Id")])).rows[0];
        assert.deepEqual(task, { status: "succeeded", capability: "image", path: "images/generations" });
    }
});

test("generated images are stored by their actual format and preserve animated bytes", async (t) => {
    const { persistImages } = await import("./generation-executor.js");
    const still = sharp({ create: { width: 2, height: 2, channels: 3, background: "white" } });
    const gif = await sharp(Buffer.concat([Buffer.alloc(12, 255), Buffer.alloc(12)]), { raw: { width: 2, height: 4, channels: 3, pageHeight: 2 } }).gif({ delay: [100, 200], loop: 0 }).toBuffer();
    const cases = [
        { bytes: await still.clone().png().toBuffer(), mime: "image/png" },
        { bytes: await still.clone().jpeg().toBuffer(), mime: "image/jpeg" },
        { bytes: await still.clone().webp().toBuffer(), mime: "image/webp" },
        { bytes: await still.clone().avif().toBuffer(), mime: "image/avif" },
        { bytes: gif, mime: "image/gif" },
    ];
    let remoteBytes = gif, contentType = "image/png";
    t.mock.method(globalThis, "fetch", async (url: unknown) => {
        assert.equal(String(url), "https://tokenone.test/result.png");
        return new Response(remoteBytes, { headers: { "Content-Type": contentType } });
    });
    for (const { bytes, mime } of cases) {
        remoteBytes = bytes;
        for (const source of ["base64", "image/png", "application/octet-stream", "text/plain"]) {
            contentType = source;
            const data = source === "base64" ? { b64_json: bytes.toString("base64") } : { url: "https://tokenone.test/result.png" };
            const result = await persistImages(alice, { output_format: "png", data: [data] }, new AbortController().signal);
            const saved = result.data[0];
            assert.equal(saved.file.mimeType, mime);
            assert.equal(saved.b64_json, undefined);
            const response = await realFetch(`${base}${saved.url}`, { headers: headers(alice) });
            assert.equal(response.headers.get("Content-Type"), mime);
            assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
        }
    }
    assert.equal((await sharp(gif).metadata()).pages, 2);
    await assert.rejects(persistImages(alice, { data: [{ b64_json: Buffer.from("<html>not an image</html>").toString("base64") }] }, new AbortController().signal), { code: "INVALID_IMAGE_RESPONSE" });
});

test("Grok edits preserve JSON references and model-specific parameters", async () => {
    const body = { model: "grok-imagine-image", prompt: "猫", resolution: "2k", n: 1, response_format: "url", image: { type: "image_url", url: "data:image/png;base64,YQ==" } };
    const response = await call(`/ai/${imageChannel}/v1/images/edits`, alice, "POST", body);
    assert.equal(response.status, 200);
    assert.deepEqual(forwardedRequests.at(-1), { url: "https://tokenone.test/v1/images/edits", body });
    const result = await response.json() as any;
    const file = await realFetch(`${base}${result.data[0].url}`, { headers: headers(alice) });
    assert.equal(file.status, 200);
    assert.match(file.headers.get("Content-Type") || "", /^image\/jpeg/);
    assert.deepEqual(new Uint8Array(await file.arrayBuffer()), jpegBytes);
});

test("video model configuration exposes types and rejects mismatched protocols before upstream calls", async () => {
    const config = { models: ["seedance-test", "wan3.0-video", "wan3.0-video-prime"], default_model: "seedance-test", enabled: true,
        video_types: { "seedance-test": "seedance", "wan3.0-video": "tokenone", "wan3.0-video-prime": "tokenone" }, video_presets: { "seedance-test": "doubao-seedance-2-0-260128", "wan3.0-video": "wan3-standard", "wan3.0-video-prime": "wan3-standard" } };
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...config, video_types: {} })).status, 400);
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...config, video_types: { ...config.video_types, extra: "wan" } })).status, 400);
    const response = await call("/admin/channels/video", admin, "PUT", config);
    assert.equal(response.status, 200);
    videoChannel = (await response.json() as any).channel.id;
    const { channels } = await (await call("/channels")).json() as any;
    assert.deepEqual(channels.find((item: any) => item.id === videoChannel).video_types, config.video_types);
    const before = forwardedRequests.length;
    assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "seedance-test" })).status, 403);
    assert.equal((await call(`/ai/${videoChannel}/v1/contents/generations/tasks`, alice, "POST", { model: "wan3.0-video" })).status, 403);
    const wan = { model: "wan3.0-video-prime", prompt: "图1", duration: 5, resolution: "480P", ratio: "1:1" };
    const media = (items: unknown[]) => ({ input: { media: items } });
    for (const body of [
        { ...wan, seconds: "5" }, { ...wan, duration: 1 }, { ...wan, duration: 31 },
        { ...wan, duration: -1 }, { ...wan, resolution: "4K" }, { ...wan, ratio: "2:3" },
        { ...wan, reference_images: [{ url: "https://example.test/image.jpg" }] },
        { ...wan, metadata: media([{ type: "first_frame", url: "data:image/png;base64,YQ==" }]) },
        { ...wan, metadata: media(Array(11).fill({ type: "reference_image", url: "https://example.test/a.jpg" })) },
        { ...wan, metadata: media([{ type: "last_frame", url: "https://example.test/a.jpg" }]) },
        { ...wan, metadata: media([{ type: "first_frame", url: "https://example.test/a.jpg" }, { type: "reference_audio", url: "https://example.test/a.mp3" }]) },
    ]) assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", body)).status, 400);
    assert.equal((await call("/admin/channels/video", admin, "PUT", { models: ["wan3.0-video-720p"], default_model: "wan3.0-video-720p", enabled: true, video_types: { "wan3.0-video-720p": "tokenone" }, video_presets: { "wan3.0-video-720p": "wan3.0-video-720p" } })).status, 400);
    assert.equal(forwardedRequests.length, before);
});

test("media signing enforces ownership, expiry, signatures and supports unauthenticated HEAD/Range", async () => {
    const previousOrigin = env.APP_ORIGIN;
    const realNow = Date.now;
    try {
        env.APP_ORIGIN = "https://creativeone.test";
        const key = `video:${randomUUID()}`;
        const path = `/files/media_files/${key}`;
        assert.equal((await realFetch(`${base}/api${path}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "video/mp4" }, body: "abcdefgh" })).status, 200);
        assert.equal((await call("/files/sign", bob, "POST", { namespace: "media_files", key })).status, 404);
        assert.equal((await realFetch(`${base}/api/files/sign`, { method: "POST", headers: { Host: "localhost:3001", "Content-Type": "application/json" }, body: JSON.stringify({ namespace: "media_files", key }) })).status, 401);
        const signed = await call("/files/sign", alice, "POST", { namespace: "media_files", key });
        assert.equal(signed.status, 200);
        const url = new URL((await signed.json() as any).url);
        assert.equal(url.origin, env.APP_ORIGIN);
        const ttl = Number(url.searchParams.get("expires")) - realNow();
        assert.ok(ttl > 29 * 60_000 && ttl <= 30 * 60_000);
        const local = `${base}${url.pathname}${url.search}`;
        assert.equal((await realFetch(local, { method: "HEAD" })).status, 200);
        const range = await realFetch(local, { headers: { Range: "bytes=2-4" } });
        assert.equal(range.status, 206);
        assert.equal(await range.text(), "cde");
        const forged = new URL(local);
        forged.searchParams.set("expires", String(Number(url.searchParams.get("expires")) + 1));
        assert.equal((await realFetch(forged)).status, 403);
        Date.now = () => realNow() + 31 * 60_000;
        assert.equal((await realFetch(local)).status, 403);
        Date.now = realNow;
        assert.equal((await call(path, alice, "DELETE")).status, 200);
        assert.equal((await realFetch(local)).status, 404);
    } finally { env.APP_ORIGIN = previousOrigin; Date.now = realNow; }
});

test("WAN and Seedance task IDs remain isolated by protocol and user, with locally persisted results", async () => {
    videoCreateResponse = { id: "task-shared", status: "queued" };
    const body = { model: "wan3.0-video", prompt: "猫", duration: 5, resolution: "720P", ratio: "16:9" };
    const wan = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", body);
    assert.equal(wan.status, 200);
    assert.equal(forwardedRequests.at(-1)?.url, "https://tokenone.test/v1/videos");
    assert.equal(forwardedKeys.at(-1), `Bearer sk-${alice}-8`);
    const seedance = await call(`/ai/${videoChannel}/v1/contents/generations/tasks`, alice, "POST", { model: "seedance-test", content: [{ type: "text", text: "猫" }] });
    assert.equal(seedance.status, 200);
    assert.equal(forwardedRequests.at(-1)?.url, "https://tokenone.test/doubao/api/v3/contents/generations/tasks");
    const wanPath = `/ai/${videoChannel}/v1/videos/task-shared`;
    assert.equal((await call(wanPath, bob)).status, 404);
    videoQueryResponse = { status: "completed" };
    await processVideoTask(wan.headers.get("X-Generation-Task-Id")!);
    const completed = await (await call(wanPath)).json() as any;
    assert.match(completed.metadata.url, /^\/api\/files\/media_files\//);
    assert.equal(completed.file.url, completed.metadata.url);
    assert.equal(completed.file.bytes, videoBytes.byteLength);
    assert.equal(completed.file.width, 960);
    assert.equal(completed.file.height, 960);
    assert.equal(completed.file.durationMs, 4000);
    assert.equal((await realFetch(`${base}${completed.metadata.url}`, { headers: headers(bob) })).status, 404);
    const count = forwardedRequests.length;
    assert.deepEqual(await (await call(wanPath)).json(), completed);
    assert.equal(forwardedRequests.length, count);
    videoQueryResponse = { status: "succeeded", content: { video_url: "https://tokenone.test/video-result.mp4" } };
    await processVideoTask(seedance.headers.get("X-Generation-Task-Id")!);
    const ark = await (await call(`/ai/${videoChannel}/v1/contents/generations/tasks/task-shared`)).json() as any;
    assert.match(ark.content.video_url, /^\/api\/files\/media_files\//);
    assert.equal(forwardedRequests.at(-1)?.url, "https://tokenone.test/v1/videos/task-shared/content");
    assert.equal(ark.file.bytes, videoBytes.byteLength);
    assert.equal((await call(`/ai/${videoChannel}/v1/contents/generations/tasks/task-shared`, bob)).status, 404);
    assert.equal((await realFetch(`${base}${ark.content.video_url}`, { headers: headers(bob) })).status, 404);
    const { tasks } = await (await call("/tasks")).json() as any;
    assert.ok(tasks.some((task: any) => task.path === "videos" && task.upstream_id === "task-shared" && task.status === "succeeded"));
});

test("Seedance uses the stored public ID even with provider URLs, signed CDN URLs or no URL", async () => {
    const previousBase = env.TOKENONE_BASE_URL;
    try {
        env.TOKENONE_BASE_URL = "https://tokenone.test/v1/";
        for (const [index, url] of ["https://provider.test/v1/videos/private-task/content", "https://signed-cdn.test/video.mp4?signature=private", undefined].entries()) {
            const publicId = `task-seedance-public-${index}`;
            videoCreateResponse = { id: publicId, status: "queued" };
            const created = await call(`/ai/${videoChannel}/v1/contents/generations/tasks`, alice, "POST", { model: "seedance-test", content: [{ type: "text", text: "猫" }] });
            assert.equal(created.status, 200);
            const id = created.headers.get("X-Generation-Task-Id")!;
            assert.notEqual(id, publicId);
            videoQueryResponse = { id: "private-query-task", status: "succeeded", ...(url ? { content: { video_url: url } } : {}) };
            const before = forwardedRequests.length;
            await processVideoTask(id);
            assert.deepEqual(forwardedRequests.slice(before).map((request) => request.url), [
                `https://tokenone.test/doubao/api/v3/contents/generations/tasks/${publicId}`,
                `https://tokenone.test/v1/videos/${publicId}/content`,
            ]);
            assert.equal(ensures.at(-1).identity.subject, alice);
            const saved = (await db.query("SELECT status,upstream_id,result FROM generation_tasks WHERE id=$1", [id])).rows[0];
            assert.equal(saved.status, "succeeded");
            assert.equal(saved.upstream_id, publicId);
            assert.equal(saved.result.id, publicId);
            assert.match(saved.result.content.video_url, /^\/api\/files\/media_files\//);
            assert.deepEqual(new Uint8Array(await (await realFetch(`${base}${saved.result.content.video_url}`, { headers: headers(alice) })).arrayBuffer()), videoBytes);
            assert.ok(!JSON.stringify(saved.result).includes(`sk-${alice}-8`) && !JSON.stringify(saved.result).includes("private"));
        }
    } finally { env.TOKENONE_BASE_URL = previousBase; }
});

test("video regeneration preserves the WAN protocol, parameters and originals",async()=>{
    const sessionId=randomUUID(),turnId=randomUUID();
    const endpoint="/ai/"+videoChannel+"/v1/videos";
    videoCreateResponse={id:"task-repeat-first",status:"queued"};
    videoQueryResponse={status:"completed"};
    const first=await call(endpoint,alice,"POST",{model:"wan3.0-video",prompt:"猫",duration:5,resolution:"720P",ratio:"16:9",creation_context:{sessionId,turnId,slot:0}});
    assert.equal(first.status,200);
    const regenerate_from=first.headers.get("x-generation-task-id")!;
    const body={regenerate_from,creation_context:{sessionId,turnId:randomUUID(),slot:0}};
    assert.equal((await call(endpoint,alice,"POST",body)).status,409);
    await processVideoTask(regenerate_from);
    videoCreateResponse={id:"task-repeat-second",status:"queued"};
    const next=await call(endpoint,alice,"POST",body);
    assert.equal(next.status,200);
    await processVideoTask(next.headers.get("x-generation-task-id")!);
    const entries=(await (await call("/creation-sessions/"+sessionId)).json()).entries;
    assert.equal(entries.length,2);
    assert.deepEqual(entries.map((e:any)=>e.status),["succeeded","succeeded"]);
    assert.deepEqual(entries[0].request,entries[1].request);
    assert.notEqual(entries[0].upstream_id,entries[1].upstream_id);
    const zip=await call("/works/export",alice,"POST",{works:["task:"+regenerate_from]});
    assert.equal(zip.status,200);
    const files=unzipSync(new Uint8Array(await zip.arrayBuffer()));
    assert.deepEqual(Object.values(files)[0],videoBytes);
});
test("instant completion and temporary query/download failures retain the same WAN task without resubmission", async () => {
    videoCreateResponse = { id: "task-instant", status: "completed", metadata: { url: "https://tokenone.test/video-result.mp4" } };
    videoQueryResponse = { status: "completed" };
    const downloads = videoDownloads;
    const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "wan3.0-video", prompt: "猫", duration: 5, resolution: "720P", ratio: "adaptive" });
    assert.equal(created.status, 200);
    assert.deepEqual(await created.json(), { id: "task-instant", status: "queued" });
    assert.equal(videoDownloads, downloads);
    const taskId = created.headers.get("X-Generation-Task-Id");
    const processNow = async () => {
        await db.query("UPDATE generation_tasks SET upstream_error=upstream_error-'retryAt' WHERE id=$1", [taskId]);
        await processVideoTask(taskId!);
    };
    const task = () => db.query("SELECT status,upstream_id,error FROM generation_tasks WHERE id=$1", [taskId]).then((result) => result.rows[0]);
    const path = `/ai/${videoChannel}/v1/videos/task-instant`;
    const posts = forwardedRequests.filter((request) => request.url.endsWith("/v1/videos")).length;
    try {
        modelFailure = { status: 503, code: "UNAVAILABLE" };
        await processNow();
        assert.equal((await (await call(path)).json() as any).status, "queued");
        assert.equal((await task()).status, "pending");
        modelFailure = undefined;
        videoQueryHandler = async () => { throw new TypeError("fetch failed"); };
        await processNow();
        assert.equal((await task()).status, "pending");
        videoQueryHandler = undefined;
        modelFailure = undefined;
        videoDownloadFails = true;
        assert.equal((await call(`${path}/resume`, bob, "POST", {})).status, 404);
        await processNow();
        assert.equal((await (await call(path)).json() as any).status, "paused");
        assert.equal((await task()).upstream_id, "task-instant");
        videoDownloadFails = false;
        await call(`${path}/resume`, alice, "POST", {});
        await processNow();
        assert.equal((await call(path)).status, 200);
        assert.deepEqual(await task(), { status: "succeeded", upstream_id: "task-instant", error: null });
        assert.equal(forwardedRequests.filter((request) => request.url.endsWith("/v1/videos")).length, posts);
    } finally { modelFailure = undefined; videoQueryHandler = undefined; videoDownloadFails = false; }
});

test("browser reads never trigger upstream queries and concurrent worker calls save one file", async () => {
    for (const wan of [true, false]) {
        const endpoint = wan ? "videos" : "contents/generations/tasks";
        videoCreateResponse = { id: `task-concurrent-${wan}`, status: "queued" };
        const created = await call(`/ai/${videoChannel}/v1/${endpoint}`, alice, "POST", wan
            ? { model: "wan3.0-video", prompt: "猫", duration: 5, resolution: "720P", ratio: "adaptive" }
            : { model: "seedance-test", content: [{ type: "text", text: "猫" }] });
        const id = created.headers.get("X-Generation-Task-Id")!;
        const arrived = deferred(), gate = deferred();
        let queries = 0;
        const downloads = videoDownloads;
        const files = Number((await db.query("SELECT count(*) FROM files")).rows[0].count);
        videoQueryHandler = async () => {
            queries++; arrived.resolve(); await gate.promise;
            return Response.json(wan ? { status: "completed" } : { status: "succeeded", content: { video_url: "https://tokenone.test/video-result.mp4" } });
        };
        try {
            const path = `/ai/${videoChannel}/v1/${endpoint}/${videoCreateResponse.id}`;
            await Promise.all([call(path), call(path)]);
            assert.equal(queries, 0);
            const worker = processVideoTask(id);
            await arrived.promise;
            assert.equal(processVideoTask(id), worker);
            const waiting = await Promise.all([call(path), call(path)]);
            assert.ok((await Promise.all(waiting.map((response) => response.json()))).every((result: any) => result.status === "queued"));
            assert.equal(queries, 1);
            gate.resolve(); await worker;
            const responses = await Promise.all([call(path), call(path)]);
            const [first, second] = await Promise.all(responses.map((response) => response.json()));
            assert.deepEqual(first, second);
            assert.equal(queries, 1);
            assert.equal(videoDownloads - downloads, 1);
            assert.equal(Number((await db.query("SELECT count(*) FROM files")).rows[0].count) - files, 1);
        } finally { videoQueryHandler = undefined; gate.resolve(); }
    }
});

test("late worker responses and errors cannot overwrite an already completed task", async () => {
    for (const late of ["pending", "http-error", "transport-error"]) {
        videoCreateResponse = { id: `task-late-${late}`, status: "queued" };
        const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "wan3.0-video", prompt: "猫", duration: 5, resolution: "720P", ratio: "adaptive" });
        const id = created.headers.get("X-Generation-Task-Id")!;
        const arrived = deferred(), release = deferred();
        videoQueryHandler = async () => {
            arrived.resolve(); await release.promise;
            if (late === "transport-error") throw new Error("connection lost");
            return late === "pending" ? Response.json({ status: "queued" }) : Response.json({ error: "unavailable" }, { status: 503 });
        };
        try {
            const work = processVideoTask(id); await arrived.promise;
            const completed = { id: videoCreateResponse.id, status: "completed", file: { url: "/api/files/media_files/file:completed" } };
            await db.query("UPDATE generation_tasks SET status='succeeded',result=$2,error=NULL WHERE id=$1", [id, JSON.stringify(completed)]);
            release.resolve(); await work;
            const task = (await db.query("SELECT status,error,result FROM generation_tasks WHERE id=$1", [id])).rows[0];
            assert.equal(task.status, "succeeded"); assert.equal(task.error, null); assert.deepEqual(task.result, completed);
        } finally { videoQueryHandler = undefined; release.resolve(); }
    }
});

test("the 10-second worker resumes pending tasks on startup without a browser and skips paused tasks", async (t) => {
    const originalInterval = globalThis.setInterval;
    t.mock.method(globalThis, "setInterval", (callback: () => void, ms: number) => { assert.equal(ms, 10000); return originalInterval(callback, ms); });
    videoCreateResponse = { id: "task-background", status: "queued" };
    const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "wan3.0-video", prompt: "猫", duration: 5, resolution: "720P", ratio: "adaptive" });
    const id = created.headers.get("X-Generation-Task-Id")!;
    const posts = forwardedRequests.filter((request) => request.url.endsWith("/v1/videos")).length;
    let stop = async () => {};
    try {
        let arrived = deferred();
        videoQueryHandler = async () => { arrived.resolve(); return Response.json({ status: "queued" }); };
        stop = startVideoWorker(); await arrived.promise; await processVideoTask(id); await stop();
        assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [id])).rows[0].status, "pending");
        arrived = deferred();
        videoQueryHandler = async () => { arrived.resolve(); return Response.json({ status: "completed" }); };
        stop = startVideoWorker(); await arrived.promise; await processVideoTask(id); await stop();
        const task = (await db.query("SELECT status,result FROM generation_tasks WHERE id=$1", [id])).rows[0];
        assert.equal(task.status, "succeeded"); assert.equal(task.result.file.width, 960);
        assert.ok((await db.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2", [alice, task.result.file.storageKey])).rowCount);
        assert.equal(forwardedRequests.filter((request) => request.url.endsWith("/v1/videos")).length, posts);
        await db.query("UPDATE generation_tasks SET status='unknown' WHERE id=$1", [id]);
        const queries = forwardedRequests.length;
        await processVideoTask(id);
        assert.equal(forwardedRequests.length, queries);
    } finally { await stop(); videoQueryHandler = undefined; }
});

test("WAN nested references are owner scoped, signed only upstream and restored from the durable snapshot", async () => {
    const previousOrigin = env.APP_ORIGIN;
    const request = { model: "wan3.0-video", prompt: "  参考图1和视频1  ", duration: 30, resolution: "1080P", ratio: "16:9" };
    try {
        env.APP_ORIGIN = "https://creativeone.test";
        const image = `/api/files/image_files/image:${randomUUID()}`, video = `/api/files/media_files/file:${randomUUID()}`, audio = `/api/files/media_files/file:${randomUUID()}`;
        for (const [url, bytes, mime] of [[image, jpegBytes, "image/jpeg"], [video, videoBytes, "video/mp4"], [audio, new Uint8Array([1, 2, 3]), "audio/mpeg"]] as const) {
            assert.equal((await realFetch(`${base}${url}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": mime }, body: bytes })).status, 200);
        }
        const withMedia = (items: unknown[]) => ({ ...request, metadata: { input: { media: items } } });
        const before = forwardedRequests.length;
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, bob, "POST", withMedia([{ type: "reference_image", url: image }]))).status, 404);
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", withMedia([{ type: "reference_image", url: video }]))).status, 400);
        assert.equal(forwardedRequests.length, before);
        const items = [{ type: "reference_image", url: image }, { type: "reference_video", url: video }, { type: "reference_audio", url: audio }, { type: "reference_video", url: video }];
        videoCreateResponse = { id: "task-nested-media", status: "queued" };
        const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", withMedia(items));
        assert.equal(created.status, 200);
        const forwarded = forwardedRequests.at(-1)!.body;
        assert.equal(forwarded.prompt, request.prompt);
        assert.deepEqual(forwarded.metadata.input.media.map((ref: any) => ref.type), items.map((ref) => ref.type));
        assert.equal(forwarded.metadata.input.media[1].url, forwarded.metadata.input.media[3].url);
        for (const ref of forwarded.metadata.input.media) {
            const signed = new URL(ref.url);
            assert.equal(signed.origin, env.APP_ORIGIN);
            assert.equal((await realFetch(`${base}${signed.pathname}${signed.search}`, { method: "HEAD" })).status, 200);
        }
        const task = (await db.query("SELECT request FROM generation_tasks WHERE id=$1", [created.headers.get("X-Generation-Task-Id")])).rows[0];
        assert.deepEqual(task.request.metadata.input.media, items);
        const { fileReferences } = await import("./storage.js");
        assert.equal(fileReferences(task.request).size, 3);
        const history = await (await call("/history/video?upstreamId=task-nested-media")).json();
        assert.equal(history.logs[0].config.vquality, "1080");
        assert.equal(history.logs[0].config.videoMode, "reference");
        assert.equal(history.logs[0].config.videoSeconds, "30");
        assert.equal(history.logs[0].references[0].url, image);
        assert.equal(history.logs[0].referenceVideos[0].url, video);
        assert.equal(history.logs[0].referenceAudios[0].url, audio);
        await db.query("UPDATE generation_tasks SET status='failed' WHERE upstream_id='task-nested-media'");
    } finally { env.APP_ORIGIN = previousOrigin; }
});

test("WAN and Seedance content errors pause saving and resume the same task without another generation", async () => {
    for (const wan of [true, false]) for (const [index, content] of [
        () => Response.json({ error: "not media" }),
        () => new Response(null, { status: 302, headers: { Location: "https://foreign.test/file" } }),
        () => new Response(new Uint8Array(), { headers: { "Content-Type": "video/mp4" } }),
        () => Response.json({ error: { message: `invalid token Bearer sk-${alice}-8` } }, { status: 401 }),
        () => Response.json({ error: { message: "task not found" } }, { status: 404 }),
        () => new Response("unavailable", { status: 503 }),
    ].entries()) {
        const endpoint = wan ? "videos" : "contents/generations/tasks";
        const createUrl = wan ? "https://tokenone.test/v1/videos" : "https://tokenone.test/doubao/api/v3/contents/generations/tasks";
        videoCreateResponse = { id: `task-content-error-${wan}-${index}`, status: "queued" };
        videoQueryResponse = { status: wan ? "completed" : "succeeded", metadata: { url: "https://foreign.test/do-not-fetch" }, content: { video_url: "https://tokenone.test/video-result.mp4" } };
        const created = await call(`/ai/${videoChannel}/v1/${endpoint}`, alice, "POST", wan
            ? { model: "wan3.0-video", prompt: "猫", duration: 2, resolution: "480P", ratio: "adaptive" }
            : { model: "seedance-test", content: [{ type: "text", text: "猫" }] });
        assert.equal(created.status, 200);
        const id = created.headers.get("X-Generation-Task-Id")!;
        const path = `/ai/${videoChannel}/v1/${endpoint}/${videoCreateResponse.id}`;
        const posts = forwardedRequests.filter((request) => request.url === createUrl).length;
        const files = Number((await db.query("SELECT count(*) FROM files")).rows[0].count);
        const warn = console.warn, warnings: string[] = [];
        try {
            console.warn = (...args) => { warnings.push(args.join(" ")); };
            videoContentHandler = content;
            await processVideoTask(id);
            const paused = (await db.query("SELECT status,upstream_id,upstream_error FROM generation_tasks WHERE id=$1", [id])).rows[0];
            assert.equal(paused.status, "unknown");
            assert.equal(paused.upstream_id, videoCreateResponse.id);
            assert.ok(!JSON.stringify([paused, warnings]).includes(`sk-${alice}-8`));
            const response = await (await call(path)).text();
            assert.equal(JSON.parse(response).status, "paused");
            assert.ok(!response.includes(`sk-${alice}-8`));
            assert.equal(Number((await db.query("SELECT count(*) FROM files")).rows[0].count), files);
            const before = forwardedRequests.length;
            assert.equal((await call(`${path}/resume`, bob, "POST", {})).status, 404);
            assert.equal((await call(`/ai/${videoChannel}/v1/${endpoint}/task-missing/resume`, alice, "POST", {})).status, 404);
            assert.equal(forwardedRequests.length, before);
            videoContentHandler = undefined;
            assert.equal((await call(`${path}/resume`, alice, "POST", {})).status, 200);
            await processVideoTask(id);
            assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [id])).rows[0].status, "succeeded");
            assert.equal(forwardedRequests.filter((request) => request.url === createUrl).length, posts);
        } finally { videoContentHandler = undefined; console.warn = warn; }
    }
});

test("model descriptions are admin-managed, preserved verbatim and never change upstream model IDs", async () => {
    const model = "wan3.0-video";
    const description = "团队常用型号\n请先确认参考素材";
    const body = { models: [model], video_types: { [model]: "tokenone" }, video_presets: { [model]: "wan3-standard" }, model_descriptions: { [model]: description }, default_model: model, enabled: true };
    assert.equal((await call("/admin/channels/video", alice, "PUT", body)).status, 403);
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...body, model_descriptions: { unconfigured: description } })).status, 400);
    assert.equal((await call("/admin/channels/video", admin, "PUT", body)).status, 200);
    const configured = (await (await call("/admin/channels", admin)).json() as any).channels.find((item: any) => item.capability === "video");
    assert.deepEqual(configured.model_descriptions, { [model]: description });
    const visible = (await (await call("/channels", alice)).json() as any).channels.find((item: any) => item.capability === "video");
    assert.equal(visible.model_display, undefined);
    assert.deepEqual(visible.model_descriptions, { [model]: description });
    assert.deepEqual(visible.models, [model]);
    videoCreateResponse = { id: "display-task", status: "queued" };
    assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model, prompt: "猫", duration: 5, resolution: "720P", ratio: "adaptive" })).status, 200);
    assert.equal((forwardedRequests.at(-1)?.body as any).model, model);
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...body, model_descriptions: {} })).status, 200);
    const cleared = (await (await call("/channels", alice)).json() as any).channels.find((item: any) => item.capability === "video");
    assert.deepEqual(cleared.model_descriptions, {});
});

test("removing a finished work is owner-scoped and never cancels a live task", async () => {
    const finished = randomUUID(), pending = randomUUID();
    const provider = (await import("./tokenone.js")).modelProvider;
    for (const [id, status] of [[finished, "succeeded"], [pending, "pending"]]) {
        await db.query("INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,result) VALUES($1,$2,$3,'1','fixture','video','videos',$4,$5,$6)", [id, alice, videoChannel, status, provider, JSON.stringify({ metadata: { url: "/saved-video" } })]);
    }
    assert.equal((await call(`/tasks/${finished}`, bob, "DELETE")).status, 409);
    assert.equal((await call(`/tasks/${pending}`, alice, "DELETE")).status, 409);
    assert.equal((await call(`/tasks/${finished}`, alice, "DELETE")).status, 200);
    assert.equal((await call(`/tasks/${finished}`, alice, "DELETE")).status, 200);
    const tasks = (await (await call("/tasks", alice)).json()).tasks;
    assert.ok(!tasks.some((task: any) => task.id === finished));
    assert.ok(tasks.some((task: any) => task.id === pending));
    const saved = (await db.query("SELECT status,result,hidden_from_works FROM generation_tasks WHERE id=$1", [finished])).rows[0];
    assert.equal(saved.status, "succeeded");
    assert.equal(saved.result.metadata.url, "/saved-video");
    assert.equal(saved.hidden_from_works, true);
});

test("image previews are small, cached, owner-scoped and cleaned up with the original", async () => {
    const sharp = (await import("sharp")).default;
    const { stat } = await import("node:fs/promises");
    const bytes = await sharp(randomBytes(2048 * 1024 * 3), { raw: { width: 2048, height: 1024, channels: 3 } }).png().toBuffer();
    const path = "/files/image_files/image:preview-test";
    const uploaded = await realFetch(`${base}/api${path}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "image/png" }, body: bytes });
    assert.equal(uploaded.status, 200);
    const preview = await call(`${path}?preview=1`, alice);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type")!, /image\/webp/);
    assert.equal(preview.headers.get("cache-control"), "private, no-cache");
    const thumbnail = Buffer.from(await preview.arrayBuffer());
    const info = await sharp(thumbnail).metadata();
    assert.equal(info.width, 768); assert.equal(info.height, 384);
    assert.ok(thumbnail.length < bytes.length);
    const cached = await realFetch(`${base}/api${path}?preview=1`, { headers: { ...headers(alice), "If-None-Match": preview.headers.get("etag")!, "Cache-Control": "max-age=0" } });
    assert.equal(cached.status, 304);
    assert.equal((await call(`${path}?preview=1`, bob)).status, 404);
    assert.equal((await realFetch(`${base}/api${path}?preview=1`)).status, 401);
    assert.deepEqual(Buffer.from(await (await call(path, alice)).arrayBuffer()), bytes);
    const disk = (await db.query("SELECT disk_id FROM files WHERE user_id=$1 AND key='image:preview-test'", [alice])).rows[0].disk_id;
    assert.equal((await call(path, alice, "DELETE")).status, 200);
    await assert.rejects(stat(join(media, `${disk}.preview.webp`)), { code: "ENOENT" });
});

test("animated image previews retain timing and replace cached still previews", async () => {
    const { writeFile, stat } = await import("node:fs/promises");
    const width = 1024, height = 512;
    const bytes = await sharp(Buffer.concat([Buffer.alloc(width * height * 3, 255), Buffer.alloc(width * height * 3)]), { raw: { width, height: height * 2, channels: 3, pageHeight: height } }).gif({ delay: [100, 250], loop: 3 }).toBuffer();
    const path = "/files/image_files/image:animated-preview-test";
    assert.equal((await realFetch(`${base}/api${path}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "image/gif" }, body: bytes })).status, 200);
    const disk = (await db.query("SELECT disk_id FROM files WHERE user_id=$1 AND key='image:animated-preview-test'", [alice])).rows[0].disk_id;
    const cachedPath = join(media, `${disk}.preview.webp`);
    await writeFile(cachedPath, await sharp(bytes).webp().toBuffer());
    const preview = await call(`${path}?preview=1`, alice);
    assert.equal(preview.status, 200);
    assert.match(preview.headers.get("content-type")!, /image\/webp/);
    const info = await sharp(Buffer.from(await preview.arrayBuffer()), { animated: true }).metadata();
    assert.equal(info.pages, 2);
    assert.equal(info.width, 768);
    assert.equal(info.pageHeight, 384);
    assert.deepEqual(info.delay, [100, 250]);
    assert.equal(info.loop, 3);
    const previewStat = await stat(cachedPath);
    const cached = await realFetch(`${base}/api${path}?preview=1`, { headers: { ...headers(alice), "If-None-Match": preview.headers.get("etag")!, "Cache-Control": "max-age=0" } });
    assert.equal((await stat(cachedPath)).mtimeMs, previewStat.mtimeMs);
    assert.equal(cached.headers.get("etag"), preview.headers.get("etag"));
    assert.equal(cached.status, 304);
    assert.equal((await call(`${path}?preview=1`, bob)).status, 404);
    assert.deepEqual(Buffer.from(await (await call(path, alice)).arrayBuffer()), bytes);
    assert.equal((await call(path, alice, "DELETE")).status, 200);
    await assert.rejects(stat(cachedPath), { code: "ENOENT" });
});

test("status polling returns only owned visible task IDs and statuses", async () => {
    const id = randomUUID();
    const provider = (await import("./tokenone.js")).modelProvider;
    await db.query("INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,result) VALUES($1,$2,$3,'1','fixture','video','videos','pending',$4,$5)", [id, alice, videoChannel, provider, JSON.stringify({ large: "x".repeat(20000) })]);
    const upstreamCount = forwardedRequests.length;
    const response = await call("/tasks/status", alice, "POST", { ids: [id] });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(body), { tasks: [{ id, status: "pending" }] });
    assert.ok(Buffer.byteLength(body) < 100);
    assert.deepEqual(await (await call("/tasks/status", bob, "POST", { ids: [id] })).json(), { tasks: [] });
    await db.query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1", [id]);
    assert.deepEqual(await (await call("/tasks/status", alice, "POST", { ids: [id] })).json(), { tasks: [{ id, status: "succeeded" }] });
    await db.query("UPDATE generation_tasks SET hidden_from_works=true WHERE id=$1", [id]);
    assert.deepEqual(await (await call("/tasks/status", alice, "POST", { ids: [id] })).json(), { tasks: [] });
    assert.equal(forwardedRequests.length, upstreamCount);
});

test("asset operations are owner-scoped and concurrent changes preserve other assets and fields", async () => {
    const input = { kind: "text", title: "one", coverUrl: "", tags: [], data: { content: "original" } };
    const created = await Promise.all([call("/assets", alice, "POST", input), call("/assets", alice, "POST", { ...input, title: "two" })]);
    assert.ok(created.every((response) => response.status === 201));
    const [one, two] = await Promise.all(created.map(async (response) => (await response.json()).asset));
    assert.notEqual(one.id, two.id); assert.ok(one.createdAt);
    const updates = await Promise.all([call(`/assets/${one.id}`, alice, "PATCH", { title: "updated" }), call(`/assets/${one.id}`, alice, "PATCH", { note: "parallel" })]);
    assert.ok(updates.every((response) => response.status === 200));
    const list = (await (await call("/assets", alice)).json()).assets;
    assert.equal(list.find((asset: any) => asset.id === one.id).title, "updated");
    assert.equal(list.find((asset: any) => asset.id === one.id).note, "parallel");
    assert.ok(list.some((asset: any) => asset.id === two.id));
    assert.deepEqual((await (await call("/assets", bob)).json()).assets, []);
    assert.equal((await call(`/assets/${one.id}`, bob, "PATCH", { title: "stolen" })).status, 404);
    assert.equal((await call(`/assets/${one.id}`, bob, "DELETE")).status, 404);
    assert.equal((await call(`/assets/${one.id}`, alice, "PATCH", { id: two.id })).status, 400);
    assert.equal((await call("/assets", alice, "POST", { ...input, coverUrl: "blob:local" })).status, 400);
    assert.equal((await call("/storage/app_state/infinite-canvas:asset_store", alice, "PUT", { value: "{}", deleted: false })).status, 410);
    assert.ok(!(await (await call("/storage/app_state", alice)).json()).entries.some((entry: any) => entry.key === "infinite-canvas:asset_store"));
    assert.equal((await call(`/assets/${one.id}`, alice, "DELETE")).status, 204);
    const remaining = (await (await call("/assets", alice)).json()).assets;
    assert.ok(!remaining.some((asset: any) => asset.id === one.id));
    assert.ok(remaining.some((asset: any) => asset.id === two.id));
});

test("project commands enforce ownership, versions and idempotency", async () => {
    const responses = await Promise.all([call("/projects", alice, "POST", { title: "first" }), call("/projects", alice, "POST", { title: "second" })]);
    assert.ok(responses.every((r) => r.status === 201));
    const projects = await Promise.all(responses.map(async (r) => (await r.json()).project));
    const operationId = randomUUID();
    const command = { operationId, baseRevision: projects[0].contentRevision, command: { type: "edit_project", patch: { title: "renamed" }, graphEdits: [] } };
    const first = await call(`/projects/${projects[0].id}/commands`, alice, "POST", command);
    assert.equal(first.status, 200);
    const replay = await call(`/projects/${projects[0].id}/commands`, alice, "POST", command);
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), await first.clone().json());
    const stale = await call(`/projects/${projects[0].id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: projects[0].contentRevision, command: { type: "edit_project", patch: { title: "stale title" }, graphEdits: [] } });
    assert.equal(stale.status, 409);
    const current = (await first.json()).project;
    const update = await call(`/projects/${projects[0].id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: current.contentRevision, command: { type: "edit_project", patch: { viewport: {x: 5, y: 7, k: 2} }, graphEdits: [] } });
    assert.equal(update.status, 200);
    const receipts = await db.query("SELECT result FROM canvas_project_commands WHERE project_id=$1", [projects[0].id]);
    assert.ok(receipts.rows.every(({ result }: any) => Object.keys(result).sort().join(",") === "contentRevision,generationRevision"));
    const replayAfterViewport = await call(`/projects/${projects[0].id}/commands`, alice, "POST", command);
    assert.equal(replayAfterViewport.status, 200);
    assert.equal((await replayAfterViewport.json()).project.viewport.k, 2);
    const list = (await (await call("/projects")).json()).projects;
    assert.equal(list.find((p: any) => p.id === projects[0].id).title, "renamed");
    assert.equal("nodes" in list[0], false);
    assert.equal((await (await call(`/projects/${projects[0].id}`)).json()).project.viewport.k, 2);
    assert.equal((await update.json()).project.contentRevision, current.contentRevision);
    assert.ok(list.some((p: any) => p.id === projects[1].id));
    assert.equal((await call(`/projects/${projects[0].id}/commands`, bob, "POST", { operationId: randomUUID(), baseRevision: 1, command: { type: "edit_project", patch: {title: "stolen"}, graphEdits: [] } })).status, 404);
    await Promise.all([call("/settings", alice, "PATCH", { quality: "high" }), call("/settings", alice, "PATCH", {size: "1:1"})]);
    assert.deepEqual(await (await call("/settings")).json(), {quality: "high", size: "1:1"});
    assert.equal((await call("/settings", alice, "PATCH", {apiKey: "secret"})).status, 400);
    await db.query("UPDATE documents SET value=$2 WHERE user_id=$1 AND namespace='preferences' AND key='infinite-canvas:ai_config_store'", [alice, JSON.stringify(JSON.stringify({state:{config:{quality:"high",size:"1:1",apiKey:"must-not-leak",channels:[{apiKey:"must-not-leak"}]}},version:0}))]);
    assert.deepEqual(await (await call("/settings")).json(), {quality:"high",size:"1:1"});
    for (const [ns, key] of [["app_state", "canvas_store"], ["app_state", "plugin_store"], ["app_state", "prompt_source_store_v2"], ["preferences", "ai_config_store"]]) {
        assert.equal((await call(`/storage/${ns}/infinite-canvas:${key}`, alice, "PUT", {value: "{}", deleted: false})).status, 410);
    }
    assert.equal((await call(`/projects/${projects[0].id}`, alice, "DELETE")).status, 204);
    assert.ok((await (await call("/projects")).json()).projects.some((p: any) => p.id === projects[1].id));
});
test("file references are read on the server and original generation settings survive page changes", async () => {
    const key = `image:${randomUUID()}`, url = `/api/files/image_files/${key}`;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6swAAAABJRU5ErkJggg==", "base64");
    assert.equal((await realFetch(`${base}${url}`, { method: "PUT", headers: {...headers(alice), "Content-Type": "image/png"}, body: png })).status, 200);
    assert.equal((await call("/files/info", bob, "POST", {url})).status, 404);
    const filesBefore = (await db.query("SELECT count(*) FROM files WHERE user_id=$1", [alice])).rows[0].count;
    const response = await call(`/ai/${imageChannel}/v1/images/edits`, alice, "POST", {model: "gpt-image-2", prompt: "reuse on server with reference instruction", user_prompt: "reuse on server", n: 1, quality: "high", image_references: [url]});
    assert.equal(response.status, 200);
    const forwarded = forwardedRequests.at(-1)!.body as FormData;
    assert.ok(forwarded instanceof FormData); assert.equal((forwarded.get("image") as Blob).size, png.length);
    assert.equal(forwarded.get("user_prompt"), null);
    assert.equal(forwarded.get("prompt"), "reuse on server with reference instruction");
    assert.equal((await db.query("SELECT count(*) FROM files WHERE user_id=$1", [alice])).rows[0].count, String(Number(filesBefore)+1));
    const history = await (await call("/history/image?keyword=reuse%20on%20server")).json();
    assert.equal(history.total, 1); assert.equal(history.logs[0].config.quality, "high"); assert.equal(history.logs[0].references[0].dataUrl, url);
    assert.equal(history.logs[0].prompt, "reuse on server");
    const taskRequest = (await db.query("SELECT request FROM generation_tasks WHERE id=$1", [history.logs[0].id])).rows[0].request;
    assert.equal(taskRequest.prompt, "reuse on server with reference instruction");
    assert.equal(taskRequest.user_prompt, "reuse on server");
    assert.ok(history.logs[0].images[0].storageKey);
    assert.equal((await call(`/ai/${imageChannel}/v1/images/edits`, bob, "POST", {model: "gpt-image-2", prompt: "foreign", image_references: [url]})).status, 404);
    await call(`/history/${history.logs[0].id}`, alice, "DELETE");
    assert.equal((await (await call("/history/image?keyword=reuse%20on%20server")).json()).total, 0);
    assert.equal((await call("/storage/image_generation_logs/old", alice, "PUT", {value: {}, deleted: false})).status, 410);
});
test("original prompt metadata stays local for JSON generation and appears in task search", async () => {
    const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", {model: "gpt-image-2", prompt: "system instruction\n\ndraw an otter", user_prompt: "draw an otter", n: 1, size: "1024x1024"});
    assert.equal(response.status, 200);
    assert.equal(forwardedRequests.at(-1)!.body.prompt, "system instruction\n\ndraw an otter");
    assert.equal(forwardedRequests.at(-1)!.body.user_prompt, undefined);
    const works = await (await call("/works?view=tasks&keyword=draw%20an%20otter")).json();
    assert.equal(works.total, 1);
    assert.equal(works.works[0].task.request.user_prompt, "draw an otter");
    assert.equal((await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", {model: "gpt-image-2", prompt: "x", user_prompt: {apiKey: "invalid"}})).status, 400);
});
async function canvasOutput(node: any, channel: string, model: string, prompt: string) {
    const { project } = await (await call("/projects", alice, "POST", { title: "canvas output" })).json();
    node.metadata = { ...node.metadata, model: `${channel}::${model}`, prompt, size: "1024x1024", quality: "auto", videoSize: "auto", vquality: "720", seconds: "6", references: node.metadata.references || [] };
    const response = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "put_node", node }] } });
    assert.equal(response.status, 200);
    return (await response.json()).project;
}
test("creative sessions group slots by turn, isolate owners and never forward session identifiers", async () => {
    const sessionId = randomUUID(), turnId = randomUUID();
    const submit = (slot: number, prompt = "日出", turn = turnId) => call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", {
        model: "gpt-image-2", prompt, user_prompt: prompt, creation_context: { sessionId, turnId: turn, slot },
    });
    const feed = async (user: typeof alice) => (await (await call("/creation-sessions/" + sessionId, user)).json()).entries;
    assert.equal((await submit(1)).status, 200);
    assert.equal(forwardedRequests.at(-1)?.body?.creation_context, undefined);
    const before = forwardedRequests.length;
    assert.equal((await submit(1)).status, 200);
    assert.equal((await submit(1,"更改")).status, 409);
    assert.equal(forwardedRequests.length, before);
    assert.equal((await submit(0)).status, 200);
    assert.equal((await submit(0, "日落", randomUUID())).status, 200);
    const entries = await feed(alice);
    assert.deepEqual(entries.map((entry: any) => entry.prompt), ["日出", "日出", "日落"]);
    assert.equal(entries[0].turnId, turnId);
    assert.ok(entries[0].result.data[0].url);
    assert.deepEqual(await feed(bob), []);
    const sessions = (await (await call("/creation-sessions", alice)).json()).sessions;
    assert.equal(sessions.find((item: any) => item.id === sessionId).turns, 2);
    const details=async(user:typeof alice)=>(await (await call("/usage-summary?kind=image&model=gpt-image-2",user)).json()).rows;
    const usage=(await details(alice)).find((row:any)=>row.id===entries[0].id);
    assert.equal(usage.prompt,"日出");
    assert.ok(typeof usage.seconds==="number" && usage.seconds>=0);
    assert.deepEqual(Object.keys(usage).sort(),["createdAt","id","prompt","response","seconds","status","tokens"]);
    assert.ok(!(await details(bob)).some((row:any)=>row.id===entries[0].id));
    const folderAction=(user:typeof alice,body:unknown)=>call("/work-folders",user,"POST",body);
    assert.equal((await folderAction(alice,{action:"create",title:"测试作品",parentId:null})).status,200);
    const folder=(await (await call("/work-folders",alice)).json()).folders[0];
    assert.equal((await folderAction(alice,{action:"create",title:"子目录",parentId:folder.id})).status,200);
    const child=(await (await call("/work-folders",alice)).json()).folders.find((f:any)=>f.parentId===folder.id);
    const reparent={action:"reparent",id:folder.id,parentId:child.id};
    assert.equal((await folderAction(alice,reparent)).status,400);
    assert.equal((await folderAction(bob,reparent)).status,404);
    assert.equal((await folderAction(alice,{...reparent,id:child.id,parentId:null})).status,200);
    assert.equal((await folderAction(alice,reparent)).status,200);
    assert.equal((await folderAction(alice,{action:"delete",id:child.id})).status,200);
    const newest=await (await call("/works?sort=newest",alice)).json();
    const oldest=await (await call("/works?sort=oldest&pageSize=1&page="+newest.total,alice)).json();
    assert.equal(oldest.works[0].id,newest.works[0].id);
    const move={action:"move",works:["task:"+entries[0].id],folderId:folder.id};
    assert.equal((await folderAction(bob,move)).status,404);
    assert.equal((await folderAction(alice,move)).status,200);
    assert.deepEqual((await (await call("/works?folder="+folder.id,alice)).json()).works.map((w:any)=>w.id),move.works);
    assert.equal((await folderAction(alice,{action:"delete",id:folder.id})).status,200);
    assert.equal((await feed(alice)).length,3);
    assert.equal((await call("/history/" + entries[0].id, alice, "DELETE")).status, 204);
    assert.equal((await feed(alice)).length, 2);
    const enter=(user:typeof alice)=>call("/creation-sessions/"+sessionId+"/canvas",user,"POST",{});
    assert.equal((await enter(bob)).status,404);
    const [canvas,repeat]=await Promise.all([enter(alice).then(r=>r.json()),enter(alice).then(r=>r.json())]);
    assert.ok(canvas.threadId);
    assert.deepEqual(canvas,repeat);
    const materials=(await db.query("SELECT snapshot FROM creation_handoffs WHERE thread_id=$1",[canvas.threadId])).rows[0].snapshot;
    assert.deepEqual(materials.files.map((file:any)=>file.prompt),["日出","日落"]);
    const usageFiles=async(user:typeof alice)=>(await (await call("/storage-usage",user)).json()).files;
    const key=decodeURIComponent(materials.files[0].url.split("/").at(-1));
    const owned=(await usageFiles(alice)).filter((file:any)=>file.key===key);
    assert.equal(owned.length,1);
    assert.equal(owned[0].locations.filter((loc:any)=>loc.to.startsWith("/create?session="+sessionId)).length,1);
    assert.ok(owned[0].locations.some((loc:any)=>loc.to==="/canvas/"+canvas.projectId+"?thread="+canvas.threadId));
    assert.ok(!(await usageFiles(bob)).some((file:any)=>file.key===key));
    assert.ok(!JSON.stringify(owned).includes("disk_id"));
    const attach=async()=> (await call("/creation-sessions/"+sessionId+"/assistant",alice,"POST",{title:"试试"})).json();
    const binding=await attach();
    assert.ok(binding.threadId);
    assert.deepEqual(await attach(),binding);
    assert.equal(binding.projectId,canvas.projectId);
    assert.notEqual(binding.threadId,canvas.threadId);
    assert.deepEqual(await (await enter(alice)).json(),canvas);
    const path="/projects/"+canvas.projectId+"/agent/threads";
    assert.deepEqual((await (await call(path,alice)).json()).threads.map((t:any)=>t.id),[canvas.threadId]);
    assert.equal((await call(path,alice,"DELETE",{ids:[binding.threadId]})).status,404);
    assert.equal((await call("/agent/threads/"+canvas.threadId,bob)).status,404);
    const change=(user:typeof alice,data:unknown)=>call("/creation-sessions",user,"PATCH",data);
    assert.equal((await change(bob,{action:"archive",ids:[sessionId]})).status,404);
    assert.equal((await change(alice,{action:"rename",id:sessionId,title:"作品"})).status,200);
    const saved=await (await call("/creation-sessions/"+sessionId,alice)).json();
    assert.equal(saved.title,"作品");
    assert.equal(saved.thread.id,binding.threadId);
    assert.equal((await change(alice,{action:"archive",ids:[sessionId]})).status,200);
    assert.deepEqual(await feed(alice),[]);
    assert.equal((await enter(alice)).status,404);
    assert.ok(!(await (await call("/agent/threads/"+canvas.threadId,alice)).json()).handoff.sessionId);
    assert.equal((await submit(0,"不应扣费",randomUUID())).status,409);
    assert.ok((await db.query("SELECT id FROM generation_tasks WHERE id=$1",[entries[1].id])).rowCount);
});
test("panorama generation requires an owned image slot and persists its result and user statistics", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const slot = { id: "scene-output", generationId: randomUUID(), status: "loading" };
    const node = { id: "scene", type: "panorama:viewer", title: "全景", position: { x: 0, y: 0 }, width: 480, height: 240, metadata: { images: [slot], status: "loading" } };
    const project = await canvasOutput(node, imageChannel, "gpt-image-2", "360° 全景");
    const canvas_context = { projectId: project.id, nodeId: node.id, outputId: slot.id, generationId: slot.generationId, outputIndex: 0 };
    const body = { model: "gpt-image-2", user_prompt: "360° 全景", prompt: "360° 全景", n: 1, size: "1024x1024", canvas_context };
    const path = `/ai/${imageChannel}/v1/images/generations`;
    const counts = async (user: typeof alice) => (await (await call("/usage-summary", user)).json()).rows;
    const prior = await counts(bob);
    assert.equal((await call(path, bob, "POST", body)).status, 404);
    const response = await call(path, alice, "POST", body);
    assert.equal(response.status, 202);
    await executeMediaTask((await response.json()).canvasTaskId);
    const saved = (await (await call(`/projects/${project.id}`)).json()).project.nodes[0];
    assert.equal(saved.type, "panorama:viewer");
    assert.equal(saved.metadata.status, "success");
    assert.ok(saved.metadata.images[0].storageKey);
    assert.deepEqual(await counts(bob), prior);
    const stats = (await counts(alice)).find((entry:any) => entry.model === "gpt-image-2");
    assert.ok(stats.succeeded > 0);
    assert.deepEqual(Object.keys(stats).sort(), ["active","averageSeconds","failed","kind","latest","model","succeeded","tokens","total"]);
    assert.deepEqual((await (await call("/usage-summary?until=2000-01-01T00:00:00.000Z",alice)).json()).rows, []);
});
test("assistant execution trace isolates the account and only returns public usage and receipts",async()=>{
    const project=randomUUID(),thread=randomUUID(),run=randomUUID();
    await db.query("INSERT INTO canvas_projects(id,user_id,title) VALUES($1,$2,'trace')",[project,alice]);
    await db.query("INSERT INTO agent_threads(id,user_id,project_id,title) VALUES($1,$2,$3,'trace')",[thread,alice,project]);
    await db.query(`INSERT INTO agent_runs(id,thread_id,user_id,submission_id,protocol_version,storage_version,input,model_config,context,status,revision,generation_revision)
        VALUES($1,$2,$3,$4,1,2,'{}',$5,'[]','completed',1,0)`,[run,thread,alice,randomUUID(),{model:"test-trace",channelId:"private-channel"}]);
    const calls=["read_nodes","delete_nodes","request_user_input"].map((toolName,i)=>({toolName,toolCallId:String(i),input:{body:"private-body"}}));
    await db.query(`INSERT INTO agent_steps(run_id,step,item_id,status,request,decision,usage,responded_at)
        VALUES($1,1,$2,'finished',$3,$4,$5,now()),($1,2,$6,'unknown','{}',null,null,null)`,
        [run,randomUUID(),{retry:{attempt:2},payload:"private-key"},{calls,valid:true,raw:"private-response"},{input:100,output:25,cacheRead:50,cacheWrite:0},randomUUID()]);
    await db.query(`INSERT INTO agent_tool_receipts(run_id,call_id,name,input,result,elapsed_ms) VALUES
        ($1,'0','read_nodes','{}','{"content":"private-data"}',12),($1,'1','delete_nodes','{}','{"declined":true}',null),
        ($1,'2','request_user_input','{}','{"error":"AGENT_TOOL_DEFERRED"}',null)`,[run]);
    await db.query(`INSERT INTO agent_steps(run_id,step,item_id,status,kind,request,decision,usage,compact_before,created_at)
        VALUES($1,3,$2,'finished','compaction','{}','{"valid":true}',null,448050,now()+interval '1 second'),
              ($1,4,$3,'finished','decision','{}','{"valid":true}','{"input":60,"cacheRead":3,"cacheWrite":0}',null,now()+interval '2 seconds')`,[run,randomUUID(),randomUUID()]);
    const url="/usage-summary/agent/"+run;
    assert.equal((await call(url,bob)).status,404);
    const result=await call(url,alice);
    assert.equal(result.status,200);
    const {rows}=await result.json();
    assert.doesNotMatch(JSON.stringify(rows),/private-/);
    assert.equal(rows[0].cacheRead,50);assert.equal(rows[0].input,100);
    assert.equal(rows[0].tools[0].ms,12);assert.deepEqual(rows[0].tools.map((t:any)=>t.status),["recorded","declined","deferred"]);
    assert.deepEqual(rows[2].compression,{tokensBefore:448050,keepRecentTokens:null,before:{input:150,cached:50},after:{input:63,cached:3}});
    assert.equal(rows[1].status,"unknown");assert.equal(rows[1].input,null);
    const bodies=[["private-A"],["private-A","private-B"],["private-C"],["private-C","private-D"]];
    for(const [i,input] of bodies.entries()){
        await db.query(`INSERT INTO agent_steps(run_id,step,item_id,status,kind,request,decision,usage,created_at)
            VALUES($1,$2,$3,'finished','decision',$4,'{"valid":true}','{"input":10,"cacheRead":0}',now()+$2::integer*interval '1 second')`,
            [run,i+5,randomUUID(),{payload:{input,prompt_cache_key:i===3?"private-other":"private-key"}}]);
    }
    await db.query(`UPDATE agent_steps SET request=$2,usage='{"input":60,"cacheRead":0}' WHERE run_id=$1 AND step=4`,[run,{payload:{input:["private-X"]}}]);
    const trace=await (await call(url,alice)).json();
    assert.deepEqual(trace.rows.slice(3).map((s:any)=>s.cachePrefix),["compacted","changed","stable","changed","changed"]);
    assert.doesNotMatch(JSON.stringify(trace),/private-/);
    await db.query("DELETE FROM canvas_projects WHERE id=$1",[project]);
});
test("canvas acceptance is durable, owner scoped and idempotent; the worker uses saved input", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const node = { id: "output-node", type: "image", title: "output", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { generationId: randomUUID(), status: "loading" } };
    const project = await canvasOutput(node, imageChannel, "gpt-image-2", "canvas image");
    const body = { model: "gpt-image-2", prompt: "ignored browser prompt", n: 1, size: "1024x1024" };
    const canvas_context = { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId, outputIndex: 0 };
    const before = forwardedRequests.length;
    assert.equal((await call(`/ai/${imageChannel}/v1/images/generations`, bob, "POST", { ...body, canvas_context })).status, 404);
    const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { ...body, canvas_context });
    assert.equal(response.status, 202);
    assert.equal(forwardedRequests.length, before);
    const taskId = (await response.json()).canvasTaskId;
    const accepted = (await db.query("SELECT status,canvas_node_id FROM generation_tasks WHERE id=$1", [taskId])).rows[0];
    assert.equal(accepted.status, "pending");
    assert.equal(accepted.canvas_node_id, project.nodes[0].entityId);
    await Promise.all([executeMediaTask(taskId), executeMediaTask(taskId)]);
    assert.equal(forwardedRequests.length, before + 1);
    assert.equal(forwardedRequests.at(-1)!.body.prompt, "canvas image");
    assert.ok(!("canvas_context" in forwardedRequests.at(-1)!.body));
    assert.ok(!("canvas_source" in forwardedRequests.at(-1)!.body));
    const saved = (await (await call(`/projects/${project.id}`)).json()).project;
    assert.equal(saved.nodes[0].metadata.status, "success");
    assert.equal(saved.nodes[0].width, 100);
    const replay = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { ...body, canvas_context });
    assert.equal(replay.status, 202);
    assert.equal((await replay.json()).canvasTaskId, taskId);
    assert.equal(replay.headers.get("X-Generation-Task-Id"), taskId);
    assert.equal(forwardedRequests.length, before + 1);
    const renamed = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "put_node", node: { ...node, title: "edited during generation", position: { x: 42, y: 18 }, width: 240, height: 160 } }] } });
    assert.equal(renamed.status, 200);
    const updated = (await renamed.json()).project;
    assert.equal(updated.nodes[0].metadata.content, saved.nodes[0].metadata.content);
    assert.equal(updated.nodes[0].width, 240);
    assert.equal((await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, command: { type: "edit_project", patch: { title: "stale edit" }, graphEdits: [] } })).status, 409);
});
test("obsolete completion does not replace a new output or revive a deleted node", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const node = { id: "late-output", type: "image", title: "output", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { generationId: randomUUID(), status: "loading" } };
    const project = await canvasOutput(node, imageChannel, "gpt-image-2", "late");
    const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "gpt-image-2", prompt: "late", size: "1024x1024", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
    const taskId = (await response.json()).canvasTaskId;
    await executeMediaTask(taskId);
    const saved = (await (await call(`/projects/${project.id}`)).json()).project;
    const replacement = { ...saved.nodes[0], metadata: { ...node.metadata, generationId: randomUUID(), status: "loading" } };
    const change = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: saved.contentRevision, baseGenerationRevision: saved.generationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "put_node", node: replacement }] } });
    assert.equal(change.status, 200);
    await db.query("UPDATE generation_tasks SET canvas_attached=false WHERE id=$1", [taskId]);
    await finishCanvasTask(taskId);
    const current = (await (await call(`/projects/${project.id}`)).json()).project;
    assert.equal(current.nodes[0].metadata.generationId, replacement.metadata.generationId);
    assert.equal(current.nodes[0].metadata.content, undefined);
    assert.equal((await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: current.contentRevision, baseGenerationRevision: current.generationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "delete_node", id: node.id }] } })).status, 200);
    await db.query("UPDATE generation_tasks SET canvas_attached=false WHERE id=$1", [taskId]);
    await finishCanvasTask(taskId);
    assert.deepEqual((await (await call(`/projects/${project.id}`)).json()).project.nodes, []);
});
test("a live worker lock prevents restart recovery; an abandoned call becomes unknown without resubmission", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const node = { id: "owned-output", type: "image", title: "output", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { generationId: randomUUID(), status: "loading" } };
    const project = await canvasOutput(node, imageChannel, "gpt-image-2", "worker owner");
    const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "gpt-image-2", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
    const taskId = (await response.json()).canvasTaskId, owner = await db.connect(), before = forwardedRequests.length;
    try {
        await owner.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [taskId]);
        await db.query("UPDATE generation_tasks SET status='running',execution_token=$2 WHERE id=$1", [taskId, randomUUID()]);
        await executeMediaTask(taskId);
        assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [taskId])).rows[0].status, "running");
    } finally { await owner.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [taskId]); owner.release(); }
    await executeMediaTask(taskId);
    assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [taskId])).rows[0].status, "unknown");
    assert.equal(forwardedRequests.length, before);
});
test("canvas WAN signs authoritative nested frame media and downloads through public content", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const previousOrigin = env.APP_ORIGIN;
    try {
        env.APP_ORIGIN = "https://creativeone.test";
        const key = `image:${randomUUID()}`, url = `/api/files/image_files/${key}`;
        assert.equal((await realFetch(`${base}${url}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "image/jpeg" }, body: jpegBytes })).status, 200);
        const node = { id: "wan-output", type: "video", title: "video", position: { x: 0, y: 0 }, width: 240, height: 135, metadata: { generationId: randomUUID(), status: "loading", references: [key] } };
        const project = await canvasOutput(node, videoChannel, "wan3.0-video", "frame video");
        const response = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "wan3.0-video", prompt: "ignored browser prompt", duration: 6, resolution: "480P", ratio: "adaptive", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
        assert.equal(response.status, 202);
        const taskId = (await response.json()).canvasTaskId;
        videoCreateResponse = { id: "task-canvas-wan", status: "queued" };
        videoQueryResponse = { status: "completed" };
        await executeMediaTask(taskId);
        const forwarded = forwardedRequests.at(-1)!;
        assert.equal(forwarded.url, "https://tokenone.test/v1/videos");
        assert.equal(forwarded.body.prompt, "frame video");
        assert.equal(forwarded.body.resolution, "720P");
        assert.equal(forwarded.body.metadata.input.media[0].type, "first_frame");
        assert.match(forwarded.body.metadata.input.media[0].url, /^https:\/\/creativeone.test\/api\/public\/media\//);
        const snapshot = (await db.query("SELECT request FROM generation_tasks WHERE id=$1", [taskId])).rows[0].request;
        assert.equal(snapshot.metadata.input.media[0].url, `/api/files/image_files/${encodeURIComponent(key)}`);
        await processVideoTask(taskId);
        const saved = (await (await call(`/projects/${project.id}`)).json()).project.nodes.find((item: any) => item.id === node.id);
        assert.equal(saved.metadata.status, "success");
        assert.ok(saved.metadata.storageKey);
    } finally { env.APP_ORIGIN = previousOrigin; }
});

test("canvas video results attach through the worker without a canvas result write", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    assert.equal((await call("/admin/channels/video", admin, "PUT", { models: ["seedance-test", "wan3.0-video"], default_model: "seedance-test", enabled: true, video_types: { "seedance-test": "seedance", "wan3.0-video": "tokenone" }, video_presets: { "seedance-test": "doubao-seedance-2-0-260128", "wan3.0-video": "wan3-standard" } })).status, 200);
    videoCreateResponse = { id: "task-canvas-video", status: "queued" };
    videoQueryResponse = { status: "succeeded", content: { video_url: "https://tokenone.test/video-result.mp4" } };
    const node = { id: "video-output", type: "video", title: "video", position: { x: 21, y: 35 }, width: 240, height: 135, metadata: { generationId: randomUUID(), status: "loading" } };
    try {
        const project = await canvasOutput(node, videoChannel, "seedance-test", "video");
        const response = await call(`/ai/${videoChannel}/v1/contents/generations/tasks`, alice, "POST", { model: "seedance-test", content: [{ type: "text", text: "video" }], canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
        assert.equal(response.status, 202);
        const taskId = (await response.json()).canvasTaskId;
        await executeMediaTask(taskId); await processVideoTask(taskId);
        const saved = (await (await call(`/projects/${project.id}`)).json()).project;
        assert.equal(saved.nodes[0].metadata.status, "success");
        assert.match(saved.nodes[0].metadata.content, /^\/api\/files\/media_files\//);
        assert.deepEqual(saved.nodes[0].position, node.position);
        assert.equal(saved.nodes[0].width, node.width);
        const revision = saved.contentRevision;
        await finishCanvasTask(taskId);
        assert.equal((await (await call(`/projects/${project.id}`)).json()).project.contentRevision, revision);
    } finally { videoCreateResponse = { id: "task-video", status: "queued" }; videoQueryResponse = { status: "queued" }; }
});
test("undoing a deletion restores its server identity and the latest task result without generating again", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const node = { id: "undo-output", type: "image", title: "output", position: { x: 12, y: 24 }, width: 200, height: 100, metadata: { generationId: randomUUID(), status: "loading" } };
    let project = await canvasOutput(node, imageChannel, "gpt-image-2", "undo result");
    const entityId = project.nodes[0].entityId;
    const accepted = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "gpt-image-2", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
    const taskId = (await accepted.json()).canvasTaskId;
    project = (await (await call(`/projects/${project.id}`)).json()).project;
    const sourceOperationId = randomUUID();
    const edit = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: sourceOperationId, baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "edit_project", graphEdits: [{ type: "delete_node", id: node.id }] } });
    assert.equal(edit.status, 200);
    project = (await edit.json()).project;
    await executeMediaTask(taskId);
    assert.deepEqual((await (await call(`/projects/${project.id}`)).json()).project.nodes, []);
    const calls = forwardedRequests.length;
    const undo = { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "restore_edit", sourceOperationId, direction: "undo" } };
    const restored = await call(`/projects/${project.id}/commands`, alice, "POST", undo);
    assert.equal(restored.status, 200);
    project = (await restored.json()).project;
    assert.equal(project.nodes[0].entityId, entityId);
    assert.equal(project.nodes[0].metadata.status, "success");
    assert.equal(project.nodes[0].metadata.generationTaskId, taskId);
    assert.deepEqual(project.nodes[0].position, node.position);
    assert.equal((await (await call(`/projects/${project.id}/commands`, alice, "POST", undo)).json()).project.contentRevision, project.contentRevision);
    const redo = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "restore_edit", sourceOperationId, direction: "redo" } });
    assert.equal(redo.status, 200);
    assert.deepEqual((await redo.json()).project.nodes, []);
    assert.equal(forwardedRequests.length, calls);
});
test("undo rejects a later edit of the same node", async () => {
    let project = await canvasOutput({ id: "undo-conflict", type: "text", title: "original", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: "text" } }, imageChannel, "gpt-image-2", "text");
    const sourceOperationId = randomUUID();
    for (const [index, title] of ["first edit", "second edit"].entries()) {
        const edited = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: index ? randomUUID() : sourceOperationId, baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "edit_project", graphEdits: [{ type: "put_node", node: { ...project.nodes[0], title } }] } });
        assert.equal(edited.status, 200); project = (await edited.json()).project;
    }
    const result = await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "restore_edit", sourceOperationId, direction: "undo" } });
    assert.equal(result.status, 409);
    assert.equal((await (await call(`/projects/${project.id}`)).json()).project.nodes[0].title, "second edit");
});
test("recovering a saved upstream image response does not call the model again", async () => {
    const { executeMediaTask } = await import("./generation-executor.js");
    const node = { id: "recover-output", type: "image", title: "output", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { generationId: randomUUID(), status: "loading" } };
    const project = await canvasOutput(node, imageChannel, "gpt-image-2", "recover saved image");
    const response = await call(`/ai/${imageChannel}/v1/images/generations`, alice, "POST", { model: "gpt-image-2", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
    const taskId = (await response.json()).canvasTaskId;
    await db.query("UPDATE generation_tasks SET status='unknown',upstream_result=$2,error='MEDIA_DOWNLOAD_FAILED' WHERE id=$1", [taskId, JSON.stringify({ data: [{ url: "https://tokenone.test/banana-result.jpg" }] })]);
    await finishCanvasTask(taskId);
    assert.equal((await call(`/tasks/${taskId}/resume-result`, bob, "POST", {})).status, 409);
    assert.equal((await call(`/tasks/${taskId}/resume-result`, alice, "POST", {})).status, 202);
    const before = forwardedRequests.length;
    await executeMediaTask(taskId);
    assert.equal(forwardedRequests.length, before);
    const saved = (await (await call(`/projects/${project.id}`)).json()).project;
    assert.equal(saved.nodes[0].metadata.status, "success");
    assert.equal((await db.query("SELECT upstream_result FROM generation_tasks WHERE id=$1", [taskId])).rows[0].upstream_result, null);
});
test("workbench conversations and director scenes survive reload and stay scoped to the project owner", async () => {
    const key = `file:${randomUUID()}`;
    const path = `/files/media_files/${encodeURIComponent(key)}`;
    const uploaded = await realFetch(`${base}/api${path}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "application/octet-stream" }, body: "model" });
    assert.equal(uploaded.status, 200);
    const directorScene = { project: { assets: [{ url: "model" }], cameras: [], objects: [] }, keys: ["model"], files: [{ key: "model", storageKey: key }] };
    const node = { id: "stage", type: "director-desk:studio", title: "导演台", position: { x: 0, y: 0 }, width: 320, height: 180, metadata: { directorScene } };
    const graph = { title: "创作", nodes: [node], connections: [], backgroundMode: "lines", showImageInfo: false, viewport: { x: 0, y: 0, k: 1 } };
    const archive = { app: "infinite-canvas", version: 4, exportedAt: new Date().toISOString(), projects: [{ project: graph, files: [{ storageKey: key, path: "model.bin", mimeType: "application/octet-stream", bytes: 5 }] }] };
    assert.equal((await call("/projects/archive/validate", alice, "POST", archive)).status, 200);
    assert.equal((await call("/projects", bob, "POST", graph)).status, 409);
    const { project } = await (await call("/projects", alice, "POST", { title: "新对话" })).json();
    const edit = { operationId: randomUUID(), baseRevision: project.contentRevision, command: { type: "edit_project", graphEdits: [{ type: "put_node", node }] } };
    assert.equal((await call(`/projects/${project.id}/commands`, alice, "POST", edit)).status, 200);
    const reopened = await (await call(`/projects/${project.id}`)).json();
    assert.deepEqual(reopened.project.nodes[0].metadata.directorScene, directorScene);
    const threadId = randomUUID();
    await db.query("INSERT INTO agent_threads(id,user_id,project_id,title) VALUES($1,$2,$3,'创作对话')", [threadId, alice, project.id]);
    const history = async (user: string) => (await (await call("/agent/threads", user)).json()).threads.find((thread: { id: string }) => thread.id === threadId);
    assert.deepEqual(await history(alice), { id: threadId, projectId: project.id, title: "创作对话", activeRunId: null });
    assert.equal(await history(bob), undefined);
    assert.equal((await call(`/projects/${project.id}`, alice, "DELETE")).status, 204);
    assert.equal(await history(alice), undefined);
});

test("archive validation rejects missing media, temporary URLs and dangling graph references", async () => {
    const project = { title: "import", nodes: [] as any[], connections: [] as any[], viewport: { x: 0, y: 0, k: 1 }, backgroundMode: "lines", showImageInfo: false };
    const archive = { app: "infinite-canvas", version: 4, exportedAt: "test", projects: [{ project, files: [] }] };
    assert.equal((await call("/projects/archive/validate", alice, "POST", archive)).status, 200);
    assert.equal((await call("/projects/archive/validate", alice, "POST", { ...archive, version: 3 })).status, 400);
    project.nodes = [{ id: "media", type: "image", title: "media", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { storageKey: "image:missing", content: "/api/files/image_files/image%3Amissing" } }];
    assert.equal((await call("/projects/archive/validate", alice, "POST", archive)).status, 400);
    project.nodes[0].metadata = { references: ["https://example.test/public/media/id?signature=secret"] };
    assert.equal((await call("/projects/archive/validate", alice, "POST", archive)).status, 400);
    project.nodes[0].metadata = {};
    project.connections = [{ id: "edge", fromNodeId: "media", toNodeId: "missing" }];
    assert.equal((await call("/projects/archive/validate", alice, "POST", archive)).status, 400);
});
test("server cleanup preserves another project reference and export streams one owned ZIP", async () => {
    const key = `image:${randomUUID()}`, url = `/api/files/image_files/${key}`;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6swAAAABJRU5ErkJggg==", "base64");
    await realFetch(`${base}${url}`, {method: "PUT", headers: {...headers(alice), "Content-Type": "image/png"}, body: png});
    const info = await (await call("/files/info", alice, "POST", {url})).json();
    const asset = (await (await call("/assets", alice, "POST", {kind: "image", title: "zip image", coverUrl: url, tags: [], data: {...info, dataUrl: url, url: undefined}})).json()).asset;
    assert.ok(asset?.id);
    const project = (await (await call("/projects", alice, "POST", {title: "keep image", nodes: [{ id: "keep-image", type: "image", title: "keep image", position: { x: 0, y: 0 }, width: 100, height: 100, metadata: { content: url, storageKey: key } }]})).json()).project;
    const response = await call("/assets/export"); assert.equal(response.status, 200);
    const archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder().decode(archive["assets.json"]));
    const file = manifest.files.find((f: any) => f.storageKey === key);
    assert.deepEqual(Buffer.from(archive[file.path]), png);
    assert.ok(!JSON.stringify(manifest).includes("diskId"));
    assert.deepEqual(JSON.parse(new TextDecoder().decode(unzipSync(new Uint8Array(await (await call("/assets/export", bob)).arrayBuffer()))["assets.json"])).assets, []);
    await call(`/assets/${asset.id}`, alice, "DELETE");
    const coverAsset = (await (await call("/assets", alice, "POST", {kind: "text", title: "cover only", coverUrl: url, tags: [], data: {content: "text"}})).json()).asset;
    const coverZip = unzipSync(new Uint8Array(await (await call("/assets/export")).arrayBuffer()));
    const coverManifest = JSON.parse(new TextDecoder().decode(coverZip["assets.json"]));
    assert.ok(coverManifest.files.some((f: any) => f.storageKey === key));
    await call(`/assets/${coverAsset.id}`, alice, "DELETE");
    await call("/files/cleanup", alice, "POST", {}); assert.equal((await realFetch(`${base}${url}`, {headers: headers(alice)})).status, 200);
    await call(`/projects/${project.id}`, alice, "DELETE");
    assert.equal((await realFetch(`${base}${url}`, {headers: headers(alice)})).status, 404);
});
test("shared prompt cache fetches each URL once and retains account preferences", async t => {
    const url = "https://raw.githubusercontent.com/test/prompts.json";
    for (const user of [alice, bob]) {
        const state = await (await call("/prompt-sources", user)).json();
        for (const source of state.sources) await call(`/prompt-sources/${source.id}`, user, "PATCH", {enabled: false});
    }
    const add = async (user: string, name: string, sourceUrl = url) => (await (await call("/prompt-sources", user, "POST", {name, url: sourceUrl, homepage: "", enabled: true})).json()).sources.find((s: any) => s.name === name);
    const source = await add(alice, "Alice source"), other = await add(bob, "Bob source");
    assert.notEqual(source.id, other.id);
    await t.test("concurrent readers share raw JSON but receive their own source IDs and labels", async () => {
        const before = promptFetches;
        const [first, second] = await Promise.all([call(`/prompts?sourceId=${source.id}&pageSize=10`), call(`/prompts?sourceId=${other.id}&pageSize=10`, bob)]).then(rs => Promise.all(rs.map(r => r.json())));
        assert.equal(first.total, 25); assert.equal(first.items.length, 10); assert.equal(promptFetches, before + 1);
        assert.equal(first.items[0].sourceId, source.id); assert.equal(first.items[0].category, "Alice source");
        assert.equal(second.items[0].sourceId, other.id); assert.equal(second.items[0].category, "Bob source");
        assert.equal(first.items[0].coverUrl, "https://images.invalid/cover.jpg");
        assert.equal((await db.query("SELECT count(*) FROM prompt_source_caches WHERE source_url=$1", [url])).rows[0].count, "1");
        const page2 = await (await call(`/prompts?sourceId=${source.id}&pageSize=10&page=2`)).json();
        assert.notEqual(first.items[0].id, page2.items[0].id);
        assert.equal((await (await call(`/prompts?sourceId=${source.id}&keyword=draw%2024`)).json()).total, 1);
        assert.equal(promptFetches, before + 1);
    });
    await t.test("statuses and source mutations remain account scoped", async () => {
        const status = await (await call("/prompt-source-statuses", bob)).json();
        assert.equal(status[other.id].count, 25); assert.equal(status[source.id], undefined);
        await call(`/prompt-sources/${other.id}`, bob, "PATCH", {enabled: false, name: "Bob renamed"});
        assert.equal((await (await call("/prompts", bob)).json()).total, 0);
        assert.equal((await (await call(`/prompts?sourceId=${source.id}`)).json()).total, 25);
        await call(`/prompt-sources/${other.id}`, bob, "PATCH", {enabled: true});
    });
    const { refreshDuePromptSources } = await import("./prompts.js");
    await t.test("one scheduled refresh per URL and failures retain last successful content", async () => {
        await db.query("UPDATE prompt_source_caches SET last_attempt_at=now()-interval '1 hour' WHERE source_url=$1", [url]);
        const before = promptFetches;
        await Promise.all([refreshDuePromptSources(), refreshDuePromptSources()]); assert.equal(promptFetches, before + 1);
        await refreshDuePromptSources(); assert.equal(promptFetches, before + 1);
        promptFails = true;
        try {
            await db.query("UPDATE prompt_source_caches SET last_attempt_at=now()-interval '1 hour' WHERE source_url=$1", [url]);
            await refreshDuePromptSources(); assert.equal(promptFetches, before + 2);
            await refreshDuePromptSources(); assert.equal(promptFetches, before + 2);
            assert.equal((await (await call(`/prompts?sourceId=${other.id}`, bob)).json()).total, 25);
            const status = await (await call("/prompt-source-statuses", alice)).json();
            assert.equal(status[source.id].lastError, "PROMPT_SOURCE_FETCH_FAILED"); assert.ok(status[source.id].lastSuccessAt);
        } finally { promptFails = false; }
        const result = await (await call("/prompt-sources/refresh", alice, "POST", {sourceId: source.id})).json();
        assert.equal(result.successCount, 1);
        assert.equal((await (await call("/prompt-source-statuses", bob)).json())[other.id].lastError, "");
    });
    await t.test("URL changes never show stale contents or delete another user's cache", async () => {
        const before = promptFetches;
        const changed = "https://raw.githubusercontent.com/test/other-prompts.json";
        await call(`/prompt-sources/${source.id}`, alice, "PATCH", {url: changed});
        assert.equal((await (await call("/prompt-source-statuses")).json())[source.id], undefined);
        assert.equal((await (await call(`/prompts?sourceId=${source.id}`)).json()).total, 25);
        assert.equal(promptFetches, before + 1);
        await call(`/prompt-sources/${source.id}`, alice, "DELETE");
        assert.equal((await (await call(`/prompts?sourceId=${source.id}`)).json()).total, 0);
        assert.equal((await (await call(`/prompts?sourceId=${other.id}`, bob)).json()).total, 25);
        await db.query("UPDATE prompt_source_caches SET last_attempt_at=now()-interval '1 hour' WHERE source_url=$1", [changed]);
        await refreshDuePromptSources(); assert.equal(promptFetches, before + 1, "unused custom sources stop refreshing");
    });
    await t.test("failed first fetch waits until the next scheduled retry", async () => {
        await db.query("DELETE FROM prompt_source_caches WHERE source_url=$1", [url]);
        const before = promptFetches; promptFails = true;
        try {
            assert.equal((await (await call(`/prompts?sourceId=${other.id}`, bob)).json()).total, 0);
            await call(`/prompts?sourceId=${other.id}`, bob); assert.equal(promptFetches, before + 1);
        } finally { promptFails = false; }
        await db.query("UPDATE prompt_source_caches SET last_attempt_at=now()-interval '1 hour' WHERE source_url=$1", [url]);
        await refreshDuePromptSources(); assert.equal(promptFetches, before + 2);
        assert.equal((await (await call(`/prompts?sourceId=${other.id}`, bob)).json()).total, 25);
    });
    await t.test("independent API processes share first fetch and scheduled refresh", async () => {
        await db.query("DELETE FROM prompt_source_caches WHERE source_url=$1", [url]);
        const probe = async (mode: string) => {
            const children = [0, 1].map(() => spawn(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", `
                const {searchPrompts,refreshDuePromptSources}=await import('./src/prompts.ts');
                const {db}=await import('./src/db.ts');let fetches=0;
                globalThis.fetch=async()=>{fetches++;await new Promise(resolve=>setTimeout(resolve,100));return Response.json([{title:'shared',prompt:'raw content'}]);};
                process.send({ready:true});
                process.once('message',async()=>{try{const result=process.env.PROMPT_PROBE_MODE==='due'?await refreshDuePromptSources():await searchPrompts(process.env.PROMPT_PROBE_USER,{});process.send({fetches,result});}catch(error){process.send({error:String(error)});process.exitCode=1;}finally{await db.end();process.disconnect();}});
            `], {stdio: ["ignore", "ignore", "pipe", "ipc"], env: {...process.env, PROMPT_PROBE_MODE: mode, PROMPT_PROBE_USER: bob}}));
            const messages: any[] = [];
            const done = children.map(child => new Promise<void>((resolve, reject) => {
                let stderr = "";child.stderr!.on("data", chunk => stderr += chunk);
                child.on("message", (value: any) => { if (value.ready) { messages.push(value); if (messages.filter(item => item.ready).length === 2) children.forEach(item => item.send("go")); } else { assert.equal(value.error, undefined); messages.push(value); } });
                child.once("error", reject);child.once("exit", code => code === 0 ? resolve() : reject(new Error(stderr || `probe exited ${code}`)));
            }));
            try { await Promise.all(done); } finally { children.forEach(child => { if (child.exitCode === null) child.kill(); }); }
            assert.equal(messages.reduce((sum, item) => sum + (item.fetches || 0), 0), 1);
            if (mode === "read") for (const message of messages.filter(item => item.result)) { assert.equal(message.result.total, 1);assert.equal(message.result.items[0].id, `${other.id}-0001`); }
        };
        await probe("read");
        await db.query("UPDATE prompt_source_caches SET last_attempt_at=now()-interval '1 hour' WHERE source_url=$1", [url]);
        await probe("due");
    });
    await t.test("individual scheduling endpoint is removed", async () => {
        assert.equal((await call("/prompt-schedule", alice, "PATCH", {intervalMinutes: 0})).status, 404);
        assert.equal((await (await call("/prompt-sources")).json()).schedule, undefined);
    });
});
test("plugin records and works filtering use server mutations and pagination", async () => {
    const record = {id: "test-plugin", name: "test", version: "1", url: "https://example.test/plugin.js", source: "export default {}", enabled: true};
    assert.equal((await call("/plugins", alice, "POST", record)).status, 403);
    assert.equal((await call(`/plugins/${record.id}`, alice, "PATCH", {enabled: true})).status, 403);
    assert.deepEqual((await (await call("/plugins", bob)).json()).plugins, []);
    const response = await (await call("/works?view=tasks&status=failed&pageSize=1")).json();
    assert.ok(response.works.length <= 1); assert.ok(response.works.every((w: any) => w.task.status === "failed"));
    assert.ok(response.total > 1);
    const next = await (await call("/works?view=tasks&status=failed&pageSize=1&page=2")).json();
    assert.notEqual(response.works[0].id, next.works[0].id);
});

test("admin task endpoints reject ordinary users and support user lookup", async () => {
    for (const path of ["/admin/users", "/admin/tasks", "/admin/tasks/stats", `/admin/tasks/${randomUUID()}`, `/admin/users/${alice}/files/image_files/image:missing`]) {
        assert.equal((await call(path)).status, 403);
        assert.equal((await realFetch(`${base}/api${path}`)).status, 401);
    }
    for (const keyword of [alice, `${alice}@example.test`]) {
        const result = await (await call(`/admin/users?keyword=${encodeURIComponent(keyword)}`, admin)).json();
        assert.equal(result.total, 1); assert.equal(result.users[0].id, alice);
        assert.ok(!("subject" in result.users[0]));
    }
    const first = await (await call("/admin/users?pageSize=1", admin)).json();
    const second = await (await call("/admin/users?pageSize=1&page=2", admin)).json();
    assert.equal(first.users.length, 1); assert.notEqual(first.users[0].id, second.users[0].id);
    assert.equal((await call(`/admin/tasks/${randomUUID()}`, admin)).status, 404);
    assert.equal((await call("/admin/tasks?from=2030-01-02T00:00:00Z&to=2030-01-01T00:00:00Z", admin)).status, 400);
});
test("admin task filtering paginates hidden records and returns only display fields", async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()], channel = randomUUID();
    for (const [index, id] of ids.entries()) {
        await db.query(`INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,request,result,error,upstream_id,canvas_generation_id,hidden_from_works,hidden_from_history,created_at)
            VALUES($1,$2,$3,'test','fixture',$4,'test',$5,'test',$6,$7,$8,$9,$10,$11,$11,$12)`,
            [id, index === 2 ? bob : alice, channel, index === 2 ? "video" : "image", index === 1 ? "failed" : "succeeded",
                JSON.stringify({ prompt: "完整提示词".repeat(50), user_prompt: "用户提示词", size: "1024x1024", n: 2, api_key: "sk-private", canvas_submission: { secret: "private" } }),
                JSON.stringify({ data: [{ url: "/api/files/image_files/image:missing" }] }), index === 1 ? "TOKENONE_GENERATION_FAILED" : null,
                `admin-fixture-${id}`, index === 1 ? randomUUID() : null, true, `2030-01-01T00:00:0${index}Z`]);
    }
    const filter = `/admin/tasks?userId=${alice}&from=2030-01-01T00:00:00Z&to=2030-01-02T00:00:00Z&pageSize=1`;
    const first = await (await call(filter, admin)).json(), second = await (await call(`${filter}&page=2`, admin)).json();
    assert.equal(first.total, 2); assert.equal(first.tasks.length, 1); assert.notEqual(first.tasks[0].id, second.tasks[0].id);
    assert.ok(first.tasks.every((task: any) => task.user.id === alice));
    assert.equal(first.tasks[0].hiddenFromWorks, true); assert.equal(first.tasks[0].hiddenFromHistory, true);
    assert.ok(!("request" in first.tasks[0])); assert.ok(!("result" in first.tasks[0]));
    const failed = await (await call(`${filter}&status=failed&capability=image`, admin)).json();
    assert.equal(failed.total, 1); assert.equal(failed.tasks[0].source, "canvas");
    const video = await (await call("/admin/tasks?capability=video&from=2030-01-01T00:00:00Z&to=2030-01-02T00:00:00Z", admin)).json();
    assert.equal(video.total, 1); assert.equal(video.tasks[0].user.id, bob);
    for (const taskId of [ids[1], `admin-fixture-${ids[1]}`]) assert.equal((await (await call(`/admin/tasks?taskId=${taskId}`, admin)).json()).tasks[0].id, ids[1]);
    const detail = await (await call(`/admin/tasks/${ids[1]}`, admin)).json();
    assert.equal(detail.task.prompt, "用户提示词"); assert.equal(detail.task.sentPrompt, "完整提示词".repeat(50));
    assert.equal(detail.task.error, "TOKENONE_GENERATION_FAILED"); assert.ok(detail.task.errorMessage);
    assert.equal(detail.task.results.length, 1); assert.equal(detail.task.results[0].url, undefined);
    assert.ok(detail.task.settings.some((item: any) => item.key === "n"));
    assert.ok(!JSON.stringify(detail).includes("sk-private")); assert.ok(!JSON.stringify(detail).includes("canvas_submission"));
    await db.query("UPDATE generation_tasks SET error='TOKENONE_HTTP_400',upstream_error=$2 WHERE id=$1", [ids[1], JSON.stringify({ status: 400, code: "InvalidSize", message: "width must be 512" })]);
    const diagnostic = (await (await call(`/admin/tasks/${ids[1]}`, admin)).json()).task;
    assert.equal(diagnostic.error, "InvalidSize"); assert.equal(diagnostic.errorMessage, "width must be 512");
    assert.equal((await call(`/admin/tasks/${ids[1]}`, alice)).status, 403);
    const publicTask = await (await call(`/tasks/${ids[1]}`, alice)).json();
    assert.ok(!("upstream_error" in publicTask)); assert.match(publicTask.error_message, /InvalidSize.*width must be 512/);
    await db.query("UPDATE generation_tasks SET upstream_error=NULL WHERE id=$1", [ids[1]]);
    const missing = (await (await call(`/admin/tasks/${ids[1]}`, admin)).json()).task;
    assert.match(missing.errorMessage, /未保存上游错误详情/);
    await db.query("UPDATE generation_tasks SET status='failed',error=NULL,result=$2 WHERE id=$1", [ids[2], JSON.stringify({ status: "failed", error: { message: "provider-private-details" } })]);
    const failedVideo = (await (await call(`/admin/tasks/${ids[2]}`, admin)).json()).task;
    assert.equal(failedVideo.error, "TOKENONE_GENERATION_FAILED"); assert.ok(failedVideo.errorMessage);
    assert.ok(!JSON.stringify(failedVideo).includes("provider-private-details"));
    assert.equal((await call("/admin/tasks?capability=text", admin)).status, 400);
});
test("admin media uses the task owner for previews, multi-image results and video", async () => {
    const key = `image:${randomUUID()}`, bobKey = `image:${randomUUID()}`, videoKey = `file:${randomUUID()}`;
    const url = `/api/files/image_files/${key}`, bobUrl = `/api/files/image_files/${bobKey}`, videoUrl = `/api/files/media_files/${videoKey}`;
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6swAAAABJRU5ErkJggg==", "base64");
    for (const [owner, path, bytes, mime] of [[alice, url, jpegBytes, "image/jpeg"], [bob, url, png, "image/png"], [bob, bobUrl, png, "image/png"], [alice, videoUrl, videoBytes, "video/mp4"]] as const) {
        const response = await realFetch(`${base}${path}`, { method: "PUT", headers: { ...headers(owner), "Content-Type": mime }, body: bytes });
        assert.equal(response.status, 200);
    }
    const imageTask = randomUUID(), videoTask = randomUUID();
    for (const [id, capability, request, result] of [
        [imageTask, "image", { image_references: [url, bobUrl], reference_videos: [{ url: videoUrl }] }, { data: [{ url }, { url: bobUrl }, { url: "/api/files/image_files/image:missing" }] }],
        [videoTask, "video", { content: [{ type: "image_url", image_url: { url } }] }, { file: { url: videoUrl } }],
    ] as const) await db.query(`INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,request,result)
        VALUES($1,$2,$3,'test','fixture',$4,'test','succeeded','test',$5,$6)`, [id, alice, randomUUID(), capability, JSON.stringify(request), JSON.stringify(result)]);
    const image = (await (await call(`/admin/tasks/${imageTask}`, admin)).json()).task;
    assert.equal(image.results.length, 3); assert.equal(image.results[1].url, undefined); assert.equal(image.results[2].url, undefined);
    assert.equal(image.references.length, 3); assert.equal(image.references[1].url, undefined);
    const original = await realFetch(`${base}${image.results[0].url}`, { headers: headers(admin) });
    assert.equal(original.status, 200); assert.deepEqual(new Uint8Array(await original.arrayBuffer()), jpegBytes);
    const preview = await realFetch(`${base}${image.results[0].previewUrl}`, { headers: headers(admin) });
    assert.equal(preview.status, 200); assert.equal(preview.headers.get("content-type"), "image/webp");
    assert.equal((await realFetch(`${base}${image.results[0].url}`, { headers: headers(bob) })).status, 403);
    assert.equal((await call(`/admin/users/${alice}/files/image_files/${bobKey}`, admin)).status, 404);
    assert.equal((await realFetch(`${base}${url}`, { headers: headers(admin) })).status, 404);
    const video = (await (await call(`/admin/tasks/${videoTask}`, admin)).json()).task;
    assert.equal(video.results[0].kind, "video");
    const playback = await realFetch(`${base}${video.results[0].url}`, { headers: { ...headers(admin), Range: "bytes=0-7" } });
    assert.equal(playback.status, 206); assert.equal((await playback.arrayBuffer()).byteLength, 8);
});


async function enableH3() {
    const response = await call("/admin/channels/video", admin, "PUT", { models: ["MiniMax-H3", "wan3.0-video", "seedance-test"], default_model: "MiniMax-H3", enabled: true, video_types: { "MiniMax-H3": "tokenone", "wan3.0-video": "tokenone", "seedance-test": "seedance" }, video_presets: { "MiniMax-H3": "MiniMax-H3", "wan3.0-video": "wan3-standard", "seedance-test": "doubao-seedance-2-0-260128" } });
    assert.equal(response.status, 200);
}

test("H3 configuration, strict request fields and reference counts are enforced before upstream calls", async () => {
    await enableH3();
    const invalidModel = await call("/admin/channels/video", admin, "PUT", { models: ["MiniMax-H3-768p"], default_model: "MiniMax-H3-768p", enabled: true, video_types: { "MiniMax-H3-768p": "tokenone" }, video_presets: { "MiniMax-H3-768p": "MiniMax-H3-768p" } });
    assert.equal(invalidModel.status, 400);
    const body = { model: "MiniMax-H3", prompt: "镜头推进", duration: 4, resolution: "768P", ratio: "16:9" };
    const media = (types: string[]) => ({ input: { media: types.map((type) => ({ type, url: "https://example.test/ref" })) } });
    const before = forwardedRequests.length;
    assert.equal((await call(`/ai/${videoChannel}/v1/contents/generations/tasks`, alice, "POST", body)).status, 403);
    for (const invalid of [
        { ...body, duration: 3 }, { ...body, duration: 31 }, { ...body, duration: 16, resolution: "2K" }, { ...body, duration: -1 },
        { ...body, resolution: "720P" }, { ...body, watermark: false }, { ...body, content: [] },
        { ...body, generation_mode: "frames" }, { ...body, metadata: media(["last_frame"]) },
        { ...body, metadata: media(Array(10).fill("reference_image")) },
        { ...body, metadata: media(Array(4).fill("reference_video")) },
        { ...body, metadata: media(Array(4).fill("reference_audio")) },
        { ...body, metadata: media(["first_frame", "reference_video"]) },
        { ...body, metadata: media(["first_frame", "reference_audio"]) },
    ]) assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", invalid)).status, 400);
    assert.equal(forwardedRequests.length, before);
    for (const count of [5, 6, 9]) {
        videoCreateResponse = { id: `task-h3-images-${count}`, status: "queued" };
        const request = { ...body, metadata: media(Array(count).fill("reference_image")) };
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", request)).status, 200);
        assert.equal(forwardedRequests.at(-1)!.body.metadata.input.media.length, count);
    }
});

test("H3 multimodal files remain owner scoped; history and download recovery retain the original task", async () => {
    await enableH3();
    const previousOrigin = env.APP_ORIGIN;
    try {
        env.APP_ORIGIN = "https://creativeone.test";
        const image = `/api/files/image_files/image:${randomUUID()}`, video = `/api/files/media_files/file:${randomUUID()}`, audio = `/api/files/media_files/file:${randomUUID()}`;
        for (const [url, bytes, mime] of [[image, jpegBytes, "image/jpeg"], [video, videoBytes, "video/mp4"], [audio, new Uint8Array([1, 2, 3]), "audio/mpeg"]] as const) assert.equal((await realFetch(`${base}${url}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": mime }, body: bytes })).status, 200);
        const items = [{ type: "reference_image", url: image }, { type: "reference_video", url: video }, { type: "reference_audio", url: audio }];
        const body = { model: "MiniMax-H3", prompt: "参考主体、动作与音乐", duration: 15, resolution: "2K", ratio: "21:9", metadata: { input: { media: items } } };
        const before = forwardedRequests.length;
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, bob, "POST", body)).status, 404);
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { ...body, metadata: { input: { media: [{ type: "reference_image", url: video }] } } })).status, 400);
        assert.equal(forwardedRequests.length, before);
        videoCreateResponse = { id: "task-h3-recovery", status: "queued" };
        const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", body);
        assert.equal(created.status, 200);
        const taskId = created.headers.get("X-Generation-Task-Id")!;
        const sent = forwardedRequests.at(-1)!.body;
        assert.equal(sent.resolution, "2K");
        assert.equal(sent.generation_mode, undefined);
        assert.deepEqual(sent.metadata.input.media.map((item: any) => item.type), items.map((item) => item.type));
        for (const item of sent.metadata.input.media) assert.match(item.url, /^https:\/\/creativeone.test\/api\/public\/media\//);
        const snapshot = (await db.query("SELECT request FROM generation_tasks WHERE id=$1", [taskId])).rows[0].request;
        assert.deepEqual(snapshot.metadata.input.media, items);
        assert.equal((await call(`/ai/${videoChannel}/v1/videos/task-h3-recovery`, bob)).status, 404);
        videoQueryResponse = { status: "completed" };
        videoDownloadFails = true;
        await processVideoTask(taskId);
        assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [taskId])).rows[0].status, "unknown");
        videoDownloadFails = false;
        assert.equal((await call(`/ai/${videoChannel}/v1/videos/task-h3-recovery/resume`, alice, "POST", {})).status, 200);
        await processVideoTask(taskId);
        const completed = await (await call(`/ai/${videoChannel}/v1/videos/task-h3-recovery`)).json();
        assert.equal(completed.status, "completed");
        assert.ok(completed.file.storageKey);
        assert.equal(forwardedRequests.slice(before).filter((item) => item.url === "https://tokenone.test/v1/videos").length, 1);
        const history = await (await call("/history/video?upstreamId=task-h3-recovery")).json();
        assert.equal(history.logs[0].config.vquality, "2k");
        assert.equal(history.logs[0].config.videoMode, "reference");
        assert.equal(history.logs[0].task.path, "videos");
        assert.equal(history.logs[0].referenceVideos[0].url, video);
        assert.equal(history.logs[0].referenceAudios[0].url, audio);
    } finally { env.APP_ORIGIN = previousOrigin; videoDownloadFails = false; }
});

test("H3 canvas uses saved parameters, publishes the public task path and stops failed tasks", async () => {
    await enableH3();
    const { executeMediaTask } = await import("./generation-executor.js");
    const node = { id: "h3-output", type: "video", title: "H3", position: { x: 0, y: 0 }, width: 240, height: 135, metadata: { generationId: randomUUID(), status: "loading" } as Record<string, any> };
    const project = await canvasOutput(node, videoChannel, "MiniMax-H3", "H3 权威提示词");
    Object.assign(node.metadata, { vquality: "2k", seconds: "15", videoSize: "21:9", videoMode: "reference" });
    assert.equal((await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "put_node", node }] } })).status, 200);
    const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "MiniMax-H3", prompt: "ignored", duration: 4, resolution: "768P", ratio: "adaptive", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
    assert.equal(created.status, 202);
    const taskId = (await created.json()).canvasTaskId;
    videoCreateResponse = { id: "task-h3-canvas", status: "queued" };
    await executeMediaTask(taskId);
    assert.deepEqual(forwardedRequests.at(-1)!.body, { model: "MiniMax-H3", prompt: "H3 权威提示词", duration: 15, resolution: "2K", ratio: "21:9" });
    videoQueryResponse = { status: "failed", error: { message: "H3 generation failed" } };
    await processVideoTask(taskId);
    const failedQueries = forwardedRequests.length;
    await processVideoTask(taskId);
    assert.equal(forwardedRequests.length, failedQueries);
    const saved = (await (await call(`/projects/${project.id}`)).json()).project.nodes.find((item: any) => item.id === node.id);
    assert.equal(saved.metadata.status, "error");
    assert.equal(saved.metadata.videoTaskPath, "videos");
    assert.equal(saved.metadata.videoTaskId, "task-h3-canvas");
});


async function enableVeo() {
    const { veoModels } = await import("../../shared/video-models.js");
    const response = await call("/admin/channels/video", admin, "PUT", { models: veoModels, default_model: veoModels[0], enabled: true, video_types: Object.fromEntries(veoModels.map((model) => [model, "tokenone"])), video_presets: Object.fromEntries(veoModels.map(model => [model, model])) });
    assert.equal(response.status, 200);
    videoChannel = (await response.json()).channel.id;
}

test("Veo / Omni model configuration and strict fields are checked before contacting upstream", async () => {
    await enableVeo();
    assert.equal((await call("/admin/channels/video", admin, "PUT", { models: ["omni-flash"], default_model: "omni-flash", enabled: true, video_types: { "omni-flash": "tokenone" }, video_presets: { "omni-flash": "omni-flash" } })).status, 400);
    const body = { model: "veo-3.1", prompt: "海边", resolution: "720P", ratio: "16:9" };
    const before = forwardedRequests.length;
    assert.equal((await call(`/ai/${videoChannel}/v1/contents/generations/tasks`, alice, "POST", body)).status, 403);
    for (const invalid of [{ ...body, seconds: 8 }, { ...body, duration: 8 }, { ...body, resolution: "1080P" }, { ...body, size: "1920x1080" }, { ...body, generation_mode: "reference", reference_images: ["https://example.com/a"] }, { ...body, generation_mode: "first_frame", reference_images: ["data:image/png;base64,YQ=="] }]) assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", invalid)).status, 400);
    assert.equal(forwardedRequests.length, before);
});

test("Veo forwards documented fields unchanged including omitted mode defaults", async () => {
    await enableVeo();
    for (const body of [
        { model: "veo-3.1-fast", prompt: "海边", resolution: "720P", ratio: "16:9" },
        { model: "veo-3.1-fast", prompt: "海边", resolution: "720P", ratio: "16:9", metadata: { input: { media: ["https://example.com/a.jpg", "https://example.com/b.jpg", "https://example.com/c.jpg"].map(url => ({ type: "reference_image", url })) } } },
    ]) {
        const response = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", body);
        assert.equal(response.status, 200);
        assert.deepEqual(forwardedRequests.at(-1)!.body, body);
    }
});

test("Veo / Omni signs owned images, preserves history and resumes authenticated content saving without regeneration", async () => {
    await enableVeo();
    const previousOrigin = env.APP_ORIGIN;
    try {
        env.APP_ORIGIN = "https://creativeone.test";
        const image = `/api/files/image_files/image:${randomUUID()}`, video = `/api/files/media_files/file:${randomUUID()}`;
        for (const [url, bytes, mime] of [[image, jpegBytes, "image/jpeg"], [video, videoBytes, "video/mp4"]] as const) assert.equal((await realFetch(`${base}${url}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": mime }, body: bytes })).status, 200);
        const body = { model: "omni-flash-video", prompt: "参考主体", resolution: "720P", ratio: "9:16", metadata: { input: { media: [{ type: "reference_image", url: image }] } } };
        const before = forwardedRequests.length;
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, bob, "POST", body)).status, 404);
        assert.equal((await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { ...body, metadata: { input: { media: [{ type: "reference_image", url: video }] } } })).status, 400);
        assert.equal(forwardedRequests.length, before);
        videoCreateResponse = { id: "task-omni-recovery", status: "queued" };
        const created = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", body);
        assert.equal(created.status, 200);
        const taskId = created.headers.get("X-Generation-Task-Id")!;
        const sent = forwardedRequests.at(-1)!.body;
        assert.deepEqual(Object.keys(sent).sort(), Object.keys(body).sort());
        assert.equal(sent.metadata.input.media[0].type, "reference_image");
        const signed = new URL(sent.metadata.input.media[0].url);
        assert.equal(signed.origin, env.APP_ORIGIN);
        assert.equal((await realFetch(`${base}${signed.pathname}${signed.search}`, { method: "HEAD" })).status, 200);
        assert.deepEqual((await db.query("SELECT request FROM generation_tasks WHERE id=$1", [taskId])).rows[0].request.metadata.input.media, [{ type: "reference_image", url: image }]);
        assert.equal((await call(`/ai/${videoChannel}/v1/videos/task-omni-recovery`, bob)).status, 404);
        videoQueryResponse = { status: "completed", content: { url: "https://example.com/output.mp4" } };
        videoDownloadFails = true;
        await processVideoTask(taskId);
        assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [taskId])).rows[0].status, "unknown");
        videoDownloadFails = false;
        assert.equal((await call(`/ai/${videoChannel}/v1/videos/task-omni-recovery/resume`, alice, "POST", {})).status, 200);
        await processVideoTask(taskId);
        const completed = await (await call(`/ai/${videoChannel}/v1/videos/task-omni-recovery`)).json();
        assert.equal(completed.status, "completed");
        assert.ok(completed.file.storageKey);
        assert.equal(forwardedRequests.slice(before).filter((item) => item.url === "https://tokenone.test/v1/videos").length, 1);
        const history = await (await call("/history/video?upstreamId=task-omni-recovery")).json();
        assert.equal(history.logs[0].config.vquality, "720");
        assert.equal(history.logs[0].config.videoSize, "9:16");
        assert.equal(history.logs[0].config.videoMode, "reference");
        assert.equal(history.logs[0].config.videoSeconds, "");
        assert.equal(history.logs[0].references[0].url, image);
    } finally { env.APP_ORIGIN = previousOrigin; videoDownloadFails = false; }
});

test("Veo canvas dispatches authoritative image references and parameters, then attaches the saved result", async () => {
    await enableVeo();
    const { executeMediaTask } = await import("./generation-executor.js");
    const previousOrigin = env.APP_ORIGIN;
    try {
        env.APP_ORIGIN = "https://creativeone.test";
        const image = `/api/files/image_files/image:${randomUUID()}`;
        assert.equal((await realFetch(`${base}${image}`, { method: "PUT", headers: { ...headers(alice), "Content-Type": "image/jpeg" }, body: jpegBytes })).status, 200);
        const node = { id: "veo-output", type: "video", title: "Veo", position: { x: 0, y: 0 }, width: 240, height: 135, metadata: { generationId: randomUUID(), status: "loading", references: [image] } as Record<string, any> };
        const project = await canvasOutput(node, videoChannel, "veo-3.1-1080p", "画布权威提示词");
        Object.assign(node.metadata, { vquality: "1080", seconds: "15", videoSize: "9:16", videoMode: "frames" });
        assert.equal((await call(`/projects/${project.id}/commands`, alice, "POST", { operationId: randomUUID(), baseRevision: project.contentRevision, baseGenerationRevision: project.generationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "put_node", node }] } })).status, 200);
        const response = await call(`/ai/${videoChannel}/v1/videos`, alice, "POST", { model: "veo-3.1-1080p", prompt: "ignored", resolution: "1080P", ratio: "16:9", canvas_context: { projectId: project.id, nodeId: node.id, generationId: node.metadata.generationId } });
        assert.equal(response.status, 202);
        const taskId = (await response.json()).canvasTaskId;
        videoCreateResponse = { id: "task-veo-canvas", status: "queued" };
        await executeMediaTask(taskId);
        const sent = forwardedRequests.at(-1)!.body;
        assert.deepEqual({ ...sent, metadata: undefined }, { model: "veo-3.1-1080p", prompt: "画布权威提示词", resolution: "1080P", ratio: "9:16", metadata: undefined });
        assert.equal(sent.metadata.input.media[0].type, "first_frame");
        assert.match(sent.metadata.input.media[0].url, /^https:\/\/creativeone.test\/api\/public\/media\//);
        videoQueryResponse = { status: "completed", content: { url: "https://example.com/output.mp4" } };
        await processVideoTask(taskId);
        const saved = (await (await call(`/projects/${project.id}`)).json()).project.nodes.find((item: any) => item.id === node.id);
        assert.equal(saved.metadata.status, "success");
        assert.equal(saved.metadata.videoTaskPath, "videos");
        assert.equal(saved.metadata.videoTaskId, "task-veo-canvas");
        assert.ok(saved.metadata.storageKey);
    } finally { env.APP_ORIGIN = previousOrigin; }
});

test("archived uploads deduplicate per owner and selected exports keep folders, text and original files",async()=>{
    const bytes=await sharp({create:{width:9,height:7,channels:3,background:"red"}}).png().toBuffer();
    const folder=async(title:string,parentId:string|null)=>{
        assert.equal((await call("/work-folders",alice,"POST",{action:"create",title,parentId})).status,200);
        return (await (await call("/work-folders")).json()).folders.find((f:any)=>f.title===title).id;
    };
    const parent=await folder("分镜",null),child=await folder("镜头",parent);
    const upload=(user:string,destination?:string)=>{
        const form=new FormData();
        form.append("file",new Blob([new Uint8Array(bytes)],{type:"image/png"}),"shot.png");
        form.append("source","视频截帧");form.append("title","原片.png");
        if(destination)form.append("folder",destination);
        const {"Content-Type":_,...auth}=headers(user);
        return realFetch(base+"/api/files/archive",{method:"POST",headers:auth,body:form});
    };
    assert.equal((await upload(bob,child)).status,404);
    const [a,b]=await Promise.all([upload(alice,child),upload(alice,child)]);
    assert.deepEqual([a.status,b.status].sort(),[200,201]);
    const one=await a.json(),two=await b.json();
    assert.equal(one.asset.id,two.asset.id);
    assert.equal(one.referenceId,two.referenceId);
    assert.equal(one.referenceId,(await db.query("SELECT disk_id FROM files WHERE user_id=$1 AND key=$2",[alice,one.asset.data.storageKey])).rows[0].disk_id);
    assert.equal(one.asset.data.width,9);
    assert.notEqual(one.reused,two.reused);
    const other=await (await upload(bob)).json();
    assert.notEqual(other.asset.id,one.asset.id);
    assert.notEqual(other.referenceId,one.referenceId);
    const text=(await (await call("/assets",alice,"POST",{title:"../剧本",kind:"text",data:{content:"清晨"},tags:[],coverUrl:""})).json()).asset;
    const works=["asset:"+one.asset.id,"asset:"+text.id];
    assert.equal((await call("/works/export",bob,"POST",{works})).status,404);
    const response=await call("/works/export",alice,"POST",{works:[...works,works[0]]});
    assert.equal(response.status,200);
    const files=unzipSync(new Uint8Array(await response.arrayBuffer()));
    assert.equal(Object.keys(files).length,2);
    assert.deepEqual(Buffer.from(files["分镜/镜头/原片.png"]),bytes);
    assert.equal(new TextDecoder().decode(files[".._剧本.txt"]),"清晨");
    for(const [user,id] of [[alice,one.asset.id],[bob,other.asset.id],[alice,text.id]])await call("/assets/"+id,user,"DELETE");
    for(const id of [child,parent])await call("/work-folders",alice,"POST",{action:"delete",id});
});

test("regeneration takes original cloud parameters, isolates sessions and deduplicates a repeated confirmation",async()=>{
    const sessionId=randomUUID(),turnId=randomUUID();
    const endpoint="/ai/"+imageChannel+"/v1/images/generations";
    const original={model:"gpt-image-2",prompt:"日落",size:"1024x1024",quality:"high",user_prompt:"再亮点"};
    const first=await call(endpoint,alice,"POST",{...original,creation_context:{sessionId,turnId,slot:0}});
    assert.equal(first.status,200);
    const regenerate_from=first.headers.get("x-generation-task-id");
    const creation_context={sessionId,turnId:randomUUID(),slot:0};
    const body={regenerate_from,creation_context};
    const prior=forwardedRequests.length;
    assert.equal((await call(endpoint,bob,"POST",body)).status,409);
    assert.equal((await call(endpoint,alice,"POST",{...body,creation_context:{...creation_context,sessionId:randomUUID()}})).status,409);
    assert.equal((await call(endpoint,alice,"POST",{...body,prompt:"别的"})).status,400);
    assert.equal((await call(endpoint,alice,"POST",body)).status,200);
    assert.equal((await call(endpoint,alice,"POST",body)).status,200);
    assert.equal(forwardedRequests.length,prior+1);
    assert.equal(forwardedRequests.at(-1)?.body?.regenerate_from,undefined);
    const entries=(await (await call("/creation-sessions/"+sessionId)).json()).entries;
    assert.equal(entries.length,2);
    assert.deepEqual(entries[1].request,entries[0].request);
    assert.notEqual(entries[1].id,regenerate_from);
    const works=entries.map((e:any)=>"task:"+e.id);
    const zip=await call("/works/export",alice,"POST",{works});
    assert.equal(zip.status,200);
    assert.equal(Object.keys(unzipSync(new Uint8Array(await zip.arrayBuffer()))).length,2);
    await db.query("UPDATE generation_tasks SET status='unknown' WHERE id=$1",[regenerate_from]);
    assert.equal((await call(endpoint,alice,"POST",body)).status,409);
    await db.query("UPDATE generation_tasks SET status='succeeded' WHERE id=$1",[regenerate_from]);
});

test("account switching and logout invalidate stale clients", async () => {
    const changed = await realFetch(`${base}/api/tasks`, { headers: { ...headers(bob), "X-Expected-User": alice } });
    assert.equal(changed.status, 409);
    assert.equal((await call("/auth/logout", bob, "POST")).status, 200);
    assert.equal((await call("/tasks", bob)).status, 401);
});


test("admin task stats use Shanghai day boundaries and exclude administrators by default", async () => {
    const owner = randomUUID(), channel = randomUUID();
    await db.query("INSERT INTO users VALUES ($1,'https://idone.test',$3,$2,true,$3,$3,'')", [owner, `${owner}@example.test`, owner]);
    const boundary = (await db.query("SELECT date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai' AS start")).rows[0].start.getTime();
    const fixtures = [
        [owner, "image", "succeeded", boundary],
        [owner, "video", "failed", boundary - 1],
        [owner, "image", "running", boundary - 6 * 86400000],
        [owner, "image", "succeeded", boundary - 6 * 86400000 - 1],
        [admin, "video", "succeeded", boundary],
    ] as const;
    const ids: string[] = [];
    for (const [user, capability, status, date] of fixtures) {
        const id = randomUUID(); ids.push(id);
        await db.query(`INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,request,created_at)
            VALUES($1,$2,$3,'test','stats-fixture',$4,'test',$5,'test','{"n":5}',$6)`, [id, user, channel, capability, status, new Date(date)]);
    }
    const stats = (await (await call(`/admin/tasks/stats?userId=${owner}`, admin)).json()).stats;
    assert.deepEqual(stats, [
        { period: "today", images: 1, videos: 0, audios: 0, succeeded: 1, failed: 0 },
        { period: "yesterday", images: 0, videos: 1, audios: 0, succeeded: 0, failed: 1 },
        { period: "week", images: 2, videos: 1, audios: 0, succeeded: 1, failed: 1 },
    ]);
    const excluded = (await (await call(`/admin/tasks/stats?userId=${admin}`, admin)).json()).stats;
    assert.ok(excluded.every((row: any) => row.images + row.videos === 0));
    const included = (await (await call(`/admin/tasks/stats?userId=${admin}&includeAdmins=true`, admin)).json()).stats;
    assert.ok(included[0].videos >= 1);
    for (const suffix of ["", "&includeAdmins=false"]) {
        const list = await (await call(`/admin/tasks?taskId=${ids[4]}${suffix}`, admin)).json();
        assert.equal(list.total, 0); assert.equal(list.tasks.length, 0);
    }
    const list = await (await call(`/admin/tasks?taskId=${ids[4]}&includeAdmins=true`, admin)).json();
    assert.equal(list.total, 1); assert.equal(list.tasks[0].id, ids[4]);
    const empty = (await (await call(`/admin/tasks/stats?userId=${randomUUID()}`, admin)).json()).stats;
    assert.ok(empty.every((row: any) => row.images + row.videos + row.succeeded + row.failed === 0));
    assert.equal((await call("/admin/tasks/stats?includeAdmins=invalid", admin)).status, 400);
});

test("admin presets are explicit and public aliases preserve zero values and parameter-only metadata", async () => {
    const model = "custom-public-video";
    const config = { models: [model], default_model: model, enabled: true, video_types: { [model]: "tokenone" }, video_presets: { [model]: "MiniMax-H3" } };
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...config, video_presets: {} })).status, 400);
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...config, video_types: { [model]: "seedance" } })).status, 400);
    const saved = await call("/admin/channels/video", admin, "PUT", config);
    assert.equal(saved.status, 200);
    const channel = (await saved.json()).channel.id;
    const body = { model, prompt: "画面", duration: 30, resolution: "1080P", ratio: "16:9", metadata: { parameters: { fast_mode: false } } };
    videoCreateResponse = { id: "task-public-alias-completed", status: "completed" };
    const created = await call(`/ai/${channel}/v1/videos`, alice, "POST", body);
    assert.equal(created.status, 200);
    assert.deepEqual(forwardedRequests.at(-1)!.body, body);
    const taskId = created.headers.get("X-Generation-Task-Id")!;
    const before = videoDownloads;
    let queries = 0;
    videoQueryHandler = async () => { queries++; return new Response("", { status: 429, headers: { "Retry-After": "60" } }); };
    try { await processVideoTask(taskId); await processVideoTask(taskId); assert.equal(queries, 1); }
    finally { videoQueryHandler = undefined; await db.query("UPDATE generation_tasks SET upstream_error=NULL WHERE id=$1", [taskId]); }
    videoQueryResponse = { status: "unexpected-state", progress: 100 };
    await processVideoTask(taskId);
    assert.equal(videoDownloads, before);
    assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [taskId])).rows[0].status, "pending");
    await db.query("UPDATE generation_tasks SET upstream_error=upstream_error-'retryAt' WHERE id=$1", [taskId]);
    videoQueryResponse = { status: "queued" };
    await processVideoTask(taskId);
    assert.equal((await db.query("SELECT upstream_error FROM generation_tasks WHERE id=$1", [taskId])).rows[0].upstream_error, null);
    const createsBefore = forwardedRequests.filter(request => request.url.endsWith("/videos")).length;
    videoQueryHandler = async () => Response.json({ error: { message: "query denied" } }, { status: 403 });
    try {
        for (let failure = 1; failure <= 4; failure++) {
            const started = Date.now();
            await processVideoTask(taskId);
            const row = (await db.query("SELECT status,upstream_error FROM generation_tasks WHERE id=$1", [taskId])).rows[0];
            assert.equal(row.upstream_error.queryFailures, failure);
            assert.equal(row.status, failure === 4 ? "unknown" : "pending");
            if (failure < 4) {
                assert.ok(row.upstream_error.retryAt >= started + [10000, 20000, 40000][failure - 1]);
                await processVideoTask(taskId);
                assert.equal((await db.query("SELECT upstream_error FROM generation_tasks WHERE id=$1", [taskId])).rows[0].upstream_error.queryFailures, failure);
                await db.query("UPDATE generation_tasks SET upstream_error=upstream_error-'retryAt' WHERE id=$1", [taskId]);
            }
        }
        await processVideoTask(taskId);
        assert.equal((await db.query("SELECT upstream_error FROM generation_tasks WHERE id=$1", [taskId])).rows[0].upstream_error.queryFailures, 4);
        assert.equal(forwardedRequests.filter(request => request.url.endsWith("/videos")).length, createsBefore);
        assert.equal((await call(`/ai/${channel}/v1/videos/task-public-alias-completed/resume`, alice, "POST", {})).status, 200);
        assert.equal((await db.query("SELECT upstream_error FROM generation_tasks WHERE id=$1", [taskId])).rows[0].upstream_error, null);
    } finally { videoQueryHandler = undefined; }
    videoQueryResponse = { status: "completed" };
    await processVideoTask(taskId);
    assert.equal((await db.query("SELECT status FROM generation_tasks WHERE id=$1", [taskId])).rows[0].status, "succeeded");
    assert.equal((await call("/admin/channels/video", admin, "PUT", { ...config, video_presets: { [model]: "wan3-standard" } })).status, 200);
    const wan = { ...body, resolution: "720P", metadata: { parameters: { seed: 0, audio: false, watermark: false } } };
    videoCreateResponse = { id: "task-public-alias-failed", status: "failed" };
    const failed = await call(`/ai/${channel}/v1/videos`, alice, "POST", wan);
    assert.equal(failed.status, 200);
    assert.equal((await failed.json()).status, "failed");
    assert.deepEqual(forwardedRequests.at(-1)!.body, wan);
});

test("video presets persist edits, enforce revisions and protect references", async () => {
    assert.equal((await call("/admin/video-presets", alice)).status, 403);
    const presets = await (await call("/admin/video-presets", admin)).json() as any;
    const profile = structuredClone(presets.presets.find((p: any) => p.id === "wan3-standard").profile);
    const invalid = { ...profile, defaults: { ...profile.defaults, resolution: "4k" } };
    assert.equal((await call("/admin/video-presets", admin, "POST", { label: "无效预设", profile: invalid })).status, 400);
    const created = await call("/admin/video-presets", admin, "POST", { label: "自定义 WAN", profile });
    assert.equal(created.status, 201);
    const { preset } = await created.json() as any;
    const channelList = await (await call("/admin/channels", admin)).json() as any;
    const current = channelList.channels.find((c: any) => c.capability === "video");
    const restore = Object.fromEntries(["models", "default_model", "enabled", "image_types", "image_presets", "video_types", "video_presets", "audio_types", "model_descriptions", "model_capabilities"].map(key => [key, current[key]]));
    try {
        assert.equal((await call("/admin/channels/video", admin, "PUT", { models: ["custom-preset-model"], default_model: "custom-preset-model", enabled: true, video_types: { "custom-preset-model": "tokenone" }, video_presets: { "custom-preset-model": preset.id } })).status, 200);
        const videoList = await (await call("/admin/video-presets", admin)).json() as any;
        assert.deepEqual(videoList.presets.find((p: any) => p.id === preset.id).usedBy, [{ model: "custom-preset-model", enabled: true }]);
        assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "DELETE")).status, 409);
        assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "PUT", { label: preset.label, profile: { ...profile, family: "h3" }, revision: preset.revision })).status, 409);
        const disabledBinding = { models: ["custom-preset-model"], default_model: "custom-preset-model", enabled: false, video_types: { "custom-preset-model": "tokenone" }, video_presets: { "custom-preset-model": preset.id } };
        assert.equal((await call("/admin/channels/video", admin, "PUT", disabledBinding)).status, 200);
        const disabledList = await (await call("/admin/video-presets", admin)).json() as any;
        assert.deepEqual(disabledList.presets.find((p: any) => p.id === preset.id).usedBy, [{ model: "custom-preset-model", enabled: false }]);
        assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "DELETE")).status, 409);
        assert.equal((await call("/admin/channels/video", admin, "PUT", { ...disabledBinding, enabled: true })).status, 200);
        const changed = { ...profile, maxVideos: 2, duration: { min: 8, max: 30, auto: false }, defaults: { ...profile.defaults, seconds: "8" } };
        assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "PUT", { label: "修改后的预设", profile: changed, revision: preset.revision })).status, 200);
        assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "PUT", { label: preset.label, profile, revision: preset.revision })).status, 409);
        const catalogue = await (await call("/channels", alice)).json() as any;
        const video = catalogue.channels.find((c: any) => c.capability === "video");
        assert.deepEqual(video.video_profiles["custom-preset-model"], changed);
        const { channelVideoConfig } = await import("../../shared/video-models.js");
        const { videoRequestCapabilityError } = await import("./model-capabilities.js");
        const config = channelVideoConfig(video, "custom-preset-model");
        const request = { model: "custom-preset-model", prompt: "画面", duration: 6, resolution: "720P", ratio: "16:9" };
        assert.match(videoRequestCapabilityError(request.model, config, request), /8–30/);
        assert.equal(videoRequestCapabilityError(request.model, config, { ...request, duration: 8 }), "");
        const { attachVideoProfiles } = await import("./video-presets.js");
        const refreshed = (await attachVideoProfiles((await db.query("SELECT * FROM channels WHERE capability='video'")).rows))[0];
        assert.deepEqual(refreshed.video_profiles[request.model], changed);
    } finally {
        assert.equal((await call("/admin/channels/video", admin, "PUT", restore)).status, 200);
        assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "DELETE")).status, 204);
    }
    assert.equal((await call(`/admin/video-presets/${preset.id}`, admin, "PUT", { label: preset.label, profile, revision: preset.revision })).status, 404);
});

test("image presets round-trip all fields and apply database edits to configured aliases", async () => {
    assert.equal((await call("/admin/image-presets", alice)).status, 403);
    const catalogue = await (await call("/admin/image-presets", admin)).json() as any;
    const initial = catalogue.presets.find((p: any) => p.id === "gpt-image-2.5-flare").profile;
    const profile = structuredClone(initial);
    profile.qualities = ["auto", "custom-quality"];
    profile.sizePresets["1k"]["1:1"] = "1008x1008";
    profile.maxReferences = 1;
    const created = await call("/admin/image-presets", admin, "POST", { label: "可维护的图片预设", profile });
    assert.equal(created.status, 201);
    const { preset } = await created.json() as any;
    assert.deepEqual(preset.profile, profile);
    const unused = await (await call("/admin/image-presets", admin)).json() as any;
    assert.deepEqual(unused.presets.find((p: any) => p.id === preset.id).usedBy, []);
    assert.equal((await call("/admin/image-presets", admin, "POST", { label: "错误默认值", profile: { ...profile, defaults: { ...profile.defaults, quality: "high" } } })).status, 400);
    const channelList = await (await call("/admin/channels", admin)).json() as any;
    const current = channelList.channels.find((c: any) => c.capability === "image");
    const restore = Object.fromEntries(["models", "default_model", "enabled", "image_types", "image_presets", "video_types", "video_presets", "audio_types", "model_descriptions", "model_capabilities"].map(key => [key, current[key]]));
    try {
        assert.equal((await call("/admin/channels/image", admin, "PUT", { models: ["image-custom-alias"], default_model: "image-custom-alias", enabled: true, image_types: { "image-custom-alias": "openai" }, image_presets: { "image-custom-alias": preset.id } })).status, 200);
        const imageList = await (await call("/admin/image-presets", admin)).json() as any;
        assert.deepEqual(imageList.presets.find((p: any) => p.id === preset.id).usedBy, [{ model: "image-custom-alias", enabled: true }]);
        assert.equal((await call(`/admin/image-presets/${preset.id}`, admin, "DELETE")).status, 409);
        const banana = catalogue.presets.find((p: any) => p.id === "banana-default").profile;
        assert.equal((await call(`/admin/image-presets/${preset.id}`, admin, "PUT", { label: preset.label, profile: banana, revision: preset.revision })).status, 409);
        const changed = { ...profile, transparent: false, omitResponseFormat: false };
        assert.equal((await call(`/admin/image-presets/${preset.id}`, admin, "PUT", { label: preset.label, profile: changed, revision: preset.revision })).status, 200);
        assert.equal((await call(`/admin/image-presets/${preset.id}`, admin, "PUT", { label: preset.label, profile, revision: preset.revision })).status, 409);
        const publicData = await (await call("/channels", alice)).json() as any;
        const image = publicData.channels.find((c: any) => c.capability === "image");
        assert.deepEqual(image.image_profiles["image-custom-alias"], changed);
        const { channelImageConfig } = await import("../../shared/image-models.js");
        const { imageRequestCapabilityError } = await import("./model-capabilities.js");
        const { canvasRequestBody } = await import("../../shared/canvas-request.js");
        const config = channelImageConfig(image, "image-custom-alias");
        const body = canvasRequestBody("image-custom-alias", "image", "openai", { prompt: "画面", quality: "custom-quality", size: "1:1" }, { images: [], videos: [], audios: [] }, "", "", undefined, config);
        assert.equal(body.model, "image-custom-alias"); assert.equal((body as any).size, "1008x1008"); assert.equal((body as any).response_format, "b64_json");
        assert.equal(imageRequestCapabilityError("image-custom-alias", config, body), "");
        assert.match(imageRequestCapabilityError("image-custom-alias", config, { ...body, background: "transparent" }), /透明/);
    } finally {
        assert.equal((await call("/admin/channels/image", admin, "PUT", restore)).status, 200);
        assert.equal((await call(`/admin/image-presets/${preset.id}`, admin, "DELETE")).status, 204);
    }
});
