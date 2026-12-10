# REPORT-AGENDA-P0A — 日程与待办聚合网关 P0-A

- 分支:`task/agenda-p0a`(基底 main `1883016`,开线前核对一致)
- 范围:方案 §14 P0-A——新数据模型、Provider Registry、同步引擎、ICS 适配器
- 红线遵守:未推分支、未建 PR、未合 main、未部署;旧表未动、原生 CRUD 未改、无新增依赖、无权限/凭据逻辑削弱

## 交付清单

| 文件 | 内容 |
|---|---|
| `migrations/0079_agenda.sql` | agenda 全套模型:`agenda_accounts`、`agenda_collections`、`agenda_events`、`agenda_todos`、`agenda_sync_state`、`agenda_pins`、`agenda_reminder_rules`、`agenda_reminder_jobs`、`agenda_delivery_log`,外加 `agenda_meta`(引擎键值,存迁移防复活标记)。编号 0079(现有最大 0078,有两个 0078 文件,未冲突) |
| `src/agenda/types.ts` | 标准化事件/待办、SyncPage/SyncInput、错误分类 `AgendaError`(auth/forbidden/rate_limited/network/server/parse/ssrf…) |
| `src/agenda/credentials.ts` | 凭据密封:只存 VAULT_KEY 的 `enc1:` AES-GCM 信封;密钥缺失/不可解一律按需重新授权处理,不退化明文 |
| `src/agenda/http.ts` | 出站层:带上限重试 + SSRF 校验(见下) |
| `src/agenda/providers/provider.ts` | 适配器契约(方案 §5 接口:capabilities / discover / sync / checkConnection) |
| `src/agenda/providers/registry.ts` | Provider Registry:授权方式、能力、配置表单字段、适配器注册与查询;新增服务只需在此注册 |
| `src/agenda/providers/ics.ts` | ICS 适配器:HTTPS 拉取、ETag/Last-Modified 协商(304 不算新快照)、复用 `src/calendar.ts` 的解析/重复规则/时区能力、时间窗过滤但保留 RRULE 主事件 |
| `src/agenda/sync.ts` | 同步引擎:租约 + fencing token、generation 全量快照标记、幂等 upsert、游标成功后才提交、失败退避、扫描入口 |
| `src/agenda/migrate.ts` | 旧镜像订阅迁移:只读旧表,映射为 agenda 账户/集合,幂等,数据不搬迁(第一轮聚合同步自拉全量,避免重复导入) |
| `src/index.ts` | `scheduled()` 里挂迁移 + 聚合扫描入口(共 3 行新增调用 + 注释,与旧镜像同步并行,P0-B/C 切换时下线) |
| `scripts/agenda-p0a-vectors.mjs` | P0-A 验收断言(node:sqlite 假 D1 + 真实源码,沿用本仓 vectors 惯例) |

## 验收项逐条核对(方案 §14 P0-A)

三项验收都以 `node scripts/agenda-p0a-vectors.mjs` 对真实 `src/agenda` 代码 + 真实迁移 SQL 断言,**80 项断言全部通过**:

1. **现有订阅迁移**(`migrate.ts`)
   - 旧 `calendars` 里 kind='mirror' 的订阅映射为 ics 账户 + 日历集合 + 同步状态;重复执行迁移无新增行、不复活已删账户(`agenda_meta` 标记);旧表逐字节未动(断言比对新旧行)。
   - 凭据只存 `enc1:` 密文,密文里搜不到明文 URL;VAULT_KEY 未配置时不迁移、不落任何明文(留待密钥配好后下一轮 cron 补)。
2. **重复同步无重复**(`sync.ts` + `ics.ts`)
   - 唯一键落在非 NULL 的 `remote_key`(`uid|master`、`uid|<RECURRENCE-ID 毫秒>`)上,避开 SQLite 唯一索引 NULL 漏洞;全量重拉走 `ON CONFLICT DO UPDATE` 幂等 upsert。
   - 断言覆盖:首轮全量 4 行 → 304 未变更 → 重拉全量后仍 4 行、按 remote_key 计数无重复;例外行正确回填 `recurrence_of` 且不重复。
3. **失败保留缓存**(`sync.ts`)
   - 断言覆盖 5xx、网络错误、401、403、429 三连:失败后事件缓存逐行原样保留,`last_success_at` 不被失败覆盖;`failure_count` 递增、错误码落库、`next_sync_at` 指数退避加抖动(封顶 24h;限流至少 30 分钟);租约在失败后也释放。
   - generation 语义:只有完整快照成功提交后才把旧 generation 行标记 `deleted_at`(断言:快照变短后旧事件被墓碑;304 与失败路径都不墓碑)。
   - 401 → 账户 `auth_status='reauth'`(提示重新授权);403 → `forbidden`(权限不足);并发同步只有一方拿租约,另一方让位不重复出站。

