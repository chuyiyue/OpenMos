# 嘀嗒清单（dida365）接入报告

结论：官方 Open API 存在，个人可以在开发者中心登记应用。本线按文档做了只读适配器，复用 TickTick 的 Open API 映射，没有另抄一份。末行 `DONE-DIDA365`。

## 官方 API（2026-12-14 重新下载）

文档页：<https://developer.dida365.com/docs#/openapi>

Markdown：<https://developer.dida365.com/docs/openapi.md>

- HTTP 200，102675 字节，`Last-Modified: Thu, 12 Nov 2026 08:25:26 GMT`
- 与国际版 <https://developer.ticktick.com/docs/openapi.md> 是同一套协议的区域镜像。实质差别是品牌/域名，以及 Get Project With Data 的 path 说明允许项目标识 `"inbox"`

授权与令牌（文档 Authorization）：

| 项 | 事实 |
| --- | --- |
| 授权页 | `https://dida365.com/oauth/authorize`。参数 `client_id`、`scope`、`state`、`redirect_uri`、`response_type=code` |
| scope | 只有 `tasks:write` 与 `tasks:read`。只读只申请 `tasks:read` |
| 令牌 | `POST https://dida365.com/oauth/token`，`Content-Type: application/x-www-form-urlencoded` |
| 客户端鉴权 | `client_id` / `client_secret` 放在 **Basic Auth 头**（username / password），不放表单 |
| 表单 | `code`、`grant_type`、`scope`、`redirect_uri`。文档写 `grant_type` 目前只有 `authorization_code` |
| PKCE | 当前 markdown 没有 `code_challenge` / `code_verifier` |
| refresh | 当前 markdown 没有 `refresh_token`。响应示例只展示 `access_token` 和省略号 |
| 吊销 | `POST https://api.dida365.com/oauth/revoke`，multipart 字段 `token` |
| 数据根 | `https://api.dida365.com/open/v1`，`Authorization: Bearer` |

读接口（本线用到的）：

- `GET /project`。带上 `offset` 或 `limit` 任一参数时，缺省 offset 为 0、limit 为 200。文档示例请求不带查询参数
- `GET /project/{projectId}/data`。未完成任务加项目。`projectId` 可以是 `"inbox"`
- `POST /task/completed`。原文 “Retrieves at most 200 tasks marked as completed”。没有已完成任务的 offset
- `GET /project/{projectId}/members`。成员字段 `username`、`displayName`、`self`（是否当前用户）
- `POST /preference` 只返回 `{timeZone}`，不是账户标识

任务字段（Definitions / Task）：`id`、`projectId`、`title`、`content`、`isAllDay`、`dueDate`（`yyyy-MM-dd'T'HH:mm:ssZ`）、`timeZone`、`priority`（0/1/3/5）、`status`（Abandoned `-1`、Normal `0`、Completed `2`）、`completedTime`、`tags`、`items`（检查项，状态 0/1）、`parentId`。部分响应有 etag，没有文档化的同步游标或 webhook。

当前这份 markdown **没有** `GET /open/v1/user`。身份用成员列表里 `self=true` 的 `username`。

个人令牌（不是多用户路径）：网页头像 → 设置 → 账户 → API Token，然后 `Authorization: Bearer`。OpenMos 走 OAuth，不把个人令牌写进代码。

登记门槛：

- Getting Started 写明到 <https://developer.dida365.com/manage> 登记，登记后拿到 client id 与 client secret
- 开发者中心前端（`developer.dida365.com` 的 manage SPA）有登录/注册，`POST /api/v1/oauthapp` 成功后直接把返回的应用交回界面；secret 可经 `PUT /api/v1/oauthapp/:id/secret/reset` 重置
- 未登录的 403 会跳到 `//{主机名最后两段}/signin?dest=`，即普通 `https://dida365.com/signin`，不是另一套企业入口
- 文案里的 OAuth Redirect URL 上限是 256 字符。管理应用界面的英/中文案没有企业认证、实名或审核队列
- **没有亲自注册成功**（这台机器没有嘀嗒清单账号）。“个人可登记”来自 Getting Started 的原文，加上控制台没有审核字段、登录落到普通嘀嗒账号

## CalDAV

帮助中心把滴答清单写成 **CalDAV 客户端**：从企业微信、钉钉、飞书、QQ 邮箱等订阅日历（设置 → 导入与关联 / 日历订阅）。「在其他日历应用中订阅滴答清单」是一条 ICS 订阅地址（头像 → 设置 → 日历订阅&邮件），不是 P1 CalDAV 适配器可以登进去的 CalDAV 服务器。

因此没有用 CalDAV 代替任务 API。ICS 订阅是单向日历输出，读不到清单任务模型。官方 FAQ 也写明滴答清单（中国）与 TickTick（海外）账号和数据不互通，所以这是独立 provider，不复用 TickTick 的 client 与域名。

参考（本任务核过的帮助页）：

- <https://help.dida365.com/faqs/6684767220066680832>
- <https://help.dida365.com/articles/6950000554735042560>
- <https://help.dida365.com/faqs/6822518461776789504>

