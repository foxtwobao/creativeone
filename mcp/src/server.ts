import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult, RequestId } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { type DeviceLogin, personalLoginHint, UserError } from "./auth.js";
import { CreativeApi, kind } from "./client.js";
import { openReference, saveOutput } from "./files.js";
import type { PersonalLogin } from "./personal.js";

const model = z.string().min(1).describe("list_models 返回的模型 ID");
const operationId = z.uuid().describe("新创作使用 get_model_options 返回的 operationId。同一次请求始终复用原 ID");
const media = z.strictObject({
    operationId, model, preset: z.string().min(1).describe("get_model_options 返回的预设 ID"),
    prompt: z.string().regex(/\S/),
    parameters: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("仅覆盖模型目录允许的参数"),
    references: z.array(z.uuid()).optional().describe("按顺序传入当前账号上传的参考素材 ID 或作品输出 ID"),
});
const music = z.strictObject({ operationId, model, mode: z.enum(["song", "instrumental"]), description: z.string().regex(/\S/).describe("曲风、乐器、情绪与歌词统一写在此处") });
const read = { readOnlyHint: true };
const confirm = {
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    _meta: { "anthropic/requiresUserInteraction": true },
};
type Extra = { signal: AbortSignal; requestId: RequestId };

async function run(work: () => Promise<object>): Promise<CallToolResult> {
    try {
        return { content: [{ type: "text", text: JSON.stringify(await work()) }] };
    } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        const text = error instanceof UserError ? error.message : code === "EEXIST" ? "目标文件已存在，请指定其他文件名"
            : code === "ENOENT" ? "工作目录或文件不存在" : "请求未完成，请检查网络、服务响应和文件权限";
        return { isError: true, content: [{ type: "text", text }] };
    }
}

