# CreativeONE 云端 MCP 设计稿

P1 云端 MCP 资源入口与 Bearer 鉴权、P2 图片/视频/音乐任务和站内本人确认、P3 素材检索/作品归档及云端画布读写工具已实现。当前通过本地模拟 IDONE 与 MCP 客户端验证，生产入口保持默认关闭。IDONE 对 Codex 公共客户端的真实 OAuth 授权、真实模型提交和完整媒体交付尚未联调。设计起点为 `main@b2c64de`。

## 1. 用户能完成什么

用户在 AgentONE 或其他支持远程 MCP 的客户端说「用这张产品图做一张横版海报」。助手查询可用模型，提供参数与参考图，用户核对后确认一次。客户端拿到操作编号，关闭对话也不影响后台生成。再次打开后可查询进度、取回作品，或在 CreativeONE 作品页查看。整个过程无需本机 Canvas Agent 和持续打开的画布。

当前实现复用同一任务协议处理图片、视频、歌曲和纯音乐。素材工具支持搜索、读取及将既有作品归档到素材库；画布工具支持列出/读取本人项目并插入既有作品。未开放配音、删除、批量提交、管理操作、任意画布编辑或浏览器选区/视口模拟。BotONE 保留现有 REST 接入，禁止同一个意图同时向两个入口提交。

## 2. 部署与复用边界

```text
远程 MCP 客户端 ── HTTPS /api/mcp ── MCP 鉴权、工具校验、结果转换 ─┐
BotONE ── /api/integrations/v1 ── 原有公共创作鉴权及 REST 路由 ──┤
                                                               ↓
             共用创作服务（用户资格、模型目录、参数、引用、幂等、结果）
                          ↓                        ↓
              PostgreSQL generation_tasks       受保护的文件存储
                          ↓                        ↑
                   现有后台执行器 ── TokenONE ── 保存作品
```

在现有 Express 服务内添加独立路由。将 `server/src/integrations.ts` 中的目录查询、提交、任务读取、引用校验和输出定位提取成显式接收当前用户的服务函数。REST 和 MCP 调用同一组函数，保留 REST 响应和错误码。沿用现有后台执行器、Reseller 模型授权和文件卷。避免服务向自己发送 HTTP 请求，避免新增任务队列、计费入口和跨进程会话依赖。

| 已有实现 | 设计约束 |
| --- | --- |
| `server/src/index.ts` 的公共路由在全站 Cookie 校验之前 | `/api/mcp` 自带独立认证，其他 `/api` 路由继续使用原校验 |
| `server/src/creative-user-auth.ts` 和 `docs/handoffs/bot-creative-service-integration.md` | 复用身份映射，分开验证令牌用途与浏览器会话 |
| `server/schema.sql` 的 `generation_tasks_user_operation` | 两种协议共用 `(user_id, integration_operation)` 唯一索引 |
| `server/src/integration-models.ts` | 复用公开型号、默认预设、组合校验和有效请求转换，不向客户端透露内部渠道 |
| `canvas-agent/src/server/mcp.ts` | 仅参考工具命名和 SDK 使用方式。现有工具需连接网页，云端不转发到本机 `/api/tools` |

## 3. 连接、身份和权限

