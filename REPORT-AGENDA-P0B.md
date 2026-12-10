# REPORT-AGENDA-P0B — 日程与待办聚合网关 P0-B（Google / Microsoft）

- 分支：`task/agenda-p0b`（基底 main `07bffdf`，开工前核对一致；git 身份核对：`user.email = 92413270+chuyiyue@users.noreply.github.com`）
- 范围：方案 §14 P0-B——Google Calendar/Tasks、Outlook/To Do 适配器；OAuth 授权流程；账户与集合管理 API；同步（syncToken / delta / updatedMin、删除传播、分页）；令牌刷新
- 红线遵守：只做到本地提交加报告，**未推分支、未建 PR、未合 main、未部署**；未动旧表与现有功能行为；API/MCP 契约未改；**无新增依赖**；凭据只存 `enc1:` 密文或安全引用；出站重试全部带上限（沿用 P0-A 的 3 次上限 / Retry-After / 退避封顶）

## 交付清单

| 文件 | 内容 |
|---|---|
| `migrations/0080_agenda_oauth.sql` | `agenda_oauth_apps`（管理员登记的 client_id + enc1 密封的 client_secret + tenant）、`agenda_oauth_states`（state 哈希 + 会话绑定 + 密封 PKCE verifier，一次性）、`agenda_oauth_tokens`（enc1 密封 token JSON + 刷新租约 fencing 锁）。编号 0080（现有最大 0079，另有两个 0078 文件，未冲突） |
| `src/agenda/oauth.ts` | 公共 OAuth 模块：授权启动（state + PKCE S256）、回调（原子消费 state、会话绑定校验、换码、userinfo 取远端身份、密封存令牌）、`oauthFetch`（401 → 刷新 → 新 token 重试）、`refreshAccessToken`（并发互斥租约 + 轮换写）、应用登记读写（secret 只写不读） |
| `src/agenda/providers/google.ts` | Google 适配器：calendarList/tasklists 发现；Calendar events 用 **syncToken**（410 → `cursorLost`，引擎清游标安全重全量）；Tasks 用 **updatedMin + showDeleted** 增量（无 syncToken，按实际能力处理）；cancelled / deleted stub 删除传播；分页 pageToken |
| `src/agenda/providers/microsoft.ts` | Microsoft 适配器：Graph `/me/calendars`、`/me/todo/lists` 发现；events 与 todo tasks 走 **delta**（首轮全量、`@odata.deltaLink` 游标、`@odata.nextLink` 分页、`@removed` 删除传播）；IANA 时区墙钟换算（Intl 两次迭代） |
| `src/agenda/providers/common.ts` | 适配器共用：Graph dateTime 小数截断、时区换算、时间窗过滤 |
| `src/agenda/accounts.ts` | 账户/集合 CRUD（列表永不回显 `credential_ref`）、发现落盘（幂等、建同步状态）、同步健康状态、SSRF 可信域白名单读写（`agenda_meta`，默认不启用） |
| `src/agenda/agenda-http.ts` | 路由：`GET /api/agenda/providers`、`GET/POST /api/agenda/accounts`、`PATCH/DELETE /api/agenda/accounts/:id`、`POST /api/agenda/accounts/:id/authorize`、`POST /api/agenda/accounts/:id/sync`、`GET /api/agenda/collections`、`PATCH /api/agenda/collections/:id`、`GET /api/agenda/sync-status`、`GET/PUT /api/agenda/oauth-apps/:provider`、`GET/PUT /api/agenda/trusted-domains`；回调 `GET /api/agenda/oauth/:provider/callback` 在会话门之前单独处理（自行校验 state 绑定的管理员会话） |
| `src/agenda/http.ts` | 出站层加可选 `trustedDomains` 白名单参数（默认 null = 不启用，行为与 P0-A 完全一致），重定向逐跳适用 |
| `src/agenda/providers/ics.ts` | ICS 适配器读取白名单并透传（默认路径零行为变化） |
| `src/agenda/types.ts` / `sync.ts` | `ProviderContext` 加 `env`（引擎透传）；`SyncPage` 加 `cursorLost`；引擎在 `cursorLost` 时清空游标 |
| `src/index.ts` | 回调路由挂在会话门之前；其余 `/api/agenda/*` 挂在 `requireAdminUser` 之后并传入 admin（authorize 绑定会话），写操作过 `mutationGate` |
| `scripts/agenda-p0b-vectors.mjs` | P0-B 验收断言（node:sqlite 假 D1 + 注入 fetch，沿用 P0-A 形态），**92 项全过** |
| `scripts/agenda-p0a-vectors.mjs` | 仅一处断言随注册表扩展更新（`["ics"]` → `["google","ics","microsoft"]`），其余未动，**80 项全过** |

## 安全口径（方案 §10/§12）

