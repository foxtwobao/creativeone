# CreativeONE 本地 MCP

支持本地 stdio MCP 的客户端可以启动这个进程。它通过 HTTPS 调用 CreativeONE 公共创作接口，使用当前登录用户的创作权限和额度。无需常驻画布网页、本地 Canvas Agent 或站内助手。此包支持图片、视频、歌曲和纯音乐，暂不提供配音或画布编辑。

## 让 AI 帮你配置

登录 CreativeONE，打开顶部「MCP 接入」，点击「复制给 AI」，把整段文字发给可信的客户端，例如 Codex、Claude Code 或 Antigravity CLI。说明中包含本站安装包地址、校验值和一次性授权码，可在 10 分钟内自动完成安装和登录。请勿公开分享，拿到授权码的人可以抢先兑换并使用你的创作额度。

配套客户端的 `pair` 命令从标准输入读取授权码，向签发站点兑换一次并将个人令牌存入系统钥匙串。兑换不会向对话输出个人令牌。「再次复制」沿用原码，不会延长期限。过期未使用时重新复制即可。若兑换结果不明、登录失败或授权码意外泄露，在「我的授权」中检查并撤销对应记录，再重新配置。兑换成功后，个人令牌在撤销前持续有效。

已登录的客户端更新时，点「仅复制说明」，把整段交给运行 MCP 的客户端并重新加载服务。更新同站点的程序无需重新授权。要手动登录，选择「手动配置」创建个人令牌，只粘贴到自己终端的隐藏输入处。不要将长期令牌或含明文的截图发到对话中。

## 手动接入

1. 确认 CreativeONE 网页与服务端已更新到包含「MCP 接入」的版本。用现有 IDONE 账号登录，按站内流程开通模型服务。无需修改 IDONE 或登记新应用。
2. 在顶部账户栏打开「MCP 接入」中的「手动配置」，为本机令牌命名并创建。令牌只显示一次，保持弹窗打开，准备在自己的终端里粘贴。请勿把令牌发到对话中、写进配置文件或作为命令参数传入。
3. 使用 Node.js 22.16 或更高版本和系统钥匙串。选择下面一种安装方式，然后在同一终端登录。

已有本地安装包时，把示例文件路径替换成实际位置。安装目录需保留，供客户端启动 MCP。

```bash
MCP_DIR="$HOME/.local/share/creativeone-mcp"
npm install --prefix "$MCP_DIR" /绝对路径/creativeone-mcp-0.1.0.tgz
MCP_ENTRY="$MCP_DIR/node_modules/@creativeone/mcp/creativeone.mjs"
```

从源代码使用时，在仓库的 `mcp` 目录执行以下命令。若本机已在此目录的 `dist/runtime` 备好 Node，可以先运行 `export PATH="$PWD/dist/runtime/bin:$PATH"`。此目录不随 Git 或 npm 包分发。

```bash
npm ci
MCP_ENTRY="$PWD/creativeone.mjs"
```

登录时把示例地址换成刚才登录的可信站点，必须是 HTTPS 源，不带路径或末尾斜线。工作目录换成专用于素材和下载的现有目录。

```bash
export CREATIVEONE_ORIGIN='https://creative.example.com'
export CREATIVEONE_WORKSPACE='/绝对路径/工作目录'
NODE_BIN="$(command -v node)"
"$NODE_BIN" --use-system-ca "$MCP_ENTRY" login
```

内网证书需已获系统信任，也可以在启动 Node 时通过 `NODE_EXTRA_CA_CERTS` 指定可信 CA 文件，保留 TLS 验证。

在终端隐藏输入提示处粘贴个人令牌。已安装命令行包时，对应命令是 `creativeone-mcp login`。程序通过 `GET /api/integrations/v1/me` 核对账号，成功后按站点写入系统钥匙串。同一系统用户下，指向同一站点的 Codex 和 Claude Code 共用这份凭据。切换账号可重新运行命令。网页显示的最后使用时间包含登录验证和查询。

个人令牌只允许调用公共创作接口，使用签发账号的创作权限和额度。它一直有效到在网页「MCP 接入」中撤销。网页退出登录和本地 `"$NODE_BIN" --use-system-ca "$MCP_ENTRY" logout` 均不会撤销令牌，后者只清除本机凭据。丢失或泄露令牌时请立即撤销。撤销会阻止后续请求，已受理的任务仍会继续。

## 注册 MCP

以下命令沿用上面同一终端的变量。只在信任的客户端和项目中启用，请关闭自动代答确认表单的钩子。执行远程命令时，程序、工作目录和系统钥匙串都需要在实际运行 MCP 的机器上可用。

### Codex

```bash
codex mcp add creativeone \
  --env "CREATIVEONE_ORIGIN=$CREATIVEONE_ORIGIN" \
  --env "CREATIVEONE_WORKSPACE=$CREATIVEONE_WORKSPACE" \
  -- "$NODE_BIN" --use-system-ca "$MCP_ENTRY"
```

### Claude Code

先切换到想启用它的项目目录，再注册到该项目的个人配置。

