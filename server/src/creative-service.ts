import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import type { User } from "./auth.js";
import { db } from "./db.js";
import { env } from "./config.js";
import { HttpError } from "./http.js";
import { integrationModels } from "./integration-models.js";
import { modelProvider } from "./tokenone.js";
import { storedFileInfo } from "./storage.js";
import { taskMedia } from "../../shared/works.js";

export const creativeAuthorizationCodes = new Set(["APP_USER_LOGIN_REQUIRED", "APP_USER_AUTHORIZATION_REQUIRED", "EMAIL_NOT_VERIFIED"]);

export async function assertCreativeAccess(user: User) {
    if (!user.email_verified || !(await db.query("SELECT 1 FROM key_bindings WHERE user_id=$1 AND provider=$2", [user.id, modelProvider])).rowCount) throw new HttpError(403, "authorization_required");
}

export async function creativeCapabilities(user: User) {
    await assertCreativeAccess(user);
    const models = (await integrationModels()).map(({ id, name, description, kind, parameters, constraints, inputs, presets, defaultPreset }) => ({ id, name, ...(description ? { description } : {}), kind, parameters, constraints, inputs, presets: presets.map(({ id, parameters }) => ({ id, parameters })), defaultPreset }));
    return { models, submission: { presetOnly: false, referenceMedia: true, referenceKinds: ["image", "video", "audio"], maxReferenceMediaBytes: env.MAX_MEDIA_BYTES, maxReferenceImageBytes: Math.min(env.MAX_MEDIA_BYTES, env.MAX_REFERENCE_IMAGE_BYTES) }, defaults: Object.fromEntries(["image", "video", "music"].flatMap(kind => { const model = models.find(m => m.kind === kind); return model ? [[kind, model.id]] : []; })) };
}

export async function findCreativeTask(client: Pick<typeof db, "query">, userId: string, operation: string) {
    const task = (await client.query("SELECT * FROM generation_tasks WHERE user_id=$1 AND integration_operation=$2", [userId, z.uuid().parse(operation)])).rows[0];
    if (task && (task.hidden_from_works || task.hidden_from_history)) throw new HttpError(404, "not_found");
    return task;
}

export async function creativeOutputs(task: any) {
    const result = task.result;
    const files = task.capability === "audio" ? result?.audios?.map((item: any) => item.file)
        : task.capability === "image" ? result?.data?.map((item: any) => item.file) : taskMedia(task);
    const found: { id: string; mimeType: string; name: string; path: string; bytes: number; width?: number; height?: number; durationMs?: number }[] = [];
    for (const file of files || []) {
        const match = /^\/api\/files\/(image_files|media_files)\/([^/?#]+)$/.exec(file?.url || "");
        if (!match) continue;
        const row = (await db.query("SELECT * FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3 AND NOT delete_requested", [task.user_id, match[1], decodeURIComponent(match[2])])).rows[0];
        if (!row) continue;
        try { await access(resolve(env.MEDIA_DIR, row.disk_id)); } catch { continue; }
        const info = await storedFileInfo(task.user_id, file.url);
        found.push({ id: row.disk_id, mimeType: row.mime_type, name: `${row.disk_id}.${row.mime_type.split("/")[1].replace(/[^a-z0-9]/gi, "")}`, path: resolve(env.MEDIA_DIR, row.disk_id), bytes: info.bytes, width: info.width, height: info.height, durationMs: info.durationMs });
    }
    return found;
}

export async function publicCreativeTask(task: any) {
    const files = await creativeOutputs(task);
    const status = task.status === "pending" ? task.upstream_id ? "running" : "queued" : ["cancelled", "expired"].includes(task.status) ? "failed" : task.status;
    let errorCode: string | undefined;
    if (["unknown", "failed"].includes(status) && creativeAuthorizationCodes.has(task.error)) errorCode = "authorization_required";
    else if (status === "unknown") errorCode = task.capability === "video" && task.upstream_id
        ? task.upstream_error?.stage === "output" ? "output_incomplete" : "task_query_failed"
        : task.upstream_result ? "output_incomplete" : "submission_uncertain";
    else if (status === "failed") errorCode = task.error === "forbidden" ? "forbidden" : ["cancelled", "expired"].includes(task.status) ? task.status : "generation_failed";
    else if (status === "succeeded" && !files.length) errorCode = "output_unavailable";
    return { operationId: task.integration_operation, status, outputs: files.map(({ path, ...file }) => file), ...(errorCode ? { errorCode } : {}) };
}
