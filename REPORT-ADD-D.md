# Addendum D — MCP OAuth 服务端

分支 `task/addendum-d-mcp-oauth`，基线 `ae51687`（task/cloudmail-mcp-move-accent）。
未合 main、未部署。迁移编号说明：任务要求避开 0100/0101/0102 用 0103 起，但 C 线
已推送 `0103_mcp_repo_rollback.sql`（eab7b3c），本线改用 **0104** 避免集成撞号。

## 问题与修复

| 原问题 | 修复 |
|---|---|
| `/.well-known/oauth-protected-resource`、`/.well-known/oauth-authorization-server` 被 302 到 /login | 两文档在会话门之前放行，公开标准 JSON（RFC 9728 / RFC 8414），含 `/mcp` 路径插入形式；CORS `*`、缓存 1 小时 |
| `/mcp` initialize/tools/list 未授权直接 200 | 全部方法（含 initialize、通知、ping）先过统一鉴权门，未授权直接 401 |
| 真正调用才 401 且头只有裸 `Bearer` | 401 带 `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource", scope="mcp"`，无效令牌另带 `error="invalid_token"`（RFC 6750 + MCP Authorization） |
| 无 OAuth 授权流程 | 动态注册 + 授权页 + PKCE S256 + 刷新轮换 + 吊销全套标准流程，与旧 Bearer 并存 |

## 端点

- `GET /.well-known/oauth-protected-resource`（+`/mcp` 后缀）：resource=`<origin>/mcp`，
  authorization_servers=[origin]，scopes=[mcp]，bearer_methods=[header]。
- `GET /.well-known/oauth-authorization-server`（+`/mcp` 后缀）：issuer、authorize/token/
  register/revoke 端点、S256、code、authorization_code+refresh_token、iss 参数支持声明。
- `POST /oauth/register`（RFC 7591）：公开客户端（none，靠 PKCE）与保密客户端
  （client_secret_post/basic，密钥只存哈希、明文只回一次）。
- `GET /oauth/authorize`：校验后管理员登录确认（未登录 302 `/login?next=` 回来；
  prompt=none 未登录回 login_required、已登录回 interaction_required，不静默授权）。
- `POST /oauth/authorize/decision`：批准/拒绝，CSRF + 跨站双重校验。
- `POST /oauth/token`：authorization_code（PKCE 强制）与 refresh_token（轮换）。
- `POST /oauth/revoke`（RFC 7009）：吊销刷新令牌连带整族，未知令牌也回 200。
- `/mcp`：旧 Agent Bearer（头或 query）与 OAuth 访问令牌（仅头）同路解析到 Agent；
  未授权 GET（SSE 探测）回 401 挑战，真人浏览器 GET 仍 301 到 MCP 与 Skills 页；
  已授权 GET/DELETE 回 405（无状态、无 SSE）；OPTIONS CORS 预检 204。

## 授权页二选一（Roye 02:53 口径）

- **创建新的 Agent 连接**：可命名（预填客户端名），默认选中；权限与面板新建一致
  默认全关（基础域只读是既有权限模型的恒开项，mcp_get 除外），页上明示授权后到
  Agents 页开启。重名回授权页报错可改名，不丢流程。
- **绑定到已有 Agent**：下拉选现有 active Agent，权限沿用该 Agent，面板后续调整
  立即生效（令牌每次调用读 Agent 当前权限；停用立即断开，删除清掉令牌与授权码）。
- 页上展示客户端名、完整回调地址与请求 scope，防钓鱼误认；拒绝跳回 access_denied。
- 样式复用 auth-card 与全站 token，浅/暗、桌面/390 截图在 `shots-add-d/`（5 张，
  含选中绑定已有的一张），无横向溢出、无控制台错误。

## 安全自查

- **开放重定向**：client_id 与 redirect_uri 先验，redirect_uri 与注册值精确匹配
  才重定向；不匹配/未知 client 只回错误页，绝不跳未验证地址。其余参数错误才带
  error/state/iss（RFC 9207）跳回已验证地址。注册时 redirect_uri 形状校验：
  https 任意主机、http 只许回环、原生应用私有 scheme 放行、javascript/data/file
  等拒绝、带 fragment/userinfo 拒绝。
- **PKCE**：强制 S256，plain 与缺失拒绝；verifier 格式校验；失败计数 5 次烧码。
- **授权码**：32 字节随机、只存 SHA-256 哈希、5 分钟、原子消费一次性
  （并发兑换只有一个成功）、绑定 client/redirect/resource/agent。
- **令牌**：访问 1 小时、刷新 30 天滑动；只存哈希；刷新轮换，旧访问令牌随轮换
  吊销；已轮换刷新令牌重放判定整族吊销（OAuth Security BCP）；resource 受众绑定
  （RFC 8707），异主机令牌拒绝；OAuth 令牌 query 形式拒绝（header-only）。
- **scope**：只有一个 `mcp`。客户端请求其它 scope 时授予仍只有 mcp 并在令牌响应
  明示，不放大权限（宽容受理、严格授予，保客户端兼容）。
- **管理员确认**：授权页与决定端点都要管理员会话；决定端点另验跨站与 CSRF
  （以会话哈希为材料绑定 client/redirect/challenge）；授权参数在决定时全部重验，
  不信隐藏字段。CSP default-src none + nonce，form-action 精确放行已验证回调，
  frame-ancestors none，no-store、no-referrer。
