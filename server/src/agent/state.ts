import { randomUUID, createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { ModelMessage } from "ai";
import { transaction } from "../db.js";
import { applyCanvasCommand } from "../business.js";
import { modelErrorMessage } from "../model-errors.js";
import { HttpError } from "../http.js";
import type { ContextCheckpoint } from "./memory.js";
import { AGENT_STORAGE_VERSION } from "./config.js";
import { queuePiInput } from "./pi-inputs.js";

export type Client = Pick<PoolClient, "query">;
export type Run = {
    id: string; thread_id: string; user_id: string; project_id: string; status: string; execution_token: string | null;
    pi_needs_compaction:boolean; input: any; model_config: any; context: ModelMessage[]; skills: Record<string, any>; sources: Record<string, string>;
    revision: string | number; generation_revision: string | number; wait: any; wait_version: number;
    decision_count: number; token_count: string | number; budget_start: { decisions: number; tokens: number };
    context_checkpoint:ContextCheckpoint; context_anchor:number; input_token_ratio:number;
    excluded_tasks: string[]; storage_version: number; error?: string; created_at: Date; updated_at: Date;
};
export const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const sourceHash = (node: any) => digest({ id: node.id, type: node.type, metadata: node.metadata, title: node.title });
export async function lockRun(client: Client, id: string, userId: string, token?: string): Promise<Run> {
    await client.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
    const thread = (await client.query("SELECT t.* FROM agent_threads t JOIN agent_runs r ON r.thread_id=t.id WHERE r.id=$1 AND t.user_id=$2 FOR UPDATE OF t", [id,userId])).rows[0];
    if (!thread) throw new HttpError(404, "AGENT_RUN_NOT_FOUND");
    const run = (await client.query("SELECT * FROM agent_runs WHERE id=$1 AND user_id=$2 FOR UPDATE", [id,userId])).rows[0];
    if (run.storage_version !== AGENT_STORAGE_VERSION) throw new HttpError(409, "AGENT_STORAGE_VERSION");
    if (token && (run.execution_token !== token || thread.active_run_id !== id || run.status !== "running")) throw new HttpError(409, "AGENT_EXECUTION_CHANGED");
    return { ...run, project_id: thread.project_id };
}
export async function item(client: Client, run: Pick<Run,"thread_id"|"id">, role: string, text = "", detail?: unknown, itemId = randomUUID()) {
    await client.query("INSERT INTO agent_items(thread_id,turn_id,item_id,role,text,detail) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(item_id) DO UPDATE SET text=EXCLUDED.text,detail=EXCLUDED.detail WHERE agent_items.thread_id=EXCLUDED.thread_id AND agent_items.turn_id=EXCLUDED.turn_id AND agent_items.role='assistant' AND (agent_items.detail->>'streaming')::boolean IS TRUE", [run.thread_id,run.id,itemId,role,text,detail === undefined ? null : JSON.stringify(detail)]);
    await client.query("UPDATE agent_threads SET updated_at=now() WHERE id=$1",[run.thread_id]);
    if(["user","system"].includes(role))await queuePiInput(client,run,{role,text,detail},itemId);
}
export async function setState(client: Client, run: Run, status: string, wait: unknown = null, error: string | null = null) {
    if (status !== "running") await client.query("UPDATE agent_items SET detail=detail || '{\"streaming\":false,\"incomplete\":true}'::jsonb WHERE turn_id=$1 AND detail->>'streaming'='true'",[run.id]);
    await client.query("UPDATE agent_runs SET status=$2,wait=$3,wait_version=wait_version+1,execution_token=CASE WHEN $2 IN ('waiting_input','waiting_tasks','waiting_confirmation') THEN execution_token ELSE NULL END,error=$4,updated_at=now() WHERE id=$1", [run.id,status,JSON.stringify(wait),error]);
    if (["completed","failed","cancelled"].includes(status)) await client.query("UPDATE agent_threads SET active_run_id=NULL,updated_at=now() WHERE id=$1 AND active_run_id=$2", [run.thread_id,run.id]);
}
export async function saveReceipt(client: Client, run: Run, call: { toolCallId: string; toolName: string; input: unknown }, result: unknown, elapsedMs?:number) {
    await client.query("INSERT INTO agent_tool_receipts(run_id,call_id,name,input,result,elapsed_ms) VALUES($1,$2,$3,$4,$5,$6)", [run.id,call.toolCallId,call.toolName,JSON.stringify(call.input),JSON.stringify(result),elapsedMs]);
    const receipt=result as {taskIds?:string[];reusedTaskIds?:string[]};
    if(run.model_config.creationSessionId && ["submit_generation","workbench_image_generate","workbench_video_generate","workbench_audio_generate"].includes(call.toolName) && receipt?.taskIds?.length){
        const created=receipt.taskIds.filter(id=>!receipt.reusedTaskIds?.includes(id));
        // Workbench slots share one prompt. Separate canvas outputs may have different inputs.
        const turn=call.toolName==="submit_generation" ? null : randomUUID();
        await client.query(`UPDATE generation_tasks SET creation_session_id=$1, creation_turn_id=coalesce($2::uuid,id),
            creation_slot=CASE WHEN $2::uuid IS NULL THEN 0 ELSE array_position($3::uuid[],id)-1 END
            WHERE user_id=$4 AND id=ANY($3::uuid[]) AND creation_session_id IS NULL AND capability IN ('image','video','audio')`,
            [run.model_config.creationSessionId,turn,created,run.user_id]);
    }
    await item(client,run,"tool",call.toolName,{ callId:call.toolCallId,result });
    const pending=await client.query("UPDATE agent_pi_pending SET result=$3 WHERE run_id=$1 AND call_id=$2 AND result IS NULL RETURNING call_id",[run.id,call.toolCallId,JSON.stringify(result)]);
    if(pending.rowCount&&call.toolName!=="request_user_input")await queuePiInput(client,run,{type:"operation_result",callId:call.toolCallId,name:call.toolName,result});
}
export async function finishStep(client: Client, run: Run, step: any) {
    const receipts = (await client.query("SELECT call_id FROM agent_tool_receipts WHERE run_id=$1 AND call_id=ANY($2::text[])", [run.id,step.decision.calls.map((call:any)=>call.toolCallId)])).rows;
    const calls = step.decision.calls;
    if (!calls.every((call: any) => receipts.some(row => row.call_id === call.toolCallId))) return false;
    await client.query("UPDATE agent_steps SET status='finished' WHERE run_id=$1 AND step=$2", [run.id,step.step]);
    return true;
}
export const authorizationPause=(code:string)=>({type:"authorization",code,recovery:["APP_USER_LOGIN_REQUIRED","APP_USER_AUTHORIZATION_REQUIRED","EMAIL_NOT_VERIFIED"].includes(code)?"authorization":"service",question:modelErrorMessage(code)||"执行暂时无法继续，已有成果保留。请检查服务状态或配置后继续。"});
const publicWait=(run:any)=>{
    if(run.wait?.type === "authorization")return {...run.wait,...authorizationPause(run.wait.code)};
    if(run.wait?.type === "workbench"){const {channelId,path,...manifest}=run.wait.manifest;return {...run.wait,manifest,mediaBatch:run.model_config.limits.mediaBatch,mediaModels:run.model_config.limits.verifiedMediaModels};}
    if(run.wait?.type === "media")return {...run.wait,mediaModels:run.model_config.limits.verifiedMediaModels};
    return run.wait;
};
export const publicRun = (run: any) => ({ id:run.id,threadId:run.thread_id,status:run.status,wait:publicWait(run),waitVersion:run.wait_version,error:run.error,errorMessage:run.has_succeeded_task ? `本轮已有任务生成成功，请先查看作品，避免重复提交。助手后续推理未完成。${modelErrorMessage(run.error)||""}` : modelErrorMessage(run.error),skills:Object.entries(run.skills || {}).map(([id,skill]:[string,any]) => ({id,title:skill.title,version:skill.version})),submissionId:run.submission_id,goal:run.input.goal,compactOnly:!!run.input.compactAfter,effort:run.input.effort,model:run.model_config.model,decisionCount:run.decision_count,tokenCount:Number(run.token_count),contextUsage:run.pi_context_usage,createdAt:run.created_at,updatedAt:run.updated_at });
export async function readThread(userId: string, id: string) {
    return transaction(async client => {
        // A run can be accepted or finished between reading the thread and its turns.
        await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        return readThreadSnapshot(client,userId,id);
    });
}

async function readThreadSnapshot(client: Client, userId: string, id: string) {
    const thread = (await client.query(`SELECT t.*,CASE WHEN h.thread_id IS NOT NULL THEN jsonb_build_object(
        'sessionId',CASE WHEN NOT s.archived THEN s.id END,'title',h.snapshot->'title','works',h.snapshot->'works',
        'references',jsonb_array_length(h.snapshot->'files')-(h.snapshot->>'works')::int,
        'brief',h.snapshot->'brief','plan',h.snapshot->'plan') END AS handoff
        FROM agent_threads t JOIN canvas_projects p ON p.id=t.project_id
        LEFT JOIN creation_handoffs h ON h.thread_id=t.id AND h.user_id=t.user_id
        LEFT JOIN creation_sessions s ON s.user_id=h.user_id AND s.id=h.session_id
        WHERE t.id=$1 AND t.user_id=$2 AND p.deleted_at IS NULL`, [id,userId])).rows[0];
    if (!thread) throw new HttpError(404,"AGENT_THREAD_NOT_FOUND");
    const runs = (await client.query(`SELECT r.*, CASE WHEN r.status IN ('failed','unknown') THEN EXISTS (
        SELECT 1 FROM agent_tool_receipts a CROSS JOIN LATERAL jsonb_array_elements_text(a.result->'taskIds') task(id)
        JOIN generation_tasks g ON g.id=task.id::uuid AND g.user_id=r.user_id AND g.status='succeeded'
        WHERE a.run_id=r.id AND a.name IN ('submit_generation','workbench_image_generate','workbench_video_generate','workbench_audio_generate')
    ) END AS has_succeeded_task FROM agent_runs r WHERE r.thread_id=$1 ORDER BY r.created_at,r.id`, [id])).rows;
    if (runs.some(run => run.storage_version !== AGENT_STORAGE_VERSION)) throw new HttpError(409,"AGENT_STORAGE_VERSION");
    const items = (await client.query('SELECT thread_id AS "threadId",turn_id AS "turnId",item_id AS "itemId",role,text,CASE WHEN role=\'user\' AND detail ? \'creation\' THEN detail - \'creation\' ELSE detail END AS detail,created_at AS "createdAt" FROM agent_items WHERE thread_id=$1 ORDER BY sequence', [id])).rows;
    const creativeState=(await client.query("SELECT state FROM agent_creative_states WHERE thread_id=$1",[id])).rows[0]?.state || null;
    return { id:thread.id,projectId:thread.project_id,title:thread.title,activeRunId:thread.active_run_id,creativeState,handoff:thread.handoff || undefined,runs:runs.map(publicRun),items };
}

export const getNode = (project:any,id:string) => {
    const node = project.nodes.find((node:any) => node.id === id || node.entityId === id);
    if (!node) throw new HttpError(409,"CANVAS_NODE_NOT_FOUND");
    return node;
};
export async function command(client:Client,run:Run,callId:string,graphEdits:unknown[],patch:Record<string,unknown>={}) {
    const project = await applyCanvasCommand(run.user_id,run.project_id,{ operationId:`agent:${run.id}:${callId}`,baseRevision:Number(run.revision),baseGenerationRevision:Number(run.generation_revision),command:{type:"edit_project",graphEdits,patch} },client);
    const touched=new Set(graphEdits.flatMap((edit:any)=>edit.type==="put_node"?[edit.node.id]:edit.type==="delete_node"?[edit.id]:[]));
    const sources=Object.fromEntries(Object.entries(run.sources).flatMap(([id,hash])=>{if(!touched.has(id))return [[id,hash]];const node=project.nodes.find((node:any)=>node.id===id||node.entityId===id);return node?[[id,sourceHash(node)]]:[];}));
    await client.query("UPDATE agent_runs SET revision=$2,generation_revision=$3,sources=$4 WHERE id=$1",[run.id,project.contentRevision,project.generationRevision,JSON.stringify(sources)]);
    run.revision=project.contentRevision;run.generation_revision=project.generationRevision;run.sources=sources;
    return project;
}
