# CLEANUP-INVENTORY（已下线功能残留清单）

基线：`origin/main @ a2251d8`，工作分支 `task/deep-cleanup-offline`。
口径：只删「已被替换或已退役、现行没有任何调用方」的残留；安全逻辑、授权判定、凭据审计一律不动；现行功能行为零变化。
引用证明方式统一为四种，条目里只写缩写：

- **R**：`grep -rn` 全仓搜索（`src/ public/ scripts/ migrations/ docs/ DESIGN.md README.md`）后，除本条目自身以外零命中。
- **M**：迁移建表/建列后再无任何 `SELECT/INSERT/UPDATE/DELETE` 命中的表或列（同 R 的查法，按表名/列名搜）。
- **G**：git 历史里由后续提交删除或替换（`git log -S`），现行代码无调用。
- **U**：`public/*.js` 的导出/函数在全部页面脚本与 HTML 内联里零调用。

状态列：**删** = 本次删除；**待删** = 只写进迁移、由协调员部署时执行；**保留** = 列入观察但不删（报告 §4 说明理由）。

合计 63 条：**删** 21 条、**改** 14 条、**待删（迁移）** 4 条（涉及 5 张表，`I3` 已由 0089 处理）、**保留** 16 条（报告 §4 逐条说明理由）、**已清净** 5 条（核查后确认现行代码无残留）。逐条明细见下。

---

## A. 审批系统（CloudMail 待审批，2026-12 已下线）

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| A1 | `scripts/cloudmail-vectors.mjs` | `soul.ts` 之外唯一还写 `cloudmail_approvals` / `cloudmail_audit.approval_id` 的夹具 | 代码侧 R（`src/` 零命中，表已由 `0087` 删除） | **删**：夹具本身移除；「迁移后旧表/旧列/旧工具不存在」的三条断言保留（它们对迁移 0087 仍为真，是删除守卫，不是假绿） |
| A2 | `src/soul.ts:424,499` | 注释写「waits for approval」，实际机制是「待审批草稿」（`soul_versions.status`） | 名词残留，不是 CloudMail 审批功能 | **改**：注释改成「pending draft / 管理员在面板批准」 |
| A3 | `REPORT-NO-APPROVAL.md` / `REPORT-MODEL-GATEWAY.md` 里「审批残表待盘点」 | 历史报告 | — | **保留**：历史报告是当时的验收记录，不改写 |

## B. 保险库邮箱（`emails`，2026-12 已下线）

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| B1 | `public/mcp-skills-cloudmail.js` | 邮箱区块与 `vault_*_emails` 工具说明 | R（`/api/vault/emails` 已无路由，工具已删） | **已清净**：现行页面无邮箱残块，无需处理 |
| B2 | `docs/UI_ARCHITECTURE.md:12` | 「邮箱密钥」仍在明文凭据清单里 | R（已无邮箱凭据） | **删** |
| B3 | `DESIGN.md:54,683` | 保险库页签仍写「保险库 / 邮箱 / 验证码 / 模型网关」 | R（`vault.html` 已无邮箱页签） | **删**「邮箱」 |
| B4 | `scripts/vault-email-vectors.mjs` | 9 条「删除后不存在」断言 | 功能已下线，断言永久为真 | **保留**（报告 §4：删除守卫断言） |
| B5 | `emails` 表、`0030`/`0078` 的历史列 | 已由 `0088` 整表删除 | M | 不动 |

## C. 模型路由（`gateways.proto/models`，0089 已删）

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| C1 | 无 | `0089` 已删列，`src/vault.ts` / `public/vault.js` / README 只留端点 | R | **已清净** |

## D. 出站中继 / 代理节点（旧 `proxy_nodes` / `proxy_subscriptions`）

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| D1 | `migrations/0029_proxy_nodes.sql` 建的两张表 | 「代理」页早已改为 MiSub 瘦客户端，节点只存在于 `misub_snapshots` | M（`src/ public/ scripts/` 零命中） | **待删**：迁移 `0090` `DROP TABLE proxy_nodes, proxy_subscriptions` |
| D2 | `migrations/0078_misub_store.sql` 的 `misub_subscription_nodes` | 机场订阅明细表，现行代码只同步连接快照 | M（零命中） | **待删**：迁移 `0090` `DROP TABLE` |
| D3 | `README.md` MCP 工具表「代理」行 9 个 `proxy_*` 工具 | 工具表已不存在 | R（`src/mcp.ts` 无 `proxy_`） | **删**该行 |
| D4 | README 权限矩阵写「…云计算资源、代理」 | 权限域里没有代理域 | R（`PERMISSION_DOMAINS` 无此项） | **改**：换成本地实际域（含「日程与待办」「外部连接」） |
| D5 | README 功能段「代理：…只展示 MiSub API 返回的数据」 | 内容与现状相符，只有标题用的是已停用的「代理」一词 | — | **改**：标题改「订阅管理」，行为描述一字未动 |

