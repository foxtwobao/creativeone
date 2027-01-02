import assert from "node:assert/strict";
import { mock, type TestContext } from "node:test";
import { request as httpRequest } from "node:http";
import { Agent, MockAgent } from "undici";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import sharp from "sharp";
import { readAssets } from "./storage.js";
import { db } from "./db.js";
import { env, loginSites } from "./config.js";
import { executeMediaTask } from "./generation-executor.js";

export async function testRemoteMcp(t: TestContext, base: string, alice: string, bob: string, pat: string, files: Record<"image" | "video" | "audio", Buffer>) {
    const origin = new URL(base).origin, host = new URL(base).host;
    const site = loginSites.get(host)!;
    loginSites.set(host, { origin });
    await db.query("UPDATE sessions SET origin=$1 WHERE user_id IN ($2,$3)", [origin, alice, bob]);
    const endpoint = origin + "/mcp";
    const oauth = origin + "/api/mcp/oauth/";
    const web = (path: string, method = "GET", body?: object, proof = "", user = alice, csrf = "csrf-" + user) =>
        fetch(origin + "/api/mcp/" + path, {
            method, headers: { Cookie: "creativeone=" + user, "X-MCP-Request": proof, Origin: origin, "X-CSRF-Token": csrf, "Content-Type": "application/json" },
            body: body && JSON.stringify(body),
        });
    const register = (uri: string) => fetch(oauth + "register", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_name: "Test CLI", redirect_uris: [uri], token_endpoint_auth_method: "none" }) });
    const redirect_uri = "http://127.0.0.1:4900/callback", resource = endpoint;
    const registered = await register(redirect_uri);
    assert.equal(registered.status, 201);
    const { client_id } = await registered.json() as any;
    const token = (args: Record<string, string>, path = "token") => fetch(oauth + path, { method: "POST", body: new URLSearchParams({ client_id, resource, ...args }) });
    const code_verifier = randomBytes(32).toString("base64url");
    const params = { client_id, redirect_uri, resource, response_type: "code", scope: "creative offline_access", state: "opaque+data",
        code_challenge_method: "S256", code_challenge: createHash("sha256").update(code_verifier).digest("base64url") };
    const authorize = (extra = {}) => fetch(oauth + "authorize?" + new URLSearchParams({ ...params, ...extra }), { redirect: "manual" });
    const probe = (token: string, session = "") => fetch(endpoint, { method: "DELETE", headers: { Authorization: "Bearer " + token, "Mcp-Session-Id": session } });
    const clients: Client[] = [];
    let formRequests = 0;
    async function connect(token: string, form = false) {
        const client = new Client({ name: "test", version: "1" }, { capabilities: form ? { elicitation: { form: {} } } : {} });
        clients.push(client);
        if (form) client.setRequestHandler(ElicitRequestSchema, () => {
            formRequests++;
            return { action: "decline" };
        });
        const transport = new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: { headers: { Authorization: "Bearer " + token } } });
        await client.connect(transport);
        async function call(name: string, args: Record<string, unknown> = {}, fail = false) {
            const result = await client.callTool({ name, arguments: args });
            const text = (result.content as any)[0].text;
            assert.equal(Boolean(result.isError), fail, name + (result.isError ? ": " + text : ""));
            return fail ? text : JSON.parse(text);
        }
        const submit = (previewId: string, fail = false) => call("confirm_action", { previewId, decision: "submit" }, fail);
        return { call, submit, transport, client };
    }
    async function issue(allow: boolean) {
        const start = await authorize();
        assert.equal(start.status, 303);
        assert.equal(start.headers.has("set-cookie"), false);
        const location = new URL(start.headers.get("location")!);
        const proof = location.hash.slice(1);
        assert.ok(proof);
        const returnTo = location.pathname + location.search + location.hash;
        const login = await fetch(origin + "/api/auth/login?" + new URLSearchParams({ returnTo }), { headers: { Cookie: "creativeone=" + alice }, redirect: "manual" });
        assert.equal(login.headers.get("location"), returnTo);
        const path = "requests/" + location.searchParams.get("request");
        assert.equal((await web(path)).status, 404);
        assert.equal((await fetch(origin + "/api/mcp/" + path, { headers: { "X-MCP-Request": proof } })).status, 401);
        assert.equal((await web(path, "POST", { allow }, "wrong")).status, 404);
        // An initial view or reload in Bob's browser must not reserve the request for Bob.
        for (const user of [bob, bob, alice]) {
            const view = await web(path, "GET", undefined, proof, user);
            assert.equal(view.status, 200);
            assert.equal((await view.json() as any).clientId, client_id);
        }
        assert.equal((await web(path, "POST", { allow }, proof, alice, "csrf-" + bob)).status, 403);
        const approval = await web(path, "POST", { allow }, proof);
        assert.equal(approval.status, 200);
        assert.equal((await web(path, "GET", undefined, proof, bob)).status, 404);
        assert.equal((await web(path, "POST", { allow: !allow }, proof, bob)).status, 404);
        const callback = new URL((await approval.json() as any).redirect);
        assert.equal(callback.searchParams.get("state"), params.state);
        if (!allow) { assert.equal(callback.searchParams.get("error"), "access_denied"); return; }
        const exchange = { grant_type: "authorization_code", code: callback.searchParams.get("code")!, code_verifier, redirect_uri };
        assert.equal((await token({ ...exchange, code_verifier: code_verifier.split("").reverse().join("") })).status, 400);
        assert.equal((await token({ ...exchange, resource: origin + "/wrong" })).status, 400);
        assert.equal((await token({ ...exchange, redirect_uri: "https://wrong.test/" })).status, 400);
        const response = await token(exchange);
        assert.equal(response.status, 200);
        assert.equal((await token(exchange)).status, 400);
        return await response.json() as any;
    }
    try {
        const challenge = await fetch(endpoint, { headers: { Cookie: "creativeone=" + alice } });
        assert.equal(challenge.status, 401);
        assert.match(challenge.headers.get("www-authenticate")!, /oauth-protected-resource\/mcp/);
        assert.equal((await (await fetch(origin + "/.well-known/oauth-protected-resource/mcp")).json() as any).resource, resource);
        assert.equal((await (await fetch(origin + "/.well-known/oauth-authorization-server")).json() as any).issuer, origin);
        assert.equal((await fetch(endpoint, { headers: { Origin: "https://bad.test" } })).status, 403);
        assert.equal((await register("http://attacker.test/callback")).status, 400);
        assert.equal((await authorize({ redirect_uri: "https://bad.test/" })).status, 400);
        assert.equal((await authorize({ client_id: "https://127.0.0.1/private" })).status, 400);
        assert.equal((await authorize({ client_id: "https://localhost/metadata" })).status, 400);
        if (env.MCP_CLIENT_METADATA_ENABLED) {
            const client_id = "https://client.example.test/mcp/client.json";
            const internal = new Agent();
            internal.dispatch = internal.dispatch.bind(internal);
            const network = new MockAgent({ agent: internal });
            network.disableNetConnect();
            const route = () => network.get("https://client.example.test").intercept({ path: "/mcp/client.json" });
            const metadata = { client_id, client_name: "Example", redirect_uris: ["http://127.0.0.1/callback"], token_endpoint_auth_method: "none" };
            const headers = { headers: { "content-type": "application/json" } };
            const dispatch = mock.method(Agent.prototype, "dispatch", network.dispatch.bind(network));
            try {
                route().reply(200, { ...metadata, client_id: "other" }, headers);
                assert.equal((await authorize({ client_id })).status, 400);
                route().reply(200, metadata, headers);
                assert.equal((await authorize({ client_id })).status, 303);
                network.assertNoPendingInterceptors();
            } finally { dispatch.mock.restore(); await network.close(); }
        }
        const stale = new URL((await authorize()).headers.get("location")!);
        const staleId = stale.searchParams.get("request");
        await db.query("UPDATE mcp_authorizations SET expires_at=now() WHERE id=$1", [staleId]);
        assert.equal((await web("requests/" + staleId, "GET", undefined, stale.hash.slice(1))).status, 404);
        assert.equal((await web("requests/" + staleId, "POST", { allow: true }, stale.hash.slice(1))).status, 404);
        const race = new URL((await authorize()).headers.get("location")!);
        const pathForRace = "requests/" + race.searchParams.get("request");
        const decisions = await Promise.all([alice, bob].map(user =>
            web(pathForRace, "POST", { allow: user === alice }, race.hash.slice(1), user)));
        assert.deepEqual(decisions.map(response => response.status).sort(), [200, 404]);
        await issue(false);
        const first = await issue(true);
        assert.equal((await db.query("SELECT user_id FROM mcp_grants WHERE client_id=$1", [client_id])).rows[0].user_id, alice);
        const refresh = { grant_type: "refresh_token", refresh_token: first.refresh_token };
        const rotated = await token(refresh);
        assert.equal(rotated.status, 200);
        const next = await rotated.json() as any;
        assert.notEqual(next.refresh_token, first.refresh_token);
        assert.equal((await probe(first.access_token)).status, 401);
        assert.equal((await token(refresh)).status, 400);
        assert.equal((await probe(next.access_token)).status, 401);
        const { access_token } = await issue(true);
        assert.equal((await fetch(base + "/me", { headers: { Authorization: "Bearer " + access_token } })).status, 401);
        const chat = await connect(access_token);
        assert.equal((await probe(pat, chat.transport.sessionId)).status, 404);
        const formClient = await connect(pat, true);
        const { models } = await chat.call("list_models");
        const tools = (await chat.client.listTools()).tools.map(t => t.name);
        assert.ok(["confirm_action", "upload_reference", "get_model_price", "preview_output"].every(name => tools.includes(name)));
        const describeFile = (kind: keyof typeof files, fileName: string) => ({
            fileName, kind, bytes: files[kind].length, sha256: createHash("sha256").update(files[kind]).digest("hex"),
        });
        const image = describeFile("image", "晨光 01.png");
        const put = (ticket: { url: string; method: string; headers: Record<string, string> }, data: Buffer) =>
            fetch(ticket.url, { method: ticket.method, headers: ticket.headers, body: new Uint8Array(data), redirect: "error" });
        await chat.call("upload_reference", { ...image, fileName: "../test.png" }, true);
        assert.equal((await chat.call("upload_reference", { ...image, bytes: env.MAX_REFERENCE_IMAGE_BYTES+1 })).status, "rejected");
        const declined = await chat.call("upload_reference", image);
        assert.equal(declined.status, "awaiting_confirmation");
        assert.equal(declined.url, undefined);
        assert.equal((await chat.call("confirm_action", { previewId: declined.previewId, decision: "cancel" })).status, "cancelled");
        await chat.call("confirm_action", { previewId: declined.previewId, decision: "submit" }, true);
        const request = await chat.call("upload_reference", image);
        const decision = { previewId: request.previewId, decision: "submit" };
        await formClient.call("confirm_action", decision, true);
        const ticket = await chat.call("confirm_action", decision);
        await chat.call("confirm_action", decision, true);
        assert.equal(ticket.status, "awaiting_upload");
        assert.equal(ticket.method, "PUT");
        assert.equal(ticket.expiresIn, 600);
        assert.equal((await readAssets(alice)).length, 0);
        const transfers = await Promise.all([put(ticket, files.image), put(ticket, files.image)]);
        assert.deepEqual(transfers.map(r => r.status).sort(), [201, 404]);
        const uploaded = await transfers.find(r => r.ok)!.json() as any;
        assert.equal(uploaded.kind, "image");
        assert.equal((await readAssets(alice))[0].id, uploaded.assetId);
        assert.equal((await readAssets(bob)).length, 0);
        const form = new FormData();
        form.append("file", new Blob([new Uint8Array(files.image)], { type: "image/png" }), "other.png");
        form.append("title", "other.png");
        form.append("source", "导入");
        const reused = await (await fetch(origin + "/api/files/archive", { method: "POST", headers: {
            Cookie: "creativeone=" + alice, Origin: origin, "X-CSRF-Token": "csrf-" + alice,
        }, body: form })).json() as any;
        assert.equal(reused.reused, true);
        assert.equal(reused.referenceId, uploaded.id);
        assert.equal(reused.asset.title, image.fileName);
        const uploadPreview = await formClient.call("upload_reference", image);
        assert.equal(uploadPreview.status, "awaiting_confirmation");
        assert.equal(uploadPreview.url, undefined);
        const replacementUpload = await formClient.call("upload_reference", image);
        await formClient.submit(uploadPreview.previewId, true);
        const once = await formClient.submit(replacementUpload.previewId);
        assert.equal((await put(once, Buffer.alloc(files.image.length))).status, 422);
        assert.equal((await put(once, files.image)).status, 404);
        const wrongSize = await formClient.submit((await formClient.call("upload_reference", image)).previewId);
        assert.equal((await put(wrongSize, files.image.subarray(1))).status, 422);
        assert.equal((await put(wrongSize, files.image)).status, 404);
        const wrongKind = await formClient.submit((await formClient.call("upload_reference", { ...image, kind: "video" })).previewId);
        assert.equal((await put(wrongKind, files.image)).status, 422);
        const staleUpload = await formClient.submit((await formClient.call("upload_reference", image)).previewId);
        const rawTicket = new URL(staleUpload.url).pathname.split("/").pop()!;
        const hashed = createHash("sha256").update(rawTicket).digest("hex");
        assert.equal((await db.query("UPDATE mcp_actions SET expires_at=now() WHERE id=$1", [hashed])).rowCount, 1);
        assert.equal((await put(staleUpload, files.image)).status, 404);
        for (const kind of ["video", "audio"] as const) {
            const data = describeFile(kind, kind === "audio" ? "demo.wav" : "demo.mp4");
            const preview = await formClient.call("upload_reference", data);
            assert.equal(preview.status, "awaiting_confirmation");
            const ready = await formClient.submit(preview.previewId);
            assert.equal(ready.status, "awaiting_upload");
            const result = await put(ready, files[kind]);
            assert.equal(result.status, 201);
            assert.equal((await result.json() as any).kind, kind);
        }
        assert.equal((await readAssets(alice)).length, 3);
        const input = async (kind: string, connection = chat) => {
            const model = models.find((m: any) => m.kind === kind && m.name === "demo-" + kind).id;
            const options = await connection.call("get_model_options", { model });
            return { model, operationId: options.operationId, ...(kind === "music" ? { mode: "song", description: "晨光" } : { preset: options.model.defaultPreset, prompt: "晨光" }) };
        };
        const img = { ...await input("image"), references: [uploaded.id] };
        const preview = await chat.call("generate_image", img);
        assert.equal(preview.status, "awaiting_confirmation");
        const price = await chat.call("get_model_price", { model: img.model });
        assert.equal(price.currency, "USD");
        assert.equal(price.tiers[0].condition, "2K");
        assert.equal(price.tiers[0].metrics[0].minAmount, "0.125000000000000001");
        assert.equal(price.tiers[0].metrics[0].maxAmount, "0.25");
        assert.doesNotMatch(JSON.stringify(price), /server-only|group/);
        assert.deepEqual(preview.details.报价, price);
        const confirm = { previewId: preview.previewId, decision: "submit" };
        await formClient.call("confirm_action", confirm, true);
        await chat.call("get_job", { operationId: img.operationId }, true);
        await chat.transport.terminateSession();
        await chat.client.close();
        const again = await connect(access_token);
        const done = await Promise.all([0, 1].map(() => again.client.callTool({ name: "confirm_action", arguments: confirm })));
        assert.equal(done.filter(r => !r.isError).length, 1);
        await again.call("confirm_action", confirm, true);
        const tasks = await db.query("SELECT id FROM generation_tasks WHERE integration_operation=$1", [img.operationId]);
        assert.equal(tasks.rowCount, 1);
        await executeMediaTask(tasks.rows[0].id);
        const job = await again.call("get_job", { operationId: img.operationId });
        assert.equal(job.status, "succeeded");
        const output = { operationId: img.operationId, outputId: job.outputs[0].id };
        assert.deepEqual(job.outputActions, [{ download: output, preview: output }]);
        assert.match(job.instructions, /download_output.*无需再次确认.*!\[生成图片\]/);
        assert.equal(job.worksUrl, origin + "/assets?view=tasks");
        const previewOnly = await again.call("get_job", { operationId: img.operationId, outputMode: "preview_only" });
        assert.deepEqual(previewOnly.outputActions, [{ preview: output }]);
        assert.equal((await again.call("get_job", { operationId: img.operationId, outputMode: "status_only" })).outputActions, undefined);
        const chatImage = await again.client.callTool({ name: "preview_output", arguments: output }) as CallToolResult;
        assert.ok(!chatImage.isError);
        const visual = chatImage.content.find(part => part.type === "image");
        assert.ok(visual && visual.mimeType === "image/webp");
        assert.equal((await sharp(Buffer.from(visual.data, "base64")).metadata()).format, "webp");
        await again.call("preview_output", { ...output, outputId: randomUUID() }, true);
        assert.equal((await db.query("SELECT id FROM generation_tasks WHERE integration_operation=$1", [img.operationId])).rowCount, 1);
        const link = await again.call("download_output", job.outputActions[0].download);
        assert.equal(link.method, "GET");
        assert.match(link.instructions, /SHA-256.*可写工作区/);
        const download = await fetch(link.url, { method: link.method, redirect: "error" });
        assert.equal(download.headers.get("content-type"), "image/png");
        const downloaded = Buffer.from(await download.arrayBuffer());
        assert.equal(downloaded.length, link.bytes);
        assert.equal(createHash("sha256").update(downloaded).digest("hex"), link.sha256);
        const music = await input("music", formClient), video = await input("video", formClient);
        const musicPreview = await formClient.call("generate_music", music);
        const videoPreview = await formClient.call("generate_video", video);
        assert.equal(musicPreview.status, "awaiting_confirmation");
        assert.equal(videoPreview.status, "awaiting_confirmation");
        assert.equal(musicPreview.details.报价.status, "partial");
        assert.equal(videoPreview.details.报价.status, "unavailable");
        assert.deepEqual(videoPreview.details.报价.tiers, []);
        assert.match(musicPreview.instructions, /聊天.*下一条/);
        await formClient.call("get_job", { operationId: music.operationId }, true);
        assert.equal((await formClient.submit(musicPreview.previewId)).operationId, music.operationId);
        await formClient.call("get_job", { operationId: video.operationId }, true);
        assert.equal((await formClient.call("confirm_action", { previewId: videoPreview.previewId, decision: "cancel" })).status, "cancelled");
        await formClient.submit(videoPreview.previewId, true);
        const expired = await formClient.call("generate_video", video);
        await db.query("UPDATE mcp_actions SET expires_at=now() WHERE id=$1", [expired.previewId]);
        await formClient.submit(expired.previewId, true);
        const fresh = await formClient.call("generate_video", video);
        assert.equal(fresh.status, "awaiting_confirmation");
        assert.equal((await formClient.submit(fresh.previewId)).status, "queued");
        assert.equal(formRequests, 0);
        const pending = await again.call("generate_image", { ...img, operationId: randomUUID() });
        const beforeRevoke = await again.call("upload_reference", image);
        const revokedUpload = await again.call("confirm_action", { previewId: beforeRevoke.previewId, decision: "submit" });
        const slowPreview = await again.call("upload_reference", { ...image, fileName: "slow.png" });
        const slow = await again.call("confirm_action", { previewId: slowPreview.previewId, decision: "submit" });
        const partial = httpRequest(slow.url, { method: slow.method, headers: slow.headers });
        t.after(() => { partial.destroy(); });
        const completed = new Promise<number | undefined>(resolve => {
            partial.on("response", res => { res.resume(); resolve(res.statusCode); });
            partial.on("error", () => resolve(undefined));
        });
        partial.write(files.image.subarray(0, 1));
        const slowHash = createHash("sha256").update(new URL(slow.url).pathname.split("/").pop()!).digest("hex");
        await t.waitFor(async () => {
            assert.equal((await db.query("SELECT 1 FROM mcp_actions WHERE id=$1", [slowHash])).rowCount, 0);
        });
        const grants = (await (await web("grants")).json() as any).grants;
        assert.equal(grants.length, 1);
        const path = "grants/" + grants[0].id;
        assert.equal((await web(path, "DELETE", undefined, "", bob)).status, 404);
        assert.equal((await web(path, "DELETE")).status, 200);
        partial.end(files.image.subarray(1));
        assert.equal(await completed, 404, "cannot archive after authorization was revoked mid-transfer");
        assert.equal((await probe(access_token, again.transport.sessionId)).status, 401);
        assert.equal((await fetch(link.url)).status, 404);
        assert.equal((await put(revokedUpload, files.image)).status, 404);
        assert.equal((await readAssets(alice)).length, 3, "revocation must not delete archived media");
        assert.equal((await db.query("SELECT id FROM mcp_actions WHERE id=$1", [pending.previewId])).rowCount, 0);
        const revoked = await issue(true);
        assert.equal((await token({ token: revoked.refresh_token }, "revoke")).status, 200);
        assert.equal((await probe(revoked.access_token)).status, 401);
        await formClient.transport.terminateSession();
        const invalid = () => register("http://bad.test/redirect");
        for (let i = 2; i < 20; i++) assert.equal((await invalid()).status, 400);
        assert.equal((await invalid()).status, 429);
    } finally {
        await Promise.all(clients.map(c => c.close()));
        loginSites.set(host, site);
        await db.query("UPDATE sessions SET origin=$1 WHERE user_id IN ($2,$3)", [site.origin, alice, bob]);
        await db.query("DELETE FROM mcp_clients WHERE id=$1", [client_id]);
    }
}
