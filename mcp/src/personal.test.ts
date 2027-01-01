import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { PersonalLogin } from "./personal.js";

const origin = "https://creative.test";
const secret = "co_pat_test-secret";
const code = "co_setup_" + randomBytes(32).toString("base64url");
const paired = "co_pat_" + randomBytes(32).toString("base64url");
const signal = new AbortController().signal;

function setup(t: TestContext) {
    let raw: string | null = null;
    const store = {
        getPassword: () => raw,
        setPassword(value: string) { raw = value; },
        deletePassword() { const existed = raw !== null; raw = null; return existed; },
    };
    const auth = new PersonalLogin({ origin }, store);
    const state = { status: 200, id: "alice", name: "Alice", issued: paired, disconnected: false };
    const requests: Request[] = [];
    t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
        requests.push(new Request(input, init));
        if (state.disconnected) throw new Error(code);
        if (input === origin + "/api/mcp/setup/exchange") {
            return Response.json({ secret: state.issued, user: { id: state.id, name: state.name }, extra: code }, { status: state.status });
        }
        return Response.json(state.status === 200 ? { id: state.id, name: state.name, extra: secret }
            : { error: { code: "authentication_required", message: secret } }, { status: state.status });
    });
    return { auth, state, store, requests };
}

test("验证后才保存个人令牌，重新登录时绑定原账号，退出仅清除本机", async t => {
    const { auth, state, store, requests } = setup(t);
    await assert.rejects(auth.login(signal), /MCP 接入.*creativeone-mcp login/);
    for (const input of ["not-a-pat", "co_pat_", "co_pat_invalid secret"]) await assert.rejects(auth.save(input, signal), /个人令牌/);
    assert.equal(requests.length, 0);
    await auth.save(secret, signal);
    assert.deepEqual(await auth.session(), { subject: "alice", name: "Alice", accessToken: secret });
    assert.deepEqual(await auth.login(signal), { id: "alice", name: "Alice" });
    assert.equal(requests.length, 2);
    for (const req of requests) {
        assert.equal(req.url, origin + "/api/integrations/v1/me");
        assert.equal(req.method, "GET");
        assert.equal(req.redirect, "error");
        assert.equal(req.headers.get("authorization"), "Bearer " + secret);
    }
    assert.deepEqual(requests.map(req => req.headers.get("X-Expected-User")), [null, "alice"]);
    state.id = "bob";
    await assert.rejects(auth.login(signal), /登录已经变化/);
    auth.logout();
    assert.equal(store.getPassword(), null);
    await assert.rejects(auth.session(), /MCP 接入/);
    assert.equal(requests.length, 3);
});

test("拒绝未授权、回显令牌和非法身份，保留旧登录，异步校验不能恢复已退出的凭据", async t => {
    const { auth, state, store } = setup(t);
    await auth.save("co_pat_previous", signal);
    const before = store.getPassword();
    for (const change of [{ status: 401 }, { status: 200, name: secret }, { name: "Alice", id: "" }]) {
        Object.assign(state, change);
        await assert.rejects(auth.save(secret, signal), (error: Error) => {
            assert.doesNotMatch(error.message, /test-secret/);
            return true;
        });
        assert.equal(store.getPassword(), before);
    }
    state.id = "bob";
    const pending = auth.save(secret, signal);
    auth.logout();
    await assert.rejects(pending, /登录已经变化/);
    assert.equal(store.getPassword(), null);
});

test("pair 只通过本站 JSON POST 兑换一次性码，仅保存签发的账号和个人令牌", async t => {
    const { auth, requests, store, state } = setup(t);
    for (const invalid of [secret, code.slice(1), code + "x", code.slice(0, -1), code + "\n" + code]) {
        await assert.rejects(auth.pair(invalid), /一次性授权码/);
    }
    assert.equal(requests.length, 0);
    await auth.pair(code + "\n");
    assert.equal(requests.length, 1);
    const [req] = requests;
    assert.equal(req.url, origin + "/api/mcp/setup/exchange");
    assert.equal(req.method, "POST");
    assert.equal(req.redirect, "error");
    assert.equal(req.headers.get("Content-Type"), "application/json");
    assert.ok(!req.headers.has("Authorization") && !req.headers.has("Cookie"));
    assert.deepEqual(await req.json(), { code });
    assert.deepEqual(JSON.parse(store.getPassword()!), { accessToken: paired, subject: "alice", name: "Alice" });
    await auth.login(signal);
    assert.equal(requests[1].headers.get("Authorization"), "Bearer " + paired);
    assert.equal(requests[1].headers.get("X-Expected-User"), "alice");
    state.status = 401;
    await assert.rejects(auth.pair(code), /已失效、已使用或站点不匹配/);
    assert.equal((await auth.session()).accessToken, paired);
});

test("pair 不重兑、不回显响应，钥匙串不可用或并发退出时不覆盖凭据", async t => {
    const { auth, requests, state, store } = setup(t);
    store.setPassword("original");
    const read = t.mock.method(store, "getPassword", () => { throw new Error(code); });
    await assert.rejects(auth.pair(code), /钥匙串/);
    assert.equal(requests.length, 0);
    read.mock.restore();
    for (const change of [
        { disconnected: true }, { disconnected: false, status: 500 }, { status: 200, issued: code },
        { issued: paired, id: "" }, { id: "alice", name: paired }, { name: code },
    ]) {
        Object.assign(state, change);
        const before = requests.length;
        await assert.rejects(auth.pair(code), (error: Error) => {
            assert.ok(!error.message.includes(code) && !error.message.includes(paired));
            assert.match(error.message, /撤销/);
            return true;
        });
        assert.equal(requests.length, before + 1);
        assert.equal(store.getPassword(), "original");
    }
    state.name = "Alice";
    const pending = auth.pair(code);
    auth.logout();
    await assert.rejects(pending, /撤销/);
    assert.equal(store.getPassword(), null);
    store.setPassword("other");
    t.mock.method(store, "setPassword", () => { throw new Error(paired); });
    await assert.rejects(auth.pair(code), /撤销/);
    assert.equal(store.getPassword(), "other");
});

test("终端登录拒绝参数和管道输入，不回显令牌", () => {
    const cli = fileURLToPath(new URL("../creativeone.mjs", import.meta.url));
    for (const [command, ...args] of [["login", secret], ["login"], ["pair", code], ["pair"]]) {
        const result = spawnSync(process.execPath, [cli, command, ...args], {
            input: secret, encoding: "utf8", env: { CREATIVEONE_ORIGIN: origin, PATH: process.env.PATH },
        });
        assert.equal(result.status, 1);
        assert.equal(result.stdout, "");
        assert.match(result.stderr, args.length ? /命令行参数/ : command === "login" ? /交互终端/ : /一次性授权码/);
        assert.ok(!result.stderr.includes(code));
        assert.doesNotMatch(result.stderr, /test-secret/);
    }
});
