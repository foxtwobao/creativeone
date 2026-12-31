import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

Object.assign(process.env, {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://unused:unused@localhost/unused",
    APP_ORIGIN: "https://creative.test",
    APP_ORIGINS: '["https://creative.test"]',
    APP_DOMAIN_SUFFIXES: "",
    ENHANCER_BASE_URL: "https://reseller.test",
    IDONE_ISSUER: "https://idone.test",
    IDONE_DISCOVERY_URL: "",
    IDONE_CLIENT_ID: "creativeone",
    IDONE_CLIENT_SECRET: "private",
    ADMIN_SUBJECTS: "admin",
    MCP_ENABLED: "true",
    MCP_OAUTH_CLIENT_IDS: "creativeone-codex",
});

test("Cloud MCP exposes OAuth discovery and enforces token audience, identity, scopes, and ownership", async (t) => {
    const media = await mkdtemp(join(tmpdir(), "creativeone-mcp-test-"));
    process.env.MEDIA_DIR = media;
    t.after(() => rm(media, { recursive: true, force: true }));
    const [{ mcpMetadataRouter }, { mcpRouter }, { db }, { env }, { Client }, { StreamableHTTPClientTransport }] = await Promise.all([
        import("./mcp-auth.js"), import("./mcp.js"), import("./db.js"),
        import("./config.js"),
        import("@modelcontextprotocol/sdk/client/index.js"), import("@modelcontextprotocol/sdk/client/streamableHttp.js"),
    ]);
    const signingKey = await generateKeyPair("RS256");
    const foreignSigningKey = await generateKeyPair("RS256");
    const jwk = { ...await exportJWK(signingKey.publicKey), kid: "mcp-test", alg: "RS256", use: "sig" };
    const tokenSubjects = new Map<string, string>();
    const revokedTokens = new Set<string>();
    const realFetch = globalThis.fetch;
    const realQuery = db.query;
    const operationId = randomUUID();
    const outputId = randomUUID();
    const outputBytes = Buffer.from("creativeone-mcp-output");
    await writeFile(join(media, outputId), outputBytes);
    let taskHidden = false, fileDeleted = false, creativeAuthorized = true;
    let taskStatus = "pending";
    let userInfoSubject: string | undefined;
    let identityUnavailable = false;
    globalThis.fetch = async (input, init) => {
        const url = String(input);
        if (url === "https://idone.test/.well-known/openid-configuration") return Response.json({
            issuer: "https://idone.test",
            authorization_endpoint: "https://idone.test/authorize",
            token_endpoint: "https://idone.test/token",
            userinfo_endpoint: "https://idone.test/userinfo",
            jwks_uri: "https://idone.test/jwks",
            response_types_supported: ["code"],
            subject_types_supported: ["public"],
            id_token_signing_alg_values_supported: ["RS256"],
        });
        if (url === "https://idone.test/jwks") return Response.json({ keys: [jwk] });
        if (url === "https://idone.test/userinfo") {
            if (identityUnavailable) return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
            const auth = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)).get("Authorization");
            if (auth && revokedTokens.has(auth.slice("Bearer ".length))) return Response.json({ status: "error", msg: "token revoked" });
            return Response.json({ iss: "https://idone.test", sub: userInfoSubject ?? tokenSubjects.get(auth?.slice("Bearer ".length) || "") ?? "alice" });
        }
        assert.fail(`Unexpected network request: ${url}`);
    };
    db.query = (async (sql: string, values: unknown[] = []) => {
        if (sql.startsWith("SELECT * FROM users WHERE issuer=$1 AND subject=$2")) {
            return { rows: ["alice", "bob"].includes(String(values[1])) ? [{ id: values[1], issuer: "https://idone.test", subject: values[1], email_verified: true }] : [] };
        }
        if (sql.startsWith("SELECT 1 FROM key_bindings")) return { rows: creativeAuthorized ? [{ "?column?": 1 }] : [], rowCount: creativeAuthorized ? 1 : 0 };
        if (sql.startsWith("SELECT * FROM channels WHERE enabled")) return { rows: [], rowCount: 0 };
        if (sql.startsWith("SELECT * FROM generation_tasks WHERE user_id=$1 AND integration_operation=$2")) {
            const owned = values[0] === "alice";
            return { rows: owned && values[1] === operationId ? [{
                user_id: "alice", integration_operation: operationId, capability: "image", status: taskStatus,
                hidden_from_works: taskHidden, hidden_from_history: false,
                result: taskStatus === "succeeded" ? { data: [{ file: { url: "/api/files/image_files/result.png" } }] } : undefined,
            }] : [] };
        }
        if (sql.startsWith("SELECT * FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3")) {
            assert.deepEqual(values, ["alice", "image_files", "result.png"]);
            return { rows: fileDeleted ? [] : [{ disk_id: outputId, mime_type: "image/png", bytes: outputBytes.length }] };
        }
        if (sql.includes("FROM mcp_generation_requests")) return { rows: [], rowCount: 0 };
        assert.fail(`Unexpected query: ${sql}`);
    }) as typeof db.query;
    const app = express();
    app.use(mcpMetadataRouter);
    app.use("/api/mcp", mcpRouter);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const mcpFetch = (input: RequestInfo | URL, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
        const headers = Object.fromEntries(new Headers(init.headers).entries());
        const req = request(String(input), { method: init.method, headers: { host: "creative.test", ...headers } }, response => {
            const chunks: Buffer[] = [];
            response.on("data", chunk => chunks.push(chunk));
            response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: response.headers as HeadersInit })));
        });
        req.on("error", reject);
        if (typeof init.body === "string" || Buffer.isBuffer(init.body)) req.write(init.body);
        req.end();
    });
    t.after(async () => {
        await new Promise<void>(resolve => server.close(() => resolve()));
        db.query = realQuery;
        globalThis.fetch = realFetch;
    });

    const makeToken = async (options: { audience?: string; scope?: string; subject?: string; clientId?: string; expired?: boolean; revoked?: boolean; issuer?: string; tokenType?: string; invalidSignature?: boolean } = {}) => {
        const token = await new SignJWT({ client_id: options.clientId ?? "creativeone-codex", scope: options.scope ?? "creative:read creative:files" })
            .setProtectedHeader({ alg: "RS256", typ: options.tokenType ?? "at+jwt", kid: "mcp-test" })
            .setIssuer(options.issuer ?? "https://idone.test")
            .setAudience(options.audience ?? "https://creative.test/api/mcp")
            .setSubject(options.subject ?? "alice")
            .setJti(randomUUID())
            .setIssuedAt()
            .setExpirationTime(options.expired ? "-10m" : "5m")
            .sign(options.invalidSignature ? foreignSigningKey.privateKey : signingKey.privateKey);
        tokenSubjects.set(token, options.subject ?? "alice");
        if (options.revoked) revokedTokens.add(token);
        return token;
    };

    const initialize = (headers: Record<string, string> = {}) => mcpFetch(origin + "/api/mcp", {
        method: "POST",
        headers: { Accept: "application/json, text/event-stream", "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } }),
    });

    await t.test("discovery advertises the resource and rejects foreign hosts and origins", async () => {
        const metadataResponse = await mcpFetch(origin + "/.well-known/oauth-protected-resource/api/mcp");
        assert.equal(metadataResponse.status, 200);
        assert.match(metadataResponse.headers.get("cache-control")!, /no-store/);
        const resourceMetadata = await metadataResponse.json() as any;
        assert.equal(resourceMetadata.resource, "https://creative.test/api/mcp");
        assert.deepEqual(resourceMetadata.authorization_servers, ["https://idone.test"]);
        assert.deepEqual(resourceMetadata.scopes_supported, ["creative:read", "creative:generate", "creative:files", "creative:assets", "creative:assets:write", "canvas:read", "canvas:write"]);
        const foreignOrigin = await mcpFetch(origin + "/.well-known/oauth-protected-resource/api/mcp", { headers: { Origin: "https://other.test" } });
        assert.equal(foreignOrigin.status, 403);
        assert.equal((await initialize({ Host: "other.test" })).status, 404);
        assert.equal((await initialize({ Origin: "https://other.test" })).status, 403);
        const missingToken = await initialize({ Cookie: "__Host-creativeone=browser-session" });
        assert.equal(missingToken.status, 401);
        assert.match(missingToken.headers.get("www-authenticate")!, /oauth-protected-resource/);
    });

    await t.test("disabled MCP and an empty client allowlist close both entry points", async () => {
        const clientIds = env.MCP_OAUTH_CLIENT_IDS;
        try {
            env.MCP_ENABLED = "false";
            assert.equal((await initialize()).status, 404);
            assert.equal((await mcpFetch(origin + "/.well-known/oauth-protected-resource/api/mcp")).status, 404);
            env.MCP_ENABLED = "true";
            env.MCP_OAUTH_CLIENT_IDS = [];
            assert.equal((await initialize()).status, 404);
            assert.equal((await mcpFetch(origin + "/.well-known/oauth-protected-resource/api/mcp")).status, 404);
        } finally {
            env.MCP_ENABLED = "true";
            env.MCP_OAUTH_CLIENT_IDS = clientIds;
        }
    });

    const connect = async (token: string) => {
        const client = new Client({ name: "mcp-test", version: "1.0.0" });
        const transport = new StreamableHTTPClientTransport(new URL(origin + "/api/mcp"), {
            requestInit: { headers: { Authorization: `Bearer ${token}` } },
            fetch: mcpFetch,
        });
        try { await client.connect(transport); }
        catch (error) { await client.close(); throw error; }
        t.after(() => client.close());
        return client;
    };

    const token = await makeToken();
    const client = await connect(await makeToken());
    await t.test("SDK initialization, tools, capabilities, and task reads are read-only", async () => {
        assert.equal(client.getServerVersion()?.version, (await readFile(new URL("../../VERSION", import.meta.url), "utf8")).trim());
        const tools = await client.listTools();
        assert.deepEqual(tools.tools.map(tool => tool.name), ["creative_capabilities", "creative_get_job", "creative_get_output", "creative_get_asset_file"]);
        assert.ok(tools.tools.every(tool => tool.annotations?.readOnlyHint));
        const job = await client.callTool({ name: "creative_get_job", arguments: { operationId } });
        assert.equal((job.structuredContent as any).status, "queued");
        assert.equal((job.structuredContent as any).operationId, operationId);
        const catalog = await client.callTool({ name: "creative_capabilities", arguments: { kind: "image" } });
        assert.deepEqual((catalog.structuredContent as any).models, []);
        const invalid = await client.callTool({ name: "creative_get_job", arguments: { operationId, userId: "bob" } });
        assert.equal(invalid.isError, true);
    });

    const anotherUser = await connect(await makeToken({ subject: "bob" }));
    const filePath = `/api/mcp/files/jobs/${operationId}/outputs/${outputId}`;
    const download = (bearer = token, path = filePath) => mcpFetch(origin + path, { headers: { Authorization: `Bearer ${bearer}` } });
    await t.test("completed outputs download with OAuth and enforce account ownership", async () => {
        taskStatus = "succeeded";
        const result = await client.callTool({ name: "creative_get_output", arguments: { operationId, outputId } });
        const file = result.structuredContent as any;
        assert.equal(file.downloadUrl, "https://creative.test" + filePath);
        assert.equal(file.authentication, "oauth");
        assert.equal(file.path, undefined);
        const response = await download();
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("content-type"), "image/png");
        assert.match(response.headers.get("content-disposition")!, /^attachment/);
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), outputBytes);
        const privateJob = await anotherUser.callTool({ name: "creative_get_job", arguments: { operationId } });
        assert.deepEqual((privateJob.structuredContent as any).error, { code: "not_found" });
        const privateOutput = await anotherUser.callTool({ name: "creative_get_output", arguments: { operationId, outputId } });
        assert.deepEqual((privateOutput.structuredContent as any).error, { code: "not_found" });
        assert.equal((await download(await makeToken({ subject: "bob" }))).status, 404);
    });

    await t.test("file scope filters tools and produces an actionable HTTP challenge", async () => {
        const readToken = await makeToken({ scope: "creative:read" });
        const readClient = await connect(readToken);
        assert.deepEqual((await readClient.listTools()).tools.map(tool => tool.name), ["creative_capabilities", "creative_get_job"]);
        assert.equal((await readClient.callTool({ name: "creative_get_output", arguments: { operationId, outputId } })).isError, true);
        const response = await download(readToken);
        assert.equal(response.status, 403);
        assert.match(response.headers.get("www-authenticate")!, /resource_metadata=/);
        assert.match(response.headers.get("www-authenticate")!, /scope="creative:read creative:files"/);
    });

    await t.test("hidden tasks, deleted files, and malformed identifiers remain protected", async () => {
        taskHidden = true;
        assert.equal((await download()).status, 404);
        taskHidden = false;
        fileDeleted = true;
        assert.equal((await download()).status, 404);
        fileDeleted = false;
        assert.equal((await download(token, filePath.replace(outputId, "invalid-uuid"))).status, 400);
        await rm(join(media, outputId));
        assert.equal((await download()).status, 404);
        const job = await client.callTool({ name: "creative_get_job", arguments: { operationId } });
        assert.equal((job.structuredContent as any).errorCode, "output_unavailable");
        await writeFile(join(media, outputId), outputBytes);
    });

    await t.test("existing work remains readable after creation authorization is removed", async () => {
        creativeAuthorized = false;
        try {
            const catalog = await client.callTool({ name: "creative_capabilities", arguments: {} });
            assert.deepEqual((catalog.structuredContent as any).error, { code: "authorization_required" });
            const job = await client.callTool({ name: "creative_get_job", arguments: { operationId } });
            assert.equal((job.structuredContent as any).status, "succeeded");
            assert.equal((await download()).status, 200);
        } finally { creativeAuthorized = true; }
    });

    await t.test("invalid signatures, issuer, token type, audience, client, expiry, and revocation are rejected", async () => {
        for (const options of [
            { audience: "https://other.test/api/mcp" },
            { clientId: "unregistered-client" },
            { issuer: "https://other.test" },
            { tokenType: "JWT" },
            { invalidSignature: true },
            { expired: true },
            { revoked: true },
        ]) {
            const response = await initialize({ Authorization: `Bearer ${await makeToken(options)}` });
            assert.equal(response.status, 401, JSON.stringify(options));
            assert.match(response.headers.get("www-authenticate")!, /invalid_token/);
        }
        assert.equal((await initialize({ Authorization: `Bearer ${await makeToken({ scope: "creative:files" })}` })).status, 403);
        assert.equal((await initialize({ Authorization: `Bearer ${await makeToken({ subject: "unknown" })}` })).status, 403);
        assert.equal((await initialize({ Authorization: "Bearer malformed" })).status, 401);
    });

    await t.test("UserInfo mismatches reject identity and provider failures are retryable", async () => {
        userInfoSubject = "bob";
        assert.equal((await initialize({ Authorization: `Bearer ${token}` })).status, 401);
        userInfoSubject = undefined;
        identityUnavailable = true;
        assert.equal((await initialize({ Authorization: `Bearer ${token}` })).status, 503);
        identityUnavailable = false;
        revokedTokens.add(token);
        assert.equal((await download()).status, 401);
    });
});
