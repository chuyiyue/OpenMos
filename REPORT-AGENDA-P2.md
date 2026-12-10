# REPORT-AGENDA-P2：TickTick 适配器、更多适配器与 webhook/Queues 取舍

分支 `task/agenda-p2`，基底 main `b1a0080`。P2 是 Agenda 链最后一阶段；本报告只覆盖本地提交与本地验证，不推分支、不建 PR、不合 main、不部署。

## 1. 交付内容

- **TickTick（滴答清单）适配器**：`src/agenda/providers/ticktick.ts`，注册进 Provider Registry（`src/agenda/providers/registry.ts`）。OAuth 授权复用公共模块：`src/agenda/oauth.ts` 的 `OAUTH_PROVIDERS` 新增 `ticktick` 及其 `ProviderSpec`（授权页 `https://ticktick.com/oauth/authorize`、令牌端点 `https://ticktick.com/oauth/token`、身份端点 `https://api.ticktick.com/open/v1/user`、scope 只申请 `tasks:read`）。为贴合官方文档，`ProviderSpec` 增加两个可选字段：`pkce`（官方文档未写 PKCE → ticktick 不带 code_challenge，google/microsoft 不变）和 `clientAuth`（官方文档要求令牌端点 client_id/secret 走 Basic Auth 头 → ticktick 走 Basic，缺省保持表单方式）。既有 google/microsoft 行为无任何变化。
- **数据源设置 UI**：`public/agenda.js` 添加数据源对话框增加「TickTick（滴答清单）」选项（OAuth 型，无额外凭据字段，创建后提示去账户卡片点「授权」）；`public/agenda/sources.js` 增加 ticktick 标签、「授权」按钮、集合卡片能力展示分支（"全量快照（官方 API 无增量游标）"）。
- **断言脚本**：新增 `scripts/agenda-p2-vectors.mjs`（40 项）；`scripts/agenda-p2-walkthrough.mjs` 为本地 Playwright 走查脚本。`scripts/agenda-p0a-vectors.mjs` / `agenda-p0b-vectors.mjs` 各有一处「注册表适配器清单」断言更新为含 ticktick 的六项列表（P2 注册新适配器导致的预期变更，非行为削弱）。

## 2. TickTick 官方接口核验结论（写代码前核实）

核验来源：官方开发者文档 `developer.ticktick.com/api#/openapi`（完整镜像抓取核对）、`help.ticktick.com` API 支持页，以及多份可工作的第三方集成记录交叉验证。结论：

- **授权**：OAuth2 授权码流。授权页 `https://ticktick.com/oauth/authorize`（client_id / scope / state / redirect_uri / response_type=code），令牌 `POST https://ticktick.com/oauth/token`（表单编码；文档要求 client_id/secret 走 Basic Auth 头，实现按文档走 Basic）。官方 scope 只有 `tasks:read` / `tasks:write`，只读接入只申请 `tasks:read`。文档未写 PKCE，不发送 code_challenge。响应含 access_token 与 refresh_token，支持 `grant_type=refresh_token` 刷新（公共 OAuth 模块既有刷新/轮换/并发互斥逻辑直接复用）。
- **数据 API**：Base `https://api.ticktick.com/open/v1`，Bearer 头。只读用到 `GET /open/v1/project`（全部清单，含收集箱）、`GET /open/v1/project/{projectId}/data`（项目 + 任务快照）、`POST /open/v1/task/completed`（已完成任务，可按 projectIds 过滤，官方单次上限 200 条）、`GET /open/v1/user`（账户身份，取 id/userId/username 作稳定标识）。
- **任务字段**：id / projectId / title / content / dueDate（`yyyy-MM-dd'T'HH:mm:ssZ`）/ isAllDay / timeZone / status（0=active，2=completed）/ completedTime / priority / items（子任务）。
- **不支持的能力明确不实现**：官方 Open API v1 不提供日历事件（`calendar: false`）；没有文档化的增量同步游标（checkpoint 属未公开的 v2 私有接口，不碰）→ `incremental: false`，每轮按项目全量快照（/data + /task/completed 合并去重），删除传播靠引擎既有的 generation 墓碑机制；无 webhook（`webhook: false`）。已完成任务单次 200 条/项目的官方上限作为降级说明写入 `agenda_sync_state.capability`。`isAllDay=true` 的 dueDate 按仅日期截止落 `due_date`，不虚构时间；否则落 `due_at`。完成时间只用官方 `completedTime`。子任务不出独立待办行；官方未文档化稳定的任务网页链接形态，`remote_url` 置空不编造。
- 中国区滴答（dida365.com / api.dida365.com）是另一套域名，官方开发者后台分区登记；本适配器接入全球版 ticktick.com，报告里如实说明，未验证 dida365。

