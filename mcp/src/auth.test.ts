import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { DeviceLogin, settings } from "./auth.js";

const issuer = "https://id.test";
const config = { origin: "https://creative.test", issuer, discovery: issuer + "/.well-known/mcp/openid-configuration", clientId: "public-mcp" };
const deviceGrant = "urn:ietf:params:oauth:grant-type:device_code";
const verification = issuer + "/login/oauth/device/ABCD?cancelToken=mock";
const key = await generateKeyPair("RS256");
const jwk = { ...await exportJWK(key.publicKey), kid: "test", alg: "RS256", use: "sig" };

function setup(t: TestContext) {
    let raw: string | null = null;
    const store = {
        getPassword: () => raw,
        setPassword(value: string) { raw = value; },
        deletePassword() { const existed = raw !== null; raw = null; return existed; },
    };
    const state = { discoveryIssuer: issuer, userIssuer: issuer, verification, subject: "alice", cancel: false, deny: false, pending: false, invalidSignature: false };
    const opened: string[] = [], grants: string[] = [], userInfo: string[] = [];
    const controller = new AbortController();
    const fetchMock: typeof fetch = async (input, init) => {
        const req = new Request(input, init);
        if (req.url === config.discovery) return Response.json({
            issuer: state.discoveryIssuer, device_authorization_endpoint: issuer + "/device", token_endpoint: issuer + "/token",
            userinfo_endpoint: issuer + "/userinfo", jwks_uri: issuer + "/jwks", authorization_endpoint: issuer + "/authorize",
            grant_types_supported: [deviceGrant, "refresh_token"], token_endpoint_auth_methods_supported: ["none"],
        });
        if (req.url === issuer + "/jwks") return Response.json({ keys: [jwk] });
        if (req.url === issuer + "/userinfo") {
            userInfo.push(req.headers.get("authorization") || "");
            return Response.json({ iss: state.userIssuer, sub: state.subject, aud: config.clientId, name: "Alice", preferred_username: "Alice" });
        }
        assert.equal(req.method, "POST");
        const form = new URLSearchParams(await req.text());
        assert.equal(form.get("client_id"), config.clientId);
        assert.equal(form.has("client_secret"), false);
        assert.equal(req.headers.has("authorization"), false);
        if (req.url === issuer + "/device") {
            return Response.json({ verification_uri: state.verification, user_code: "ABCD", device_code: "test-code", interval: 0.01, expires_in: 60 });
        }
        assert.equal(req.url, issuer + "/token");
        const grant = form.get("grant_type")!;
        grants.push(grant);
        if (grant === deviceGrant) {
            assert.equal(form.get("device_code"), "test-code");
            if (state.deny) return Response.json({ error: "access_denied" }, { status: 400 });
            if (state.pending && grants.length === 1) return Response.json({ error: "authorization_pending" }, { status: 400 });
        } else {
            assert.equal(grant, "refresh_token");
            assert.equal(form.get("refresh_token"), "refresh-1");
        }
        const id = grant === deviceGrant ? 1 : 2;
        const idToken = id === 1 ? await new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: "test" })
            .setIssuer(issuer).setSubject("alice").setAudience(config.clientId).setIssuedAt().setExpirationTime("1h")
            .sign(state.invalidSignature ? (await generateKeyPair("RS256")).privateKey : key.privateKey) : undefined;
        return Response.json({ access_token: "access-" + id, refresh_token: "refresh-" + id, id_token: idToken, token_type: "Bearer", expires_in: 3600 });
    };
    t.mock.method(globalThis, "fetch", fetchMock);
    const auth = new DeviceLogin(config, store, async url => {
        opened.push(url);
        if (state.cancel) controller.abort();
    });
    const expire = () => {
        const later = Date.now() + 3601_000;
        t.mock.method(Date, "now", () => later);
    };
    return { auth, store, state, opened, grants, userInfo, expire, login: () => auth.login(controller.signal) };
}

