# REPORT-CLOUDMAIL-MOVE

- 分支：`task/cloudmail-mcp-move-accent`
- 基线：`e0c941b`（`origin/main`）
- 主变更提交：`bf6d542`（含代码、迁移、测试与截图）
- 作者/提交者邮箱：`92413270+chuyiyue@users.noreply.github.com`
- 未合 `main`、未部署、未动生产数据

---

## 一、改了什么

### 1. CloudMail 搬家与盘点
- **盘点结果（基线 `e0c941b`）**：
  - CloudMail 配置界面已位于「MCP 与 Skills」→ API 页签（`public/mcp-skills-cloudmail.js`，锚点 `/mcp-skills/api#cloudmail`）。
  - 系统设置（`public/settings.html` / `public/settings.js`）与数据源（`/settings/system/sources`）均已无 CloudMail 配置入口，无重复入口。
  - 系统状态页缺口跳转（`src/system-http.ts:176`）已指向 `/mcp-skills/api#cloudmail`。
  - `public/settings.js:668` 仅保留系统状态卡片图标映射（`cloudmail: "icon-plug"`）。
  - 后端数据面（`/api/cloudmail/*`）、授权矩阵、工具名未改。
- **补充加固**：
  - `public/settings.html` 与 `public/settings.js` 旧深链重定向同时覆盖 `#connections-cloudmail` 和 `#cloudmail`，统一 `location.replace("/mcp-skills/api#cloudmail")`。
  - `public/mcp-skills.js` 加载 API 页签且 hash 为 `#cloudmail` 时自动滚动到 CloudMail 分区。

### 2. 全局强调色改 ChatGPT 风格（陶土强调退场）
- `public/css/tokens.css`：
  - 浅色：`--accent #18181B` / `--accent-hover #2E2E33` / `--accent-button #18181B` / `--accent-button-hover #2E2E33` / `--accent-button-active #0D0D0F` / `--on-accent #FFFFFF` / `--accent-soft #ECECF0` / `--accent-text #1B1B1E` / `--focus #1B1B1E` / `--focus-ring rgba(24, 24, 27, 0.22)`。
  - 深色（显式 `data-theme="dark"` 与 `prefers-color-scheme: dark` 严格一致）：`--accent #F2F2F3` / `--accent-hover #E2E2E6` / `--accent-button #FFFFFF` / `--accent-button-hover #E5E5EA` / `--accent-button-active #D4D4D8` / `--on-accent #111113` / `--accent-soft #2E2E33` / `--accent-text #F2F2F3` / `--focus #E5E5EA` / `--focus-ring rgba(242, 242, 243, 0.28)`。
  - 保留 `--calendar-terracotta: #CC785C` 仅用于用户日历事件分类默认色（非 UI 强调色）。
- `public/css/shell.css`：近 7 天调用柱状图改为今日主强调实色（浅色近黑 / 深色近白），其余 `color-mix(in srgb, var(--text) 24%, var(--surface))` 中性灰，更新注释。
- **Logo**：`public/logo.svg` 未动，中央 `#10A37F` 墨绿点原样保留。
- **全站陶土色值复扫（`public/`，排除 `.svg`）**：仅剩 `public/css/tokens.css:181`（`--calendar-terracotta`）和 `public/agenda/calendar.js:49`（日历数据源缺省色），UI 强调色零残留。
- `DESIGN.md`：顶部新增 2026-12-27 ChatGPT 中性强调色口径说明。

### 3. 云计算资源文案：「边缘」→「边缘计算」
- `public/machines.js`：页签「边缘」改为「边缘计算」；管理弹窗副标 `kindLabel`（`worker`）改为「边缘计算」。
- 全站复扫用户可见文案，代码标识符未改。

### 4. 按钮文案区分：「添加服务商」vs「添加数据源」
- 云计算资源 → 边缘计算页签（`public/machines.js`）：
  - 「添加 Worker」改为「添加服务商」，并新增 `.edge-add-conn` 样式（`public/css/pages.css`）保证 390px 移动端保留完整文案不被全局 `add-button` 缩成「添加」。
  - `TITLE_FOR.worker` 改为「服务商」（新建/编辑弹窗标题与按钮一致）。
- 云计算资源 → 代理页签（`public/machines.js`）：
  - `data-misub-add` 主按钮改为「添加数据源」。
  - 代理连接设置面板空态按钮 `data-misub-panel-add` 改为「添加数据源」，空态提示改为「还没有数据源」。

