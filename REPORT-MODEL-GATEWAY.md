# REPORT-MODEL-GATEWAY（第二阶段：模型网关改版）

日期：2026-12-23 / 分支 `task/model-gateway-revamp` / 基底 `origin/main @ 0569293`
交接起点：`2ac600f`（Codex 额度耗尽的 WIP）

纪律口径：只推到 GitHub 分支，**未合 main、未部署**；无新增依赖（仓库仍无 `package.json`、无 `node_modules`，走查复用机器既有的 `playwright-core` 1.66.0 与 `/usr/bin/chromium`，wrangler 由 `npx` 临时拉起（4.173.0），均在 `/tmp` 下，未进仓库）；`node_modules` 符号链接未建、未 `git add -A`（逐文件显式 add）；未访问生产数据——本地走查用的是独立 worktree + 独立本地 D1，用量接口的对外请求只打到 tokens.ci 的公开只读接口，截图时用 `page.route` 换成固定样例，仓库里没有任何真实用量数字。

---

## 1. 对 WIP `2ac600f` 的审查

### 1.1 判定为正确、予以保留的部分

| 内容 | 结论 |
| --- | --- |
| `migrations/0089_model_gateway.sql` 删除 `gateways.proto` / `gateways.models` / `gateways.tail` | 正确。三列是「模型路由」的全部落库形态（协议、模型清单、密钥后四位）。本地 D1 应用 0089 后建表成功 |
| 全部 `*_tail` 列与计算删除 | 正确，且 `has_*` 存在位替代（`machines.has_ssh_secret` / `has_api_token`）是必要配套，不是顺手改 |
| `mcp.ts` 网关工具去掉 `proto` / `models` 入参、说明改口径 | 正确 |
| `vault.js` 网关卡片只留端点 | 正确 |
| `src/gateway-usage.ts` 的服务端拉取骨架（4 秒超时、256 KB 上限、60 秒缓存、429 尊重 `Retry-After`、stale 降级） | 方向正确，但有三个会导致「永远为空」的缺陷，见 1.2 |

### 1.2 WIP 里的缺陷（本次修掉）

1. **`redirect: "error"` 在 workerd 上直接抛错**。`2ac600f` 的 `refresh()` 里写 `redirect: "error"`，workerd 要求 `fetch_redirect_error` 兼容标志才认这个值，否则 `fetch` 立刻抛 `TypeError: Invalid redirect value`，被 `catch` 吞成「拉不到」。表现就是用量接口永远 `data: null`、页面永远空态，而代码看起来是好的。已改为项目既有口径 `redirect: "manual"`（`src/github.ts`、`src/agenda/http.ts` 都这么写），并在解析前显式把 3xx / `opaqueredirect` 判为失败。**这条是本地实测发现，不是靠读代码发现的**：先看接口 6 ms 返回空，加临时日志拿到错误原文才定位。
2. **`src/misub.ts` 删了 `config:` 但留下孤立字段**。`fetchMisubLists` 的返回对象被删掉 `config: {...}` 一行，却留下同一行的 `base_url`，成了不依赖任何东西的死字段，而 `MisubSnapshot.config` 仍是必填类型。已恢复 `config` 一行，`base_url` 归位。
3. **`scripts/cred-reveal2-vectors.mjs` 的 webdav 插入列序对不上**。WIP 改 SQL 时只改了 github 那条的实参，webdav 那条仍按旧列序多传一个值，脚本在 `ERR_SQLITE_ERROR: column index out of range` 处崩掉（`2ac600f` 上 `node scripts/cred-reveal2-vectors.mjs` 直接异常退出）。已按新列序修正，10 条全过。
4. **`src/vault.ts` `entryPublic` 里 `has_password` 重复声明**。既有遗留，wrangler dev 编译时给 `duplicate-object-key` 警告。属于「明确不用的重复」清理，删掉后者。
5. **`vault_get_gateway` 的说明被改成「只回公开字段」，实现却仍回密钥**。要么改说明、要么改实现；简报没要求收回 Agent 取密钥的通道，因此恢复原始说明（密钥明文 + 先写访问记录），实现保持 `revealSecret` 路径。

### 1.3 WIP 完全未做的部分（本次补上）

- 简报 §4「密钥全量展示在设置面板」：WIP 把密钥留在网关编辑弹窗里，设置页没有对应分区。
- 简报 §2 的账号名可配置、周期联动、失败降级的行为向量。
- 简报 §5 的数据列盘点清单。
- 简报「设计与验证」要求的截图（改前/改后 × 桌面/移动 × 浅色/暗色）、向量、`check.mjs`、本报告。

---

## 2. 逐条交付

### 2.1 删除模型路由功能

