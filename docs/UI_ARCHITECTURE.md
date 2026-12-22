# OpenMos UI 架构

控制面跑在 Cloudflare Workers 上，没有构建步骤，也没有 npm 依赖。页面外壳与 SMSinBox 对齐：`public/` 下每个模块是一个 HTML 加一个同名脚本。视觉只改配色和标题字体，布局、组件和交互保持 SMSinBox 的外壳。

业务名单、状态和密钥尾号仍是写死的占位，对应脚本顶部用 `mock` 注释标出。管理员登录和会话已经接入，口径见第 11 节。

## 1. 设计原则

- **外壳先行。** 每个业务页都有同一套侧栏和顶栏。导航从 `public/registry.js` 读出，由 `public/shell.js` 画进空的 `nav.sidebar-nav`，页面 HTML 不手写导航链接。
- **类名平移。** 沿用 SMSinBox 的 `.app-layout`、`.sidebar`、`.sidebar-nav`、`.sidebar-devices`、`.sidebar-footer`、`.main`、`.topbar`、`.page`、`.card`、`.panel`、`.callout`、`.empty-state`、`.status-indicator`。侧栏里的 Agent 轨复用 `.device-link`，避免另起一套轨。
- **主题由 token 驱动。** 共用变量沿用 SMSinBox 的名称与语义，浮层、表单和焦点使用各自的 token。浅色是暖纸，深色是本征灰（Eigengrau，`#16161D` 锚点）蓝紫色相四档阶梯——背景/卡片/浮层/悬浮态各一档，陶土用于品牌标志、主按钮家族和焦点色相。导航选中项使用中性色底与主文字色。侧栏跟随主题，不拼色，没有渐变，没有彩色装饰条。
- **扁平、可复制。** 关键字段直接铺在卡片上，不用折叠面板藏内容，不用 `alert`、`confirm`、`prompt` 或 `<select>`。按 2026-11-13 已落地的决策，服务商凭据、MiSub 令牌、邮箱密钥、SSH 密码与私钥、保险库条目、模型网关凭据、边缘 API 令牌、备份凭据及 TOTP 弹窗中的凭据，按界面明文展示并可点击复制，或在编辑时通过 reveal 预填明文。机器卡片上的 Worker 令牌同样全量明文展示并可复制。
- **空状态与有数据同时在场。** 每页主列表用静态示例画成真实卡片；列表之外另有一块此刻为空的区域，空态文案说明这里以后会出现什么。
- **整页加载。** 注册表里的 `script` 字段记下该页脚本，供以后做成 SMSinBox 那种壳内换页。这一阶段每个 HTML 自己引入脚本，点击导航是一次完整跳转。

## 2. 配色 token

`public/css/tokens.css` 的浅色值声明在 `:root`。纸色用于页面与容器，羊皮纸色用于叶子卡片，输入框使用独立的底色和边框 token。暗色显式主题与系统暗色分支使用同一组声明。

### 2.1 表面、边界与文字

| Token | 浅色 | 暗色 |
| --- | --- | --- |
| `--bg` | `#FAF9F5` | `#16161D` |
| `--bg-sunken` | `#E6DFD0` | `#101017` |
| `--surface` | `#EFE9DE` | `#1E1E28` |
| `--surface-hover` | `#E8E1D3` | `#2E2E40` |
| `--surface-raised` | `#FAF9F5` | `#262633` |
| `--field-bg` | `#FAF9F5` | `#101017` |
| `--overlay` | `rgba(20,20,19,.42)` | `rgba(10, 10, 20, 0.62)` |
| `--border` | `#DDD5C4` | `#2E2E44` |
| `--border-strong` | `#CFC6B3` | `#3C3C58` |
| `--field-border` | `#857E6D` | `#7A7A96` |
| `--text` | `#141413` | `#E9E9F2` |
| `--text-2` | `#4D4A42` | `#C3C3D6` |
| `--text-3` | `#625E53` | `#9E9EBC` |

### 2.2 陶土与焦点

| Token | 浅色 | 暗色 |
| --- | --- | --- |
| `--accent` | `#CC785C` | `#D97757` |
| `--accent-hover` | `#B5573A` | `#E08A6C` |
| `--accent-button` | `#B5573A` | `#D97757` |
| `--accent-button-hover` | `#A04A30` | `#E08A6C` |
| `--accent-button-active` | `#8F4128` | `#C9694A` |
| `--on-accent` | `#FFFFFF` | `#16161D` |
| `--accent-soft` | `#F1DDD2` | `#33334E` |
| `--accent-text` | `#9C4A30` | `#E7A08A` |
| `--focus` | `#A94F34` | `#E7A08A` |
| `--focus-ring` | `rgba(204,120,92,.30)` | `rgba(217, 119, 87, 0.40)` |

