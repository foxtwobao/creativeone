import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { fileTypeFromBuffer } from "file-type";
import { z } from "zod";
import type { User } from "./auth.js";
import { db } from "./db.js";
import { env } from "./config.js";
import { HttpError } from "./http.js";
import { assertVideoDurations } from "./ai.js";
import { ensureKey, modelProvider } from "./tokenone.js";
import { fileUrl, storedFileInfo, assertReferenceImageSize, saveFile } from "./storage.js";
import { videoMetadata } from "./media-metadata.js";
import { audioFileType } from "./audio.js";
import { canonical, integrationModels, integrationRequest, integrationPath, type IntegrationSelection } from "./integration-models.js";
import { findCreativeTask } from "./creative-service.js";
import type { McpGenerationSummary } from "../../shared/cloud-mcp.js";

type Client = Pick<typeof db, "query">;
export const creativeSubmission = z.object({
    kind: z.enum(["image", "video", "music"]), model: z.string().min(1), preset: z.string().min(1).optional(),
    parameters: z.record(z.string(), z.unknown()).default({}), references: z.array(z.uuid()).default([]),
    prompt: z.string().refine(value => !!value.trim()),
}).strict();
export type CreativeSubmission = z.infer<typeof creativeSubmission>;

export async function saveCreativeReference(client: Client, userId: string, bytes: Buffer) {
    if (!bytes.length) throw new HttpError(422, "invalid_reference_media");
    const type = await fileTypeFromBuffer(bytes).catch(() => undefined);
    let mimeType: string | undefined = type?.mime, kind = mimeType?.split("/")[0];
    if (kind === "audio" || mimeType === "video/mp4" && !videoMetadata(bytes).width) {
        const audio = await audioFileType(bytes).catch(() => { throw new HttpError(422, "invalid_reference_media"); });
        mimeType = audio.mimeType;
        kind = "audio";
    }
    if (!["image", "video", "audio"].includes(kind!)) throw new HttpError(415, "unsupported_media");
    if (kind === "image") {
        assertReferenceImageSize(bytes.length);
        const metadata = await sharp(bytes).metadata().catch(() => null);
        if (!metadata?.width || !metadata.height) throw new HttpError(422, "invalid_reference_image");
    }
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const namespace = kind === "image" ? "image_files" : "media_files";
    const key = `${kind}:creative-reference:${createHash("sha256").update(bytes).digest("hex")}`;
    const url = await saveFile(userId, namespace, key, bytes, mimeType!, client);
    const row = (await client.query("UPDATE files SET delete_requested=false WHERE user_id=$1 AND namespace=$2 AND key=$3 RETURNING disk_id", [userId, namespace, key])).rows[0];
    const info = await storedFileInfo(userId, url, client);
    return { id: row.disk_id, kind, mimeType: info.mimeType, bytes: info.bytes, ...(info.width && info.height ? { width: info.width, height: info.height } : {}), ...("durationMs" in info ? { durationMs: info.durationMs } : {}) };
}

export async function creativeReferenceFiles(client: Client, userId: string, ids: string[]) {
    if (!ids.length) return [];
    const rows = (await client.query("SELECT disk_id,namespace,key,bytes,mime_type FROM files WHERE user_id=$1 AND namespace IN ('image_files','media_files') AND disk_id=ANY($2::uuid[]) AND NOT delete_requested", [userId, ids])).rows;
    return Promise.all(ids.map(async id => {
        const file = rows.find(row => row.disk_id === id);
        if (!file) throw new HttpError(404, "not_found");
        const kind = file.mime_type.split("/")[0];
        if (!["image", "video", "audio"].includes(kind)) throw new HttpError(422, "invalid_parameters");
        if (kind === "image") assertReferenceImageSize(Number(file.bytes));
        if (Number(file.bytes) > env.MAX_MEDIA_BYTES) throw new HttpError(413, "reference_media_too_large");
        const info = await storedFileInfo(userId, fileUrl(file.namespace, file.key), client);
        if (kind === "image" && (!info.width || !info.height)) throw new HttpError(422, "invalid_reference_image");
        return { id, kind: kind as "image" | "video" | "audio", ...info };
    }));
}

