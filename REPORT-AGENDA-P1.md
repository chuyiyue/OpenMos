# REPORT-AGENDA-P1 — 日程与待办聚合网关 P1（CalDAV/iCloud、VTODO、Todoist）

- 分支：`task/agenda-p1`，基底 origin/main `216f41a`（开工前核对一致，未变动）
- 提交：feat 提交见 `git log`（本报告为第二个提交 `docs(agenda): P1 交付报告 REPORT-AGENDA-P1`）
- git 身份核对：`user.name = chuyiyue`，`user.email = 92413270+chuyiyue@users.noreply.github.com`（`git config --local` 已核对）
- 红线遵守：只做到本地提交，**未推分支、未建 PR、未合 main、未部署**（协调员处理）；未删库、未动生产数据、未动设置页 TOTP 的 `data-1p-ignore`（断言核对其出现次数不变）；未自建 CalDAV 服务端、未开发 App；凭据只存 VAULT_KEY 的 enc1: AES-GCM 信封（CalDAV 应用密码 / Todoist API 令牌以密封 JSON 整体落库），代码与库中无明文凭据（断言核对）；出站重试上限沿用 P0-A 出站层（每次同步最多 3 次尝试、429 尊重 Retry-After、退避带上限），未改动；备份口径不变（密文信封不含密钥，导出不可解密）
- 无新增依赖：仓库无 package.json、无 node_modules（P0-D 工作树的 `node_modules` 路径不存在、无法按简报要求核验为真实目录，故未建立符号链接，沿用 P0-D 的既有做法）；wrangler 由 npx 临时拉起 4.173.0，playwright-core 1.65.1 + chromium-1255 复用机器既有缓存

## 交付清单