### 2.3 状态色

| Token | 浅色 | 暗色 |
| --- | --- | --- |
| `--success` | `#5E7F3B` | `#86B26A` |
| `--success-text` | `#3E5F25` | `#A5C98B` |
| `--success-soft` | `#E3E9CF` | `rgba(134, 178, 106, 0.16)` |
| `--warning` | `#A8731B` | `#D9A441` |
| `--warning-text` | `#7A5210` | `#E3BE72` |
| `--warning-soft` | `#F2E3BE` | `rgba(217, 164, 65, 0.16)` |
| `--danger` | `#B3382B` | `#E8776A` |
| `--danger-text` | `#9A2E22` | `#F0968B` |
| `--danger-soft` | `#F3D9D2` | `rgba(232, 119, 106, 0.16)` |
| `--info` | `#4F6D8A` | `#8FB0CC` |
| `--info-text` | `#38556E` | `#A9C4DB` |
| `--info-soft` | `#DCE5EB` | `rgba(143, 176, 204, 0.16)` |
| `--on-danger` | `#FFFFFF` | `#16161D` |
| `--danger-bg` | `var(--danger-soft)` | `var(--danger-soft)` |
| `--ok-bg` | `var(--success-soft)` | `var(--success-soft)` |
| `--warn-bg` | `var(--warning-soft)` | `var(--warning-soft)` |

### 2.4 侧栏、头像与浮层

| Token | 浅色 | 暗色 |
| --- | --- | --- |
| `--switch-knob` | `#FAF9F5` | `#E9E9F2` |
| `--toast-bg` | `#141413` | `#E9E9F2` |
| `--toast-ink` | `#FAF9F5` | `#16161D` |
| `--sidebar-bg` | `#FAF9F5` | `#16161D` |
| `--sidebar-bg-hover` | `#EFE9DE` | `#1E1E28` |
| `--sidebar-active-bg` | `#E6DFD0` | `#2E2E40` |
| `--sidebar-border` | `#DDD5C4` | `#2E2E44` |
| `--sidebar-text` | `#4D4A42` | `#C3C3D6` |
| `--sidebar-text-strong` | `#141413` | `#E9E9F2` |
| `--sidebar-text-muted` | `#625E53` | `#9E9EBC` |
| `--sidebar-icon` | `#625E53` | `#9E9EBC` |
| `--sidebar-active-ink` | `#141413` | `#E9E9F2` |
| `--sidebar-mark-bg` | `transparent` | `transparent` |
| `--sidebar-mark-border` | `transparent` | `transparent` |
| `--avatar-1` | `#F7E8E0` | `#23233A` |
| `--avatar-2` | `#E7E4D8` | `#1F1F30` |
| `--avatar-3` | `#E3E8DE` | `#292942` |
| `--avatar-4` | `#E8E2D6` | `#26263E` |
| `--avatar-5` | `#EDE6DC` | `#2C2C46` |
| `--avatar-6` | `#E2E0D4` | `#202031` |
| `--shadow-1` | `0 1px 1px rgba(20, 20, 19, 0.04)` | `0 1px 1px rgba(6, 6, 14, 0.30)` |
| `--shadow-2` | `0 4px 16px rgba(20, 20, 19, 0.08)` | `0 8px 24px rgba(6, 6, 14, 0.45)` |
| `--shadow-3` | `0 12px 40px rgba(20, 20, 19, 0.14)` | `0 16px 48px rgba(6, 6, 14, 0.60)` |

### 2.5 主题怎么切换

`public/theme-boot.js` 在样式表之前运行，读取 `localStorage["openmos-theme"]`（`light`、`dark` 或 `system`，缺省 `light`），写到 `<html data-theme>`。顶栏按钮按「跟随系统 → 浅色 → 深色」循环，并把同一键写回。按钮的 `aria-label` 与图标一起换。

## 3. 布局与断点

外壳结构：

```text
.app-layout
  aside.sidebar
    .sidebar-brand-row        品牌（标志 + OpenMos）+ 收起按钮
    nav.sidebar-nav           注册表渲染的主导航
    .sidebar-devices          侧栏区：Agent 名称与状态，类名与 SMSinBox 设备轨相同
    .sidebar-footer           账号区：链到设置。已登录显示管理员名和「退出登录」，未登录仍是「登录」
  .main
    header.topbar             菜单按钮 + 页面标题 + 「静态骨架」+ 主题按钮
    .page                     本页内容，最大宽度 1080px
.sidebar-backdrop             移动抽屉遮罩
```