「模型路由」在本仓库的全部形态就是 `gateways` 表上的三列与它们的界面：

| 位置 | 处理 |
| --- | --- |
| `gateways.proto`（协议）、`gateways.models`（手填模型清单） | 迁移 0089 `DROP COLUMN` |
| `gateways.tail`（密钥后四位） | 迁移 0089 `DROP COLUMN` |
| `src/vault.ts` `GatewayRow` / `gatewayPublic()` | 字段与公开视图已无 proto/models/tail |
| `src/mcp.ts` `vault_create_gateway` / `vault_update_gateway` 入参 | 去掉 `proto`、`models` |
| `public/vault.js` `gatewayFields()` 与 `wireProtoField()` | 协议芯片选择器、手填模型整段删除（WIP 已完成） |
| `public/gateway.html` | 只是 `location.replace("/vault.html#gateway")` 的跳转桩，没有路由功能可删，保留 |

删完 grep 确认：`src/` 与 `public/` 里再无 `proto` / `models` 的网关语义引用（仅剩 `mcp.ts` 的 JSON-RPC `protocolVersion`、`auth.ts` 的 `x-forwarded-proto`，与模型路由无关）。

### 2.2 模型用量改从 tokens.ci 获取

`src/gateway-usage.ts`（服务端拉取）+ 保险库「模型网关」页签的「模型用量」区块（`public/vault.js`）。

- 接口：`GET /api/vault/gateway-usage?period=all|week|month`，**在管理员会话门之后**（`src/index.ts` 先把未登录挡 401，实测未登录 401）。浏览器不直连 tokens.ci。
- 账号名可配置：Worker 变量 **`TOKENS_CI_USER`**，缺省 `chuyiyue`；值必须是 `[A-Za-z0-9][A-Za-z0-9._-]{0,63}`，非法值回退默认（不会拼进 URL）。与 `ADMIN_USERNAME` 同一写法，面板之外不需要改代码。
- 周期联动：`all` 打用户基础路径，`week` / `month` 打 `/stats?period=…`；`/daily?period=…` 跟随同一周期；模型榜固定 `/models`（该接口本身只有 all 口径）。页面上「每日用量 · X」「按模型 · X」的标题取服务端回显的 `period`，不再写死「近 30 天」。
- 缓存与并发：按 URL 缓存 60 秒；同 URL 的并发请求共用同一个 `pending`；缓存表上限 24 条（周期只有 3 种 × 3 节，留余量）。
- 失败降级：拿到过数据 → 返回上次数据并标 `stale: true`，页面显示「当前无法获取，显示上次数据」；从没拿到 → `data: null`，页面给空态。**任何情况都不编造数字**：脏值（非数字、负数、缺字段）与超大响应一律当失败。
- 出站纪律：单次 4 秒 `AbortSignal.timeout`、响应上限 256 KB（先看 `content-length`，再按实读字节封顶）、不跟随重定向（3xx / `opaqueredirect` 判失败）、失败不循环重试（只有缓存过期后的下一次面板请求会再拉一次）、429 尊重 `Retry-After` 并推迟缓存过期时间。

实测：本地 dev server 打真实接口，`period=all` 返回全量 `stats`+`daily`+`models`，`period=week` 返回周口径（`dateRange` 2026-12-16 ~ 2026-12-22），非法 `period` 返回 400 且零出站。

### 2.3 网关只记录端点和密钥

渠道卡片的 `facts` 只有「端点」一项，标题是名称，另有状态点；列表与卡片的公开视图是 `id / name / base_url / status / group_id / has_key / created_at / updated_at`——不含密钥，也不含后四位。走查断言：卡片文本不含 `sk-live-`、不含 `7890|4321`。

### 2.4 密钥全量展示在设置面板

新增设置页分区 **「模型网关密钥」**（`public/settings.html` + `public/settings.js`，位于「同步与备份」与「系统信息」之间，左侧锚点导航同步）：

- 每个网关一张叶子卡片：名称、状态点、端点、**完整密钥明文**（`.copy-line` 等宽块）+ **「复制密钥」按钮**。
- 复制有可见反馈：按钮文案变「已复制 ✓」1.5 秒并弹「已复制」吐司（走 `common.js` 既有 `data-copy` 体系），实测剪贴板拿到的就是完整密钥。
- 只在管理员已登录的设置面板内出现：取明文走 `POST /api/vault/reveal`，接口未登录实测 401；列表与网关卡片完全不出现密钥。
- 读取失败显示「读取失败」+「重试」按钮，不静默留空。
- 网关页签的管理弹窗**不再展示密钥**，只保留「替换密钥」输入与一句指向设置页的说明。

### 2.5 数据列清理合并盘点

逐项确认「代码里已无引用」后由迁移 0089 删除：

