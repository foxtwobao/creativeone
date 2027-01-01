import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Spin } from "antd";
import { ShieldCheck } from "lucide-react";
import { cloudSession } from "@/services/api/cloud";
import { decideMcpRequest, fetchMcpRequest } from "@/services/api/mcp";

export default function McpAuthorizePage() {
    const id = new URLSearchParams(window.location.search).get("request") || "";
    const user = cloudSession!.user;
    const [decision, setDecision] = useState<boolean>();
    const [failed, setFailed] = useState(false);
    const { data, isPending } = useQuery({
        queryKey: ["mcp-request", user.id, id], queryFn: ({ signal }) => fetchMcpRequest(id, signal),
        retry: false, refetchOnWindowFocus: false,
    });
    async function decide(allow: boolean) {
        if (decision !== undefined) return;
        setDecision(allow);
        try {
            const { redirect } = await decideMcpRequest(id, allow);
            window.location.replace(redirect);
        } catch { setFailed(true); }
    }
    return <main className="flex min-h-dvh items-center justify-center bg-background px-5 py-10 text-foreground">
        <section className="w-full max-w-md space-y-5 text-sm leading-6">
            <div className="flex items-center gap-2 font-medium"><ShieldCheck size={20} />CreativeONE · MCP 授权</div>
            {isPending ? <Spin /> : !data || failed || window.top !== window.self ? <>
                <h1 className="text-xl font-semibold">无法继续授权</h1>
                <p>请求可能已过期或已处理。请回到客户端重新发起登录，并在同一浏览器完成确认。</p>
            </> : <>
                <h1 className="break-words text-2xl font-semibold">允许 <bdi>{data.name}</bdi> 使用你的创作账号？</h1>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl bg-muted p-4">
                    <dt className="text-muted-foreground">当前账号</dt><dd className="break-all">{user.email || user.username || user.id}</dd>
                    <dt className="text-muted-foreground">客户端 ID</dt><dd className="break-all"><bdi>{data.clientId}</bdi></dd>
                    <dt className="text-muted-foreground">返回地址</dt><dd className="break-all"><bdi>{new URL(data.redirectUri).href}</bdi></dd>
                </dl>
                <p>该客户端可查询模型、将你指定的文件上传到素材库并引用、生成图片、视频和音乐，以及查询任务和下载作品。<strong>生成会使用你的额度，可能收费。</strong> 没有原生弹窗时，由客户端在对话中向你确认。</p>
                <p className="text-muted-foreground">名称由客户端提供。只允许你主动发起且信任的连接。授权有效期为 30 天，可随时在「MCP 接入」撤销。</p>
                <div className="flex justify-end gap-3">
                    <Button disabled={decision !== undefined} loading={decision === false} onClick={() => decide(false)}>拒绝</Button>
                    <Button type="primary" disabled={decision !== undefined} loading={decision === true} onClick={() => decide(true)}>允许连接</Button>
                </div>
            </>}
        </section>
    </main>;
}