- **OAuth 配置不打包进构建**：代码里没有任何真实 OAuth 凭据，端点为公开常量 URL；client_id/secret 由管理员事后通过 `PUT /api/agenda/oauth-apps/:provider` 登记，secret 只以 VAULT_KEY 的 `enc1:` AES-GCM 信封落库，任何接口不回显（`publicOAuthApp` 只返回 `secret_configured` 布尔）。测试脚本里的 `g-client-id`/`g-secret-value` 是假夹具字符串，不是真实凭据。
- **state 一次性 + 会话绑定**：state 只存 SHA-256 哈希；回调要求（a）行存在且 provider 匹配，（b）未使用未过期，（c）请求 cookie 会话哈希 == state 记录的发起会话且该会话仍是有效管理员，（d）`UPDATE ... WHERE used_at IS NULL` 原子消费、changes!=1 拒绝——防 CSRF、授权账户混淆、回放。断言覆盖重放/过期/已使用/会话不匹配/缺 cookie 全部拒绝。
- **PKCE S256**：verifier 只以 enc1 信封落库，授权 URL 只带 challenge；断言 challenge == S256(verifier)。
- **刷新并发互斥 + 轮换**：`agenda_oauth_tokens.refresh_lease_until/token` 充当 fencing 锁，没抢到锁的并发方有界轮询（≤5×200ms）后直接读新 token；刷新成功整体轮换写入（新 refresh_token 覆盖，缺省保留旧值），写入带锁 token 校验。断言：并发两路刷新只有一路真正请求令牌端点。
- **401/403/429**：沿用 P0-A 出站层——401 走一次 `onUnauthorized` 刷新钩子再用新 Bearer 重试，失败标记账户 `reauth`（提示重新授权）；403 直接 `forbidden`（权限不足）；429 尊重 Retry-After（封顶 20s），重试上限 3 次。全部有断言。
- **SSRF**：沿用 P0-A 域名 + 逐跳校验；新增管理员可配可信域白名单（`GET/PUT /api/agenda/trusted-domains`，存 `agenda_meta`，默认不启用/空数组即停用，逐跳适用，白名单条目只允许合法域名、不能是 IP）。已知局限与 P0-A 相同：Workers 无法在 fetch 前做 DNS 逐 IP 校验，生产出口在 Cloudflare 边缘。

## 同步语义修正（开发中发现并修复）

增量响应（syncToken / deltaLink / updatedMin 页）只含变更，不是完整快照——若按完整快照处理会把未变更事项误墓碑。因此适配器只在「无服务游标的首轮全量」且收尾页才置 `snapshotComplete=true`；引擎照旧只在完整快照成功后提交游标 + generation 缺失删除。Google 410 通过新增的 `cursorLost` 显式清空游标（`??` 不会兜住旧值），下一轮安全全量。以上均有断言（增量不误删、410 后缓存保留且重全量成功）。

## 验证结果

- `node scripts/check.mjs`：**通过**
- `node scripts/agenda-p0a-vectors.mjs`：**80 checks, 0 failures**（回归全绿）
- `node scripts/agenda-p0b-vectors.mjs`：**92 checks, 0 failures**。覆盖：OAuth 登记密文、授权启动（state/PKCE/URL）、回调成功 + 6 种拒绝、Google 全量/syncToken 增量/cancelled 删除传播/分页/410 重全量、Tasks updatedMin 增量 + 删除传播、Graph delta 全量 + deltaLink 增量 + @removed 删除、时区换算、401 刷新重试 + 轮换、invalid_grant→reauth、并发刷新互斥、403/429、账户集合管理语义、白名单、注册表。
- `npx wrangler deploy --dry-run`（wrangler 4.173.0，loop1 本未安装，npx 临时拉起）：**通过**——58 个静态资源，1140.75 KiB，绑定正常，dry-run 正常退出。注意：仅 dry-run，未做真实部署。
- `src/index.ts` 无法被 node strip-only 模式直接 import（某既有模块用了 parameter property）——**基线 main 同样失败**，非本次引入；wrangler/esbuild 打包不受影响（dry-run 已证明）。

## 真实账户 E2E 未做（如实说明）

**真实 Google/Microsoft 账户端到端验证未做**——按简报，等管理员在面板/API 配好真实 OAuth 凭据（`PUT /api/agenda/oauth-apps/:provider`）后补验。本轮验证全部基于假 D1 + 注入 fetch 的本地断言，没有编造任何真实账户验证结果。

## 不动与不破坏

- 旧表、旧 API、MCP 契约、既有页面全部未动；唯一改动的既有文件为 `src/index.ts`（路由挂载）、`src/agenda/{types,sync,http}.ts`、`src/agenda/providers/{registry,ics}.ts`（加法性扩展，P0-A 断言全部回归通过）。
- 面板 UI（数据源设置页）本阶段只留 API 入口，未做——P0-C 数据源设置页再接。
- 部署相关（推分支/PR/合 main/部署/D1 迁移落地）均未执行，按本线范围只到本地提交。

DONE-AGENDA-P0B
