import { expect,test } from "bun:test";
import { QueryClient,QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { ModelPrice } from "../../shared/account-pricing";
import { cloudSession } from "@/services/api/cloud";
import { modelPricingQuery } from "@/services/api/account-pricing";
import { AgentTrace } from "@/pages/usage/agent-trace";
import { traceUsage,traceCost } from "@/pages/usage/trace-cost";
import type { AgentTraceStep } from "@/services/api/usage-summary";

const step:AgentTraceStep={step:1,kind:"decision",model:"test",runStatus:"completed",status:"responded",attempt:"2",error:null,seconds:1,
    input:300,cacheRead:700,cacheWrite:0,output:100,tools:[{name:"read_nodes",status:"recorded",ms:12,error:null},{name:"delete_nodes",status:"deferred",ms:null,error:"AGENT_TOOL_DEFERRED"}]};
const price:ModelPrice={model:"test",capability:"text",status:"available",description:"",tiers:[{condition:"",metrics:["input","cache_read","output"].map((metric,i)=>({
    metric,label:metric,minAmount:["2","1","5"][i],maxAmount:["4","1","5"][i],unit:"million_tokens",unitLabel:"百万 Token",
}))}]};

test("reported input excludes cached tokens and incomplete prices never become zero charges",()=>{
    const usage=traceUsage([step,{...step,kind:"compaction"}]);
    expect(usage).toEqual({reported:2,input:600,cacheRead:1400,cacheWrite:0,output:200});
    expect(traceUsage([{...step,input:0,output:0,cacheRead:0,cacheWrite:0}]).reported).toBe(0);
    const estimate=traceCost(price,usage)!;
    expect(estimate.total[0]).toBeCloseTo(0.0036,8);
    expect(estimate.total[1]).toBeCloseTo(0.0048,8);
    expect(estimate.read).toEqual([0.0014,0.0014]);
    expect(traceCost({...price,status:"partial"},usage)).toBeUndefined();
    expect(traceCost(price,{...usage,cacheWrite:1})).toBeUndefined();
    expect(traceCost({...price,tiers:[{condition:"",metrics:price.tiers[0].metrics.slice(1)}]},usage)).toBeUndefined();
});
test("trace renders only reported attempts and labels deferred tools and incomplete usage",()=>{
    const client=new QueryClient();
    try{
        client.setQueryData(modelPricingQuery().queryKey,{currency:"USD",models:[price]});
        const render=(rows:AgentTraceStep[])=>{
            client.setQueryData(["agent-trace",cloudSession?.user.id,"run"],{rows});
            return renderToStaticMarkup(createElement(QueryClientProvider,{client},createElement(AgentTrace,{runId:"run",selected:1})));
        };
        const html=render([step]);
        for(const label of ["未执行","第 2 次尝试","12 ms","70.0%","0.0018–0.0024 CNY","其中缓存读取 0.0007 CNY","当前记录"])expect(html).toContain(label);
        const compacted=render([{...step,kind:"compaction",compression:{tokensBefore:860,keepRecentTokens:320,before:{input:800,cached:600},after:{input:240,cached:80}}}]);
        for(const label of ["压缩前上下文 860 token","本次近期保留预算 320 token","相邻推理输入 800 → 240","缓存读取 600 → 80"])expect(compacted).toContain(label);
        expect(render([{...step,cacheRead:0,cachePrefix:"stable"}])).toContain("已保留上次输入前缀");
        expect(render([{...step,cacheRead:0,cachePrefix:"changed"}])).toContain("请求参数有变化");
        expect(render([{...step,cacheRead:0,cachePrefix:"compacted"}])).toContain("上次请求生成了摘要");
        const unknown=render([step,{...step,step:2,kind:"compaction",input:null,output:null,cacheRead:null,cacheWrite:null,status:"unknown",tools:[]}]);
        expect(unknown).toContain("结果未知");expect(unknown).toContain("暂无费用估算");expect(unknown).not.toContain("CNY");
    }finally{client.clear();}
});
