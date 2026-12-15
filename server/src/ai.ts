import { PANORAMA_NODE } from "../../shared/director.js";
import { channelImageConfig } from "../../shared/image-models.js";
import { attachModelProfiles } from "./model-profiles.js";
import { Router } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { createParser } from "eventsource-parser";
import { z } from "zod";
import { db, transaction } from "./db.js";
import { env } from "./config.js";
import { ensureKey, upstreamUrl, modelProvider, type Channel } from "./tokenone.js";
import { HttpError, requireUuid } from "./http.js";
import { assertReferenceImages, assertReferenceImageSize, saveFile, storedFileInfo, inlineStoredFile, mediaReferenceForUser, signVideoMedia, fileReferences, collectDeletedFiles } from "./storage.js";
import { readBytes } from "./media.js";
import { tokenoneError, modelErrorMessage, taskErrorMessage, upstreamErrorDetails } from "./model-errors.js";
import { imageRequestCapabilityError, videoRequestCapabilityError, videoDurationCapabilityError } from "./model-capabilities.js";
import { channelVideoConfig, channelVideoProfile, videoConfiguredProfile, type VideoModelConfig, type VideoModelType } from "../../shared/video-models.js";
import { videoTaskPath } from "../../shared/video-tasks.js";
import { executeMediaTask, persistImages } from "./generation-executor.js";
import { readAccountData } from "./account-data.js";
import { canvasGraphView } from "./canvas-graph.js";
import { canvasAudioText } from "../../shared/canvas-audio.js";
import { canvasRequestBody } from "../../shared/canvas-request.js";
import { audioInputSchema, audioSubmissionSchema, audioSnapshot } from "./audio.js";
import { attachCanvasTask, finishCanvasTask } from "./canvas-tasks.js";

const multipart = multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_MEDIA_BYTES, fieldSize: env.MAX_JSON_BYTES } }).any();
const endpoints: Record<string, string> = { "images/generations": "image", "images/edits": "image", "responses": "text", "chat/completions": "text", "contents/generations/tasks": "video", videos: "video" };
const canvasContextSchema = z.object({
    projectId: z.uuid(),
    nodeId: z.string().trim().min(1),
    outputIndex: z.number().int().nonnegative().optional(),
    generationId: z.string().trim().min(1),
    outputId: z.string().trim().min(1).optional(),
}).strict();

export async function assertVideoDurations(userId: string, model: string, config: VideoModelConfig, references: { videos: string[]; audios: string[] }, client: Pick<typeof db, "query"> = db) {
    if (videoConfiguredProfile(config).referenceSeconds === null) return;
    const duration = async (urls: string[]) => {
        let seconds = 0;
        for (const url of urls) {
            const file = await storedFileInfo(userId, url, client);
            if (!(typeof file.durationMs === "number") || file.durationMs <= 0) throw new HttpError(400, "REFERENCE_DURATION_UNKNOWN");
            seconds += file.durationMs / 1000;
        }
        return seconds;
    };
    if (videoDurationCapabilityError(model, config, await duration(references.videos), await duration(references.audios))) throw new HttpError(400, "REFERENCE_DURATION_EXCEEDED");
}

