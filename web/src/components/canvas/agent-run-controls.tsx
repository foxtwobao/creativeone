import { App, Button, Spin } from "antd";
import { Link } from "react-router-dom";
import { AgentConfirmation, AgentQuestions } from "./agent-interaction";
import { actions } from "./canvas-server-agent-format";
import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import { compactAgentThread, answerAgentRun, confirmAgentRun, reviseAgentGeneration, type AgentThread } from "@/services/api/server-agent";
const statuses:Record<string,string>={queued:"已受理 · 排队中",running:"正在处理",waiting_input:"等待补充",waiting_confirmation:"等待确认",waiting_tasks:"后台生成中",completed:"本轮结束",failed:"执行失败",cancelled:"已停止",unknown:"模型结果待确认"};
const taskLabels:Record<string,string>={pending:"后台处理中",running:"正在生成",succeeded:"成功",failed:"失败",unknown:"结果待确认",cancelled:"已取消",expired:"已过期"};

export function RunUsage({run,items}:{run:AgentThread["runs"][number];items:AgentThread["items"]}){
    let input=0,output=0,cache=0,timedOutput=0,elapsed=0;
    for(const item of items){
        if(item.threadId!==run.threadId || item.turnId!==run.id || item.role!=="assistant")continue;
        const usage=item.detail?.usage;
        if(!usage)continue;
        input+=(usage.input??0)+(usage.cacheWrite??0);
        output+=usage.output??0;
        cache+=usage.cacheRead??0;
        if(item.detail.outputMs>0 && usage.output>0){elapsed+=item.detail.outputMs;timedOutput+=usage.output;}
    }
    const ctx=run.contextUsage;
    if(!input&&!output&&!cache&&ctx?.tokens==null)return null;
    return <div aria-label="本轮用量" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] tabular-nums text-muted-foreground">
        {input+output+cache>0 && <>
            <span title="助手回复报告的输入 Token，含缓存读取和写入">输入 {(input+cache).toLocaleString()}</span>
            <span>输出 {output.toLocaleString()}</span>
            {elapsed>0 && <span title="按有计时数据的请求计算，从首段输出到完成，不含等待首段及工具执行时间">{(1000*timedOutput/elapsed).toFixed(1)} Token/s</span>}
            {input+cache>0 && <span title={"缓存读取 "+cache.toLocaleString()+" Token"}>缓存命中 {(100*cache/(input+cache)).toFixed(1)}%</span>}
        </>}
        {ctx?.tokens!=null && ctx.window>0 && <span title={ctx.tokens.toLocaleString()+" / "+ctx.window.toLocaleString()+" Token"}>上下文 {(100*ctx.tokens/ctx.window).toFixed(1)}%</span>}
    </div>;
}

