import { z } from "zod";
import { Router } from "express";
import { fileReferences, collectDeletedFiles } from "./storage.js";
import { randomUUID } from "node:crypto";
import { creationMedia } from "./agent/creation-handoff.js";
import { readCreativeState } from "./agent/creative-state.js";
import { readThread, type Client } from "./agent/state.js";
import { db, transaction } from "./db.js";
import { taskErrorMessage } from "./model-errors.js";
import { HttpError, requireUuid } from "./http.js";
import { generationPrompt, generationRequestSettings } from "../../shared/generation-request.js";

export const historyRouter = Router();
function creationReferences(request:Record<string,any>) {
    const sources = request.image_references || request.images || request.image_urls || (request.image ? [request.image] : []);
    const refs: any[] = sources.map((image: any) => typeof image === "string" ? image : image?.url).filter(Boolean).map((url: string, index: number) => ({ id: String(index), name: `参考图 ${index+1}`, dataUrl: url, url }));
    for (const part of request.content || []) if (part.type === "image_url") refs.push({ id: String(refs.length), name: `参考图 ${refs.length+1}`, dataUrl: part.image_url.url, url: part.image_url.url });
    const media = request.metadata?.input?.media || [];
    for (const ref of media.filter((item: any) => ["first_frame", "last_frame", "reference_image"].includes(item.type))) refs.push({ id: String(refs.length), name: `参考图 ${refs.length+1}`, dataUrl: ref.url, url: ref.url });
    const referenceVideos = media.filter((item: any) => item.type === "reference_video"), referenceAudios = media.filter((item: any) => item.type === "reference_audio");
    for (const kind of ["video", "audio"]) for (const part of request.content || []) if (part.type === `${kind}_url`) {
        (kind === "video" ? referenceVideos : referenceAudios).push({ url: part[`${kind}_url`].url });
    }
    for (const ref of refs) { const match = /^\/api\/files\/image_files\/(.+)$/.exec(ref.dataUrl); if (match) ref.storageKey = decodeURIComponent(match[1]); }
    return { references: refs, referenceVideos: referenceVideos.map((ref: any,index: number) => ({ id: String(index), name: `参考视频 ${index+1}`, url: ref.url })), referenceAudios: referenceAudios.map((ref: any,index: number) => ({ id: String(index), name: `参考音频 ${index+1}`, url: ref.url })) };
}
export function taskHistory(task: any) {
    const request = task.request || {}, model = `${task.channel_id}::${task.model}`;
    const prompt = generationPrompt(request);
    const config = { model, imageModel: model, videoModel: model, ...generationRequestSettings(task.capability, request) };
    const images = (task.result?.data || []).map?.((image: any, index: number) => ({ id: `${task.id}:${index}`, dataUrl: image.url, sourceUrl: image.url, ...image.file, durationMs: 0 })) || [];
    const video = task.result?.file || task.result?.data?.file;
    const status = task.status === "succeeded" ? "success" : ["pending", "running", "unknown"].includes(task.status) ? "pending" : "failed";
    return { id: task.id, createdAt: Date.parse(task.created_at), title: task.title || prompt.slice(0,12) || task.model, prompt, time: task.created_at, model, config, ...creationReferences(request), durationMs: Date.parse(task.updated_at)-Date.parse(task.created_at), status, size: task.capability === "video" ? config.videoSize : config.size, quality: config.quality, resolution: config.vquality, seconds: config.videoSeconds, images, imageCount: images.length, successCount: images.length, failCount: status === "failed" ? 1 : 0, video: video ? { id: task.id, ...video } : undefined, task: task.upstream_id ? { id: task.upstream_id, path: task.path, model } : undefined, error: taskErrorMessage(task) };
}
const sessions = `
    WITH media AS (
        SELECT creation_session_id AS id, count(DISTINCT creation_turn_id)::int AS turns,
            max(created_at) AS updated, (array_agg(capability ORDER BY created_at DESC))[1] AS kind,
            (array_agg(left(coalesce(nullif(title,''),nullif(request->>'user_prompt',''),request->'audio_input'->>'text',
                request->'audio_input'->>'description',request->>'prompt',model), 64) ORDER BY created_at))[1] AS title
        FROM generation_tasks WHERE user_id=$1 AND creation_session_id IS NOT NULL AND NOT hidden_from_history GROUP BY creation_session_id
    ), named AS (SELECT * FROM creation_sessions WHERE user_id=$1)
    SELECT coalesce(m.id,s.id) AS id, coalesce(s.title,m.title,t.title) AS title,
        coalesce(m.turns,0) AS turns, greatest(m.updated,t.updated_at) AS updated,
        CASE WHEN p.id IS NOT NULL AND (m.updated IS NULL OR t.updated_at>=m.updated) THEN 'agent' ELSE m.kind END AS kind,
        p.id AS "projectId", CASE WHEN p.id IS NOT NULL THEN t.id END AS "threadId", t.active_run_id AS "activeRunId"
    FROM media m FULL JOIN named s ON s.id=m.id
    LEFT JOIN agent_threads t ON t.id=s.thread_id AND t.user_id=$1
    LEFT JOIN canvas_projects p ON p.id=t.project_id AND p.deleted_at IS NULL
    WHERE NOT coalesce(s.archived,false) AND (m.id IS NOT NULL OR p.id IS NOT NULL)`;
