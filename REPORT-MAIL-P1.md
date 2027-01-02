# OpenMos 邮件板块一期定版报告（只读聚合 + 日程并入 + 共用数据源 + CloudMail 管理迁入）

分支：`feat/mail-aggregation-p1`（基于 `origin/main` `8a1531b`）
范围：邮件聚合一期（CloudMail + Outlook 只读统一收件箱、跨源搜索、实时正文沙箱渲染、附件流式下载）及三条定版补齐（日程并入邮件板块、日程与邮件共用 OAuth/CloudMail 数据源、CloudMail 连接与授权管理迁入邮件板块数据源页）。未合 `main`、未部署、未动生产数据，报告不含邮件正文、验证码或密钥。

## 一、三条定版落地形态

### 1. 日程并入邮件板块（侧栏单入口）
- 侧栏主导航仅保留唯一「邮件」入口（`/mail`，`icon-mail`），删除原独立「日程与待办」侧栏入口。
- 邮件板块顶栏采用与全站一致的胶囊页签（`.page-tabs` 提升至顶栏切换条，配齐语义图标）：**邮件 / 日程 / 数据源**（`/mail`、`/mail?tab=agenda`、`/mail?tab=sources`）。
- 日程页签直接嵌入复用现有 `public/agenda.js` 与 `public/agenda/*.js`（`window.AgendaPage.mount(host, { embedded: true })`），不复制业务逻辑；原有概览（重要日期倒数、今日安排、近期安排、逾期待办）、日历（月视图与议程视图）、待办（状态与来源筛选）、数据源只读概览、事项详情侧滑面板、置顶与三级提醒规则完整保留。
- 处于日程页签或数据源页签时，侧栏「邮件」入口保持高亮，顶栏标题统一为「邮件」，浏览器前进/后退与子视图参数（`view=overview|calendar|todos|sources`）双向同步。

### 2. 日程与邮件共用数据源（移除 `mail_*` 隔离账户）
- 彻底删除上一版 `mail_*` 隔离账户、`mail:` 远端账户前缀、仅邮件 scope 分支以及添加弹窗中的独立「Outlook 邮件」类型。
- **Microsoft 共用连接与合并 scope**：在「邮件 → 数据源」只建一条 Microsoft 账户，授权时合并请求只读权限：
  `User.Read Calendars.Read Tasks.Read Mail.Read offline_access`
  日程/待办与 Outlook 邮件共用同一条 `agenda_accounts` / `agenda_oauth_tokens`（`enc1` 密封 `refresh_token`），`mail_source.oauth_id` 指向同一 `agenda_accounts.id`。
- **已有连接补齐权限**：当已有 Microsoft 账户 `auth_status = 'ok'` 但令牌 scope 缺少 `Mail.Read` 时，`GET /api/agenda/accounts` 标记 `mail_scope_status: "needs_reauth"`，`GET /api/mail` 标记 `status: "reauth"`、`mail_scope_missing: true`；数据源卡片显示状态徽标「需补齐邮件权限」（长说明折叠于 `ⓘ`）与主按钮「重新授权」。用户对原连接点一次「重新授权」完成回调后，自动幂等建立/更新 `mail_source` 与 `mail_account`，不产生第二条账户；账户暂停/恢复/断开与邮件源同步联动。
- **Google 共用口径**：保持同一条 Google OAuth 连接在数据源页一处管理，不为邮件新建第二条连接；本期无 Gmail 适配器，严格遵循最小权限原则不申请未使用的 Gmail scope（`scope` 保持 `openid email profile calendar.readonly tasks.readonly`）。后续二期接入 Gmail 时，只需与 Microsoft 同理扩展合并只读 scope 并对同一连接点一次重新授权。
- **CloudMail 共用口径**：`mail_source` 通过 `connection_id` 外键引用 `cloudmail_connections(id)`，共用同一连接凭据与 `excluded_accounts` 邮箱排除范围，不复制凭据。

### 3. CloudMail 管理迁入邮件板块数据源页
- CloudMail 的添加连接、编辑连接、身份校验测试、启停、删除、拉取并勾选排除邮箱（`excluded_accounts`）、四分类 Agent 授权矩阵，完整迁入「邮件 → 数据源」（`/mail?tab=sources#cloudmail`）。
- 邮件板块「数据源」页签成为唯一集中管理处：上方管理 CloudMail 连接与 Agent 授权矩阵，下方管理 Microsoft / Google / ICS / CalDAV / Todoist / TickTick / 嘀嗒清单账户、日历与清单开关、显示与提醒规则、只读订阅输出及 OAuth 应用登记。
- UI 清理核查：清除卡片、空态及弹窗中的解释性副行小字、开发期批注与代码标识（不露 `Mail.Read` 等代码名），长说明统一折进 `ⓘ` 气泡（`.agenda-hint` / `.cm-i`），OAuth 回调地址改为只读输入框，全量触及文案无句号结尾。