## E. 旧授权模型（旧数组权限 / 旧布尔高级开关 / 旧 `registry` 域）

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| E1 | `src/permissions.ts` `legacyArrayToFullGrants` + `permissionsFromInput` 的数组分支 | 面板 PATCH 的过渡兼容 | R（`public/` 全部发对象；数组分支只被 `perm-vectors` 与 `cloudmail-vectors` 的旧数组夹具引用） | **保留**（见报告 §4：PATCH 兼容属于写接口契约，删掉会让仍发数组的旧面板在部署窗口内被打成全关；不是死代码） |
| E2 | `src/permissions.ts` 文件头「PATCH 输入的过渡兼容」段 | 随 E1 | R | **保留**（随 E1） |
| E3 | `public/common.js` `normalizePerms` 的旧数组分支（`registry` 展开、`soul_write_any`） | 服务端只产出对象；旧数组只可能来自未迁移的历史行 | U/R（前端不发数组） | **删**（对象分支保留；旧布尔高级开关迁移保留）。说明：服务端 `parsePermissions` 仍会读旧数组行，面板拿到的是对象，因此前端数组分支确实无输入 |
| E4 | `public/common.js` `PERM_DOMAINS` 与其导出 `permDomains` | 旧三元组表，含 `soul_write_any` 旧域 | U（`C.permDomains` 全仓零调用） | **删**（含导出行） |
| E5 | `scripts/cloudmail-vectors.mjs:78` 旧数组夹具 `'["api","external"]'` | 依赖 E1 的旧授权映射 | 同 E1 | **改**：换成「无 external 域」的对象夹具，断言改成「无 external 授权不扩权」，覆盖点不变 |
| E6 | `src/permissions.ts` `parsePermissions` 的数组分支（只读、每域 `read:true`） | **读库兼容**：`agents.permissions` 里若还有旧数组行，删掉会让该 Agent 全部权限归零 | 行为依赖（不是零引用） | **保留**（报告 §4） |
| E7 | `src/permissions.ts` `applyObject` 里 `soul_write_any` / `vault_totp_code` 旧布尔迁移 | 同上，读库时把旧布尔折进高级域 | 行为依赖 | **保留**（报告 §4） |
| E8 | `src/permissions.ts` `LEGACY_REGISTRY_EXPANSION` | 只被 E6 用 | 与 E6 同生同死 | **保留**（随 E6） |
| E9 | `external` 权限域 | CloudMail 连接级授权的第一道门 | 现行功能在用（`src/cloudmail/service.ts:50,55,258`） | **保留** |

## F. 旧权限域残留

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| F1 | `src/tool-permissions.ts` 里 `machines_get_access` 的「机器凭据」高级门 | 已在 `permissions.ts` 注释里声明取消 | R（`ADVANCED_PERMISSIONS` 无此项；`machines_get_access` 只挂 `machines.write`） | **已清净** |
| F2 | `docs/UI_ARCHITECTURE.md`、`DESIGN.md` 的权限矩阵列表 | 与 `PERMISSION_DOMAINS` / `ADVANCED_PERMISSIONS` 逐项核对 | — | **已清净**：两份文档都没有再列权限域清单，无需改 |

## G. 旧任务/日历写入（P0-D 已退役）

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| G1 | `public/calendar.html`、`public/tasks.html` | 跳转桩仍指向 `/tasks-calendar.html`（P0-D 后该路径 302 到 `/agenda.html`，多一跳） | R（全站入口是 `/agenda.html`，无内链指向这两个桩） | **改**：`calendar.html` → `/agenda.html#calendar`；`tasks.html` → `/agenda.html#todos`（`agenda.js` 的页签 id 就是 `todos`，原桩落到的是默认「概览」） |
| G2 | `src/agenda/p0d.ts` `agendaPageRedirect` 的 `/tasks-calendar.html` 分支 | flag 关（回滚态）时才生效 | 行为依赖（回滚路径） | **保留**（报告 §4） |
| G3 | `public/sidebar-boot.js` `applyRollbackNav()` | 读 flag 换导航 | 行为依赖 | **保留** |
| G4 | 旧 `tasks` / `events` / `calendars` 表与 `tasks-*` / `calendar-*` 读接口 | 「历史数据」只读区与导出仍用 | 现行功能 | **保留** |
| G5 | `README.md`「任务与日历」段把旧原生写当现行 | 写入已退役 | R（`legacyWriteBlocked`） | **改**：定时任务段补上日程同步/提醒，不再只写「日历镜像同步」 |

