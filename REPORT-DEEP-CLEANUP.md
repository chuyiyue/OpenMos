# REPORT-DEEP-CLEANUP（已下线功能深度清理）

分支：`task/deep-cleanup-offline`（基线 `origin/main @ a2251d8`）
范围：盘点所有已下线 / 已删除功能的残留并铲除——死代码、过度封装、无用中间层、死路由、死表死列、死导出、一次性脚本、过时注释与文档引用。
口径：零回归做减法；每一类都问一遍「删掉它系统会坏吗」；安全逻辑不以简化为名削弱；现行功能行为零变化；用户文案简洁不暴露内部术语；对齐仓库根 `DESIGN.md`。

清单：`CLEANUP-INVENTORY.md`（仓库根）。

---

## 1. 清单条数与产出

| 项 | 数 |
| --- | --- |
| 清单条目 | 63 |
| 其中「删」 | 21 |
| 其中「改」（文案 / 注释 / 跳转目标 / 测试夹具） | 14 |
| 其中「待删」（只写迁移，协调员部署时执行） | 4（涉及 5 张表） |
| 其中「保留」（拿不准或行为依赖，不猜删） | 16 |
| 其中「已清净」（核查时确认现行代码无残留） | 5 |

净删行数（本次提交相对 `a2251d8`）：

```
全部文件：added=444  deleted=1275  net=-831
去掉本次新增的两份 Markdown：added=67   deleted=1275  net=-1208
```

代码与文档的净删行数是 **−1208 行**；两份 Markdown 本身是交付物（清单 + 本报告），合计 +377 行。

删掉的文件 5 个，全部是一次性脚本（合计 726 行）：

- `scripts/model-gateway-before-shots.mjs`（90）
- `scripts/model-gateway-walkthrough.mjs`（222）
- `scripts/agenda-p1-walkthrough.mjs`（102）
- `scripts/agenda-p2-walkthrough.mjs`（87）
- `scripts/agenda-dida365-walkthrough.mjs`（225）

新增文件 2 个：`migrations/0090_deep_cleanup_offline.sql`（18 行）、`CLEANUP-INVENTORY.md`（清单本身）。

---

## 2. 删了什么（按已下线功能归类）

### 2.1 MiSub 旧单连接配置层（`src/misub.ts`、`src/misub-http.ts`，−304 行）

单连接时代的整层中间层，多连接（`misub_connections`）上线后已无调用方：

- `LEGACY_CONFIG_KEY`、`LegacyStoredConfig`、`readLegacyConfig`、`deleteLegacyConfig`、`migrateLegacyIfNeeded`——`schema_meta.misub_config` → 多连接的迁移窗口早已过期；
- `MisubConfig`、`readMisubConfig`、`saveMisubConfig`、`setMisubRefreshEnabled`、`clearMisubConfig`；
- `PUT/PATCH/DELETE /api/misub/config` 路由与 `configRoute` 函数；
- `MisubSnapshot.config` 字段（响应里同一份信息已由 `connections` / `active_id` 表达）。

`GET /api/misub` 快照的判定从「有没有旧配置行」改成「`listMisubConnections` 返回的连接数为 0」。**响应字段一个没少**：`ok`、`configured`、`config`、`connections`、`active_id`、`vault_key_state`、`sync`、快照数据、`fetched_at` 全部保持，只是 `config` 现在恒为 `null`——它本来就是旧形状的镜像，页面按 `connections` 渲染。

验证：`node scripts/misub-vectors.mjs` → `9 passed, 0 failed`；`node scripts/misub-sweep-vectors.mjs` → `18 passed, 0 failed`。

### 2.2 死前端：居中浮动操作菜单（`public/common.js`、`public/css/components.css`，−151 行）

`openActionMenu` 是「每个条目管理操作」的居中弹层，各页早已统一用 `C.openMenu`，`C.openActionMenu` 全仓零调用。删掉函数、`currentActionMenu` 游标、导出行，以及 `dialog.action-menu*` 整段样式（含滚动条规则里的 `.action-menu-card` 选择器）。

验证：`node scripts/check.mjs` → `check passed`（CSS/JS 语法守卫）。

### 2.3 死导出（6 个，逐个 `grep -rn` 确认 `src/` + `scripts/` + `public/` 三处零引用）

| 文件 | 符号 |
| --- | --- |
| `src/memory-vector.ts` | `VECTOR_DIMENSIONS` |
| `src/backup.ts` | `TARGET_IDS` |
| `src/agenda/items.ts` | `localDayStart`（顺带删掉随之未用的 `localToUtc` 导入） |
| `src/agenda/credentials.ts` | `isSealedCredential` |
| `src/agenda/oauth.ts` | `countPendingOAuthStates` |
| `src/agenda/notify.ts` | `channelExists` |