export async function acceptCanvasGeneration(userId: string, channel: Channel, path: string, submitted: Record<string, any>, canvasContext: z.infer<typeof canvasContextSchema>, groupId: string, canvasSettings: Record<string, any>, client: Pick<typeof db, "query">) {
    const submission = structuredClone(submitted);
    let requestSnapshot: Record<string, any>;
    const project = (await client.query("SELECT nodes,connections,content_revision FROM canvas_projects WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL FOR SHARE", [canvasContext.projectId, userId])).rows[0];
    if (!project) throw new HttpError(404, "PROJECT_NOT_FOUND");
    const node = project.nodes.find((node: { id?: string; clientId?: string }) => node.id === canvasContext.nodeId || node.clientId === canvasContext.nodeId);
    const output = canvasContext.outputId ? node?.metadata?.[channel.capability === "text" ? "texts" : "images"]?.find((image: { id: string; clientId?: string }) => image.id === canvasContext.outputId || image.clientId === canvasContext.outputId) : node?.metadata;
    if (!output || output.generationId !== canvasContext.generationId) throw new HttpError(409, "CANVAS_GENERATION_CHANGED");
    canvasContext.nodeId = node.id;
    if (canvasContext.outputId) canvasContext.outputId = output.id;
    if (node.type !== channel.capability && !(node.type === PANORAMA_NODE && channel.capability === "image" && canvasContext.outputId)) throw new HttpError(400, "INVALID_CANVAS_GRAPH");
    const previous = (await client.query("SELECT * FROM generation_tasks WHERE user_id=$1 AND canvas_project_id=$2 AND canvas_generation_id=$3", [userId, canvasContext.projectId, canvasContext.generationId])).rows[0];
    if (previous) {
        if (previous.channel_id !== channel.id || previous.path !== path || previous.canvas_node_id !== node.id || previous.canvas_output_id !== (canvasContext.outputId ? output.id : null) || !isDeepStrictEqual(previous.request.canvas_submission, submission)) throw new HttpError(409, "PROJECT_OPERATION_CONFLICT");
        return previous;
    }
    const graph = canvasGraphView(project.nodes, project.connections);
    const savedMetadata = graph.nodes.find((item) => item.id === (node.clientId || node.id))!.metadata!;
    if (savedMetadata?.model !== `${channel.id}::${submitted.model}` || typeof savedMetadata?.prompt !== "string" || submitted.user_prompt !== undefined && submitted.user_prompt !== savedMetadata.prompt) throw new HttpError(409, "CANVAS_GENERATION_CHANGED");
    const references = { images: [] as string[], videos: [] as string[], audios: [] as string[] };
    for (const reference of channel.capability === "audio" ? [] : node.metadata.references || []) {
        const match = /^\/api\/files\/(?:image_files|media_files)\/([^/?#]+)$/.exec(reference);
        const file = (await client.query("SELECT namespace,key,mime_type FROM files WHERE user_id=$1 AND key=$2", [userId, match ? decodeURIComponent(match[1]) : reference])).rows[0];
        if (!file) throw new HttpError(409, "FILE_NOT_SYNCED");
        const target = file.mime_type.startsWith("image/") ? references.images : file.mime_type.startsWith("video/") ? references.videos : file.mime_type.startsWith("audio/") ? references.audios : undefined;
        if (!target) throw new HttpError(400, "INVALID_FILE_REFERENCE");
        target.push(`/api/files/${file.namespace}/${encodeURIComponent(file.key)}`);
    }
    if (channel.capability === "text" && (references.videos.length || references.audios.length)) throw new HttpError(400, "MODEL_CAPABILITY_INVALID");
    const visited = new Set<string>();
    const assertReady = (source: any) => {
        if (!source || source.id === node.id || visited.has(source.id)) return;
        visited.add(source.id);
        if (source.type === "config") {
            const mentions = [...(source.metadata?.composerContent || "").matchAll(/@\[node:([^\]]+)\]/g)].map((match: any) => match[1]);
            for (const edge of project.connections.filter((edge: any) => edge.toNodeId === source.id && (!mentions.length || mentions.includes(edge.fromNodeId)))) assertReady(project.nodes.find((node: any) => node.id === edge.fromNodeId));
        } else if (source.type === "group") for (const child of project.nodes.filter((node: any) => node.metadata?.groupId === source.id)) assertReady(child);
        else if (channel.capability !== "audio" && ["image", "video", "audio"].includes(source.type) && (!source.metadata?.storageKey || source.metadata?.status === "loading" && source.metadata?.generationId)) throw new HttpError(409, "CANVAS_REFERENCE_NOT_READY");
        else if (source.type === "text" && !source.metadata?.content?.trim()) throw new HttpError(409, "CANVAS_REFERENCE_NOT_READY");
    };
    for (const edge of project.connections.filter((edge: any) => edge.toNodeId === node.id)) assertReady(project.nodes.find((source: any) => source.id === edge.fromNodeId));
    const family = channel.capability === "image" ? channel.image_types![submitted.model] : channel.capability === "audio" ? channel.audio_types![submitted.model] : channel.capability === "video" ? channelVideoProfile(channel, submitted.model).family : undefined;
    if (channel.capability === "audio") audioInputSchema.parse(savedMetadata.audioInput);
    try { requestSnapshot = canvasRequestBody(submitted.model, channel.capability as "image" | "video" | "audio" | "text", family, savedMetadata, references, canvasSettings.systemPrompt || "", channel.capability === "audio" ? canvasAudioText(node.clientId || node.id, graph.nodes, graph.connections) : "", channel.capability === "video" ? channelVideoConfig(channel, submitted.model) : undefined, channel.capability === "image" ? channelImageConfig(channel, submitted.model) : undefined); }
    catch { throw new HttpError(400, "MODEL_CAPABILITY_INVALID"); }
    const capabilityError = channel.capability === "image" ? imageRequestCapabilityError(submitted.model, channelImageConfig(channel, submitted.model), requestSnapshot) : ["audio", "text"].includes(channel.capability) ? undefined : videoRequestCapabilityError(submitted.model, channelVideoConfig(channel, submitted.model), requestSnapshot);
    if (capabilityError) throw new HttpError(400, "MODEL_CAPABILITY_INVALID");
    if (channel.capability === "video") await assertVideoDurations(userId, submitted.model, channelVideoConfig(channel, submitted.model), references, client);
    const expectedPath = channel.capability === "text" ? "responses" : channel.capability === "audio" ? "chat/completions" : channel.capability === "video" ? videoTaskPath(channelVideoConfig(channel, submitted.model).callType) : references.images.length && family !== "banana" ? "images/edits" : "images/generations";
    if (path !== expectedPath) throw new HttpError(409, "CANVAS_GENERATION_CHANGED");
    await assertReferenceImages(userId, requestSnapshot, client);
    requestSnapshot = { ...requestSnapshot, user_prompt: savedMetadata.prompt, canvas_source: { node, contentRevision: project.content_revision }, canvas_submission: submission };
    for (const key of fileReferences(requestSnapshot)) if (!(await client.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2", [userId,key])).rowCount) throw new HttpError(404,"FILE_NOT_FOUND");
    const id = randomUUID();
    await client.query("INSERT INTO generation_tasks (id,user_id,channel_id,group_id,model,capability,path,status,provider,request,canvas_project_id,canvas_node_id,canvas_generation_id,canvas_output_id,canvas_output_index,title) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$9,$10,$11,$12,$13,$14,$15)", [id,userId,channel.id,groupId,submitted.model,channel.capability,path,modelProvider,JSON.stringify(requestSnapshot),canvasContext.projectId,canvasContext.nodeId,canvasContext.generationId,canvasContext.outputId || null,canvasContext.outputIndex ?? null,submitted.audio_title || null]);
    await attachCanvasTask(id, client);
    return { id };
}

export const aiRouter = Router();
// Aggregate on the owner side. Never expose request bodies, provider routing or credentials.
aiRouter.get("/usage-summary", async (req, res) => {
    const { from, until,kind,model } = z.object({ from: z.iso.datetime().optional(), until: z.iso.datetime().optional(),kind:z.string().optional(),model:z.string().optional() }).parse(req.query);
    const source=`WITH records AS (
            SELECT capability AS kind, model, status, created_at, NULL::numeric AS tokens,
                   completed_at AS finished, id::text AS id, coalesce(request->>'user_prompt',title) AS prompt,
                   CASE WHEN status='succeeded' THEN '已生成' WHEN status='failed' THEN '生成失败' END AS response
            FROM generation_tasks WHERE user_id=$1
            UNION ALL
            SELECT CASE WHEN s.kind='compaction' THEN 'summary' ELSE 'assistant' END,
                   r.model_config->>'model',
                   CASE WHEN s.status='requesting' THEN 'running' WHEN s.status='unknown' THEN 'unknown'
                        WHEN s.decision->>'valid'='true' THEN 'succeeded'
                        WHEN s.decision ? 'error' OR s.decision ? 'status' OR s.decision->>'valid'='false' THEN 'failed'
                        ELSE 'unknown' END,
                   s.created_at, (s.usage->>'totalTokens')::numeric,s.responded_at,s.run_id::text||':'||s.step,
                   CASE WHEN s.kind='compaction' THEN '会话摘要' ELSE r.input->>'goal' END,
                   CASE WHEN s.kind='compaction' THEN NULL WHEN s.decision->>'valid'='true' THEN nullif(s.decision->>'text','') END
            FROM agent_steps s JOIN agent_runs r ON s.run_id=r.id WHERE r.user_id=$1
        ), filtered AS (
            SELECT *, CASE WHEN status IN ('succeeded','failed') THEN extract(epoch FROM finished-created_at)::float8 END AS seconds
            FROM records WHERE ($2::timestamptz IS NULL OR created_at >= $2) AND ($3::timestamptz IS NULL OR created_at < $3)
        )`;
    if(kind && model){
        const {rows}=await db.query(source+` SELECT id,status,created_at AS "createdAt",tokens::float8,seconds,prompt,response FROM filtered WHERE kind=$4 AND model=$5 ORDER BY created_at DESC,id`,[res.locals.user.id,from,until,kind,model]);
        return res.json({rows});
    }
    const { rows } = await db.query(source+`
        SELECT kind, model, count(*)::int AS total, count(*) FILTER (WHERE status='succeeded')::int AS succeeded,
               count(*) FILTER (WHERE status='failed')::int AS failed,
               count(*) FILTER (WHERE status IN ('pending','running'))::int AS active,
               sum(tokens)::float8 AS tokens, max(created_at) AS latest,avg(seconds) AS "averageSeconds"
        FROM filtered
        GROUP BY kind, model ORDER BY total DESC, latest DESC`, [res.locals.user.id, from, until]);
    res.json({ rows });
});

// The trace is scoped to one owned run. Never expose raw arguments, credentials or reasoning.
aiRouter.get("/usage-summary/agent/:runId", async (req,res)=>{
    // Compare adjacent reported requests in the same session and model. A manual
    // compaction may not have a subsequent request until a later user turn.
    const adjacent=(before:boolean)=>`(
        SELECT jsonb_build_object('input',(a.usage->>'input')::bigint+(a.usage->>'cacheRead')::bigint+(a.usage->>'cacheWrite')::bigint,
                                  'cached',(a.usage->>'cacheRead')::bigint)
        FROM agent_runs b JOIN agent_steps a ON a.run_id=b.id
        WHERE b.thread_id=r.thread_id AND b.user_id=r.user_id AND b.model_config->>'model'=r.model_config->>'model'
            AND a.kind='decision' AND a.decision->>'valid'='true' AND a.created_at ${before?"<":">"} s.created_at
        ORDER BY a.created_at ${before?"DESC":"ASC"} LIMIT 1
    )`;
    const {rows}=await db.query(`
        SELECT s.step,s.kind,r.status AS "runStatus",r.model_config->>'model' AS model,
            CASE WHEN s.status IN ('requesting','unknown') THEN s.status
                 WHEN s.decision->>'valid'='true' THEN 'responded' ELSE 'failed' END AS status,
            s.decision->>'errorCode' AS error, s.request#>>'{retry,attempt}' AS attempt,
            extract(epoch FROM s.responded_at-s.created_at)::float8 AS seconds,
            (s.usage->>'input')::float8 AS input, (s.usage->>'output')::float8 AS output,
            (s.usage->>'cacheRead')::float8 AS "cacheRead", (s.usage->>'cacheWrite')::float8 AS "cacheWrite",
            CASE WHEN s.kind='decision' AND s.usage->>'cacheRead'='0' AND jsonb_typeof(s.request->'payload'->'input')='array' THEN (
                -- Compare recorded payloads on demand. Keep prompt text and routing keys server-side.
                SELECT CASE WHEN prev.kind='compaction' THEN 'compacted'
                    WHEN jsonb_typeof(prev.payload->'input')='array' THEN
                        CASE WHEN (prev.payload-'input') IS DISTINCT FROM ((s.request->'payload')-'input') OR EXISTS (
                            SELECT 1 FROM ROWS FROM (
                                jsonb_array_elements(prev.payload->'input'),jsonb_array_elements(s.request->'payload'->'input')
                            ) AS pair(earlier,later) WHERE earlier IS NOT NULL AND earlier IS DISTINCT FROM later
                        ) THEN 'changed' ELSE 'stable' END
                    END
                FROM (
                    SELECT a.kind,a.request->'payload' AS payload FROM agent_runs b JOIN agent_steps a ON a.run_id=b.id
                    WHERE b.thread_id=r.thread_id AND b.user_id=r.user_id AND a.created_at<s.created_at
                        AND a.decision->>'valid'='true'
                    ORDER BY a.created_at DESC LIMIT 1
                ) prev
            ) END AS "cachePrefix",
            CASE WHEN s.compact_before IS NOT NULL THEN jsonb_build_object('tokensBefore',s.compact_before,
                'keepRecentTokens',(s.request->>'keepRecentTokens')::bigint,
                'before',${adjacent(true)},'after',${adjacent(false)}) END AS compression,
            coalesce(tools.items,'[]') AS tools
        FROM agent_runs r JOIN agent_steps s ON s.run_id=r.id
        LEFT JOIN LATERAL (
            SELECT jsonb_agg(jsonb_build_object(
                'name',c->>'toolName','ms',a.elapsed_ms,'error',a.result->>'error',
                'status',CASE WHEN a.result->>'error'='AGENT_TOOL_DEFERRED' THEN 'deferred'
                    WHEN a.result->>'error' IS NOT NULL THEN 'error'
                    WHEN a.result->>'declined'='true' THEN 'declined'
                    WHEN a.result->>'browserStatus'='queued' THEN 'queued'
                    WHEN a.call_id IS NOT NULL THEN 'recorded'
                    WHEN r.wait->>'callId'=c->>'toolCallId' THEN 'waiting' ELSE 'unconfirmed' END
            ) ORDER BY position) AS items
            FROM jsonb_array_elements(s.decision->'calls') WITH ORDINALITY AS calls(c,position)
            LEFT JOIN agent_tool_receipts a ON a.run_id=r.id AND a.call_id=c->>'toolCallId'
        ) tools ON true
        WHERE r.user_id=$1 AND r.id=$2 ORDER BY s.step
    `,[res.locals.user.id,requireUuid(req.params.runId)]);
    if(!rows.length)throw new HttpError(404,"AGENT_RUN_NOT_FOUND");
    res.setHeader("Cache-Control","no-store");
    res.json({rows});
});

aiRouter.post("/tasks/status", async (req, res) => {
    const { ids } = z.object({ ids: z.array(z.uuid()) }).strict().parse(req.body);
    const { rows } = await db.query("SELECT id,status FROM generation_tasks WHERE user_id=$1 AND id=ANY($2::uuid[]) AND NOT hidden_from_works", [res.locals.user.id, ids]);
    res.json({ tasks: rows });
});
aiRouter.post("/tasks/:id/resume-result", async (req, res) => {
    const id = requireUuid(req.params.id), userId = res.locals.user.id;
    await transaction(async (client) => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        const changed = await client.query("UPDATE generation_tasks SET status='pending',error=NULL,canvas_attached=false WHERE id=$1 AND user_id=$2 AND (capability='image' OR capability='audio' AND error='AUDIO_SAVE_INCOMPLETE') AND status='unknown' AND upstream_result IS NOT NULL RETURNING id", [id, userId]);
        if (!changed.rowCount) throw new HttpError(409, "TASK_NOT_RECOVERABLE");
        await attachCanvasTask(id, client);
    });
    res.status(202).json({ canvasTaskId: id });
});
aiRouter.get("/audio/submissions/:id", async (req, res) => {
    const task = (await db.query("SELECT id FROM generation_tasks WHERE user_id=$1 AND capability='audio' AND submission_id=$2", [res.locals.user.id, requireUuid(req.params.id)])).rows[0];
    if (!task) throw new HttpError(404, "TASK_NOT_FOUND");
    res.json({ canvasTaskId: task.id });
});
aiRouter.patch("/tasks/:id", async (req, res) => {
    const { title } = z.object({ title: z.string().trim().min(1) }).strict().parse(req.body);
    const { rows } = await db.query("UPDATE generation_tasks SET title=$3 WHERE id=$1 AND user_id=$2 AND capability='audio' RETURNING id,title", [requireUuid(req.params.id), res.locals.user.id, title]);
    if (!rows.length) throw new HttpError(404, "TASK_NOT_FOUND");
    res.json(rows[0]);
});
aiRouter.get("/tasks/:id", async (req, res) => {
    const task = (await db.query("SELECT id,title,model,capability,channel_id,path,request,created_at,status,result,error,upstream_error,upstream_id,(upstream_result IS NOT NULL AND (capability<>'audio' OR error='AUDIO_SAVE_INCOMPLETE')) AS result_available FROM generation_tasks WHERE id=$1 AND user_id=$2", [requireUuid(req.params.id), res.locals.user.id])).rows[0];
    if (!task) throw new HttpError(404, "TASK_NOT_FOUND");
    const { upstream_error, ...publicTask } = task;
    res.json({ ...publicTask, error_message: taskErrorMessage(task) });
});
aiRouter.get("/tasks", async (_req, res) => {
    const { rows } = await db.query("SELECT id,title,channel_id,upstream_id,model,capability,path,status,result,error,upstream_error,request,created_at,updated_at FROM generation_tasks WHERE user_id=$1 AND NOT hidden_from_works ORDER BY created_at DESC", [res.locals.user.id]);
    res.json({ tasks: rows.map(({ upstream_error, ...task }) => ({ ...task, error_message: taskErrorMessage({ ...task, upstream_error }) })) });
});
aiRouter.delete("/tasks/:id", async (req, res) => {
    const id = requireUuid(req.params.id);
    const { rowCount, rows } = await db.query("UPDATE generation_tasks SET hidden_from_works=true WHERE id=$1 AND user_id=$2 AND status IN ('succeeded','failed','cancelled','expired') RETURNING request,result", [id, res.locals.user.id]);
    if (!rowCount) throw new HttpError(409, "TASK_NOT_REMOVABLE");
    await collectDeletedFiles(res.locals.user.id, [...fileReferences(rows[0])]);
    res.json({ ok: true });
});
aiRouter.all("/ai/:channel/v1/*path", async (req, res, next) => {
    if (req.is("multipart/form-data")) return multipart(req, res, next);
    next();
}, async (req, res) => {
    const channelId = requireUuid(req.params.channel);
    const path = (Array.isArray(req.params.path) ? req.params.path : [req.params.path]).join("/");
    // Rebuild only the payload of a finished turn. Channel validation, pricing access,
    // file ownership and the new turn's idempotency still follow normal submission.
    let audioContext:string|undefined;
    if (req.body?.regenerate_from !== undefined) {
        if (req.method!=="POST" || !req.is("application/json")) throw new HttpError(400,"INVALID_REQUEST");
        const {regenerate_from,creation_context}=z.object({
            regenerate_from:z.uuid(),creation_context:z.object({sessionId:z.uuid(),turnId:z.uuid(),slot:z.number().int().nonnegative()}).strict()
        }).strict().parse(req.body);
        const source=(await db.query(`SELECT capability,request,model FROM generation_tasks WHERE user_id=$1 AND id=$2
            AND creation_session_id=$3 AND channel_id=$4 AND path=$5 AND creation_turn_id<>$6
            AND status IN ('succeeded','failed','expired','cancelled') AND NOT hidden_from_history`,
            [res.locals.user.id,regenerate_from,creation_context.sessionId,channelId,path,creation_context.turnId])).rows[0];
        if (!source?.request || source.request.model!==source.model) throw new HttpError(409,"CREATION_SOURCE_UNAVAILABLE");
        const {canvas_source,canvas_submission,canvas_context,...request}=source.request;
        if(source.capability==="audio"){
            audioContext=request.audio_context;
            req.body={model:source.model,audio_type:request.audio_type,audio_input:request.audio_input,
                submission_id:creation_context.turnId,title:request.audio_title,creation_context};
        }else req.body={...request,creation_context};
    }
    const userPrompt = req.body?.user_prompt === undefined ? undefined : z.string().parse(req.body.user_prompt);
    if (req.body) delete req.body.user_prompt;
    const canvasContext = req.body?.canvas_context === undefined ? undefined : canvasContextSchema.parse(req.body.canvas_context);
    if (req.body) delete req.body.canvas_context;
    const creation = req.body?.creation_context === undefined ? undefined :
        z.object({ sessionId: z.uuid(), turnId: z.uuid(), slot: z.number().int().nonnegative() }).strict().parse(req.body.creation_context);
    if (creation) {
        if (canvasContext || req.method !== "POST" || req.is("multipart/form-data")) throw new HttpError(400, "INVALID_REQUEST");
        delete req.body.creation_context;
    }
    let audioSubmission: ReturnType<typeof audioSubmissionSchema.parse> | undefined;
    const videoMatch = /^(contents\/generations\/tasks|videos)\/([\w-]+)(\/resume)?$/.exec(path);
    const user = res.locals.user;
    let channel: Channel;
    if (videoMatch && ((req.method === "GET" && !videoMatch[3]) || (req.method === "POST" && videoMatch[3]))) {
        const { rows } = await db.query("SELECT * FROM generation_tasks WHERE user_id=$1 AND channel_id=$2 AND upstream_id=$3 AND path=$4 AND capability='video'", [user.id, channelId, videoMatch[2], videoMatch[1]]);
        if (rows.length > 1) throw new HttpError(409, "TASK_PROVIDER_CHANGED");
        const task = rows[0];
        if (!task) throw new HttpError(404, "TASK_NOT_FOUND");
        if (["succeeded", "failed"].includes(task.status) && task.result) return res.json(task.status === "failed" ? { ...task.result, error: { message: taskErrorMessage(task) } } : task.result);
        if (task.provider !== modelProvider) throw new HttpError(409, "TASK_PROVIDER_CHANGED");
        if (req.method === "POST") {
            await transaction(async (client) => {
                await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
                await client.query("UPDATE generation_tasks SET status='pending',error=NULL,upstream_error=NULL,canvas_attached=false,updated_at=now() WHERE id=$1 AND status='unknown'", [task.id]);
                await attachCanvasTask(task.id, client);
            });
            return res.json({ id: task.upstream_id, status: "queued" });
        }
        return res.json(task.status === "unknown"
            ? { id: task.upstream_id, status: "paused", error: { message: taskErrorMessage(task) || "后台查询或保存暂时失败，任务已暂停，可手动恢复" } }
            : { id: task.upstream_id, status: "queued" });
    } else {
        channel = (await attachModelProfiles((await db.query("SELECT * FROM channels WHERE id=$1 AND enabled", [channelId])).rows))[0];
        if (!channel) throw new HttpError(403, "CHANNEL_UNAVAILABLE");
        if (!(req.method === "GET" && path === "models") && !(req.method === "POST" && (endpoints[path] === channel.capability || channel.capability === "audio" && path === "chat/completions"))) throw new HttpError(403, "ENDPOINT_NOT_ALLOWED");
        if (req.method === "POST" && (!req.body || typeof req.body.model !== "string" || !channel.models.includes(req.body.model))) throw new HttpError(403, "MODEL_NOT_ALLOWED");
        if (req.method === "POST" && channel.capability === "audio") {
            audioSubmission = audioSubmissionSchema.parse(req.body);
            if (!canvasContext && !audioSubmission.submission_id) throw new HttpError(400, "INVALID_REQUEST");
            if (channel.audio_types?.[req.body.model] !== audioSubmission.audio_type) throw new HttpError(400, "AUDIO_MODEL_TYPE_REQUIRED");
            req.body = canvasContext ? { model: req.body.model, audio_type: audioSubmission.audio_type, audio_input: audioSubmission.audio_input } : audioSnapshot(req.body.model, audioSubmission.audio_type, audioSubmission.audio_input, audioContext);
        }
        if (req.method === "POST" && channel.capability === "image") {
            try { channelImageConfig(channel, req.body.model); } catch { throw new HttpError(400, "INVALID_IMAGE_MODEL_TYPES"); }
        }
        if (req.method === "POST" && channel.capability === "video") {
            try { channelVideoConfig(channel, req.body.model); } catch { throw new HttpError(400, "INVALID_VIDEO_MODEL_TYPES"); }
            if (path !== videoTaskPath(channelVideoConfig(channel, req.body.model).callType)) throw new HttpError(403, "VIDEO_ENDPOINT_MISMATCH");
        }
    }
    if (req.method === "POST" && ["image", "video"].includes(channel.capability)) {
        await assertReferenceImages(user.id, req.body);
        for (const file of req.files as Express.Multer.File[] || []) if (channel.capability === "image" || file.mimetype.startsWith("image/")) assertReferenceImageSize(file.size);
        const error = channel.capability === "image"
            ? imageRequestCapabilityError(req.body.model, channelImageConfig(channel, req.body.model), req.body, (req.files as Express.Multer.File[] || []).filter((file) => file.fieldname !== "mask").length)
            : videoRequestCapabilityError(req.body.model, channelVideoConfig(channel, req.body.model), req.body);
        if (error) return res.status(400).json({ error: "MODEL_CAPABILITY_INVALID", message: error, retryable: false, requestId: res.locals.requestId });
    }
    if (creation && !["image", "video", "audio"].includes(channel.capability)) throw new HttpError(400, "INVALID_REQUEST");
    if (canvasContext && !["image", "video", "audio", "text"].includes(channel.capability)) throw new HttpError(403, "ENDPOINT_NOT_ALLOWED");
    if (canvasContext && req.is("multipart/form-data")) throw new HttpError(400, "INVALID_REQUEST");
    let requestSnapshot: Record<string, any> = { ...structuredClone(req.body || {}), ...(userPrompt === undefined ? {} : { user_prompt: userPrompt }), ...(audioSubmission ? { audio_title: audioSubmission.title || "" } : {}) };
    if (!canvasContext && path === "videos") await signVideoMedia(user.id, req.body);
    if (!canvasContext && path === "contents/generations/tasks") for (const part of req.body.content || []) {
        const url = part.type === "video_url" ? part.video_url?.url : undefined;
        if (typeof url !== "string" || !url.startsWith("/api/files/media_files/")) continue;
        part.video_url.url = await mediaReferenceForUser(user.id, "media_files", decodeURIComponent(url.slice("/api/files/media_files/".length)), Date.now()+30*60_000);
    }
    const apiKey = await ensureKey(user, res.locals.requestId);
    const key = apiKey.key;
    if (path === "models") {
        // Administrator-curated model metadata, filtered by this channel’s model allowlist.
        const response = await fetch(upstreamUrl("models"), { headers: { Authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(600_000) });
        if (!response.ok) throw await tokenoneError(response);
        const data = await response.json() as { data?: { id: string }[] };
        return res.json({ data: (data.data || []).filter((item) => channel.models.includes(item.id)) });
    }
    const taskId = randomUUID();
    res.setHeader("X-Generation-Task-Id", taskId);
    const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
    let body: BodyInit | undefined;
    if (req.method === "POST") {
        if (req.is("multipart/form-data")) {
            const form = new FormData();
            for (const [name, value] of Object.entries(req.body)) {
                for (const item of Array.isArray(value) ? value : [value]) {
                    if (typeof item !== "string") throw new HttpError(400, "INVALID_FORM_FIELD");
                    form.append(Array.isArray(value) ? `${name}[]` : name, item);
                }
            }
            for (const file of req.files as Express.Multer.File[]) form.append(file.fieldname, new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname);
            body = form;
        } else { headers["Content-Type"] = "application/json"; body = JSON.stringify(req.body); }
    }
    const canvasSettings = canvasContext && ["image", "text"].includes(channel.capability) ? (await readAccountData(user.id, "infinite-canvas:ai_config_store", { config: {} }, "preferences")).config : {};
    const submission = structuredClone(requestSnapshot);
    const existingTask = await transaction(async (client) => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
        if (creation) {
            const previous = (await client.query("SELECT * FROM generation_tasks WHERE user_id=$1 AND creation_session_id=$2 AND creation_turn_id=$3 AND creation_slot=$4", [user.id, creation.sessionId, creation.turnId, creation.slot])).rows[0];
            if (previous) {
                if (previous.channel_id !== channelId || previous.path !== path || !isDeepStrictEqual(previous.request, requestSnapshot)) throw new HttpError(409, "CREATION_SLOT_CONFLICT");
                return previous;
            }
            if((await client.query("SELECT 1 FROM creation_sessions WHERE id=$1 AND user_id=$2 AND archived",[creation.sessionId,user.id])).rowCount)
                throw new HttpError(409,"CREATION_SESSION_ARCHIVED");
        }
        if (audioSubmission?.submission_id && !canvasContext) {
            const previous = (await client.query("SELECT * FROM generation_tasks WHERE user_id=$1 AND capability='audio' AND submission_id=$2", [user.id, audioSubmission.submission_id])).rows[0];
            if (previous) {
                if (previous.channel_id !== channelId || !isDeepStrictEqual(previous.request, requestSnapshot)) throw new HttpError(409, "AUDIO_SUBMISSION_CONFLICT");
                return previous;
            }
        }
        if (canvasContext) return acceptCanvasGeneration(user.id, channel, path, submission, canvasContext, apiKey.group_id, canvasSettings, client);
        for (const key of fileReferences(requestSnapshot)) if (!(await client.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2", [user.id, key])).rowCount) throw new HttpError(404, "FILE_NOT_FOUND");
        await client.query("INSERT INTO generation_tasks (id,user_id,channel_id,group_id,model,capability,path,status,provider,request,title,submission_id,creation_session_id,creation_turn_id,creation_slot) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [taskId,user.id,channelId,apiKey.group_id,req.body.model,channel.capability,path,audioSubmission ? "pending" : "running",modelProvider,JSON.stringify(requestSnapshot),audioSubmission?.title || null,audioSubmission?.submission_id || null,creation?.sessionId,creation?.turnId,creation?.slot]);
    });
    if (canvasContext || audioSubmission) { res.setHeader("X-Generation-Task-Id", existingTask?.id || taskId); return res.status(202).json({ canvasTaskId: existingTask?.id || taskId }); }
    if (existingTask) {
        res.setHeader("X-Generation-Task-Id", existingTask.id);
        if (["succeeded", "pending"].includes(existingTask.status) && existingTask.result) return res.json(existingTask.result);
        throw new HttpError(409, "CANVAS_GENERATION_ALREADY_ACCEPTED");
    }
    if (["image", "video"].includes(channel.capability) && !req.is("multipart/form-data")) {
        await executeMediaTask(taskId);
        const task = (await db.query("SELECT * FROM generation_tasks WHERE id=$1", [taskId])).rows[0];
        if (task.result) return res.json(task.status === "failed" ? { ...task.result, error: { message: taskErrorMessage(task) } } : task.result);
        throw Object.assign(new HttpError(task.status === "failed" ? 422 : 502, task.error || "UPSTREAM_RESULT_UNKNOWN"), { upstreamError: task.upstream_error });
    }
    const signal = AbortSignal.timeout(600_000);
    try {
        const expandFiles = async (value: any): Promise<any> => {
            if (typeof value === "string" && value.startsWith("/api/files/")) return inlineStoredFile(user.id, value);
            if (Array.isArray(value)) return Promise.all(value.map(expandFiles));
            if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await expandFiles(item)])));
            return value;
        };
        if (req.method === "POST" && !req.is("multipart/form-data")) {
            const expanded = await expandFiles(req.body);
            if (path === "images/edits" && channel!.image_types?.[req.body.model] === "openai" && expanded.image_references) {
                const form = new FormData();
                const images = expanded.image_references;
                delete expanded.image_references;
                for (const [name, value] of Object.entries(expanded)) form.set(name, String(value));
                for (const image of images) {
                    const [prefix, data] = image.split(",");
                    const mime = /^data:([^;]+)/.exec(prefix)?.[1];
                    if (!mime || !data) throw new HttpError(400, "INVALID_FILE_REFERENCE");
                    form.append(images.length > 1 ? "image[]" : "image", new Blob([Buffer.from(data, "base64")], { type: mime }), "reference.png");
                }
                delete headers["Content-Type"]; body = form;
            } else body = JSON.stringify(expanded);
        }
        const upstream = await fetch(upstreamUrl(path), { method: req.method, headers, body, redirect: "error", signal });
        if (!upstream.ok) {
            const error = await tokenoneError(upstream);
            await db.query("UPDATE generation_tasks SET status='failed',error=$2,upstream_error=$3,updated_at=now() WHERE id=$1", [taskId, error.code, JSON.stringify(error.upstreamError || null)]);
            throw error;
        }
        const contentType = upstream.headers.get("content-type") || "application/json";
        if (channel.capability === "video" && !contentType.includes("json")) throw new HttpError(502, "INVALID_VIDEO_TASK");
        if (contentType.includes("text/event-stream") && upstream.body) {
            res.setHeader("Content-Type", "text/event-stream");
            res.setHeader("X-Accel-Buffering", "no");
            res.flushHeaders();
            let text = "", failed = false, completed = false;
            const parser = createParser({ onEvent(event) {
                if (event.data === "[DONE]") { completed = true; return; }
                try {
                    const data = JSON.parse(event.data);
                    if (data.type === "error" || data.type === "response.failed" || data.error) failed = true;
                    if (data.type === "response.completed") completed = true;
                    if (data.type === "response.incomplete") failed = true;
                    if (data.type === "response.output_text.delta") text += data.delta || "";
                    for (const choice of data.choices || []) text += choice.delta?.content || "";
                } catch { /* Non-JSON keepalives do not carry message content. */ }
            } });
            const decoder = new TextDecoder();
            for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
                parser.feed(decoder.decode(chunk, { stream: true }));
                if (!res.destroyed) res.write(chunk);
            }
            parser.feed(decoder.decode());
            await db.query("UPDATE generation_tasks SET status=$2,result=$3,updated_at=now() WHERE id=$1", [taskId, failed ? "failed" : completed ? "succeeded" : "unknown", JSON.stringify({ text })]);
            return res.end();
        }
        if (!contentType.includes("json")) {
            const bytes = await readBytes(upstream);
            const url = await saveFile(user.id, "media_files", `file:${randomUUID()}`, bytes, contentType.split(";")[0]);
            await db.query("UPDATE generation_tasks SET status='succeeded',result=$2,updated_at=now() WHERE id=$1", [taskId, JSON.stringify({ url })]);
            if (!res.destroyed) res.type(contentType).send(bytes);
            return;
        }
        let result: any = await upstream.json();
        if (result?.error && channel.capability !== "video") {
            await db.query("UPDATE generation_tasks SET status='failed',error='TOKENONE_GENERATION_FAILED',upstream_error=$2,updated_at=now() WHERE id=$1", [taskId, JSON.stringify(upstreamErrorDetails(result))]);
            throw Object.assign(new HttpError(422, "TOKENONE_GENERATION_FAILED"), { upstreamError: upstreamErrorDetails(result) });
        }
        if (channel.capability === "text") {
            const text = result.output_text || result.choices?.[0]?.message?.content || result.output?.flatMap((item: any) => item.content || []).map((item: any) => item.text || "").join("");
            if (typeof text === "string") result.text = text;
        }
        if (channel.capability === "image") result = await persistImages(user.id, result, signal);
        let status = "succeeded";
        if (channel.capability === "video") {
            const video = result.data || result;
            const upstreamId = video.id || (path !== "videos" ? video.task_id : undefined);
            if (typeof upstreamId !== "string" || !/^[\w-]+$/.test(upstreamId)) throw new HttpError(502, "INVALID_VIDEO_TASK");
            status = ["failed", "cancelled", "expired"].includes(video.status) ? "failed" : "pending";
            if (status === "failed") await db.query("UPDATE generation_tasks SET upstream_error=$2 WHERE id=$1", [taskId, JSON.stringify(upstreamErrorDetails(video))]);
            // Persist the billable task before responding; the worker owns all subsequent processing.
            result = status === "failed" ? { id: upstreamId, status: video.status, error: { message: modelErrorMessage(undefined, upstreamErrorDetails(video)) || "视频生成失败" } } : { id: upstreamId, status: "queued" };
            await db.query("UPDATE generation_tasks SET upstream_id=$2,status=$3,result=$4,error=NULL,updated_at=now() WHERE id=$1", [taskId, upstreamId, status, JSON.stringify(result)]);
            if (!res.destroyed) res.json(result);
            return;
        }
        await transaction(async (client) => {
            await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [user.id]);
            await client.query("SELECT id FROM generation_tasks WHERE id=$1 FOR UPDATE", [taskId]);
            await client.query("UPDATE generation_tasks SET status=$2,result=$3,error=NULL,updated_at=now() WHERE id=$1", [taskId, status, JSON.stringify(result)]);
            await attachCanvasTask(taskId, client);
        });
        if (!res.destroyed) res.json(result);
    } catch (error) {
        // A transport failure does not prove that a billable upstream call failed.
        if (!(error instanceof HttpError)) await db.query("UPDATE generation_tasks SET status='unknown',error='UPSTREAM_RESULT_UNKNOWN',updated_at=now() WHERE id=$1 AND status NOT IN ('succeeded','failed')", [taskId]);
        else if (error.status < 500) await db.query("UPDATE generation_tasks SET status='failed',error=$2,updated_at=now() WHERE id=$1 AND status='running'", [taskId, error.code]);
        else if (error.status === 502 || error.status === 413) await db.query("UPDATE generation_tasks SET status='unknown',error=$2,updated_at=now() WHERE id=$1 AND status='running'", [taskId, error.code]);
        if (res.headersSent) { res.end(); return; }
        throw error;
    } finally {
        if (canvasContext) await finishCanvasTask(taskId);
    }
});