### 5. 保险库外部指引拆成独立页面「密码管理器」
- 新增独立页面：`public/password-managers.html` + `public/password-managers.js`，规范路径 `/vault/password-managers`。
- 归属保险库板块：顶栏标签 `保险库` | `验证码` | `密码管理器` 同行；侧栏 `public/sidebar-boot.js` 与 `public/shell.js`（`NAV_ROOTS`）保持「保险库」高亮。
- `public/vault.html` 与 `public/vault.js` 移除「条目 / 外部指引」子层切换、`<div data-guide-root>` 与 `/vault-guide.js` 引用，保险库页内不再混排指引。
- `public/css/pages.css` 新增 `a.page-tab { text-decoration: none; }` 修复链接标签下划线，新增 `.pm-cards` 自适应定宽网格（`repeat(auto-fit, minmax(min(100%, 340px), 1fr))`）。
- 原有指引目录（`vault-guide.js`）完整迁到密码管理器页下半区，不与新连接卡片套娃。

### 6. 密码管理器真实连接流程（1Password & Bitwarden）
- **盘点现有指引中的两个密码管理器**：`1password`（1Password）和 `bitwarden`（Bitwarden），见 `migrations/0077_vault_guide.sql` 与 `public/vault-guide.js`。
- **新迁移**：`migrations/0100_password_managers.sql`（接现有最大 `0099_collect_burn_notify_inbound.sql`），新建独立表 `password_managers`，不改 `0077` 纯指引四张表，保持其零凭据列不变量。
- **后端领域与 HTTP 层**：`src/password-managers.ts`、`src/password-managers-http.ts`，挂载在 `src/index.ts` 管理员会话门之后，写操作校验跨站请求（`isCrossSite`）。
  - **1Password**：校验 `GET {baseUrl}/v1/vaults`（Bearer 令牌，JSON 数组返回）；若检测到 `ops_` 服务账号令牌直接返回人话提示说明需使用 Connect Server。
  - **Bitwarden**：自动识别 Secrets Manager Access Token（`0.<clientId>.<clientSecret>:<key>`，仅用 `client_id` / `client_secret` 请求 `{identityUrl}/connect/token`，绝不发送 `:<key>` 加密段）与自托管 Vaultwarden / Bitwarden Bearer 令牌（`GET {baseUrl}/api/accounts/profile`）。
  - **接口**：
    - `GET /api/password-managers`：列表（不含任何密钥、`credential_enc` 或打码前缀，仅 `has_credential`）。
    - `POST /api/password-managers`：保存前当场真实请求校验，失败返回人话错误且不落库。
    - `PATCH /api/password-managers/:id`：改地址或凭据时先重校验通过再落库。
    - `GET /api/password-managers/:id/detail`：详情全量返回未打码明文凭据供一键复制，记脱敏审计。
    - `POST /api/password-managers/:id/check`：实时重连 / 重新校验，更新状态与错误摘要。
    - `POST /api/password-managers/:id/disconnect`：断开连接（保留加密配置，可一键重连）。
    - `DELETE /api/password-managers/:id`：永久删除。
  - **加密与审计**：凭据用 `enc1:`（AES-GCM / `VAULT_KEY`）加密落库；`logOp` 审计只记名称、服务商、主机名、动作与状态，绝不含凭据原文。
  - **出站安全纪律**（复用 `src/agenda/http.ts`）：仅允许 HTTPS 默认端口 443；拒私网/回环/IP 字面量/云元数据/userinfo/查询串/片段；手动跟随重定向并逐跳校验安全与同源（防凭据跨源泄露）；超时 8 秒；`retry: false`（不重试）；响应体封顶 1 MiB。
- **MCP 工具同步注册**：
  - `src/tool-permissions.ts` 登记 `password_manager_list: { domain: "vault", op: "read" }`。
  - `src/mcp.ts` 注册只读元数据工具 `password_manager_list`，仅返回名称、地址、启用状态与最近校验状态，绝不含凭据或密文。既有 `vault_guide_list` 原样保留。

### 7. hwsg（华为云）新配置同步说明（仅供协调员部署后操作，值不进本报告）
- **存储表**：D1 表 `provider_connections`（定义见 `migrations/0016_provider_connections.sql`）
  - 列：`id`, `provider`（`'huawei'`）, `name`, `config_enc`（`VAULT_KEY` 加密的 `enc1:` JSON 密文）, `config_tail`, `last_test_at`, `last_test_ok`, `last_error`, `created_at`, `updated_at`。
  - 华为云 `config` JSON 字段（见 `src/providers.ts:118`）：`accessKey`、`secretKey`、`region`、`projectId`、`endpoint`（选填，默认 `https://ecs.<region>.myhuaweicloud.com`）。