- 使用官方 TypeScript SDK `@modelcontextprotocol/sdk` 1.29.0 的 Streamable HTTP，单入口 `https://<已登记应用域名>/api/mcp`。首版按无状态方式处理工具请求，支持 `tools/list`、`tools/call`；按 SDK 支持的 `2025-11-25` 等 MCP 协议版本完成标准初始化、能力协商、通知和协议头处理，并校验 Origin。入口只接受 `APP_ORIGIN` 主机，代理层须保留 Authorization 和 MCP 协议头。
- CreativeONE 作为受保护资源，提供 `/.well-known/oauth-protected-resource/api/mcp` 元数据，401 通过 `WWW-Authenticate` 指明发现地址。此路径需在静态页面兜底之前转到服务端。IDONE 优先作为授权服务器，先以预登记客户端验证授权码、PKCE 和资源绑定。授权发现与工具执行分开。
- **上线前置条件**。现有公共接口通过 IDONE UserInfo 取得 `iss/sub`，其 `aud` 表示签发客户端，不能据此证明令牌专用于 MCP。需先核实 IDONE 能否给已登记 Codex OAuth 公共客户端签发符合 RFC 9068 的 JWT access token，且提供精确的 MCP resource audience、scope 和可验证签名。当前验证代码要求 `typ=at+jwt`，检查 `iss/aud/exp/sub/iat/jti/client_id`，再以 IDONE UserInfo 复验当前令牌的 subject。若 IDONE 现网令牌不是这种格式，应按 IDONE 正式的资源服务器验证方式调整，保持端点关闭，不能为了兼容旧登录令牌跳过目标资源和 scope 验证。
- 每次请求验证 Bearer 的签发方、有效性、目标资源和权限，按受信身份 `(issuer, sub)` 映射当前用户。只复用与实际令牌类型兼容的身份验证逻辑。MCP 不接受 Cookie 回退、模型传入的用户 ID 或客户端自报的授权状态。不得将 MCP 令牌透传给模型、TokenONE 或其他业务 API。
- 权限为 `creative:read`（能力及本人任务）、`creative:generate`（准备生成申请）、`creative:files`（上传和取回媒体）、`creative:assets`（检索和读取素材）、`creative:assets:write`（将本人作品保存为素材）。画布另授 `canvas:read`、`canvas:write`，目前写权限仅插入既有作品。工具清单按权限过滤，文件 HTTP 路由逐次检查 scope 和账号归属。模型资格仍由 CreativeONE 和 Reseller 判定。只有登录身份时不自动获得创作资格。

### 本地 Codex 首次接入

首版只提供 OAuth 登录，不要求用户复制个人令牌或模型 Key。为本地 Codex 单独登记公共客户端，使用授权码与 PKCE S256，不向用户分发 CreativeONE 网站的客户端密钥。服务端以 `MCP_OAUTH_CLIENT_IDS` 显式配置允许的 client ID。浏览器登录完成后回到本机 Codex，登录本身不创建任务、不扣费。模型服务授权与单次创作确认分别处理。

部署方需先验证 IDONE 支持公共客户端、回环地址、PKCE、目标资源和权限校验。依据 [Codex 官方接入说明](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) 核对实际回调地址及动态端口处理。回调路径可能包含与服务地址关联的标识，不能套用网站的 `/api/auth/callback`。验证完成后公布实际服务地址和公共客户端 ID。

以下 PowerShell 模板仅供 IDONE 注册并配置面向 MCP 资源的公共客户端后使用。假定 IDONE 访问令牌 audience 与 Codex 的资源参数相同。

```powershell
$mcpUrl = 'https://creative.example.com/api/mcp'
$clientId = '<部署方提供的公共客户端 ID>'
codex mcp add creativeone --url $mcpUrl --oauth-client-id $clientId --oauth-resource $mcpUrl
codex mcp login creativeone --scopes creative:read,creative:files
codex mcp list
```

命令参数已按当前 Codex CLI `codex mcp add` 与 `codex mcp login --help` 核对。部署方完成 IDONE 客户端注册和服务配置后，登录时明确请求只读目录与文件下载权限。用 `codex mcp list` 检查配置，再在新会话中要求「只调用 creative_capabilities 查询可用图片模型，不创建任务」。以工具返回当前账号的目录且无新增任务作为成功标准。另验收拒绝授权、换号、失效后重新登录与撤销后拒绝访问。

## 4. MCP 工具合同与付费确认

| 工具 | 输入 | 结果与副作用 |
| --- | --- | --- |
| `creative_capabilities` | 可选 `kind` | 返回已开放且用户可用的型号、默认预设、参数约束、参考素材要求和上传限制 |
| `creative_prepare` | `operationId, kind, model, prompt`，可选 `preset, parameters, references` | 校验并保存待确认请求，返回操作摘要、确认页地址和 `awaiting_confirmation`。不提交模型 |
| `creative_get_job` | `operationId` | 查询本人确认状态、任务状态、全部有序输出和公开错误码，不触发生成 |
| `creative_get_output` | `operationId, outputId` | 确认文件仍可用，返回文件名、MIME 类型及受保护的下载地址。无公开永久链接 |
| `creative_list_assets` | 可选 `kind, query` | 按类型和关键词检索本人素材，返回公开元数据 |
| `creative_get_asset` | `assetId` | 读取本人文本素材，或返回媒体元数据；有 `creative:files` 时附受保护下载地址 |
| `creative_save_output_as_asset` | `operationId, outputId, title`，可选 `tags` | 将本人已完成作品归档为新素材，不重新生成 |
| `creative_get_asset_file` | `assetId` | 返回本人素材的 OAuth 保护下载地址 |
| `canvas_list_projects` | 无 | 列出本人云端画布项目摘要与版本 |
| `canvas_get_project` | `projectId` | 读取本人项目节点、连线和内容/生成版本 |
| `canvas_add_output` | 项目/作品 ID、预期版本和 `mutationId` | 把本人已有作品插入项目；以版本校验及稳定 mutation ID 支持安全重试 |

