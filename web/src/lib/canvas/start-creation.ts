import { useCanvasStore } from "@/stores/canvas/use-canvas-store";
import { useServerAgentStore } from "@/stores/canvas/use-server-agent-store";
import type { AgentAttachment } from "@/services/api/server-agent";

export async function startCreation(title: string, goal: string, model: string, attachments: AgentAttachment[]) {
    const available = await useServerAgentStore.getState().loadConfig();
    if (!available.enabled || !available.models.includes(model)) throw new Error("全能助手或所选推理模型当前不可用，请重新选择");
    const length = attachments.reduce((sum, file) => sum + file.title.length + (file.kind === "text" ? file.text.length : 0), goal.length);
    if (available.inputCharacters && length > available.inputCharacters) throw new Error(`目标与附件正文合计最多 ${available.inputCharacters.toLocaleString("zh-CN")} 字符，请缩小内容，不会自动截断。`);
    const projectId = await useCanvasStore.getState().createProject(title);
    useServerAgentStore.setState({ open: true, entryGoal: { projectId, goal, model, attachments } });
    return projectId;
}
