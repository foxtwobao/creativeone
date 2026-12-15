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