## 二、旧入口删除清单与旧深链处理

### 旧入口删除清单
- `public/registry.js`、`public/shell.js`：移除侧栏 `agenda`（「日程与待办」）模块条目与 `/agenda*` 前端路由根。
- `public/mcp-skills.html`、`public/mcp-skills.js`：移除 `/mcp-skills-cloudmail.js` 脚本引入、API 页签内的 CloudMail 分区，以及「添加 API」弹窗中的 `CloudMail` 预设鉴权选项。
- `public/settings.html`、`public/settings.js`：移除「系统设置 → 数据源」中的「日程与邮件」卡片与 `/agenda/*` 脚本引入。盘点去向：`/settings/system/sources` 仅保留与日程/邮件无关的两项系统数据源（`Auth 验证码`、`模型用量 · tokens.ci`），日程/邮件/OAuth/CloudMail 数据源全部归口 `/mail?tab=sources`，无重复入口。
- `src/agenda/agenda-http.ts`、`src/agenda/oauth.ts`、`src/agenda/accounts.ts`、`public/agenda/config.js`：移除 `provider: "outlook"` 创建分支、`mail_*` 过滤/前缀分支及旧邮件来源列表区块。

### 旧深链重定向与兼容
- 服务端 `src/index.ts`（`LEGACY_REDIRECTS`，301 永久重定向并保留查询参数）：
  - `/agenda`、`/agenda.html`、`/agenda/overview` → `/mail?tab=agenda`
  - `/agenda/calendar` → `/mail?tab=agenda&view=calendar`
  - `/agenda/todos` → `/mail?tab=agenda&view=todos`
  - `/agenda/sources` → `/mail?tab=sources`
- 静态页兜底 `public/agenda.html`：首帧脚本按子路径与 `#hash` 同步 `location.replace` 到 `/mail?tab=agenda`（带 `view`）或 `/mail?tab=sources`。
- 浏览器端 hash 旧链重定向：
  - `/mcp-skills/api#cloudmail` → `/mail?tab=sources#cloudmail`
  - `/settings*#cloudmail`、`#connections-cloudmail` → `/mail?tab=sources#cloudmail`
  - `/settings/system/sources#agenda`、`#connections-agenda` → `/mail?tab=sources`
- 站内跳转更新：`src/system-http.ts` 服务状态卡跳 `/mail?tab=sources#cloudmail` 与 `/mail?tab=sources`；`public/index.js` 逾期待办告警跳 `/mail?tab=agenda&view=todos`。

## 三、用户需做的一步（升级已有 Microsoft 连接）

1. 在 Microsoft Entra ID（Azure）对应应用注册的 **API permissions** 中添加 Microsoft Graph 委托权限 **`Mail.Read`**（保留原有 `User.Read`、`Calendars.Read`、`Tasks.Read`、`offline_access`）；若租户策略要求管理员同意，点击一次 **Grant admin consent**。回调地址保持现有 `https://<面板域名>/api/agenda/oauth/microsoft/callback` 不变。
2. 打开面板「邮件 → 数据源」，在已有 Microsoft 账户卡片上点击一次 **「重新授权」** 完成合并授权，即可同时用于日程与邮件（**不要新建第二条 Microsoft 连接**）。

## 四、MCP `tools/list` 不变证据与工具计数

- `src/mcp.ts`、`src/cloudmail/template.ts`、`src/cloudmail/service.ts` 的 MCP 动态工具注册、工具命名、参数 schema、权限域（`external.read` / `external.write`）与四分类授权矩阵（`read_account`、`read_admin_mail`、`edit_user`、`edit_admin`）均未改动。
- 工具计数口径：
  - 每条启用的 CloudMail 连接定义固定 **`17` 个操作**（`identity`、`list_email`、`send_email`、`delete_email`、`list_accounts`、`add_account`、`delete_account`、`list_users`、`add_user`、`set_user_status`、`delete_users`、`list_all_email`、`delete_all_email`、`list_reg_keys`、`add_reg_key`、`reg_key_history`、`delete_reg_keys`）。
  - 对于 `edgemail` 与 `warpmail` 两条连接：四分类全授权时 `tools/list` 暴露 **`34` 个动态工具**（`edgemail_*` `17` 个 + `warpmail_*` `17` 个）；仅授予两项只读分类（`read_account` + `read_admin_mail`）时每连接暴露 `4` 个工具、双连接共 **`8` 个动态工具**。
  - 本期新增 `mail_*` MCP 工具数为 **`0`**。