| 文件 | 内容 |
|---|---|
| `src/agenda/providers/caldav.ts` | 通用 CalDAV 客户端适配器（只接入、不自建服务端）：DAV 发现阶梯（入口 PROPFIND 失败再试 `/.well-known/caldav` → current-user-principal → calendar-home-set → Depth:1 日历列表；入口本身就是日历时单集合直连）；VEVENT / VTODO 按 `supported-calendar-component-set` 实际声明接入（VTODO 不支持就不建 todo 集合）；同步按 `supported-report-set` 实际探测：支持 `sync-collection`（RFC 6578）走 sync-token 增量 + 404 条目删除传播（按资源 URL 回查缓存行拿稳定 key 墓碑），token 失效（410）返回 cursorLost 交引擎清游标后安全重新全量；不支持则显式降级为全量 calendar-query + getctag 未变更判定（ctag 即集合 ETag，未变走 unchanged 不提升 generation）；时间窗与 ICS 同口径（带 RRULE 的主事件保留，例外行挂主事件）；单轮事项上限 5000，出站全走 `http.ts` SSRF 层（仅 https 域名、逐跳重定向校验、8MB 响应上限）；凭据为密封 JSON（服务器地址 + 用户名 + 应用专用密码，iCloud 用 appleid.apple.com 的应用专用密码），运行时解密、不落日志不回显 |
| `src/agenda/providers/todoist.ts` | Todoist 官方 Sync API v9 适配器：projects → 集合（归档/已删项目不接入），items → 待办；增量按官方 API 实际能力走 sync_token（"*" 全量 → 之后增量只回变更与 `item_deleted`），**不假设 webhook 或 per-resource delta**（能力记录里如实标 `webhook: false`）；sync_token 为账户级、每集合各存各的 token，跨集合重复变更靠幂等 upsert 与墓碑吸收；完成状态走 checked/completed_at，截止区分 `due.date`（仅日期，不虚构时间）与 `due.datetime`（精确时间）；跨项目条目按 project_id 过滤；单轮事项上限 5000 |
| `migrations/0083_agenda_p1.sql` | 只追加一列：`agenda_sync_state.capability`（适配器探测到的实际能力 JSON 文本，显式记录降级，不假装支持）；不改 0079–0082 与旧表任何结构 |
| `src/agenda/types.ts` / `src/agenda/sync.ts` | `SyncPage.capabilities`（适配器每页报告实际能力）+ 引擎在完整批次成功提交时随游标一并写入 `agenda_sync_state.capability`（unchanged / 完整快照 / 未收尾三条提交路径都带 fencing 写入，失败不落）；游标仍只在完整批次成功后提交，失败绝不清理缓存 |
| `src/agenda/providers/registry.ts` | Provider Registry 注册 `caldav`、`todoist`（授权方式 credentials、能力声明、配置表单字段），`/api/agenda/providers` 自动带出 |
| `src/agenda/accounts.ts` | ① `credentials` 授权方式的账户创建：按适配器声明字段收齐 → 整体密封为 enc1: JSON（secret 字段只写不读，接口不回显明文）；CalDAV 服务器地址过 SSRF 域名校验 ② **防循环**：`isAggregateFeedUrl` / `assertNotAggregateFeedInput`——OpenMos 聚合订阅输出（`/agenda/feed/:token.ics` 与旧 `/cal/:token.ics`）不允许登记为 ICS 输入或 CalDAV 服务器地址，路径形态命中即拒 ③ `verifyAccountCredentials`：凭据型数据源验证 + 发现（失败置 auth_status=error 不动缓存，成功置 ok 并立即发现集合） |
| `src/agenda/migrate.ts` | 旧镜像迁移同样防循环：指向自身聚合订阅输出的旧镜像跳过不迁移并写标记防复活 |
| `src/agenda/agenda-http.ts` | POST accounts 支持 config 透传；`POST /api/agenda/accounts/:id/authorize` 对凭据型数据源做验证 + 发现（与 OAuth 授权同一端点、记审计）；手动同步对 OAuth 与凭据型账户都先做隐式发现 |
| `src/agenda/items.ts` | `/api/agenda/sources` 带出 `capability`（面板可如实看到实际能力与降级） |
| `public/agenda.js` / `public/agenda/sources.js` | 数据源设置新增 CalDAV / Todoist 入口：添加数据源对话框类型下拉含 CalDAV / iCloud 日历与 Todoist，条件字段切换（CalDAV：服务器地址 / 用户名 / 应用专用密码；Todoist：API 令牌），创建后自动验证并提示发现结果；账户卡片凭据型数据源显示「验证」按钮；集合卡片显示「实际能力」事实（增量 sync-token / 全量 + ETag（无增量）/ 含 VTODO / 无 webhook）；文案句尾无句号（断言核对） |
| `scripts/agenda-p1-vectors.mjs` | P1 验收断言 68 项（真实 src 代码 + node:sqlite 假 D1 + 注入 fetch 模拟协议形态正确的 CalDAV 服务端与 Todoist API） |
| `scripts/agenda-p1-walkthrough.mjs` | 本地 Worker + Playwright 走查脚本（桌面 1750px + 移动 390px） |
| `acceptance-shots-agenda-p1/` | 走查截图 7 张（桌面数据源页 / CalDAV 对话框 / Todoist 对话框 / 账户创建验证结果，移动端同套） |
| `scripts/agenda-p0{a,b,c,d}-vectors.mjs` | 回归脚本按 P1 schema 更新：迁移列表追加 0083（capability 列为引擎提交路径所需）；注册表断言按既有惯例随注册表扩展更新为五适配器（P0-A 脚本原有注释即此口径） |

## 验收项对照

