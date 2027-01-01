import { text } from "node:stream/consumers";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DeviceLogin, settings, UserError } from "./auth.js";
import { PersonalLogin } from "./personal.js";
import { createServer } from "./server.js";

try {
    if (process.argv.length > 3) throw new UserError("用法 creativeone-mcp [login|pair|logout]，请勿通过命令行参数传入令牌或授权码");
    const config = settings();
    const auth = "clientId" in config ? new DeviceLogin(config) : new PersonalLogin(config);
    switch (process.argv[2]) {
        case "pair":
            if (!(auth instanceof PersonalLogin)) throw new UserError("一次性授权码仅适用于个人令牌模式");
            if (process.stdin.isTTY) throw new UserError("请通过标准输入管道传入一次性授权码");
            await auth.pair(await text(process.stdin));
            console.error("已登录 CreativeONE MCP，凭据已保存到系统钥匙串");
            break;
        case "login": {
            const signal = new AbortController().signal;
            if (auth instanceof PersonalLogin) {
                if (!process.stdin.isTTY || !process.stderr.isTTY) throw new UserError("请在本机交互终端运行 creativeone-mcp login，不接受管道输入");
                const { password, isCancel } = await import("@clack/prompts");
                const value = await password({ message: `请粘贴 ${config.origin} 网页「MCP 接入」创建的个人令牌（输入隐藏）`, output: process.stderr });
                if (isCancel(value)) throw new UserError("已取消登录");
                await auth.save(value, signal);
            } else {
                console.error("请在系统浏览器完成 IDONE 设备授权");
                await auth.login(signal);
            }
            console.error("已登录 CreativeONE MCP");
            break;
        }
        case "logout":
            auth.logout();
            console.error("已从系统钥匙串清除本地登录凭据");
            if (auth instanceof PersonalLogin) console.error("如需撤销个人令牌，请前往 CreativeONE 网页「MCP 接入」。");
            break;
        case undefined: {
            const server = createServer(auth, process.env.CREATIVEONE_WORKSPACE, process.env.CREATIVEONE_CONFIRMATION);
            process.stdin.once("end", () => void server.close());
            await server.connect(new StdioServerTransport());
            break;
        }
        default: throw new UserError("用法 creativeone-mcp [login|pair|logout]，无参数启动 stdio");
    }
} catch (error) {
    console.error(error instanceof UserError ? error.message : "启动失败，请检查系统钥匙串及 MCP 配置");
    process.exitCode = 1;
}
