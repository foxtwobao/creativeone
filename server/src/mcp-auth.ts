import { Router, type RequestHandler, type ErrorRequestHandler } from "express";
import * as oauth from "oauth4webapi";
import { ZodError } from "zod";
import { getProvider } from "./auth.js";
import { creativeAccessUser } from "./creative-user-auth.js";
import { env, localOidc } from "./config.js";
import { HttpError, noCache } from "./http.js";

export const mcpResource = `${env.APP_ORIGIN}/api/mcp`;
const metadataUrl = `${env.APP_ORIGIN}/.well-known/oauth-protected-resource/api/mcp`;
export const mcpScopes = ["creative:read", "creative:generate", "creative:files", "creative:assets", "creative:assets:write", "canvas:read", "canvas:write"];

declare global { namespace Express { interface Locals { mcpScopes: Set<string>; mcpClientId: string; } } }

export const mcpSite: RequestHandler = (req, _res, next) => {
    if (env.MCP_ENABLED !== "true" || !env.MCP_OAUTH_CLIENT_IDS.length || req.get("Host") !== new URL(env.APP_ORIGIN).host) throw new HttpError(404, "not_found");
    if (req.get("Origin") && req.get("Origin") !== env.APP_ORIGIN) throw new HttpError(403, "forbidden");
    next();
};

export const mcpMetadataRouter = Router();
mcpMetadataRouter.get("/.well-known/oauth-protected-resource/api/mcp", noCache, mcpSite, (_req, res) => {
    res.json({
        resource: mcpResource,
        resource_name: "CreativeONE",
        authorization_servers: [env.IDONE_ISSUER],
        scopes_supported: mcpScopes,
        bearer_methods_supported: ["header"],
    });
});

export const requireMcpUser: RequestHandler = async (req, res, next) => {
    const token = /^Bearer ([^\s]+)$/i.exec(req.get("Authorization") || "")?.[1];
    if (!token) throw new HttpError(401, "authentication_required");
    let provider: Awaited<ReturnType<typeof getProvider>>;
    try { provider = await getProvider(); }
    catch { throw new HttpError(503, "authentication_unavailable"); }
    let claims: oauth.JWTAccessTokenClaims;
    try {
        // Validate the signed access-token profile and resource before consulting UserInfo.
        claims = await oauth.validateJwtAccessToken(
            provider.serverMetadata(),
            new Request(mcpResource, { method: req.method, headers: { Authorization: `Bearer ${token}` } }),
            mcpResource,
            { [oauth.allowInsecureRequests]: localOidc },
        );
    } catch (error) {
        if (error instanceof TypeError || error instanceof oauth.ResponseBodyError && error.status >= 500) throw new HttpError(503, "authentication_unavailable");
        throw new HttpError(401, "authentication_required");
    }
    if (!env.MCP_OAUTH_CLIENT_IDS.includes(claims.client_id)) throw new HttpError(401, "authentication_required");
    const scopes = new Set(typeof claims.scope === "string" ? claims.scope.split(" ").filter(Boolean) : []);
    if (!scopes.has("creative:read")) throw new HttpError(403, "insufficient_scope");
    res.locals.user = await creativeAccessUser(token, claims.sub);
    res.locals.mcpScopes = scopes;
    res.locals.mcpClientId = claims.client_id;
    next();
};

export const mcpErrors: ErrorRequestHandler = (error, req, res, _next) => {
    const status = error instanceof HttpError ? error.status : error instanceof ZodError || error.type === "entity.parse.failed" ? 400 : error.type === "entity.too.large" ? 413 : 500;
    const code = error instanceof HttpError ? error.code : status === 400 || status === 413 ? "invalid_request" : "service_unavailable";
    if (status === 401 || code === "insufficient_scope") {
        const scope = req.path.startsWith("/files/") ? "creative:read creative:files" : "creative:read";
        const details = code === "insufficient_scope" ? `, error="insufficient_scope", scope="${scope}"` : req.get("Authorization") ? ', error="invalid_token"' : "";
        res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${metadataUrl}"${details}`);
    }
    if (!res.headersSent) res.status(status).json({ error: code });
    else res.end();
};
mcpMetadataRouter.use(mcpErrors);
