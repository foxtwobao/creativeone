import multer from "multer";
import { audioFileType } from "./audio.js";
import { Router, raw, type Response } from "express";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, writeFile, unlink, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { db, transaction } from "./db.js";
import { env } from "./config.js";
import { HttpError, requireKey, requireUuid } from "./http.js";
import { storedMediaMetadata } from "./media-metadata.js";
import { ensureImagePreviewFile, imagePreviewPath } from "./image-preview.js";

const namespace = z.enum(["app_state", "preferences", "image_generation_logs", "video_generation_logs"]);
const fileNamespace = z.enum(["image_files", "media_files"]);
const mediaRoot = resolve(env.MEDIA_DIR);
export const fileUrl = (ns: string, key: string) => `/api/files/${ns}/${key}`;

function referenceSignature(diskId: string, expires: string) {
    return createHmac("sha256", env.IDONE_CLIENT_SECRET).update(`wan-media:${diskId}:${expires}`).digest("hex");
}

function signedMediaUrl(diskId: string, expiresAt: number) {
    const expires = String(expiresAt);
    const url = new URL(`/api/public/media/${diskId}`, env.APP_ORIGIN);
    url.searchParams.set("expires", expires);
    url.searchParams.set("signature", referenceSignature(diskId, expires));
    return url.toString();
}

export async function mediaReferenceForUser(userId: string, ns: string, key: string, expiresAt: number) {
    if (new URL(env.APP_ORIGIN).protocol !== "https:") throw new HttpError(409, "WAN_PUBLIC_ORIGIN_REQUIRED");
    const { rows } = await db.query("SELECT disk_id FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3", [userId, ns, key]);
    if (!rows[0]) throw new HttpError(404, "FILE_NOT_FOUND");
    return signedMediaUrl(rows[0].disk_id, expiresAt);
}

