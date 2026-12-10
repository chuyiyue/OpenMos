# REPORT-AGENDA-P0C — 日程与待办聚合网关 P0-C（聚合 UI、倒数日、提醒调度、MCP）

- 分支：`task/agenda-p0c`，提交 `c46f027`（基底 main `2ba766a`，开工前核对一致）
- git 身份核对：`user.name = chuyiyue`，`user.email = 92413270+chuyiyue@users.noreply.github.com`
- 红线遵守：只做到本地提交，**未推分支、未建 PR、未合 main、未部署**；无新增依赖（Playwright 走查复用机器上已有的 playwright-core 1.65.2 与 chromium-1255 缓存，wrangler 由 npx 临时拉起，仓库无 package.json）；未动现有导航（registry.js 零改动）、未动首页统计、未动设置页 TOTP 验证码框的 data-1p-ignore；0079 及以前的表与旧表零改动；凭据只存 enc1: 密文（Webhook 地址、订阅令牌只存 SHA-256 哈希）；出站全部带上限（webhook 走 P0-A 出站层：3 次/投递、429 尊重 Retry-After、401 一次刷新、403 不重试）；同步与提醒的租约/fencing 沿用 P0-A 机制

## 交付清单（39 个文件，+5409/−18）

| 文件 | 内容 |
|---|---|
| `migrations/0081_agenda_p0c.sql` | `agenda_feeds`（订阅：token_hash 唯一、busy/no_notes 降级、collections_json 显式勾选、revoked_at）、`agenda_notify_channels`（webhook 地址 enc1: 密封）、`agenda_notifications`（站内提醒记录快照）。0079/0080 不动 |
| `src/agenda/items.ts` | 只读查询层：事件按 RRULE 展开（复用 src/calendar.ts 的 parseRRule/expandMaster，例外行顶发生）、待办筛选（截止/状态/来源/逾期）、单条详情（?instance= 指定重复发生）、来源七态状态机（未接入/同步中/正常/缓存过期/授权失效/同步失败/已暂停，失败仍显示缓存）、48h 缓存新鲜度口径、统一分页游标 |
| `src/agenda/countdown.ts` | 倒数日：置顶 CRUD（幂等 upsert）、自然日差按显示时区换算日历日再相减（`calendarDaysBetween`/`calendarDaysBetweenDate`，夏令时安全）、重复事件取下一次发生、取消/删除标失效 |
| `src/agenda/reminders.ts` | 提醒引擎：三级规则（单事项 > 数据源 > 全局，替换式合并）CRUD 与重算；任务 = 持久化 job + 租约/lease_token + 幂等键 (rule,item,'',scheduled) + attempts 封顶 3；全天/日期型按规则时区的当地时间（默认 09:00，settings 可改）经 IANA 换算；发送前复查规则启用、事项状态、payload_version（updated_at）、集合/账户启用与 reminder_enabled、缓存新鲜度；6 小时补发窗口外不再补发（cancel + skipped 记录）；过期缓存按不确定跳过；变更撤销旧未发送任务、按新值重建、已发送记录保留 |
| `src/agenda/notify.ts` | 统一分发接口：站内记录（agenda_notifications）永远落一条 + Webhook（JSON POST，enc1: 密封地址，走 agendaFetchSafe）；幂等判重只认已成功投递，失败重试后覆盖最新结果；接受第三方无幂等时的极少量重复风险并全程记录 |
| `src/agenda/feeds.ts` | 只读订阅：高熵令牌（hvm_ 前缀 32 字节）、SHA-256 哈希落库、明文只在创建响应出现一次、吊销即失效、last_used_at 限频更新；ICS 输出主事件+RRULE+例外行与 VTODO，busy（标题统一「忙碌」）/no_notes（去备注）降级 |
| `src/agenda/settings.ts` | agenda_meta 设置：显示时区、默认当地时间；MCP 数据源级访问限制（`mcp_agent_sources`，缺省不限制，命中即服务端过滤） |
| `src/agenda/mcp-tools.ts` | 九个 agenda_* 工具的查询实现（与面板共用 items.ts 查询层，服务端权限过滤单点） |
| `src/agenda/p0c-http.ts` | 面板 API：`GET /api/agenda/events|todos|items/:kind/:id`、`GET/POST /api/agenda/pins`、`DELETE /api/agenda/pins/:id`、`GET/POST /api/agenda/reminders`、`PATCH/DELETE /api/agenda/reminders/:id`、`GET/POST /api/agenda/feeds`、`DELETE /api/agenda/feeds/:id`、`GET/PUT /api/agenda/settings`、`GET/POST /api/agenda/channels`、`PATCH/DELETE /api/agenda/channels/:id`、`GET /api/agenda/sources`；公开 feed `GET /agenda/feed/:token.ics`（index.ts 会话门之前）。写操作过 mutationGate，日志脱敏（不写令牌） |
| `src/agenda/sync.ts` | 同步成功后挂重算钩子（撤销+重建该集合提醒任务；失败不影响同步结果） |
| `src/index.ts` | feed 路由挂会话门之前；`scheduled()` 里在聚合同步后接 `sweepDueReminderJobs`（沿用既有小时触发与 cronSweepDue 门控，**不新增 cron trigger**） |
| `src/permissions.ts` / `tool-permissions.ts` / `public/common.js` | 新增普通域 `agenda`（读）与高级域 `agenda_reminders`（读；write 预留，本阶段无写类工具）；权限矩阵 UI 同步 |
| `src/mcp.ts` | TOOLS 注册 agenda_list / agenda_today（显式时区）/ agenda_upcoming / agenda_search / agenda_get_item / agenda_list_todos / agenda_list_countdowns / agenda_list_sources / agenda_list_reminders；返回结构带 source、remote_url、last_synced_at、stale、timezone、next_cursor，零凭据泄露；旧 tasks_*/calendar_* 读工具标 legacy（仍读旧表，ID 语义不变）、写工具标【已弃用】并写明迁移指引（P0-D 切换后返回明确错误，不偷偷建本地记录） |
| `public/agenda.html` + `public/agenda/*.js` + `public/agenda.js` + `public/css/agenda.css` | 聚合 UI：独立路由 `/agenda.html`（不进导航，P0-D 再切）；页内四页签（概览/日历/待办/数据源，hash 路由）；概览=重要日期（置顶+倒数/已过去/失效）+ 今日 + 近期 + 逾期待办，不堆统计卡；日历=月视图+议程（移动端默认议程，周视图留后续）；待办只读（无完成按钮），状态/来源筛选；详情侧滑=标题/时间/备注/来源/最后同步/打开原服务/置顶/单事项提醒，点击卡片直接打开；数据源页=账户（添加/授权/同步/暂停/断开）、集合（显示/同步/提醒开关、七态状态）、显示与提醒默认值、渠道、订阅输出；来源色点过滤芯片；键盘 Enter/Space 可激活、aria 标签齐全、长提示折叠 ⓘ；按 DESIGN.md 纸/羊皮纸/陶土体系，新样式只在 agenda.css |
| `scripts/agenda-p0c-vectors.mjs` | 验收断言 105 项（假 D1 + 注入 fetch，形态沿用 P0-A/B） |

