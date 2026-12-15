import { cloudApi } from "./cloud";

export type UsageRow = {
    kind: string;
    model: string;
    total: number;
    succeeded: number;
    failed: number;
    active: number;
    tokens: number | null;
    latest: string;
    averageSeconds:number|null;
};

function range(start:string,end:string){
    const params = new URLSearchParams();
    if (start) params.set("from", new Date(start + "T00:00:00").toISOString());
    if (end) {
        const until = new Date(end + "T00:00:00");
        until.setDate(until.getDate() + 1);
        params.set("until", until.toISOString());
    }
    return params;
}
export function fetchUsageSummary(start:string,end:string,signal:AbortSignal){
    return cloudApi<{rows:UsageRow[]}>("/usage-summary?"+range(start,end),{signal});
}
export function fetchUsageDetails(start:string,end:string,row:UsageRow,signal:AbortSignal){
    const params=range(start,end);
    params.set("model",row.model);params.set("kind",row.kind);
    return cloudApi<{rows:{id:string;status:string;createdAt:string;prompt?:string;response?:string;seconds:number|null;tokens:number|null}[]}>("/usage-summary?"+params,{signal});
}

type InputUsage={input:number|null;cached:number|null};
export type AgentTraceStep = {
    cachePrefix?:"stable"|"changed"|"compacted"|null;
    compression?:{tokensBefore:number;keepRecentTokens?:number|null;before:InputUsage|null;after:InputUsage|null}|null;
    step:number; kind:"decision"|"compaction"; model:string; runStatus:string;
    status:string; attempt:string|null; error:string|null; seconds:number|null;
    input:number|null; output:number|null; cacheRead:number|null; cacheWrite:number|null;
    tools:{name:string;status:string;error:string|null;ms:number|null}[];
};
export function fetchAgentTrace(runId:string,signal:AbortSignal){
    return cloudApi<{rows:AgentTraceStep[]}>("/usage-summary/agent/"+encodeURIComponent(runId),{signal});
}
