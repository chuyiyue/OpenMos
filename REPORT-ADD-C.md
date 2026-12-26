# OpenMos 开发线 C 报告（验证码与仓库存储）

- 分支：`task/addendum-c-vault-repo`，基线 `ae51687`（含 bf6d542），worktree box3 `/data/workspace/openmos-add-c`
- 未合 main、未部署、未动生产数据。生产删除由集成部署时按本报告清单执行。
- 范围外未动：顶栏共用组件（A 线）、存储 UI、MCP 表单（B 线）。

## ① 验证码页切换条不见：查因与恢复

直达 `/vault/totp` 时切换条正常；真正丢条的路径是 SPA 离开再回来：验证码页点侧栏去记忆页，再点侧栏回保险库，主切换条从 DOM 消失，只剩隐藏的 guide subtabs，URL 回 `/vault` 但内容仍停在验证码状态。

根因在 shell 共用组件的缓存/提升竞态（`public/shell.js`，A 线范围，本线未改）：`stashCurrentPage()` 把顶栏 `.page-tabs` 送回缓存页锚点，`MutationObserver` 立刻又把页签提升回顶栏；换页后 `placePrimaryTabs()` 认为锚点已断开，删除顶栏页签；缓存页本身因此失去页签，回来时无可提升。给 A/集成的根治建议：stash 期间暂停 Observer，或恢复页签时标记不提升，或缓存恢复时确保页签节点仍在缓存页中。

C 线内恢复（`public/vault.js`）：

- 验证码页签下不再渲染空的 `.page-head-actions`，page-head 可被共用组件折叠，不再独占一行形成大空隙；
- 「数据源」按钮移到 Auth 验证码卡片标题行右侧，位置紧凑；
- `render()` 增加路径守卫：不在 `/vault` 或 `/vault/totp` 时不把保险库内容写进当前页，避免异步回调顶掉其他页面；
- 新增 `window.__openmosVaultSync`，监听 `popstate` 与 `openmos:page-show`，回到保险库或同页子路径切换时按 URL 同步页签并重画，切换条随 page-head 重新生成，再由现有 shell 共用组件提升到右上角（不自创顶栏）。

交互复测（mock API + playwright-core，1280）：直达、页签互点、密码管理器页点验证码链接、侧栏进入、离开到记忆页再回保险库，各步顶栏 `.topbar-tabs .page-tabs` 均存在（保险库/验证码/密码管理器），验证码页 page-head 已折叠（高度 0）。

## ② 遗留本地验证码整删（只留 Auth 拉取）

消费者盘点结论：面板前端、`/api/vault/totp*` API、reveal `kind=totp`、备份 board、分组计数是本地表消费者；MCP `vault_2fa_list/vault_2fa_get_code` 早已是 Auth 拉取（`src/vault-auth.ts`），不是本地表消费者；登录 TOTP（`src/totp.ts`）无关未动；权限旧键 `vault_totp_code → totp.read` 的迁移保留（权限兼容，不是本地功能）；`public/vault-totp.js` 现在是 Auth 验证码面板 + Auth 设置入口，文件名未改（避免与 A 线改 `vault.html`/`settings.html` 冲突），`settings.html` 仍引用它取 `openSettings`。

删除清单：

- 代码：删除 `src/vault-totp.ts`；`public/vault-totp.js` 删除遗留验证码区，Auth 卡片只走 `/api/vault/auth/code`，空状态用 `C.emptyState`；`src/vault-http.ts` 删除 `/api/vault/totp`、`/api/vault/totp/codes` 与 reveal `kind=totp`（reveal 改回 400）；`src/vault.ts` 删除 TOTP 分组计数、删组时 TOTP 置空、reveal TOTP 分支；本地新增/导入/编辑/删除入口随面板一并删除。
- 备份：`src/backup-schema.ts` 删除 `vault_totp` board，导出不再含 `vault/totp/*.json`；`src/backup-restore.ts` 对旧备份包里的 `vault/totp/*.json` 与 manifest `vault_totp` 计数跳过该板块、不整包拒绝，其余板块照常恢复。
- 表与迁移：迁移 `0101_drop_vault_totp.sql` 执行 `DROP TABLE IF EXISTS vault_totp`，索引 `idx_vault_totp_secret_hash`、`idx_vault_totp_group` 随表删除；`vault_access_log` 历史审计保留。
- 生产行数：本线无生产只读查询结果，不编造。部署清单：应用 0101 前先 `SELECT COUNT(*) FROM vault_totp` 记录行数，再应用迁移，全表删除，删后核对表不存在。

## ③ MCP 仓库存储回撤（只存 D1）

- 面板：`src/registry-http.ts` 删除 MCP 仓库读写分支，集合/详情/编辑/快照全走 D1；`public/settings.js` 仓库域列表移除 MCP，只剩 Skill/Soul/记忆；`src/overview-http.ts` MCP 计数只数 D1。
- MCP 工具面：`src/mcp.ts` 的 `mcp_search/list/get/create/update/delete` 全部走 D1，删除整个 MCP 仓库域函数段，`repoWriteTool` 正则移除 `mcp_(create|update|delete)`。
- 仓库域：`src/repo-storage.ts` 从 `REPO_DOMAINS`、路径映射、encode/decode、cutover 别名中移除 MCP，`decodeEntity("mcp", …)` 返回 `null`，cutover 残留 `mcp/mcp_servers/mcp_endpoints` 标记在读路径被过滤；`cutoverDomains` 同时修复对象形态存法（原实现对象形态返回空数组）。
- 迁移：`0103_mcp_repo_rollback.sql` 删除 `repo_shadow_index` 中 `domain='mcp'` 行（B 线已占用 0102，故本线用 0103；集成时若再冲突按序重排并更新本报告）。

