import { Router, json } from "express";
import { readFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import type { User } from "./auth.js";
import { env } from "./config.js";
import { db } from "./db.js";
import { HttpError, noCache } from "./http.js";
import { creativeCapabilities, findCreativeTask, creativeOutputs, publicCreativeTask } from "./creative-service.js";
import { mcpResource, mcpSite, requireMcpUser, mcpErrors } from "./mcp-auth.js";

const version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();

async function ownedTask(user: User, operationId: string) {
    const task = await findCreativeTask(db, user.id, operationId);
    if (!task) throw new HttpError(404, "not_found");
    return task;
}

async function ownedOutput(user: User, operationId: string, outputId: string) {
    const task = await ownedTask(user, operationId);
    const output = (await creativeOutputs(task)).find(file => file.id === outputId);
    if (!output) throw new HttpError(404, "not_found");
    return output;
}

async function readResult(read: () => Promise<Record<string, unknown>>) {
    try {
        const result = await read();
        return { content: [{ type: "text" as const, text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
        const code = error instanceof HttpError && /^[a-z_]+$/.test(error.code) ? error.code : "service_unavailable";
        return { isError: true, content: [{ type: "text" as const, text: JSON.stringify({ error: { code } }) }], structuredContent: { error: { code } } };
    }
}

function serverFor(user: User, scopes: Set<string>) {
    const server = new McpServer({ name: "creativeone", version });
    const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
    server.registerTool("creative_capabilities", {
        description: "查询当前账号可用的图片模型、参数和参考素材限制。",
        inputSchema: z.object({ kind: z.literal("image").optional() }).strict(),
        annotations,
    }, () => readResult(async () => {
        const catalog = await creativeCapabilities(user);
        return { ...catalog, models: catalog.models.filter(model => model.kind === "image"), defaults: { image: catalog.defaults.image } };
    }));
    server.registerTool("creative_get_job", {
        description: "查询本人已有创作任务的状态和全部输出，不能创建或重新提交任务。",
        inputSchema: z.object({ operationId: z.uuid() }).strict(),
        annotations,
    }, ({ operationId }) => readResult(async () => {
        return publicCreativeTask(await ownedTask(user, operationId));
    }));
    if (scopes.has("creative:files")) server.registerTool("creative_get_output", {
        description: "获取本人任务中作品的信息与需要 OAuth 认证的下载地址。",
        inputSchema: z.object({ operationId: z.uuid(), outputId: z.uuid() }).strict(),
        annotations,
    }, ({ operationId, outputId }) => readResult(async () => {
        const { path, ...file } = await ownedOutput(user, operationId, outputId);
        return { ...file, downloadUrl: `${mcpResource}/files/jobs/${operationId}/outputs/${outputId}`, authentication: "oauth" };
    }));
    return server;
}

export const mcpRouter = Router();
mcpRouter.use(noCache, mcpSite, requireMcpUser);
mcpRouter.get("/files/jobs/:operationId/outputs/:outputId", async (req, res) => {
    if (!res.locals.mcpScopes.has("creative:files")) throw new HttpError(403, "insufficient_scope");
    const file = await ownedOutput(res.locals.user, z.uuid().parse(req.params.operationId), z.uuid().parse(req.params.outputId));
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    res.setHeader("Content-Disposition", `attachment; filename="${file.name}"`);
    res.sendFile(file.path, error => {
        if (error && !res.headersSent) res.status(404).json({ error: "not_found" });
        else if (error) res.end();
    });
});
mcpRouter.post("/", json({ limit: env.MAX_JSON_BYTES }), async (req, res) => {
    const server = serverFor(res.locals.user, res.locals.mcpScopes);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => { void server.close(); });
    try {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
    } catch (error) {
        await server.close();
        throw error;
    }
});
mcpRouter.all("/", (_req, res) => {
    res.setHeader("Allow", "POST");
    res.status(405).end();
});
mcpRouter.use((_req, _res) => { throw new HttpError(404, "not_found"); });
mcpRouter.use(mcpErrors);