## 实现选择

协议是区域镜像，所以映射、快照、墓碑、出站上限放在 `src/agenda/providers/task-openapi.ts` 的 `createTaskOpenApiProvider`。`ticktick.ts` 与 `dida365.ts` 各留一份区域配置，没有复制第二份适配器。

TickTick 配置保持 P2：`api.ticktick.com`、发现不带分页、探测 `GET /user`、`status !== 2` 一律待办、`parentRemoteId` 恒为 null、错误文案仍是 “TickTick”。P2 向量 40 项全过，旧脚本没有改。

嘀嗒清单配置按自己的文档：

- `https://api.dida365.com/open/v1`
- 探测 `GET /project`，不调用未文档化的 `/user`
- 项目列表带 `offset`/`limit=200`。首页超过 200 条视为服务端忽略了分页，不再翻页；短页或本页没有新 id 则停；连续 25 个满页（200×25=5000）返回 413
- `status=-1` → `cancelled`；非空 `parentId` 写入 `parent_remote_id`
- `isAllDay===true` 时 `dueDate` 只切前 10 位进 `due_date`，不编时间。否则进 `due_at`
- `remote_url` 恒为 null。检查项 `items` 不另建待办。tags / priority 没有新列
- 不另造 inbox 集合（`inbox` 只是 `/data` 的项目标识）
- 已完成任务只 POST `{projectIds:[id]}`，不按日期窗口循环，上限按文档写 200
- 能力：`{provider:"dida365", incremental:false, mode:"full-snapshot", webhook:false, completedCapPerProject:200}`。每轮完整快照，缺失靠 generation 墓碑。失败不墓碑

OAuth（`src/agenda/oauth.ts`）：

- `pkce: false`，授权 URL 不带 `code_challenge`
- `clientAuth: "basic"`
- 只有嘀嗒清单换码表单带 `scope=tasks:read`（`tokenIncludesScope`）。TickTick 的换码形态不变
- `loadIdentity`：`GET /project`，最多再查 3 个清单的 `/members`；列表里没有 `inbox` 时再查一次文档允许的 `inbox`。取 `self===true` 且 username 非空的成员。没有则 502，不猜
- 文档没有 refresh grant。响应里如果带了 `refresh_token` 就密封保存，并沿用现有的一次刷新。没有 refresh_token 时，401 不打令牌端点、不循环

注册表：`ensureBuiltinRegistered()` 仍是 P2 的六项（`caldav google ics microsoft ticktick todoist`）。嘀嗒清单在 `src/agenda/agenda-http.ts` 加载时 `registerProvider`。`src/index.ts` 会加载该模块，所以 Worker 里能看见。只 import registry 的 p0a / p0b / p2 仍看到六项，旧向量不用改。新向量先 import `agenda-http`。

界面：添加数据源对话框在 `TickTick（滴答清单）` 旁边增加 `嘀嗒清单`。账户卡片标签是「嘀嗒清单」，按钮仍是「授权」。能力文案「全量快照（官方 API 无增量游标）」。用户可见新增句子末尾没有句号。长说明放在类型字段下，不另做一套样式。浅色不动，深色沿用现有 `data-theme`。

凭据：沿用 `agenda_oauth_apps` / `agenda_oauth_tokens`（迁移 0080）的 `enc1:` 密封。没有新迁移（下一号才会是 0084）。聚合 feed（`/agenda/feed/:token.ics` 与 `/cal/:token.ics`）仍不能登记为输入。出站仍是 P0-A：最多 3 次、429 尊重 Retry-After 且封顶 20s、401 只刷新一次、403 不重试、响应体 8MB、失败退避封顶 24 小时加抖动。

面板没有 OAuth client 表单。登记接口是 `PUT /api/agenda/oauth-apps/dida365`，body `{client_id, client_secret}`。secret 只存密文，接口不回显。

## 文件

| 文件 | 行数 | 说明 |
| --- | ---: | --- |
| `src/agenda/providers/task-openapi.ts` | 235 | 新。共用映射 |
| `src/agenda/providers/dida365.ts` | 36 | 新。区域配置 |
| `src/agenda/providers/ticktick.ts` | 25 | 改为薄配置（-195/+20） |
| `src/agenda/oauth.ts` | 726 | +88/-9。dida365 spec、身份、换码 scope |
| `src/agenda/agenda-http.ts` | 366 | +6/-1。加载时登记 |
| `src/agenda/providers/registry.ts` | 60 | +2/-1。注释，静态列表未加 dida365 |
| `public/agenda.js` | 677 | +5/-3。对话框选项与提示 |
| `public/agenda/sources.js` | 170 | +4/-4。标签、授权、能力、空状态 |
| `scripts/agenda-dida365-vectors.mjs` | 635 | 新。协议模拟验收 |
| `scripts/agenda-dida365-walkthrough.mjs` | 225 | 新。本地截图 |
| `acceptance-shots-dida365/*.png` | 8 张 | 见下 |
| `REPORT-DIDA365.md` | 本文件 | |

