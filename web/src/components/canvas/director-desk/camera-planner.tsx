import { useEffect, useState } from "react";
import type { CanvasPluginAi } from "@/types/canvas-plugin";
import type { LayoutResult, SceneSummary } from "./api/camera-layouts";
import { cameraPrompt, orbitPlan, parseCameraPlan } from "./api/plan";

export type PlanningSession = { port: MessagePort; scene: SceneSummary; requestId: number };

const coordinates = (point: number[]) => point.map(v => Number(v.toFixed(2))).join(", ");

export function CameraPlanner({ ai, session, onClose }: { ai: CanvasPluginAi; session: PlanningSession; onClose(): void }) {
    const { scene, port, requestId } = session;
    const models = ai.listModels("text");
    const [model, setModel] = useState(() => ai.defaultModel("text"));
    const [instruction, setInstruction] = useState("");
    const [plan, setPlan] = useState<LayoutResult>();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [stale, setStale] = useState(false);
    const targets=scene.objects.filter(o=>o.visible && o.focusTarget);
    const [orbit,setOrbit]=useState(false);
    const [target,setTarget]=useState(()=>targets.find(o=>scene.selectedObjectIds.includes(o.id))?.id || targets[0]?.id || "");
    const [values,setValues]=useState({distance:"3",height:"0",count:"4"});
    const available = models.some(item => item.value === model);

    useEffect(() => {
        const receive = ({ data }: MessageEvent) => {
            if (data?.requestId !== requestId || data.sceneId !== scene.sceneId) return;
            if (data.ok) return onClose();
            setStale(true);
            setBusy(false);
            setError("场景已变化或机位无效，请关闭后重新规划。");
        };
        port.addEventListener("message", receive);
        return () => port.removeEventListener("message", receive);
    }, [port, requestId, scene, onClose]);

    async function generate() {
        setError("");
        if(orbit){
            try {
                if(Object.values(values).some(v=>!v.trim()))throw new Error("请填完机位参数。");
                setPlan(orbitPlan(scene,target,Number(values.distance),Number(values.height),Number(values.count)));
            } catch(cause){setError((cause as Error).message);}
            return;
        }
        setBusy(true);
        try {
            const { text } = await ai.generateText(cameraPrompt(scene, instruction.trim()), { model });
            setPlan(parseCameraPlan(scene, text));
        } catch (cause) {
            setError((cause instanceof Error ? cause.message : "未获取到机位方案") + " 未追加机位，请先确认调用记录和费用。");
        } finally {
            setBusy(false);
        }
    }
    function apply() {
        setBusy(true);
        port.postMessage({ action: "apply-layout", requestId, sceneId: scene.sceneId, result: plan });
    }
    return <div className="absolute inset-0 grid place-items-center bg-foreground/20 p-4">
        <section role="dialog" aria-label="机位助手" className="grid max-h-full w-full max-w-md gap-4 overflow-auto rounded-2xl border border-border bg-background p-5 text-sm text-foreground shadow-xl">
            <header className="flex items-center justify-between">
                <h2 className="text-base font-semibold">机位助手</h2>
                <span className="text-xs text-muted-foreground">已有 {scene.cameras.length} 个机位</span>
            </header>
            {!plan && <div className="flex gap-1 rounded-xl bg-muted p-1">
                {["AI 规划","环绕目标"].map((label,i)=><button type="button" key={label} aria-pressed={orbit===!!i} disabled={busy}
                    className="flex-1 rounded-lg py-2 aria-pressed:bg-background aria-pressed:font-medium aria-pressed:shadow-sm"
                    onClick={()=>{setOrbit(!!i);setError("");}}>{label}</button>)}
            </div>}
            {plan ? <>
                <ol className="max-h-[50vh] divide-y divide-border overflow-auto">{plan.shots.map((shot, i) =>
                    <li className="py-2" key={i}>
                        <div className="flex justify-between gap-3"><strong className="break-all font-medium">{shot.name}</strong><span>{shot.fov}°</span></div>
                        <p className="mt-1 wrap-anywhere text-xs text-muted-foreground">位置 {coordinates(shot.position)} · 对焦 {scene.objects.find(o => o.id === shot.targetObjectId)?.name || coordinates(shot.target)}</p>
                    </li>)}</ol>
                <p className="text-xs text-muted-foreground">保留原机位，整组追加后可一次撤销。</p>
            </> : orbit ? <>
                <label className="grid gap-1.5">目标对象<select className="rounded-lg border border-border bg-background p-2" value={target} onChange={e=>setTarget(e.target.value)}>
                    {!targets.length && <option value="">场景中暂无可对焦对象</option>}
                    {targets.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}
                </select></label>
                <div className="grid grid-cols-3 gap-3">{(["distance","height","count"] as const).map((field,i)=>
                    <label className="grid min-w-0 gap-1.5" key={field}>{["距离","相对高度","机位数量"][i]}
                        <input type="number" className="min-w-0 rounded-lg border border-border bg-background p-2" step={field==="count"?1:"any"}
                            value={values[field]} onChange={e=>setValues({...values,[field]:e.target.value})}/>
                    </label>)}</div>
                <p className="text-xs text-muted-foreground">围绕目标等角度分布，高度可为负值。在本机计算，不调用模型。</p>
            </> : <>
                <select aria-label="机位规划模型" className="w-full rounded-lg border border-border bg-background p-2" disabled={busy} value={available ? model : ""} onChange={event => setModel(event.target.value)}>
                    <option value="" disabled>{models.length ? "选择文本模型" : "暂无可用文本模型"}</option>
                    {models.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                </select>
                <textarea autoFocus aria-label="拍摄要求" className="min-h-24 w-full rounded-lg border border-border bg-background p-3" placeholder="例如，为选中人物安排一个近景和一个侧面全景" disabled={busy} value={instruction} onChange={event => setInstruction(event.target.value)}/>
                <p className="text-xs text-muted-foreground">将拍摄要求和场景摘要发给所选文本模型，按模型计费。不会发送场景文件或截图。</p>
            </>}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <footer className="flex justify-end gap-4">
                {plan && !stale && <button type="button" className="mr-auto" disabled={busy} onClick={()=>setPlan(undefined)}>调整方案</button>}
                <button type="button" disabled={busy && Boolean(plan)} onClick={onClose}>{busy && !plan ? "关闭（不会取消调用）" : "取消"}</button>
                <button type="button" className="rounded-lg bg-primary px-4 py-2 !text-primary-foreground disabled:opacity-50" disabled={busy || stale || !plan && (orbit ? !target : !available || !instruction.trim())} onClick={plan ? apply : generate}>
                    {plan ? busy ? "追加中…" : `追加 ${plan.shots.length} 个机位` : orbit ? "预览机位" : busy ? "规划中…" : "确认生成方案"}
                </button>
            </footer>
        </section>
    </div>;
}