- **更新 API**（管理员会话门 + `mutationGate`，见 `src/machines-http.ts` 与 `src/providers.ts:810`）：
  - 列出现有连接：`GET /api/machines/providers`
  - 替换凭据（先实测拉设备列表通过再覆写 `config_enc`）：`POST /api/machines/providers/:id/credentials`，请求体 `{ "config": { "accessKey": "...", "secretKey": "...", "region": "...", "projectId": "...", "endpoint": "..." } }`
  - 单独测试连接：`POST /api/machines/providers/:id/test`
  - 同步设备：`POST /api/machines/providers/:id/sync`
  - 查看当前明文凭据（留审计）：`GET /api/machines/providers/:id/credential`

---

## 二、旧深链重定向方式

| 旧路径 / 锚点 | 重定向目标 | 实现位置 |
| --- | --- | --- |
| `/settings*#connections-cloudmail` | `/mcp-skills/api#cloudmail` | `public/settings.html:69`、`public/settings.js:2380`（`location.replace`） |
| `/settings*#cloudmail` | `/mcp-skills/api#cloudmail` | `public/settings.html:69`、`public/settings.js:2380`（`location.replace`） |
| `/vault/guide` | `/vault/password-managers` | `src/index.ts` `LEGACY_REDIRECTS`（301） |
| `/password-managers` | `/vault/password-managers` | `src/index.ts` `LEGACY_REDIRECTS`（301） |
| `/vault#guide` / `/vault.html#guide` | `/vault/password-managers` | `public/vault.html` 内联脚本与 `public/vault.js`（`location.replace`） |

---

## 三、check 与测试结果

| 命令 | 结果 | 备注 |
| --- | --- | --- |
| `node scripts/check.mjs` | 通过 | 全部 CSS 配平、显式/系统暗色 token 一致、全部 JS 语法通过（含新增 `password-managers.js`） |
| `node scripts/password-managers-vectors.mjs` | **42/42 通过** | 覆盖 MCP 注册、URL SSRF 拒绝、Bitwarden 令牌解析、`ops_` 提示、`enc1:` 存储、列表无密钥、详情全量、跨源重定向中止、401 不落库、断开/重连/错误记录/更新/删除 |
| `node scripts/vault-guide-vectors.mjs` | **47/47 通过** | `0077` 纯指引表零凭据列不变量保持不变 |
| `node --experimental-transform-types scripts/cloudmail-vectors.mjs` | **255/255 通过** | 默认 Node 22 strip-only 模式因既有 `src/vault-auth.ts:31` 参数属性语法报 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`（`e0c941b` 基线同错），加 `--experimental-transform-types` 全绿 |
| `node --experimental-transform-types scripts/system-services-vectors.mjs` | **2/2 通过** | 同上基线参数属性限制 |

---

## 四、截图清单（`shots-cloudmail-move/`）

均通过本地静态服务 + mock API + 系统 Chromium（`--no-sandbox --disable-dev-shm-usage`）实测，全部 `overflowX = 0`、`rawHtmlLeak = false`；浅色主按钮 `rgb(24, 24, 27) / rgb(255, 255, 255)`，暗色反白 `rgb(255, 255, 255) / rgb(17, 17, 19)`：

- `mcp-cloudmail-desktop-light.png` / `mcp-cloudmail-desktop-dark.png` / `mcp-cloudmail-mobile-light.png`（MCP 与 Skills → API 页签 CloudMail 配置，`hasCloudMail = true`）
- `settings-features-desktop-light.png`（系统设置 → 功能，无 CloudMail）
- `settings-sources-desktop-light.png`（系统设置 → 数据源，无 CloudMail，`hasCloudMail = false`）
- `machines-edge-desktop-light.png` / `machines-edge-desktop-dark.png` / `machines-edge-mobile-light.png` / `machines-edge-mobile-dark.png`（「边缘计算」标签、「添加服务商」按钮，移动端保持全名）
- `machines-proxy-desktop-light.png` / `machines-proxy-desktop-dark.png` / `machines-proxy-mobile-light.png`（「添加数据源」按钮，移动端保持全名）
- `vault-entries-desktop-light.png` / `vault-entries-mobile-light.png`（无外部指引混排，顶栏「密码管理器」无下划线）
- `password-managers-desktop-light.png` / `password-managers-desktop-dark.png` / `password-managers-mobile-light.png` / `password-managers-mobile-dark.png`（独立密码管理器页：1Password/Bitwarden 真实连接卡片 + 断开/重连 + `ⓘ` 提示 + 下方指引目录）
