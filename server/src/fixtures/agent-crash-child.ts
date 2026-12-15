import pg from "pg";
import { mockAgentModel, modelTool, modelText } from "./agent-model.js";
const mode=process.argv[3];
const freeze=async () => {
    await new Promise<void>(resolve => process.stdout.write("AGENT_CRASH_POINT\n",() => resolve()));
    await new Promise(() => undefined);
};
async function waitingBatch(){
    const task=process.env.TEST_WAIT_ACCEPTED?(await (await import("../db.js")).db.query("SELECT id FROM generation_tasks WHERE user_id=(SELECT user_id FROM agent_runs WHERE id=$1)",[process.argv[2]])).rows[0].id:undefined;
    const target=process.env.TEST_AGENT_TARGET;
    const first=task?modelTool("wait_for_tasks",{taskIds:[task]}):target?modelTool("submit_generation",{nodeIds:[target]}):modelTool("request_user_input",{questions:[{id:"style",question:"采用什么风格？"}]});
    first.output.push(modelTool("create_text_nodes",{nodes:[{title:"未授权后续节点",text:"禁止恢复",sourceNodeIds:[]}]}).output[0]);
    return Response.json(first);
}
const fixture=mockAgentModel(mode.startsWith("wait_")?[waitingBatch]:["during_model","summary_during_model"].includes(mode) ? [freeze] : mode.startsWith("summary_") ? [modelText("原历史摘要，保留目标与未完成事项。 ")] : mode==="read_after_commit"?[modelTool("read_nodes",{nodeIds:process.env.TEST_AGENT_READ_NODE_ID})]:[modelTool("create_text_nodes",{nodes:[{title:"中断恢复镜头",text:"只创建一次",sourceNodeIds:[],...mode==="invalid_decision_saved"?{newCopy:[0]}:{}}]})]);
const original=pg.Client.prototype.query;
pg.Client.prototype.query=async function (this:pg.Client & {agentProbeReceipt?:boolean;agentSummarySaved?:boolean;agentSummaryApplied?:boolean},...args:any[]) {
    const result=await (original as any).apply(this,args);
    const sql=typeof args[0] === "string" ? args[0] : args[0]?.text;
    if(mode==="wait_pending" && sql?.startsWith("INSERT INTO agent_pi_pending") ||
       mode==="wait_result" && sql?.startsWith("INSERT INTO agent_pi_entries") && JSON.parse(args[1][4]).message?.role==="toolResult")this.agentProbeReceipt=true;
    if(sql==="COMMIT" && mode.startsWith("wait_") && this.agentProbeReceipt)await freeze();
    if (!mode.startsWith("wait_") && sql?.startsWith("INSERT INTO agent_tool_receipts")) {
        this.agentProbeReceipt=true;
        if (mode === "before_commit") await freeze();
    }
    if (sql?.startsWith("UPDATE agent_steps SET status='decided'")) this.agentSummarySaved=true;
    if (sql?.startsWith("UPDATE agent_runs SET pi_needs_compaction=false")) this.agentSummaryApplied=true;
    if (sql === "COMMIT" && (["summary_saved","decision_saved","invalid_decision_saved"].includes(mode) && this.agentSummarySaved || mode === "summary_applied" && this.agentSummaryApplied)) await freeze();
    if (sql === "COMMIT" && this.agentProbeReceipt && ["after_commit","read_after_commit"].includes(mode)) await freeze();
    return result;
} as any;
const {executeAgentRun}=await import("../agent/worker.js");
await executeAgentRun(process.argv[2]);
fixture.restore();
const {db}=await import("../db.js");
await db.end();