断点口径与 `tokens.css` 文件头、以及 SMSinBox 完全一致。CSS 变量不能放进 `@media`，下面的像素值才是权威。

| 档 | 宽度 | 媒体查询 | 行为 |
| --- | --- | --- | --- |
| 移动抽屉 | 640px | `max-width: 639px` | 内容占满屏。顶栏汉堡打开左侧抽屉，宽 `min(84vw, 320px)`，遮罩点击或 Esc 关闭。抽屉里标签和 Agent 列表全部展开，不受桌面收起状态影响 |
| 平板图标轨 | 768px 这一档的侧栏行为覆盖 640–1023 | `min-width: 640px` 且 `max-width: 1023px` | 侧栏固定 64px，只留图标。悬停或键盘聚焦时，用固定定位的标签当提示 |
| 平板内容折叠 | 768px | `max-width: 767px` | 统计卡、记录卡改成单列。768–1023 仍是双列内容加 64px 图标轨 |
| 桌面 | 1024px | `min-width: 1024px` | 侧栏 248px，可收成 64px 图标轨。收起状态记在 `localStorage["openmos-sidebar"]`。内容区 `min(1080px, 100% - 64px)` 居中 |
| 极窄 | 380px | `max-width: 380px` | 顶栏和页面再收一档水平留白 |

侧栏 Agent 列表没有单独的折叠开关。关键字段不放进折叠面板。图标轨会按 SMSinBox 把整段 Agent 列表藏起来，因为 64px 轨只放得下图标；移动抽屉里这段列表是展开的。

顶栏粘在顶部。页面标题用衬线，是该页唯一的 `h1`。

## 4. 导航与页面信息架构

注册表顺序就是侧栏顺序。

| key | 标题 | 路径 | 脚本 | 图标 |
| --- | --- | --- | --- | --- |
| overview | 总览 | `/` | `/index.js` | `icon-layout` |
| agents | Agent 集群 | `/agents.html` | `/agents.js` | `icon-bot` |
| machines | 云主机 | `/machines.html` | `/machines.js` | `icon-monitor` |
| memory-soul | 记忆与 Soul | `/memory-soul.html` | `/memory-soul.js` | `icon-memory` |
| mcp-skills | MCP 与 Skills | `/mcp-skills.html` | `/mcp-skills.js` | `icon-plug` |
| tasks-calendar | 任务与日历 | `/tasks-calendar.html` | `/tasks-calendar.js` | `icon-tasks` |
| vault | 保险库 | `/vault.html` | `/vault.js` | `icon-lock` |
| settings | 设置 | `/settings.html` | `/settings.js` | `icon-settings` |
| login | 登录 | `/login.html` | `/login.js` | `icon-log-in` |

账号区指向设置。已登录时这里显示管理员用户名；未登录时名字仍是占位「管理员」，旁边的入口仍是「登录」。当前页是设置时，导航项和账号按钮一起带 `aria-current="page"`。`nav: false` 预留着，这一阶段没有使用。

匹配当前页时会去掉尾部斜线和 `.html`，`/index.html` 视为 `/`。这样静态资源把 `/agents.html` 收成 `/agents` 时，高亮仍然正确。

### 4.1 总览 `/`

- 导语：工作区此刻的规模。
- 六张统计卡：Agent、云主机、任务、记忆、Soul、保险库。数字来自各页 mock 的计数。
- 「最近动态」：三条带时刻的文本。
- 「告警」空态：还没有告警。

### 4.2 Agent `/agents.html`

- 四张卡：编排（在线）、研究（同步中）、值守（空闲）、档案（离线）。每张有职责、模型、绑定的云主机、最近活动。
- 卡片 `id` 与侧栏链接的 hash 相同，例如 `#agt_orch`。命中的卡片用陶土边标出。
- 「待接入」空态。

侧栏 Agent 轨与这四条的 id、名称、状态必须一起改。轨的数据在 `shell.js` 的 `SIDEBAR_AGENTS`。

### 4.3 云主机 `/machines.html`

- 上海-01、新加坡-02 运行中，本地沙箱已暂停且未绑定。字段是区域、绑定的 Agent、最近心跳。
- 「已释放」空态。

### 4.4 记忆与 Soul `/memory-soul.html`（记忆 / Soul 页签）

- 三条记忆：标题、摘要、作用域、来源、更新时间。摘要是占位正文，整段可见。
- 「冲突」空态，留给以后的合并。