1. **发现集合**（CalDAV）：/.well-known 阶梯 → principal → home-set → 日历列表断言通过；VTODO 支持的日历同时建 calendar + todo 两个集合，不支持的只建 calendar；Todoist 项目发现断言通过（归档项目不接入）。
2. **只读同步**（CalDAV）：sync-token 首轮全量（游标与能力记录在完整批次成功后提交）、增量只含变更、404 条目删除墓碑、410 游标清空后安全全量重同步（墓碑行复活）、重复规则主事件 + 例外挂接、时间窗外事件过滤；降级路径：无 sync-collection 的服务全量 + ctag unchanged（不提升 generation），ctag 变化后全量重拉并按 generation 墓碑缺失。
3. **只读同步**（Todoist）：官方 Sync API sync_token 全量 → 增量（更新覆盖、item_deleted 墓碑）、跨项目条目过滤、仅日期截止不虚构时间、完成状态与完成时间传播；未假设 webhook 或 delta（能力记录如实 `webhook: false`）。
4. **能力降级显式记录**：三种能力形态断言 `agenda_sync_state.capability` 内容——`{"provider":"caldav","incremental":true,"mode":"sync-token"}`、`{"provider":"caldav","incremental":false,"mode":"etag-full"}`、`{"provider":"todoist","incremental":true,"mode":"sync-token","webhook":false}`；面板 `/api/agenda/sources` 与设置页如实展示「实际能力」。
5. **凭据安全**：CalDAV 应用密码与 Todoist API 令牌只落 enc1: 信封（断言库内与接口响应均无明文）；缺必填 / 非 https / IP 与内网地址被拒（沿用 SSRF 口径）；VAULT_KEY 未配置时拒绝创建而不是退化明文。
6. **防循环**：聚合 feed 令牌（`/agenda/feed/:token.ics`、`/cal/:token.ics`）登记为 ICS 输入、CalDAV 服务器地址均 400 拒绝；旧镜像迁移指向自身输出时跳过并写标记；普通订阅地址不受误伤。
7. **UI（DESIGN.md 口径）**：添加数据源对话框与账户卡片走查通过（类型选项、条件字段切换、验证按钮、验证失败提示）；新增文案句尾无句号（断言核对）；`data-1p-ignore` 出现次数不变（红线断言）。
8. **回归**：`node scripts/check.mjs` 通过；P1 断言 68/68；P0-A 80/80、P0-B 92/92、P0-C 105/105、P0-D 63/63、`agenda-p0d-backup.mjs` 自检 PASS——全绿。
9. **构建**：`npx wrangler@4.173.0 deploy --dry-run` 通过（69 静态资源，约 1294 KiB / gzip 263 KiB，DB/Vectorize/AI/ASSETS 绑定识别正常），仅 dry-run 未真实部署；新增 TS 文件过 tsc --noEmit --strict（存量 P0 文件在严格模式下的既有报错不属于本线基线，未改动）。
10. **本地 Worker + Playwright 走查**（`wrangler dev --local`，本地 D1 复用 P0-D 工作树状态并应用 0083；`acceptance-shots-agenda-p1/` 7 张截图）：桌面与移动端 16/16 通过——登录 → 数据源设置 → 添加数据源对话框含五类型 → CalDAV/Todoist 字段切换 → 创建 CalDAV 账户（不存在主机，验证走失败路径）→ 账户卡片「验证」按钮与异常状态；本地 D1 核对：账户凭据为 enc1:、验证失败置 auth_status=error、审计记录「凭据验证失败（走查 CalDAV）：网络错误…」与「添加了数据源账户（caldav）」。

## 已知限制（如实）

1. CalDAV `sync-collection` 的服务端截断（RFC 6578 允许）无法在协议外探测；单轮以 5000 条与 8MB 响应为硬上限，超限拒绝整轮并在下轮重试，与 ICS 适配器同口径。
2. 适配器 XML 读取是面向 DAV multistatus 固定形态的定向解析（不做通用 XML 解析、不展开外部实体、不解析数字字符引用）；第三方文本一律按纯文本处理，落库与前端渲染另有转义。
3. `sync-collection` REPORT 增量页只含变更，故引擎走「未收尾」提交路径（只提交游标不动 generation）——与 Google/Microsoft 增量同口径；缺失删除仅在完整快照或显式 404 条目时发生。
4. CalDAV 服务器地址在重定向后仍会带 Basic 凭据跟随（DAV 发现的常规行为，重定向每一跳仍过 SSRF 域名校验）。
5. P0 回归脚本的迁移列表与注册表断言已按 P1 schema/注册表更新（前者为引擎 capability 列所需，后者沿用 P0-A 脚本注释声明的随线扩展口径）；断言语义未放松。
6. 每轮同步对每个 CalDAV 集合多一次 Depth:0 PROPFIND 能力探测（换取如实降级记录）；同步间隔 60 分钟下出站预算可忽略。

## 未验证事项（如实）

1. **真实 CalDAV / iCloud / Todoist 账户端到端未做**——无真实凭据（iCloud 应用专用密码、CalDAV 服务端、Todoist API 令牌都需 Roye 配置）；等她配好后走「数据源设置 → 添加数据源 → 验证」补真实 E2E。本轮全部同步验证基于协议形态正确的模拟服务端 + 假 D1 + 本地 Worker，**不宣称真实账户已验证**。
2. **真机（手机）日历联动验证未做**——按方案 §4.1 与简报口径，手机账户联动以协议级验证 + 文档为准（只读聚合 ICS 订阅 P0-C 已交付，Android/iOS 经 Google/Outlook/CalDAV 账户或订阅消费该链接，刷新周期由客户端控制，不承诺实时提醒）；真机验证等 Roye 用她的手机做，本轮**不宣称已在真机验证**。
3. 生产部署与生产 D1 迁移未做（本线只到本地提交，合 main / 部署 / `wrangler d1 migrations apply hivemos --remote` 由协调员走；0083 部署后需手动应用，迁移落地核对只做只读查询）。

DONE