现有仓库 MCP 数据迁回 D1（不丢、幂等）：

- `restoreMcpFromRepo` 读仓库树 `mcp/*.json`，只迁公开字段白名单 `id/name/title/description/endpoint_url/transport/tags_json/category/summary/group_id/auth_type`（另保留文件里若有的 `created_at/updated_at`）；`transport` 只接受 `http/sse/stdio`、`auth_type` 只接受 `none/bearer/oauth`，非法值回落默认；`tags_json` 接受字符串或 `tags` 数组。
- `INSERT OR IGNORE` 按 `id/name` 去重，不覆盖已有 D1 行，重复执行幂等；坏文件记入 `errors` 不整批失败；返回 `{found, restored, skipped, errors}`；同时删 shadow 行、摘除 cutover 残留标记（数组与对象两种存法）、写审计 `restore_mcp`。
- 触发：`POST /api/repo-storage/restore-mcp` 手动触发；`dailyRepoCheck` 发现仓库 ready 且 cutover 残留 MCP 时自动迁回一次，失败只记审计、下次检查再试（无重试风暴）。
- 注意：仓库白名单本来就不含 `config_json/launch_config_json`，密钥与运行态一直在 D1，迁回不会丢 D1 现值；仓库独有条目迁回后这两列为空，需在面板补配。仓库里的 `mcp/*.json` 文件代码不删，部署核对 `found/restored/skipped/errors` 与 D1 `mcp_servers` 计数确认后再由协调员决定是否手工清理。

## ④ 记忆/Soul/Skill 仓库 + D1 双存

核心在 `src/repo-storage.ts`：

- D1 镜像：读仓库后把行镜像回 D1（memory→`memories`，soul→`souls`+`soul_versions` 确定性 id 幂等 upsert，skill→`skills`），upsert 带 `updated_at` 守卫防旧行覆盖新行；列表按 `updated_at` last-write-wins 合并仓库与 D1，D1 独有行一并返回，记忆墓碑/失效/过期行较新时不被仓库旧文件复活；缓存命中不重复镜像。
- 写路径：`repoWrite` 先落 D1 镜像再同步仓库；仓库未 ready、只读、含机密被 secret scan 拦截、网络失败一律降级返回 `"d1-only"` 并记审计，不再抛错打断功能——机密内容因此只存 D1，符合「非机密同步仓库」。`repoDelete` 同理先删 D1 镜像再删仓库文件写 trash 墓碑，失败降级。
- 读路径降级：cutover 开但仓库不可用时 `repoListEntities` 返回 `null`、`repoGetEntity` 返回 `undefined`，调用方回落 D1，不再抛 `repository_not_installed`。`repoWriteGate` 改为恒放行，降级在 repo-storage 内部完成。
- 报错功能修复：Soul 版本操作删除 `SOUL_VERSION_UNSUPPORTED` 与 6 处 409 守卫，版本列表回 D1 真实历史，写操作先镜像再走 D1 老路、成功后 `syncDomainToRepo`；记忆 ingest/提案批准/批量补标签/合并标签删除 4 处 `repository_mode_unsupported`，同法走 D1 并同步仓库；全仓已无 `repository_mode_unsupported`。
- 对账：`dailyRepoCheck` 每日对 cutover 开的 memory/soul/skill 先镜像合并、再 `syncDomainToRepo` prune 同步（普通导出默认不 prune，不清仓库直改内容），失败只记审计。
- 已知限制：Soul/Skill 在仓库不可用期间被硬删，仓库恢复后每日对账先镜像可能把仓库行带回 D1（复活）；记忆因墓碑合并可避免。

## 验证

- `node scripts/check.mjs`：通过。
- 向量（`node --experimental-transform-types`）：
  - repo-storage-vectors：70 passed, 0 failed（新增回归：MCP 迁回幂等/不覆盖/坏文件/cutover 标记摘除、仓库未就绪写删降级 `d1-only`、D1 独有行合并排序）
  - cutover-panel-vectors：40 passed, 0 failed
  - vault-auth-vectors：72/72（新增：本地路由整删、reveal totp 400、0101 后表不存在）
  - vault-2fa-vectors：19 条全过（权限矩阵 + Auth 登记 + 本地模块已删）
  - backup-restore-vectors：33 passed, 0 failed（新增：导出无 vault_totp、旧包跳过）
  - backup-dryrun：自查通过
  - vault-guide 47、password-managers 42、cloudmail 255、system-services 2、memory 37/37、cred-reveal 15、cred-reveal2 10、totp 32：全过
- 基线既有失败（ae51687 同样失败，非本线引入）：perm-vectors 工具数 61≠60 两条、agenda-p1-vectors 数据源文案一条、repo-storage-ui-vectors 8 passed/15 failed。

## 截图

`shots-add-c/`：`vault-totp-1280-light.png`、`vault-totp-1280-dark.png`、`vault-totp-390-light.png`、`vault-totp-390-dark.png`（mock Auth 6 条）。切换条在右上角（390 为标题行右侧），「数据源」在 Auth 卡片标题行右侧，无大空隙、无遗留验证码区、无横向溢出。

## 部署清单（集成执行）

1. 合入后先 `SELECT COUNT(*) FROM vault_totp` 记录行数，再应用迁移 0101（删表）与 0103（清 shadow）。
2. 部署后调用 `POST /api/repo-storage/restore-mcp` 或等每日检查自动迁回，核对返回计数与 D1 `mcp_servers`，仓库独有条目补配 `config_json/launch_config_json`，确认后再决定是否手工清理仓库 `mcp/*.json`。
3. shell 共用组件 stash/Observer 竞态根治归 A/集成（见 ①），本线 vault.js 重画只是恢复手段。