### 4.5 Soul（并入 4.4 板块的 Soul 页签）

- 编排 v12 已同步，研究 v7 同步中，值守 v3 已暂停。
- 「草稿」空态。

### 4.6 Skills `/skills.html`

- `web-search`、`wrangler-deploy` 已启用，`vault-read` 已停用。字段是版本、来源、引用它的 Agent。
- 「待审核」空态。

### 4.7 任务与日历 `/tasks-calendar.html`（任务 / 日历 页签）

- 三条传递：进行中、排队、已完成。字段是从哪个 Agent、到哪个 Agent、更新时间。
- 「失败队列」空态。

### 4.8 MCP `/mcp.html`

- 注册表卡片（MCP / Skills / API 三个页签），接入地址用 `data-endpoint-copy` 整串展示并可复制。
- 这一页不出现 Agent 令牌。令牌只在 Agent 管理弹窗的「接入地址」里出现，完整值加一键复制。
- 「待批准」空态。

### 4.9 保险库 `/vault.html`

- 页签：保险库 / 验证码 / 模型网关。条目与模型网关共用一套分组池。
- 条目卡片只显示名称；密码在管理弹窗里经 `/api/vault/reveal` 取回后全量明文展示，点击复制，写入访问记录。
- 模型网关卡片只显示名称、端点、状态；密钥在管理弹窗里全量明文展示并可复制，卡片与列表完全不出现密钥。
- 模型用量来自 tokens.ci，由 Worker 服务端拉取并缓存后展示。
- 「回收站」空态。

### 4.10 设置 `/settings.html`

五个分区，左侧锚点导航，右侧全部展开，不用标签页互相遮挡。

- **管理员账号**：用户名、改密码、GitHub 登录绑定、两步验证。
- **会话管理**：当前会话与历史会话，按最近活动排序。
- **功能设置**：定时任务频率、侧边栏自动展示上限。
- **同步与备份**：GitHub / WebDAV 目标，凭据经 reveal 预填明文并可编辑。
- **系统信息**：版本、数据库、定时任务与记忆向量状态。
- **模型网关密钥**：管理员登录后，每个网关的完整密钥在这里全量明文展示，一键复制并给出可见反馈；列表与网关卡片不出现密钥。
- **待批准**空态。

### 4.11 登录 `/login.html`

登录使用与其他页相同的外壳。未登录可以打开这一页。已登录时 `login.js` 请求 `GET /api/auth/me`，成功则立刻离开，去 `next` 或总览。

- 账号、密码。密码可在输入框内切换可见，不弹窗。
- 不使用 `required`，避免浏览器自带的校验气泡。缺字段时在表单上方写「请填写账号和密码」。
- 提交 `POST /api/auth/login`。成功后进入安全的 `next`（仅站内路径）或 `/`。失败文案在表单上方。
- 管理员机密未设置时，接口拒绝登录，页面直接写出需要配置 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD`。
- 「其他方式」仍是空态。两步验证和第三方登录都不在本期。

### 4.12 找不到页面

`public/404.html` 不是导航项。Wrangler 的 `not_found_handling` 指向它。页面是一张居中的卡片，链回总览。

## 5. 组件清单

| 组件 | 类名 | 当前呈现 |
| --- | --- | --- |
| 应用壳与页头 | `.app-layout` `.sidebar` `.main` `.topbar` `.topbar-title` | 侧栏与页面同底。桌面页头与正文左对齐，窄屏保留紧凑顶栏。页面标题使用 Newsreader 400，中文由衬线回退字体渲染 |
| 品牌 | `.brand` `.brand-name` `.mark` | 自托管陶土标志；侧栏品牌块使用透明底和边框 |
| 导航、账号与 Agent 轨 | `.sidebar-nav` `.account-btn` `.device-link` `.ui-status-dot` | 选中使用中性色底与主文字色；Agent 名称旁显示状态点 |
| 收起按钮与抽屉 | `.sidebar-collapse` `#menu-toggle` `.sidebar-backdrop` | 桌面可收成 64px 图标轨，639px 以下使用移动抽屉 |
| 页面栈与容器 | `.page` `.stack` `.section-head` `.panel` | 容器用页面底色、细边框、12px 圆角，无阴影 |
| 叶子卡片 | `.card` `.card.stat` `article.record` `.auth-card` `.totp-card` `.oauth-card` | 使用 `--surface`、细边框；主要卡片圆角 12px，无阴影。卡片内嵌块用纸色或凹槽色 |
| 会话行 | `.session-row` | 普通行用页面底，当前会话用凹槽底与主文字色描边 |
| 状态与提示 | `.status-indicator` `.badge` `.tag` `.callout` | 状态点配文字；徽标和提示用中性色或对应语义色，信息提示使用 `--info-soft` 与 `--info-text` |
| 空态 | `.empty-state` `.empty-title` | 面板内透明底、左对齐，衬线标题配简短说明 |
| 输入与下拉 | `input` `textarea` `.cs-btn` `.cs-list` `.password-field` `.secret-field` | 输入底和边框用 `--field-bg` 与 `--field-border`，焦点用 `--focus` 与 `--focus-ring`；下拉列表使用浮层底与阴影 |
| 分段与页签 | `.segmented` `.page-tabs` | 凹槽轨道，选中项用页面底、主文字色、600 字重与轻微阴影 |
| 弹窗与菜单 | `.modal-card` `.pop-menu` `.action-menu-card` `.group-manager-pop` | 浮层用 `--surface-raised` 和细边框，弹窗使用 `--shadow-3`，菜单使用 `--shadow-2` |
| 复制与凭据 | `.copy-text` `.copy-line` `.copy-btn` `[data-secret-input]` | 等宽值；按界面点击复制或编辑预填。明文复制显示短暂的「已复制 ✓」和吐司 |
| 吐司 | `.toasts` `.toast` | 右下角，使用 `--toast-bg` 与 `--toast-ink`，无阴影，可点击关闭 |
| 日历与阅读 | `.cal-cell` `.cal-today` `.prose` | 日历单元格用叶子卡片底，当日用主文字色描边；记忆、Soul 和指引的阅读正文用衬线排版 |

