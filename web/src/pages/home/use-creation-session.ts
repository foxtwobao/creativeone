import { agentPreferences } from "@/components/canvas/agent-preferences";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { App } from "antd";
import { cloudSession } from "@/services/api/cloud";
import { fetchTaskStatuses } from "@/services/api/tasks";
import { CloudError } from "@/services/api/cloud";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import { listenAgentThread, mergeAgentEvent, mergeAgentSnapshot, submitAgentRun, type AgentAttachment, type AgentThread } from "@/services/api/server-agent";
import { fetchCreationEntries, prepareAssistant, regenerateEntry, type CreationEntry } from "@/services/api/creation-sessions";
import { VIDEO_POLL_INTERVAL_MS } from "../../../../shared/video-tasks";
import { modelOptionName } from "@/stores/use-config-store";
import type { CreationFields, MediaControls } from "./creation-fields";
import { creationTurns, imageHistory } from "./creation-turns";

export type SendingTurn = { sessionId: string; turnId: string; prompt: string; count: number; model: string };

type Feed=Awaited<ReturnType<typeof fetchCreationEntries>>;
const currentRun=(thread?:AgentThread)=>thread?.runs.find(run=>run.id===thread.activeRunId);

export function useCreationSession(fields: CreationFields) {
    const [params, setParams] = useSearchParams();
    const session = params.get("session");
    const user = cloudSession?.user.id;
    const client = useQueryClient();
    const { message } = App.useApp();
    const [pending, setPending] = useState<SendingTurn>();
    const audioRetry = useRef<SendingTurn | undefined>(undefined);
    const key = (id: string | null) => ["creation-feed", user, id];
    const config = useServerAgentStore(state=>state.config);
    const held = useServerAgentStore(state=>state.pending);
    const query = useQuery<Feed>({
        refetchInterval: query => {
            const run=currentRun(query.state.data?.thread);
            return run && ["queued","running","waiting_tasks"].includes(run.status) ? config?.pollIntervalMs ?? false : false;
        },
        queryKey: key(session), enabled: !!session, refetchOnMount: "always",
        queryFn: async ({ signal }) => {
            const next=await fetchCreationEntries(session!,signal);
            if(next.thread)next.thread=mergeAgentSnapshot(client.getQueryData<Feed>(key(session))?.thread,next.thread);
            return next;
        },
    });
    const thread=query.data?.thread;
    const activeRun=currentRun(thread);
    const original=thread && held[thread.id];
    const pendingRun=original?.threadId===thread?.id ? original : undefined;
    useEffect(()=>{
        if(!thread || !pendingRun || !thread.runs.some(run=>run.submissionId===pendingRun.input.submissionId))return;
        useServerAgentStore.getState().hold(thread.id,null);
        if(fields.prompt[0].trim()===pendingRun.input.goal){
            fields.prompt[1](""); fields.images[1]([]); fields.attachments[1]([]); fields.followImage[1](true);
        }
    },[pendingRun,thread,fields]);
    const streamingId=activeRun && ["queued","running"].includes(activeRun.status) ? thread?.id : undefined;
    useEffect(()=>{
        if(!streamingId)return;
        let close:(()=>void)|undefined;
        const connect=()=>{
            close?.();
            if(document.hidden)return;
            close=listenAgentThread(streamingId,item=>client.setQueryData<Feed>(["creation-feed",user,session],feed=>{
                if(!feed?.thread)return feed;
                const thread=mergeAgentEvent(feed.thread,item);
                return thread===feed.thread ? feed : {...feed,thread};
            }));
        };
        connect();
        document.addEventListener("visibilitychange",connect);
        return ()=>{close?.();document.removeEventListener("visibilitychange",connect);};
    },[client,streamingId,user,session]);
    const entries = query.data?.entries || [];
    const active = entries.filter(item => item.status === "pending" || item.status === "running");
    const ids = active.map(item => item.id);
    useQuery({
        queryKey: ["creation-status", user, session, ids], enabled: !!ids.length,
        refetchInterval: VIDEO_POLL_INTERVAL_MS, refetchIntervalInBackground: false,
        queryFn: async ({ signal }) => {
            if (document.hidden) return null;
            const { tasks } = await fetchTaskStatuses(ids, signal);
            if (tasks.some(item => active.find(entry => item.id === entry.id)?.status !== item.status))
                await client.invalidateQueries({ queryKey: key(session) });
            return tasks;
        },
    });
    const sendAgent=async(model:string,attachments:AgentAttachment[])=>{
        const goal=fields.prompt[0].trim(),state=useServerAgentStore.getState();
        const sessionId=session || crypto.randomUUID();
        if(!config?.enabled || !config.models.includes(model))throw new Error("助手模型不可用，请重新选择");
        const preferences=agentPreferences(model);
        if(goal.length+(preferences.style?.length||0)+attachments.reduce((n,a)=>n+a.title.length+(a.kind==="text"?a.text.length:0),0)>config.inputCharacters)
            throw new Error("目标与附件超过助手输入限制，请精简后发送");
        const {threadId,baseRevision,baseGenerationRevision}=await prepareAssistant(sessionId,goal);
        const previous=useServerAgentStore.getState().pending[threadId];
        const input=previous?.input ?? {...preferences,goal,attachments,model,baseRevision,baseGenerationRevision,selectedNodeIds:[],submissionId:crypto.randomUUID()};
        state.hold(threadId,{threadId,input});
        if(!session)setParams({session:sessionId,type:"agent"},{replace:true});
        try{
            await submitAgentRun(threadId,input);
            state.hold(threadId,null);
            fields.prompt[1](""); fields.images[1]([]); fields.attachments[1]([]); fields.followImage[1](true);
        }catch(error){
            if(error instanceof CloudError && [400,403,404,409].includes(error.status))state.hold(threadId,null);
            throw error;
        }finally{
            await Promise.all([client.invalidateQueries({queryKey:key(sessionId)}),client.invalidateQueries({queryKey:["creation-sessions",user]})]);
        }
    };
    const refreshMedia = async (sessionId:string) => {
        await client.cancelQueries({ queryKey: key(sessionId) });
        await Promise.all([key(sessionId), ["creation-sessions",user], ["works"]].map(queryKey=>client.invalidateQueries({queryKey})));
    };
    const regenerate = async (items:CreationEntry[],turnId:string) => {
        if(!session || pending)throw new Error("请等待当前操作完成");
        const {prompt,model}=items[0];
        const sessionId=session;
        setPending({sessionId,turnId,prompt,model,count:items.length});
        try {
            const results=await Promise.allSettled(items.map((item,slot)=>regenerateEntry(item,{sessionId,turnId,slot})));
            await refreshMedia(sessionId);
            const accepted=client.getQueryData<Feed>(key(sessionId))?.entries.filter(entry=>entry.turnId===turnId) ?? [];
            const failed=results.find((result,slot)=>result.status==="rejected" && !accepted.some(entry=>entry.slot===slot));
            if(failed?.status==="rejected")throw failed.reason;
        } finally { setPending(undefined); }
    };
    const submit = async (media: MediaControls) => {
        if (pending) return;
        const audio = media.kind === "audio";
        const [text, setText] = audio ? fields.audioPrompt : fields.prompt;
        const current = audio && media.unconfirmed && audioRetry.current || {
            sessionId: session || crypto.randomUUID(), turnId: crypto.randomUUID(), prompt: text.trim(),
            model: modelOptionName(media.model), count: media.count,
        };
        const { sessionId, turnId, count } = current;
        if (audio) audioRetry.current = current;
        setPending(current);
        if (!session) setParams({ session: sessionId, type: media.kind }, { replace: true });
        try {
            const results = await Promise.allSettled(Array.from({ length: count }, (_, slot) => media.generate({ sessionId, turnId, slot })));
            const failed = results.find(item => item.status === "rejected");
            if (results.some(item => item.status === "fulfilled")) {
                if (audio) audioRetry.current = undefined;
                setText(value => value === text ? "" : value);
                if (!audio) {
                    fields.images[1]([]);
                    fields.followImage[1](true);
                    if (media.kind === "video") { fields.videos[1]([]); fields.audios[1]([]); }
                }
            }
            await refreshMedia(sessionId);
            if (failed?.status === "rejected") message.error(failed.reason?.message || "未确认生成结果，请核对任务记录");
        } finally { setPending(undefined); }
    };
    const turns = useMemo(() => creationTurns(query.data?.entries ?? []), [query.data]);
    const history = useMemo(() => imageHistory(turns), [turns]);
    return { session, turns, title:query.data?.title, thread, activeRun, pendingRun, sendAgent, imageHistory: history, submit, regenerate, pending: pending?.sessionId === session ? pending : undefined,
        generating: !!active.length, busy: !!pending, error: query.error, loading: !!session && query.isPending,
        refresh: async () => { await query.refetch(); },
    };
}
