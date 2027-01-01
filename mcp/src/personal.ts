import { Entry } from "@napi-rs/keyring";
import { z } from "zod";
import { keyringError, personalLoginHint, UserError } from "./auth.js";
import { CreativeApi } from "./client.js";

const token = z.string().regex(/^co_pat_\S+$/);
const credentials = z.object({ accessToken: token, subject: z.string().min(1), name: z.string() });
const exchange = z.object({
    secret: z.string().regex(/^co_pat_[A-Za-z0-9_-]{43}$/),
    user: z.object({ id: z.string().min(1), name: z.string().min(1) }),
});

export class PersonalLogin {
    constructor(
        readonly config: { origin: string },
        private readonly store: Pick<Entry, "getPassword" | "setPassword" | "deletePassword"> = new Entry("CreativeONE MCP PAT", config.origin),
    ) {}

    private read() {
        try { return this.store.getPassword(); }
        catch { throw keyringError(); }
    }

    async session() {
        const raw = this.read();
        if (!raw) throw new UserError(personalLoginHint);
        try { return credentials.parse(JSON.parse(raw)); }
        catch { throw new UserError("本地凭据无效。" + personalLoginHint); }
    }

    private replace(before: string | null, accessToken: string, { id, name }: { id: string; name: string }) {
        if (before !== this.read()) throw new UserError("本机登录已经变化，请重新确认账号");
        try { this.store.setPassword(JSON.stringify({ accessToken, subject: id, name })); }
        catch { throw keyringError(); }
    }

    // 仅由交互式终端调用。先验证，再替换原登录。
    async save(input: string, signal: AbortSignal) {
        const accessToken = input.trim();
        if (!token.safeParse(accessToken).success) throw new UserError("请使用 CreativeONE 个人令牌。" + personalLoginHint);
        const before = this.read();
        const user = await new CreativeApi(this.config.origin, accessToken, signal).me();
        signal.throwIfAborted();
        this.replace(before, accessToken, user);
    }

    async pair(input: string) {
        const code = input.trim();
        if (!/^co_setup_[A-Za-z0-9_-]{43}$/.test(code)) throw new UserError("请仅传入 CreativeONE 一次性授权码");
        const before = this.read();
        const response = await fetch(`${this.config.origin}/api/mcp/setup/exchange`, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }), redirect: "error",
        }).catch(() => null);
        if (response?.status === 401) throw new UserError("授权码已失效、已使用或站点不匹配，请在网页「MCP 接入」核对授权记录");
        try {
            if (response?.status !== 200) throw new Error();
            const { secret, user } = exchange.parse(await response.json());
            if ([secret, code].some(value => user.name.includes(value) || user.id.includes(value))) throw new Error();
            this.replace(before, secret, user);
        } catch {
            // The server may already have consumed the code. Never replay it or expose its response.
            throw new UserError("未能确认兑换结果或保存登录。请勿重试原授权码，请在网页「MCP 接入」检查并撤销本次记录后重新复制");
        }
    }

    // MCP login 不接收凭据，仅检查已保存的账号，其他请求由服务端逐次鉴权。
    async login(signal: AbortSignal) {
        const { accessToken, subject } = await this.session();
        const user = await new CreativeApi(this.config.origin, accessToken, signal, subject).me();
        if (user.id !== subject || (await this.session()).accessToken !== accessToken) throw new UserError("本机登录已经变化，请重新确认账号");
        return user;
    }

    logout() {
        try { this.store.deletePassword(); }
        catch { throw keyringError(); }
    }
}