主按钮浅色为陶土底配白字，暗色为陶土底配墨字。`.secondary` 使用中性描边，`.ghost` 使用透明底。危险操作使用语义色。

状态文案表（`common.js`）：

| status | 呈现 |
| --- | --- |
| `online` | 在线 |
| `syncing` | 同步中 |
| `idle` | 空闲 |
| `offline` | 离线 |
| `running` | 运行中 |
| `paused` | 已暂停 |
| `queued` | 排队 |
| `active` | 进行中 |
| `done` | 已完成 |
| `enabled` | 已启用 |
| `disabled` | 已停用 |
| `synced` | 已同步 |
| `stored` | 已保管 |

## 6. 文件结构

```text
wrangler.jsonc          name: hivemos，assets: ./public，D1 绑定 DB，main: src/index.ts
src/index.ts            门禁、登录接口、健康检查；通过后交给 ASSETS
src/auth.ts             常量时间比较、令牌、会话 Cookie
src/session.ts          D1 会话的创建、读取、删除
src/http.ts             JSON 响应、Cookie 读取、跨站判断
src/env.ts              Worker 绑定类型
migrations/0001_admin_sessions.sql
docs/UI_ARCHITECTURE.md 本文
public/
  style.css             按顺序引入下面五个样式
  css/tokens.css        颜色、字体、间距、断点变量
  css/base.css          复位、按钮、焦点、衬线标题
  css/components.css    卡片、状态、空态、表单
  css/shell.css         侧栏、顶栏、抽屉、三档断点
  css/pages.css         统计卡、记录卡、复制行、登录面板
  theme-boot.js         首屏前设置 data-theme
  registry.js           OPENMOS_MODULES
  shell.js              画导航、Agent 轨、收起、抽屉、主题
  common.js             转义、脱敏、卡片、复制
  icons.svg             导航和顶栏用的线性图标
  index.html + index.js
  agents.html + agents.js
  machines.html + machines.js
  memory-soul.html + memory-soul.js
  mcp-skills.html + mcp-skills.js
  tasks-calendar.html + tasks-calendar.js
  vault.html + vault.js
  settings.html + settings.js
  login.html + login.js
  404.html
```

`wrangler.jsonc` 的 `compatibility_date` 是 `2026-10-30`。`assets.run_worker_first` 是 `["/*"]`，请求先进入 Worker，会话通过后才 `env.ASSETS.fetch`。`html_handling` 为 `auto-trailing-slash`，找不到页面时用 `404.html`。D1 绑定名 `DB`，库名 `hivemos`，`database_id` 部署前再填。门禁细则见第 11 节。

本地预览：

```bash
npx wrangler dev
```

脚本用经典全局加载，顺序是 `registry.js`、`common.js`、`shell.js`、本页脚本。没有模块打包。

## 7. 占位数据与后续 API

