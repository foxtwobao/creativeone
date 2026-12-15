import { ArrowDown, ArrowUp, RotateCcw } from "lucide-react";
import { DIRECTOR_NODE, DOCUMENT_NODE, PANORAMA_NODE } from "../../../../shared/director";
import { orderedLinks } from "@/lib/workbench-links";
import { useInterfaceStore } from "@/stores/use-interface-store";

const extensions = [
    [DIRECTOR_NODE, "3D 导演台"], [PANORAMA_NODE, "3D 全景"], [DOCUMENT_NODE, "内容渲染"],
];

export function WorkspacePreferences() {
    const hidden = useInterfaceStore(state => state.hidden);
    const links = orderedLinks(useInterfaceStore(state => state.order));
    const toggle = (id: string) => useInterfaceStore.setState({ hidden: hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id] });
    const move = (index: number, delta: number) => {
        const order = links.map(item => item.to);
        order.splice(index + delta, 0, ...order.splice(index, 1));
        useInterfaceStore.setState({ order });
    };
    const control = "rounded p-1 hover:bg-accent disabled:opacity-30";
    return <details className="border-t border-border pt-5 text-sm">
        <summary className="cursor-pointer font-medium">侧栏与扩展节点</summary>
        <p className="my-3 text-xs text-muted-foreground">设置本设备的菜单顺序和可见性。隐藏入口不影响已有节点。</p>
        <div className="grid gap-6 sm:grid-cols-2">
            <div>{links.map(({ to, label, icon: Icon }, i) => <div key={to} className="flex items-center gap-2 py-1">
                <label className="flex flex-1 items-center gap-2"><input type="checkbox" disabled={to === "/"} checked={!hidden.includes(to)} onChange={() => toggle(to)}/><Icon size={14}/>{label}</label>
                <button type="button" className={control} aria-label={"上移" + label} disabled={!i} onClick={() => move(i,-1)}><ArrowUp size={15}/></button>
                <button type="button" className={control} aria-label={"下移" + label} disabled={i === links.length - 1} onClick={() => move(i,1)}><ArrowDown size={15}/></button>
            </div>)}</div>
            <div>
                {extensions.map(([id, label]) => <label key={id} className="flex items-center gap-2 py-2"><input type="checkbox" checked={!hidden.includes(id)} onChange={() => toggle(id)}/>{label}</label>)}
                <button type="button" className="mt-4 flex items-center gap-2 text-muted-foreground hover:text-foreground" onClick={() => useInterfaceStore.setState({ hidden: [], order: [] })}><RotateCcw size={14}/>恢复默认菜单</button>
            </div>
        </div>
    </details>;
}
