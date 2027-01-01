import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import type { User } from "./auth.js";
import { env, resolveLoginSite } from "./config.js";
import { db } from "./db.js";
import { HttpError, requireUuid } from "./http.js";

export const personalTokenPrefix = "co_pat_";
export const setupCodePrefix = "co_setup_";
const issue = (prefix: string) => prefix + randomBytes(32).toString("base64url");
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const metadata = 'id, name, created_at AS "createdAt", last_used_at AS "lastUsedAt", setup_expires_at AS "setupExpiresAt"';
const tokenInput = z.strictObject({ name: z.string().trim().min(1) });

export async function personalTokenUser(token: string) {
    const { rows } = await db.query<User & { token_id: string }>(`UPDATE personal_access_tokens t SET last_used_at=now()
        FROM users u WHERE t.token_hash=$1 AND t.setup_expires_at IS NULL AND u.id=t.user_id AND u.issuer=$2 RETURNING u.*, t.id AS token_id`, [hash(token), env.IDONE_ISSUER]);
    if (!rows[0]) throw new HttpError(401, "authentication_required");
    return rows[0];
}

// Redeem once, retaining the same row so revocation wins even during an exchange.
export const exchangeSetupCode: RequestHandler = async (req, res) => {
    const origin = resolveLoginSite(req.get("Host") || "")?.origin;
    const { code } = z.strictObject({ code: z.string() }).parse(req.body);
    if (!origin || req.get("Authorization") !== undefined || req.get("Cookie") !== undefined || !code.startsWith(setupCodePrefix))
        throw new HttpError(401, "INVALID_SETUP_CODE");
    const secret = issue(personalTokenPrefix);
    const { rows } = await db.query(`UPDATE personal_access_tokens t
        SET token_hash=$1, setup_expires_at=NULL, setup_origin=NULL
        FROM users u WHERE u.id=t.user_id AND u.issuer=$2 AND t.token_hash=$3
            AND t.setup_origin=$4 AND t.setup_expires_at>clock_timestamp()
        RETURNING u.id, u.display_name, u.username`, [hash(secret), env.IDONE_ISSUER, hash(code), origin]);
    const user = rows[0];
    if (!user) throw new HttpError(401, "INVALID_SETUP_CODE");
    res.json({ secret, user: { id: user.id, name: user.display_name || user.username || user.id } });
};

// Mounted behind the site's session and CSRF checks. A token cannot manage other tokens.
export const personalTokensRouter = Router();
personalTokensRouter.use((req, _res, next) => {
    if (req.get("Authorization") !== undefined) throw new HttpError(403, "FORBIDDEN");
    next();
});
personalTokensRouter.get("/", async (_req, res) => {
    const { rows } = await db.query(`SELECT ${metadata} FROM personal_access_tokens
        WHERE user_id=$1 AND (setup_expires_at IS NULL OR setup_expires_at>now()) ORDER BY created_at DESC`, [res.locals.user.id]);
    res.json({ tokens: rows });
});
personalTokensRouter.post("/", async (req, res) => {
    const { name } = tokenInput.parse(req.body);
    const secret = issue(personalTokenPrefix);
    const { rows } = await db.query(`INSERT INTO personal_access_tokens(id,user_id,name,token_hash)
        VALUES($1,$2,$3,$4) RETURNING ${metadata}`, [randomUUID(), res.locals.user.id, name, hash(secret)]);
    res.status(201).json({ token: rows[0], secret });
});
personalTokensRouter.post("/setup", async (req, res) => {
    const { name } = tokenInput.parse(req.body);
    const code = issue(setupCodePrefix);
    const owner = res.locals.user.id;
    await db.query("DELETE FROM personal_access_tokens WHERE user_id=$1 AND setup_expires_at<=now()", [owner]);
    // The site's CSRF middleware already verified Origin against the bound session.
    const { rows } = await db.query(`INSERT INTO personal_access_tokens(id,user_id,name,token_hash,setup_origin,setup_expires_at)
        VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes') RETURNING ${metadata}`, [randomUUID(), owner, name, hash(code), req.get("Origin")]);
    res.status(201).json({ token: rows[0], code });
});
personalTokensRouter.delete("/:id", async (req, res) => {
    const { rowCount } = await db.query("DELETE FROM personal_access_tokens WHERE user_id=$1 AND id=$2", [res.locals.user.id, requireUuid(req.params.id)]);
    if (!rowCount) throw new HttpError(404, "NOT_FOUND");
    res.json({ ok: true });
});