业务页脚本仍不请求名单接口。登录页和侧栏会请求 `/api/auth/*`。每个业务文件顶部的 `mock` 注释写了打算接的路径。接入时用同一批字段替换数组，保留 `HiveCommon` 的渲染，这样卡片结构不用重画。

已实现的健康检查：

```http
GET /api/health
```

```json
{ "ok": true, "service": "openmos" }
```

登录与会话见第 11 节。

尾部斜杠会先去掉再匹配。建议以后的错误体为 `{ "ok": false, "error": "给人看的短句" }`，页面把它放进 `.callout.danger`，不要使用浏览器弹窗。

下面是接口与脚本的对应。业务名单仍是计划中的只读接口，登录三行已经接通。时间在骨架里是写死的 `YYYY-MM-DD HH:mm`，接上接口后仍用绝对时间到分钟。

| 方法与路径 | 替换 | 主要字段 |
| --- | --- | --- |
| `GET /api/overview` | `index.js` | `stats[]`（label、value、hint）、`activity[]`（time、text）、`alerts[]` |
| `GET /api/agents` | `agents.js` 与 `shell.js` 的侧栏 | `id` `name` `status` `role` `model` `machine` `seen` |
| `GET /api/machines` | `machines.js` | `id` `name` `status` `region` `agent` `heartbeat` |
| `GET /api/memories` | `memory.js` | `id` `title` `scope` `source` `updated` `excerpt` |
| `GET /api/souls` | `soul.js` | `id` `agent` `version` `status` `updated` |
| `GET /api/skills` | `skills.js` | `id` `name` `version` `source` `used` `status` |
| `GET /api/tasks` | `tasks.js` | `id` `title` `from` `to` `status` `updated` |
| `GET /api/mcp` | `mcp.js` 与设置里的服务列表 | `id` `name` `transport` `tools` `status` `endpoint` |
| `GET /api/vault/entries` | `vault.js` | `id` `name` `url` `username` `has_password` `note` `group_id` `updated_at`。响应里禁止出现密码明文 |
| `GET /api/vault/gateways` | `vault.js` | `id` `name` `base_url` `status` `group_id` `has_key` `updated_at`。响应里禁止出现密钥明文 |
| `POST /api/vault/reveal` | `vault.js` | `kind`（`entry` / `gateway` / `totp`）+ `id`，返回完整明文；先写 `vault_access_log` 与 oplog 再解密 |
| `GET /api/vault/gateway-usage` | `vault.js` | `username`、`stats`、`daily`、`models`，来自 tokens.ci 的服务端缓存 |
| `GET /api/settings` | `settings.js` | `cron_interval_hours`、`sidebar_pin_limit` 等功能设置项 |
| `POST /api/auth/login` | `login.js` | 见第 11 节。成功 `{ "ok": true }` 并写 Cookie |
| `POST /api/auth/logout` | `shell.js` | 删除当前会话并清 Cookie |
| `GET /api/auth/me` | `common.js` | 已登录 `{ "ok": true, "username" }` |

凭据展示约定（2026-12-23 Roye 口径）：

- 凭据本来就是给人复制的：加密存储，解密后全量明文展示，一键复制并给出可见反馈。
- 任何地方都不再做「末四位」「打码」「`•••• xxxx`」这类半截展示；历史 `tail` / `*_tail` 列已在迁移中删除。
- 列表与卡片的公开视图只带 `has_password` / `has_key` / `has_api_token` 这类存在位；完整明文只经受审计的 reveal 接口取得，且只在管理员已登录的面板里渲染。
- 每次 reveal 先写访问记录（写不进就不返回明文），界面在凭据区给一条「明文显示 + 写入访问记录」的一次性提示。

空数组要走已经写好的空态，而不是留一块空白。各页「待接入 / 已释放 / 冲突 / 草稿 / 待审核 / 失败队列 / 待批准 / 回收站」就是这些空态的落点。

## 8. 文案规范

界面语言是简体中文。术语 Agent、Soul、Skills、MCP、API Key、Token 保留英文，不另造译名。

面向界面和 README 里对使用者说的句子：最后一句的最后一个字后面不加句号。前面的句子保留句号。例如保险库导语是「条目与网关共用一套分组。密钥在设置面板里全量展示并可复制」。按钮用动词或名词，不加句号，例如「登录」「复制密钥」「保存」。

空态先说现状，再说以后这里会出现什么，不写致歉，也不用感叹号。

架构文档本身使用常规标点，不受上面这条界面规则约束。

不要用颜色单独传递状态，状态点旁边始终有文字。时间写到分钟。数字和标识用等宽字体，方便对齐和复制。

