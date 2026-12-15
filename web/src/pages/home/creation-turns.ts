import type { AgentThread, AgentRun } from "@/services/api/server-agent";
import type { CreationEntry } from "@/services/api/creation-sessions";
import type { ReferenceImage } from "@/types/image";
import { taskMedia, type WorkMedia } from "../../../../shared/works";

export function creationTurns(entries: CreationEntry[]) {
    const turns = new Map<string, CreationEntry[]>();
    for (const entry of entries) {
        const group = turns.get(entry.turnId);
        if (group) group.push(entry);
        else turns.set(entry.turnId, [entry]);
    }
    return [...turns.values()].map(group => group.sort((a, b) => a.slot - b.slot));
}

export type PlanStep = { title: string; status: "pending" | "in_progress" | "completed" };
type Group = { messages: AgentThread["items"]; media?: CreationEntry[]; plan?: PlanStep[]; planId?: string; usage?: AgentRun };

export function creationGroups(thread: AgentThread | undefined, turns: CreationEntry[][]) {
    const messages = thread?.items.filter(item => item.threadId === thread.id) ?? [];
    const groups: Group[] = [];
    const plans = new Map<string, PlanStep[]>();
    const generated = new Set<string>();
    const ends = new Map<string, string>();
    const runs = new Map(thread?.runs.map(run => [run.id, run]));
    const visible = new Set(turns.flat().map(entry => entry.id));
    const receipts = new Set<AgentThread["items"][number]>();
    for (const item of messages) {
        ends.set(item.turnId, item.itemId);
        if (item.role !== "tool") continue;
        const result = item.detail?.result;
        if (item.text === "update_plan" && result?.steps) plans.set(item.turnId, result.steps);
        if (!["workbench_image_generate", "workbench_video_generate", "workbench_audio_generate"].includes(item.text)) continue;
        const ids: string[] = result?.taskIds ?? [];
        for (const id of ids) generated.add(id);
        // 任务回填前保留提交回执。查询进度等其他工具仍独立显示。
        if (ids.length && ids.every(id => visible.has(id))) receipts.add(item);
    }
    let cursor = 0;
    const collect = (time: number, media?: CreationEntry[]) => {
        let chunk: AgentThread["items"] = [];
        while (cursor < messages.length) {
            const item = messages[cursor];
            if (time !== Infinity && !(Date.parse(item.createdAt || "") <= time)) break;
            cursor++;
            if (item.role === "tool" && item.text === "update_plan" && item.detail?.result?.steps) {
                const plan = plans.get(item.turnId);
                if (plan) {
                    groups.push({ messages: chunk, plan, planId: item.turnId });
                    chunk = [];
                    plans.delete(item.turnId);
                }
            } else if (!receipts.has(item)) chunk.push(item);
            const usage = runs.get(item.turnId);
            if (usage && ends.get(item.turnId) === item.itemId && item.turnId !== thread?.runs.at(-1)?.id) {
                groups.push({ messages: chunk, usage });
                chunk = [];
            }
        }
        if (chunk.length || media) groups.push({ messages: chunk, media });
    };
    for (const media of turns) collect(Date.parse(media[0].created_at), media);
    collect(Infinity);
    return { groups, generated, messages };
}

export function generatedReference(file: WorkMedia, number: number): ReferenceImage {
    return { id: file.storageKey || file.url, name: `第 ${number} 张`, type: file.mimeType || "image/png", dataUrl: file.url, storageKey: file.storageKey };
}

export function imageHistory(turns: CreationEntry[][]) {
    const images: ReferenceImage[] = [];
    let latest: ReferenceImage | undefined;
    for (const turn of turns) {
        if (turn[0].capability !== "image") continue;
        const first = images.length;
        for (const item of turn) {
            if (item.status !== "succeeded") continue;
            for (const file of taskMedia(item)) images.push(generatedReference(file, images.length + 1));
        }
        if (images[first]) latest = images[first];
    }
    return { images, latest };
}

export type ImageEdit = { reference?: ReferenceImage; prompt?: string; error?: string };

// 只解析开头明确指定的历史图，正文里的“第二张海报”等仍是画面描述。
export function resolveImageEdit(history: ReturnType<typeof imageHistory>, prompt: string): ImageEdit {
    const match = prompt.trim().match(/^(?:请\s*)?(?:回到|改用|基于|修改|用|把|将)\s*第\s*(\d+|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九])\s*张(?:图片|图)?(?=[，,。\s]|改|换|的|$)/);
    if (!match) return { reference: history.latest };
    const digits = "零一二三四五六七八九";
    const [tens, units] = match[1].split("十");
    const number = /^\d+$/.test(match[1]) ? Number(match[1]) : units === undefined
        ? digits.indexOf(tens) : (digits.indexOf(tens) || 1) * 10 + digits.indexOf(units);
    const reference = history.images[number - 1];
    if (!reference) return { error: `当前对话没有第 ${number} 张图片，请修改编号或手动选择参考图。` };
    return { reference, prompt: prompt.trim().replace(match[0], "使用所附参考图") };
}
