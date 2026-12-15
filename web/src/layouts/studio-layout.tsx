import { useEffect, useState, type ReactNode } from "react";
import { App } from "antd";
import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, Bot, Images, ListChecks, Menu, SlidersHorizontal, PanelLeftClose, Settings2, X } from "lucide-react";
import { orderedLinks } from "@/lib/workbench-links";
import { AppConfigModal } from "@/components/layout/app-config-modal";
import { UserStatusActions } from "@/components/layout/user-status-actions";
import { useInterfaceStore } from "@/stores/use-interface-store";
import { useAgentStore } from "@/stores/use-agent-store";
import { WorkbenchHistory } from "@/components/layout/workbench-history";
import "./studio.css";
import { features } from "@/constant/features";
import { useOneNavigation } from "@/hooks/use-one-navigation";
import { useServerAgentActions } from "@/hooks/use-server-agent-actions";

const adminLinks = [
    { to: "/admin/channels", label: "功能模型配置", icon: Settings2 },
    { to: "/admin/image-presets", label: "图片参数预设", icon: Images },
    { to: "/admin/video-presets", label: "视频参数预设", icon: SlidersHorizontal },
    { to: "/admin/agent", label: "全能助手配置", icon: Bot },
    { to: "/admin/tasks", label: "用户任务", icon: ListChecks },
];

export default function StudioLayout({ children }: { children: ReactNode }) {
    useServerAgentActions();
    const { refresh } = useOneNavigation();
    const { pathname } = useLocation();
    const admin = pathname === "/admin" || pathname.startsWith("/admin/");
    const navigate = useNavigate();
    const [collapsed, setCollapsed] = useState(false);
    const [mobileOpen, setMobileOpen] = useState(false);
    const order = useInterfaceStore(state => state.order);
    const hidden = useInterfaceStore(state => state.hidden);
    const links = orderedLinks(order).filter(item => !hidden.includes(item.to));
    const setStudio = useInterfaceStore((state) => state.setStudio);
    const togglePanel = useAgentStore((state) => state.togglePanel);

    useEffect(() => {
        if (!admin) setStudio(true);
    }, [admin, setStudio]);
    useEffect(() => { setMobileOpen(false); }, [pathname]);

    const canvasEditor = /^\/canvas\/[^/]+/.test(pathname);
    const { message } = App.useApp();
    const showProjects = !admin && !canvasEditor;
    useEffect(() => {
        if (!showProjects) return;
        const load = () => { if (!document.hidden) void useCanvasStore.getState().load().catch((error) => message.error(error.message)); };
        load(); window.addEventListener("focus", load);
        return () => window.removeEventListener("focus", load);
    }, [message, showProjects]);

    return (
        <div className={`studio-shell ${collapsed ? "studio-collapsed" : ""}`}>
            {!canvasEditor ? <>
                <button className="studio-mobile-menu studio-icon" aria-label="打开导航" onClick={() => { refresh(); setMobileOpen(true); }}><Menu size={19} /></button>
                {mobileOpen ? <button className="studio-backdrop" aria-label="关闭导航" onClick={() => setMobileOpen(false)} /> : null}
                <aside className={`studio-sidebar ${mobileOpen ? "is-open" : ""}`}>
                    <header className="studio-brand-row">
                        <Link to={admin ? "/admin/channels" : "/"} className="studio-brand"><img src="/logo.svg" alt="" /><span>{admin ? "管理后台" : "画布ONE"}</span></Link>
                        <button className="studio-icon studio-collapse" title={collapsed ? "展开侧栏" : "收起侧栏"} aria-label={collapsed ? "展开侧栏" : "收起侧栏"} onClick={() => setCollapsed(!collapsed)}><PanelLeftClose size={17} /></button>
                        <button className="studio-icon studio-mobile-close" aria-label="关闭导航" onClick={() => setMobileOpen(false)}><X size={18} /></button>
                    </header>
                    <div className="min-h-0 flex-1 overflow-y-auto">
                        <nav className="studio-navigation" aria-label={admin ? "管理员导航" : "主导航"}>
                            {(admin ? adminLinks : links).map(({ to, label, icon: Icon }) => <NavLink key={to} to={to} title={label} className={({ isActive }) => `studio-nav-item ${isActive || (to === "/studio" && pathname === "/image") ? "is-active" : ""}`}><Icon size={18} /><span>{label}</span></NavLink>)}
                            {!admin && features.assistant && <button className="studio-nav-item" title="全能助手" onClick={togglePanel}><Bot size={18} /><span>全能助手</span></button>}
                        </nav>
                        {!admin && (!collapsed || mobileOpen) && <WorkbenchHistory onSelect={() => setMobileOpen(false)} />}
                    </div>
                    <footer className="studio-sidebar-footer">
                        {admin ? <Link to="/studio" title="返回用户界面" className="studio-nav-item"><ArrowLeft size={18} /><span>返回用户界面</span></Link> : <NavLink to="/config" title="设置" className="studio-nav-item"><Settings2 size={18} /><span>设置</span></NavLink>}
                        {!admin && features.originalUi && <button className="studio-nav-item" title="切换原版" onClick={() => { setStudio(false); navigate("/"); }}><ArrowLeft size={18} /><span>切换原版</span></button>}
                        {!admin ? <div className="studio-account"><UserStatusActions /></div> : null}
                    </footer>
                </aside>
            </> : null}
            <div className="studio-content">{children}</div>
            {!admin ? <AppConfigModal /> : null}
        </div>
    );
}