export async function selectCreativeSubmission(client: Client, userId: string, input: CreativeSubmission) {
    const model = (await integrationModels(client)).find(model => model.id === input.model && model.kind === input.kind);
    const preset = model?.presets.find(preset => preset.id === (input.preset ?? model.defaultPreset));
    if (!model || !preset) throw new HttpError(422, "selection_unavailable");
    const references = await creativeReferenceFiles(client, userId, input.references);
    const selection: IntegrationSelection = { ...preset.selection, references: {
        images: references.filter(file => file.kind === "image").map(file => file.url),
        videos: references.filter(file => file.kind === "video").map(file => file.url),
        audios: references.filter(file => file.kind === "audio").map(file => file.url),
    } };
    try {
        const request = integrationRequest(selection, input.prompt, input.parameters);
        if (selection.video) await assertVideoDurations(userId, model.model, selection.video, selection.references!, client);
        return { model, preset, selection, request, references };
    } catch { throw new HttpError(422, "invalid_parameters"); }
}

export async function replayCreativeSubmission(client: Client, userId: string, operation: string, input: CreativeSubmission) {
    const previous = await findCreativeTask(client, userId, operation);
    if (!previous) return;
    const saved = previous.integration_request, selection: IntegrationSelection = previous.integration_config;
    if (input.kind !== saved.kind || input.model !== saved.model || input.prompt !== saved.prompt || canonical(input.references) !== canonical(saved.references ?? []) || input.preset !== undefined && input.preset !== saved.preset) throw new HttpError(409, "operation_conflict");
    if (canonical({ ...saved, parameters: saved.parameters ?? {}, references: saved.references ?? [] }) === canonical({ ...input, preset: saved.preset })) return previous;
    try {
        if (canonical(integrationRequest(selection, input.prompt, input.parameters)) !== canonical(previous.request)) throw new Error();
    } catch { throw new HttpError(409, "operation_conflict"); }
    return previous;
}

// The caller holds the account row lock and commits task creation with its own receipt.
export async function insertCreativeTask(client: Client, user: User, operation: string, input: CreativeSubmission, selected: Awaited<ReturnType<typeof selectCreativeSubmission>>, requestId: string) {
    const { model, preset, selection, request } = selected;
    const key = await ensureKey(user, requestId, { client });
    return (await client.query(`INSERT INTO generation_tasks(id,user_id,channel_id,group_id,model,capability,path,status,provider,request,title,integration_operation,integration_request,integration_config)
        VALUES($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$11,$12,$13) RETURNING *`,
    [randomUUID(), user.id, model.channel.id, key.group_id, model.model, model.channel.capability, integrationPath(selection), modelProvider, JSON.stringify(request), input.prompt, operation, JSON.stringify({ ...input, preset: preset.id }), JSON.stringify(selection)])).rows[0];
}

export function mcpSnapshotId(value: unknown) {
    return createHash("sha256").update(canonical(value)).digest("hex");
}

export function mcpGenerationSummary(input: CreativeSubmission, selected: Awaited<ReturnType<typeof selectCreativeSubmission>>, pricing: McpGenerationSummary["pricing"]): McpGenerationSummary {
    const parameters = { ...selected.preset.parameters, ...input.parameters };
    const count = typeof parameters.n === "number" && Number.isInteger(parameters.n) ? parameters.n : null;
    return {
        kind: input.kind, model: input.model, modelName: selected.model.name, prompt: input.prompt, parameters,
        outputCount: count,
        references: selected.references.map(({ id, kind, mimeType, bytes, width, height, durationMs }) => ({ id, kind, mimeType, bytes, width, height, ...(durationMs === undefined ? {} : { durationMs }) })),
        pricing,
    };
}
