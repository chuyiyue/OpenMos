# OpenMos 邮件聚合一期报告（只读）

分支：`feat/mail-aggregation-p1`（基于 `origin/main` `8a1531b`）
范围：CloudMail + Outlook 只读聚合、统一收件箱、跨源搜索（主题/发件人/摘要）、实时拉取正文与沙箱渲染、附件点击流式下载。未合 `main`、未部署、未动生产数据、未贴邮件正文/验证码/密钥。

## 一、接手复核与补齐

复核前任改动与简报逐项对照，整体实现满足一期范围，本次补齐两处防御缺口：

- `src/mail/providers.ts`：CloudMail 详情读取补充 `if (!detail) throw Error("missing")`；附件 `key` 校验补充 `typeof key === "string"` 并拒绝 `.` / `..` 路径段穿越（仍允许合法文件名中含 `..`）
- `public/agenda/config.js`：Outlook 添加/重新授权错误分支补充 `res.data &&` 空值保护，避免异常响应触发 `TypeError`
- 全量核查新增与改动 UI 文案无句号（`。`）结尾

其余复核确认项：
- 只读：无发送/删除/已读回写/星标/归档，无 IMAP/QQ 桥，无新邮件通知，无 MCP `mail_*` 工具
- CloudMail 复用现有连接（`cloudmail_connections`）与 `inboxRead` 正文补齐、429 停补、401 重登逻辑，不复制凭据；自动幂等登记 `cm_<connection_id>`；遵循 `0109` `excluded_accounts` 排除口径
- Outlook 复用 Agenda Microsoft OAuth 与 `agendaFetchSafe` / `readBoundedText` 出站防护（HTTPS 默认端口、拒私网/元数据、重定向逐跳复检、超时、响应大小上限）；令牌与客户端密钥经 `enc1` 密封存储
- 正文/附件不落 D1、不落 R2、不进日志；HTML 正文使用 `<iframe sandbox="" referrerpolicy="no-referrer">` 且加 `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'` 渲染；附件下载流式转发并带 `Content-Disposition: attachment`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store`
- 租约 fencing + generation 快照：并发同步单赢家，旧 `lease_token` 与旧 `generation` 写入被拒
- 墓碑防复活：远端删除/消失标 `deleted_at`；仅当 `excluded.generation >= mail_message.generation` 且 `excluded.modified > max(mail_message.modified, mail_message.deleted_at)` 时允许复活
- UI：侧栏平铺「邮件」入口（`icon-mail`），大标题无面包屑无副标题，三栏桌面与列表/阅读分屏移动端共用组件，骨架屏与空态添加入口齐备

## 二、改动文件清单

新增：
- `migrations/0113_mail.sql`
- `src/mail/providers.ts`
- `src/mail/sync.ts`
- `src/mail/http.ts`
- `public/mail.html`
- `public/mail.js`
- `public/css/mail.css`
- `scripts/mail-vectors.mjs`
- `scripts/mail-layout.mjs`
- `shots-mail-p1/`（6 张截图：`1280-light.jpg`、`1280-dark.jpg`、`390-light.jpg`、`390-dark.jpg`、`390-light-list.jpg`、`390-dark-list.jpg`）
- `REPORT-MAIL-P1.md`

修改：
- `src/index.ts`（挂载 `/api/mail` 与 `/api/mail/*`，位于管理员会话门之后）
- `src/cloudmail/service.ts`（导出内部只读入口 `inboxRead`，透传 `retryAt`、429 立即上抛、401 允许重登）
- `src/agenda/accounts.ts`（过滤 `mail_*` 账户，不混入日程账户列表）
- `src/agenda/agenda-http.ts`（支持 `provider: "outlook"` 创建与授权 URL 生成、导出 `authorizeMail`、OAuth 回调为 `mail_*` 时 303 跳回 `/mail`）
- `src/agenda/oauth.ts`（`mail_*` 使用 `User.Read Mail.Read offline_access` scope，校验返回含 `Mail.Read` 与 `refresh_token`，`remote_account_id` 加 `mail:` 前缀隔离，回调写入 `mail_source` / `mail_account`）
- `public/registry.js`、`public/shell.js`、`public/icons.svg`、`public/style.css`（注册侧栏「邮件」路由、标题、图标与样式）
- `public/settings.js`、`public/agenda/config.js`（数据源卡片标题改为「日程与邮件」，添加弹窗支持「Outlook 邮件」类型，数据源页展示邮件来源列表与授权入口）

## 三、迁移号与表结构

迁移文件：`migrations/0113_mail.sql`（基于 `main` 最大号 `0112` 顺延）

- `mail_source`：来源表
  - 主键 `id`；`kind` CHECK `('cloudmail','outlook')`；`label` 中文备注名
  - `connection_id` UNIQUE FK → `cloudmail_connections(id) ON DELETE CASCADE`
  - `oauth_id` UNIQUE FK → `agenda_accounts(id) ON DELETE CASCADE`
  - CHECK 约束保证 `cloudmail` 必有 `connection_id`、`outlook` 必有 `oauth_id`
  - 状态与同步控制：`status`、`last_sync`、`failures`、`cooldown`、`cursor`、`generation`、`lease_token`、`lease_until`、`created_at`、`updated_at`
- `mail_account`：邮箱表
  - 复合主键 `(source_id, account_id)`，FK → `mail_source ON DELETE CASCADE`
  - 字段：`address`、`display_name`、`enabled`
- `mail_message`：邮件元数据表（无正文/附件字节）
  - 主键 `id`；唯一键 `UNIQUE(source_id, remote_id)`；复合 FK `(source_id, account_id)` → `mail_account ON DELETE CASCADE`
  - 字段：`message_id`、`thread_key`、`sender`、`sender_address`、`recipients`、`subject`、`snippet`（CHECK `length(snippet)<=256`）、`received`、`modified`、`is_read`、`attachments`、`folder`（默认 `'inbox'`）、`deleted_at`、`generation`
  - 索引：`mail_time(received DESC, id DESC)`、`mail_source_time(source_id, received DESC)`、`mail_sender(sender_address)`、`mail_subject(subject)`

## 四、D1 写行数预算与停损常量

- 历史回填窗口：`WINDOW = 90 * 86400000`（90 天）
- 每源每轮消息上限：`MAX_MESSAGES = 40`
- 单轮来源上限：`SOURCE_CAP = 3`
- 单轮估计函数：`estimate(count) = 120 + count * 13`（预留 120 行给租约、OAuth 轮换、中继审计、清理与收尾；每条消息计入表行、唯一键/时间/来源/主题/发件人索引及账号行）
- 单轮 D1 写行数上限：`WRITE_CAP = 2000`（`estimate(40) * 3 = 1920 <= 2000`；超限抛 `limit` 停损并置状态 `limit`、冷却 60s）
- 摘要截断上限：`256` 字符
- 附件流式下载上限：`25 * 1024 * 1024`（25 MiB）
- 自动刷新节流：距上次成功同步 `< 60s` 不重复拉；连续失败 `>= 5` 次置 `stopped` 停损（手动刷新可重试）；429 按 `Retry-After` 冷却；Outlook 401/403 置 `reauth` 停止自动同步直到重新授权
- Cron 开关：`MAIL_CRON = false`（一期不接现有 hourly cron，代码保留开关常量默认关）

## 五、Outlook scope 与用户需做的一步

- OAuth 申请 scope：`User.Read Mail.Read offline_access`（仅作用于 `mail_*` 账户；现有日历/待办仍使用 `User.Read Calendars.Read Tasks.Read offline_access`，不回归）
- 账户隔离：`agenda_accounts.id` 以 `mail_` 开头，`remote_account_id` 加 `mail:` 前缀，可与同一微软账号的日程账户共存而不触发唯一键冲突
- 回调路径：`/api/agenda/oauth/microsoft/callback`（`mail_*` 授权完成后 303 重定向至 `/mail`）

用户需做的步骤：
1. 在 Microsoft Entra ID（Azure）对应应用注册的 **API permissions** 中添加 Microsoft Graph 委托权限 `Mail.Read`（保留 `User.Read` 与 `offline_access`）；若租户策略要求，点击 **Grant admin consent**
2. 确认应用注册的 Redirect URI 已包含 `https://<面板域名>/api/agenda/oauth/microsoft/callback`
3. 确保面板「设置 → 系统 → 数据源 → 日程与邮件」已登记 Microsoft OAuth 应用 `client_id` 与密钥（`client_secret`）
4. 点击添加数据源 → 选择「Outlook 邮件」填写中文备注名，或从 `/mail` 左侧点击「授权 Outlook」完成授权（未授权前如实显示「未授权」）

## 六、验证结果

环境：Node `v22.23.3`

- `node scripts/check.mjs`：`check passed`（全部 CSS 括号/暗色 token 一致、顶层 JS 语法通过）
- `node --check public/agenda/config.js`：通过
- `node --experimental-transform-types scripts/mail-vectors.mjs`：`mail vectors passed`（覆盖自动登记幂等、并发租约、60s 节流、跨源搜索主题/发件人/摘要/地址、附件与正文实时读取不落库、`excluded_accounts` 过滤、墓碑防复活与新修改时间复活、旧 generation/旧租约被拒、90 天窗与写行数预算上限、Outlook OAuth scope 校验与 `state` 防重放、`enc1` 密封、Graph 410 重置/429 冷却/401 停同步）
- `cloudmail-vectors.mjs`：`269 checks, 0 failures`
- `agenda-p0a-vectors.mjs`：`77 checks, 0 failure(s)`
- `agenda-p0b-vectors.mjs`：`92 checks, 0 failure(s)`
- `agenda-p0c-vectors.mjs`：`110 checks, 1 failure(s)` — 唯一失败项为 `FAIL 聚合工具仍在: got false, want true`（HEAD 基线既有问题，按要求未改）
- `agenda-p1-vectors.mjs`：`66 checks, 0 failures`
- `agenda-p2-vectors.mjs`：`41 checks, 0 failure(s)`
- `agenda-dida365-vectors.mjs`：`75 checks, 0 failure(s)`
- TS 类型检查（`npx -y -p typescript tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck src/index.ts`）：仅既有 `src/ssh-probe.ts(17,25): error TS2307: Cannot find module 'cloudflare:sockets' or its corresponding type declarations.`，本分支新增与改动文件零错误
- 截图核验（`shots-mail-p1/`，共约 300 KB，本次未改页面视觉与布局故未重拍）：
  - `1280-light.jpg`（88K）、`1280-dark.jpg`（85K）
  - `390-light.jpg`（22K）、`390-dark.jpg`（22K）
  - `390-light-list.jpg`（38K）、`390-dark-list.jpg`（36K）
  - 均为夹具种子数据，不含真实邮件内容；浅深双主题、桌面三栏、移动列表/阅读切换均正常无横向溢出

## 七、残留与风险

- 本环境未打真实 CloudMail / Microsoft Graph 接口，部署后需由协调员实测：
  - CloudMail 现有两连接同屏列表/详情/附件下载及 `excluded_accounts` 过滤
  - Outlook 授权后 Graph `/me/mailFolders/inbox/messages/delta` 带 `$select`/`$expand`/`$filter`/`$orderby` 在真实租户上的兼容性（若特定租户或个人账号报错需按实测调整参数）
  - 真实 429 `Retry-After`、401 失效提示、多页快照续拉
- 移动端 `390-*-list.jpg` 的 `.mail-sources` 横向栏因状态与按钮竖排而略高并出现可见滚动条（无页面级横向溢出），后续可再做紧凑化微调
- `src/mail/http.ts` 搜索 `LIKE` 未转义 `%`/`_` 通配符（参数化查询，无 SQL 注入风险）
- `src/mail/providers.ts` 的 Graph 详情分支假设 `detail.body` 存在（若缺失由外层 `catch` 返回 502）
- 本期未含：发送/删除/已读回写/星标/归档、IMAP/QQ 桥、新邮件通知、MCP `mail_*` 工具、Cron 自动同步

DONE
