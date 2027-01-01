import { createHash, randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { Router, json, urlencoded, type Request, type RequestHandler } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { parse, serialize } from "cookie";
import { z } from "zod";
import { authorizationHandler, redirectUriMatches } from "@modelcontextprotocol/sdk/server/auth/handlers/authorize.js";
import { clientRegistrationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/register.js";
import { tokenHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/token.js";
import { revocationHandler } from "@modelcontextprotocol/sdk/server/auth/handlers/revoke.js";
import { InvalidGrantError, InvalidRequestError, InvalidScopeError, InvalidTargetError, InvalidTokenError } from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import { db, transaction } from "./db.js";
import { env, resolveLoginSite } from "./config.js";
import { HttpError, noCache, requireUuid } from "./http.js";
import { clientStore, validCallback } from "./mcp-clients.js";

export const digest = (raw: string) => createHash("sha256").update(raw).digest("hex");
export const secret = (type: string) => "co_mcp_" + type + "_" + randomBytes(32).toString("base64url");
export function siteOrigin(req: Request) {
    const site = resolveLoginSite(req.get("Host") || "");
    if (!site) throw new HttpError(400, "UNKNOWN_SITE");
    return site.origin;
}
const scopes = ["creative", "offline_access"];
const cookieName = (origin: string, id: string) => (origin.startsWith("https:") ? "__Host-" : "") + "mcp-" + id;
function browserCookie(origin: string, id: string, value: string) {
    return serialize(cookieName(origin, id), value, { path: "/", httpOnly: true, sameSite: "lax", secure: origin.startsWith("https:"), maxAge: value ? 600 : 0 });
}
function newTokens(scope: string) {
    return { access_token: secret("access"), refresh_token: secret("refresh"), token_type: "Bearer", expires_in: 3600, scope };
}

export async function accessGrant(origin: string, token: string) {
    if (!token.startsWith("co_mcp_access_")) return;
    return (await db.query(`SELECT u.*,g.id AS grant_id,g.client_id,g.scope,g.access_expires_at FROM mcp_grants g JOIN users u ON u.id=g.user_id
        WHERE g.origin=$1 AND g.access_hash=$2 AND g.access_expires_at>now() AND g.expires_at>now() AND u.issuer=$3`, [origin, digest(token), env.IDONE_ISSUER])).rows[0];
}

function provider(origin: string): OAuthServerProvider {
    const audience = origin + "/mcp";
    function checkResource(resource?: URL) {
        if (resource && resource.href !== audience) throw new InvalidTargetError("Invalid resource");
    }
    const validCode = "origin=$1 AND client_id=$2 AND code_hash=$3 AND expires_at>now()";
    return {
        clientsStore: clientStore(origin),
        async authorize(client, params, res) {
            checkResource(params.resource);
            if (params.scopes?.some(s => s && !scopes.includes(s))) throw new InvalidScopeError("Invalid scope");
            if (!validCallback(params.redirectUri) || !/^[A-Za-z0-9_-]{43}$/.test(params.codeChallenge)) throw new InvalidRequestError("Invalid callback or PKCE challenge");
            const id = randomUUID(), browser = secret("browser");
            await db.query("DELETE FROM mcp_authorizations WHERE expires_at<=now()");
            await db.query(`INSERT INTO mcp_authorizations(id,origin,client_id,name,browser_hash,params,expires_at)
                VALUES($1,$2,$3,$4,$5,$6,now()+interval '10 minutes')`, [id, origin, client.client_id, client.client_name, digest(browser), params]);
            res.append("Set-Cookie", browserCookie(origin, id, browser));
            res.redirect(303, origin + "/mcp-authorize?request=" + id);
        },
        async challengeForAuthorizationCode(client, code) {
            const row = (await db.query("SELECT params FROM mcp_authorizations WHERE " + validCode, [origin, client.client_id, digest(code)])).rows[0];
            if (!row) throw new InvalidGrantError("Invalid authorization code");
            return row.params.codeChallenge;
        },
        async exchangeAuthorizationCode(client, code, _, redirect, resource) {
            checkResource(resource);
            return transaction(async sql => {
                const row = (await sql.query("DELETE FROM mcp_authorizations WHERE " + validCode + " RETURNING *", [origin, client.client_id, digest(code)])).rows[0];
                if (!row || (redirect !== undefined && redirect !== row.params.redirectUri) || !client.redirect_uris.some(uri => redirectUriMatches(row.params.redirectUri, uri)))
                    throw new InvalidGrantError("Invalid authorization code or redirect");
                const tokens = newTokens(row.params.scopes?.includes("offline_access") ? "creative offline_access" : "creative");
                await sql.query("DELETE FROM mcp_grants WHERE expires_at<=now()");
                await sql.query(`INSERT INTO mcp_grants(id,origin,user_id,client_id,name,scope,access_hash,refresh_hash,access_expires_at,expires_at)
                    VALUES($1,$2,$3,$4,$5,$6,$7,$8,now()+interval '1 hour',now()+interval '30 days')`,
                    [randomUUID(), origin, row.user_id, client.client_id, row.name, tokens.scope, digest(tokens.access_token), digest(tokens.refresh_token)]);
                return tokens;
            });
        },
        async exchangeRefreshToken(client, refresh, requested, resource) {
            checkResource(resource);
            const args = [origin, client.client_id, digest(refresh)];
            const result = await transaction(async sql => {
                const grant = (await sql.query(`SELECT * FROM mcp_grants WHERE origin=$1 AND client_id=$2 AND refresh_hash=$3 AND expires_at>now() FOR UPDATE`, args)).rows[0];
                if (!grant) {
                    // Commit replay detection even though the OAuth response is invalid_grant.
                    await sql.query(`DELETE FROM mcp_grants WHERE origin=$1 AND client_id=$2 AND id IN (SELECT grant_id FROM mcp_used_refresh WHERE token_hash=$3)`, args);
                    return;
                }
                if (requested?.some(s => s && !grant.scope.split(" ").includes(s))) throw new InvalidScopeError("Invalid scope");
                const tokens = newTokens(grant.scope);
                await sql.query("INSERT INTO mcp_used_refresh(token_hash,grant_id) VALUES($1,$2)", [args[2], grant.id]);
                const row = (await sql.query(`UPDATE mcp_grants SET access_hash=$2,refresh_hash=$3,access_expires_at=least(expires_at,now()+interval '1 hour')
                    WHERE id=$1 RETURNING floor(extract(epoch FROM access_expires_at-now())) AS remaining`, [grant.id, digest(tokens.access_token), digest(tokens.refresh_token)])).rows[0];
                return { ...tokens, expires_in: Number(row.remaining) };
            });
            if (!result) throw new InvalidGrantError("Invalid refresh token");
            return result;
        },
        async verifyAccessToken(token) {
            const row = await accessGrant(origin, token);
            if (!row) throw new InvalidTokenError("Invalid access token");
            return { token, clientId: row.client_id, scopes: row.scope.split(" "), resource: new URL(audience), expiresAt: row.access_expires_at.getTime() / 1000 };
        },
        async revokeToken(client, { token }) {
            await db.query("DELETE FROM mcp_grants WHERE origin=$1 AND client_id=$2 AND (access_hash=$3 OR refresh_hash=$3)", [origin, client.client_id, digest(token)]);
        },
    };
}

export const oauthRouter = Router();
oauthRouter.get(["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"], noCache, (req, res) => {
    const origin = siteOrigin(req);
    res.set("Access-Control-Allow-Origin", "*").json({ resource: origin + "/mcp", authorization_servers: [origin], scopes_supported: scopes, bearer_methods_supported: ["header"] });
});
const base = "/api/mcp/oauth";
oauthRouter.get("/.well-known/oauth-authorization-server", noCache, (req, res) => {
    const origin = siteOrigin(req), url = origin + base;
    res.set("Access-Control-Allow-Origin", "*").json({
        issuer: origin, authorization_endpoint: url + "/authorize", token_endpoint: url + "/token", registration_endpoint: url + "/register",
        revocation_endpoint: url + "/revoke", response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
        scopes_supported: scopes, code_challenge_methods_supported: ["S256"], client_id_metadata_document_supported: env.MCP_CLIENT_METADATA_ENABLED,
        token_endpoint_auth_methods_supported: ["none"], revocation_endpoint_auth_methods_supported: ["none"],
    });
});
function limit(max: number, minutes = 15) {
    return rateLimit({
        windowMs: minutes * 60_000, limit: max, standardHeaders: true, legacyHeaders: false, message: { error: "too_many_requests" },
        keyGenerator(req) {
            const peer = req.socket.remoteAddress || "", real = req.get("X-Real-IP");
            return ipKeyGenerator(real && isIP(real) && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) ? real : peer);
        },
    });
}
const oauth = (handler: (options: { provider: OAuthServerProvider; rateLimit: false }) => RequestHandler): RequestHandler =>
    (req, res, next) => handler({ provider: provider(siteOrigin(req)), rateLimit: false })(req, res, next);
oauthRouter.use(base, (req, res, next) => {
    res.set("Referrer-Policy", "no-referrer");
    next();
});
oauthRouter.use(base + "/register", limit(20, 60), json({ limit: env.MAX_JSON_BYTES, inflate: false }), (req, res, next) => {
    clientRegistrationHandler({ clientsStore: clientStore(siteOrigin(req)), rateLimit: false, clientIdGeneration: false })(req, res, next);
});
const form = urlencoded({ extended: false, inflate: false, limit: env.MAX_JSON_BYTES });
oauthRouter.use(base + "/authorize", limit(100), form, oauth(authorizationHandler));
oauthRouter.use(base + "/token", limit(50), form, (req, res, next) => {
    if (req.body?.grant_type === "authorization_code" && !/^[A-Za-z0-9._~-]{43,128}$/.test(req.body.code_verifier)) {
        res.status(400).json({ error: "invalid_grant" });
        return;
    }
    next();
}, oauth(tokenHandler));
oauthRouter.use(base + "/revoke", limit(50), form, oauth(revocationHandler));

export const consentRouter = Router();
consentRouter.use((req, _res, next) => {
    if (req.get("Authorization") !== undefined) throw new HttpError(403, "FORBIDDEN");
    next();
});
function browserRequest(req: Request) {
    const id = requireUuid(req.params.id), origin = siteOrigin(req);
    return [id, origin, digest(parse(req.headers.cookie || "")[cookieName(origin, id)] || "")];
}
const pending = "id=$1 AND origin=$2 AND browser_hash=$3 AND code_hash IS NULL AND expires_at>now()";
consentRouter.get("/requests/:id", async (req, res) => {
    const row = (await db.query(`SELECT name, client_id AS "clientId", params->>'redirectUri' AS "redirectUri" FROM mcp_authorizations WHERE ` + pending, browserRequest(req))).rows[0];
    if (!row) throw new HttpError(404, "NOT_FOUND");
    res.json(row);
});
consentRouter.post("/requests/:id", async (req, res) => {
    const { allow } = z.strictObject({ allow: z.boolean() }).parse(req.body);
    const args = browserRequest(req), code = secret("code");
    const row = (allow
        ? await db.query(`UPDATE mcp_authorizations SET code_hash=$4,user_id=$5,expires_at=now()+interval '10 minutes' WHERE ${pending} RETURNING params`, [...args, digest(code), res.locals.user.id])
        : await db.query("DELETE FROM mcp_authorizations WHERE " + pending + " RETURNING params", args)).rows[0];
    if (!row) throw new HttpError(404, "NOT_FOUND");
    res.append("Set-Cookie", browserCookie(args[1], args[0], ""));
    const callback = new URL(row.params.redirectUri);
    callback.searchParams.set(allow ? "code" : "error", allow ? code : "access_denied");
    if (row.params.state !== undefined) callback.searchParams.set("state", row.params.state);
    res.json({ redirect: callback.href });
});
consentRouter.get("/grants", async (req, res) => {
    const { rows } = await db.query(`SELECT id,name,client_id AS "clientId",created_at AS "createdAt",expires_at AS "expiresAt" FROM mcp_grants
        WHERE user_id=$1 AND origin=$2 AND expires_at>now() ORDER BY created_at DESC`, [res.locals.user.id, siteOrigin(req)]);
    res.json({ grants: rows });
});
consentRouter.delete("/grants/:id", async (req, res) => {
    const result = await db.query("DELETE FROM mcp_grants WHERE id=$1 AND user_id=$2 AND origin=$3", [requireUuid(req.params.id), res.locals.user.id, siteOrigin(req)]);
    if (!result.rowCount) throw new HttpError(404, "NOT_FOUND");
    res.json({ ok: true });
});