## 与简报逐条对照

1. **只读展示**：事件/待办/事项接口全部 GET-only（断言 405），源码层无事项写路由；待办卡片无完成按钮（Playwright 断言）；修改/完成只在原服务做。
2. **跨来源筛选**：查询层 collections 过滤生效（向量 + 页面走查双向验证——点「家庭日历」芯片后谷歌日历事项不可见、取消后恢复）。
3. **提醒可配置、可追踪**：规则三级可配（面板 + 详情单事项），任务/投递/站内记录三类可追踪（GET /api/agenda/reminders 一次返回）。
4. **倒数日**：夏令时边界断言（America/New_York 春令 24.5 小时跨两天，毫秒除法会算 1 天，自然日差为 2 天；冬令同样）；显示时区影响倒数（同一贴日界事件上海 4 天 / UTC 3 天）；源改期跟随、取消失效；无日期待办可置顶不显天数。
5. **提醒调度**：见交付清单；默认不配置任何全局规则（OpenMos 不复制原服务提醒，附加提醒由管理员显式开启）；扫描接现有 scheduled()。
6. **权限隔离**：agenda.read 域门 + agenda_reminders 高级域门（tools/list 不可见 + tools/call 双口径拒绝）；数据源级限制后未授权集合在 list/sources/countdowns/get_item 中等于不存在；返回 JSON 全文断言不含 hvm_ 令牌、enc1: 密文、订阅 URL、webhook 地址。
7. **feed 令牌**：哈希存储、只显一次、错误令牌 404、吊销立即失效、busy/no_notes 降级、日志脱敏。
8. **旧工具**：读工具 legacy 标记 + 仍读旧表（断言 tasks_list 读到旧表数据、聚合工具读不到同一 id）；写工具【已弃用】+ 迁移指引 + 「不会偷偷创建本地记录」。