```bash
claude mcp add --transport stdio \
  --env "CREATIVEONE_ORIGIN=$CREATIVEONE_ORIGIN" \
  --env "CREATIVEONE_WORKSPACE=$CREATIVEONE_WORKSPACE" \
  --scope local creativeone -- "$NODE_BIN" --use-system-ca "$MCP_ENTRY"
```

重开对话后用 `/mcp` 检查工具。先试「检查 CreativeONE 登录账号，列出可用的视频模型及参考素材限制，不提交生成」。客户端显示的 MCP OAuth 状态无法反映本机钥匙串的登录结果。更新环境变量后需同步修改客户端配置。

### Antigravity CLI

```bash
agy mcp add --env "CREATIVEONE_ORIGIN=$CREATIVEONE_ORIGIN" \
  --env "CREATIVEONE_WORKSPACE=$CREATIVEONE_WORKSPACE" \
  creativeone -- "$NODE_BIN" --use-system-ca "$MCP_ENTRY"
```

### 上传和生成的确认方式

在 MCP 启动环境中通过 `CREATIVEONE_CONFIRMATION` 选择，所有客户端共用相同规则。

- `auto`（默认）优先使用客户端原生表单。没有表单、表单调用异常或未返回确认值时只生成对话预览。明确拒绝或未勾选时停止。
- `form` 只接受原生表单勾选确认，无法显示表单时不执行，适合不允许 AI 代为确认的环境。
- `chat` 直接在对话中预览。适合远程终端或经常无法显示原生表单的客户端。

如果没有看到弹窗但客户端返回了取消，本次操作就此停止。默认模式下可回复「改用对话确认」，在同一连接用原操作 ID 和参数或同一素材路径再次发起，只获取预览。看到预览后再决定是否同意。客户端自身的工具权限仍然有效。

对话确认依赖 AI 如实转达你的选择，MCP 无法独立验证用户回复。收到 `awaiting_confirmation` 时还没有上传或生成。展示站点、账号、文件或创作详情和收费提示后，必须等待用户的新回复，禁止把原始创作要求当作确认。更改内容时重新预览。预览仅在当前 MCP 进程中保存，同一操作或文件的新预览替代旧预览。确认、取消、提交失败或进程结束后原编号失效。若结果不明，先查原任务，不要再次提交。

### 可选的 IDONE 设备登录

仅供已经获准设备登录的公开客户端使用。显式设置 `CREATIVEONE_MCP_CLIENT_ID` 后切换到此模式，并须提供 `IDONE_ISSUER`。默认使用根发现文档，应用专属 Discovery 用同源的 `IDONE_DISCOVERY_URL` 指定。将这些变量同时传给终端和客户端的 `--env`，无需个人令牌。不要填写网站机密客户端或 Client Secret。

设备模式要求客户端支持 `urn:ietf:params:oauth:grant-type:device_code`、`refresh_token` 和 `openid profile offline_access`，浏览器确认地址需自带设备确认信息。调用 `login` 后在系统浏览器核对账号与站点。设备码有效期和轮询间隔遵循 IDONE 响应。凭据按 CreativeONE 源、IDONE 源、Discovery 与客户端单独保存，访问令牌到期后尝试刷新。两种模式不会自动互相回退。

## 调用流程

| 工具 | 用途 |
| --- | --- |
| `login` | 检查已保存的个人令牌并返回账号名，设备模式下启动浏览器授权 |
| `list_models` | 读取动态目录，可用 `kind` 过滤 image、video、music |
| `get_model_options` | 用 `model` ID 读取参数、约束、预设、文件上限和一次新创作的 `operationId` |
| `upload_reference` | 指定 `path`，确认后上传原始文件，返回素材 ID |
| `generate_image`、`generate_video` | 传 `operationId`、`model`、`preset`、`prompt`，可选 `parameters` 和按顺序排列的 `references` ID 数组 |
| `generate_music` | 传 `operationId`、`model`、`mode`（song 或 instrumental）与 `description`。描述中可包含歌词 |
| `confirm_action` | 对话预览后使用原 `previewId`，用户明确同意时传 `decision: "submit"`，拒绝时传 `decision: "cancel"`。严格表单模式不提供此工具 |
| `get_job` | 使用原 `operationId` 获取状态和全部可用输出 |
| `download_output` | 使用 `operationId`、`outputId`、`path` 保存单个作品，多个输出分别下载 |

每次新创作先取选项。调用方须在提交前保留操作 ID、原请求和会话归属。相同用户和操作 ID 由服务端去重。收到 queued 或 running 表示已受理。断连、unknown 或冲突时只查询原 ID，勿自动换号请求。修改创作内容须取得新的确认。同账号作品的输出 ID 可直接用作后续参考素材。

文件操作仅允许 `CREATIVEONE_WORKSPACE` 指定的现有目录，建议配置专用素材目录。支持相对路径与目录内的绝对路径，拒绝隐藏路径和符号链接。未设置时仍可查询和纯文本提交。下载不覆盖文件，省略后缀时按真实响应类型补全，写入失败会清理未完成文件。

## 验证

在包目录运行 `npm test`。测试使用隔离账号数据、模拟网络与临时文件，并通过 SDK 连接真实 stdio 子进程。真实系统钥匙串、用户确认、模型生成与账单需要单独联调。