`public/vault-totp.js`、`public/common.js` 的 `data-1p-ignore` 未改。无新迁移。代码与截图里没有真实 client secret。

## 验证

`node scripts/check.mjs`：通过（CSS 括号与 `public/` 脚本语法）。

旧向量（脚本未改，数字是本次输出）：

| 脚本 | 结果 |
| --- | --- |
| `scripts/agenda-p0a-vectors.mjs` | 80 checks, 0 failure |
| `scripts/agenda-p0b-vectors.mjs` | 92 checks, 0 failure |
| `scripts/agenda-p0c-vectors.mjs` | 105 checks, 0 failure |
| `scripts/agenda-p0d-vectors.mjs` | 63 checks, 0 failure |
| `scripts/agenda-p1-vectors.mjs` | 68 checks, 0 failure |
| `scripts/agenda-p2-vectors.mjs` | 40 checks, 0 failure |

`node scripts/agenda-dida365-vectors.mjs`：74 checks, 0 failure。覆盖授权 URL 与 scope、Basic 换码与 scope 表单、不带 PKCE、成员身份且 `/user` 次数为 0、完整快照、generation 墓碑、已完成任务、仅日期截止、`status=-1`、parentId、检查项不另建行、`remote_url` 为空、能力 JSON、enc1 密封、聚合 feed 防循环、429 Retry-After 0、5xx 三次后停止、8MB 与 5000 条上限、403 不重试、无 refresh_token 时 401 只请求一次、项目列表的短页/超页/重复页/25 页上限。

本地走查：`node scripts/agenda-dida365-walkthrough.mjs`。8787 已被其他进程占用，未杀进程，改用临时端口 42071。`wrangler` 4.166.0，`--local`，`--persist-to /tmp/openmos-dida365-state`，临时配置去掉了 ai / vectorize / routes，用过即删，没有 `--remote`。playwright-core 来自既有的 `/data/work-rin-loop1`，chromium 为缓存的 chromium-1255。28 checks, 0 failure。

截图（`acceptance-shots-dida365/`）：

- `desktop-light-01-sources.png`、`desktop-light-02-dialog.png`
- `desktop-dark-01-sources.png`、`desktop-dark-02-dialog.png`
- `mobile-light-01-sources.png`、`mobile-light-02-dialog.png`
- `mobile-dark-01-sources.png`、`mobile-dark-02-dialog.png`

桌面与移动、浅色与深色都看到：对话框选中「嘀嗒清单」及 `developer.dida365.com/manage` 提示、账户卡片「授权」、清单卡片「全量快照（官方 API 无增量游标） · 无 webhook」。移动端窄卡片沿用原有事实栏，能力句子在屏上会截断，DOM 文本是完整的。

## 未验证与 Roye 接手

没有真实嘀嗒清单账号，没有做过授权到同步的端到端。向量用的是协议形态正确的模拟服务端。

接手步骤：

1. 用普通嘀嗒清单账号打开 <https://developer.dida365.com/manage>（未登录会去 `dida365.com/signin`）。新建应用。OAuth Redirect URL 填站点源站加 `/api/agenda/oauth/dida365/callback`，控制台文案上限 256 字符。按现有界面，创建后应直接看到 client id / secret，没有审核队列
2. 在已登录的 OpenMos 管理会话里 `PUT /api/agenda/oauth-apps/dida365`，JSON 为 `{ "client_id": "...", "client_secret": "..." }`。设置页没有这个表单。响应不应回显 secret
3. 数据源设置 → 添加数据源 → 嘀嗒清单 → 保存 → 账户卡片点「授权」。授权页应落在 `dida365.com/oauth/authorize`，scope 只有 `tasks:read`
4. 回到面板点「立即同步」。核对：清单被发现（关闭的项目不出现，不会多出一个编造的 inbox）、全天任务只在日期列、带时间的任务在时间列、已完成最多按项目看到文档的 200 条、放弃任务为已取消、下一轮源上删除的任务变成墓碑
5. 若令牌响应没有 `refresh_token`，过期后需要重新点授权。文档只保证 `authorization_code`。若响应里带了 refresh_token，现有一次刷新会用上，这是保底，不是文档承诺的 grant

## 取舍

- 共用工厂而不是第二份适配器，是因为两份官方 markdown 几乎只有域名不同。TickTick 的 `/user`、不分页、不把 -1 当取消，用配置位钉死，避免国际版行为漂移
- 不把 dida365 写进静态六项列表，是为了不改旧验收脚本。代价是只加载 registry、不加载 agenda-http 的脚本看不见它。生产入口会加载
- 身份不调用 `/user`。成员 username 依赖至少有一个能读到 `self=true` 的清单（含 inbox 别名）。空账号且 inbox 成员也没有 self 时，授权会 502，需要重新授权或等账号里有清单
- 已完成任务按文档最多 200 条且不能翻页，更早的已完成项不会进缓存。这是 API 限制，不是本地截断
- 个人 API Token 能打数据接口，但不适合多用户面板，所以没有走那条路

DONE-DIDA365