这 6 个都是「看起来像是给后来人准备的公共 API」，实际没有任何调用方；内部逻辑各自有现成路径（`sealedPrefix` 判等、`cleanExpiredOAuthStates`、`listNotifyChannels`）。

验证：`node scripts/memory-vectors.mjs` → `37/37 checks passed`；全量回归见 §5。

### 2.4 旧权限域残留：前端旧数组分支 + 死三元组表（`public/common.js`，−39 行）

- `normalizePerms` 的 `Array.isArray(input)` 分支（`registry` 展开成 mcp/skills/api、`soul_write_any` 折进 `advanced.soul_other.write`）——服务端 `parsePermissions` 输出的永远是对象，面板拿不到数组；
- `PERM_DOMAINS` 旧三元组表（含已取消的 `soul_write_any` 域）与它的导出 `C.permDomains`——全仓零调用。

旧布尔高级开关的迁移（`advanced.soul_write_any` → `soul_other.write`、`advanced.vault_totp_code` → `totp.read`）**保留**：那是读对象里的旧字段名，不是数组形态。

验证：`node scripts/check.mjs` → `check passed`；`node scripts/perm-vectors.mjs` → `220 条检查` 全过（含「旧布尔高级迁移」项）。

### 2.5 一次性走查 / 截图脚本（5 个文件，删除）

模型网关改版的「改前/改后」截图脚本（依赖 `/tmp/gw-before-wt` worktree 与 `/tmp/pw/node_modules/playwright-core`）、Agenda P1/P2 与嘀嗒清单的走查脚本（依赖 `/data/work-rin-loop1/node_modules/playwright-core`，本机不存在，且引了仓库里没有的 `wrangler.dida365.local.jsonc`）。这些脚本只在对应改版当次跑过，产物已入库，改版已合入，重跑只会产出过期截图。

对应改版的验收报告（`REPORT-MODEL-GATEWAY.md`、`REPORT-AGENDA-P1.md` 等）**不改**：它们是当时的事实记录。

### 2.6 死表（迁移 `0090`，待协调员部署时执行）

| 表 | 原属功能 | 判定 |
| --- | --- | --- |
| `proxy_nodes` | 旧代理节点解析（`0029`） | 已被 MiSub 快照取代，`src/ public/ scripts/` 零读写 |
| `proxy_subscriptions` | 旧机场订阅（`0029`） | 同上 |
| `misub_subscription_nodes` | MiSub 订阅明细（`0078`） | 现行只同步连接级快照 `misub_snapshots` |
| `caldav_devices` | 二期 CalDAV 设备密码预留（`0006`） | 从未写入；CalDAV 最终由 `agenda` 的客户端适配器实现 |
| `oauth_connections` | OAuth 连接模型 | 已被 `oauth_apps` 取代，零读写 |

迁移文件 `migrations/0090_deep_cleanup_offline.sql` 只有 5 条 `DROP TABLE IF EXISTS`，**不动任何现行数据**。部署前按清单里的 `SELECT COUNT(*)` 由协调员自行盘点；本次没有连生产 D1。

**明确的删除边界**：审计事实源（`vault_access_log`、`cloudmail_audit`、`user_ops`）与授权数据（`agents`、`oauth_apps`、`cloudmail_grants`）一行不动。

### 2.7 过时文案与文档引用

用户可见 / 对外文档的口径修正，改的都是「写了已经不存在的东西」：

- `README.md`：删掉 MCP 工具表里 9 个不存在的 `proxy_*` 工具行；权限矩阵里删「代理」、补上实际存在的「日程与待办」「外部连接」；「模型网关（多协议密钥）」改成「模型网关（端点与密钥，可一键复制）」；定时任务段补上「日程与待办同步及提醒」；补一行现行 `agenda_*` 只读工具表；云计算资源段标题「代理」改「订阅管理」（行为描述一字未动）。
- `docs/UI_ARCHITECTURE.md`：删「业务名单、状态和密钥尾号仍是写死的占位」「`mock` 注释」这类早已不成立的描述；删两处不存在的「待批准」空态；明文凭据清单删「邮箱密钥」；页面清单、模块表、§4.7 的 `tasks-calendar.*` 换成现行 `agenda.html` / `agenda.js`；整节替换「日历板块设计预留（占位，未实现）」为现行「日历与日程聚合」。
- `DESIGN.md`：页面清单行的 `tasks-calendar` → `agenda`；保险库页签删「邮箱」；云计算资源页签删「代理」；`tasks-calendar.js` 的样式条目改指真实存在的 `agenda/calendar.js`、`agenda/todos.js`；删掉已不存在的 `public/tasks-calendar.js` 遗漏清单行。
- `src/soul.ts`：两处注释把 Soul 的「待审批草稿」误写成通用审批流程（`waits for approval`），改成 `pending draft`。
- `public/calendar.html` → `/agenda.html#calendar`；`public/tasks.html` → `/agenda.html#todos`（原来两级跳转，且原桩落到默认「概览」页签而不是待办）。

