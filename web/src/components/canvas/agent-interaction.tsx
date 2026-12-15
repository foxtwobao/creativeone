import { useState, type ReactNode } from "react";
import { Button, Input } from "antd";
import { Check, ChevronRight, CircleHelp, Clapperboard, PencilLine, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { CreationPrice } from "@/components/creation-price";
import { GenerationEditor, audioSummary } from "./generation-editor";
import type { AgentRun, GenerationRevision } from "@/services/api/server-agent";
import { actions, nodeLabels } from "./canvas-server-agent-format";

type Question = { id: string; question: string; options?: { label: string; description?: string }[] };
const parameters: Record<string,string> = {
    size:"尺寸", quality:"质量", background:"背景", videoSize:"画幅", seconds:"时长", vquality:"分辨率",
    videoMode:"素材模式", generateAudio:"生成声音", watermark:"水印", audioInput:"音频文案与角色", reasoningEffort:"推理强度", fastMode:"优先处理",
};
const box = "rounded-xl bg-current/[.04] px-3 py-2.5";
export function AgentCard({ icon, title, status, children, controls }: {
    icon: ReactNode; title: string; status: string; children: ReactNode; controls: ReactNode;
}) {
    return <section aria-label={title} className="min-w-0 rounded-2xl border border-current/15 bg-card text-sm leading-6 [overflow-wrap:anywhere]">
        <header className="flex items-center gap-2 border-b border-current/10 px-4 py-3 font-medium">
            {icon}{title}<span className="ml-auto shrink-0 rounded-full bg-current/[.06] px-2.5 text-xs leading-6 tabular-nums">{status}</span>
        </header>
        <div className="space-y-4 p-4">{children}</div>
        {controls && <div className="flex flex-wrap items-center justify-end gap-2 px-4 pb-4">{controls}</div>}
    </section>;
}

export function AgentQuestions({ questions, busy, reply }: {
    questions: Question[]; busy: boolean; reply: (answers: Record<string,string>) => Promise<void>;
}) {
    const [choices, setChoices] = useState<Record<string,string>>({});
    const [notes, setNotes] = useState<Record<string,string>>({});
    const answers = Object.fromEntries(questions.map(({ id }) => [id, [choices[id],notes[id]?.trim()].filter(Boolean).join("，")]));
    const [sending, setSending] = useState(false);
    const done = questions.filter(q => answers[q.id]?.trim()).length;
    const update = (id: string, value: string) => setChoices(prev => ({ ...prev, [id]: value }));
    return <AgentCard title="补充创作信息" icon={<CircleHelp size={17}/>} status={`已答 ${done} / ${questions.length}`}
        controls={<Button type="primary" shape="round" icon={<Check size={16}/>} loading={sending} disabled={busy || done !== questions.length}
            onClick={async () => { setSending(true); try { await reply(answers); } finally { setSending(false); } }}>确认回复</Button>}>
        {questions.map(({id, question, options}, index) => <fieldset disabled={busy} key={id} className="m-0 min-w-0 space-y-2 border-0 p-0">
            <legend className="!mb-2 w-full whitespace-pre-wrap !border-0 !text-sm !font-semibold !leading-6 !text-inherit">{questions.length > 1 && <span className="mr-2 opacity-60">{index + 1}.</span>}{question}</legend>
            {options?.map(({label, description}) => {
                const selected = choices[id] === label;
                return <label key={label} className={cn("relative flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2 transition-colors focus-within:ring-2 focus-within:ring-current/40",
                    selected ? "border-current/60 bg-current/[.06]" : "border-current/10 hover:bg-current/[.035]")}>
                    <input type="radio" name={id} className="sr-only" checked={selected} value={label} onChange={() => update(id, label)}/>
                    <span className="min-w-0 flex-1">{label}{description && <span className="block text-xs leading-5 opacity-70">{description}</span>}</span>
                    <span className={cn("mt-1 grid size-4 shrink-0 place-items-center rounded-full border", selected ? "bg-current" : "border-current/25")}>
                        {selected && <Check className="text-background" strokeWidth={3} size={12}/>}
                    </span>
                </label>;
            })}
            <div className="rounded-xl border border-current/15 focus-within:border-current/60">
                <Input.TextArea autoSize={{ minRows: options?.length ? 1 : 2, maxRows: 4 }} aria-label={question} disabled={busy}
                    className="!py-2 placeholder:!text-muted-foreground" variant="borderless" value={notes[id] ?? ""}
                    placeholder={choices[id] ? "补充说明（可选）" : options?.length ? "或填写自己的答案" : "输入你的回答"}
                    onChange={e => setNotes(prev => ({ ...prev, [id]: e.target.value }))}/>
            </div>
            {choices[id] && <button type="button" className="text-xs opacity-70 hover:underline" onClick={() => update(id,"")}>清除选择</button>}
        </fieldset>)}
    </AgentCard>;
}

function Generation({wait,busy,editing,start,revise,reset}:Pick<AgentRun,"wait"> & {
    busy:boolean; editing?:string; start:(id:string)=>void; revise:(data:GenerationRevision)=>Promise<void>;reset:()=>void;
}) {
    const m=wait.manifest,workbench=wait.type==="workbench";
    const jobs=workbench?[{...m,parameters:{...m.parameters,model:m.model}}]:m.nodes;
    return <>{jobs.map((node:any)=>{
        const id=node.id || node.kind;
        const editable=node.kind!=="text" && !node.taskId;
        return <div key={id} className="min-w-0 space-y-2 border-b border-border pb-3 last:border-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <span>{nodeLabels[node.kind]} · {node.title || "助手建议"}</span>
                {node.taskId && <span>复用原任务</span>}
            </div>
            {editable ? <GenerationEditor job={node} maxCount={wait.mediaBatch} allowed={wait.mediaModels}
                editing={editing===id} start={()=>start(id)} pricing={wait.pricing} busy={busy || (!!editing && editing!==id)}
                save={revise} cancel={reset}/> : <>
                <p className={box+" whitespace-pre-wrap"}>{node.prompt}</p>
                <p className="text-xs text-muted-foreground">{Object.entries(node.parameters).map(([key,value])=>
                    key==="model"?String(value):(parameters[key]||key)+" · "+(key==="audioInput"?audioSummary(value):String(value))).join(" / ")}</p>
                <CreationPrice pricing={wait.pricing} kind={node.kind} model={node.parameters.model} count={node.taskId?0:1}/>
            </>}
        </div>;
    })}
    {workbench && !editing && <details><summary className="cursor-pointer text-xs">查看实际请求参数</summary><pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(m.request,null,2)}</pre></details>}
    {jobs.some((node:any)=>node.kind==="text") && <p className="text-xs">文本任务独立计费，结果写入新输出节点，保留原正文。</p>}
    <p className="text-xs leading-5 text-muted-foreground">{editing?"保存后将更新报价，再由你确认生成。":"仅确认本批参数和素材，费用以实际账单为准。再次生成会发起新请求。"}</p>
    </>;
}