test("公开客户端通过设备码登录，等待确认后用 UserInfo 验证身份，过期刷新并轮换令牌，退出清除凭据", async t => {
    const { auth, store, state, opened, grants, userInfo, expire, login } = setup(t);
    state.pending = true;
    const user = await login();
    assert.equal(user.subject, "alice");
    assert.equal(user.name, "Alice");
    assert.deepEqual(opened, [verification]);
    assert.equal((await auth.session()).accessToken, "access-1");
    expire();
    const [refreshed, concurrent] = await Promise.all([auth.session(), auth.session()]);
    assert.deepEqual(concurrent, refreshed);
    assert.equal(refreshed.accessToken, "access-2");
    assert.equal(refreshed.refreshToken, "refresh-2");
    assert.deepEqual(grants, [deviceGrant, deviceGrant, "refresh_token"]);
    assert.deepEqual(userInfo, ["Bearer access-1", "Bearer access-2"]);
    await auth.logout();
    assert.equal(store.getPassword(), null);
    await assert.rejects(auth.session());
});

test("刷新后身份变化时拒绝切换账号", async t => {
    const { auth, state, store, userInfo, expire, login } = setup(t);
    await login();
    state.subject = "bob";
    expire();
    await assert.rejects(auth.session());
    assert.deepEqual(userInfo, ["Bearer access-1", "Bearer access-2"]);
    assert.doesNotMatch(store.getPassword() ?? "", /bob|access-2/);
});

test("两个客户端同时刷新时复用同账号已完成的刷新", async t => {
    const { auth, store, expire, login } = setup(t);
    await login();
    expire();
    const second = new DeviceLogin(config, store);
    const [a, b] = await Promise.all([auth.session(), second.session()]);
    assert.deepEqual(a, b);
    assert.equal(a.accessToken, "access-2");
});

test("退出后未完成的刷新不能恢复凭据", async t => {
    const { auth, store, expire, login } = setup(t);
    await login();
    expire();
    const pending = auth.session();
    auth.logout();
    await assert.rejects(pending);
    assert.equal(store.getPassword(), null);
});

test("只配 CreativeONE 时默认使用个人令牌，显式选用设备登录时配置错误不得回退", () => {
    assert.deepEqual(settings({ CREATIVEONE_ORIGIN: config.origin }), { origin: config.origin });
    assert.deepEqual(settings({ CREATIVEONE_ORIGIN: config.origin, IDONE_ISSUER: issuer }), { origin: config.origin });
    assert.throws(() => settings({ CREATIVEONE_ORIGIN: config.origin, CREATIVEONE_MCP_CLIENT_ID: config.clientId }));
    assert.throws(() => settings({ CREATIVEONE_ORIGIN: "https://secret@creative.test" }));
    const env = { CREATIVEONE_ORIGIN: config.origin, IDONE_ISSUER: issuer, CREATIVEONE_MCP_CLIENT_ID: config.clientId, IDONE_DISCOVERY_URL: config.discovery };
    assert.deepEqual(settings(env), config);
    for (const change of [{ CREATIVEONE_ORIGIN: "http://creative.test" }, { IDONE_ISSUER: "https://secret@id.test" }, { IDONE_DISCOVERY_URL: "https://other.test" }, { CREATIVEONE_MCP_CLIENT_ID: "" }]) {
        assert.throws(() => settings({ ...env, ...change }));
    }
});

for (const failure of ["discoveryIssuer", "userIssuer", "verification", "cancel", "deny", "invalidSignature"] as const) {
    test(`设备登录失败时不保存凭据（${failure}）`, async t => {
        const { state, opened, grants, userInfo, store, login } = setup(t);
        if (failure === "cancel" || failure === "deny" || failure === "invalidSignature") state[failure] = true;
        else state[failure] = "https://other.test";
        await assert.rejects(login());
        assert.equal(store.getPassword(), null);
        assert.deepEqual(opened, failure === "discoveryIssuer" || failure === "verification" ? [] : [verification]);
        assert.deepEqual(grants, failure === "deny" || failure === "userIssuer" || failure === "invalidSignature" ? [deviceGrant] : []);
        assert.deepEqual(userInfo, failure === "userIssuer" ? ["Bearer access-1"] : []);
    });
}