`creative_prepare` 仅建立待本人确认的请求快照，不创建模型任务。确认页重新检查当前模型授权、参数和价格，数据变化时要求用户重新核对；确认提交与任务回执在同一数据库事务中写入。价格不可验证或模型授权被撤销时不提交。REST 和 MCP 共用任务编号与执行器。

`creative:assets` 与 `creative:files` 分开授权。素材元数据可在素材 scope 下读取，媒体下载仍需要文件 scope。画布写入仅接受本人任务中的既有输出，不接受任意节点或文件 URL。

`operationId` 为调用端为一次用户意图生成并持久保存的 UUID。`references` 为本人可访问的文件 ID 数组。模型和参数以能力查询结果为准，拒绝未声明字段。工具以 `structuredContent` 返回对象，同时提供简短文本摘要。以下仅展示 `tools/call` 的业务参数，省略协议元数据，型号仅为占位。

```json
{
  "name": "creative_prepare",
  "arguments": {
    "operationId": "3ae49018-a0a8-491a-8750-bd5e1d04808d",
    "kind": "image",
    "model": "<从能力目录选择>",
    "prompt": "以参考图中的咖啡杯为主体，制作横版春季海报",
    "references": ["3e8f7062-b342-4e1e-a81d-2f1266fe5383"]
  }
}
```

### 用户怎样确认付费

建议首版采用 CreativeONE 站内确认。用户打开返回的同域链接，登录后查看模型、提示词、引用缩略图、有效参数、数量和可核实的价格信息。无法准确报价时明确说明。打开页面只读，确认和取消通过本人 Cookie + CSRF 的 POST 完成。模型无法用 `confirmed: true` 代替本人操作。首次创作缺少授权时引导现有授权流程，返回后仍需确认。BotONE 现有 REST 审批机制维持原状。

确认事务按用户和操作编号锁定记录，复核账号、模型资格、引用和参数。若有效配置或展示的计费条件改变，返回重新确认。确认成功直接调用共用提交函数，写入任务并关联确认记录，二者同事务提交。重复点击返回原任务。取消只针对未提交申请，不能承诺撤回已受理费用。客户端只需继续查询，无需第二个付费工具。代价是每次付费需要一次网页确认，纯后台无人值守调用留待单独评审。

### 参考文件和作品交付

MCP 负责工具交互，大文件走同一受保护资源下的配套 HTTP 接口。建议提供 `POST /api/mcp/files/references` 上传原始文件，以及 `GET /api/mcp/files/jobs/{operationId}/outputs/{outputId}` 下载。路径纳入同一资源授权范围，若授权服务器无法覆盖这些路径，则只开放站内上传和下载。复用现有媒体识别、大小校验、用户归属、隐藏和删除检查。禁止客户端传本机路径、任意远程 URL 或将凭据放入下载链接。

支持附件的宿主负责上传、下载并转为聊天附件，令牌由宿主保管。普通 MCP 客户端可能只支持工具调用，此时确认页允许用户选取本人素材并重新展示最终请求，结果提供登录后可查看的作品页。不能把收到文件元数据当作附件已送达。音乐等多输出任务按顺序提供全部文件。

## 5. 状态、并发与失败恢复

新增 `mcp_generation_requests`，按 `(user_id, operation_id)` 唯一。保存发起客户端标识、标准化请求、确认时需要展示的配置快照、确认状态、任务关联和时间。用户编辑后保留原请求用于幂等比对，另存最终确认快照。避免保存访问令牌、上游密钥、文件正文及模型原始响应。只有待确认、已取消和已提交属于此表，生成结果始终读取 `generation_tasks`。

