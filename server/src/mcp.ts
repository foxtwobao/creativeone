import { Router, json, raw } from "express";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { User } from "./auth.js";
import { env } from "./config.js";
import { db, transaction } from "./db.js";
import { HttpError, noCache } from "./http.js";
import { creativeCapabilities, findCreativeTask, creativeOutputs, publicCreativeTask } from "./creative-service.js";
import { mcpResource, mcpSite, requireMcpUser, mcpErrors } from "./mcp-auth.js";
import { readModelPricing } from "./account-pricing.js";
import { creativeSubmission, selectCreativeSubmission, replayCreativeSubmission, saveCreativeReference, mcpGenerationSummary, mcpSnapshotId } from "./creative-submission.js";
import type { McpGenerationView } from "../../shared/cloud-mcp.js";
import { addCreativeAsset, readAssets, storedFileInfo } from "./storage.js";
import { applyCanvasCommand, canvasProject, findCanvasProject } from "./business.js";
import { canonical } from "./integration-models.js";

const version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();

async function ownedTask(user: User, operationId: string) {
    const task = await findCreativeTask(db, user.id, operationId);
    if (!task) throw new HttpError(404, "not_found");
    return task;
}

async function ownedOutput(user: User, operationId: string, outputId: string) {
    const task = await ownedTask(user, operationId);
    const output = (await creativeOutputs(task)).find(file => file.id === outputId);
    if (!output) throw new HttpError(404, "not_found");
    return output;
}

async function readResult(read: () => Promise<Record<string, unknown>>) {
    try {
        const result = await read();
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
        const codes: Record<string, string> = {
            PROJECT_NOT_FOUND: "not_found", FILE_NOT_FOUND: "not_found",
            PROJECT_REVISION_CONFLICT: "revision_conflict", PROJECT_OPERATION_CONFLICT: "operation_conflict",
            FILE_NOT_SYNCED: "output_unavailable", UNSUPPORTED_MEDIA: "unsupported_media",
        };
        const code = error instanceof HttpError ? codes[error.code] || (/^[a-z_]+$/.test(error.code) ? error.code : "service_unavailable") : "service_unavailable";
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: { code } }) }], structuredContent: { error: { code } } };
    }
}