- 验证证据：`scripts/cloudmail-vectors.mjs`（269 项检查全过）与 `scripts/mail-vectors.mjs`（实测 `edgemail` + `warpmail` 添加、编辑、`excludedAccounts` 保存、四分类授权展开及 `cloudMailTools` 返回 34 个工具名逐一核对一致）。

## 五、迁移表结构与 D1 写行数预算

### 迁移 `migrations/0113_mail.sql`
- `mail_source`：主键 `id`；`kind` CHECK `('cloudmail','outlook')`；`label`；`connection_id` UNIQUE FK → `cloudmail_connections(id) ON DELETE CASCADE`；`oauth_id` UNIQUE FK → `agenda_accounts(id) ON DELETE CASCADE`；同步与租约控制列 `status`、`last_sync`、`failures`、`cooldown`、`cursor`、`generation`、`lease_token`、`lease_until`、`created_at`、`updated_at`。
- `mail_account`：主键 `(source_id, account_id)`，FK → `mail_source ON DELETE CASCADE`；`address`、`display_name`、`enabled`。
- `mail_message`：主键 `id`；唯一键 `UNIQUE(source_id, remote_id)`；复合 FK `(source_id, account_id)` → `mail_account ON DELETE CASCADE`；元数据列（不含正文/附件字节，`snippet` 长度上限 256）及 `deleted_at`、`generation`；索引 `mail_time`、`mail_source_time`、`mail_sender`、`mail_subject`。

### D1 写行数预算与停损常量
- 历史回填窗口：`WINDOW = 90 * 86400000`（90 天）
- 每源每轮消息上限：`MAX_MESSAGES = 40`
- 单轮来源上限：`SOURCE_CAP = 3`
- 单轮写行数估算：`estimate(count) = 120 + count * 13`（预留 120 行给租约、令牌轮换、审计与收尾；每封邮件含主表、4 个二级索引、唯一索引及邮箱行）
- 单轮 D1 写行数硬上限：`WRITE_CAP = 2000`（`estimate(40) * 3 = 1920 <= 2000`，超限立即抛 `limit` 停损并置状态 `limit`、冷却 60s）
- 附件流式下载上限：`25 MiB`；自动刷新节流：`60s`；连续失败停损：`>= 5` 次置 `stopped`；429 按 `Retry-After` 冷却；401/403 置 `reauth` 停同步；Cron 自动同步开关：`MAIL_CRON = false`（默认关闭，不挂现有 hourly cron）。

## 六、改动文件清单（相对 `origin/main`）

新增：
- `migrations/0113_mail.sql`
- `src/mail/providers.ts`、`src/mail/sync.ts`、`src/mail/http.ts`
- `public/mail.html`、`public/mail.js`、`public/css/mail.css`
- `scripts/mail-vectors.mjs`、`scripts/mail-layout.mjs`
- `shots-mail-p1/`（15 张截图，总计约 660 KB）
- `REPORT-MAIL-P1.md`

修改：
- `src/index.ts`（挂载 `/api/mail*` 及 `/agenda*` 301 旧深链重定向）
- `src/cloudmail/service.ts`（导出内部只读入口 `inboxRead`）
- `src/agenda/oauth.ts`（Microsoft 合并只读 scope、`hasMailReadScope` / `readAccountTokenScope`、回调自动幂等登记 `mail_source` / `mail_account`）
- `src/agenda/accounts.ts`（`listAccounts` 计算 `mail_scope_status`，断开账户联动清理 `mail_source`）
- `src/agenda/agenda-http.ts`（透传 `env` 给 `listAccounts`、`authorizeMail` 复用共用 Microsoft 账户授权）
- `src/system-http.ts`（系统状态页 CloudMail 与日程数据源链接指向 `/mail?tab=sources`）
- `public/registry.js`、`public/shell.js`、`public/icons.svg`、`public/style.css`、`public/index.js`（侧栏唯一「邮件」入口、顶栏页签图标、样式与告警深链）
- `public/agenda.html`、`public/agenda.js`、`public/agenda/sources.js`、`public/agenda/config.js`、`public/agenda/overview.js`、`public/agenda/calendar.js`、`public/agenda/todos.js`、`public/agenda/reminders.js`（日程页嵌入挂载、共用数据源状态展示、解释性小字清理并折进 `ⓘ`）
- `public/mcp-skills.html`、`public/mcp-skills.js`、`public/mcp-skills-cloudmail.js`（CloudMail 管理区从 MCP 页迁入邮件板块数据源页，弹窗说明小字折进 `ⓘ`）
- `public/settings.html`、`public/settings.js`（系统设置数据源页移除日程与邮件区，保留旧 hash 跳转兼容）