export function createServer(auth: Pick<DeviceLogin | PersonalLogin, "login" | "session" | "config">, root?: string) {
    const personal = !("clientId" in auth.config);
    const login = personal ? "login 仅检查本机已保存的个人令牌。" + personalLoginHint
        : "使用 login 打开系统浏览器进行 IDONE 设备登录。请勿在对话中提供任何令牌。";
    const mcp = new McpServer({ name: "creativeone", version: "0.1.0" }, {
        instructions: login + "先 list_models，再 get_model_options 获取参数和本次 operationId。只上传用户指定的素材。生成需用户确认且可能收费。受理不等于完成，断连或 unknown 时用原 ID 查询，禁止自动换号。作品按 outputs 逐个下载。",
    });
    const { origin } = auth.config;
    const workspace = () => {
        if (!root || !isAbsolute(root)) throw new UserError("文件操作需要通过 CREATIVEONE_WORKSPACE 指定工作目录的绝对路径");
        return root;
    };
    async function connect(extra: Extra) {
        const account = await auth.session();
        const api = new CreativeApi(origin, account.accessToken, extra.signal, personal ? account.subject : undefined);
        async function approve(action: string, details: object) {
            if (!mcp.server.getClientCapabilities()?.elicitation?.form) throw new UserError("此客户端不支持 MCP 表单确认，未执行操作。请使用支持表单的交互客户端");
            const result = await mcp.server.elicitInput({
                mode: "form",
                message: [action, origin, JSON.stringify({ 账号: account.name, ...details }, null, 2)].join("\n"),
                requestedSchema: { type: "object", properties: { confirm: { type: "boolean", title: action, default: false } }, required: ["confirm"] },
            }, { signal: extra.signal, relatedRequestId: extra.requestId }).catch(() => null);
            if (result?.action !== "accept" || result.content?.confirm !== true) throw new UserError("未获得明确确认，未提交");
            extra.signal.throwIfAborted();
            const current = await auth.session();
            if (current.subject !== account.subject || personal && current.accessToken !== account.accessToken)
                throw new UserError("确认期间账号或凭据发生变化，未提交");
            return new CreativeApi(origin, current.accessToken, extra.signal, personal ? current.subject : undefined);
        }
        return { api, approve };
    }
    mcp.registerTool("login", {
        description: login,
        inputSchema: z.strictObject({}),
    }, (_, extra) => run(async () => ({ name: (await auth.login(extra.signal)).name, status: "signed_in" })));

    mcp.registerTool("list_models", {
        description: "查询可用图片、视频、音乐模型和默认选择。", annotations: read,
        inputSchema: z.strictObject({ kind: kind.optional() }),
    }, (input, extra) => run(async () => {
        const { api } = await connect(extra);
        const { models, defaults } = await api.catalog();
        return { defaults, models: models.filter(m => !input.kind || m.kind === input.kind).map(({ id, kind, name, description, inputs }) => ({ id, kind, name, description, inputs })) };
    }));

    mcp.registerTool("get_model_options", {
        description: "查询模型合法参数、组合约束、预设和素材限制。返回供一次新创作使用的 operationId，请在提交前保留它及原请求。", annotations: read,
        inputSchema: z.strictObject({ model }),
    }, (input, extra) => run(async () => {
        const { api } = await connect(extra);
        const { models, submission } = await api.catalog();
        const selected = models.find(m => m.id === input.model);
        if (!selected) throw new UserError("模型不可用，请重新查询 list_models");
        return { model: selected, submission, operationId: randomUUID() };
    }));

    mcp.registerTool("upload_reference", {
        description: "经用户确认上传工作目录内的图片、视频或音频，返回引用 ID。仅上传用户明确指定的文件。", ...confirm,
        inputSchema: z.strictObject({ path: z.string().min(1) }),
    }, (input, extra) => run(async () => {
        const { api, approve } = await connect(extra);
        const file = await openReference(workspace(), input.path, (await api.catalog()).submission);
        const approved = await approve("确认上传参考素材", { 文件: file.path, 格式: file.mimeType, 字节数: file.body.size });
        return approved.upload(file.body);
    }));

    async function generate(type: z.infer<typeof kind>, input: z.infer<typeof media> | z.infer<typeof music>, extra: Extra) {
        const { api, approve } = await connect(extra);
        const selected = (await api.catalog()).models.find(m => m.id === input.model && m.kind === type);
        const preset = selected?.presets.find(p => "mode" in input ? p.parameters.mode === input.mode : p.id === input.preset);
        if (!selected || !preset) throw new UserError("模型或预设不可用，请重新查询 get_model_options 并确认选择");
        const request = {
            kind: type, model: selected.id, preset: preset.id,
            prompt: "description" in input ? input.description : input.prompt,
            parameters: "mode" in input ? { mode: input.mode } : input.parameters ?? {},
            references: "mode" in input ? [] : input.references ?? [],
        };
        const approved = await approve("确认提交本次生成（将使用当前账号额度，可能收费）", {
            类型: type, 模型: selected.name, 参数: { ...preset.parameters, ...request.parameters },
            参考素材: request.references, 内容: request.prompt, 操作ID: input.operationId,
        });
        return approved.submit(input.operationId, request);
    }
    for (const type of ["image", "video"] as const) {
        mcp.registerTool(`generate_${type}`, {
            description: `按模型目录和预设生成${type === "image" ? "图片" : "视频"}，需确认收费。提交后请使用 get_job 查询。`,
            ...confirm, inputSchema: media,
        }, (input, extra) => run(() => generate(type, input, extra)));
    }
    mcp.registerTool("generate_music", {
        description: "生成歌曲（song）或纯音乐（instrumental），需确认收费。可有多个输出，无参考素材。", ...confirm, inputSchema: music,
    }, (input, extra) => run(() => generate("music", input, extra)));

    mcp.registerTool("get_job", {
        description: "查询原任务和所有可用输出。queued、running 表示未完成，unknown 表示状态不明，禁止自动重提。", annotations: read,
        inputSchema: z.strictObject({ operationId }),
    }, (input, extra) => run(async () => (await connect(extra)).api.get(input.operationId)));

    mcp.registerTool("download_output", {
        description: "按任务和输出 ID 下载单个作品到工作目录，不覆盖已有文件。建议 path 省略扩展名，按真实格式补全。", annotations: { destructiveHint: false },
        inputSchema: z.strictObject({ operationId, outputId: z.uuid(), path: z.string().min(1) }),
    }, (input, extra) => run(async () => {
        const { api } = await connect(extra);
        return saveOutput(workspace(), input.path, await api.download(input.operationId, input.outputId));
    }));
    return mcp;
}