historyRouter.get("/creation-sessions", async (_req,res) => {
    res.json({sessions:(await db.query(sessions+" ORDER BY updated DESC",[res.locals.user.id])).rows});
});
historyRouter.patch("/creation-sessions", async (req,res) => {
    const change=z.discriminatedUnion("action",[
        z.object({action:z.literal("rename"),id:z.uuid(),title:z.string().trim().min(1)}).strict(),
        z.object({action:z.literal("archive"),ids:z.array(z.uuid()).min(1)}).strict(),
    ]).parse(req.body);
    const user=res.locals.user.id,ids=change.action==="rename"?[change.id]:[...new Set(change.ids)];
    await transaction(async client=>{
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user]);
        const list=(await client.query(sessions+" AND coalesce(m.id,s.id)=ANY($2::uuid[])",[user,ids])).rows;
        if(list.length!==ids.length)throw new HttpError(404,"CREATION_SESSION_NOT_FOUND");
        if(change.action==="archive" && list.some(row=>row.activeRunId))throw new HttpError(409,"AGENT_THREAD_BUSY");
        if(change.action==="rename")await client.query("INSERT INTO creation_sessions(user_id,id,title) VALUES($1,$2,$3) ON CONFLICT(user_id,id) DO UPDATE SET title=excluded.title",[user,change.id,change.title]);
        else await client.query("INSERT INTO creation_sessions(user_id,id,archived) SELECT $1,unnest($2::uuid[]),true ON CONFLICT(user_id,id) DO UPDATE SET archived=true",[user,ids]);
    });
    res.json({ok:true});
});
async function linkedCanvas(client:Client,user:string,id:string) {
    return (await client.query(`SELECT t.id,t.project_id,h.delivered_sequence
        FROM creation_handoffs h JOIN agent_threads t ON t.id=h.thread_id AND t.user_id=h.user_id
        JOIN canvas_projects p ON p.id=t.project_id AND p.user_id=t.user_id AND p.deleted_at IS NULL
        WHERE h.user_id=$1 AND h.session_id=$2`,[user,id])).rows[0];
}
historyRouter.post("/creation-sessions/:id/assistant",async(req,res)=>{
    const user=res.locals.user.id,id=requireUuid(req.params.id);
    const {title}=z.object({title:z.string().trim().min(1)}).strict().parse(req.body);
    const binding=await transaction(async client=>{
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user]);
        const saved=(await client.query("SELECT * FROM creation_sessions WHERE user_id=$1 AND id=$2 FOR UPDATE",[user,id])).rows[0];
        if(saved?.archived)throw new HttpError(404,"CREATION_SESSION_NOT_FOUND");
        const thread=saved?.thread_id || randomUUID();
        if(!saved?.thread_id){
            const linked=await linkedCanvas(client,user,id);
            const project=linked?.project_id || randomUUID();
            if(!linked)await client.query("INSERT INTO canvas_projects(id,user_id,title) VALUES($1,$2,left($3,64))",[project,user,title]);
            await client.query("INSERT INTO agent_threads(id,user_id,project_id,title) VALUES($1,$2,$3,left($4,64))",[thread,user,project,title]);
            await client.query("INSERT INTO creation_sessions(user_id,id,thread_id) VALUES($1,$2,$3) ON CONFLICT(user_id,id) DO UPDATE SET thread_id=excluded.thread_id",[user,id,thread]);
        }
        const row=(await client.query(`SELECT t.id,t.project_id AS "projectId",p.content_revision AS revision,p.generation_revision AS generation
            FROM agent_threads t JOIN canvas_projects p ON p.id=t.project_id AND p.user_id=t.user_id WHERE t.id=$1 AND t.user_id=$2 AND p.deleted_at IS NULL`,[thread,user])).rows[0];
        if(!row)throw new HttpError(409,"CANVAS_PROJECT_NOT_FOUND");
        return {threadId:thread,projectId:row.projectId,baseRevision:Number(row.revision),baseGenerationRevision:Number(row.generation)};
    });
    res.json(binding);
});
export async function openCreationCanvas(user:string,id:string) {
    return transaction(async client=>{
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user]);
        const session=(await client.query(sessions+" AND coalesce(m.id,s.id)=$2",[user,id])).rows[0];
        if(!session)throw new HttpError(404,"CREATION_SESSION_NOT_FOUND");
        if(session.activeRunId)throw new HttpError(409,"AGENT_THREAD_BUSY");
        const saved=await linkedCanvas(client,user,id);
        const projectId=saved?.project_id || session.projectId || randomUUID();
        const threadId=saved?.id || randomUUID();
        const title=session.title || "创作对话";
        if(!saved){
            if(!session.projectId)await client.query("INSERT INTO canvas_projects(id,user_id,title) VALUES($1,$2,left($3,64))",[projectId,user,title]);
            await client.query("INSERT INTO agent_threads(id,user_id,project_id,title) VALUES($1,$2,$3,left($4,64))",[threadId,user,projectId,title]);
            await client.query("INSERT INTO creation_sessions(user_id,id) VALUES($1,$2) ON CONFLICT DO NOTHING",[user,id]);
        }
        const {outputs,results}=await creationMedia(client,user,id);
        const files=new Map<string,any>();
        for(const file of results)files.set(file.url,file);
        const works=files.size;
        const addReference=(file:any)=>{
            const key=file.kind==="text" ? JSON.stringify(file) : file.url;
            if(typeof key==="string" && !files.has(key) && (file.kind==="text" || key.startsWith("/api/files/")))files.set(key,file);
        };
        for(const task of outputs){
            const {references,referenceVideos,referenceAudios}=creationReferences(task.request || {});
            for(const [kind,refs] of Object.entries({image:references,video:referenceVideos,audio:referenceAudios}))
                for(const ref of refs)addReference({kind,title:ref.name,url:ref.url});
        }
        // Only public creative content and explicit replies. Never copy approval events, tool calls or Pi history.
        const items=(await client.query(`SELECT sequence,role,CASE WHEN sequence>$2 THEN text END AS text,detail->'attachments' AS attachments
            FROM agent_items WHERE thread_id=$1 AND (
                (role='user' AND (detail ? 'selectedNodeIds' OR detail->>'action'='reply')) OR
                (role='assistant' AND text<>'' AND NOT coalesce((detail->>'incomplete')::boolean,false)))
            ORDER BY sequence`,[session.threadId,saved?.delivered_sequence || 0])).rows;
        const notes=[];
        for(const item of items){
            for(const file of item.attachments || [])addReference(file);
            if(item.text)notes.push({role:item.role,text:item.text});
        }
        const brief=await readCreativeState(client,session.threadId);
        const plan=(await client.query(`SELECT detail->'result'->'steps' AS steps FROM agent_items
            WHERE thread_id=$1 AND role='tool' AND text='update_plan' AND detail->'result' ? 'steps'
            ORDER BY sequence DESC LIMIT 1`,[session.threadId])).rows[0]?.steps;
        const snapshot={title,notes,brief,plan,works,files:[...files.values()],sequence:items.at(-1)?.sequence || "0"};
        await client.query(`INSERT INTO creation_handoffs(user_id,session_id,thread_id,snapshot) VALUES($1,$2,$3,$4)
            ON CONFLICT(user_id,session_id) DO UPDATE SET thread_id=excluded.thread_id,snapshot=excluded.snapshot,
            delivered_sequence=CASE WHEN creation_handoffs.thread_id=excluded.thread_id THEN creation_handoffs.delivered_sequence ELSE 0 END,
            pending=creation_handoffs.pending OR creation_handoffs.thread_id<>excluded.thread_id
                OR (creation_handoffs.snapshot-'notes')<>(excluded.snapshot-'notes')`,[user,id,threadId,JSON.stringify(snapshot)]);
        return {projectId,threadId};
    });
}
historyRouter.post("/creation-sessions/:id/canvas",async(req,res)=>{
    res.json(await openCreationCanvas(res.locals.user.id,requireUuid(req.params.id)));
});
historyRouter.get("/creation-sessions/:id", async (req, res) => {
    const user=res.locals.user.id,id=requireUuid(req.params.id);
    const session=(await db.query(sessions+" AND coalesce(m.id,s.id)=$2",[user,id])).rows[0];
    if(!session)return res.json({entries:[]});
    const thread=session.threadId ? await readThread(user,session.threadId) : undefined;
    const { rows } = await db.query(`
        SELECT id,creation_turn_id AS "turnId",creation_slot AS slot,channel_id,capability,title,model,path,status,
            request,result,upstream_id,created_at,updated_at,error,upstream_error
        FROM generation_tasks WHERE user_id=$1 AND creation_session_id=$2 AND NOT hidden_from_history
        ORDER BY created_at,creation_slot`, [res.locals.user.id, requireUuid(req.params.id)]);
    res.json({ title:session.title,thread,entries: rows.map(task => {
        const { references, referenceVideos, referenceAudios, prompt, images } = taskHistory(task);
        const { upstream_error, ...record } = task;
        if (task.capability === "image") record.result = { data: images.map(({ dataUrl, storageKey, width, height, mimeType, bytes }: any) =>
            ({ url: dataUrl, storageKey, width, height, mimeType, bytes })) };
        return { ...record, references, referenceVideos, referenceAudios, prompt, error_message: taskErrorMessage(task) };
    }) });
});

