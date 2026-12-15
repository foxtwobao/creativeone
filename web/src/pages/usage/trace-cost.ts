import type { ModelPrice } from "../../../../shared/account-pricing";
import type { AgentTraceStep } from "@/services/api/usage-summary";

export function traceUsage(steps:AgentTraceStep[]){
    const totals={input:0,output:0,cacheRead:0,cacheWrite:0};
    let reported=0;
    for(const step of steps){
        const {input,output,cacheRead,cacheWrite}=step;
        // Pi initializes missing provider usage with zeroes.
        if(input==null || output==null || cacheRead==null || cacheWrite==null || !(input+output+cacheRead+cacheWrite))continue;
        reported++;
        totals.input+=input; totals.output+=output;
        totals.cacheRead+=cacheRead; totals.cacheWrite+=cacheWrite;
    }
    return {...totals,reported};
}

// Only quote a range if every possible tier can be priced from the reported quantities.
export function traceCost(price:ModelPrice|undefined,usage:ReturnType<typeof traceUsage>){
    if(!usage.reported || price?.status!=="available" || !price.tiers.length)return;
    const quantities:Record<string,number>={input:usage.input,output:usage.output,cache_read:usage.cacheRead,cache_write:usage.cacheWrite};
    const tiers=price.tiers.map(({metrics})=>new Map(metrics.map(m=>[m.metric,m])));
    if(price.tiers.some(({metrics},i)=>tiers[i].size!==metrics.length ||
        metrics.some(m=>m.unit!=="million_tokens" || !Object.hasOwn(quantities,m.metric))))return;
    const total=[0,0];
    let read:number[]|undefined;
    for(const [metric,tokens] of Object.entries(quantities)){
        if(!tokens)continue;
        const low=Math.min(...tiers.map(tier=>Number(tier.get(metric)?.minAmount)));
        const high=Math.max(...tiers.map(tier=>Number(tier.get(metric)?.maxAmount)));
        if(!Number.isFinite(low) || !Number.isFinite(high))return;
        const amounts=[tokens*low/1_000_000,tokens*high/1_000_000];
        total[0]+=amounts[0];
        total[1]+=amounts[1];
        if(metric==="cache_read")read=amounts;
    }
    return {total,read};
}