export function AgentRunControls({thread,busy,act,onFocusNode,draft,afterAnswer,scrollToLatest}:{
    thread:AgentThread;busy:boolean;act:(action:()=>Promise<unknown>)=>Promise<void>;onFocusNode:(id:string)=>void;
    draft?:string;afterAnswer?:()=>void;scrollToLatest?:()=>void;
}){
    const theme=canvasThemes[useThemeStore(state=>state.theme)];
    const {modal}=App.useApp();
    const threadId=thread.id;
    const active=thread?.runs.find(run => run.id === thread?.activeRunId);
    const latest=active || thread?.runs.at(-1);
    const lastItem=thread?.items.at(-1),hasRejectionMessage=latest?.error==="AGENT_MODEL_REJECTED"&&lastItem?.turnId===latest.id&&lastItem?.role==="system";
    const argumentRecovery=active?.wait?.type === "tool_arguments" ? active : !active && latest?.status === "failed" && latest.error === "AGENT_INVALID_TOOL_ARGUMENTS" ? latest : undefined;
    const answer=(action:string) => void act(async () => {scrollToLatest?.();const target=action === "correct_tool_arguments" ? argumentRecovery : active;if (target) {await answerAgentRun(target.id,target.waitVersion,action,draft);afterAnswer?.();}});
    const button="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs hover:bg-black/5 dark:hover:bg-white/10 disabled:opacity-40";
    const wait=active?.wait;
    const interactionKey = [threadId,active?.id,active?.waitVersion].join(":");
    const asking = wait?.type === "question";
    const confirming = active?.status === "waiting_confirmation" && ["workbench","media","canvas_edit"].includes(wait?.type);
    return <>
            {latest ? <div className="flex flex-wrap items-center gap-1 rounded-lg py-1 text-xs leading-5" style={{color:theme.node.muted,borderColor:theme.node.stroke}}>{["queued","running","waiting_tasks"].includes(latest.status) ? <Spin size="small" className="mr-2"/> : null}<span>{latest.compactOnly && latest.status==="running"?"正在压缩":latest.status === "running" && lastItem?.detail?.streaming ? "正在输出" : statuses[latest.status]}</span>
                <span className="min-w-0 truncate" title={latest.model}>· {latest.model}</span>
                <span>· {latest.decisionCount} 次模型调用 · {latest.tokenCount.toLocaleString("zh-CN")} token</span>{latest.errorMessage && !hasRejectionMessage ? <p className="mt-2">{latest.errorMessage}</p> : null}</div> : null}
            {latest && <div className="flex flex-wrap items-center gap-2">
                <RunUsage run={latest} items={thread.items}/>
                {!active && !latest.compactOnly && latest.status==="completed" && <button type="button" className={button} disabled={busy}
                    onClick={()=>modal.confirm({title:"立即压缩上下文？",content:"将使用 "+latest.model+" 生成历史摘要，可能产生推理费用。保留原始记录和近期上下文，历史过短时无法压缩。",okText:"压缩",cancelText:"取消",
                        onOk:()=>act(()=>compactAgentThread(latest))})}>压缩上下文</button>}
            </div>}
            {argumentRecovery ? <div className="space-y-2 text-xs"><p>修正并继续会再次请求推理模型。</p><details><summary className="cursor-pointer">查看参数问题</summary>{argumentRecovery.wait?.errors?.map((error:any) => <div className="mt-2" key={error.callId}>{actions[error.toolName] || "工具参数"}{error.problems.map((problem:any,index:number) => <p key={index} className="break-words">{problem.field}：{problem.message}</p>)}{error.hint ? <p>{error.hint}</p> : null}</div>)}</details><Button size="small" disabled={busy} onClick={() => answer("correct_tool_arguments")}>修正参数并继续</Button></div> : null}
            {active && (asking || confirming) && <div key={interactionKey} data-interaction>
            {asking && <AgentQuestions questions={wait.questions?.length ? wait.questions : [{id:"reply", question:wait.question}]} busy={busy}
                reply={answers => act(async () => {
                    scrollToLatest?.();
                    if (wait.questions?.length) await answerAgentRun(active.id,active.waitVersion,"reply",undefined,answers);
                    else await answerAgentRun(active.id,active.waitVersion,"reply",answers.reply);
                })}/>}
            {confirming && <AgentConfirmation revise={edit=>act(()=>reviseAgentGeneration(active.id,active.waitVersion,edit))} wait={wait} busy={busy} focus={onFocusNode}
                decide={approve => act(() => confirmAgentRun(active.id,active.waitVersion,approve))}/>}
            </div>}
            {wait?.question && !argumentRecovery && !asking ? <p className="whitespace-pre-wrap text-sm leading-6">{wait.question}</p> : null}
            {wait?.type === "task_failure" ? <div className="space-y-2 text-xs">{wait.tasks.map((task:any) => <p key={task.id}>{task.id}：{taskLabels[task.status] || "待处理"}</p>)}<button type="button" disabled={busy} className={button} onClick={() => answer("resume_tasks")}>查询 / 恢复原任务</button>{wait.tasks.some((task:any) => task.status === "succeeded") ? <button type="button" disabled={busy} className={button} onClick={() => answer("continue_successes")}>使用成功项继续</button> : null}</div> : null}
            {active && wait?.type==="retention_limit" && wait.keepRecentTokens>1 && <form key={interactionKey} className="flex flex-wrap items-center gap-2" onSubmit={event=>{
                event.preventDefault();
                const amount=Number(new FormData(event.currentTarget).get("keep"));
                if(!Number.isSafeInteger(amount)||amount<=0||amount>=wait.keepRecentTokens)return;
                void act(()=>answerAgentRun(active.id,active.waitVersion,"retry_compaction",undefined,undefined,amount));
            }}>
                <input type="number" required aria-label="本次近期保留量" name="keep" min={1} max={wait.keepRecentTokens-1} step={1} className="w-40 rounded-md border border-border bg-transparent px-2 py-1 text-sm" placeholder="本次保留 token" disabled={busy}/>
                <Button size="small" htmlType="submit" disabled={busy}>仅本次调整并压缩</Button>
            </form>}
            {["compaction_failed","context_limit","confirm_compression"].includes(wait?.type) ? <Button size="small" disabled={busy} onClick={() => answer("retry_compaction")}>{wait?.type === "compaction_failed" ? "重试历史压缩" : "压缩历史并继续"}</Button> : null}
            {wait?.type === "budget" ? <Button size="small" disabled={busy} onClick={() => answer("continue_budget")}>继续下一段预算</Button> : null}
            {wait?.type === "conflict" ? <Button size="small" disabled={busy} onClick={() => answer("refresh")}>使用当前画布重新决策</Button> : null}
            {wait?.type === "authorization" ? <div className="space-y-2">{wait.recovery !== "service" ? <Link className="text-xs underline" to="/config">检查模型服务授权</Link> : <p>服务恢复后可继续原运行，已有成果保留。</p>}<Button size="small" disabled={busy} onClick={() => answer("retry_authorization")}>{wait.recovery === "service" ? "检查服务并继续" : "重新检查并继续"}</Button></div> : null}
    </>;
}
