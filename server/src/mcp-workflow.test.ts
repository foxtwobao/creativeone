import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import sharp from "sharp";
import { createFile } from "mp4box";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { imageModelProfile } from "../../shared/image-models.js";
import { defaultVideoParameterPresets } from "../../shared/video-models.js";

Object.assign(process.env, {
    NODE_ENV: "test", DATABASE_URL: "postgresql://unused:unused@localhost/unused",
    APP_ORIGIN: "https://creative.test", APP_ORIGINS: '["https://creative.test"]', APP_DOMAIN_SUFFIXES: "",
    ENHANCER_BASE_URL: "https://reseller.test", ENHANCER_APP_CREDENTIAL: "test-app",
    TOKENONE_BASE_URL: "https://model.test", IDONE_ISSUER: "https://idone.test",
    IDONE_DISCOVERY_URL: "", IDONE_CLIENT_ID: "creativeone", IDONE_CLIENT_SECRET: "private",
    ADMIN_SUBJECTS: "admin", MCP_ENABLED: "true", MCP_OAUTH_CLIENT_IDS: "creativeone-codex",
});

test("MCP generation requires browser confirmation and shares REST task identity", async t => {
    const media = await mkdtemp(join(tmpdir(), "creativeone-mcp-workflow-"));
    process.env.MEDIA_DIR = media;
    const [{ mcpRouter }, { mcpConfirmationRouter }, { integrationsRouter }, { db }, { HttpError }, { Client }, { StreamableHTTPClientTransport }] = await Promise.all([
        import("./mcp.js"), import("./mcp-confirmation.js"), import("./integrations.js"), import("./db.js"), import("./http.js"),
        import("@modelcontextprotocol/sdk/client/index.js"), import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
    ]);
    const alice = { id: randomUUID(), subject: "alice", issuer: "https://idone.test", email_verified: true, csrf: "test-csrf" };
    const bob = { ...alice, id: randomUUID(), subject: "bob" };
    const channel = { id: randomUUID(), capability: "image", models: ["gpt-image-2"], image_types: { "gpt-image-2": "openai" }, image_presets: { "gpt-image-2": "test-image" }, model_descriptions: {} };
    const channels = [channel,
        { id: randomUUID(), capability: "video", models: ["demo-video"], video_types: { "demo-video": "tokenone" }, video_presets: { "demo-video": "wan3-standard" }, model_descriptions: {} },
        { id: randomUUID(), capability: "audio", models: ["demo-music"], audio_types: { "demo-music": "suno" }, model_descriptions: {} },
    ];
    const profile = imageModelProfile("gpt-image-2", "openai");
    let requests = new Map<string, any>(), tasks = new Map<string, any>(), files = new Map<string, any>(), documents = new Map<string, string>();
    let projects = new Map<string, any>(), commands = new Map<string, any>();
    let price = "0.123456", pricingUnavailable = false, authorized = true, ensuredKeys = 0;
    const signing = await generateKeyPair("RS256");
    const jwk = { ...await exportJWK(signing.publicKey), kid: "workflow", alg: "RS256", use: "sig" };
    const nativeFetch = globalThis.fetch, nativeQuery = db.query, nativeConnect = db.connect;
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url === "https://idone.test/.well-known/openid-configuration") return Response.json({
            issuer: "https://idone.test", authorization_endpoint: "https://idone.test/authorize",
            token_endpoint: "https://idone.test/token", userinfo_endpoint: "https://idone.test/userinfo",
            jwks_uri: "https://idone.test/jwks", response_types_supported: ["code"],
            subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
        });
        if (url === "https://idone.test/jwks") return Response.json({ keys: [jwk] });
        if (url === "https://idone.test/userinfo") return Response.json({ iss: "https://idone.test", sub: "alice" });
        if (url === "https://reseller.test/api/apps/pricing") {
            if (pricingUnavailable) return Response.json({ error: "APP_PRICING_UNAVAILABLE" }, { status: 503 });
            return Response.json({ app_id: "creativeone", currency: "USD", queried_at: new Date().toISOString(), models: channels.map(item => ({
                model: item.models[0], status: "available", tiers: [{ condition: "", prices: [{
                    metric: "image", label: "图片", min_amount: price, max_amount: price, unit: "image", unit_label: "张",
                }] }],
            })) });
        }
        if (url === "https://reseller.test/api/apps/keys/ensure") {
            ensuredKeys++;
            assert.equal(authorized, true);
            return Response.json({ status: "ready", tokenone_user_id: "42", api_key: { id: "7", key: "private-model-key", group_id: "8", status: "active" } });
        }
        assert.fail(`Unexpected network request ${url}`);
    };
    const result = (rows: any[] = []) => ({ rows: structuredClone(rows), rowCount: rows.length });
    db.query = (async (sql: string, values: any[] = []) => {
        if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql) || sql.startsWith("SELECT id FROM users")) return result();
        if (sql.startsWith("SELECT u.*, s.csrf")) return result([values[0] && sessionUser === "bob" ? bob : alice]);
        if (sql.startsWith("SELECT * FROM users WHERE issuer")) return result([alice]);
        if (sql.startsWith("SELECT 1 FROM key_bindings")) return result(authorized ? [{}] : []);
        if (sql.startsWith("INSERT INTO key_bindings")) return result();
        if (sql.startsWith("SELECT * FROM channels") || sql.startsWith("SELECT capability,models")) return result(channels);
        if (sql.startsWith("SELECT id,label,profile,revision FROM image_parameter_presets")) return result([{ id: "test-image", profile, revision: 1 }]);
        if (sql.startsWith("SELECT id,label,profile,revision FROM video_parameter_presets")) return result([{ id: "wan3-standard", ...defaultVideoParameterPresets["wan3-standard"], revision: 1 }]);
        if (sql.startsWith("SELECT * FROM canvas_projects")) {
            const project = projects.get(values[1]);
            return result(project?.user_id === values[0] && !project.deleted_at ? [project] : []);
        }
        if (sql.startsWith("SELECT id,title,updated_at")) return result([...projects.values()].filter(project => project.user_id === values[0] && !project.deleted_at)
            .map(project => ({ ...project, node_count: project.nodes.length, connection_count: project.connections.length })));
        if (sql.startsWith("SELECT result,base_revision")) return result(commands.has(`${values[0]}:${values[1]}`) ? [commands.get(`${values[0]}:${values[1]}`)] : []);
        if (sql.startsWith("SELECT key FROM files WHERE user_id=$1 AND key=ANY")) return result([...files.values()].filter(file => file.user_id === values[0] && values[1].includes(file.key)));
        if (sql.startsWith("UPDATE canvas_projects SET nodes=")) {
            const project = projects.get(values[1]);
            assert.equal(project.user_id, values[2]);
            project.nodes = JSON.parse(values[3]);
            project.connections = JSON.parse(values[4]);
            project.content_revision = values[0];
            return result();
        }
        if (sql.startsWith("INSERT INTO canvas_project_commands")) {
            commands.set(`${values[0]}:${values[1]}`, { base_revision: values[2], base_generation_revision: values[3], command: JSON.parse(values[4]), result: JSON.parse(values[5]) });
            return result();
        }
        if (sql.startsWith("SELECT * FROM generation_tasks")) return result([...tasks.values()].filter(task => task.user_id === values[0] && task.integration_operation === values[1]));
        if (sql.startsWith("INSERT INTO generation_tasks")) {
            const task = { id: values[0], user_id: values[1], capability: values[5], path: values[6], status: "pending",
                request: JSON.parse(values[8]), integration_operation: values[10], integration_request: JSON.parse(values[11]), integration_config: JSON.parse(values[12]) };
            tasks.set(task.integration_operation, task);
            return result([task]);
        }
        if (sql.startsWith("SELECT value FROM documents")) return result(documents.has(`${values[0]}:${values[1]}`) ? [{ value: documents.get(`${values[0]}:${values[1]}`) }] : []);
        if (sql.startsWith("INSERT INTO documents")) { documents.set(`${values[0]}:${values[1]}`, JSON.parse(values[2])); return result(); }
        if (sql.includes("FROM mcp_generation_requests")) {
            const row = requests.get(values[1]);
            const owned = row?.user_id === values[0] ? row : undefined;
            if (sql.startsWith("SELECT 1")) return result(owned ? [{}] : []);
            if (sql.startsWith("SELECT operation_id")) return result(owned ? [{ operationId: row.operation_id, clientId: row.client_id, status: row.status, snapshotId: row.snapshot_id, summary: row.summary }] : []);
            if (sql.startsWith("SELECT summary")) return result(owned ? [{ snapshot: row.summary }] : []);
            return result(owned ? [row] : []);
        }
        if (sql.startsWith("INSERT INTO mcp_generation_requests")) {
            const row = { user_id: values[0], operation_id: values[1], client_id: values[2],
                original_request: JSON.parse(values[3]), snapshot: JSON.parse(values[4]), snapshot_id: values[5], summary: JSON.parse(values[6]), status: "awaiting_confirmation" };
            requests.set(row.operation_id, row);
            return result([row]);
        }
        if (sql.startsWith("UPDATE mcp_generation_requests")) {
            const row = requests.get(values[1]);
            if (sql.includes("status='declined'")) row.status = "declined";
            else if (sql.includes("status='submitted'")) { row.status = "submitted"; row.task_id = values[2]; }
            else { row.snapshot = JSON.parse(values[2]); row.summary = JSON.parse(values[3]); row.snapshot_id = values[4]; }
            return result([row]);
        }
        if (sql.startsWith("INSERT INTO files")) {
            const file = { user_id: values[0], namespace: values[1], key: values[2], disk_id: values[3], mime_type: values[4], bytes: values[5], digest: values[6], delete_requested: false };
            files.set(file.disk_id, file);
            return result([file]);
        }
        if (sql.startsWith("UPDATE files SET delete_requested=false")) return result([...files.values()].filter(file => file.user_id === values[0] && file.namespace === values[1] && file.key === values[2]));
        if (sql.startsWith("SELECT * FROM files WHERE user_id=$1 AND namespace=$2")) return result([...files.values()].filter(file => file.user_id === values[0] && file.namespace === values[1] && file.key === values[2] && (!sql.includes("NOT delete_requested") || !file.delete_requested)));
        if (sql.startsWith("SELECT disk_id,namespace,key,mime_type FROM files")) return result([...files.values()].filter(file => file.user_id === values[0] && file.disk_id === values[1] && !file.delete_requested));
        if (sql.startsWith("SELECT namespace,key FROM files")) return result([...files.values()].filter(file => file.user_id === values[0] && file.disk_id === values[1] && !file.delete_requested));
        if (sql.startsWith("SELECT disk_id FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3")) return result([...files.values()].filter(file => file.user_id === values[0] && file.namespace === values[1] && file.key === values[2] && !file.delete_requested));
        if (sql.startsWith("SELECT 1 FROM files WHERE user_id=$1 AND key=$2")) return result([...files.values()].filter(file => file.user_id === values[0] && file.key === values[1] && !file.delete_requested).map(() => ({})));
        if (sql.includes("FROM files WHERE user_id=$1 AND namespace IN")) return result([...files.values()].filter(file => file.user_id === values[0] && values[1].includes(file.disk_id) && !file.delete_requested));
        assert.fail(`Unexpected query ${sql}`);
    }) as typeof db.query;
    // Serialize mock transactions and restore state on rollback to exercise atomic receipts.
    let pendingTransaction = Promise.resolve();
    db.connect = (async () => {
        const previous = pendingTransaction;
        let release!: () => void;
        pendingTransaction = new Promise(resolve => { release = resolve; });
        await previous;
        const snapshot = structuredClone({ requests, tasks, files, documents, projects, commands });
        return { query: async (sql: string, values?: any[]) => {
            if (sql === "ROLLBACK") ({ requests, tasks, files, documents, projects, commands } = snapshot);
            return db.query(sql, values);
        }, release };
    }) as typeof db.connect;
    let sessionUser = "alice";
    const app = express();
    app.use((_req, res, next) => { res.locals.requestId = randomUUID(); next(); });
    app.use("/api/mcp/confirm", mcpConfirmationRouter);
    app.use("/api/mcp", mcpRouter);
    app.use("/api/integrations/v1", integrationsRouter);
    app.use(((error, _req, res, _next) => res.status(error instanceof HttpError ? error.status : 500).json({ error: error.code || "internal_error" })) as express.ErrorRequestHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const http = (path: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
        const url = String(path);
        const req = request(url.startsWith("http") ? url : origin + url, { method: init.method, headers: { host: "creative.test", ...Object.fromEntries(new Headers(init.headers).entries()) } }, response => {
            const chunks: Buffer[] = [];
            response.on("data", chunk => chunks.push(chunk));
            response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers as HeadersInit })));
        });
        req.on("error", reject);
        if (init.body) req.write(init.body);
        req.end();
    });
    t.after(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
        globalThis.fetch = nativeFetch;
        db.query = nativeQuery;
        db.connect = nativeConnect;
        await rm(media, { recursive: true, force: true });
    });
    const makeToken = (scope = "creative:read creative:generate creative:files creative:assets creative:assets:write canvas:read canvas:write") => new SignJWT({ client_id: "creativeone-codex", scope })
        .setProtectedHeader({ alg: "RS256", kid: "workflow", typ: "at+jwt" }).setIssuer("https://idone.test")
        .setAudience("https://creative.test/api/mcp").setSubject("alice").setJti(randomUUID()).setIssuedAt().setExpirationTime("5m").sign(signing.privateKey);
    const token = await makeToken();
    const client = new Client({ name: "workflow", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(origin + "/api/mcp"), { fetch: http, requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
    t.after(() => client.close());
    const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })).structuredContent as any;
    const restricted = new Client({ name: "workflow-readonly", version: "1.0.0" });
    await restricted.connect(new StreamableHTTPClientTransport(new URL(origin + "/api/mcp"), { fetch: http, requestInit: { headers: { Authorization: `Bearer ${await makeToken("creative:read creative:files creative:assets")}` } } }));
    t.after(() => restricted.close());
    const withScopes = async (name: string, scopes: string[]) => {
        const scoped = new Client({ name, version: "1.0.0" });
        await scoped.connect(new StreamableHTTPClientTransport(new URL(origin + "/api/mcp"), {
            fetch: http, requestInit: { headers: { Authorization: `Bearer ${await makeToken(["creative:read", ...scopes].join(" "))}` } },
        }));
        t.after(() => scoped.close());
        return scoped;
    };
    const catalog = await call("creative_capabilities", { kind: "image" });
    const input = { kind: "image", model: catalog.models[0].id, prompt: "测试海报", parameters: { size: "1536x864", quality: "high" } };
    const prepare = (operationId = randomUUID(), changes = {}) => call("creative_prepare", { operationId, ...input, ...changes });
    const cookie = { Cookie: "__Host-creativeone=browser-session" };
    const view = (operation: string, headers = cookie) => http(`/api/mcp/confirm/${operation}`, { headers });
    const decision = (operation: string, snapshotId: string, value = "confirm", headers = {}) => http(`/api/mcp/confirm/${operation}/decision`, {
        method: "POST", headers: { ...cookie, Origin: "https://creative.test", "Content-Type": "application/json", "X-CSRF-Token": "test-csrf", ...headers },
        body: JSON.stringify({ decision: value, snapshotId }),
    });
    const rest = (operation: string) => http(`/api/integrations/v1/jobs/${operation}`, {
        method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(input),
    });

    await t.test("prepare is durable, non-billable and replays canonical JSON", async () => {
        const operation = randomUUID();
        const prepared = await prepare(operation);
        assert.equal(prepared.status, "awaiting_confirmation");
        assert.equal(prepared.summary.pricing.currency, "USD");
        assert.equal(prepared.canConfirm, true);
        assert.equal(tasks.size, 0);
        assert.equal(ensuredKeys, 0);
        const replay = await prepare(operation, { parameters: { quality: "high", size: "1536x864" } });
        assert.equal(replay.snapshotId, prepared.snapshotId);
        assert.deepEqual((await prepare(operation, { prompt: "不同内容" })).error, { code: "operation_conflict" });
        assert.equal((await rest(operation)).status, 409);
        assert.equal((await view(operation)).status, 200);
        assert.equal(tasks.size, 0);
        assert.equal((await client.callTool({ name: "creative_prepare", arguments: { operationId: randomUUID(), ...input, confirmed: true } })).isError, true);
    });
    await t.test("browser session, account ownership and CSRF protect confirmation", async () => {
        const prepared = await prepare(), operation = prepared.operationId;
        assert.equal((await view(operation, { Authorization: `Bearer ${token}` })).status, 401);
        sessionUser = "bob";
        assert.equal((await view(operation)).status, 404);
        assert.equal((await decision(operation, prepared.snapshotId)).status, 404);
        sessionUser = "alice";
        assert.equal((await decision(operation, prepared.snapshotId, "confirm", { "X-CSRF-Token": "wrong" })).status, 403);
        assert.equal((await decision(operation, prepared.snapshotId, "confirm", { Origin: "https://other.test" })).status, 403);
        assert.equal((await decision(operation, prepared.snapshotId, "confirm", { "X-Expected-User": bob.id })).status, 409);
        assert.equal(tasks.size, 0);
    });
    await t.test("quote changes and stale tabs require the currently displayed snapshot", async () => {
        const prepared = await prepare(), operation = prepared.operationId;
        price = "0.234567";
        const refreshed = await (await decision(operation, prepared.snapshotId)).json() as any;
        assert.notEqual(refreshed.snapshotId, prepared.snapshotId);
        assert.equal(refreshed.status, "awaiting_confirmation");
        assert.equal(tasks.size, 0);
        const stale = await (await decision(operation, prepared.snapshotId)).json() as any;
        assert.equal(stale.status, "awaiting_confirmation");
        assert.equal(tasks.size, 0);
        const confirmed = await Promise.all([decision(operation, refreshed.snapshotId), decision(operation, refreshed.snapshotId)]);
        assert.ok(confirmed.every(response => response.status === 200));
        assert.equal(tasks.size, 1);
        assert.equal(ensuredKeys, 1);
        assert.equal((await (await decision(operation, refreshed.snapshotId, "decline")).json() as any).status, "submitted");
        assert.equal((await rest(operation)).status, 202);
        assert.equal((await prepare(operation)).status, "queued");
        assert.equal(tasks.size, 1);
    });
    await t.test("declined requests cannot be revived by MCP or REST", async () => {
        const prepared = await prepare(), operation = prepared.operationId;
        assert.equal((await (await decision(operation, prepared.snapshotId, "decline")).json() as any).status, "declined");
        assert.equal((await prepare(operation)).status, "declined");
        assert.equal((await decision(operation, prepared.snapshotId)).status, 409);
        assert.equal((await rest(operation)).status, 409);
        assert.equal(tasks.size, 1);
    });
    await t.test("unavailable prices and removed creation authorization stop submission", async () => {
        pricingUnavailable = true;
        const prepared = await prepare();
        assert.equal(prepared.canConfirm, false);
        assert.equal((await decision(prepared.operationId, prepared.snapshotId)).status, 409);
        pricingUnavailable = false;
        authorized = false;
        assert.equal((await decision(prepared.operationId, prepared.snapshotId)).status, 403);
        authorized = true;
        assert.equal(tasks.size, 1);
    });
    await t.test("REST-created operations remain readable and replayable through MCP", async () => {
        const operation = randomUUID();
        assert.equal((await rest(operation)).status, 202);
        assert.equal((await prepare(operation)).status, "queued");
        tasks.get(operation).hidden_from_works = true;
        assert.deepEqual((await prepare(operation)).error, { code: "not_found" });
    });
    await t.test("reference upload supplies owned file IDs without creating model tasks", async () => {
        const bytes = await sharp({ create: { width: 32, height: 16, channels: 3, background: "red" } }).png().toBuffer();
        const response = await http("/api/mcp/files/references", { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/png" }, body: bytes });
        assert.equal(response.status, 201);
        const file = await response.json() as any;
        assert.equal(file.width, 32);
        const prepared = await prepare(randomUUID(), { references: [file.id] });
        assert.equal(prepared.summary.references[0].id, file.id);
        assert.equal((await view(prepared.operationId + "/references/" + file.id)).status, 200);
        files.get(file.id).user_id = bob.id;
        assert.deepEqual((await prepare(randomUUID(), { references: [file.id] })).error, { code: "not_found" });
        files.get(file.id).user_id = alice.id;
        const operationId = randomUUID();
        const accepted = await rest(operationId);
        assert.equal(accepted.status, 202);
        const task = tasks.get(operationId);
        task.status = "succeeded";
        task.result = { data: [{ file: { url: `/api/files/image_files/${encodeURIComponent(files.get(file.id).key)}` } }] };
        const outputId = file.id;
        const noWriteTools = (await restricted.listTools()).tools.map(tool => tool.name);
        assert.equal(noWriteTools.includes("creative_save_output_as_asset"), false);
        const denied = await restricted.callTool({ name: "creative_save_output_as_asset", arguments: { operationId, outputId, title: "输出" } });
        assert.equal(denied.isError, true);
        const saved = await call("creative_save_output_as_asset", { operationId, outputId, title: "海报", tags: ["活动"] });
        assert.equal(saved.title, "海报");
        assert.equal(saved.kind, "image");
        const listed = await call("creative_list_assets", { query: "活动" });
        assert.equal(listed.assets.length, 1);
        assert.equal(listed.assets[0].id, saved.id);
        assert.equal((await call("creative_get_asset", { assetId: saved.id })).downloadUrl.startsWith("https://creative.test/api/mcp/files/assets/"), true);
        const assetFile = await http(`/api/mcp/files/assets/${saved.id}`, { headers: { Authorization: `Bearer ${token}` } });
        assert.equal(assetFile.status, 200);
        assert.deepEqual(Buffer.from(await assetFile.arrayBuffer()), bytes);
        assert.equal((await http(`/api/mcp/files/assets/${saved.id}`)).status, 401);
        assert.equal((await http(`/api/mcp/files/assets/${saved.id}`, { headers: { Authorization: `Bearer ${await makeToken("creative:read creative:assets")}` } })).status, 403);
        const assetsReader = await withScopes("assets-reader", ["creative:assets"]);
        assert.deepEqual((await assetsReader.listTools()).tools.map(tool => tool.name), [
            "creative_capabilities", "creative_get_job", "creative_list_assets", "creative_get_asset",
        ]);
        const assetMetadata = await assetsReader.callTool({ name: "creative_get_asset", arguments: { assetId: saved.id } });
        assert.equal((assetMetadata.structuredContent as any).downloadUrl, undefined);
        const assetsWriter = await withScopes("assets-writer", ["creative:assets:write"]);
        assert.deepEqual((await assetsWriter.listTools()).tools.map(tool => tool.name), [
            "creative_capabilities", "creative_get_job", "creative_save_output_as_asset",
        ]);
        files.get(outputId).delete_requested = true;
        assert.equal((await http(`/api/mcp/files/assets/${saved.id}`, { headers: { Authorization: `Bearer ${token}` } })).status, 404);
        files.get(outputId).delete_requested = false;
    });
    await t.test("video and music use the same browser confirmation and ordered output protocol", async () => {
        for (const kind of ["video", "music"]) {
            const catalog = await call("creative_capabilities", { kind });
            assert.equal(catalog.models.length, 1);
            const prepared = await prepare(randomUUID(), { kind, model: catalog.models[0].id, parameters: {} });
            assert.equal(prepared.status, "awaiting_confirmation");
            const before = tasks.size;
            assert.equal((await decision(prepared.operationId, prepared.snapshotId)).status, 200);
            assert.equal(tasks.size, before + 1);
            const task = tasks.get(prepared.operationId);
            assert.equal(task.capability, kind === "music" ? "audio" : "video");
            assert.equal(task.path, kind === "music" ? "chat/completions" : "videos");
        }
        const fixture = createFile();
        fixture.addTrack({ type: "avc1", width: 960, height: 540, timescale: 1000, media_duration: 4000, duration: 4000 });
        const videoBytes = Buffer.from(fixture.getBuffer().buffer);
        const upload = async (bytes: Buffer) => {
            const response = await http("/api/mcp/files/references", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: bytes });
            assert.equal(response.status, 201);
            return response.json() as Promise<any>;
        };
        const video = await upload(videoBytes);
        const audio = await upload(await readFile(new URL("./fixtures/audio.wav", import.meta.url)));
        const secondAudio = await upload(await readFile(new URL("./fixtures/audio.mp3", import.meta.url)));
        const mediaFile = (file: any) => ({ url: `/api/files/media_files/${encodeURIComponent(files.get(file.id).key)}` });
        const musicTask = [...tasks.values()].find(task => task.capability === "audio");
        musicTask.status = "unknown";
        musicTask.upstream_result = {};
        musicTask.result = { audios: [{ file: mediaFile(audio) }, { error: "MEDIA_DOWNLOAD_FAILED" }, { file: mediaFile(secondAudio) }] };
        const partial = await call("creative_get_job", { operationId: musicTask.integration_operation });
        assert.equal(partial.errorCode, "output_incomplete");
        assert.deepEqual(partial.outputs.map((file: any) => file.id), [audio.id, secondAudio.id]);
        musicTask.status = "succeeded";
        musicTask.result.audios.splice(1, 1);
        const videoTask = [...tasks.values()].find(task => task.capability === "video");
        videoTask.status = "succeeded";
        videoTask.result = { data: { file: mediaFile(video) } };
        const videoJob = await call("creative_get_job", { operationId: videoTask.integration_operation });
        assert.equal(videoJob.outputs[0].width, 960);
        assert.equal(videoJob.outputs[0].durationMs, 4000);
        for (const [task, output] of [[videoTask, video], [musicTask, audio]]) {
            const saved = await call("creative_save_output_as_asset", { operationId: task.integration_operation, outputId: output.id, title: task.capability });
            assert.equal(saved.kind, task.capability);
            const file = await call("creative_get_output", { operationId: task.integration_operation, outputId: output.id });
            assert.equal((await http(file.downloadUrl.replace("https://creative.test", ""), { headers: { Authorization: `Bearer ${token}` } })).status, 200);
        }
    });
    await t.test("canvas commands preserve media types, retries, revisions and account ownership", async () => {
        const projectId = randomUUID();
        const now = new Date();
        projects.set(projectId, { id: projectId, user_id: alice.id, title: "MCP 测试", nodes: [], connections: [], chat_sessions: [], active_chat_id: null,
            background_mode: "dots", show_image_info: false, viewport: { x: 0, y: 0, k: 1 }, content_revision: 1, generation_revision: 0, created_at: now, updated_at: now });
        const anotherId = randomUUID();
        projects.set(anotherId, { ...structuredClone(projects.get(projectId)), id: anotherId, user_id: bob.id });
        assert.equal((await call("canvas_list_projects", {})).projects.length, 1);
        const canvasReader = await withScopes("canvas-reader", ["canvas:read"]);
        assert.deepEqual((await canvasReader.listTools()).tools.map(tool => tool.name), [
            "creative_capabilities", "creative_get_job", "canvas_list_projects", "canvas_get_project",
        ]);
        const canvasWriter = await withScopes("canvas-writer", ["canvas:write"]);
        assert.deepEqual((await canvasWriter.listTools()).tools.map(tool => tool.name), [
            "creative_capabilities", "creative_get_job", "canvas_add_output",
        ]);
        assert.deepEqual((await call("canvas_get_project", { projectId: anotherId })).error, { code: "not_found" });
        const project = (await call("canvas_get_project", { projectId })).project;
        assert.equal(project.contentRevision, 1);
        assert.equal(project.generationRevision, 0);
        assert.equal(project.user_id, undefined);
        const before = tasks.size, beforeKeys = ensuredKeys;
        for (const kind of ["image", "video", "audio"]) {
            const task = [...tasks.values()].find(task => task.capability === kind && task.status === "succeeded");
            const outputs = (await call("creative_get_job", { operationId: task.integration_operation })).outputs;
            const current = (await call("canvas_get_project", { projectId })).project;
            const args = { projectId, operationId: task.integration_operation, outputId: outputs[0].id, mutationId: randomUUID(),
                expectedContentRevision: current.contentRevision, expectedGenerationRevision: current.generationRevision };
            const inserted = await call("canvas_add_output", args);
            assert.equal(inserted.project.nodes.at(-1).type, kind);
            assert.equal(inserted.project.nodes.at(-1).metadata.generationId, undefined);
            const replay = await call("canvas_add_output", args);
            assert.equal(replay.insertedNodeId, inserted.insertedNodeId);
            assert.equal(replay.project.nodes.length, inserted.project.nodes.length);
            assert.deepEqual((await call("canvas_add_output", { ...args, mutationId: randomUUID() })).error, { code: "revision_conflict" });
            assert.deepEqual((await call("canvas_add_output", { ...args, outputId: randomUUID() })).error, { code: "not_found" });
            assert.deepEqual((await call("canvas_add_output", { ...args, projectId: anotherId })).error, { code: "not_found" });
            if (kind === "video") {
                assert.equal(inserted.project.nodes.at(-1).metadata.naturalWidth, 960);
                assert.equal(inserted.project.nodes.at(-1).metadata.durationMs, 4000);
                projects.get(projectId).content_revision++;
                projects.get(projectId).generation_revision++;
                assert.equal((await call("canvas_add_output", args)).insertedNodeId, inserted.insertedNodeId);
            }
        }
        assert.equal(tasks.size, before);
        assert.equal(ensuredKeys, beforeKeys);
    });
});