## 七、验证结果

环境：Node `v22.23.3`

- `node scripts/check.mjs` 及 `node --check public/agenda/*.js`：全部通过（CSS 括号/暗色 token 一致、全部前端脚本语法通过、新增与改动 UI 文案零句号结尾）。
- `node --experimental-transform-types scripts/mail-vectors.mjs`：`mail vectors passed`（覆盖自动登记幂等、并发租约 fencing、60s 节流、跨源搜索、正文与附件流式读取不落库、`excluded_accounts` 过滤、墓碑防复活、90 天窗与写行数预算上限、Microsoft 合并 scope 校验、缺 `Mail.Read` 标记 `needs_reauth`、同一连接重新授权建立 `mail_source` 且日程账户不重复、账户暂停/断开联动、禁用旧 `provider:"outlook"` 隔离创建、Google 不申请 Gmail scope、`/agenda*` 301 重定向、CloudMail 添加/编辑/`excludedAccounts`/四分类授权矩阵保存及 `edgemail`/`warpmail` 34 个 MCP 工具不变）。
- `scripts/cloudmail-vectors.mjs`：`269 checks, 0 failures`。
- `scripts/agenda-p0a-vectors.mjs`：`77 checks, 0 failure(s)`。
- `scripts/agenda-p0b-vectors.mjs`：`92 checks, 0 failure(s)`。
- `scripts/agenda-p0c-vectors.mjs`：`110 checks, 1 failure(s)`（唯一失败为基线既有 `FAIL 聚合工具仍在: got false, want true`，未受本分支影响，按要求不改）。
- `scripts/agenda-p1-vectors.mjs`：`66 checks, 0 failures`。
- `scripts/agenda-p2-vectors.mjs`：`41 checks, 0 failure(s)`。
- `scripts/agenda-dida365-vectors.mjs`：`75 checks, 0 failure(s)`。
- 关联回归向量：`repo-storage-vectors.mjs`（70/70）、`repo-storage-ui-vectors.mjs`（23/23）、`system-version-vectors.mjs`（11/11）、`auto-skill-vectors.mjs`（99/99）全部通过。
- TypeScript 类型检查（`tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck src/index.ts`）：仅基线既有 `src/ssh-probe.ts(17,25): error TS2307: Cannot find module 'cloudflare:sockets'` 1 条，本分支新增与修改文件零新增错误。
- 布局与截图验收（`scripts/mail-layout.mjs` → `shots-mail-p1/`）：
  - 旧入口移除断言通过（`/mcp-skills/api` 无 CloudMail 区、侧栏无 `agenda` 独立入口、`/settings/system/sources` 无日程与邮件区且保留 Auth 与 tokens.ci）。
  - 邮件板块内 CloudMail 编辑拉取邮箱排除与授权矩阵勾选提交断言通过。
  - 页面可见文本零违规批注/代码标识断言通过、1280 与 390 浅深双主题零横向溢出、零控制台报错。
  - 截图清单（全部为夹具种子数据，不含真实邮件）：
    - 邮件阅读与侧栏单入口：`1280-light.jpg`、`1280-dark.jpg`、`390-light.jpg`、`390-dark.jpg`
    - 移动端邮件列表：`390-light-list.jpg`、`390-dark-list.jpg`
    - 日程页签：`1280-light-agenda.jpg`、`1280-dark-agenda.jpg`、`390-light-agenda.jpg`、`390-dark-agenda.jpg`
    - 数据源页签与 CloudMail 弹窗：`1280-light-sources.jpg`、`1280-dark-sources.jpg`、`390-light-sources.jpg`、`390-dark-sources.jpg`、`1280-light-cloudmail-dialog.jpg`

## 八、残留与风险

- 本环境仅用本地夹具验证，部署后需由协调员在生产环境实测：
  - Azure 应用补充 `Mail.Read` 并对现有 Microsoft 连接点一次「重新授权」后，日程/待办同步与 Outlook 邮件 Graph delta（含 `$select`/`$expand`/`$filter`/`$orderby`）同屏正常。
  - CloudMail 现有 `edgemail` / `warpmail` 两连接在邮件页列表、实时正文、附件下载与 `excluded_accounts` 排除范围的一致性。
- 搜索基于 SQLite `LIKE` 参数化匹配（未单独转义 `%`/`_` 通配符，无注入风险）。
- 本期范围不含：发信/删信/已读回写/星标/归档、Gmail 适配器、IMAP/QQ 桥、新邮件通知、MCP `mail_*` 工具、Cron 自动同步。

DONE
