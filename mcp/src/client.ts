import { z } from "zod";
import { personalLoginHint, UserError } from "./auth.js";

export const kind = z.enum(["image", "video", "music"]);
const fields = z.record(z.string(), z.unknown());
const capabilities = z.object({
    models: z.array(z.object({
        id: z.string(), name: z.string(), description: z.string().optional(), kind,
        parameters: fields, inputs: fields, constraints: fields,
        presets: z.array(z.object({ id: z.string(), parameters: fields })), defaultPreset: z.string(),
    })),
    defaults: z.record(z.string(), z.string()),
    submission: z.looseObject({ maxReferenceImageBytes: z.number(), maxReferenceMediaBytes: z.number() }),
});
const job = z.object({
    operationId: z.uuid(), status: z.enum(["queued", "running", "failed", "succeeded", "unknown"]),
    outputs: z.array(z.object({ id: z.uuid(), mimeType: z.string(), name: z.string() })),
    errorCode: z.string().optional(),
});
const modelPrice = z.object({
    status: z.enum(["available", "partial", "unavailable"]), currency: z.literal("USD").optional(),
    queriedAt: z.string().optional(), note: z.string().optional(),
    tiers: z.array(z.object({
        condition: z.string(),
        metrics: z.array(z.object({
            metric: z.string(), usageKey: z.string().optional(), label: z.string(),
            minAmount: z.string(), maxAmount: z.string(), unit: z.string(), unitLabel: z.string(),
        })),
    })),
});
const reference = z.object({
    id: z.uuid(), kind: z.enum(["image", "video", "audio"]), mimeType: z.string(), bytes: z.number(),
    width: z.number().optional(), height: z.number().optional(), durationMs: z.number().optional(),
});

function failure(status: number, code: string, origin: string) {
    const errors: Record<string, string> = {
        authentication_required: "登录已失效，请调用 login",
        authentication_unavailable: "IDONE 暂不可用，请稍后查询",
        authorization_required: `请先在 ${origin}/studio 登录并完成模型服务授权`,
        forbidden: "当前账号无权执行此操作",
        account_changed: "账号已变化，请重新登录",
        operation_conflict: "该操作 ID 对应其他请求，请查询原任务，修改内容须重新确认",
        selection_unavailable: "所选模型或预设已变化，请重新获取选项并确认",
        invalid_parameters: "参数或素材组合不合法，请核对 get_model_options 的约束",
        unsupported_media: "不支持此素材格式",
        image_preview_only: "仅支持图片作品的聊天预览",
        invalid_reference_media: "无法识别参考素材",
        invalid_reference_image: "无法解析参考图片",
        reference_media_too_large: "参考素材超出服务端限制",
        reference_image_too_large: "参考图片超出服务端限制",
        not_found: "未找到可访问的任务或文件，请勿据此重复提交",
        rate_limited: "请求受限，请稍后再试",
        service_unavailable: "创作服务暂不可用",
    };
    return new UserError(Object.hasOwn(errors, code) ? `${code} · ${errors[code]}` : `创作服务请求失败（HTTP ${status}）`);
}

export class CreativeApi {
    constructor(private origin: string, private token: string, private signal: AbortSignal, private expectedUser?: string) {}

    private async request(path: string, method = "GET", body?: Blob | string) {
        this.signal.throwIfAborted();
        const response = await fetch(`${this.origin}/api/integrations/v1/${path}`, {
            method, body, signal: this.signal, redirect: "error",
            headers: {
                Authorization: `Bearer ${this.token}`,
                ...(this.expectedUser ? { "X-Expected-User": this.expectedUser } : {}),
                ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}),
            },
        });
        if (response.ok) return response;
        const data = await response.json().catch(() => null);
        if (response.status === 401 && this.token.startsWith("co_pat_")) throw new UserError("个人令牌无效或已撤销。" + personalLoginHint);
        throw failure(response.status, data?.error?.code, this.origin);
    }

    async me() {
        try {
            const profile = z.object({ id: z.string().min(1), name: z.string() }).parse(await (await this.request("me")).json());
            if (profile.name.includes(this.token) || profile.id.includes(this.token)) throw new Error();
            return profile;
        } catch (error) {
            if (error instanceof UserError) throw error;
            throw new UserError("无法确认 CreativeONE 账号，请检查网络和服务地址");
        }
    }

    async catalog() { return capabilities.parse(await (await this.request("capabilities")).json()); }
    async price(model: string) { return modelPrice.parse(await (await this.request(`models/${encodeURIComponent(model)}/pricing`)).json()); }
    async upload(file: Blob) { return reference.parse(await (await this.request("references", "POST", file)).json()); }
    async get(id: string) { return job.parse(await (await this.request(`jobs/${id}`)).json()); }
    async preview(id: string, outputId: string) {
        const response = await this.request(`jobs/${id}/outputs/${outputId}/preview`);
        if (response.headers.get("content-type") !== "image/webp") throw new UserError("服务端没有返回图片缩略图");
        return Buffer.from(await response.arrayBuffer());
    }
    download(id: string, outputId: string) { return this.request(`jobs/${id}/outputs/${outputId}`); }

    async submit(id: string, input: object) {
        try {
            const response = await this.request(`jobs/${id}`, "PUT", JSON.stringify(input));
            const result = job.parse(await response.json());
            if (result.operationId !== id) throw new Error();
            return result;
        } catch (error) {
            const message = error instanceof UserError ? error.message : "未确认服务端是否已受理";
            throw new UserError(`${message}。保留 operationId ${id}，用 get_job 查询，禁止自动换号重提。`);
        }
    }
}
