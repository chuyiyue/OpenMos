# REPORT-AGENDA-P0D — 日程与待办聚合网关 P0-D（兼容迁移、备份、首页和审计）

- 分支：`task/agenda-p0d`，基底 main `cd226c6`（开工前核对一致，未变动）
- 提交：feat 提交 `85ace1f`（28 文件，+2305/−27），本报告为第二个提交 `docs(agenda): P0-D 交付报告 REPORT-AGENDA-P0D`
- git 身份核对：`user.name = chuyiyue`，`user.email = 92413270+chuyiyue@users.noreply.github.com`（`git config --local` 已核对）
- 红线遵守：只做到本地提交，**未推分支、未建 PR、未合 main、未部署**；无新增依赖（wrangler 由 npx 临时拉起 4.173.0，playwright-core 1.65.1 + chromium-1255 复用机器既有缓存，仓库无 package.json）；未归档/未删除/未清理旧表；未动设置页 TOTP 的 `data-1p-ignore`；凭据只存 enc1: 密文或哈希；0079–0081 与旧表零改动；出站重试上限沿用 P0-A 出站层（未改动）

## 交付清单

| 文件 | 内容 |
|---|---|
| `migrations/0082_agenda_p0d.sql` | 只种一条 feature flag：`agenda_meta.p0d_enabled = "on"`（缺省按 on），不建新表、不动旧表 |
| `src/agenda/p0d.ts` | 总闸：`agendaP0dEnabled` / `setAgendaP0dEnabled` / `agendaPageRedirect`（旧↔新页面路由）/ `agendaSchedulerEnabled`（调度器门控）/ `legacyWriteBlocked`（410 + 迁移说明）/ `agendaApiDisabledResponse` |
| `src/agenda/p0d-http.ts` | `GET/PUT /api/agenda/p0d/flag`（回滚开关，记审计）、`GET /api/agenda/legacy`（只读摘要）、`GET /api/agenda/legacy/events|tasks`（只读列表）、`GET /api/agenda/legacy/export/calendar.ics|tasks.json|tasks.csv`（导出，记审计，仅本地下载不自动上传） |
| `src/agenda/p0d-backup.ts` | 备份包构建/恢复/双向校验：旧表 + agenda 全套表，逐表 sha256；`agenda_oauth_tokens`/`agenda_oauth_states`/`calendar_feed_tokens` 整表不进包，`agenda_feeds.token_hash` 脱敏为 null，恢复时写占位符 |
| `scripts/agenda-p0d-backup.mjs` | CLI：`export <db.sqlite> <out.json>` / `verify <backup.json>`（全新库应用全部迁移后真实恢复并逐表核对）/ 无参自检 |
| `src/agenda/agenda-http.ts` | `/api/agenda/*` 总入口：flag 关时整体 410（flag 端点除外）；OAuth 回调同样门控；P0-D 路由接入 |
| `src/index.ts` | 页面路由切换在 ASSETS 兜底前（flag 开：`/tasks-calendar.html`→302 `/agenda.html`；关：反向）；`scheduled()` 内 agenda 迁移/同步/提醒三件套受 `agendaSchedulerEnabled` 门控 |
| `src/tasks-http.ts` / `src/calendar-http.ts` | 旧写入退役：flag 开时 POST/PATCH/DELETE 全部 410 + 迁移说明 + 审计「拒绝」，不写本地记录；读接口与镜像刷新不受影响；flag 关恢复原行为 |
| `src/mcp.ts` | 六个旧写工具（`tasks_create/update/complete`、`calendar_create/update/delete_event`）flag 开时返回明确错误 + 迁移说明 |
| `src/overview-http.ts` | 首页统计改走 agenda 聚合：`tasks` = agenda_todos（total/open/done），`calendars` = agenda 集合数与未来 7 天事件数；逾期提醒改读 agenda 逾期待办（alert kind `task_overdue`） |
| `src/oplog.ts` / `public/index.js` | 系统日志板块 `tasks-calendar` 更名「日程与待办」并纳入模块「日程与待办」；首页统计卡「任务」→「待办」（open/done 口径）、告警链接指向新聚合页 |
| `public/registry.js` / `public/sidebar-boot.js` | 一级导航改为「日程与待办」→ `/agenda.html`；flag 关时 sidebar-boot 拉 `/api/agenda/p0d/flag` 把导航换回「任务与日历」 |
| `public/agenda.html` + `public/agenda/history.js` + `public/agenda.js` | 新增「历史数据」只读页签：旧数据只读展示（无编辑/完成/删除/新建按钮）、三个导出入口、迁移指引与「不自动上传」说明 |
| `src/backup-export.ts` | 系统备份范围纳入 12 个 agenda 板块（token_hash 不导出、oauth token/state 表不导出，口径同前） |
| `docs/AGENDA_COMPAT.md` | 兼容与迁移策略（flag 口径、旧数据、写入退役清单、备份、审计） |
| `scripts/agenda-p0d-vectors.mjs` | 验收断言 63 项（假 D1 + 注入 fetch） |
| `backups/agenda-p0d-backup-local.json` | 本地 Worker D1 的真实备份样本（19 表/13 行，sha256 `eb548fe244249e695e78ffad8d60c31c58a98edde72a6ca842f557c6f0d3bb51`），仅含本地种子数据，无任何密文 |
| `acceptance-shots-agenda-p0d/` | 本地走查截图 5 张（桌面首页/历史区/回滚旧页、移动端历史区/首页） |

## 验收项对照

