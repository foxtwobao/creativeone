import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { AgentThread } from "./server-agent";
import { cloudApi } from "./cloud";
import type { Task } from "./tasks";
import type { ReferenceImage } from "@/types/image";
import type { ReferenceAudio, ReferenceVideo } from "@/types/media";

export type CreationContext = { sessionId: string; turnId: string; slot: number };
export type MediaKind = "image" | "video" | "audio";
export type CreationSession = { id: string; title: string; turns: number; kind: MediaKind | "agent"; threadId?:string; activeRunId?:string; updated: string };
export type CreationEntry = Task & {
    turnId: string;
    slot: number;
    prompt: string;
    capability: MediaKind;
    references: ReferenceImage[];
    referenceVideos: ReferenceVideo[];
    referenceAudios: ReferenceAudio[];
};

export function fetchCreationSessions(signal: AbortSignal) {
    return cloudApi<{ sessions: CreationSession[] }>("/creation-sessions", { signal });
}

export function fetchCreationEntries(id: string, signal: AbortSignal) {
    return cloudApi<{ entries: CreationEntry[]; title?:string; thread?:AgentThread }>("/creation-sessions/" + encodeURIComponent(id), { signal });
}

export async function refreshCreationFeed(client: QueryClient, queryKey: QueryKey) {
    // Invalidation alone can reuse the first request started before submission.
    await client.cancelQueries({ queryKey });
    await client.invalidateQueries({ queryKey });
}

export const changeCreationSessions=(change:{action:"rename";id:string;title:string}|{action:"archive";ids:string[]}) =>
    cloudApi("/creation-sessions",{method:"PATCH",body:JSON.stringify(change)});
export const prepareAssistant=(session:string,title:string) =>
    cloudApi<{threadId:string;projectId:string;baseRevision:number;baseGenerationRevision:number}>(
        "/creation-sessions/"+encodeURIComponent(session)+"/assistant",{method:"POST",body:JSON.stringify({title})});

export const openCreationCanvas=(session:string) =>
    cloudApi<{threadId:string;projectId:string}>("/creation-sessions/"+encodeURIComponent(session)+"/canvas",{method:"POST"});

export function regenerateEntry(entry:CreationEntry, context:CreationContext) {
    return cloudApi("/ai/"+encodeURIComponent(entry.channel_id)+"/v1/"+entry.path,{
        method:"POST",body:JSON.stringify({regenerate_from:entry.id,creation_context:context})
    });
}
