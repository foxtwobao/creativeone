export function setupPrompt(origin: string, code?: string) {
    const { fileName, sha256 } = __MCP_PACKAGE__;
    const login = code
        ? `本次已授权自动登录。使用这份安装包，设置 CREATIVEONE_ORIGIN=${origin}，在上述启动命令末尾追加 pair，单独运行一次。通过子进程的标准输入写入文末的授权码并关闭输入，不加引号或其他文字。不要把码放进命令参数、环境变量、配置文件、日志或回复中。仅由 pair 兑换并保存凭据到本机系统钥匙串，禁止直接请求兑换接口或读取个人令牌。失败时停止，不要重复兑换，提示我回网页检查和撤销本次授权。`
        : `若未登录，请给我一条可在本机终端执行的命令，带上相同的 CREATIVEONE_ORIGIN，在上述启动命令末尾加 login。我会在隐藏输入框粘贴令牌。不要索取或读取令牌。`;
    return `请帮我在当前客户端（如 Codex、Claude Code 或 Antigravity CLI）安装或更新 CreativeONE 本地 MCP，连接 ${origin}，保留其他服务的配置。

从 ${origin}${import.meta.env.BASE_URL}${fileName} 下载安装包，核对 SHA-256 为 ${sha256} 后解压到用户目录下的独立文件夹。使用 Node.js 22.16 或更高版本，在解压目录执行 npm ci --omit=dev --ignore-scripts。只有安装包校验值一致时才复用已有安装。

用当前客户端的 MCP 管理命令注册或更新 creativeone，传输方式为 stdio。启动命令用 node 的绝对路径，参数依次为 --use-system-ca 和 creativeone.mjs 的绝对路径。设置 CREATIVEONE_ORIGIN=${origin}，保留已有 CREATIVEONE_WORKSPACE，首次安装时在下载目录创建 CreativeONE 文件夹并使用其绝对路径。使用个人令牌模式，不配置 IDONE 客户端。

${login}

重新加载 MCP，检查工具列表包含 confirm_action，调用 login 和 list_models 验证连接，不上传文件、不提交生成。以后遇到 awaiting_confirmation，必须在聊天中展示操作详情和收费提示，等我下一条明确回复后再调用 confirm_action，不得自行确认。生成成功后，除非我明确不保存，否则按 get_job 的交付步骤把原件保存到工作目录，不覆盖已有文件，并在回复中嵌入实际保存的图片。不必再问是否保存。${code ? `\n\n一次性授权码（10 分钟内有效）\n${code}` : ""}`;
}