1. **旧数据可导出**：ICS 含旧表全部未删除事件（断言 UID/SUMMARY/行数）、JSON/CSV 含全部旧任务；导出入口在历史数据区，管理员会话门之后；导出三次均记审计。不自动上传——只有本地下载链接。
2. **无原生新建入口**：面板写 API（tasks/calendar 全部写方法）flag 开时一律 410 + 迁移说明，断言未创建本地记录；MCP 六个旧写工具源码级守卫断言；聚合页前端源码断言无任何原生新建调用；Playwright 实测 POST 410。
3. **可回滚（真实验证）**：本地 Worker 上 `wrangler d1 execute` 把 flag 拨 off → `/agenda.html` 302 回 `/tasks-calendar.html`、旧页 200 正常渲染、导航换回「任务与日历」、`/api/agenda/*` 410、旧写 API 恢复 201、新旧 6 张关键表都在；拨回 on 后全部恢复。Playwright rollback 脚本 13/13 通过；vectors 内路由/门控断言全过。
4. **备份与恢复**：`scripts/agenda-p0d-backup.mjs` 自检 PASS；对本地 D1 真实导出的包（`backups/agenda-p0d-backup-local.json`）`verify` PASS——全新库应用 56 个迁移后恢复、19 表逐表 sha256 一致；包内无明文凭据（enc1 计数 0），涉密表只登记不进包。
5. **ICS 镜像映射核对**：真实同步路径上 `migrateLegacyAgenda` 映射旧镜像 → `syncCollection` 两轮，事件行数稳定为 1（无重复导入），重复迁移幂等。
6. **提醒去重**：重复扫描 3 轮只投递 1 次，投递日志幂等只记一次。
7. **首页统计**：旧 tasks 表有数据时统计口径仍为 agenda_todos（断言 total/open/done 来自新表）。
8. **权限**：源码序断言 `/api/agenda` 在 `requireAdminUser` 之后；未登录访问导出/API 由会话门 401/302（本地 Worker 实测未登录 `/` 跳登录页）。

## 验证结果

- `node scripts/check.mjs`：**通过**
- `node scripts/agenda-p0a-vectors.mjs`：**80 checks, 0 failures**（回归）
- `node scripts/agenda-p0b-vectors.mjs`：**92 checks, 0 failures**（回归）
- `node scripts/agenda-p0c-vectors.mjs`：**105 checks, 0 failures**（回归）
- `node scripts/agenda-p0d-vectors.mjs`：**63 checks, 0 failures**
- `node scripts/agenda-p0d-backup.mjs` 自检：**PASS**；`export` + `verify` 对本地 D1：**PASS**
- `npx wrangler deploy --dry-run`（wrangler 4.173.0，npx 拉起）：**通过**，69 个静态资源，1261.58 KiB（gzip 255.48 KiB），DB/Vectorize/AI/ASSETS 绑定识别正常，exit 0。仅 dry-run，未真实部署
- **本地 Playwright + 本地 Worker 走查**（`npx wrangler dev --local`，本地 D1 已应用 0001–0082 并播种子数据；playwright-core 1.65.1 + chromium-1255 机器既有缓存，零 npm install）：
  - 主走查 18/18：桌面 1280×900 导航「日程与待办」→ `/agenda.html`、旧 URL 302、首页统计卡、历史数据页签（只读、三导出入口、无新建按钮）、导出内容正确、POST 410、控制台零报错；移动 390×844 历史区与首页无横向滚动、零报错
  - 回滚走查 13/13：flag 关 → 旧页面/路由/导航恢复、`/api/agenda` 410、旧写恢复、新旧表保留；flag 开 → 全部恢复（脚本见走查留档，截图 5 张在 `acceptance-shots-agenda-p0d/`）

## 取舍与已知边界（如实）

1. `records.ts` 本轮未改动：该文件只聚合「Agent 经 MCP 造成」的审计，agenda 面板操作走 `user_ops`（系统日志板块「日程与待办」），MCP 的 agenda 工具只读、无审计写入需求；如实说明而非硬改。
2. 旧镜像刷新（`POST /api/calendar/calendars/:id/refresh`）和旧读接口保留可用——它们是同步/读取而非新建，回滚口径也不需要退役它们。
3. `wrangler d1 export --local` 在 wrangler 4.173.0 下报错（`d1 export local export failed`），备份样本改用直接复制 `.wrangler/state` 里的本地 D1 sqlite 跑 `export` 得到；不影响功能代码。
4. 回滚时旧镜像 cron（`syncDueMirrors`）不受 flag 影响，继续按既有节奏运行——与简报「停用新调度器」口径一致。
5. 备份包的 `agenda_feeds` 恢复后 token_hash 为占位符，该订阅需在恢复后重建（不可逆哈希本来就不导出）。

## 未验证事项（如实）

1. **真实 Google/Microsoft 账户 E2E 未做**——OAuth 凭据尚未配置，等管理员配好后补验；本轮全部验证基于假 D1（node:sqlite）+ 注入 fetch + 本地 Worker 种子数据，无任何编造的真实账户验证。
2. 生产 D1 上的真实数据备份/恢复未跑（红线：不动生产数据）；备份恢复链路已在本地 D1 真实数据上验证（`backups/agenda-p0d-backup-local.json` 的 export→verify 全过）。
3. `src/index.ts` 无法被 node 直接 import（基线 main 同样如此），路由行为由 vectors 源码序断言 + 本地 Worker 实测覆盖。

DONE-AGENDA-P0D
