import { useState } from "react";
import copy from "copy-to-clipboard";
import { Copy } from "lucide-react";

export function McpCopyLink({ disabled = false }: { disabled?: boolean }) {
    const [feedback, setFeedback] = useState("");
    async function copyLink() {
        const url = new URL(window.location.href);
        url.searchParams.delete("authError");
        const ok = await copy(url.href).catch(() => false);
        setFeedback(ok ? "已复制，请在本机另一个浏览器或用户配置中打开。" : "复制失败，请复制地址栏中的完整链接。");
    }
    return <div className="space-y-1 text-sm">
        <button type="button" disabled={disabled} onClick={copyLink}
            className="inline-flex cursor-pointer items-center gap-1.5 font-medium hover:underline disabled:cursor-default disabled:opacity-50">
            <Copy size={15} />复制授权链接
        </button>
        <p role="status" className="text-muted-foreground">{feedback || "要换账号？请在本机其他浏览器中打开。链接从发起授权时起 10 分钟内有效，请勿转发。"}</p>
    </div>;
}