async function serverFor(user: User, scopes: Set<string>, clientId: string) {
    const server = new McpServer({ name: "creativeone", version });
    const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    server.registerTool("creative_capabilities", {
        description: "查询当前账号可用的图片、视频、音乐模型、参数和参考素材限制。",
        inputSchema: z.object({ kind: z.enum(["image", "video", "music"]).optional() }).strict(),
        annotations,
    }, ({ kind }) => readResult(async () => {
        const catalog = await creativeCapabilities(user);
        return { ...catalog, models: kind ? catalog.models.filter(model => model.kind === kind) : catalog.models, defaults: catalog.defaults };
    }));
    server.registerTool("creative_get_job", {
        description: "查询本人已提交的创作任务，或查看生成请求是否仍待本人确认。",
        inputSchema: z.object({ operationId: z.uuid() }).strict(),
        annotations,
    }, ({ operationId }) => readResult(async () => {
        const confirmation = (await db.query<any>(`SELECT operation_id AS "operationId",client_id AS "clientId",status,snapshot_id AS "snapshotId",summary,
            (status='awaiting_confirmation' AND summary->'pricing'->>'status'<>'unavailable' AND jsonb_array_length(summary->'pricing'->'tiers')>0) AS "canConfirm"
            FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2`, [user.id, operationId])).rows[0];
        if (confirmation) {
            if (confirmation.status !== "submitted") return { ...confirmation, confirmationUrl: `${env.APP_ORIGIN}/mcp/confirm/${operationId}` };
            const task = await findCreativeTask(db, user.id, operationId);
            if (task) return publicCreativeTask(task);
            return { ...confirmation, error: { code: "output_unavailable" } };
        }
        return publicCreativeTask(await ownedTask(user, operationId));
    }));
    if (scopes.has("creative:generate")) server.registerTool("creative_prepare", {
        description: "准备图片、视频或音乐生成并展示参数和价格确认页面。只保存待确认请求，不创建生成任务、不调用模型、不扣费。必须让账号本人打开 confirmationUrl 查看详情并确认，模型不得代替本人确认。",
        inputSchema: z.object({ operationId: z.uuid(), kind: z.enum(["image", "video", "music"]), model: z.string().min(1), preset: z.string().min(1).optional(), parameters: z.record(z.string(), z.unknown()).optional(), references: z.array(z.uuid()).optional(), prompt: z.string().min(1) }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, ({ operationId, ...rawInput }) => readResult(async () => {
        const input = creativeSubmission.parse(rawInput);
        await creativeCapabilities(user);
        const pricing = await readModelPricing(randomUUID(), AbortSignal.timeout(600_000)).catch(() => undefined);
        const prepared = await transaction(async client => {
            await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
            const previousTask = await replayCreativeSubmission(client, user.id, operationId, input);
            if (previousTask) return { task: previousTask };
            const previous = (await client.query<any>("SELECT * FROM mcp_generation_requests WHERE user_id=$1 AND operation_id=$2 FOR UPDATE", [user.id, operationId])).rows[0];
            if (previous) {
                if (canonical(previous.original_request) !== canonical(input)) throw new HttpError(409, "operation_conflict");
                return { request: previous };
            }
            const selected = await selectCreativeSubmission(client, user.id, input);
            const price = pricing?.models.find(item => item.model === selected.model.model && item.capability === (input.kind === "music" ? "audio" : input.kind));
            const summary = mcpGenerationSummary(input, selected, { currency: pricing?.currency ?? "USD", status: price?.status ?? "unavailable", tiers: price?.tiers ?? [], ...(price?.note ? { note: price.note } : {}) });
            const snapshot = { request: input, normalizedRequest: selected.request, selection: selected.selection, summary };
            const snapshotId = mcpSnapshotId(snapshot);
            const request = (await client.query<any>(`INSERT INTO mcp_generation_requests(user_id,operation_id,client_id,original_request,snapshot,snapshot_id,summary,status)
                VALUES($1,$2,$3,$4,$5,$6,$7,'awaiting_confirmation') RETURNING *`,
            [user.id, operationId, clientId, JSON.stringify(input), JSON.stringify(snapshot), snapshotId, JSON.stringify(summary)])).rows[0];
            return { request };
        });
        if ("task" in prepared) return publicCreativeTask(prepared.task);
        const row = prepared.request;
        const response: McpGenerationView = {
            operationId, clientId: row.client_id, status: row.status, snapshotId: row.snapshot_id,
            summary: row.summary, canConfirm: row.status === "awaiting_confirmation" && row.summary.pricing.status !== "unavailable" && row.summary.pricing.tiers.length > 0,
        };
        return { ...response, confirmationUrl: `${env.APP_ORIGIN}/mcp/confirm/${operationId}` };
    }));
    if (scopes.has("creative:assets")) server.registerTool("creative_list_assets", {
        description: "按类型和关键词搜索当前账号的云端素材库。",
        inputSchema: z.object({ kind: z.enum(["image", "video", "audio", "text"]).optional(), query: z.string().trim().min(1).optional() }).strict(),
        annotations,
    }, ({ kind, query }) => readResult(async () => ({ assets: (await readAssets(user.id)).filter(asset => (!kind || asset.kind === kind) && (!query || `${asset.title}\n${asset.tags.join(" ")}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()))).map(asset => ({
        id: asset.id, kind: asset.kind, title: asset.title, tags: asset.tags, createdAt: asset.createdAt, updatedAt: asset.updatedAt,
        ...(asset.kind === "text" ? {} : { mimeType: asset.data.mimeType, bytes: asset.data.bytes, width: asset.data.width, height: asset.data.height, durationMs: "durationMs" in asset.data ? asset.data.durationMs : undefined }),
    })) })));
    if (scopes.has("creative:assets")) server.registerTool("creative_get_asset", {
        description: "读取本人素材的文本内容或取得 OAuth 保护的媒体下载地址。",
        inputSchema: z.object({ assetId: z.uuid() }).strict(),
        annotations,
    }, ({ assetId }) => readResult(async () => {
        const asset = (await readAssets(user.id)).find(item => item.id === assetId);
        if (!asset) throw new HttpError(404, "not_found");
        return asset.kind === "text"
            ? { id: asset.id, kind: asset.kind, title: asset.title, content: asset.data.content }
            : { id: asset.id, kind: asset.kind, title: asset.title, mimeType: asset.data.mimeType, bytes: asset.data.bytes,
                ...(scopes.has("creative:files") ? { downloadUrl: `${mcpResource}/files/assets/${asset.id}`, authentication: "oauth" } : {}) };
    }));
    if (scopes.has("creative:assets:write")) server.registerTool("creative_save_output_as_asset", {
        description: "将本人已完成的作品保存为云端素材，复用已有文件且不重新生成。",
        inputSchema: z.object({ operationId: z.uuid(), outputId: z.uuid(), title: z.string().trim().min(1), tags: z.array(z.string().trim().min(1)).default([]) }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    }, ({ operationId, outputId, title, tags }) => readResult(async () => {
        const task = await ownedTask(user, operationId);
        const output = (await creativeOutputs(task)).find(file => file.id === outputId);
        if (!output) throw new HttpError(404, "not_found");
        const file = (await db.query("SELECT namespace,key FROM files WHERE user_id=$1 AND disk_id=$2 AND NOT delete_requested", [user.id, output.id])).rows[0];
        if (!file) throw new HttpError(404, "not_found");
        const kind = output.mimeType.split("/")[0];
        if (!["image", "video", "audio"].includes(kind)) throw new HttpError(422, "unsupported_media");
        const url = `/api/files/${file.namespace}/${encodeURIComponent(file.key)}`;
        const info = await storedFileInfo(user.id, url);
        const asset = await transaction(client => addCreativeAsset(user.id, {
            kind, title, source: "创作", coverUrl: "", tags: [...new Set(tags)],
            data: kind === "image" ? { ...info, dataUrl: url } : { ...info, url },
        }, client));
        return { id: asset.id, kind: asset.kind, title: asset.title, tags: asset.tags, createdAt: asset.createdAt };
    }));
    if (scopes.has("canvas:read")) server.registerTool("canvas_list_projects", {
        description: "列出当前账号的云端画布项目。",
        inputSchema: z.object({}).strict(), annotations,
    }, () => readResult(async () => ({ projects: (await db.query("SELECT id,title,updated_at,content_revision,generation_revision,jsonb_array_length(nodes) AS node_count,jsonb_array_length(connections) AS connection_count FROM canvas_projects WHERE user_id=$1 AND deleted_at IS NULL ORDER BY updated_at DESC", [user.id])).rows.map(row => ({ id: row.id, title: row.title, updatedAt: row.updated_at.toISOString(), contentRevision: Number(row.content_revision), generationRevision: Number(row.generation_revision), nodeCount: Number(row.node_count), connectionCount: Number(row.connection_count) })) })));
    if (scopes.has("canvas:read")) server.registerTool("canvas_get_project", {
        description: "读取当前账号的云端画布节点、连线和版本号。",
        inputSchema: z.object({ projectId: z.uuid() }).strict(), annotations,
    }, ({ projectId }) => readResult(async () => ({ project: canvasProject(await findCanvasProject(user.id, projectId)) })));
    if (scopes.has("canvas:write")) server.registerTool("canvas_add_output", {
        description: "将本人已保存的作品插入云端画布。必须提供读取后得到的 contentRevision、generationRevision 和本次 mutationId，重试时保留相同参数。版本冲突后先重新读取项目。不会再次生成或扣费。",
        inputSchema: z.object({ projectId: z.uuid(), expectedContentRevision: z.number().int().positive(), expectedGenerationRevision: z.number().int().nonnegative(), operationId: z.uuid(), outputId: z.uuid(), mutationId: z.string().trim().min(1).max(200) }).strict(),
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    }, ({ projectId, expectedContentRevision, expectedGenerationRevision, operationId, outputId, mutationId }) => readResult(async () => {
        const task = await ownedTask(user, operationId);
        const output = (await creativeOutputs(task)).find(file => file.id === outputId);
        if (!output) throw new HttpError(404, "not_found");
        const file = (await db.query("SELECT namespace,key FROM files WHERE user_id=$1 AND disk_id=$2 AND NOT delete_requested", [user.id, output.id])).rows[0];
        if (!file) throw new HttpError(404, "not_found");
        const info = await storedFileInfo(user.id, `/api/files/${file.namespace}/${encodeURIComponent(file.key)}`);
        const type = output.mimeType.startsWith("image/") ? "image" : output.mimeType.startsWith("video/") ? "video" : output.mimeType.startsWith("audio/") ? "audio" : undefined;
        if (!type) throw new HttpError(422, "unsupported_media");
        const naturalWidth = info.width > 0 ? info.width : 16;
        const naturalHeight = info.height > 0 ? info.height : 9;
        const max = type === "video" ? { width: 420, height: 236 } : { width: 340, height: 340 };
        const scale = type === "audio" ? 1 : Math.min(max.width / naturalWidth, max.height / naturalHeight);
        const width = type === "audio" ? 340 : Math.max(1, Math.round(naturalWidth * scale));
        const height = type === "audio" ? 120 : Math.max(1, Math.round(naturalHeight * scale));
        const nodeId = createHash("sha256").update(`${projectId}:${mutationId}`).digest("hex");
        const node = { id: `mcp-${nodeId}`, type, title: output.name, position: { x: 0, y: 0 }, width, height, metadata: { status: "success", content: `/api/files/${file.namespace}/${encodeURIComponent(file.key)}`, storageKey: file.key, mimeType: output.mimeType, bytes: info.bytes, ...(info.width && info.height ? { naturalWidth: info.width, naturalHeight: info.height } : {}), ...(info.durationMs ? { durationMs: info.durationMs } : {}) } };
        const next = await transaction(client => applyCanvasCommand(user.id, projectId, { operationId: `mcp:${nodeId}`, baseRevision: expectedContentRevision, baseGenerationRevision: expectedGenerationRevision, command: { type: "edit_project", patch: {}, graphEdits: [{ type: "put_node", node }] } }, client));
        return { project: next, insertedNodeId: node.id };
    }));
    if (scopes.has("creative:files")) server.registerTool("creative_get_output", {
        description: "获取本人任务中作品的信息与需要 OAuth 认证的下载地址。",
        inputSchema: z.object({ operationId: z.uuid(), outputId: z.uuid() }).strict(),
        annotations,
    }, ({ operationId, outputId }) => readResult(async () => {
        const { path, ...file } = await ownedOutput(user, operationId, outputId);
        return { ...file, downloadUrl: `${mcpResource}/files/jobs/${operationId}/outputs/${outputId}`, authentication: "oauth" };
    }));
    if (scopes.has("creative:files")) server.registerTool("creative_get_asset_file", {
        description: "取得本人云端素材的 OAuth 保护下载地址。",
        inputSchema: z.object({ assetId: z.uuid() }).strict(), annotations,
    }, ({ assetId }) => readResult(async () => {
        const asset = (await readAssets(user.id)).find(item => item.id === assetId);
        if (!asset || asset.kind === "text") throw new HttpError(404, "not_found");
        return { id: asset.id, title: asset.title, mimeType: asset.data.mimeType, downloadUrl: `${mcpResource}/files/assets/${asset.id}`, authentication: "oauth" };
    }));
    return server;
}

export const mcpRouter = Router();
mcpRouter.use(noCache, mcpSite, requireMcpUser);
mcpRouter.post("/files/references", raw({ type: () => true, limit: env.MAX_MEDIA_BYTES }), async (req, res) => {
    if (!res.locals.mcpScopes.has("creative:files")) throw new HttpError(403, "insufficient_scope");
    if (!Buffer.isBuffer(req.body)) throw new HttpError(422, "invalid_reference_media");
    const file = await transaction(client => saveCreativeReference(client, res.locals.user.id, req.body));
    res.status(201).json(file);
});
mcpRouter.get("/files/jobs/:operationId/outputs/:outputId", async (req, res) => {
    if (!res.locals.mcpScopes.has("creative:files")) throw new HttpError(403, "insufficient_scope");
    const file = await ownedOutput(res.locals.user, z.uuid().parse(req.params.operationId), z.uuid().parse(req.params.outputId));
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    res.sendFile(file.path, error => {
        if (error && !res.headersSent) res.status(404).json({ error: "not_found" });
        else if (error) res.end();
    });
});
mcpRouter.get("/files/assets/:assetId", async (req, res) => {
    if (!res.locals.mcpScopes.has("creative:files")) throw new HttpError(403, "insufficient_scope");
    const asset = (await readAssets(res.locals.user.id)).find(item => item.id === z.uuid().parse(req.params.assetId));
    if (!asset || asset.kind === "text") throw new HttpError(404, "not_found");
    const namespace = asset.kind === "image" ? "image_files" : "media_files";
    const file = (await db.query("SELECT disk_id FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3 AND NOT delete_requested", [res.locals.user.id, namespace, asset.data.storageKey])).rows[0];
    if (!file) throw new HttpError(404, "not_found");
    res.setHeader("Content-Type", asset.data.mimeType);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Content-Disposition", `attachment; filename="${file.disk_id}"`);
    res.sendFile(resolve(env.MEDIA_DIR, file.disk_id));
});
mcpRouter.post("/", json({ limit: env.MAX_JSON_BYTES }), async (req, res) => {
    const server = await serverFor(res.locals.user, res.locals.mcpScopes, res.locals.mcpClientId);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void server.close(); });
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (error) {
        await server.close();
        throw error;
    }
});
mcpRouter.all("/", (_req, res) => {
    res.setHeader("Allow", "POST");
    res.status(405).end();
});
mcpRouter.use((_req, _res) => { throw new HttpError(404, "not_found"); });
mcpRouter.use(mcpErrors);