## 9. AI 预留原则

- 全局原则：系统内部的 AI 支持是地基、不是插件。每个功能在设计之初就要考虑使用 Workers AI，数据模型与流程都要为 AI 预留位置
- 数据模型预留：标签区分来源（human 与 ai 并存、人工优先）、简介 summary、AI 处理状态、内容哈希、embedding 预留列。第一版功能可以先不跑 AI，但字段不能后补
- AI 只提案、不直接改权威数据：自动打标、记忆整理、soul 一致性检查、事件打标等产出均为建议，人工确认后才生效；已有人工内容时 AI 只补空缺
- 统一模型变量 AI_MODEL 管理模型编号（未配时用默认模型），换模型只改变量不改代码；AI 结果按内容哈希缓存，内容不变不重复调用
- AI 不可用或失败时功能照常运行：只记处理状态，绝不阻塞任何增删改查
- 已留位的功能：MCP 条目自动打标与一句话简介（注册表已按此实现）、记忆条目提取与整理提案、Skills 自动分类与查重、任务派单建议与交接摘要、日历导入去重与事件打标

## 10. 日历板块设计预留（占位，未实现）

- 定位：日历聚合中枢。agent 可经面板 MCP 增删改查日程，用户可用手机与电脑同步。本节只是设计预留，功能本体不在本期实现；/calendar.html 是静态占位页（月视图示意 + 空状态 + 开发中说明，数据均为 mock）
- 数据模型按 iCalendar 语义设计：calendars 与 events 两张表。events 关键字段：UID、起止时间（UTC 存储并保留原时区）、RRULE 重复规则、all_day、source（来源：manual、mcp、ics_import、ics_feed、caldav、google、outlook）、created_by（用户或哪个 agent）、etag 与同步令牌、软删除墓碑（deleted_at 不真删），另设操作审计表 calendar_audit
- 接口分期：
  - 一期：面板 MCP 工具 calendar_*（list_calendars、list_events、create_event、update_event、delete_event、search_events）；ICS 订阅源输出（带可撤销令牌的签名 URL，每台设备一条，可在设置里吊销）；ICS 文件导入；外部 ICS 链接拉取聚合（Cron 定时刷新、只读镜像）
  - 二期：CalDAV 双向同步；iPhone 原生日历可直接订阅 ICS，或走 CalDAV 接入
  - 三期：Google 与 Outlook 的 OAuth 同步
- AI 预留：导入去重、事件自动打标、冲突提示、每日简报摘要，产出均为提案、人工确认后生效

## 11. 管理员系统

本期只做单管理员的密码登录和会话门禁，对照 SMSinBox 的 `src/auth.ts` 与 `src/session.ts` 平移。不搬用户表、TOTP 或 GitHub 登录。

### 11.1 机密

Worker 机密 `ADMIN_USERNAME` 与 `ADMIN_PASSWORD` 从 `env` 读取，名字和含义与 SMSinBox 相同。用户名 trim 之后为空，或密码是空字符串（密码不 trim），视为未配置。

未配置时 `POST /api/auth/login` 一律拒绝，状态 503，正文：

```json
{ "ok": false, "error": "管理员账号尚未配置。请设置 Worker 机密 ADMIN_USERNAME 与 ADMIN_PASSWORD" }
```

登录页在确认当前没有会话之后，会再发一次空 JSON 的登录请求。收到 503 时，把这句写在表单上方，这次请求不写会话。已经配置时，空请求得到 400，页面不把它当成错误展示。

本地把两项放进不提交的 `.dev.vars`。远程：

```bash
npx wrangler secret put ADMIN_USERNAME
npx wrangler secret put ADMIN_PASSWORD
```

### 11.2 校验

用户名不区分大小写：两侧都 trim、转小写，再各自 SHA-256，用 `timingSafeEqual` 比较摘要。密码用同一套 `secretsEqual`，但不改变原文字。运行时没有 `timingSafeEqual` 时退回等长异或。两项都会比较，避免用提前返回区分是用户名错了还是密码错了。

失败统一为 401：

```json
{ "ok": false, "error": "用户名或密码不正确" }
```

缺账号或密码是 400，文案为「请填写账号和密码」。超过 1024 个字符视为请求格式不正确。

### 11.3 会话

登录成功生成 32 字节随机数，Cookie 里是带 `hvm_` 前缀的明文，D1 只存这段明文的 SHA-256 十六进制。Cookie 名 `openmos_session`，属性为 HttpOnly、Path=/、SameSite=Lax，Max-Age 等于 `SESSION_TTL_SECONDS`（7 天）。请求本身是 https，或 `X-Forwarded-Proto` 的第一段是 https 时，再加 Secure。

