import { useQuery } from "@tanstack/react-query";
import { actions } from "@/components/canvas/canvas-server-agent-format";
import { modelPriceCurrency } from "@/lib/model-pricing";
import { modelPricingQuery } from "@/services/api/account-pricing";
import { cloudSession } from "@/services/api/cloud";
import { fetchAgentTrace } from "@/services/api/usage-summary";
import { traceUsage, traceCost } from "./trace-cost";

const states:Record<string,string>={
    requesting:"请求中",unknown:"结果未知",responded:"已响应",failed:"请求失败",
    recorded:"已回执",declined:"已拒绝",queued:"已发送",deferred:"未执行",waiting:"等待中",error:"工具报错",unconfirmed:"无回执",
    completed:"本轮结束",cancelled:"已停止",running:"执行中",waiting_confirmation:"等待确认",waiting_input:"等待补充",waiting_tasks:"等待任务",
};
const number=(value:number|null)=>value?.toLocaleString()??"—";
const money=([min,max]:number[])=>min===max?String(+min.toPrecision(5)):`${+min.toPrecision(5)}–${+max.toPrecision(5)}`;

export function AgentTrace({runId,selected}:{runId:string;selected:number}){
    const trace=useQuery({queryKey:["agent-trace",cloudSession?.user.id,runId],queryFn:({signal})=>fetchAgentTrace(runId,signal),refetchOnMount:"always"});
    const pricing=useQuery(modelPricingQuery());
    if(trace.isError)return <button onClick={()=>void trace.refetch()}>追踪加载失败，重试</button>;
    if(!trace.data)return <p>正在读取本轮记录…</p>;
    const steps=trace.data.rows,run=steps[0];
    const usage=traceUsage(steps);
    const input=usage.input+usage.cacheRead+usage.cacheWrite;
    const prices=pricing.data?.models.filter(p=>p.model===run.model&&p.capability==="text");
    const cost=usage.reported===steps.length&&prices?.length===1?traceCost(prices[0],usage):undefined;
    return <section className="space-y-3 rounded-xl bg-muted p-3 text-xs tabular-nums">
        <header className="flex items-center justify-between gap-2">
            <strong>本轮执行 · {steps.length} 次请求</strong>
            <button className="underline underline-offset-4" disabled={trace.isFetching} onClick={()=>void trace.refetch()}>刷新</button>
        </header>
        <p>{run.runStatus==="failed"?"本轮失败":run.runStatus==="queued"?"排队中":states[run.runStatus]} · 含摘要和重试，{usage.reported} 次有用量</p>
        <dl className="grid grid-cols-2 gap-2">
            {[["新增输入",usage.input],["输出",usage.output],["缓存读取",usage.cacheRead],["缓存写入",usage.cacheWrite]].map(([label,value])=>
                <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="mt-0.5 text-sm font-medium">{usage.reported?number(Number(value)):"—"}</dd></div>)}
        </dl>
        <p>缓存读取占输入 {input?(usage.cacheRead*100/input).toFixed(1)+"%":"—"}</p>
        <p className="leading-5 text-muted-foreground">{cost?<>按当前报价估算 {money(cost.total)} {modelPriceCurrency}{cost.read&&<>，其中缓存读取 {money(cost.read)} {modelPriceCurrency}</>}。实际以账单为准。</>:"用量或计费条件不足，暂无费用估算。"}</p>
        <ol className="space-y-3 border-t border-border pt-3">
            {steps.map(step=><li key={step.step} className="space-y-1.5" aria-current={selected===step.step?"step":undefined}>
                <div className="flex flex-wrap justify-between gap-1">
                    <strong>#{step.step} {step.kind==="compaction"?"摘要":"推理"}{selected===step.step?" · 当前记录":""}{Number(step.attempt)>1?` · 第 ${step.attempt} 次尝试`:""}</strong>
                    <span>{states[step.status]}{step.seconds!=null&&` · ${step.seconds.toFixed(2)} 秒`}</span>
                </div>
                <p className="text-muted-foreground">输入 {number(step.input)} · 读缓存 {number(step.cacheRead)} · 写缓存 {number(step.cacheWrite)} · 输出 {number(step.output)}</p>
                {step.cachePrefix && <p className="text-muted-foreground">{{
                    stable:"请求参数一致，已保留上次输入前缀。上游报告本次未命中缓存。",
                    changed:"输入前缀或请求参数有变化。上游报告本次未命中缓存。",
                    compacted:"上次请求生成了摘要，压缩后的输入前缀已更新。上游报告本次未命中缓存。",
                }[step.cachePrefix]}</p>}
                {step.compression&&<div className="rounded-lg bg-background px-2 py-1.5 leading-5">
                    <div>压缩前上下文 {number(step.compression.tokensBefore)} token</div>
                    {step.compression.keepRecentTokens!=null&&<div>本次近期保留预算 {number(step.compression.keepRecentTokens)} token</div>}
                    <div>相邻推理输入 {number(step.compression.before?.input??null)} → {number(step.compression.after?.input??null)}</div>
                    <div>缓存读取 {number(step.compression.before?.cached??null)} → {number(step.compression.after?.cached??null)}</div>
                    <p className="text-muted-foreground">同一模型的相邻请求含新增内容，压缩后有新响应才显示用量。</p>
                </div>}
                {step.error&&<p className="break-all">{step.error}</p>}
                {step.tools.map((tool,i)=><div key={i} className="border-l border-border pl-2">
                    <div className="flex justify-between gap-2"><span>{Object.hasOwn(actions,tool.name)?actions[tool.name]:"工具操作"}</span><span>{states[tool.status]}{tool.ms!=null&&` · ${tool.ms} ms`}</span></div>
                    {tool.error&&<p className="break-all text-muted-foreground">{tool.error}</p>}
                </div>)}
            </li>)}
        </ol>
    </section>;
}
