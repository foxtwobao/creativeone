import type { CanvasNodeData, CanvasNodeImage, CanvasNodeText } from "@/types/canvas";
import type { Task } from "@/services/api/tasks";

export type FailureSource = { task: Task } | { node: CanvasNodeData; slot?: CanvasNodeImage | CanvasNodeText };

// Only public identifiers and the displayed failure are needed to look up the server record.
export function errorDebugReport(source: FailureSource, version: string) {
    const task = "task" in source ? source.task : undefined;
    const node = "node" in source ? source.node : undefined;
    const slot = "slot" in source ? source.slot : undefined;
    const output = slot ?? node?.metadata;
    const fields = {
        app: "CreativeONE", version, copiedAt: new Date().toISOString(),
        type: task?.capability ?? node?.type, status: task?.status ?? output?.status,
        model: (task?.model ?? node?.metadata?.model)?.split("::").at(-1),
        taskId: task?.id ?? output?.generationTaskId, createdAt: task?.created_at,
        nodeId: node?.id, slotId: slot?.id, generationId: output?.generationId,
        code: task?.error, message: task?.error_message ?? output?.errorDetails ?? node?.metadata?.errorDetails,
    };
    return JSON.stringify(fields, (_, value) => typeof value !== "string" ? value : value
        .replace(/data:[^,\s]*;base64,[\w+/=-]+/gi, "[已省略图片或媒体]")
        .replace(/\/api\/files\/[^\s"'<>]+/gi, "[文件已隐藏]")
        .replace(/https?:\/\/[^\s"'<>]+/gi, "[链接已隐藏]")
        .replace(/\b(?:Bearer|Basic)\s+[^\s"',]+|\bsk-[\w-]+|\bAIza[\w-]+/gi, "[已隐藏]")
        .replace(/(?:authorization|cookie|(?:api[-_]?)?key|(?:access[-_]?|refresh[-_]?)?token|secret|password|signature|prompt|提示词|base64|b64_json)["']?\s*[:=：].*/gi, "[已隐藏]")
        .replace(/[A-Za-z0-9+/=_-]{256,}/g, "[长数据已省略]"), 2);
}