## 3. 更多适配器结论

未再接入其他服务。P1 已覆盖 CalDAV/iCloud、Todoist；其余常见服务（如 Notion、Things、Microsoft To Do 之外的生态）要么无官方开放 API，要么接入需要核心重构或引入不可靠的私有接口。按简报不为凑数接不可靠接口，P2 仅交付 TickTick。

## 4. webhook / Queues 取舍结论

- **webhook 不引入**：本期接入的服务中，TickTick、Todoist、CalDAV/ICS 均无官方推送 webhook；Google Calendar 有 push（watch）但需要公开可回达的 HTTPS 接收地址与 channel 续租管理，当前单管理员、cron 驱动的规模下收益不抵复杂度，且订阅管理需新增管理员配置面（属核心外的新设施）。结论：不引入通用 webhook 接收端点，cron 轮询（现有 60 分钟节奏 + 手动同步）在当前规模够用。
- **Queues 不引入**：同步由 cron 驱动，单轮批次上限（AGENDA_SWEEP_BATCH=5 集合、AGENDA_MAX_PAGES=10 页、单快照 5000 条上限）已兜底，当前数据规模不需要队列削峰。结论：不引入 Queues，不为用而用。

两者均不阻塞 TickTick 上线，均为可选项按取舍落档。

## 5. 迁移

无新迁移：TickTick 走 OAuth，复用既有 `agenda_oauth_*` 表与 enc1: 凭据密封，未新增 `0084_agenda_p2.sql`。旧表未动。

## 6. 验证结果

- `node scripts/check.mjs`：通过（CSS/JS 全量扫描）。
- 断言回归：`agenda-p0a-vectors` 80/80、`agenda-p0b-vectors` 92/92、`agenda-p0c-vectors` 105/105、`agenda-p0d-vectors` 63/63、`agenda-p1-vectors` 68/68；新增 `agenda-p2-vectors` 40/40（注册表、OAuth spec、授权 URL 不带 PKCE、回调 Basic Auth 换码 + 令牌密封、state 重放/会话绑定拒绝、发现（closed 项目不建集合）、全量快照归一化（全天/精确截止、status=2 完成、跨项目过滤）、generation 墓碑删除传播、能力降级写入 capability、401 刷新令牌后重试成功、UI 文案口径）。
- `tsc --noEmit --strict`（npx typescript@5.6）：新增/修改的 `src/agenda/providers/ticktick.ts`、`src/agenda/oauth.ts`、`src/agenda/providers/registry.ts` 无新增报错；`src/registry.ts(1670)`、`src/agenda/providers/google.ts(144)` 两处为基线既有报错（stash 后复现），未改动。
- `npx wrangler@4.173.0 deploy --dry-run`：通过（69 静态资源，约 1300 KiB / gzip 264 KiB，DB/Vectorize/AI/ASSETS 绑定识别正常），仅 dry-run。
- 本地 Playwright 走查（`wrangler dev --local` + 本地 D1 应用 0001–0083 + playwright-core 复用 `/data/work-rin-loop1`、chromium-1255 缓存，零 npm install）：桌面 1440px 与移动端 390px 各一遍，14/14 通过——登录 → 数据源设置 → 对话框含六类含 TickTick → 选中 TickTick 无额外凭据框 → 创建账户提示授权 → 账户卡片出现「授权」按钮与 TickTick 标签；截图存 `acceptance-shots-agenda-p2/`（4 张）。本地 D1 核对：走查创建的 ticktick 账户 `auth_status=pending`、`credential_ref` 为空，无任何明文凭据。

## 7. 未验证事项

- 真实 TickTick 账户 E2E 未做（未配置真实 client_id/secret 与用户授权），等用户在 developer.ticktick.com/manage 登记应用并在面板登记 client_id/secret 后补验；全部断言基于协议形态正确的模拟服务端。
- dida365（中国区）域名未接入未验证。
- 生产部署、生产 D1 迁移、合 main 由协调员走；本线只到本地提交。

DONE-AGENDA-P2