## H. 注册表探活遗留

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| H1 | `registry_probe_failed` 告警 | 注册表快照探活失败告警 | 现行功能（`src/overview-http.ts:374`、`public/index.js:105`） | **保留** |

## I. 死表 / 死列

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| I1 | `caldav_devices`（`0006`） | 「二期 CalDAV 预留，本期无读写代码」，最终由 `agenda` 的 CalDAV 适配器取代 | M | **待删**：迁移 `0090` |
| I2 | `oauth_connections` | 被 `0073` `DROP` 后又由 `0073` 重建，之后 `oauth_apps` 模型取代连接模型 | M（零命中） | **待删**：迁移 `0090` |
| I3 | 全部 `*_tail` 列 | 已由 `0089` 删除 | M | 不动 |

## J. 死路由 / 死接口

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| J1 | `PUT/PATCH/DELETE /api/misub/config`（`src/misub-http.ts`） | 单连接时代的「旧接口兼容」 | R（`public/` 只调 `/api/misub`、`/api/misub/connections*`、`/sync`、`/test`、`/profiles/*`、`/subscriptions/*`） | **删**：路由 + `configRoute` 函数 + 只服务它的四个导出（`readMisubConfig` / `saveMisubConfig` / `setMisubRefreshEnabled` / `clearMisubConfig`）与 `LegacyStoredConfig` 接口 |
| J2 | `src/misub.ts` `readLegacyConfig` / `deleteLegacyConfig` / `migrateLegacyIfNeeded` / `LEGACY_CONFIG_KEY` | 把 `schema_meta.misub_config`（单连接配置）迁移成多连接 | 迁移窗口早已过期（连接结构自 `misub_connections` 起就在用） | **删**：`GET /api/misub` 快照改为直接读 `misub_connections`（`connections.length === 0` 即未配置），响应字段一字不变 |

## K. 死脚本 / 死模块 / 死导出

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| K1 | `scripts/model-gateway-before-shots.mjs`、`scripts/model-gateway-walkthrough.mjs` | 模型网关改版的一次性「改前/改后」截图脚本，靠 `/tmp/gw-before-wt` worktree 与本地 dev server 运行 | R（不被任何脚本/文档入口引用；改版已合入，跑它只会产出过期截图） | **删** |
| K2 | `scripts/agenda-p1-walkthrough.mjs`、`scripts/agenda-p2-walkthrough.mjs`、`scripts/agenda-dida365-walkthrough.mjs` | 同上，一次性走查脚本，引了机器私有路径 `/data/work-rin-loop1/node_modules/playwright-core` 与已不存在的 `wrangler.dida365.local.jsonc` | R | **删** |
| K3 | `public/common.js` `openActionMenu` + 导出 + `currentActionMenu` | 居中浮动操作菜单 | U（`C.openActionMenu` 零调用；页面已统一用 `C.openMenu`） | **删** |
| K4 | `public/css/components.css` `dialog.action-menu*` 规则（含滚动条规则里的 `.action-menu-card`） | 只服务 K3 | R（class 只出现在 K3） | **删** |
| K5 | `src/memory-vector.ts` `VECTOR_DIMENSIONS` | 常量 | R（全仓零引用） | **删** |
| K6 | `src/backup.ts` `TARGET_IDS` | 常量 | R（零引用，目标 id 校验用行内字面量） | **删** |
| K7 | `src/agenda/items.ts` `localDayStart` | 导出函数 | R（零引用；同文件的 `localToUtc` 导入随之未用，一并删） | **删** |
| K8 | `src/agenda/credentials.ts` `isSealedCredential` | 导出函数 | R（零引用；内部用的是 `sealedPrefix` 判等） | **删** |
| K9 | `src/agenda/oauth.ts` `countPendingOAuthStates` | 导出函数 | R（零引用；`cleanExpiredOAuthStates` 才是清理路径） | **删** |
| K10 | `src/agenda/notify.ts` `channelExists` | 导出函数 | R（零引用；渠道校验走 `listNotifyChannels`） | **删** |

## L. 零调用导出 / 死函数（逐个 grep 确认）

