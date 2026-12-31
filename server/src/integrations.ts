import { Router, json, raw, type ErrorRequestHandler } from "express";
import { createHash } from "node:crypto";
import { z, ZodError } from "zod";
import { db, transaction } from "./db.js";
import { env } from "./config.js";
import { HttpError } from "./http.js";
import { saveFile, storedFileInfo, assertReferenceImageSize, collectDeletedFiles } from "./storage.js";
import { requireCreativeUser } from "./creative-user-auth.js";
import { creativeSubmission, selectCreativeSubmission, replayCreativeSubmission, insertCreativeTask, saveCreativeReference } from "./creative-submission.js";
import { creativeAuthorizationCodes as authorizationCodes, creativeCapabilities, findCreativeTask as findTask, creativeOutputs as outputs, publicCreativeTask as publicTask } from "./creative-service.js";

export const integrationsRouter = Router();
integrationsRouter.use(requireCreativeUser);
integrationsRouter.post("/references", raw({ type: () => true, limit: env.MAX_MEDIA_BYTES }), async (req, res) => {
    if (!Buffer.isBuffer(req.body)) throw new HttpError(422, "invalid_reference_media");
    const file = await transaction(client => saveCreativeReference(client, res.locals.user.id, req.body));
    res.status(201).json(file);
});
integrationsRouter.delete("/references/:id", async (req, res) => {
    await transaction(async client => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [res.locals.user.id]);
        const changed = await client.query("UPDATE files SET delete_requested=true WHERE user_id=$1 AND namespace IN ('image_files','media_files') AND disk_id=$2 AND key ~ '^(image|video|audio):creative-reference:' RETURNING disk_id", [res.locals.user.id, z.uuid().parse(req.params.id)]);
        if (!changed.rowCount) throw new HttpError(404, "not_found");
    });
    await collectDeletedFiles(res.locals.user.id);
    res.status(204).end();
});
integrationsRouter.use(json({ limit: env.MAX_JSON_BYTES }));
integrationsRouter.get("/capabilities", async (_req, res) => {
    res.json(await creativeCapabilities(res.locals.user));
});
integrationsRouter.put("/jobs/:operationId", async (req, res) => {
    const operation = z.uuid().parse(req.params.operationId), input = creativeSubmission.parse(req.body), user = res.locals.user;
    const task = await transaction(async client => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
        const previous = await replayCreativeSubmission(client, user.id, operation, input);
        if (previous) return previous;
        if ((await client.query("SELECT 1 FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [user.id, operation])).rowCount) throw new HttpError(409, "confirmation_required");
        const selected = await selectCreativeSubmission(client, user.id, input);
        return insertCreativeTask(client, user, operation, input, selected, res.locals.requestId);
    });
    res.status(["pending", "running"].includes(task.status) ? 202 : 200).json(await publicTask(task));
});
integrationsRouter.get("/jobs/:operationId", async (req, res) => {
    const task = await findTask(db, res.locals.user.id, String(req.params.operationId));
    if (!task) throw new HttpError(404, "not_found");
    res.json(await publicTask(task));
});
integrationsRouter.get("/jobs/:operationId/outputs/:id", async (req, res) => {
    const task = await findTask(db, res.locals.user.id, String(req.params.operationId));
    if (!task) throw new HttpError(404, "not_found");
    const file = (await outputs(task)).find(f => f.id === req.params.id);
    if (!file) throw new HttpError(404, "not_found");
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.sendFile(file.path, error => { if (error && !res.headersSent) res.status(404).json({ error: { code: "not_found" } }); else if (error) res.end(); });
});
integrationsRouter.use((_req, _res) => { throw new HttpError(404, "not_found"); });
const errors: ErrorRequestHandler = (error, req, res, _next) => {
    let status = error instanceof HttpError ? error.status : error instanceof ZodError || error.type === "entity.parse.failed" ? 422 : error.type === "entity.too.large" ? 413 : 500;
    let code = error instanceof HttpError && /^[a-z_]+$/.test(error.code) ? error.code : status === 422 ? "invalid_parameters" : status === 413 ? "invalid_parameters" : "service_unavailable";
    if (["LOGIN_REQUIRED", "SESSION_EXPIRED"].includes(error.code)) code = "authentication_required";
    if (error.code === "CSRF_FAILED") code = "forbidden";
    if (error.code === "ACCOUNT_CHANGED") code = "account_changed";
    if (error.code === "UNSUPPORTED_MEDIA") code = "unsupported_media";
    if (error.code === "REFERENCE_IMAGE_TOO_LARGE") code = "reference_image_too_large";
    if (error.type === "entity.too.large" && req.path === "/references") code = "reference_media_too_large";
    if (status === 429) code = "rate_limited";
    if (authorizationCodes.has(error.code)) { status = 403; code = "authorization_required"; }
    if (!res.headersSent) res.status(status).json({ error: { code } }); else res.end();
};
integrationsRouter.use(errors);