| 表.列 | 原用途 | 不用的证据 |
| --- | --- | --- |
| `gateways.proto` | 模型路由：协议 | 路由功能整段删除；`GatewayRow` 无此字段，MCP 入参已去掉 |
| `gateways.models` | 模型路由：手填模型清单 | 同上 |
| `gateways.tail` | 密钥后四位展示 | 卡片只留端点；`gatewayPublic()` 只有 `has_key` |
| `vault_entries.tail` | 密码后四位展示 | `entryPublic()` 只有 `has_password`；密码在管理弹窗全量明文 |
| `machines.ssh_tail` | SSH 凭据后四位 | 由 `has_ssh_secret` 替代（`machines.ts:146`） |
| `machines.api_token_tail` | 边缘 API 令牌后四位 | 由 `has_api_token` 替代（`machines.ts:158`） |
| `provider_connections.config_tail` | 服务商凭据后四位 | `PublicConnection` 无此字段；凭据只经 reveal 取全量 |
| `backup_targets.token_tail` | GitHub 令牌后四位 | 公开视图无此字段；设置页经 reveal 预填明文 |
| `backup_targets.password_tail` | WebDAV 密码后四位 | 同上 |

删除后 `grep -rn "_tail\|tailOf" src public scripts` 只剩两条**断言该字段不存在**的测试代码（`"config_tail" in row` / `"token_tail" in gh`）与 `soul.ts` 里同名但无关的局部变量 `tail`（diff 行遍历游标）。`scripts/misub-sweep-vectors.mjs`、`scripts/cred-reveal-vectors.mjs` 里两个还在造 `token_tail` 的 fixture 已同步清掉。

### 2.6 同类密钥口径统一（简报补充口径）

- `src/oauth.ts` 的 `tailOf()` 会把 OAuth 访问令牌的末四位写进 `oauth_audit.detail`。该表目前没有任何面板/接口读取（`grep oauth_audit` 只有写入点），但正是「后四位」这类展示口径，已改为不写令牌片段（`"access token 已签发"` / `"… token 已撤销"`），`tailOf()` 删除。
- `docs/UI_ARCHITECTURE.md` 里「末四位」「`•••• 91f2`」「复制末四位」「`maskTail`」等旧口径整段重写为「加密存储、解密全量明文、一键复制、每次 reveal 写访问记录」，并修正 §4.8/4.9/4.10 与接口表里与现状不符的段落。

全项目复查：`src/`、`public/`、`docs/`、`DESIGN.md`、`README.md` 已无「末四位 / 打码 / `•••• xxxx`」的活口径。

---

## 3. 设计与验证

### 3.1 设计遵循

新分区不是自创形态：沿用设置页既有外壳（`section.settings-section.panel` + `h2` + `.settings-section-content`，左侧 `.settings-nav` 锚点），叶子卡片用 `C.record()`（图标 + 名称 + 状态点 + `.card-meta` 定义列表），密钥值用 `C.copyLine()`（`.copy-line` 等宽块 + `.copy-btn`），风险提示用 `C.credentialNotice()`（`.callout.info`，一次性、可 ×），空态用 `C.emptyState()`。全程只引用 `css/tokens.css` 的变量，没有新增 hex、没有新增 CSS 规则。

### 3.2 向量与回归（0 失败）

新增 `scripts/gateway-usage-vectors.mjs`：**49 条**，覆盖三节解析、周期映射（含 daily 跟随）、缓存 60 秒复用与并发合流、从没拿到 vs 拿到后失败两种降级、脏值/缺字段/负数/超大响应/3xx/`opaqueredirect` 全部当失败、`TOKENS_CI_USER` 生效与非法回退、非法 `period` 400、非 GET 405、网关公开视图键集合不含任何 tail 字段。

全量回归（工作树当前状态，逐个执行）：

```
scripts/agenda-dida365-vectors.mjs   ok
scripts/agenda-p0a-vectors.mjs       ok（80 checks）
scripts/agenda-p0b-vectors.mjs       ok（92 checks）
scripts/agenda-p0c-vectors.mjs       ok（105 checks）
scripts/agenda-p0d-vectors.mjs       ok（63 checks）
scripts/agenda-p1-vectors.mjs        ok（68 checks）
scripts/agenda-p2-vectors.mjs        ok
scripts/cloudmail-vectors.mjs        ok（260 checks）
scripts/cred-reveal2-vectors.mjs     ok（10）/ 改前在此崩（见 1.2-3）
scripts/cred-reveal-vectors.mjs      ok（15 checks）
scripts/gateway-usage-vectors.mjs    ok（49 checks，新增）
scripts/memory-vectors.mjs           ok（37 checks）
scripts/misub-sweep-vectors.mjs      ok（18 checks）
scripts/misub-vectors.mjs            ok（9 checks）
scripts/oauth-vectors.mjs            ok（33 checks）
scripts/p2-vectors.mjs               ok
scripts/perm-vectors.mjs             ok（220 checks）
scripts/totp-vectors.mjs             ok（32 checks）
scripts/vault-2fa-vectors.mjs        ok（40 checks）
scripts/vault-email-vectors.mjs      ok（9 checks）
scripts/vault-guide-vectors.mjs      ok
scripts/check.mjs                    check passed
scripts/backup-dryrun.mjs            自查通过（机密全为 enc1: 密文）
scripts/memory-p1-verify.mjs         ok
scripts/agenda-p0d-backup.mjs        PASS（19 表 / 逐表哈希一致）
=== 25 ok, 0 failed ===
```