## 出站重试与停损(方案 §7.2,Roye 的 CF 配额红线)

- 每次远端请求最多 **3 次尝试**(`AGENDA_FETCH_MAX_ATTEMPTS`),重定向最多 3 跳且每跳重新过 SSRF 校验。
- **429 尊重 Retry-After**(秒数或 HTTP 日期,封顶 20 秒单次等待);断言验证按 Retry-After 重试后成功、三连 429 到上限后失败并退避 ≥ 30 分钟。
- 网络错误与 5xx:指数退避 400ms 基数、封顶 8s,加随机抖动。
- 401:先给适配器一次刷新令牌机会(P0-B OAuth 挂钩 `onUnauthorized`),刷新不了按 auth 失败提示重新授权;403 不重试,直接权限不足。
- 单轮扫描最多处理 5 个集合(`AGENDA_SWEEP_BATCH`),upsert 按 50 条 D1 batch 分批,分页最多 10 页,超限提交已完成批次留待下轮。

## SSRF 口径(方案 §12)

- 仅 HTTPS、默认端口、无 userinfo;**订阅地址一律要求域名**——环回/内网/链路本地/CGNAT/云元数据、公网 IPv4/IPv6 字面量、十进制(2130706433)与十六进制(0x7f.0.0.1)编码、`*.localhost/.local/.internal` 全部拒绝(断言逐条覆盖,含 `::ffff:127.0.0.1` 映射)。
- 已知局限(如实说明):Workers 无法在 fetch 前拿到 DNS 解析结果做逐 IP 校验;本仓按方案 §12 的口径做域名层校验 + 手动重定向逐跳校验。生产出口在 Cloudflare 边缘,本就不可达自内网;若未来要求更强保证,方案预留了可信域白名单/受控出口路线。
- 响应体上限 8MB(content-length 预检 + 实际字节封顶);单快照条目上限 5000,超限整轮拒绝,不悄悄截断。

## 不动与不破坏

- `0006_calendar.sql`、`0008_tasks.sql` 与 `calendars`/`events`/`tasks` 旧表零改动;`tasks.ts`/`tasks-http.ts`/`calendar-http.ts` 未触碰;页面未动(P0-C 再做)。
- 唯一改动的既有文件是 `src/index.ts`(新增两段 try/catch 调用,处于既有 `cronSweepDue` 门控内),API 路由与 MCP 契约零改动。
- 无新增依赖(wrangler 是经 npx 临时拉起做校验,仓库无 package.json,未引入任何依赖)。

## 验证结果

- `node scripts/check.mjs`:**通过**(CSS/JS 全绿)。
- `node scripts/agenda-p0a-vectors.mjs`:**80 checks, 0 failure(s)**。
- `npx wrangler deploy --dry-run`:**通过**(wrangler 4.173.0,58 个 assets、1078.91 KiB、绑定 DB/AI/Vectorize/ASSETS 均识别,exit 0)。注:本机未全局安装 wrangler,npx 按需拉起,非仓库依赖。

## 已知取舍与未验证事项(如实)

1. **迁移期双拉**:P0-A 期间旧镜像同步(`syncDueMirrors`)与新聚合同步并行,同一订阅地址在每轮 sweep 会被拉两次(旧表一次、新表一次)。这是"不动现有功能"与"新线落地"之间的临时代价,数据量小、每轮一次,P0-B/C 下线旧线时消除。聚合扫描节奏取了方案 5–60 分钟区间的上限(60 分钟),以压低出站配额。
2. **未做真实端到端**:全部断言在 node:sqlite 假 D1 + 注入 fetch 下运行,未连真实 D1、未对真实 https 订阅源拉取、未部署。Workers 环境下 `db.batch`/`ON CONFLICT` 语义与 D1 一致,但首次部署后建议手动触发一轮 sweep 观察日志。
3. **类型检查**:`wrangler --dry-run` 只做打包(esbuild 级),仓库无 tsconfig/tsc;类型正确性以 vectors 脚本实际运行验证为准。
4. `agenda_pins`/`agenda_reminder_rules`/`agenda_reminder_jobs`/`agenda_delivery_log` 本阶段只落模型(P0-A 范围),倒数日与提醒调度在 P0-C。

提交:`git commit` 于本地分支 `task/agenda-p0a`,身份 `92413270+chuyiyue@users.noreply.github.com`。未推送、未建 PR、未合 main、未部署,等 Roye 说「继续」再走。

DONE-AGENDA-P0A
