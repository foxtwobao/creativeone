import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Spin } from "antd";
import { ShieldCheck } from "lucide-react";
import { McpCopyLink } from "./copy-link";
import { CloudError, cloudSession } from "@/services/api/cloud";
import { decideMcpRequest, fetchMcpRequest } from "@/services/api/mcp";

export default function McpAuthorizePage() {
    const id = new URLSearchParams(window.location.search).get("request") || "";
    const proof = window.location.hash.slice(1);
    const user = cloudSession!.user;
    const [decision, setDecision] = useState<boolean>();
    const [failure, setFailure] = useState<unknown>();
    const { data, error, isPending } = useQuery({
        queryKey: ["mcp-request", user.id, id], queryFn: ({ signal }) => fetchMcpRequest({ id, proof }, signal),
        enabled: !!id && !!proof && window.top === window.self, retry: false, refetchOnWindowFocus: false,
    });
    const problem = failure || error;
    const invalid = !id || !proof || (problem instanceof CloudError && [400, 404].includes(problem.status));
    async function decide(allow: boolean) {
        if (decision !== undefined) return;
        setDecision(allow);
        try {
            const { redirect } = await decideMcpRequest({ id, proof }, allow);
            window.location.replace(redirect);
        } catch (error) { setFailure(error); }
    }
    return <main className="flex min-h-dvh items-center justify-center bg-background px-5 py-10 text-foreground">
        <section className="w-full max-w-md space-y-5 text-sm leading-6">
            <div className="flex items-center gap-2 font-medium"><ShieldCheck size={20} />CreativeONE · MCP 授权</div>
            {window.top !== window.self ? <p>请在独立浏览器窗口打开完整授权链接。</p> : invalid ? <>
                <h1 className="text-xl font-semibold">授权链接不可用</h1>
                <p>链接不完整、已过期或已在其他窗口处理。请检查是否复制了完整链接，或回到客户端重新发起登录。</p>
            </> : problem ? <>
                <h1 className="text-xl font-semibold">{decision === undefined ? "暂时无法加载授权请求" : "暂时无法确认授权结果"}</h1>
                <p>请检查网络和登录账号，重新加载页面查看请求状态。</p>
                <Button onClick={() => window.location.reload()}>重新加载</Button>
            </> : isPending || !data ? <Spin /> : <>
                <h1 className="break-words text-2xl font-semibold">允许 <bdi>{data.name}</bdi> 使用你的创作账号？</h1>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 rounded-xl bg-muted p-4">
                    <dt className="text-muted-foreground">当前账号</dt><dd className="break-all">{user.email || user.username || user.id}</dd>
                    <dt className="text-muted-foreground">客户端 ID</dt><dd className="break-all"><bdi>{data.clientId}</bdi></dd>
                    <dt className="text-muted-foreground">返回地址</dt><dd className="break-all"><bdi>{new URL(data.redirectUri).href}</bdi></dd>
                </dl>
                <McpCopyLink disabled={decision !== undefined} />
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
