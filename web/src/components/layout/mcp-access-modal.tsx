import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { App, Button, Input, Modal, Popconfirm, Segmented, Spin } from "antd";
import { Copy, Eye, EyeOff, KeyRound, Plus, RefreshCw } from "lucide-react";
import { useCopyText } from "@/hooks/use-copy-text";
import { cloudSession } from "@/services/api/cloud";
import { createMcpSetup, createPersonalAccessToken, fetchPersonalAccessTokens, revokePersonalAccessToken } from "@/services/api/personal-access-tokens";
import { setupPrompt } from "./mcp-setup";

const formatTime = (value: string) => new Date(value).toLocaleString("zh-CN");

// Start the clipboard write during the click, before the network response arrives.
async function copySetupText(text: Promise<string>) {
    if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        const blob = text.then(value => new Blob([value], { type: "text/plain" }));
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    } else {
        await navigator.clipboard.writeText(await text);
    }
}

export default function McpAccessModal({ onClose }: { onClose: () => void }) {
    const { message } = App.useApp();
    const copyText = useCopyText();
    const [name, setName] = useState("");
    const [creating, setCreating] = useState(false);
    const [secret, setSecret] = useState("");
    const [visible, setVisible] = useState(false);
    const [mode, setMode] = useState("auto");
    const [setup, setSetup] = useState<{ id: string; code: string }>();
    const origin = window.location.protocol === "https:" ? window.location.origin : "";
    const query = useQuery({
        queryKey: ["personal-access-tokens", cloudSession?.user.id],
        queryFn: ({ signal }) => fetchPersonalAccessTokens(signal),
        refetchOnMount: "always",
        refetchOnWindowFocus: "always",
    });
    useEffect(() => {
        window.addEventListener("pagehide", onClose);
        return () => window.removeEventListener("pagehide", onClose);
    }, [onClose]);
    const canCreate = Boolean(name.trim()) && query.isSuccess && !creating;
    const pending = query.data?.tokens.find(t => t.id === setup?.id)?.setupExpiresAt;
    const expiresAt = query.data?.tokens.map(t => t.setupExpiresAt).filter(Boolean).sort()[0];
    const { refetch } = query;
    useEffect(() => {
        if (!expiresAt) return;
        const timer = window.setTimeout(() => void refetch(), Date.parse(expiresAt) - Date.now());
        return () => window.clearTimeout(timer);
    }, [expiresAt, refetch]);

    const copySetup = async () => {
        if (creating || !origin || !query.isSuccess) return;
        if (setup && pending) {
            copyText(setupPrompt(origin, setup.code), "已复制原授权码，有效期不变");
            return;
        }
        setCreating(true);
        const text = createMcpSetup(name.trim() || "本地 MCP").then(({ code, token }) => {
            setSetup({ id: token.id, code });
            setName("");
            return setupPrompt(origin, code);
        });
        const [issued, copied] = await Promise.allSettled([text, copySetupText(text)]);
        if (issued.status === "rejected") message.error("未能确认授权结果，请检查列表并撤销未收到的授权。");
        else if (copied.status === "rejected") message.error("授权码已生成，复制失败。请允许剪贴板访问后点「再次复制」。");
        else message.success("已复制说明和一次性授权码");
        await refetch();
        setCreating(false);
    };

    const create = async () => {
        if (!canCreate) return;
        setCreating(true);
        try {
            const result = await createPersonalAccessToken(name.trim());
            setVisible(false);
            setSecret(result.secret);
            setName("");
        } catch {
            message.error("未能确认创建结果，请检查列表并撤销未收到的令牌。");
        } finally {
            setCreating(false);
            void query.refetch();
        }
    };
    const revoke = async (id: string) => {
        try {
            await revokePersonalAccessToken(id);
            message.success("授权已撤销");
        } catch {
            message.error("未能确认撤销结果，请检查列表。");
        } finally {
            void query.refetch();
        }
    };

    return <Modal open title="MCP 接入" footer={null} onCancel={onClose}
        closable={!creating} keyboard={!creating} mask={{ closable: !creating && !secret }}>
        <div data-canvas-shortcuts-ignore className="space-y-5 pt-2">
            {secret ? <>
                <section className="space-y-3 border-t border-border pt-4">
                    <h3 className="font-medium">在本机登录</h3>
                    <p className="leading-6">运行 AI 给你的登录命令，只在终端提示时粘贴令牌。<strong>请勿发给 AI。</strong></p>
                    <div className="flex items-center gap-2">
                        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-lg bg-muted py-1 pl-3 pr-1">
                            <code className="min-w-0 flex-1 select-all break-all text-sm">{visible ? secret : "••••••••••••"}</code>
                            <Button type="text" aria-label={visible ? "隐藏令牌" : "显示令牌"} icon={visible ? <EyeOff size={16} /> : <Eye size={16} />}
                                onClick={() => setVisible(!visible)} />
                        </div>
                        <Button icon={<Copy size={15} />} onClick={() => copyText(secret, "令牌已复制，请仅粘贴到终端")}>复制令牌</Button>
                    </div>
                    <p className="text-sm text-muted-foreground">关闭后无法再查看令牌，请先完成登录。</p>
                </section>
                <div className="flex justify-end"><Button onClick={() => setSecret("")}>完成</Button></div>
            </> : <>
                <section className="space-y-3">
                    <Segmented block value={mode} disabled={creating} onChange={setMode}
                        options={[{ label: "让 AI 配置", value: "auto" }, { label: "手动配置", value: "manual" }]} />
                    {mode === "auto" ? <>
                        <p className="leading-6">将配置说明和授权码发给可信的 AI 客户端，即可安装并登录。已有登录只需更新时，点「仅复制说明」。</p>
                        <p className="text-sm leading-6 text-muted-foreground">授权码 10 分钟内有效，只能使用一次。拿到它的人可以授权设备使用你的创作额度，请勿公开分享。</p>
                    </> : <p className="leading-6">可以先把不含授权码的安装说明发给 AI，再自己在终端登录。</p>}
                    {mode === "auto" && pending ? <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm">等待兑换 · {formatTime(pending)} 到期</span>
                        <Button icon={<Copy size={15} />} onClick={copySetup} disabled={!query.isSuccess}>再次复制</Button>
                    </div> : <div className="flex gap-2">
                        <Input aria-label="令牌名称" value={name} autoComplete="off" placeholder={mode === "auto" ? "设备名称（选填）" : "令牌名称"}
                            disabled={creating} onChange={event => setName(event.target.value)} />
                        {mode === "auto"
                            ? <Button type="primary" icon={<Copy size={15} />} disabled={!origin || !query.isSuccess || creating}
                                loading={creating} onClick={copySetup}>复制给 AI</Button>
                            : <Button type="primary" icon={<Plus size={15} />} disabled={!canCreate} loading={creating} onClick={create}>创建令牌</Button>}
                    </div>}
                    {origin ? <div className="flex flex-wrap items-start justify-between gap-2">
                        <details className="min-w-0 flex-1 text-sm">
                            <summary className="cursor-pointer leading-6 text-muted-foreground">查看配置说明</summary>
                            <p className="thin-scrollbar mt-2 max-h-[25dvh] select-text overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 leading-6">{setupPrompt(origin, mode === "auto" ? "（复制时附上，此处隐藏）" : undefined)}</p>
                        </details>
                        <Button type="link" size="small" onClick={() => copyText(setupPrompt(origin), "已复制说明，不含授权码")}>仅复制说明</Button>
                    </div> : <p className="text-muted-foreground">请使用本站 HTTPS 地址打开此页，再复制配置说明。</p>}
                </section>
                <section className="border-t border-border pt-4">
                    <div className="flex items-center justify-between">
                        <h3 className="font-medium">我的授权</h3>
                        <Button type="text" size="small" aria-label="刷新授权" icon={<RefreshCw size={14} />} loading={query.isFetching} onClick={() => void refetch()} />
                    </div>
                    <p className="mt-1 text-sm leading-6 text-muted-foreground">生成可能收费。默认优先使用客户端弹窗，无法弹窗时由 AI 在对话中向你确认。令牌退出后仍有效，可随时撤销。</p>
                    {query.isPending ? <div className="pt-4 text-center"><Spin size="small" /></div>
                        : query.isError ? <p role="alert">暂时无法读取令牌列表<Button type="link" onClick={() => void query.refetch()}>重试</Button></p>
                        : !query.data.tokens.length ? <p className="pt-2 text-muted-foreground">还没有创建令牌</p>
                        : <ul className="thin-scrollbar max-h-[40dvh] divide-y divide-border overflow-y-auto">
                            {query.data.tokens.map(token => <li key={token.id} className="flex items-start gap-2 py-3 last:pb-0">
                                <KeyRound size={15} className="mt-1 shrink-0 text-muted-foreground" />
                                <div className="min-w-0 flex-1">
                                    <p className="break-all">{token.name}</p>
                                    <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                                        <span>创建于 {formatTime(token.createdAt)}</span>
                                        <span>{token.setupExpiresAt ? `待兑换 · ${formatTime(token.setupExpiresAt)} 到期`
                                            : token.lastUsedAt ? `最后使用于 ${formatTime(token.lastUsedAt)}` : "已签发 · 尚未使用"}</span>
                                    </div>
                                </div>
                                <Popconfirm title="撤销此授权？" description="授权码及对应令牌将立即失效。"
                                    okText="撤销" cancelText="取消" okButtonProps={{ danger: true }} onConfirm={() => revoke(token.id)}>
                                    <Button size="small" type="text" danger disabled={creating} aria-label={`撤销令牌 ${token.name}`}>撤销</Button>
                                </Popconfirm>
                            </li>)}
                        </ul>}
                </section>
            </>}
        </div>
    </Modal>;
}