| # | 位置 | 依据 | 处理 |
| --- | --- | --- | --- |
| L1 | `src/vault.ts` 等模块导出 | 逐个 `grep -rn`（`src/ scripts/` 双零命中才删） | **已处理**：只落到 K5–K10 六个，其余导出都有调用方，未删 |
| L2 | `public/index.js` `createLogPanel` | U | **保留**：`index.js:345,371` 两处调用，是活的 |

## M. 过时注释与文档引用

| # | 位置 | 残留形态 | 处理 |
| --- | --- | --- | --- |
| M1 | `docs/UI_ARCHITECTURE.md:6` | 「业务名单、状态和密钥尾号仍是写死的占位」「`mock` 注释」 | **改**：换成本形容（页面数据来自 Worker 接口） |
| M2 | `docs/UI_ARCHITECTURE.md:12` | 「邮箱密钥」 | **删** |
| M3 | `docs/UI_ARCHITECTURE.md`「## 10. 日历板块设计预留（占位，未实现）」整节 | 日历早已实现；`/calendar.html` 现在是跳转桩 | **改**：换成现状（`agenda` 聚合只读 + 历史导出 + 提醒） |
| M4 | `docs/UI_ARCHITECTURE.md` §4.7 / 模块表 / §7 里的 `tasks-calendar.html`、`mock` 计数 | 旧页 | **改**：指向 `/agenda.html` + `agenda.js`，删 `mock` 计数口径 |
| M5 | `DESIGN.md:53,74,124,637-642,663,682,778,851,863` 的 `tasks-calendar.js` | 旧页脚本 | **改**：页面清单行换成 `agenda.html`/`agenda.js`；样式条目改指 `agenda/calendar.js`、`agenda/todos.js`（真实存在的文件）；删已不存在的行 |
| M6 | `DESIGN.md:54,683` 保险库页签「邮箱」 | 已下线 | **删** |
| M7 | `DESIGN.md:50,679` 云计算资源页签里的「代理」 | 已下线 | **改**：MiSub 列表改称「MiSub 订阅列表」 |
| M8 | `public/calendar.html`、`public/tasks.html` 跳转目标 | 见 G1 | **改** |
| M9 | `migrations/0006_calendar.sql` 注释「二期 CalDAV 用，本期不写代码」 | 表列在 I1 待删 | **保留**（迁移文件按仓库规矩只增不改） |
| M10 | `docs/UI_ARCHITECTURE.md` 两处「待批准」空态 | 审批系统已下线，页面没有这个空态 | **删** |

## N. 其它

| # | 位置 | 残留形态 | 依据 | 处理 |
| --- | --- | --- | --- | --- |
| N1 | `backfill-vault-access-to-oplog.sql` | 一次性历史回填脚本（保险库访问记录视图已并入系统日志） | R（无脚本/文档引用；注释自述一次性） | **保留**（报告 §4：一次性数据回填，不是死代码） |
| N2 | `scripts/backup-dryrun.mjs` 里 `password_tail` 一类夹具 | 已由模型网关改版清掉 | R | **已清净** |
| N3 | `README.md` | 「模型网关（多协议密钥）」 | 模型路由已删，网关只有端点 + 密钥 | **改** |
| N4 | `README.md` 定时任务段 | 未提 agenda 同步/提醒 | 与代码对齐 | **改** |
| N5 | `public/gateway.html` 跳转桩 | `DESIGN.md` §2.2 明确列为「不改」 | 现行（旧书签入口） | **保留** |

---

## 迁移与数据口径

新增迁移 `migrations/0090_deep_cleanup_offline.sql`，只有 `DROP TABLE IF EXISTS`，不动任何现行数据：

| 表 | 原属功能 | 行数盘点（部署前由协调员只读执行） |
| --- | --- | --- |
| `proxy_nodes` | 旧代理节点解析（已被 MiSub 快照取代） | `SELECT COUNT(*) FROM proxy_nodes;` |
| `proxy_subscriptions` | 旧机场订阅（同上） | `SELECT COUNT(*) FROM proxy_subscriptions;` |
| `misub_subscription_nodes` | MiSub 订阅明细（现行只用 `misub_snapshots`） | `SELECT COUNT(*) FROM misub_subscription_nodes;` |
| `caldav_devices` | 二期 CalDAV 设备密码预留（从未写入） | `SELECT COUNT(*) FROM caldav_devices;` |
| `oauth_connections` | OAuth 连接模型（已被 `oauth_apps` 取代） | `SELECT COUNT(*) FROM oauth_connections;` |

不做的事：不连生产 D1、不连生产 CloudMail、不改 `agents` / `oauth_apps` / `cloudmail_grants` / 连接与授权数据、不动 `vault_access_log` / `cloudmail_audit` / `user_ops` 等审计事实源。