function Edits({ manifest, focus }: { manifest: any; focus: (id:string) => void }) {
    return <><p>{actions[manifest.action] || "调整画布"}{manifest.groupTitle && " · "+manifest.groupTitle}</p>
        {manifest.nodes.map((node:any) => <div key={node.id} className={box + " space-y-2"}>
            <button type="button" className="flex items-center gap-1 text-left font-medium hover:underline" onClick={() => focus(node.id)}>{node.change} · {node.title || nodeLabels[node.type]}<ChevronRight size={14}/></button>
            {(node.change === "改名" || node.change === "修改正文") && <p>新标题 · {node.nextTitle}</p>}
            {node.change === "修改正文" && <div className="grid gap-2 text-xs">
                <div className="border-l-2 border-current/20 pl-3">修改前<pre className="max-h-48 overflow-auto whitespace-pre-wrap py-1 font-sans leading-5">{node.beforeContent}</pre></div>
                <div className="border-l-2 border-current/70 pl-3">修改后<pre className="max-h-48 overflow-auto whitespace-pre-wrap py-1 font-sans leading-5">{node.nextContent}</pre></div>
            </div>}
            {node.nextSize && <p>{node.beforeSize.width} × {node.beforeSize.height} → {node.nextSize.width} × {node.nextSize.height}</p>}
            {node.change === "移动" && <p>位置 {node.position.x}, {node.position.y} → {node.nextPosition.x}, {node.nextPosition.y}</p>}
        </div>)}
        {manifest.cameras?.map((shot:any) => <div key={shot.id} className={box}>
            <p className="font-medium">{shot.name} · 对焦 {shot.targetName}</p>
            <p className="text-xs opacity-75">方位 {shot.angle}° · 距离 {shot.distance} · 相对高度 {shot.height} · 视场角 {shot.fov}°</p>
        </div>)}
        {manifest.connections.map((edge:any) => <p key={edge.id}>移除连线 · {edge.fromTitle || "节点"} → {edge.toTitle || "节点"}</p>)}
        <p className="text-xs leading-5 opacity-75">仅修改本批对象，画布变化后需要重新核对。删除节点不取消后台任务，作品仍保留。</p>
    </>;
}

export function AgentConfirmation({ wait, busy, decide, focus, revise }: Pick<AgentRun,"wait"> & {
    revise:(edit:GenerationRevision)=>Promise<void>;
    busy: boolean; decide: (approve:boolean) => Promise<void>; focus: (id:string) => void;
}) {
    const [editing,setEditing]=useState<string>();
    const [resetKey,setResetKey]=useState(0);
    const [choice,setChoice] = useState<boolean>();
    const edit = wait.type === "canvas_edit", danger = edit && wait.manifest.action.startsWith("delete_");
    const Icon = danger ? Trash2 : edit ? PencilLine : Clapperboard;
    const submit = async (value:boolean) => {
        setChoice(value);
        try { await decide(value); } finally { setChoice(undefined); }
    };
    return <AgentCard title={edit ? "核对画布修改" : "核对生成内容"} status={editing?"修改中":"待确认"} icon={<Icon size={17}/>} controls={editing?null:<>
        <Button type="text" shape="round" disabled={busy} loading={choice === false} onClick={() => submit(false)}>拒绝</Button>
        <Button type="primary" shape="round" icon={<Icon size={15}/>} danger={danger} disabled={busy} loading={choice === true}
            onClick={() => submit(true)}>{danger ? "确认删除" : edit ? "确认修改" : "确认生成"}</Button>
    </>}>
        {edit ? <Edits manifest={wait.manifest} focus={focus}/> : <Generation key={resetKey} wait={wait} busy={busy} editing={editing} start={setEditing} revise={revise}
            reset={()=>{setEditing(undefined);setResetKey(value=>value+1);}}/>}
    </AgentCard>;
}