- **限速**：注册 30/小时/IP、授权页 120/10 分钟/IP、决定 60/10 分钟/IP、
  token/revoke 120/10 分钟/IP+client，复用 rate_limits 固定窗口，key 只含哈希。
- **审计脱敏**：`mcp_oauth_audit` 只记事件、client/agent id、简短说明，IP 只存
  哈希；授权码/令牌/密钥/state/verifier 绝不落审计。授权批准另写 user_ops
  （模块 MCP，含客户端名与 Agent 名）。向量断言审计文本不含任何明文凭据。
- **表与备份**：新表 `mcp_oauth_clients/codes/tokens/audit`（0104），不复活旧
  oauth_* 形状；不在 backup-schema 板块清单内，令牌哈希不随备份外带。
  机会式清理过期码、过期一周以上令牌、注册满 30 天未用客户端，防表无限长。
- **CORS**：元数据、register/token/revoke 与 /mcp 回 `Access-Control-Allow-Origin: *`
  并暴露 WWW-Authenticate。均为 Bearer 鉴权、不带 cookie，放行不授予任何权限；
  授权页与决定端点无 CORS。
- **已知取舍**：token 请求省略 redirect_uri 时放行（出现则必须精确匹配；
  PKCE + client 绑定已足够，保宽容客户端兼容）；停用 Agent 后 OAuth 立即失效，
  重新启用会恢复（与旧静态令牌同口径，彻底断开请删 Agent 或 revoke）；
  OAuth 新建的 Agent 同时有一把静态 Bearer 令牌密封保存在面板（与面板新建一致，
  可复制/轮换/停用），OAuth 流程本身不展示它；无 RFC 7592 客户端管理与
  introspection 端点（MCP 流程不需要）；刷新令牌持续使用可无限滑动续期。

## 改动文件

- `src/mcp-oauth.ts`（新）：元数据、注册、授权页、决定、token、revoke、令牌校验。
- `src/mcp.ts`：统一鉴权门（旧令牌 + OAuth 同路）、401 挑战、GET/DELETE/OPTIONS、
  ping、CORS 头；tools/list 不再未授权返回全部工具。
- `src/index.ts`：well-known/oauth 路由在会话门之前；GET /mcp 只对真人浏览器跳面板。
- `src/registry.ts`：deleteAgent 清理该 Agent 的 OAuth 令牌与授权码（表不存在时静默）。
- `migrations/0104_mcp_oauth.sql`（新）：四张 mcp_oauth_ 表。
- `scripts/mcp-oauth-vectors.mjs`（新）：39 项向量。
- `scripts/mcp-oauth-handshake.mjs`（新）：本地真实 HTTP 客户端握手（--serve 供截图）。
- `scripts/mcp-oauth-shots.cjs`（新）+ `shots-add-d/` 5 张截图。
- `scripts/cloudmail-vectors.mjs`：一条断言更新到新契约（无 Bearer tools/list 回
  鉴权错误而非工具列表），其余不变。

## 验收结果（box3 本地）

- `node scripts/check.mjs` 通过。
- `node --experimental-transform-types scripts/mcp-oauth-vectors.mjs`：**39/39**。
  覆盖 well-known JSON、401 头、PKCE、code 一次性与烧码、redirect 不匹配拒绝、
  绑定已有/新建 Agent、旧 Bearer 仍通、刷新轮换与重放整族吊销、revoke、
  保密客户端、scope 收窄、过期、停用/删除 Agent、审计脱敏、注册限速。
- `node --experimental-transform-types scripts/mcp-oauth-handshake.mjs`：通过。
  真 HTTP 服务 + 客户端：未授权 initialize/tools/list 401 → 元数据发现 → 注册 →
  授权页批准 → PKCE 换令牌 → initialize/tools/list（27 工具）/tools/call →
  刷新轮换 → revoke 后 401。
- 截图 `shots-add-d/`：1280 浅/暗、390 浅/暗、1280 浅色选中绑定已有，overflow=0。
- 回归：cloudmail 256/256、cred-reveal 15/15、vault-auth 71/71、agenda-p0c 105、
  cutover-panel 42、repo-storage 67、system-version 5、vault-2fa 40，全部通过。
  perm-vectors 2/213 不符为基线既有（工具数 61 vs 断言 60，基线 ae51687 同样失败，
  与本线无关）。

## 集成注意

- 迁移 0104 须在部署时 `wrangler d1 migrations apply`（部署不自动跑迁移）。
  0104 之前旧代码不读新表；新代码在迁移未应用时 OAuth 端点会 503/500，
  但旧 Bearer 与面板不受影响（deleteAgent 清理已做表不存在静默）。
- 行为变更：未授权 initialize/tools/list 从 200 变 401。只靠无令牌 tools/list
  探活的旧客户端会看到 401 挑战——这正是 MCP 标准发现流程；带旧令牌的连接器
  不受影响。
- 与 B 线（MCP 表单）同改 src/mcp.ts 附近区域的概率低：本线只动鉴权门与
  listTools/callTool 签名，B 线动表单/权限布局，合并冲突面小；C 线 0103 与
  本线 0104 编号已错开。