## 验证结果

- `node scripts/check.mjs`：**通过**（CSS/JS 全绿，含新增 public/agenda/*.js 与 agenda.css）
- `node scripts/agenda-p0a-vectors.mjs`：**80 checks, 0 failures**（回归）
- `node scripts/agenda-p0b-vectors.mjs`：**92 checks, 0 failures**（回归）
- `node scripts/agenda-p0c-vectors.mjs`：**105 checks, 0 failures**
- `npx wrangler deploy --dry-run`（wrangler 4.x，npx 缓存拉起）：**通过**——68 个静态资源，1239.58 KiB（gzip 250.90 KiB），DB/Vectorize/AI/ASSETS 绑定识别正常，exit 0。仅 dry-run，未真实部署
- **本地 Playwright + 本地 Worker 走查**（`npx wrangler dev --local` + 本地 D1 迁移与种子数据，playwright-core 1.65.2 + chromium-1255 均为机器既有，零 npm install）：桌面 1280×900 与移动 390×844 两轮，**37 项检查全过**——概览四区/倒数天数/无统计卡堆叠、来源筛选生效与恢复、月视图网格+事件条、议程按日分组、待办只读与状态筛选、详情侧滑（来源/最后同步/打开原服务/置顶/提醒）与 Esc 关闭、数据源页账户/集合状态/提醒默认值/订阅输出、两端无横向滚动、控制台零报错（登录页自身的 400/401 为既有行为，不计入）；截图 11 张在 `acceptance-shots-agenda/`（desktop-* 7 张、mobile-* 4 张）

## 取舍与已知边界（如实）

1. **提醒任务的出站重试**：单次投递内 5xx 由出站层上限（3 次）兜底，投递轮次又封顶 3 次（共 ≤9 次出站），轮次之间退避 2–30 分钟；向量断言了次数封顶与 failed 落档。
2. **补发窗口取 6 小时**：默认过期提醒不无限补发；窗口是常量（`AGENDA_JOB_CATCHUP_MS`），未来需要可配时再挂设置。
3. **缓存新鲜度口径 48 小时**（`AGENDA_CACHE_STALE_MS`）：与同步节奏（1–6 小时）之间留了充分余量，避免一次退避就误标；提醒侧同口径，过期即按「不确定」跳过并记录。
4. **agenda_today / agenda_upcoming / agenda_search** 为日程+待办合并结果，`next_cursor` 返回 null（内部各取 100 条封顶）；agenda_list 与 agenda_list_todos 走完整游标分页。
5. **提醒渠道**：站内记录 + Webhook 已落地；Telegram / 邮件 / Bark 留给 type 扩展（表结构与分发接口已预留）。规则级渠道勾选 UI 未做细粒度（未指定即全部启用渠道），需要时在规则表单补。
6. **MCP 写类工具**（agenda.reminders.write）：按简报仅预留权限位，本阶段未实现任何写工具。
7. **旧工具行为**：P0-C 只做 legacy/弃用标记（读旧表、ID 语义不变），「切换后返回明确错误」属 P0-D 页面切换时再执行。

## 未验证事项（如实）

1. **真实 Google/Microsoft/ICS 账户 E2E 未做**——OAuth 凭据尚未配置（沿用 P0-B 口径，等管理员配好后补验）；本轮全部验证基于假 D1（node:sqlite）+ 注入 fetch 与本地 Worker 种子数据，无任何编造的真实账户验证。
2. **提醒的真实外部投递**未对线上 Webhook 服务验证（webhook 目标为向量脚本注入的假 fetch 与本地 mock）；首次部署后建议手动触发一轮 sweep 观察投递日志。
3. `src/index.ts` 无法被 node strip-only 模式直接 import（ssh-probe 的 parameter property 与 cloudflare: 专属 import，**基线 main 同样如此**）；P0-C 断言脚本因此不 import index.ts，路由行为由 p0c-http.ts 直测 + 本地 Worker 走查覆盖。
4. 周视图按简报留到后续阶段；数据源页的「颜色」编辑沿用 P0-B 的 PATCH /api/agenda/collections/:id（页面提供开关入口，颜色字段 API 已具备）。

DONE
