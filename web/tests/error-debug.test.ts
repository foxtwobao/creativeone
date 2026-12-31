import { expect, test } from "bun:test";
import { errorDebugReport } from "../src/lib/error-debug";

test("调试信息仅包含排查所需的公开字段，屏蔽凭据、链接、文件与提示词", () => {
    const report = errorDebugReport({ task: {
        id: "task1", created_at: "time", model: "image", channel_id: "private-channel", path: "private-path", capability: "image",
        status: "failed", error: "BAD_SIZE", request: { prompt: "private-prompt" },
        error_message: ["尺寸不符", "Bearer private-token", "https://provider.test/private-url", "Cookie: private-cookie",
            "data:image/png;base64,cHJpdmF0ZQ==", "api_key=private-key", "prompt: private-prompt", "A".repeat(512)].join("\n"),
    } }, "test");
    expect(report).not.toMatch(/private|cHJpdmF0ZQ|AAAAA|provider.test/);
    expect(JSON.parse(report)).toMatchObject({ taskId: "task1", code: "BAD_SIZE", model: "image" });
    expect(report).toContain("尺寸不符");
});

test("批量失败使用当前槽位的任务及错误，不带出节点正文或内部模型标识", () => {
    const report = errorDebugReport({ node: { id: "node", type: "text", title: "private-title", position: { x: 0, y: 0 }, width: 1, height: 1,
        metadata: { model: "private-channel::public", errorDetails: "全部失败", prompt: "private-prompt" } },
        slot: { id: "slot", content: "private-text", status: "error", generationTaskId: "task", errorDetails: "字段错误" } }, "test");
    expect(JSON.parse(report)).toMatchObject({ slotId: "slot", nodeId: "node", taskId: "task", model: "public", message: "字段错误" });
    expect(report).not.toMatch(/private|全部失败/);
});
