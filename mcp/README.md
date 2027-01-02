# CreativeONE MCP

## 远程连接（推荐）

打开 CreativeONE 顶部「MCP 接入」→「远程连接」，点击「复制给 AI」。将说明交给支持 Streamable HTTP 的客户端，在浏览器里核对账号、客户端和回调地址后允许连接。说明不含凭据。客户端需要能访问站点并信任其 HTTPS 证书，内网站点还需要相应网络。已配置同名本地服务时，可先用不同名称试用。

如果默认浏览器登录了其他账号，在登录页或授权页点「复制授权链接」，到本机另一个浏览器或用户配置中打开。请保持发起登录的客户端运行，核对当前账号后再允许连接。链接自发起授权时起 10 分钟内可重复打开，首次允许或拒绝后失效。请勿转发或发到对话中。使用本机回调的客户端需要在同一台电脑上完成授权。

也可以手动添加。将下面的示例域名替换为本站域名，按使用的客户端选择一组命令。

```bash
# Codex
codex mcp add creativeone --url https://creative.example.com/mcp
codex mcp login creativeone

# Claude Code
claude mcp add --transport http creativeone https://creative.example.com/mcp
claude mcp login creativeone

# Antigravity CLI
agy mcp add --type http creativeone https://creative.example.com/mcp
```

登录后先调用 `login` 和 `list_models` 验证。缺少浏览器授权支持时，可在「手动配置」创建个人令牌，通过客户端的凭据管理功能配置 Bearer 请求头。不要把令牌写入网址、对话或共享配置。OAuth 授权与个人令牌分别在「远程连接」和「手动配置」撤销，退出网页不会自动撤销。

远程模式支持图片、视频、歌曲和纯音乐生成。调用 `get_model_options` 保留本次 `operationId`，可引用当前账号已有的素材或作品输出 ID。生成工具只返回预览，不提交。客户端在聊天中展示完整预览和收费提示，等你明确答复后才用 `previewId` 调用 `confirm_action`。预览有效期为 10 分钟。服务端无法独立核实对话中的答复，请只授权可信客户端。断线先用 `get_job` 查询原任务。`download_output` 返回有效期 10 分钟的私密链接，持有链接的人可下载，请勿公开。客户端可以使用本机文件和网络工具完成传输，不依赖本地 MCP 程序。

生成预览包含网页同源的公开报价，也可单独用 `get_model_price` 查询。按返回币种、单位和适用条件展示单价或区间。报价不完整或缺失时直接说明，不能当成零元或最终账单。

创作成功后，`get_job` 返回 `outputActions`，客户端默认保存全部原件，无需再次询问。只查状态时传 `outputMode: "status_only"`；明确说不保存时传 `outputMode: "preview_only"`，此时只提供图片缩略图操作。`get_job` 自身不写入文件。T3 等支持嵌入本机图片的客户端应在最终回复中用实际落盘的图片路径嵌图。未保存或无法嵌入时可调用 `preview_output` 获取缩略图；如果聊天无法显示工具图片，客户端应明确说明并指引到 CreativeONE「我的作品 → 生成任务」，不能用文字描述冒充预览。

### 远程上传和本地保存

可以直接告诉客户端「把我选中的照片传到 CreativeONE 素材库，用它做参考图，生成后把作品保存到下载目录」。上传和生成分别确认。远程终端只能操作它所在机器可访问的文件。

1. 客户端在本机读取用户指定的普通文件，向 `upload_reference` 传入文件名 `fileName`（不含路径）、`kind`（image、video 或 audio）、字节数 `bytes` 和十六进制 `sha256`。大小限制见 `get_model_options` 的 `submission`。不把文件内容发进对话。
2. 在聊天中明确同意后，客户端调用 `confirm_action`，返回 `awaiting_upload`。此时尚未上传。确认原文件未变，核对返回的 `url` 与 MCP 站点同源，通过本机 HTTP 工具用 PUT 发送原始文件。勿跟随重定向或附加令牌、Cookie，也不要公开临时地址。上传地址单次有效，签发后 10 分钟内发起。过期、失败或文件变化时停止，重新确认。
3. 收到 HTTP 201（新建）或 200（复用）后，把响应的 `id` 放入生成参数 `references`。`assetId` 是网页素材库条目的编号。素材按当前账号长期保存，不随凭证过期或连接撤销而删除。相同内容复用原素材，保留名称和文件夹。手动删除后，仍被画布或任务等引用的文件由服务端按现有规则清理。
4. 交付本次创作时，按 `outputActions` 对每个输出调用 `download_output`，以 GET 下载到临时文件，校验 HTTP 200、字节数及 SHA-256，再以匹配格式写入用户指定目录或当前可写工作区，不覆盖已有文件。确认实际保存后再告知路径。远程服务无法替客户端写入文件。

如果客户端无法读写本机文件，在网页「MCP 接入」→「远程连接」展开「手动上传参考素材」，选择文件并确认上传，复制引用 ID 给使用同一账号的客户端。生成结果仍可从网页「我的作品 → 生成任务」查看和下载。

### 服务端部署与授权