export async function signWanMedia(userId: string, media: { type: string; url: string }[]) {
    const expiresAt = Date.now() + 30 * 60_000;
    for (const ref of media) {
        if (!ref.url.startsWith("/api/files/")) continue;
        const match = /^\/api\/files\/(image_files|media_files)\/([^/?#]+)$/.exec(ref.url);
        if (!match) throw new HttpError(400, "INVALID_FILE_REFERENCE");
        if (new URL(env.APP_ORIGIN).protocol !== "https:") throw new HttpError(409, "WAN_PUBLIC_ORIGIN_REQUIRED");
        const { rows } = await db.query("SELECT disk_id,mime_type FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3", [userId, match[1], decodeURIComponent(match[2])]);
        if (!rows[0]) throw new HttpError(404, "FILE_NOT_FOUND");
        const kind = ref.type === "reference_video" ? "video" : ref.type === "reference_audio" ? "audio" : "image";
        if (!rows[0].mime_type.startsWith(`${kind}/`)) throw new HttpError(400, "INVALID_FILE_REFERENCE");
        ref.url = signedMediaUrl(rows[0].disk_id, expiresAt);
    }
}

export async function signVideoMedia(userId: string, input: { metadata?: { input?: { media?: { type: string; url: string }[] } } }) {
    await signWanMedia(userId, input.metadata?.input?.media || []);

}

export const publicMediaRouter = Router();
publicMediaRouter.get("/public/media/:diskId", async (req, res) => {
    const diskId = z.uuid().parse(req.params.diskId);
    const expires = String(req.query.expires || "");
    const signature = String(req.query.signature || "");
    if (!/^\d+$/.test(expires) || Number(expires) <= Date.now() || !/^[a-f0-9]{64}$/.test(signature)) throw new HttpError(403, "MEDIA_LINK_EXPIRED");
    if (!timingSafeEqual(Buffer.from(signature, "hex"), Buffer.from(referenceSignature(diskId, expires), "hex"))) throw new HttpError(403, "MEDIA_LINK_EXPIRED");
    const { rows } = await db.query("SELECT mime_type FROM files WHERE disk_id=$1", [diskId]);
    if (!rows[0]) throw new HttpError(404, "FILE_NOT_FOUND");
    res.setHeader("Content-Type", rows[0].mime_type);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.sendFile(resolve(mediaRoot, diskId));
});

export function fileReferences(value: unknown, references = new Set<string>()): Set<string> {
    if (typeof value === "string") {
        if (value.startsWith("blob:")) throw new HttpError(400, "LOCAL_BLOB_NOT_SYNCABLE");
        const url = /^\/api\/files\/(?:image_files|media_files)\/([^/?#]+)$/.exec(value);
        if (url) references.add(decodeURIComponent(url[1]));
        if (value.startsWith("{") || value.startsWith("[")) {
            let parsed: unknown;
            try { parsed = JSON.parse(value); } catch { return references; }
            fileReferences(parsed, references);
        }
    } else if (Array.isArray(value)) value.forEach((item) => fileReferences(item, references));
    else if (value && typeof value === "object") {
        const record = value as Record<string, unknown>;
        if (typeof record.storageKey === "string" && record.storageKey) references.add(record.storageKey);
        if (Array.isArray(record.references)) for (const key of record.references) if (typeof key === "string" && /^(image|file|video|audio):/.test(key)) references.add(key);
        Object.values(record).forEach((item) => fileReferences(item, references));
    }
    return references;
}
export function assertReferenceImageSize(bytes: number) {
    if (bytes > env.MAX_REFERENCE_IMAGE_BYTES) throw new HttpError(413, "REFERENCE_IMAGE_TOO_LARGE");
}
export async function assertReferenceImages(userId: string, value: unknown, client: Pick<typeof db, "query"> = db) {
    const inline = (item: unknown) => {
        if (typeof item === "string" && item.startsWith("data:image/")) {
            const comma = item.indexOf(",");
            if (comma >= 0) assertReferenceImageSize(item.slice(0, comma).endsWith(";base64")
                ? Buffer.from(item.slice(comma + 1), "base64").length : Buffer.byteLength(decodeURIComponent(item.slice(comma + 1))));
        } else if (Array.isArray(item)) item.forEach(inline);
        else if (item && typeof item === "object") Object.values(item).forEach(inline);
    };
    inline(value);
    const keys = [...fileReferences(value)];
    if (!keys.length) return;
    const { rows } = await client.query("SELECT bytes FROM files WHERE user_id=$1 AND key=ANY($2::text[]) AND mime_type LIKE 'image/%'", [userId, keys]);
    for (const file of rows) assertReferenceImageSize(Number(file.bytes));
}

export async function saveFile(userId: string, ns: string, key: string, bytes: Buffer, mime: string, client: Pick<typeof db, "query"> = db) {
    if (bytes.length > env.MAX_MEDIA_BYTES) throw new HttpError(413, "FILE_TOO_LARGE");
    if (!/^(image\/(png|jpeg|webp|gif|avif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/octet-stream)$/.test(mime)) throw new HttpError(415, "UNSUPPORTED_MEDIA");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const diskId = randomUUID();
    await mkdir(mediaRoot, { recursive: true });
    await writeFile(resolve(mediaRoot, diskId), bytes, { flag: "wx" });
    try {
        const result = await client.query("INSERT INTO files (user_id,namespace,key,disk_id,mime_type,bytes,digest) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING disk_id", [userId, ns, key, diskId, mime, bytes.length, digest]);
        if (!result.rowCount) {
            await unlink(resolve(mediaRoot, diskId));
            const old = await client.query("SELECT digest FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3", [userId, ns, key]);
            if (old.rows[0]?.digest !== digest) throw new HttpError(409, "FILE_KEY_CONFLICT");
        }
    } catch (error) { await unlink(resolve(mediaRoot, diskId)).catch(() => undefined); throw error; }
    return fileUrl(ns, key);
}

// Deletion is requested explicitly. References in other devices' documents and
// server generation records keep the file alive; there is no age-based pruning.
export async function collectDeletedFiles(userId: string, candidates: string[] = []) {
    const deleted = await transaction(async (client) => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        await client.query("UPDATE files SET delete_requested=true WHERE user_id=$1 AND key=ANY($2::text[])", [userId, candidates]);
        const documents = await client.query("SELECT value FROM documents WHERE user_id=$1 AND NOT deleted UNION ALL SELECT jsonb_build_object('nodes',nodes,'connections',connections,'chatSessions',chat_sessions) AS value FROM canvas_projects WHERE user_id=$1 AND deleted_at IS NULL UNION ALL SELECT c.inverse AS value FROM canvas_project_commands c JOIN canvas_projects p ON p.id=c.project_id WHERE p.user_id=$1 AND p.deleted_at IS NULL AND c.inverse IS NOT NULL UNION ALL SELECT result AS value FROM generation_tasks WHERE user_id=$1 AND result IS NOT NULL AND NOT (hidden_from_works AND hidden_from_history) UNION ALL SELECT request AS value FROM generation_tasks WHERE user_id=$1 AND request IS NOT NULL AND NOT (hidden_from_works AND hidden_from_history) UNION ALL SELECT h.snapshot->'files' AS value FROM creation_handoffs h JOIN agent_threads t ON t.id=h.thread_id JOIN canvas_projects p ON p.id=t.project_id WHERE h.user_id=$1 AND p.deleted_at IS NULL UNION ALL SELECT input AS value FROM agent_runs WHERE user_id=$1 UNION ALL SELECT context AS value FROM agent_runs WHERE user_id=$1 UNION ALL SELECT a.result AS value FROM agent_tool_receipts a JOIN agent_runs r ON r.id=a.run_id WHERE r.user_id=$1", [userId]);
        const references = new Set<string>();
        for (const row of documents.rows) fileReferences(row.value, references);
        const { rows } = await client.query("DELETE FROM files WHERE user_id=$1 AND (delete_requested OR key=ANY($3::text[])) AND NOT (key=ANY($2::text[])) RETURNING disk_id", [userId, [...references], candidates]);
        return rows;
    });
    for (const row of deleted) {
        const path = resolve(mediaRoot, row.disk_id);
        await Promise.all([unlink(path).catch(() => undefined), unlink(imagePreviewPath(path)).catch(() => undefined)]);
    }
}
export const storageRouter = Router();
storageRouter.post(["/files/canvas-import","/files/archive"], multer({ storage: multer.memoryStorage(), limits: { fileSize: env.MAX_MEDIA_BYTES } }).single("file"), async (req, res) => {
    if (!req.file || !/^(image|video|audio)\//.test(req.file.mimetype)) throw new HttpError(415, "UNSUPPORTED_MEDIA");
    if (req.file.mimetype.startsWith("audio/")) req.file.mimetype = (await audioFileType(req.file.buffer)).mimeType;
    const image = req.file.mimetype.startsWith("image/");
    if (image) {
        const metadata = await sharp(req.file.buffer).metadata().catch(() => null);
        if (!metadata?.width || !metadata.height) throw new HttpError(400, "INVALID_CANVAS_ARCHIVE");
    }
    if (req.path === "/files/archive") {
        const input = z.object({ title: z.string().trim().min(1), source: z.enum(["导入","参考素材","画布上传","视频截帧"]), folder: z.uuid().optional() }).parse(req.body);
        if (image) assertReferenceImageSize(req.file.size);
        const result = await archiveUpload(res.locals.user.id, req.file, input);
        return res.status(result.reused ? 200 : 201).json(result);
    }
    const key = `${image ? "image" : "file"}:${randomUUID()}`;
    const url = await saveFile(res.locals.user.id, image ? "image_files" : "media_files", key, req.file.buffer, req.file.mimetype);
    res.status(201).json(await storedFileInfo(res.locals.user.id, url));
});
export async function storedFileInfo(userId: string, url: string, client: Pick<typeof db, "query"> = db) {
    const match = /^\/api\/files\/(image_files|media_files)\/([^/?#]+)$/.exec(url);
    if (!match) throw new HttpError(400, "INVALID_FILE_REFERENCE");
    const ns = match[1], key = decodeURIComponent(match[2]);
    const { rows } = await client.query("SELECT * FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3", [userId, ns, key]);
    if (!rows[0]) throw new HttpError(404, "FILE_NOT_FOUND");
    const file = rows[0];
    const metadata = file.mime_type.startsWith("image/") ? await sharp(resolve(mediaRoot, file.disk_id)).metadata().catch(() => ({} as { width?: number; height?: number })) : await storedMediaMetadata(file.disk_id, file.mime_type);
    return { url: fileUrl(ns, key), storageKey: key, bytes: Number(file.bytes), mimeType: file.mime_type, width: metadata.width || 0, height: metadata.height || 0, ...("durationMs" in metadata && typeof metadata.durationMs === "number" ? { durationMs: metadata.durationMs } : {}) };
}
export async function inlineStoredFile(userId: string, url: string) {
    const file = await storedFileInfo(userId, url);
    if (file.mimeType.startsWith("image/")) assertReferenceImageSize(file.bytes);
    const { rows } = await db.query("SELECT disk_id FROM files WHERE user_id=$1 AND key=$2", [userId, file.storageKey]);
    return `data:${file.mimeType};base64,${(await readFile(resolve(mediaRoot, rows[0].disk_id))).toString("base64")}`;
}
storageRouter.post("/files/import", async (req, res) => {
    const { downloadRemoteMedia, saveDownloadedMedia } = await import("./media.js");
    const media = await downloadRemoteMedia(z.object({ url: z.url() }).parse(req.body).url, AbortSignal.timeout(600_000));
    if (media.mimeType.startsWith("image/")) assertReferenceImageSize(media.bytes.length);
    const file = await saveDownloadedMedia(res.locals.user.id, media);
    res.json(await storedFileInfo(res.locals.user.id, file.url));
});
storageRouter.post("/files/info", async (req, res) => res.json(await storedFileInfo(res.locals.user.id, z.object({ url: z.string() }).parse(req.body).url)));

const assetKey = "infinite-canvas:asset_store";
const managedKeys = [assetKey, "infinite-canvas:canvas_store", "infinite-canvas:ai_config_store", "infinite-canvas:plugin_store", "infinite-canvas:prompt_source_store_v2"];
const assetFields = z.object({
    title: z.string(), coverUrl: z.string(), tags: z.array(z.string()), source: z.string().optional(), note: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
});
const mediaFields = { storageKey: z.string().optional(), width: z.number(), height: z.number(), bytes: z.number(), mimeType: z.string() };
const assetInput = z.discriminatedUnion("kind", [
    assetFields.extend({ kind: z.literal("text"), data: z.object({ content: z.string() }) }).strict(),
    assetFields.extend({ kind: z.literal("image"), data: z.object({ ...mediaFields, dataUrl: z.string() }) }).strict(),
    assetFields.extend({ kind: z.literal("audio"), data: z.object({ ...mediaFields, url: z.string(), durationMs: z.number().optional() }) }).strict(),
    assetFields.extend({ kind: z.literal("video"), data: z.object({ ...mediaFields, url: z.string(), durationMs:z.number().optional() }) }).strict(),
]);
type SavedAsset = z.infer<typeof assetInput> & { id: string; createdAt: string; updatedAt: string };
export async function readAssets(userId: string, client: Pick<typeof db, "query"> = db): Promise<SavedAsset[]> {
    const { rows } = await client.query("SELECT value FROM documents WHERE user_id=$1 AND namespace='app_state' AND key=$2 AND NOT deleted", [userId, assetKey]);
    const assets: SavedAsset[] = rows[0] ? JSON.parse(rows[0].value).state.assets : [];
    return assets.map((asset) => {
        if (asset.kind === "text" || !asset.data.storageKey) return asset;
        const url = fileUrl(asset.kind === "image" ? "image_files" : "media_files", asset.data.storageKey);
        return asset.kind === "image" ? { ...asset, data: { ...asset.data, dataUrl: url } } : { ...asset, data: { ...asset.data, url } };
    });
}
// File identity and the asset list are scoped to the account. Concurrent uploads of
// the same original reuse its asset without renaming it or moving it to another folder.
async function archiveUpload(user:string,file:Express.Multer.File,input:{title:string;source:string;folder?:string}) {
    const image=file.mimetype.startsWith("image/");
    const ns=image?"image_files":"media_files";
    const digest=createHash("sha256").update(file.buffer).digest("hex");
    return transaction(async client=>{
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[user]);
        if(input.folder && !(await client.query("SELECT 1 FROM work_folders WHERE user_id=$1 AND id=$2",[user,input.folder])).rowCount)
            throw new HttpError(404,"FOLDER_NOT_FOUND");
        const matches=await client.query("SELECT key FROM files WHERE user_id=$1 AND namespace=$2 AND digest=$3 AND split_part(mime_type,'/',1)=$4",
            [user,ns,digest,file.mimetype.split("/")[0]]);
        const keys=new Set(matches.rows.map(row=>row.key));
        const assets=await readAssets(user,client);
        const existing=assets.find(a=>a.kind!=="text" && a.data.storageKey && keys.has(a.data.storageKey));
        if(existing && existing.kind!=="text")return {asset:existing,reused:true};
        const key=`${image?"image":"file"}:${randomUUID()}`;
        const url=await saveFile(user,ns,key,file.buffer,file.mimetype,client);
        const info=await storedFileInfo(user,url,client);
        const data=assetInput.parse({title:input.title,source:input.source,coverUrl:"",tags:[],
            kind:file.mimetype.split("/")[0],data:image?{...info,dataUrl:url}:info});
        const now=new Date().toISOString(),asset={...data,id:randomUUID(),createdAt:now,updatedAt:now};
        await writeAssets(user,[asset,...assets],client);
        if(input.folder)await client.query("INSERT INTO work_locations(user_id,work_id,folder_id) VALUES ($1,$2,$3)",[user,"asset:"+asset.id,input.folder]);
        return {asset,reused:false};
    });
}

async function writeAssets(user:string,assets:SavedAsset[],client:Pick<typeof db,"query">){
    await client.query(`INSERT INTO documents(user_id,namespace,key,value) VALUES($1,'app_state',$2,$3)
        ON CONFLICT(user_id,namespace,key) DO UPDATE SET value=EXCLUDED.value,revision=documents.revision+1,deleted=false,updated_at=now()`,
        [user,assetKey,JSON.stringify(JSON.stringify({state:{assets},version:0}))]);
}
// Project only file references from account-owned documents. No original media, prompts or tool payloads leave the service.
storageRouter.get("/storage-usage",async(_req,res)=>{
    const user=res.locals.user.id;
    const {rows}=await db.query("SELECT namespace,key,mime_type,bytes FROM files WHERE user_id=$1 ORDER BY bytes DESC,key",[user]);
    const files=rows.map(row=>({key:row.key,url:fileUrl(row.namespace,encodeURIComponent(row.key)),mimeType:row.mime_type,bytes:Number(row.bytes),
        locations:new Map<string,{kind:string;title:string;to:string}>()}));
    const index=new Map(files.map(file=>[file.key,file]));
    const add=(key:string,kind:string,title:string,to:string)=>index.get(key)?.locations.set(to.split("&type=")[0],{kind,title,to});
    const sources=await db.query(`WITH sources AS (
        SELECT '画布' AS kind,p.title,'/canvas/'||p.id AS path,p.nodes AS data
        FROM canvas_projects p WHERE p.user_id=$1 AND p.deleted_at IS NULL
        UNION ALL
        SELECT '创作对话',coalesce(s.title,t.title,nullif(g.title,''),left(g.request->>'user_prompt',64),'创作记录'),
            '/create?session='||g.creation_session_id||'&type='||g.capability,jsonb_build_array(g.request,g.result)
        FROM generation_tasks g LEFT JOIN creation_sessions s ON s.id=g.creation_session_id AND s.user_id=g.user_id
        LEFT JOIN agent_threads t ON t.id=s.thread_id AND t.user_id=$1
        WHERE g.user_id=$1 AND g.creation_session_id IS NOT NULL AND NOT g.hidden_from_history AND NOT coalesce(s.archived,false)
        UNION ALL
        SELECT CASE WHEN s.id IS NULL THEN '画布助手' ELSE '创作对话' END,coalesce(s.title,t.title),
            CASE WHEN s.id IS NULL THEN '/canvas/'||p.id||'?thread='||t.id ELSE '/create?session='||s.id||'&type=agent' END,
            source.data
        FROM agent_threads t JOIN canvas_projects p ON p.id=t.project_id AND p.user_id=$1 AND p.deleted_at IS NULL
        LEFT JOIN creation_sessions s ON s.thread_id=t.id AND s.user_id=$1
        CROSS JOIN LATERAL (
            SELECT r.input->'attachments' AS data FROM agent_runs r WHERE r.thread_id=t.id AND r.user_id=$1
            UNION ALL SELECT h.snapshot->'files' FROM creation_handoffs h WHERE h.thread_id=t.id AND h.user_id=$1
            UNION ALL SELECT a.result FROM agent_tool_receipts a JOIN agent_runs r ON r.id=a.run_id WHERE r.thread_id=t.id AND r.user_id=$1
        ) source WHERE t.user_id=$1 AND NOT coalesce(s.archived,false)
    ) SELECT kind,title,path,jsonb_path_query_array(data,'$.**.storageKey') AS keys,
        jsonb_path_query_array(data,'$.**.references[*]') AS refs,
        jsonb_path_query_array(data,'$.** ? (@.type() == "string" && @ starts with "/api/files/")') AS urls
        FROM sources WHERE data IS NOT NULL`,[user]);
    for(const source of sources.rows){
        const keys=fileReferences({references:source.refs,urls:source.urls},new Set<string>(source.keys));
        for(const key of keys)add(key,source.kind,source.title,source.path);
    }
    for(const asset of await readAssets(user))if(asset.kind!=="text" && asset.data.storageKey)
        add(asset.data.storageKey,"素材",asset.title,"/assets");
    res.json({files:files.map(file=>({...file,locations:[...file.locations.values()]}))});
});
export async function addTextOrImageAsset(userId:string,value:unknown,client:Pick<typeof db,"query">) {
    const data=assetInput.parse(value);
    if (!["text","image"].includes(data.kind)) throw new HttpError(400,"INVALID_FILE_REFERENCE");
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[userId]);
    for (const reference of fileReferences(data)) if (!(await client.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2",[userId,reference])).rowCount) throw new HttpError(409,"FILE_NOT_SYNCED");
    const now=new Date().toISOString(),asset={...data,id:randomUUID(),createdAt:now,updatedAt:now},assets=[asset,...await readAssets(userId,client)];
    await writeAssets(userId,assets,client);
    return asset;
}
export async function addCreativeAsset(userId:string,value:unknown,client:Pick<typeof db,"query">) {
    const data=assetInput.parse(value);
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE",[userId]);
    for(const reference of fileReferences(data))if(!(await client.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2 AND NOT delete_requested",[userId,reference])).rowCount)throw new HttpError(409,"FILE_NOT_SYNCED");
    if(data.kind!=="text"){
        const namespace=data.kind==="image"?"image_files":"media_files";
        const url=fileUrl(namespace,data.data.storageKey||"");
        const file=await storedFileInfo(userId,url,client);
        if(!file.mimeType.startsWith(`${data.kind}/`))throw new HttpError(415,"UNSUPPORTED_MEDIA");
        if(data.kind==="image")data.data={...file,dataUrl:url};
        else data.data={...file,url};
    }
    const now=new Date().toISOString(),asset={...data,id:randomUUID(),createdAt:now,updatedAt:now};
    await writeAssets(userId,[asset,...await readAssets(userId,client)],client);
    return asset;
}
storageRouter.get("/assets", async (_req, res) => res.json({ assets: await readAssets(res.locals.user.id) }));
storageRouter.all(["/assets", "/assets/:id"], async (req, res, next) => {
    if (!["POST", "PATCH", "DELETE"].includes(req.method)) return next();
    if ((req.method === "POST") === Boolean(req.params.id)) throw new HttpError(405, "METHOD_NOT_ALLOWED");
    const userId = res.locals.user.id;
    let removed: string[] = [];
    const asset = await transaction(async (client) => {
        if (req.method === "POST" && ["text","image"].includes(req.body?.kind)) return addTextOrImageAsset(userId,req.body,client);
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        const assets = await readAssets(userId, client);
        const index = assets.findIndex((item) => item.id === req.params.id);
        if (req.method !== "POST" && index < 0) throw new HttpError(404, "ASSET_NOT_FOUND");
        let saved: SavedAsset | undefined;
        if (req.method === "DELETE") { removed = [...fileReferences(assets[index])]; assets.splice(index, 1); }
        else {
            const previous = assets[index];
            const body = req.method === "POST" ? req.body : assetFields.extend({ kind: z.enum(["text", "image", "video", "audio"]), data: z.unknown() }).partial().strict().parse(req.body);
            const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...existing } = previous || {};
            const data = assetInput.parse({ ...existing, ...body });
            for (const reference of fileReferences(data)) {
                const file = await client.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2", [userId, reference]);
                if (!file.rowCount) throw new HttpError(409, "FILE_NOT_SYNCED");
            }
            if (data.kind === "audio") {
                const file = await storedFileInfo(userId, data.data.url, client);
                if (!file.mimeType.startsWith("audio/")) throw new HttpError(400, "INVALID_AUDIO_FILE");
                data.data = { ...file, durationMs: file.durationMs };
                if (data.metadata?.taskId) {
                    const task = (await client.query("SELECT result,request FROM generation_tasks WHERE id=$1 AND user_id=$2 AND capability='audio'", [requireUuid(String(data.metadata.taskId)), userId])).rows[0];
                    if (!task?.result?.audios?.some((item: any) => item.file?.storageKey === file.storageKey)) throw new HttpError(400, "INVALID_FILE_REFERENCE");
                    data.metadata = { ...data.metadata, source: "audio-page", audioType: task.request.audio_type };
                } else if (data.metadata) {
                    delete data.metadata.audioType;
                    if (data.metadata.source === "audio-page") delete data.metadata.source;
                }
            }
            const now = new Date().toISOString();
            saved = { ...data, id: previous?.id || randomUUID(), createdAt: previous?.createdAt || now, updatedAt: now };
            if (req.method === "POST") assets.unshift(saved); else { removed = [...fileReferences(previous)].filter((key) => !fileReferences(saved).has(key)); assets[index] = saved; }
        }
        await writeAssets(userId,assets,client);
        return saved;
    });
    if (req.method === "DELETE") res.status(204).end(); else res.status(req.method === "POST" ? 201 : 200).json({ asset });
    void collectDeletedFiles(userId, removed).catch(() => undefined);
});

storageRouter.post("/files/sign", async (req, res) => {
    const body = z.object({ namespace: fileNamespace, key: z.string().regex(/^[\w:.-]+$/) }).strict().parse(req.body);
    const expiresAt = Date.now() + 30 * 60_000;
    res.json({ url: await mediaReferenceForUser(res.locals.user.id, body.namespace, body.key, expiresAt) });
});
storageRouter.get("/storage/:namespace", async (req, res) => {
    const ns = namespace.parse(req.params.namespace);
    res.json({ entries: (await db.query("SELECT key,value,revision,deleted FROM documents WHERE user_id=$1 AND namespace=$2 AND NOT (key=ANY($3::text[])) AND namespace NOT IN ('image_generation_logs','video_generation_logs') ORDER BY key", [res.locals.user.id, ns, managedKeys])).rows });
});
storageRouter.put("/storage/:namespace/:key", async (req, res) => {
    const ns = namespace.parse(req.params.namespace), key = requireKey(req.params.key);
    if (ns === "app_state" && key === assetKey) throw new HttpError(410, "ASSET_API_REQUIRED");
    if (managedKeys.includes(key) || ["image_generation_logs", "video_generation_logs"].includes(ns)) throw new HttpError(410, "RESOURCE_API_REQUIRED");
    const body = z.object({ value: z.unknown(), deleted: z.boolean() }).strict().parse(req.body);
    const serialized = JSON.stringify(body.value ?? null);
    if (/"blob:[^"]*"/.test(serialized)) throw new HttpError(400, "LOCAL_BLOB_NOT_SYNCABLE");
    const revision = await transaction(async (client) => {
        await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [res.locals.user.id]);
        const current = await client.query("SELECT revision FROM documents WHERE user_id=$1 AND namespace=$2 AND key=$3", [res.locals.user.id, ns, key]);
        if (!body.deleted) for (const reference of fileReferences(body.value)) {
            const file = await client.query("SELECT 1 FROM files WHERE user_id=$1 AND key=$2", [res.locals.user.id, reference]);
            if (!file.rowCount) throw new HttpError(409, "FILE_NOT_SYNCED");
        }
        const next = (current.rows[0]?.revision || 0) + 1;
        await client.query(`INSERT INTO documents (user_id,namespace,key,value,revision,deleted) VALUES ($1,$2,$3,$4,$5,$6)
            ON CONFLICT (user_id,namespace,key) DO UPDATE SET value=EXCLUDED.value,revision=EXCLUDED.revision,deleted=EXCLUDED.deleted,updated_at=now()`, [res.locals.user.id, ns, key, serialized, next, body.deleted]);
        return next;
    });
    res.json({ revision });
    void collectDeletedFiles(res.locals.user.id).catch(() => undefined);
});
storageRouter.put("/files/:namespace/:key", (req, res, next) => {
    const image = req.params.namespace === "image_files" || req.is("image/*");
    if (image && Number(req.get("Content-Length")) > env.MAX_REFERENCE_IMAGE_BYTES) throw new HttpError(413, "REFERENCE_IMAGE_TOO_LARGE");
    raw({ type: () => true, limit: image ? Math.min(env.MAX_MEDIA_BYTES, env.MAX_REFERENCE_IMAGE_BYTES) : env.MAX_MEDIA_BYTES })(req, res, next);
}, async (req, res) => {
    const ns = fileNamespace.parse(req.params.namespace), key = requireKey(req.params.key);
    if (!Buffer.isBuffer(req.body)) throw new HttpError(400, "FILE_REQUIRED");
    res.json({ url: await saveFile(res.locals.user.id, ns, key, req.body, (req.get("Content-Type") || "application/octet-stream").split(";")[0]) });
});
storageRouter.get("/files/:namespace", async (req, res) => {
    const ns = fileNamespace.parse(req.params.namespace);
    const { rows } = await db.query("SELECT key FROM files WHERE user_id=$1 AND namespace=$2 AND NOT delete_requested ORDER BY key", [res.locals.user.id, ns]);
    res.json({ keys: rows.map((row) => row.key) });
});
export async function sendStoredFile(res: Response, userId: string, namespace: unknown, fileKey: unknown, preview: boolean) {
    const ns = fileNamespace.parse(namespace), key = requireKey(fileKey);
    const { rows } = await db.query("SELECT * FROM files WHERE user_id=$1 AND namespace=$2 AND key=$3", [userId, ns, key]);
    if (!rows[0]) throw new HttpError(404, "FILE_NOT_FOUND");
    if (preview && !rows[0].mime_type.startsWith("image/")) throw new HttpError(415, "UNSUPPORTED_MEDIA");
    const original = resolve(mediaRoot, rows[0].disk_id);
    const path = preview ? await ensureImagePreviewFile(original) : original;
    res.setHeader("Content-Type", preview ? "image/webp" : rows[0].mime_type);
    res.setHeader("Cache-Control", "private, no-cache");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.sendFile(path);
}
storageRouter.get("/files/:namespace/:key", async (req, res) => {
    await sendStoredFile(res, res.locals.user.id, req.params.namespace, req.params.key, req.query.preview === "1");
});
storageRouter.delete("/files/:namespace/:key", async (req, res) => {
    const ns = fileNamespace.parse(req.params.namespace), key = requireKey(req.params.key);
    await db.query("UPDATE files SET delete_requested=true WHERE user_id=$1 AND namespace=$2 AND key=$3", [res.locals.user.id, ns, key]);
    await collectDeletedFiles(res.locals.user.id);
    res.json({ ok: true });
});
