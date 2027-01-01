import { createHash } from "node:crypto";
import { Entry } from "@napi-rs/keyring";
import * as oidc from "openid-client";
import open from "open";
import { z } from "zod";

export class UserError extends Error {}

type DeviceConfig = { origin: string; issuer: string; discovery: string; clientId: string };
const credentials = z.object({
    accessToken: z.string().min(1), refreshToken: z.string().optional(), expiresAt: z.number().optional(),
    subject: z.string().min(1), name: z.string(),
});
type Session = z.infer<typeof credentials>;
type Tokens = Awaited<ReturnType<typeof oidc.pollDeviceAuthorizationGrant>>;

function https(value: string, origin?: string) {
    const url = URL.parse(value);
    if (!url || url.protocol !== "https:" || url.username || url.password || url.hash || origin && origin !== url.origin)
        throw new UserError("请检查 HTTPS 地址及 IDONE 同源配置");
    return url;
}

export function settings(env = process.env): DeviceConfig | { origin: string } {
    const origin = env.CREATIVEONE_ORIGIN, issuer = env.IDONE_ISSUER, clientId = env.CREATIVEONE_MCP_CLIENT_ID;
    if (!origin || https(origin).origin !== origin) throw new UserError("请配置 CREATIVEONE_ORIGIN，仅填写 HTTPS 源，不带路径或末尾斜线");
    if (clientId === undefined) return { origin };
    if (!clientId.trim() || !issuer || https(issuer).origin !== issuer) throw new UserError("设备登录需配置 CREATIVEONE_MCP_CLIENT_ID 和 IDONE_ISSUER");
    const discovery = env.IDONE_DISCOVERY_URL || issuer;
    https(discovery, issuer);
    return { origin, issuer, clientId, discovery };
}

const signIn = () => new UserError("请调用 login，通过 IDONE 登录后继续");
export const keyringError = () => new UserError("无法使用系统钥匙串，请解锁或启用系统凭据存储");
export const personalLoginHint = "请在 CreativeONE 网页「MCP 接入」创建个人令牌，然后在本机交互终端运行 creativeone-mcp login。请勿在对话中发送令牌。";

export class DeviceLogin {
    private refresh?: Promise<Session>;
    private signingIn = false;
    constructor(
        readonly config: DeviceConfig,
        private readonly store: Pick<Entry, "getPassword" | "setPassword" | "deletePassword"> =
            new Entry("CreativeONE MCP", createHash("sha256").update(JSON.stringify(config)).digest("hex")),
        private readonly browse: (url: string) => Promise<unknown> = open,
    ) {}

    private async provider() {
        const { discovery, issuer, clientId } = this.config;
        const provider = await oidc.discovery(https(discovery, issuer), clientId, undefined, oidc.None());
        const metadata = provider.serverMetadata();
        if (metadata.issuer !== issuer) throw new UserError("IDONE 发现文档的 issuer 不匹配");
        for (const url of [metadata.device_authorization_endpoint, metadata.token_endpoint, metadata.jwks_uri, metadata.userinfo_endpoint])
            https(url || "", issuer);
        oidc.enableNonRepudiationChecks(provider);
        return provider;
    }

    private read() {
        try { return this.store.getPassword(); }
        catch { throw keyringError(); }
    }

    private async save(provider: oidc.Configuration, tokens: Tokens, before: string | null, signal?: AbortSignal, previous?: Session) {
        const subject = tokens.claims()?.sub ?? previous?.subject;
        if (!subject) throw new UserError("IDONE 登录缺少有效的 ID Token");
        const info = await oidc.fetchUserInfo(provider, tokens.access_token, subject);
        if (info.iss !== this.config.issuer || previous && info.sub !== previous.subject || this.read() !== before)
            throw new UserError("IDONE 账号或登录状态已变化，请重新登录");
        const session = credentials.parse({
            accessToken: tokens.access_token, refreshToken: tokens.refresh_token || previous?.refreshToken,
            expiresAt: tokens.expires_in === undefined ? undefined : Date.now() + tokens.expires_in * 1000,
            subject: info.sub, name: info.name || info.preferred_username || info.sub,
        });
        signal?.throwIfAborted();
        try { this.store.setPassword(JSON.stringify(session)); }
        catch { throw keyringError(); }
        return session;
    }

    async login(signal: AbortSignal) {
        if (this.signingIn) throw new UserError("已有登录正在进行，请在浏览器完成授权");
        this.signingIn = true;
        try {
            signal.throwIfAborted();
            const before = this.read();
            const provider = await this.provider();
            const grant = await oidc.initiateDeviceAuthorization(provider, { scope: "openid profile offline_access" });
            // IDONE 的 verification_uri 已包含设备确认信息，仅在系统浏览器打开。
            const url = https(grant.verification_uri_complete || grant.verification_uri, this.config.issuer);
            const pending = AbortSignal.any([signal, AbortSignal.timeout(grant.expires_in * 1000)]);
            pending.throwIfAborted();
            await this.browse(url.href);
            const tokens = await oidc.pollDeviceAuthorizationGrant(provider, grant, undefined, { signal: pending });
            return await this.save(provider, tokens, before, signal);
        } catch (error) {
            if (error instanceof UserError) throw error;
            if (signal.aborted || error instanceof oidc.ResponseBodyError && ["access_denied", "expired_token"].includes(error.error))
                throw new UserError("设备登录已取消、拒绝或过期，请重新调用 login");
            throw new UserError("IDONE 登录未完成，请检查网络、浏览器、公开客户端的设备登录权限和 Discovery 配置");
        } finally { this.signingIn = false; }
    }

    async session(): Promise<Session> {
        const raw = this.read();
        if (!raw) throw signIn();
        const stored = credentials.parse(JSON.parse(raw));
        if (stored.expiresAt === undefined || stored.expiresAt > Date.now()) return stored;
        if (!stored.refreshToken) throw signIn();
        if (!this.refresh) {
            this.refresh = this.renew(raw, stored).finally(() => { this.refresh = undefined; });
        }
        return this.refresh;
    }

    private async renew(raw: string, previous: Session) {
        try {
            const provider = await this.provider();
            const tokens = await oidc.refreshTokenGrant(provider, previous.refreshToken!);
            return await this.save(provider, tokens, raw, undefined, previous);
        } catch (error) {
            // 另一客户端可能已完成同一账号的刷新，只接纳仍有效的新凭据。
            const updated = this.read();
            if (updated && updated !== raw) {
                const current = credentials.parse(JSON.parse(updated));
                if (current.subject === previous.subject && current.expiresAt && current.expiresAt > Date.now()) return current;
            }
            if (error instanceof UserError) throw error;
            if (error instanceof oidc.ResponseBodyError && ["invalid_grant", "invalid_client", "unauthorized_client"].includes(error.error)) throw signIn();
            throw new UserError("IDONE 刷新未完成，请检查网络或重新调用 login");
        }
    }

    logout() {
        try { this.store.deletePassword(); }
        catch { throw keyringError(); }
    }
}