- 代理将 `/mcp`、`/.well-known/oauth-authorization-server`、`/.well-known/oauth-protected-resource` 和 `/.well-known/oauth-protected-resource/mcp`、`/api/mcp/*` 转给 CreativeONE API，保留 Host、Authorization 与 MCP 会话头，关闭流式响应缓冲和敏感 URL 日志。`/mcp-authorize` 返回前端页面。多进程部署需让同一 MCP 会话到达同一实例，空闲 1 小时后重新连接。
- OAuth 授权码使用 PKCE S256，登录复用本站网页会话，不需要在 IDONE 新增应用。浏览器授权请求、一次性授权码和操作预览分别有效 10 分钟。访问令牌有效 1 小时，每次刷新轮换凭据，授权最多 30 天，旧刷新凭据重放会撤销授权。
- 默认支持公网 HTTPS 客户端元数据文档与动态注册。读取元数据限制为 5 秒、64 KiB，拒绝重定向、内网和保留地址。代理 DNS 返回保留地址时可设置 `MCP_CLIENT_METADATA_ENABLED=false`，lab Compose 覆盖文件已采用此设置。支持相应参数的 Codex 也可单次使用 `codex mcp login creativeone --oauth-client-registration dcr`。
- 按来源 IP 限制动态注册每小时 20 次、授权每 15 分钟 100 次、换令牌及撤销各每 15 分钟 50 次。收到 429 后稍后重试。代理需覆盖外部传入的真实 IP 头，避免所有客户端共用代理 IP 配额。

## 本地安装（stdio）

支持本地 stdio MCP 的客户端可以启动这个进程。它通过 HTTPS 调用 CreativeONE 公共创作接口，使用当前登录用户的创作权限和额度。无需常驻画布网页、本地 Canvas Agent 或站内助手。此包支持图片、视频、歌曲和纯音乐，暂不提供配音或画布编辑。

## 让 AI 帮你配置

登录 CreativeONE，打开顶部「MCP 接入」→「本地安装」，点击「复制给 AI」，把整段文字发给可信的客户端，例如 Codex、Claude Code 或 Antigravity CLI。说明中包含本站安装包地址、校验值和一次性授权码，可在 10 分钟内自动完成安装和登录。请勿公开分享，拿到授权码的人可以抢先兑换并使用你的创作额度。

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

上传和生成统一在聊天中确认，不调用客户端原生表单。客户端自身的工具权限仍然有效，远程 OAuth 浏览器登录授权不受影响。

收到 `awaiting_confirmation` 时还没有上传或生成。展示站点、账号、文件或创作详情（含适用的参数、数量和收费提示）后，必须等用户对本次预览的新回复。不能把原始创作要求当作确认，也不能把确认用于未展示的操作。更改内容时重新预览。聊天确认依赖 AI 如实转达，MCP 无法独立验证用户回复，请只授权可信客户端。

本地预览仅保存在当前 stdio 进程中，同一操作或文件的新预览会替代旧预览。确认、取消、提交失败或进程结束后原编号失效。若结果不明，先查原任务，不要再次提交。

### 可选的 IDONE 设备登录

仅供已经获准设备登录的公开客户端使用。显式设置 `CREATIVEONE_MCP_CLIENT_ID` 后切换到此模式，并须提供 `IDONE_ISSUER`。默认使用根发现文档，应用专属 Discovery 用同源的 `IDONE_DISCOVERY_URL` 指定。将这些变量同时传给终端和客户端的 `--env`，无需个人令牌。不要填写网站机密客户端或 Client Secret。

设备模式要求客户端支持 `urn:ietf:params:oauth:grant-type:device_code`、`refresh_token` 和 `openid profile offline_access`，浏览器确认地址需自带设备确认信息。调用 `login` 后在系统浏览器核对账号与站点。设备码有效期和轮询间隔遵循 IDONE 响应。凭据按 CreativeONE 源、IDONE 源、Discovery 与客户端单独保存，访问令牌到期后尝试刷新。两种模式不会自动互相回退。

## 本地 stdio 调用流程

| 工具 | 用途 |
| --- | --- |
| `login` | 检查已保存的个人令牌并返回账号名，设备模式下启动浏览器授权 |
| `list_models` | 读取动态目录，可用 `kind` 过滤 image、video、music |
| `get_model_options` | 用 `model` ID 读取参数、约束、预设、文件上限和一次新创作的 `operationId` |
| `get_model_price` | 用 `model` ID 查询公开报价，不提交任务 |
| `upload_reference` | 指定 `path`，确认后上传原始文件，返回素材 ID |
| `generate_image`、`generate_video` | 传 `operationId`、`model`、`preset`、`prompt`，可选 `parameters` 和按顺序排列的 `references` ID 数组 |
| `generate_music` | 传 `operationId`、`model`、`mode`（song 或 instrumental）与 `description`。描述中可包含歌词 |
| `confirm_action` | 聊天预览后使用原 `previewId`，用户明确同意时传 `decision: "submit"`，拒绝时传 `decision: "cancel"` |
| `get_job` | 使用原 `operationId` 获取状态和全部可用输出；可用 `outputMode` 只查状态或只预览 |
| `preview_output` | 用 `operationId` 和 `outputId` 查看图片缩略图，不写工作目录 |
| `download_output` | 使用 `operationId`、`outputId` 保存单个原件；可选 `path`，默认在工作目录以输出 ID 命名 |

每次新创作先取选项。调用方须在提交前保留操作 ID、原请求和会话归属。相同用户和操作 ID 由服务端去重。收到 queued 或 running 表示已受理。断连、unknown 或冲突时只查询原 ID，勿自动换号请求。修改创作内容须取得新的确认。同账号作品的输出 ID 可直接用作后续参考素材。

文件操作仅允许 `CREATIVEONE_WORKSPACE` 指定的现有目录，建议配置专用素材目录。支持相对路径与目录内的绝对路径，拒绝隐藏路径和符号链接。未设置时仍可查询和纯文本提交。下载不覆盖文件，省略后缀时按真实响应类型补全，写入失败会清理未完成文件。

## 验证

在包目录运行 `npm test`。测试使用隔离账号数据、模拟网络与临时文件，并通过 SDK 连接真实 stdio 子进程。真实系统钥匙串、用户确认、模型生成与账单需要单独联调。