表 `sessions`：

| 列 | 类型 | 含义 |
| --- | --- | --- |
| id | TEXT 主键 | 令牌的 SHA-256 十六进制，不是明文 |
| created_at | INTEGER | 创建时刻，Unix 毫秒 |
| expires_at | INTEGER | 过期时刻，Unix 毫秒 |

过期行在下次带着该令牌访问时删除。退出登录删除当前行，并把同一 Cookie 的 Max-Age 设为 0。

迁移文件是 `migrations/0001_admin_sessions.sql`。注册表功能从 `0002` 起，本期不添加后续迁移。

`wrangler.jsonc` 的 D1 绑定名是 `DB`，`database_name` 是 `hivemos`，`database_id` 先留空字符串。部署前执行 `npx wrangler d1 create hivemos`，把返回的 UUID 填回 `database_id`，再执行 `npx wrangler d1 migrations apply hivemos --remote`。本地预览用 `--local`。

### 11.4 接口

| 方法与路径 | 成功 | 未通过 |
| --- | --- | --- |
| `POST /api/auth/login` | 写会话，`Set-Cookie`，`{ "ok": true }` | 见 11.1 与 11.2 |
| `POST /api/auth/logout` | 删除会话并清 Cookie，`{ "ok": true }` | 未登录 401 |
| `GET /api/auth/me` | `{ "ok": true, "username": "<ADMIN_USERNAME>" }` | 未登录 401 `{ "ok": false, "error": "未登录" }` |

`username` 是机密里的原始大小写（trim 之后）。跨站的登录和退出返回 403 `{ "ok": false, "error": "跨站请求被拒绝" }`。尾部斜杠会先去掉再匹配。

### 11.5 门禁

`assets.run_worker_first` 为 `["/*"]`。不要求会话的路径只有：`/login.html`、`/api/auth/login`、`/api/health`，以及登录页实际引用的静态资源：`/style.css`、`/css/*`、`/theme-boot.js`、`/common.js`、`/login.js`、`/icons.svg`、`/registry.js`、`/shell.js`。`/style.css` 用 `@import` 引入 `/css/*`，所以这一组样式也要放行。

其余请求要有未过期会话：

- 页面未登录时 302 到 `/login.html?next=<原路径>`。页面包括 `/`、其余 `.html`，以及末段没有点号的路径。后一条是为了拦住 `html_handling` 把 `/agents` 直接送出 HTML。`next` 含路径和查询串，最长 2048 字符。
- `/api/*`（健康检查和登录除外）未登录返回 401 JSON。已登录但没有对应处理函数时返回 404 `{ "ok": false, "error": "未找到" }`。
- `/mcp` 以及以 `/mcp/` 开头的路径，未登录同样 401。Agent 令牌鉴权留到注册表阶段，这里不实现；已登录则仍交给静态资源。
- 其他静态资源未登录也是 401，避免页面脚本在登录前被取走。

已通过门禁的页面和静态资源一律 `env.ASSETS.fetch`。已登录访问 `/login.html` 仍返回页面，由前端根据 `/api/auth/me` 跳走。`next` 只接受以单个 `/` 开头的站内路径，拒绝协议相对地址、反斜杠，以及 `/login` 开头，避免回到登录页打转。

带着失效 Cookie 访问受保护地址时，顺带把 Cookie 清掉。

### 11.6 前端

`login.js` 提交 `{ "username", "password" }` 到 `POST /api/auth/login`。成功后 `location.assign` 到安全的 `next`，否则去 `/`。错误用表单上方的 `.callout`，不用 `alert`、`confirm` 或浏览器校验气泡。

各页侧栏底部的「登录」不逐页改 HTML。`common.js` 提供 `HiveCommon.currentUser()` 和 `HiveCommon.logout()`，同一页只请求一次 `/api/auth/me`。`shell.js` 在确认会话后，把账号名换成管理员用户名，并把该入口换成按钮「退出登录」。退出调用 `POST /api/auth/logout`，成功或已经是 401 时回到 `/login.html`。请求失败时按钮改为「退出失败，请重试」，不弹窗。

### 11.7 本期不做

下面几项只记路线，本期没有表、接口或设置页卡片：

- TOTP 两步验证
- GitHub 登录
- 修改密码
- 会话管理卡（列出设备、单独吊销、退出其他会话）

注册表、业务 CRUD，以及 `/mcp` 的 Agent 令牌鉴权另案实现。那些迁移从 `0002` 开始。