historyRouter.get("/history/:capability", async (req, res) => {
    const { page, keyword, upstreamId } = z.object({ page: z.coerce.number().int().positive().default(1), keyword: z.string().default(""), upstreamId: z.string().optional() }).parse(req.query);
    const where = "user_id=$1 AND capability=$2 AND NOT hidden_from_history AND ($3='' OR request::text ILIKE '%'||$3||'%' OR model ILIKE '%'||$3||'%') AND ($4::text IS NULL OR upstream_id=$4)";
    const params = [res.locals.user.id, z.enum(["image", "video"]).parse(req.params.capability), keyword, upstreamId || null];
    const { rows } = await db.query(`SELECT * FROM generation_tasks WHERE ${where} ORDER BY created_at DESC LIMIT 10 OFFSET $5`, [...params, (page-1)*10]);
    const count = await db.query(`SELECT count(*) FROM generation_tasks WHERE ${where}`, params);
    res.json({ logs: rows.map(taskHistory), total: Number(count.rows[0].count) });
});
historyRouter.delete("/history/:id", async (req, res) => {
    const { rows } = await db.query("UPDATE generation_tasks SET hidden_from_history=true WHERE user_id=$1 AND id=$2 RETURNING request,result", [res.locals.user.id, requireUuid(req.params.id)]);
    if (rows[0]) await collectDeletedFiles(res.locals.user.id, [...fileReferences(rows[0])]);
    res.status(204).end();
});