`node scripts/check.mjs` 单独复核：CSS 括号配平、暗色两份声明一致、`public/*.js` 全部可解析 → `check passed`。

### 3.3 本地走查与截图

`scripts/model-gateway-walkthrough.mjs`（改后）与 `scripts/model-gateway-before-shots.mjs`（改前）：

- 本地 `wrangler dev --local` + 独立本地 D1（应用 0001–0089），独立临时配置（去掉了 routes / ai / vectorize，`--persist-to` 指到 `/tmp`），没有 `--remote`，没碰生产。
- 改前在 `origin/main @ 0569293` 的独立 worktree 上跑（`/tmp/gw-before-wt`，用完已 `git worktree remove`）。
- 两端各跑桌面 1440×900 与移动 390×844，浅色与暗色各一遍。
- **改后 60 项检查，0 失败**：卡片有数据、卡片不含明文与后四位、卡片显示端点、用量区块在、弹窗无「当前密钥」与明文、弹窗指向设置页、设置分区标题/全量明文/无 `••••` 截断、每个网关有复制按钮、复制反馈「已复制」、剪贴板拿到完整密钥、无脚本异常、无预期外失败响应。
- 页面自身既有的 4xx（登录页 `/api/auth/me` 401、`probeUnconfigured` 的 `/api/auth/login` 400）不计入本改版问题，脚本显式列出观察到的条目以便核对。
- 改前记录的基线事实：网关卡片无用量区块、弹窗里**直接显示密钥明文**、设置页无「模型网关密钥」分区。

截图（`acceptance-shots-model-gateway/`）：

| 改前 `before/`（12 张） | 改后 `after/`（16 张） |
| --- | --- |
| `desktop-light-gateway` / `-gateway-dialog` / `-settings` | `desktop-light-gateway` / `-gateway-dialog` / `-settings-keys` / `-settings-copied` |
| `desktop-dark-…`（同上 3 张） | `desktop-dark-…`（同上 4 张） |
| `mobile-light-…`（同上 3 张） | `mobile-light-…`（同上 4 张） |
| `mobile-dark-…`（同上 3 张） | `mobile-dark-…`（同上 4 张） |

改后比改前多出的 4 张是「复制反馈」一帧。用量数字用 `page.route` 注入固定样例，仓库里没有真实用量。

---

## 4. 取舍与未做

- **`TOKENS_CI_USER` 用 Worker 变量、不走 `wrangler.jsonc` 的 `vars`**：`wrangler.jsonc` 属于部署面，本次不部署，因此只在 `src/env.ts` 声明类型、代码里读，部署时由协调员在 Worker 上设变量（不设则用缺省 `chuyiyue`）。
- **`/models` 只有 all 口径**：tokens.ci 该接口不接受 period，页面标题因此也写「全部」。这是上游限制，不是省事。
- **未给用量区块加手动刷新按钮**：60 秒缓存 + 切周期即拉，再加按钮会和「安静页面」的设计口径打架；如需要可后续单独加。
- **`gateway.html` 保留为跳转桩**：它没有路由功能，删除会让旧书签 404；DESIGN.md 也把 7 个跳转桩列为「不改」。
- **没有 TypeScript 编译器可跑**（仓库无 `package.json`，机器上也没有 `tsc`），因此类型正确性靠 wrangler 编译（dev server 启动零警告零报错）+ 25 个脚本走 node 类型剥离真实加载 `src/index.ts` 来保证。这一点与仓库既有做法一致，但确实不等于完整 `tsc --noEmit`。

## 5. 复现命令

```bash
node scripts/check.mjs
node scripts/gateway-usage-vectors.mjs
node scripts/cred-reveal-vectors.mjs
node scripts/cred-reveal2-vectors.mjs
# 走查（需先起本地 dev server，见脚本头注释）
node scripts/model-gateway-walkthrough.mjs after
```