### 2.8 测试夹具与断言同步

- `scripts/cloudmail-vectors.mjs`：删掉往已删除的 `cloudmail_approvals` / `cloudmail_addresses` / `cloudmail_audit.approval_id` 写旧审批数据的夹具；「旧审批与地址表已删除」「旧审批字段已删除」「工具列表无审批状态工具」这些**断言保留**，它们验证的是迁移 0087 的效果，仍然为真且有意义。
- 同一个脚本里旧数组权限夹具 `'["api","external"]'` 换成「只有 `vault` 域」的对象夹具，断言口径不变（无 `external` 授权 → `tool_denied`）。这样夹具不再依赖被测代码的历史兼容路径。

---

## 3. 删的表与列

只删表，不删列（现行表的列删除已在 `0087`–`0089` 完成，本次没有新增列删除）：

| 表 | 迁移 |
| --- | --- |
| `proxy_nodes` | `0090` |
| `proxy_subscriptions` | `0090` |
| `misub_subscription_nodes` | `0090` |
| `caldav_devices` | `0090` |
| `oauth_connections` | `0090` |

迁移验证方式：把 `0001`–`0090` 全部迁移在 `node:sqlite` 内存库里按序执行，79 张表、0 次失败，5 张目标表全部消失。**没有连接生产 D1。**

---

## 4. 保留未删项及理由（拿不准的一律保留）

| # | 项 | 为什么不删 |
| --- | --- | --- |
| 1 | `src/permissions.ts` `parsePermissions` 的数组分支 + `applyLegacyArray` + `LEGACY_REGISTRY_EXPANSION` | **读库兼容**。`agents.permissions` 里若还有旧数组行（例如长期没打开过的 Agent），删掉这条分支会让该 Agent 的权限整体归零——这是**削弱安全边界**，不是清理死代码。零回归优先。 |
| 2 | `src/permissions.ts` `applyObject` 的旧布尔高级迁移（`soul_write_any` → `advanced.soul_other.write`、`vault_totp_code` → `advanced.totp.read`） | 同上。读库时把旧字段名折进新域，删掉等于撤销已授权的能力。 |
| 3 | `permissionsFromInput` 的数组分支（PATCH 兼容） | 写接口契约。面板与服务端同批部署，但中间存在滚动窗口；删掉后旧面板发出的数组会被当成垃圾输入打成全关。有独立单测覆盖（`perm-vectors`）。 |
| 4 | `external` 权限域 | 不是残留，是 CloudMail 连接级授权的第一道门（`src/cloudmail/service.ts:50,55,258`）。 |
| 5 | `src/agenda/p0d.ts` 的 `/tasks-calendar.html` 回滚分支、`agendaP0dEnabled`、`legacyWriteBlocked`、`LEGACY_WRITE_RETIRED` | 活跃的回滚路径：flag 关掉时旧页要能复活、旧写入要恢复。大量测试（`agenda-p0d` 63 条）直接断言这条路径。 |
| 6 | `public/sidebar-boot.js` `applyRollbackNav()` | 同上，读 flag 换导航。 |
| 7 | 旧 `tasks` / `events` / `calendars` 表与 `tasks-*` / `calendar-*` 读接口 | 现行「历史数据」页签和导出在用，数据是活的。 |
| 8 | `scripts/vault-email-vectors.mjs`（9 条） | 验证「保险库邮箱的表与工具确实已经不存在」。是删除守卫，不是假绿。 |
| 9 | `backfill-vault-access-to-oplog.sql` | 一次性历史数据回填脚本，注释自述用途，无调用方是因为它就是手工执行的一次性动作，不是死代码。 |
| 10 | `registry_probe_failed` 告警 | 现行功能：注册表快照探活失败时告警。 |
| 11 | `public/gateway.html` 等 7 个跳转桩 | `DESIGN.md` §2.2 明确列为「不改」；删掉会让旧书签 404。 |
| 12 | `REPORT-*.md` 历史报告里对已删脚本 / 审批残表的提及 | 历史验收记录，改写会失真。 |
| 13 | `migrations/0006_calendar.sql` 里「二期 CalDAV 用，本期不写代码」的注释 | 迁移文件按仓库规矩只增不改；表本身进 `0090` 删除。 |
| 14 | `src/oauth-http.ts` 的 `/oauth/register`（RFC 7591 动态客户端注册） | 看起来像死路由，实际 `oauth_clients` 的结果行被 `oauth_apps` 查询 LEFT JOIN 使用（缺客户端时回退「未命名客户端」）。不是死代码。 |
| 15 | `public/index.js` `createLogPanel` | 有两处真实调用（`index.js:345,371`）。 |
| 16 | `misub_snapshots` / `misub_connections` | 现行 MiSub 功能的数据源，活表。 |

