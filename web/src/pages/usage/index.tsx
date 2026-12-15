import { AgentTrace } from "./agent-trace";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { Link } from "react-router-dom";
import { cloudSession } from "@/services/api/cloud";
import { Drawer } from "antd";
import { taskLabels } from "../../../../shared/works";
import { fetchUsageDetails, type UsageRow, fetchUsageSummary } from "@/services/api/usage-summary";

const labels: Record<string, string> = { image: "图片", video: "视频", audio: "音频", text: "文本", assistant: "助手", summary: "会话摘要" };
const rate = (success: number, failed: number) => success + failed ? (100 * success / (success + failed)).toFixed(1) + "%" : "—";
export default function UsagePage() {
    const [expanded,setExpanded]=useState<string>();
    const [detail,setDetail]=useState<UsageRow>();
    const [start, setStart] = useState("");
    const [end, setEnd] = useState("");
    const [kind, setKind] = useState("");
    const invalid = start && end && end < start;
    const query = useQuery({
        queryKey: ["usage-summary", cloudSession?.user.id, start, end],
        queryFn: ({ signal }) => fetchUsageSummary(start, end, signal), enabled: !invalid, refetchOnMount: "always",
    });
    const calls=useQuery({queryKey:["usage-details",cloudSession?.user.id,start,end,detail?.kind,detail?.model],enabled:!!detail,
        queryFn:({signal})=>fetchUsageDetails(start,end,detail!,signal)});
    const duration=(seconds:number|null)=>seconds==null?"—":seconds.toFixed(2)+" 秒";
    const rows = (query.data?.rows ?? []).filter(row => !kind || row.kind === kind);
    const sum = (key: "total" | "succeeded" | "failed" | "active" | "tokens") => rows.reduce((total, row) => total + (row[key] ?? 0), 0);
    const controls = "rounded-lg border border-border bg-card px-3 py-2 text-sm";
    return <main className="h-full overflow-auto bg-background text-foreground">
        <div className="mx-auto max-w-6xl px-5 py-8 sm:p-10">
            <header className="mb-6 flex items-center justify-between"><h1 className="text-2xl font-semibold">调用统计</h1>
                <button type="button" disabled={query.isFetching || Boolean(invalid)} className="studio-chip" onClick={() => void query.refetch()}><RefreshCw size={14}/>刷新</button>
            </header>
            <div className="flex flex-wrap items-center gap-2">
                <select className={controls} aria-label="统计类型" value={kind} onChange={event => setKind(event.target.value)}>
                    <option value="">全部类型</option>{Object.entries(labels).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
                </select>
                <input type="date" aria-label="开始日期" className={controls} value={start} onChange={event => setStart(event.target.value)}/>
                <span>至</span>
                <input type="date" aria-label="结束日期" className={controls} value={end} onChange={event => setEnd(event.target.value)}/>
                <button className="studio-chip" onClick={() => { setStart(""); setEnd(""); setKind(""); }}>重置</button>
            </div>
            {invalid || query.isError ? <p role="alert" className="my-8">{invalid ? "结束日期不能早于开始日期" : query.error?.message}</p> : query.isPending ? <p className="my-8">正在读取统计…</p> : <>
                <dl className="my-8 grid grid-cols-2 gap-6 border-y border-border py-6 sm:grid-cols-4">
                    {[["记录数",sum("total")],["成功率",rate(sum("succeeded"),sum("failed"))],["进行中",sum("active")],["已报告 Token",rows.some(row => row.tokens !== null) ? sum("tokens").toLocaleString() : "—"]].map(([name,value]) =>
                        <div key={name}><dt className="text-xs text-muted-foreground">{name}</dt><dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd></div>)}
                </dl>
                <div className="overflow-x-auto">
                    <table className="w-full whitespace-nowrap text-right text-sm tabular-nums">
                        <thead className="text-muted-foreground"><tr>{["模型","类型","记录数","成功","失败","进行中","成功率","Token","平均耗时","最近调用",""].map(label => <th key={label} className="px-3 py-3 font-medium first:pl-0 first:text-left">{label}</th>)}</tr></thead>
                        <tbody>{rows.map(row => <tr className="border-t border-border [&>td]:px-3 [&>td]:py-4" key={row.kind + ":" + row.model}>
                            <th className="pr-4 text-left font-medium">{row.model}</th><td>{labels[row.kind] || row.kind}</td>
                            <td>{row.total}</td><td>{row.succeeded}</td><td>{row.failed}</td><td>{row.active}</td>
                            <td>{rate(row.succeeded,row.failed)}</td><td>{row.tokens?.toLocaleString() ?? "—"}</td><td>{duration(row.averageSeconds)}</td><td>{new Date(row.latest).toLocaleString()}</td>
                            <td><button className="underline underline-offset-4" onClick={()=>setDetail(row)}>明细</button></td>
                        </tr>)}</tbody>
                    </table>
                    {!rows.length && <p className="py-10 text-center text-sm text-muted-foreground">当前范围暂无记录</p>}
                </div>
            </>}
            <p className="mt-5 text-xs leading-6 text-muted-foreground">按当前账号留存的生成任务和助手请求统计。成功率只计算已成功和已失败的记录，Token 仅汇总助手返回的用量。实际扣费以账单为准。 <Link className="underline" to="/assets?view=tasks">查看生成任务</Link></p>
        </div>
        <Drawer title={detail?.model+" · 调用明细"} open={!!detail} onClose={()=>{setDetail(undefined);setExpanded(undefined);}}>
            <p className="mb-4 text-xs text-muted-foreground">媒体耗时含排队和生成，助手按单次模型请求统计。无结束时间的记录不计入平均值。</p>
            {calls.isError?<button onClick={()=>calls.refetch()}>加载失败，重试</button>:calls.isPending?"加载中…":calls.data.rows.map(call=>
                <article key={call.id} className="space-y-2 border-b border-border py-4 text-sm">
                    <p className="flex justify-between"><time>{new Date(call.createdAt).toLocaleString()}</time>{taskLabels[call.status]||call.status}</p>
                    <p className="text-xs text-muted-foreground">{duration(call.seconds)} · {call.tokens??"—"} Token</p>
                    {(detail?.kind==="assistant"||detail?.kind==="summary")&&<>
                        <button aria-expanded={expanded===call.id} className="underline underline-offset-4" onClick={()=>setExpanded(expanded===call.id?undefined:call.id)}>{expanded===call.id?"收起追踪":"查看本轮执行"}</button>
                        {expanded===call.id&&<AgentTrace runId={call.id.split(":")[0]} selected={Number(call.id.split(":")[1])}/>}
                    </>}
                    <details><summary className="cursor-pointer truncate">{call.prompt||"调用记录"}</summary>
                        <p className="my-2 whitespace-pre-wrap break-words">{call.prompt}</p>
                        {call.response && <p className="whitespace-pre-wrap break-words rounded-lg bg-muted p-3">{call.response}</p>}
                    </details>
                </article>)}
        </Drawer>
    </main>;
}
