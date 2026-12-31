import { Router, json } from "express";
import { z } from "zod";
import { db, transaction } from "./db.js";
import { requireUser, csrf } from "./auth.js";
import { env } from "./config.js";
import { HttpError, noCache } from "./http.js";
import { ensureImagePreviewFile } from "./image-preview.js";
import { assertCreativeAccess, findCreativeTask, creativeOutputs, publicCreativeTask } from "./creative-service.js";
import { mcpSite } from "./mcp-auth.js";
import { mcpGenerationSummary, mcpSnapshotId, selectCreativeSubmission, replayCreativeSubmission, insertCreativeTask } from "./creative-submission.js";
import { readModelPricing } from "./account-pricing.js";
import type { CreativeSubmission } from "./creative-submission.js";
import type { McpGenerationView } from "../../shared/cloud-mcp.js";

type RequestRow = {
    operation_id: string; client_id: string; original_request: CreativeSubmission; snapshot: unknown;
    snapshot_id: string; summary: McpGenerationView["summary"]; status: McpGenerationView["status"]; task_id: string | null;
};
const operationSchema = z.uuid();

async function taskView(userId: string, row: RequestRow): Promise<McpGenerationView> {
    const view: McpGenerationView = {
        operationId: row.operation_id, clientId: row.client_id, status: row.status,
        snapshotId: row.snapshot_id, summary: row.summary, canConfirm: row.status === "awaiting_confirmation" &&
            row.summary.pricing.status !== "unavailable" && row.summary.pricing.tiers.length > 0,
    };
    if (row.status !== "submitted") return view;
    const task = await findCreativeTask(db, userId, row.operation_id);
    if (task) view.job = await publicCreativeTask(task);
    return view;
}

export const mcpConfirmationRouter = Router();
mcpConfirmationRouter.use(noCache, mcpSite, requireUser);
mcpConfirmationRouter.get("/:operationId", async (req, res) => {
    const operationId = operationSchema.parse(req.params.operationId);
    const row = (await db.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId])).rows[0];
    if (!row) throw new HttpError(404, "not_found");
    res.json(await taskView(res.locals.user.id, row));
});
mcpConfirmationRouter.get("/:operationId/references/:referenceId", async (req, res) => {
    const operationId = operationSchema.parse(req.params.operationId), referenceId = operationSchema.parse(req.params.referenceId);
    const request = (await db.query<{ snapshot: any }>("SELECT summary AS snapshot FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId])).rows[0];
    if (!request?.snapshot?.references?.some((file: { id: string }) => file.id === referenceId)) throw new HttpError(404, "not_found");
    const file = (await db.query("SELECT disk_id,namespace,key,mime_type FROM files WHERE user_id=$1 AND disk_id=$2 AND NOT delete_requested", [res.locals.user.id, referenceId])).rows[0];
    if (!file) throw new HttpError(404, "not_found");
    const path = file.mime_type.startsWith("image/") ? await ensureImagePreviewFile(`${env.MEDIA_DIR}/${file.disk_id}`) : `${env.MEDIA_DIR}/${file.disk_id}`;
    res.setHeader("Content-Type", file.mime_type.startsWith("image/") ? "image/webp" : file.mime_type);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Content-Disposition", "inline");
    res.sendFile(path);
});
mcpConfirmationRouter.get("/:operationId/outputs/:outputId", async (req, res) => {
    const operationId = operationSchema.parse(req.params.operationId), outputId = operationSchema.parse(req.params.outputId);
    const task = await findCreativeTask(db, res.locals.user.id, operationId);
    const file = task && (await creativeOutputs(task)).find(output => output.id === outputId);
    if (!file) throw new HttpError(404, "not_found");
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    res.sendFile(file.path);
});
mcpConfirmationRouter.post("/:operationId/decision", json({ limit: env.MAX_JSON_BYTES }), csrf, async (req, res) => {
    const operationId = operationSchema.parse(req.params.operationId);
    const decision = z.object({ decision: z.enum(["confirm", "decline"]), snapshotId: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(req.body);
    const existing = (await db.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId])).rows[0];
    if (!existing) throw new HttpError(404, "not_found");
    if (existing.status === "submitted") return res.json(await taskView(res.locals.user.id, existing));
    if (decision.decision === "decline") {
        const row = await transaction(async client => {
            await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [res.locals.user.id]);
            const locked = (await client.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2 FOR UPDATE", [res.locals.user.id, operationId])).rows[0];
            if (!locked) throw new HttpError(404, "not_found");
            if (locked.status === "submitted") return locked;
            return (await client.query<RequestRow>("UPDATE mcp_generation_requests SET status='declined',updated_at=now() WHERE user_id=$1 AND operation_id=$2 RETURNING *", [res.locals.user.id, operationId])).rows[0];
        });
        return res.json(await taskView(res.locals.user.id, row));
    }
    if (env.MCP_ENABLED !== "true" || !env.MCP_OAUTH_CLIENT_IDS.includes(existing.client_id)) throw new HttpError(404, "not_found");
    await assertCreativeAccess(res.locals.user);
    const pricing = await readModelPricing(res.locals.requestId, AbortSignal.timeout(600_000)).catch(() => undefined);
    const row = await transaction(async client => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [res.locals.user.id]);
        const locked = (await client.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2 FOR UPDATE", [res.locals.user.id, operationId])).rows[0];
        if (!locked || locked.status === "declined") throw new HttpError(409, "confirmation_unavailable");
        if (locked.status === "submitted") return locked;
        const previous = await replayCreativeSubmission(client, res.locals.user.id, operationId, locked.original_request);
        if (previous) {
            await client.query("UPDATE mcp_generation_requests SET status='submitted',task_id=$3,updated_at=now() WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId, previous.id]);
            return (await client.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId])).rows[0];
        }
        const selected = await selectCreativeSubmission(client, res.locals.user.id, locked.original_request);
        const model = selected.model;
        const price = pricing?.models.find(item => item.model === model.model && item.capability === (locked.original_request.kind === "music" ? "audio" : locked.original_request.kind));
        const summary = mcpGenerationSummary(locked.original_request, selected, {
            currency: pricing?.currency ?? "USD", status: price?.status ?? "unavailable", tiers: price?.tiers ?? [], ...(price?.note ? { note: price.note } : {}),
        });
        const snapshot = { request: locked.original_request, normalizedRequest: selected.request, selection: selected.selection, summary };
        const snapshotId = mcpSnapshotId(snapshot);
        if (snapshotId !== locked.snapshot_id) {
            await client.query("UPDATE mcp_generation_requests SET snapshot=$3,summary=$4,snapshot_id=$5,updated_at=now() WHERE user_id=$1 AND operation_id=$2",
                [res.locals.user.id, operationId, JSON.stringify(snapshot), JSON.stringify(summary), snapshotId]);
            return (await client.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId])).rows[0];
        }
        if (decision.snapshotId !== locked.snapshot_id) return locked;
        if (locked.status !== "awaiting_confirmation" || locked.summary.pricing.status === "unavailable" || !locked.summary.pricing.tiers.length) throw new HttpError(409, "confirmation_unavailable");
        const task = await insertCreativeTask(client, res.locals.user, operationId, locked.original_request, selected, res.locals.requestId);
        await client.query("UPDATE mcp_generation_requests SET status='submitted',task_id=$3,updated_at=now() WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId, task.id]);
        return (await client.query<RequestRow>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2", [res.locals.user.id, operationId])).rows[0];
    });
    res.json(await taskView(res.locals.user.id, row));
});
mcpConfirmationRouter.use((_req, _res, next) => next(new HttpError(404, "not_found")));