---

## 5. 测试计数与回归结果

基线与本次都跑同一组 25 个向量脚本（`scripts/*.mjs`，去掉已删除的 5 个一次性 walkthrough/截图脚本后仍是同一批断言）：

| 脚本 | 结果 |
| --- | --- |
| `agenda-dida365-vectors.mjs` | 74 checks, 0 failure |
| `agenda-p0a-vectors.mjs` | 80 checks, 0 failure |
| `agenda-p0b-vectors.mjs` | 92 checks, 0 failure |
| `agenda-p0c-vectors.mjs` | 105 checks, 0 failure |
| `agenda-p0d-vectors.mjs` | 63 checks, 0 failure |
| `agenda-p1-vectors.mjs` | 68 checks, 0 failure |
| `agenda-p2-vectors.mjs` | 40 checks, 0 failure |
| `cloudmail-vectors.mjs` | 260 checks, 0 failure |
| `cred-reveal2-vectors.mjs` | 10 passed, 0 failed |
| `cred-reveal-vectors.mjs` | 15 passed, 0 failed |
| `gateway-usage-vectors.mjs` | 49 passed, 0 failed |
| `memory-vectors.mjs` | 37/37 checks passed |
| `misub-sweep-vectors.mjs` | 18 passed, 0 failed |
| `misub-vectors.mjs` | 9 passed, 0 failed |
| `oauth-vectors.mjs` | 33 checks, 0 failures |
| `p2-vectors.mjs` | 57 checks, 0 failure |
| `perm-vectors.mjs` | 220 条检查，全部通过 |
| `totp-vectors.mjs` | 32 条检查，全部通过 |
| `vault-2fa-vectors.mjs` | 40 条检查，全部通过 |
| `vault-email-vectors.mjs` | 9 checks passed |
| `vault-guide-vectors.mjs` | 47 checks, 0 failure |
| `backup-dryrun.mjs` | 自查通过（机密字段全为 `enc1:` 密文） |
| `memory-p1-verify.mjs` | all checks passed |
| `agenda-p0d-backup.mjs` | 19 张表 / 10 行备份，恢复逐表哈希一致 |
| `check.mjs`（CSS/JS 语法守卫） | `check passed` |

汇总：**25 个脚本全部通过，0 失败**。逐类改动后都单独跑过相关向量（misub 改动 → misub 两个脚本；权限改动 → check + perm + cloudmail；文档/前端改动 → check），最后一次全量跑在全部改动落地之后。

断言没有放宽：`cloudmail-vectors.mjs` 的检查数仍是 260，`perm-vectors.mjs` 仍是 220，改的只是夹具形态。

---

## 6. 没做的事

- 没有连接生产 D1，没有跑任何远程 SQL；表删除全部以迁移文件形式交付。行数盘点语句写在清单「迁移与数据口径」表里。
- 没有连接生产 CloudMail，没有改 `cloudmail_connections` / `cloudmail_grants` / `oauth_apps` / `agents` 里任何数据。
- 没有改任何现行功能的运行时行为：MiSub 快照响应字段不变，权限判定口径不变，跳转桩目标仍是同一个聚合页（少了一跳），审计与凭据 reveal 路径未触碰。
- 没有安装任何依赖，没有新增 `node_modules`，没有生成大文件（新增的只有迁移 18 行与两份 Markdown）。
- 没有改写历史报告与历史迁移文件。

## 7. 给协调员的部署顺序

1. 先合代码（不含 `0090` 的语义影响：所有被删代码都没有调用方）。
2. 再按清单里的 `SELECT COUNT(*)` 盘点 5 张待删表的行数，留档。
3. 然后 `wrangler d1 migrations apply` 执行 `0090`。
4. 回滚预案：`0090` 里的 5 张表若需保留历史，部署前导出即可；代码回滚不受影响（代码从不读这 5 张表）。