```text
awaiting_confirmation ──取消──> declined
          └──用户确认──> queued ──> running ──> succeeded / failed / unknown
```

- 同一用户、同一编号和相同请求返回原记录。不同请求返回 `operation_conflict`。跨 REST 与 MCP 重用编号时，在同一用户锁下检查任务与待确认记录，禁止通过 REST 消费未确认申请或覆盖已取消申请。既有 REST 任务仍按原合同查询。隐藏或删除的记录不得因重放而重建。
- 断线后按原编号查，`unknown` 保留已生成的部分输出和公开原因，不自动换编号或补发付费请求。`succeeded` 且文件已丢失时返回 `output_unavailable`。请求去重只保证本地同一意图不会重复建单，不能承诺外部供应商恰好执行一次。
- 协议错误使用 JSON-RPC 错误。认证失败返回 HTTP 401，资源权限不足返回 403。已认证的工具业务失败使用 `isError: true` 和稳定错误码，如 `authorization_required`、`invalid_parameters`、`operation_conflict`、`not_found`。查询成功但任务失败时正常返回 `status: failed`。跨账号访问和不存在统一为 `not_found`。
- 复用现有媒体、模型及执行策略。本文不新增具体超时、重试、并发或文件上限。待确认记录的清理周期和引用保留策略在启用前确定，清理后不得复活旧确认链接。

## 6. 云端画布工具

当前支持「把已有作品放到指定项目」。`canvas_list_projects` 只列本人项目摘要，`canvas_get_project` 返回节点、连线、`contentRevision` 与 `generationRevision`，`canvas_add_output` 接收 `projectId, expectedContentRevision, expectedGenerationRevision, operationId, outputId, mutationId`，插入一个引用既有作品的新节点。`mutationId` 去重，同一结果可由用户明确要求多次使用。插入作品不触发再次计费。

复用 `server/src/business.ts` 的用户归属和版本规则，写入前锁定项目并校验输出所有权与可用性。内容冲突返回 `revision_conflict` 和当前版本，重新读取后再决定。生成回填与纯视图变化分别处理，避免覆盖网页尚未保存的内容。后续再扩展文本草稿、布局和连线。独立评审覆盖、删除、批量付费操作。素材库检索与任务文件 ID 的映射也需独立验证。

## 7. 交付顺序与验收

| 阶段 | 可验证结果 |
| --- | --- |
| P1 云端入口 | 本地模拟已验证资源发现、工具清单、签名/issuer/audience/有效期/身份/scope/client allowlist 和账号隔离；待真实 IDONE/Codex OAuth 登录、回环回调与撤权验收 |
| P2 创作和交付 | 本地模拟覆盖图片/视频/音乐准备、站内确认、幂等任务、参考媒体、异步任务查询、多个有序输出和受保护下载；待真实账号与模型服务验收 |
| P3 素材和画布 | 本地模拟覆盖素材读取/归档、独立素材/文件 scope、云端项目读取/插入、版本冲突和 mutation 重放；待真实账号浏览器及多设备验收 |

所有阶段都要覆盖用户换号、令牌失效、模型资格撤销、重复确认、确认后响应丢失、REST 与 MCP 并发提交。使用本地替身统计任务和上游提交次数，排除自动重复付费。验收日志只记录请求号、内部账号标识、操作编号、工具、耗时和公开结果码，避免记录正文、令牌和文件。观察请求错误、重复提交拦截、未知任务和附件交付失败。无真实流量数据前不预估容量，优先测量身份校验耗时、数据库锁等待与媒体带宽。

建议通过独立功能开关分批开放。回退时停止新申请和新确认，保留已受理任务的查询和取回能力。若鉴权本身异常，关闭全部 MCP 入口，用户仍可从本站查看本人作品。无需开启 `features.canvasAgent` 或更改本地插件。

## 评审依据

- 仓库中的 [公共创作接口合同](./bot-creative-service-integration.md) 与 [ONE 对接指南](../content/docs/development/one-integration.mdx)。
- MCP 官方规范的 [传输](https://modelcontextprotocol.io/specification/latest/basic/transports)、[授权](https://modelcontextprotocol.io/specification/latest/basic/authorization) 和 [工具](https://modelcontextprotocol.io/specification/latest/server/tools)。实施时锁定双方已验证的 SDK 与协议版本。
