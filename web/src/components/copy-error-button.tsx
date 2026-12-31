import { Copy } from "lucide-react";
import { APP_VERSION } from "@/constant/env";
import { useCopyText } from "@/hooks/use-copy-text";
import { errorDebugReport, type FailureSource } from "@/lib/error-debug";

export function CopyErrorButton(source: FailureSource) {
    const copy = useCopyText();
    return <button type="button" className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-xs text-foreground hover:bg-black/5 dark:hover:bg-white/10"
        onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
        onDoubleClick={event => event.stopPropagation()}
        onClick={event => {
            event.stopPropagation();
            copy(errorDebugReport(source, APP_VERSION), "已复制调试信息");
        }}>
        <Copy size={13}/>复制调试信息
    </button>;
}
