# OpenMos · DESIGN.md（当前：腾讯网盘中性灰 + ChatGPT 强调色）

> [!IMPORTANT]
> **2026-12-27 更新（Roye 令）**：全站强调色已从陶土色切换为 **ChatGPT 风格中性黑白强调色**，**陶土强调全站退场**（主按钮、选中态、链接、图表今日柱、角标、焦点环等均已改用中性灰/近黑/反白）。Logo 中央墨绿点（`#10A37F`）保留不动。底色维持腾讯网盘中性灰（浅色 `#F5F5F7` 底与 208px 侧栏、白内嵌面板、浅灰卡片；深色同色阶中性灰，无蓝紫偏色）。
>
> 当前 `public/css/tokens.css` 强调色 token：
> - 浅色：`--accent #18181B` / `--accent-button #18181B` / `--accent-button-hover #2E2E33` / `--accent-button-active #0D0D0F` / `--on-accent #FFFFFF` / `--accent-soft #ECECF0` / `--accent-text #1B1B1E` / `--focus #1B1B1E` / `--focus-ring rgba(24, 24, 27, 0.22)`
> - 深色（显式 dark 与 system dark 同步）：`--accent #F2F2F3` / `--accent-button #FFFFFF` / `--accent-button-hover #E5E5EA` / `--accent-button-active #D4D4D8` / `--on-accent #111113` / `--accent-soft #2E2E33` / `--accent-text #F2F2F3` / `--focus #E5E5EA` / `--focus-ring rgba(242, 242, 243, 0.28)`
> - `--calendar-terracotta #CC785C` 仅保留作用户日历事件数据的默认分类色，不再用作全站 UI 强调色。
>
> 下文为历史 Claude 风格设计稿原文，留作结构与组件规则参考；配色与强调色口径以上方最新 token 为准。

---

# 历史参考 · Claude 风格：Paper, ink & clay

> 给 AI 编码 Agent 看的 UI/UX 改造规范。目标：把 OpenMos 管理面板（`public/` 下的无构建 HTML/CSS/JS）改成 getdesign.md 上 “Claude” 那套设计：**暖纸底、墨色文字、衬线大标题、陶土色只给主按钮和标志**。
> 依据：仓库 `chuyiyue/OpenMos` `main @ 6eeca03`（本文所有文件路径、类名、变量名都已对照该提交核实）。设计参照：两张 Claude 设计卡（“Paper, ink & clay / A page to think on”与 “暖纸书卷”）。
> 本文只描述要改什么、为什么、怎么验收。写文档时没有改动仓库。

---

## 0. 怎么用这份文档

1. 先读 §1 摘要和 §2 仓库审计，**注意 §2.4：仓库已经是“Claude 启发”的暖色，不是白底蓝色**。这次是“收敛到卡片规范 + 修掉对比度和克制度问题”，不是推倒重来。
2. 按 §13 的阶段顺序做，一阶段一提交。每阶段做完跑 `node scripts/check.mjs`（CSS 花括号配平 + JS 语法检查，`scripts/deploy.sh` 部署前也会跑）。
3. **变量名一律不改**，只改值；新增变量只加 §4 列出的那几个。所有页面颜色都从 `public/css/tokens.css` 取（仓库已基本做到，见 §2.3）。
4. 不引入构建步骤、不引入 npm 依赖（仓库没有 `package.json`，`docs/UI_ARCHITECTURE.md` 明确写了“没有构建步骤”）。
5. 不要改凭据明文展示的产品决策（§8.12 只规定怎么展示、怎么复制、怎么提示风险）。

---

## 1. 摘要

| 项 | 决定 |
| --- | --- |
| 总基调 | 暖纸 `#FAF9F5` 铺全站；叶子卡片用羊皮纸 `#EFE9DE`；文字墨色 `#141413`；陶土 `#CC785C` 只出现在主按钮与品牌标志上 |
| 层级规则 | **容器（页面、`.panel`、弹窗、侧栏）是纸色，叶子卡片（`article.record`、`.card`、`.auth-card`）是羊皮纸色**，输入框填纸色。深度靠 1px 发丝线，不靠阴影 |
| 陶土色拆成两档 | `--accent #CC785C`：标志、装饰、大面积点缀。`--accent-button #B5573A`（白字 4.78:1）：主按钮底。`--accent-text #9C4A30`：陶土色小字（5.06–5.80:1）。原因：`#CC785C` 配白字只有 **3.28:1**，配纸底只有 **3.11:1**，小字不达 WCAG AA（§4.4） |
| 备选主按钮 | 想让按钮底就是字面 `#CC785C`：把 `--on-accent` 改成墨色 `#141413`（5.63:1）。两套预设都写在 §4.4，二选一，默认第一套 |
| 字体 | 标题衬线 **Newsreader**（自托管，OFL，替代专有的 Copernicus）；正文/界面 **Inter**（自托管）；代码/令牌/ID **JetBrains Mono**（自托管）。中文：标题走系统宋体系（Songti SC / Source Han Serif SC / Noto Serif CJK SC），正文走系统黑体系（PingFang SC / Noto Sans SC / 微软雅黑）。三个拉丁字体共约 147 KB（实测见 §6.1） |
| 暗色 | **保留，但底色改走本征灰（Eigengrau）`#16161D` 蓝紫色相阶梯，四档明暗分明（背景/卡片/浮层/悬浮态各一档），默认主题为“浅色”**。理由：暗色只做用户主动选择；夜间观感以带蓝紫调的本征灰最舒适；要修掉现有暗色里白字压陶土 3.12:1 的问题 |
| 圆角 | 统一 12px（卡片、面板、弹窗、按钮、输入框）；8px 只给内嵌小件（标签内芯、代码块） |
| 阴影 | 卡片零阴影；浮层（弹窗、菜单、吐司）用暖色柔影 |
| 顶栏 | 桌面端顶栏不再 sticky，页面标题用 36px 衬线“编辑部式”标题（不加小标题）；手机端保留紧凑 sticky 顶栏（要留着菜单键） |
| 字体加载 | 仓库**没有 CSP**（§2.5），不挡字体；但 `src/index.ts` 的 `PUBLIC_ASSETS` 白名单只放行 `/css/*`，**字体放 `/fonts/` 必须加白名单**，否则登录页拿不到字体（§2.5） |

---

## 2. 仓库审计（只读核实）

### 2.1 技术栈与约束

- Cloudflare Worker：入口 `src/index.ts`（门禁 + 登录 + 路由），静态资源经 `env.ASSETS.fetch` 提供，`wrangler.jsonc` 里 `assets.run_worker_first: ["/*"]`，`html_handling: "auto-trailing-slash"`，`not_found_handling: "404-page"`。
- 前端：`public/` 下手写 HTML + 经典全局脚本（`window.HiveCommon`，即 `common.js` 里的 `C`），**无构建、无 npm、无模块打包**。脚本加载顺序：`registry.js` → `common.js` → `shell.js` → 页面脚本。页面内容几乎全部由 JS 拼 HTML 字符串渲染（`C.section()`、`C.record()`、`C.emptyState()` 等），所以**改样式时必须同时 grep `.js` 里的 class 字符串和内联 `style`**。
- 部署守卫：`scripts/check.mjs` 检查 `public/css/*.css` 括号配平、`public/**/*.js` 能解析；`scripts/deploy.sh` 先跑它。没有视觉回归测试；`scripts/*-vectors.mjs` 全是后端向量测试，不涉及样式。

### 2.2 页面清单（`public/`，全部已核实存在）

| 路由 / 文件 | 脚本 | 页内页签（`.page-tabs` 里的 `data-tab`） | 备注 |
| --- | --- | --- | --- |
| `/` `index.html` | `index.js` | 总览 / 调用记录 / 系统日志 | 统计卡（`.card.stat`）、最近动态（`.feed`）、告警（`.alert-row`）、日志面板（`createLogPanel`，分页 `.pager`） |
| `/agents.html` | `agents.js` | Agents / 应用 | 分组分区 + `article.record.agent-card`，管理弹窗、权限矩阵（`.perm-*`） |
| `/machines.html` | `machines.js`（3836 行，最大） | 服务器 / 云主机 / 边缘计算 | 服务商连接向导（`.wiz-*`、`.conn-*`）、SSH 凭据、MiSub 同步（`.misub-*`） |
| `/memory-soul.html` | `memory-soul.js` | 记忆 / Soul | 记忆卡 `.record.mem-card`（一句话摘要 `.mem-one-line`）、待确认提案、Soul 卡 `.soul-card`、版本历史 `.soul-version`；管理弹窗里“内容”段是 `<h3 class="manage-subhead">内容</h3><p>…</p>`（`memory-soul.js` 约 149–150 行） |
| `/mcp-skills.html` | `mcp-skills.js` | MCP / Skills / API | 注册表卡片、管理弹窗内页签 `.manage-tabs`（概览/快照/设置） |
| `/agenda.html` | `agenda.js` | 概览 / 日历 / 待办 / 数据源 / 历史数据 | 日历是**月视图网格**（`.cal-grid/.cal-cell/.cal-event`）+ 当日列表（`C.record`）+ 订阅链接；没有周/日视图 |
| `/vault.html` | `vault.js`、`vault-totp.js`、`vault-guide.js` | 保险库 / 验证码（保险库页内另有子层：条目、外部指引 `.guide-*` 等） | 凭据 reveal + 点击复制（`.copy-text`、`data-secret-input`、`.secret-field/.secret-eye`）；TOTP 卡 `.totp-*`。旧深链 `#gateway` 跳到 `/gateway.html` |
| `/gateway.html` | `gateway.js` | — | 渠道卡片与添加/编辑弹窗；密钥经 reveal 全量明文 + `.copy-line`。页头链到 `/usage.html`。不渲染用量区 |
| `/settings.html` | `settings.js` | 管理员账号 / 会话管理 / 功能设置 / 同步与备份 / 系统信息（`.page-tabs`，`data-tab` 为分区 id） | 一次只显示当前分区；深链仍用分区 id。旧 `#gateway-panel` 跳到 `/gateway.html` |
| `/login`（`login.html`） | `login.js` | — | `body.auth-body` > `main.auth-card`；账号密码 + 可选 GitHub 登录 `.auth-github` + TOTP 步骤 `#totp-form` |
| `/404.html` | — | — | `auth-body/auth-card` 复用 |
| OAuth 授权页（无静态文件） | `oauth-authorize.js` | — | **服务端渲染**：`src/oauth-http.ts` 的 `pageShell()` 输出带内联 `<style>` 的 HTML（`.oauth-wrap/.oauth-card/.oauth-matrix`），引 `/style.css` 与 `/theme-boot.js` |
| 跳转桩 | — | — | `memory.html`、`soul.html`、`tasks.html`、`calendar.html`、`skills.html`、`mcp.html` 都只是 `location.replace(...)` 到上面的合并页，**不用改样式** |

侧栏导航由 `public/registry.js`（`window.OPENMOS_MODULES`）→ `public/shell.js` 渲染：总览 / Agents / 云计算资源 / 记忆与 Soul / MCP 与 Skills / 日程与待办 / 保险库 / 模型网关；设置和登录 `nav: false`（设置入口在侧栏底部账号区 `.account-btn`）。模型网关紧挨保险库，图标 `icon-gateway`。图标是 `public/icons.svg` 里的线性 symbol（`stroke-width: 1.5`），Agent 固定轨 `#sidebar-agents` 复用 `.device-link`。

### 2.3 样式架构（`public/style.css` 依次 `@import`）

| 文件 | 体量 | 内容 |
| --- | --- | --- |
| `css/tokens.css` | 289 行 | **全部设计变量**：`:root`（浅色）、`:root[data-theme="dark"]`、`@media (prefers-color-scheme: dark){ :root[data-theme="system"], :root:not([data-theme]) {…} }` 三份重复的暗色值；断点口径表注释；`Twemoji Country Flags` 的 `@font-face` |
| `css/base.css` | 161 行 | 复位、`h1/h2/h3`、**默认 `button` 就是陶土主按钮**、`.secondary/.ghost/.danger`、`:focus-visible`、`.mark`、`code/.mono` |
| `css/components.css` | 1073 行 | 表单、`.card/.panel`、`.callout`、`.badge/.tag`、`.status-indicator`、`.ui-status-dot`、`.empty-state`、`dialog.modal`/`.side-panel`/`.action-menu`、`.switch`、`.segmented`、`article.record`、`.card-meta`、`.card-actions`、`.pop-menu`、`.copy-text`、`.toasts/.toast`、`.cs-*` 自定义下拉、`.gm-*` 分组管理 |
| `css/shell.css` | 707 行 | `.app-layout/.sidebar/.sidebar-nav/.sidebar-devices/.device-link/.account-*/.main/.topbar`、`.auth-body/.auth-card`、三档断点 |
| `css/pages.css` | 1023 行 | `.stat-grid/.stat-value`、`.record/.kv`、`.feed`、`.copy-line/.copy-btn`、`.cal-*`、`.page-tabs/.page-tab`、`.settings*`、`.totp-*`、`.secret-field`、`.misub-*`、`.guide-*`、`.conn-*`、`.wiz-*`、`.toasts/.toast` 的**第二份定义** |

要点：
- **颜色已基本 token 化**：`components.css/shell.css/pages.css` 里只有 5 行 CSS + 2 处 JS 含硬编码颜色：`components.css:536`（`.card-actions > button.accent` 的 `#fff`）、`:744`（弹出菜单阴影 `rgb(0 0 0 / .16)`）、`:809`（吐司 `#292524/#fafaf9` 及阴影）、`:811`（`.toast.is-danger` 的 `#fff`）、`:1033`（强弹窗遮罩 `rgba(0,0,0,.55)`）；JS：`common.js:249`（头像编辑遮罩 `rgba(28,25,23,.38)`）、`settings.js:1713`（画布白底，导出用，保留）。另有 `src/calendar.ts:688` 的日历默认色 `#D97757`。
- **有重复定义**：`.toasts/.toast`（`components.css:808–811` 与 `pages.css:638–655`；后者靠后加载，所以背景/圆角/阴影走 token，前者的硬编码 `#292524` 被盖掉。但 `components.css:809` 还独有 `display:flex; align-items:center; cursor:pointer; animation: toast-in`，**不能整条删，要合并成一条**）、`.segmented/.segment`（`components.css:54` 与 `:379`）、`.feature-cols`（`pages.css:296` 与 `:557`）。**改的时候改“最后生效”的那条，并顺手删掉死的那份**。
- 硬编码字号：约 16 处 `font-size: NNpx`（`.manage-info-name 20px`、`.totp-code 24px` 等），其余走 `--fs-*`。
- `pages.css:770/777/789` 三处写死了 `ui-monospace, "SF Mono", Menlo…`，没走 `--font-mono`。

### 2.4 关键发现：现状已经是“Claude 启发”的暖色

`css/tokens.css` 头部注释就写着 “Claude-inspired warm palette on the SMSinBox token names”，`docs/UI_ARCHITECTURE.md` §1 也写“配色只换值……浅色是暖象牙，深色是暖深灰，陶土橙只用于主按钮、导航选中态和强调”。所以**不是从冷色改暖色**，而是和卡片规范对齐、并修掉下面这些差距：

| 维度 | 现状（文件） | 目标 | 问题 |
| --- | --- | --- | --- |
| 纸底 | `--bg #FAF9F5` | 不变 | ✅ 已一致 |
| 卡片底 | `--surface #FFFFFF`（纯白，`tokens.css:38`） | `#EFE9DE` | ❌ **纯白卡片**，正是卡片“避坑”里的冷白 |
| 墨色 | `--text #1F1E1D` | `#141413` | 略浅 |
| 陶土 | `--accent #D97757`（偏亮） | `#CC785C` | 色值不同；且**白字压 `#D97757` 只有 3.12:1**（`--on-accent:#fff`），主按钮不达 AA |
| 次要文字 | `--text-3 #86837A` | `#625E53` | 纸底上 **3.60:1，不达 AA**（正文级小字 12–13px 大量使用） |
| 陶土使用范围 | 主按钮 + 侧栏选中态（`--sidebar-active-ink`）+ 链接（`a{color:var(--accent-text)}`）+ 开关打开（`.switch[aria-checked=true]`）+ `.badge.is-accent` + `.pin-btn` 选中 + `.cal-today/.cal-selected` 边 + `.settings-nav a.is-active` + `.choice-row` 选中 + `.totp-chip` 选中… | 只给主按钮与标志 | ❌ **用得太散**，违背“clay 只点缀主按钮和标志” |
| 默认按钮 | `base.css:45` 裸 `button` = 陶土实心。全站约 206 处 `<button` 里有 45 处不带 `secondary/ghost/danger/icon-btn/page-tab…`，等于默认陶土主按钮 | 每个视图区域至多 1 个主按钮 | ❌ 需要审计（§13 阶段 4 给了 grep） |
| 危险按钮 | `.danger` 实心红（`base.css:84`），卡片里“删除”也是实心红 | 平时描边，二次确认才实心 | 红色块抢眼，与“安静页面”冲突；仓库已有两步确认 `.is-armed`（`components.css:719`） |
| 标题字体 | `h1/.brand-name/.topbar-title/.auth-title` 用 `--font-serif: Georgia…`（**没有自托管**，Windows 上会落到宋体/Georgia），h2/h3 是 sans 600 | Newsreader 衬线，400 字重，大号 | ❌ 标题不够“大”也不够“书卷” |
| 正文字体 | `--font-sans` 首选 `"Inter"`，但 **`public/fonts/` 里只有 `TwemojiCountryFlags.woff2`**，Inter 和 JetBrains Mono 实际都没有随站点分发 | 自托管 | ❌ 在没装 Inter 的机器上会退回系统字体 |
| 阴影 | `--shadow-1` 用在卡片、分段控件、开关；`backdrop-filter: blur(12px)` 用在 `.topbar` | 卡片零阴影，顶栏纯色 | 需收敛 |
| 圆角 | `--r-sm 8 / --r-md 10 / --r-lg 12 / --r-xl 16`；`article.record` 用 16，按钮 10，输入框 8 | 全部 12（内嵌小件 8） | 圆角四档混用 |
| 默认主题 | `theme-boot.js` 缺省 `system`（暗色系统用户直接看到暗色） | 缺省浅色 | 与“全站暖纸底”冲突 |
| 品牌标志 | `public/logo.png`：512×512 **黑底白点阵方块**（已核实），侧栏 `.mark img` 和登录页都用它 | 陶土色标志 | ❌ 黑方块是全站最冷的一块 |

### 2.5 CSP、字体加载与公共资源白名单（已核实）

- `grep -rn -i "content-security-policy|font-src|style-src|default-src" src/` **没有任何结果**；`wrangler.jsonc` 无 headers 配置，`public/` 没有 `_headers` 文件。Worker 只在 JSON 响应上设了 `x-content-type-options: nosniff` 与 `referrer-policy: same-origin`（`src/http.ts:5-6`），静态资源不带 CSP。`settings.js:1672` 注释提到“subject to the page's CSP”，但仓库里并没有设置它。→ **目前没有 CSP 限制字体来源**。
- 但**不要引用 Google Fonts / CDN**：① 若日后加 CSP 就会挂；② 登录页前不应向第三方泄漏访问；③ 面板在内网/受限网络可能打不开。字体一律放 `public/fonts/` 自托管（与现有 `TwemojiCountryFlags.woff2` 同一做法，同一 `@font-face` 区）。
- ⚠️ **门禁白名单坑**：`src/index.ts:63` 起的 `PUBLIC_ASSETS`（`/login.html /login /logo.png /style.css /theme-boot.js /common.js /login.js /icons.svg /registry.js /shell.js /oauth-authorize.js`）加上 `isPublicAsset()` 里的 `path.startsWith("/css/")`，是**未登录也能取**的全部资源；其余静态资源未登录返回 401。登录页要用的字体和新标志文件必须加进去：
  - 在 `isPublicAsset()`（`src/index.ts:247`）里加 `|| path.startsWith("/fonts/")`；
  - 新增登录页用的标志文件（见 §8.1）时把路径加进 `PUBLIC_ASSETS`。
  - 现有 `/fonts/TwemojiCountryFlags.woff2` 当前未登录也是 401，但登录页不含旗帜字符（`unicode-range` 不命中就不会请求），所以一直没暴露问题。
- 字体 `Cache-Control`：静态资源由 Workers Assets 提供，默认缓存策略即可；字体文件名带内容哈希或版本号更稳（可选）。

### 2.6 现有设计文档 / 截图 / 测试

- `docs/UI_ARCHITECTURE.md`（516 行）：UI 架构说明。**部分已过时**：它写的是“占位 mock 数据、密钥只显示末四位、`/login.html`、导航表里还是静态骨架”，而现在代码已接真接口、凭据改为明文 + 点击复制、登录路径是 `/login`。**只当 token/断点来源参考，不要照它的“只显示末四位”文案改界面**；改完样式后顺手更新它的 §2（配色表）和 §5（组件表）。
- 验收截图：`acceptance-shots*/`（约 60 张，全是 PNG）。其中 `acceptance-shots/agents-desktop.png`、`vault-desktop.png` 里的侧栏品牌方块还是旧的紫色，说明截图落后于当前 `logo.png`。可作布局参照，**不能当“改造前基线”**；改造前要重新截。
- 没有视觉回归脚本，也没有 `package.json`。验收靠 §13 的清单 + 手工截图。

### 2.7 仓库里和这次改造相关的问题

1. **品牌标志是黑底白点阵**（`logo.png`），与暖纸风格冲突（§8.1）。
2. **字体没有随站点分发**（Inter / JetBrains Mono 只在 `font-family` 里被点名）。
3. **未登录字体/标志资源会 401**（§2.5）。
4. **OAuth 授权页是服务端内联样式**（`src/oauth-http.ts:197-215`）：`rgba(128,128,128,.35)` 边框、`border-radius:12/8/10px` 写死、`.oauth-head img{border-radius:10px}`，不吃 token 的圆角体系；且该页是 Worker 内联 HTML，改样式要改 TS 字符串。
5. **重复 CSS 规则**（§2.3）会让“改了没生效”：`.toast` 的 `#292524` 死码、`.segmented` 两份、`.feature-cols` 两份。
6. **暗色变量重复了两份**（`[data-theme="dark"]` 与 `@media (prefers-color-scheme: dark)` 里的 system/未设置分支，各 ~60 行完全相同）。改暗色值要两处同步，否则“跟随系统”和“手动暗色”会不一样。
7. **日历默认色 `#D97757`** 写在 `src/calendar.ts:688`（`readColor` 默认值）；用户自选颜色是自由 hex，已存数据不要迁移。
9. 状态映射 `common.js:4-30` 的 `STATUS` 把状态映射成 `ok/warn/idle/danger`，CSS 同时认 `danger` 与 `bad`（`components.css:155-158`），保持兼容，不要改 JS 的 data 值。
10. 吐司 `.toasts { pointer-events: none }`（`pages.css:645`）使 `.toast` 的“点击关闭”监听（`common.js` 约 120 行）无法触发，属于既有小缺陷，合并吐司规则时顺手修（§8.8）。
11. 图标线宽 `1.5`、尺寸 18px（`base.css:.icon`）与新风格协调，不用改。

---

## 3. 设计原则（Paper, ink & clay）

1. **一页可以思考的纸。** 全站铺暖纸 `#FAF9F5`；信息像排版好的书页：大标题、宽留白、安静的发丝线。不做科技蓝光、不做渐变、不做玻璃拟态（去掉 `.topbar` 的 `backdrop-filter`）。
2. **纸 → 羊皮纸 → 墨。** 三层就够：纸色是容器，羊皮纸 `#EFE9DE` 是叶子卡片，墨色 `#141413` 是文字。层级用底色差 + 1px 发丝线表达，不用阴影堆叠。
3. **陶土是稀缺资源。** `#CC785C` 家族只允许出现在：① 品牌标志；② 每个视图区域唯一的主按钮；③ 键盘焦点环的色相；④ 少量装饰性强调（例如登录页的一枚大标志）。**其余“选中/激活/开启”一律用墨色或羊皮纸底**，不用陶土（§8 逐组件写明）。
4. **衬线管“说什么”，无衬线管“做什么”。** 页面标题、分区标题、弹窗标题、空状态标题、记忆/Soul/指引等**阅读性正文**用衬线；表格、表单、按钮、状态、ID/令牌这些**操作与密集信息**用无衬线 / 等宽。
5. **温和圆角 12px。** 所有可点击控件和卡片同一个半径，内嵌小件 8px。
6. **可读性优先于风格。** 所有文字对比度 ≥ WCAG AA（§4.4 逐对计算）。风格要求与可读性冲突时，改陶土的用法，不降低对比度。
7. **不动变量名、不动 DOM 结构（能不动就不动）。** 改动尽量落在 `tokens.css` 和少数选择器上；需要改 JS 的地方只有 §13 阶段表里点名的几处。
8. **明文凭据是既定产品决策。** 设计要让“明文 + 点击复制”看起来是**有意为之的、克制的、可审计的**，而不是随意暴露（§8.12）。

---

## 4. 色彩 token

### 4.1 浅色（默认，写进 `:root`，覆盖 `css/tokens.css:32-152` 对应项）

> 规则：**已有变量只改值；标注“新增”的才是新变量。** 表中“旧值”供对照与回滚。

| 变量 | 新值 | 旧值 | 用途 |
| --- | --- | --- | --- |
| `--bg` | `#FAF9F5` | `#FAF9F5` | 纸：页面、`.main`、侧栏、`.panel`、弹窗外层 |
| `--surface` | `#EFE9DE` | `#FFFFFF` | 羊皮纸：叶子卡片 `.card`、`article.record`、`.auth-card`、`.totp-card`、`.session-row` |
| `--surface-hover` | `#E8E1D3` | `#F3F1E8` | 卡片/行/次按钮/幽灵按钮悬停 |
| `--surface-raised`（新增） | `#FAF9F5` | — | 浮层底：`.modal-card`、`.pop-menu`、`.action-menu-card`、`.group-manager-pop`、`.cs-list`。浅色下等于纸；暗色下是独立一档 `#262633`，介于卡片 `#1E1E28` 与悬浮态 `#2E2E40` 之间 |
| `--bg-sunken` | `#E6DFD0` | `#F0EEE6` | 凹槽：`.page-tabs/.segmented` 轨道、徽标/标签底、`code` 底、`.inline-panel`、`.confirm-panel` |
| `--field-bg`（新增） | `#FAF9F5` | — | 输入框/文本域/自定义下拉 `.cs-btn` 底（落在羊皮纸卡片上比卡片亮，落在纸上靠边框区分） |
| `--overlay` | `rgba(20,20,19,.42)` | `rgba(31,30,29,.42)` | 弹窗遮罩（暖黑） |
| `--border` | `#DDD5C4` | `#E6E3D8` | 发丝线：卡片边、分隔线、表格线 |
| `--border-strong` | `#CFC6B3` | `#D8D4C4` | 次按钮边、悬停边、分隔强调 |
| `--field-border`（新增） | `#857E6D` | — | 输入框/下拉/复选框边：对纸 3.83:1、对羊皮纸 3.34:1（满足 WCAG 1.4.11 非文字 3:1） |
| `--text` | `#141413` | `#1F1E1D` | 墨 |
| `--text-2` | `#4D4A42` | `#57554E` | 次级文字（纸 8.40、羊皮纸 7.32） |
| `--text-3` | `#625E53` | `#86837A` | 辅助文字/标签（纸 6.14、羊皮纸 5.36、凹槽 4.88；旧值纸上仅 3.60，**不达 AA**） |
| `--accent` | `#CC785C` | `#D97757` | 陶土：**只**用于标志、装饰、焦点环色相。不要拿它直接当文字或按钮底（§4.4） |
| `--accent-hover` | `#B5573A` | `#C6613F` | 陶土悬停（装饰用） |
| `--accent-button` | `#B5573A` | `#D97757` | 主按钮底：白字 4.78:1（预设 A，默认） |
| `--accent-button-hover` | `#A04A30` | `#C6613F` | 主按钮悬停：白字 5.97:1 |
| `--accent-button-active`（新增） | `#8F4128` | — | 主按钮按下：白字 7.11:1；替换 `pages.css` 里 `button:active { background: var(--accent-button-hover) }` |
| `--on-accent` | `#FFFFFF` | `#FFFFFF` | 主按钮字 |
| `--accent-soft` | `#F1DDD2` | `#F7E8E0` | 极少用：拖拽/聚焦高亮的浅陶土底（墨字 14.06:1、`--accent-text` 字 4.66:1）。**不再用作选中态底色** |
| `--accent-text` | `#9C4A30` | `#C6613F` | 陶土色小字：对纸 5.80、对羊皮纸 5.06、对凹槽 4.61、对 `--surface-hover` 4.70；旧值纸上 3.85、`--accent-soft` 上 3.39，**不达 AA** |
| `--focus`（新增） | `#A94F34` | — | 键盘焦点轮廓色：对纸 5.17、羊皮纸 4.51、凹槽 4.11，均 ≥ 3:1 |
| `--focus-ring` | `rgba(204,120,92,.30)` | `rgba(217,119,87,.35)` | 焦点外圈光晕 |

衍生语义（见 §4.3），其余旧变量同步：

```css
:root {
  /* …上表… */
  --switch-knob: #FAF9F5;
  --toast-bg: #141413;           /* 墨底吐司：墨与纸对调，17.50:1 */
  --toast-ink: #FAF9F5;

  /* 侧栏跟随页面：纸底 + 发丝线。选中项 = 凹槽底 + 墨字，不再用陶土字 */
  --sidebar-bg: #FAF9F5;
  --sidebar-bg-hover: #EFE9DE;
  --sidebar-active-bg: #E6DFD0;
  --sidebar-border: #DDD5C4;
  --sidebar-text: #4D4A42;
  --sidebar-text-strong: #141413;
  --sidebar-text-muted: #625E53;
  --sidebar-icon: #625E53;
  --sidebar-active-ink: #141413;
  --sidebar-mark-bg: transparent;   /* 标志自己带色，不再套底 */
  --sidebar-mark-border: transparent;

  /* 头像底：暖色系六格，保持现值；仅确认都与 --surface 有区分 */
  /* --avatar-1…6 不变 */

  --shadow-1: 0 1px 1px rgba(20, 20, 19, 0.04);
  --shadow-2: 0 4px 16px rgba(20, 20, 19, 0.08);
  --shadow-3: 0 12px 40px rgba(20, 20, 19, 0.14);
}
```

### 4.2 状态色之外的“交互状态”表

| 状态 | 规则 |
| --- | --- |
| 悬停（行/卡片/幽灵按钮/次按钮） | 底色换 `--surface-hover`；边框换 `--border-strong`。不移动、不缩放 |
| 悬停（主按钮） | `--accent-button-hover` |
| 按下 | 主按钮 `--accent-button-active`；其余沿用悬停色（现有 `pages.css` “全局交互打磨”段已把 `:active` 做成底色变化，不用缩放，保持） |
| 选中（页签、分段） | 轨道 `--bg-sunken`；选中项底 `--bg`（纸，最亮）+ `box-shadow: var(--shadow-1)` + `font-weight: 600` + 墨字 |
| 选中（导航、设置锚点、芯片、卡片选中 `.record.is-selected`） | 凹槽底 `--bg-sunken`（或边框 `--text`）+ 墨字；**不用陶土** |
| 焦点 | `:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; box-shadow: 0 0 0 4px var(--focus-ring); }`（改 `base.css:101-106`）；输入框聚焦：边框 `--focus` + 同款光晕（改 `components.css:19-23`，把现有 `border-color: var(--accent)` 换成 `var(--focus)`） |
| 禁用 | `opacity: .5; cursor: not-allowed`（现状）。文字不再单独变灰，避免和 `--text-3` 混淆；禁用控件不作为唯一信息载体 |
| 链接 | 墨色 + 下划线（`text-decoration-color: var(--border-strong); text-underline-offset: 3px`）；悬停变 `--accent-text`。改 `base.css:98` 的 `a { color: var(--accent-text) }`。**页面里“陶土色链接”一律取消**（`.port-url`、`.manage-name-edit:hover` 等同理）。 |

### 4.3 语义色（暖色调和）

陶土是橙红，所以**危险色必须比陶土更深更冷，且永远带图标/文字**，不能只靠颜色区分。

| 语义 | 实心（点/按钮/边） | 文字 | 软底 | 备注（计算见 §4.4） |
| --- | --- | --- | --- | --- |
| `--success` 苔绿 | `#5E7F3B` | `--success-text #3E5F25` | `--success-soft #E3E9CF` | 点在纸 4.36、羊皮纸 3.80（≥3:1）；文字在软底 5.86 |
| `--warning` 赭黄 | `#A8731B` | `--warning-text #7A5210` | `--warning-soft #F2E3BE` | 点在羊皮纸 3.39；文字在软底 5.43 |
| `--danger` 砖红 | `#B3382B` | `--danger-text #9A2E22` | `--danger-soft #F3D9D2` | 实心按钮白字 5.97；文字在软底 5.62 |
| `--info`（新增）尘蓝 | `#4F6D8A` | `--info-text #38556E` | `--info-soft #DCE5EB` | 低饱和，只用于“同步中/提示”这类中性信息；**不做发光、不做大面积** |
| `--on-danger` | `#FFFFFF` | | | |

并把 `--danger-bg / --ok-bg / --warn-bg` 改成 `var(--danger-soft) / var(--success-soft) / var(--warning-soft)`（暗色块已经这么写，浅色统一，`.totp-banner`、`.callout` 受益）。

`.strength`（密码强度条，`pages.css`）：1 档 `--danger`、2 档 `--warning`、3 档 **`--info`**（原来是 `--accent`，陶土不再当状态色）、4 档 `--success`。

### 4.4 对比度（WCAG 2.x，已用脚本计算，脚本见附录 B）

**陶土的三个结论：**

| 组合 | 对比度 | 结论 |
| --- | --- | --- |
| `#CC785C` 文字/图标 on 纸 `#FAF9F5` | **3.11** | 仅达大字/非文字 3:1，**小字不达 AA** |
| `#CC785C` on 羊皮纸 `#EFE9DE` | **2.71** | 连 3:1 都不到 → 不能在羊皮纸上做焦点环/必须信息 |
| **白字 on `#CC785C`**（卡片里的“Try Claude →”那种按钮） | **3.28** | 仅大字（≥24px 或 ≥18.66px 粗体）达 AA；15px 按钮字**不达 AA** |
| 墨 `#141413` on `#CC785C` | **5.63** | ✅ 达 AA |
| 白字 on `#B5573A`（预设 A 按钮底） | **4.78** | ✅；悬停 `#A04A30` 5.97；按下 `#8F4128` 7.11 |
| `#9C4A30`（陶土小字） on 纸 / 羊皮纸 / 凹槽 | 5.80 / 5.06 / 4.61 | ✅ |
| `#A94F34`（焦点环） on 纸 / 羊皮纸 / 凹槽 | 5.17 / 4.51 / 4.11 | ✅（非文字 ≥3） |

**两套主按钮预设（二选一）：**

```css
/* 预设 A（默认，AA，视觉最接近卡片的“陶土底+白字”）*/
--accent-button: #B5573A;  --accent-button-hover: #A04A30;  --accent-button-active: #8F4128;  --on-accent: #FFFFFF;

/* 预设 B（按钮底就是字面 #CC785C，字改墨色，AA）*/
--accent-button: #CC785C;  --accent-button-hover: #D4876C;  --accent-button-active: #BF6C50;  --on-accent: #141413;
/* 墨字对 #CC785C 5.63、#D4876C 6.57、#BF6C50 4.81 */
```

决策建议：用预设 A。预设 B 在字面上更“#CC785C”，但墨字陶土按钮与卡片观感不同。**无论选哪套，标志用 `#CC785C`。**

**其余关键组合（浅色）：**

| 前景 / 背景 | 对比度 |
| --- | --- |
| 墨 `#141413` on 纸 / 羊皮纸 / 凹槽 / `--surface-hover` | 17.50 / 15.26 / 13.90 / 14.17 |
| `--text-2 #4D4A42` on 纸 / 羊皮纸 / 凹槽 | 8.40 / 7.32 / 6.67 |
| `--text-3 #625E53` on 纸 / 羊皮纸 / 凹槽 / `--surface-hover` | 6.14 / 5.36 / 4.88 / 4.97 |
| `--field-border #857E6D` on 纸 / 羊皮纸 | 3.83 / 3.34 |
| 成功文字 `#3E5F25` on 纸 / 羊皮纸 / 软底 | 6.95 / 6.06 / 5.86 |
| 警告文字 `#7A5210` on 纸 / 羊皮纸 / 软底 | 6.55 / 5.71 / 5.43 |
| 危险文字 `#9A2E22` on 纸 / 羊皮纸 / 软底 | 7.15 / 6.23 / 5.62 |
| 信息文字 `#38556E` on 纸 / 羊皮纸 / 软底 | 7.40 / 6.45 / 6.11 |
| 白字 on `--danger #B3382B` | 5.97 |
| 吐司 `#FAF9F5` on `#141413` | 17.50 |

**现状（改前）里不达标的项**（作为修复依据）：`--text-3 #86837A` on 纸 3.60；白字 on `--accent #D97757` 3.12（主按钮）；`--accent-text #C6613F` on 纸 3.85、on `--accent-soft #F7E8E0`（侧栏选中项）3.39；暗色白字 on `#D97757` 3.12；暗色 `--text-3 #8F8C83` on `--surface #30302E` 3.93。

---

## 5. 暗色模式立场

**保留暗色，但降级为“用户主动选择”，底色改走本征灰（Eigengrau）蓝紫色相阶梯。**（2026-12-13 Roye 令取代旧口径「改为暖深灰」：暗色背景锚点 `#16161D`，四档明暗分明。）

- 保留理由：①面板是管理员日常工具，夜间使用是真实场景；② 暗色只做用户主动选择，不与“全站暖纸底”的浅色默认冲突；③ 删掉会牵动 `theme-boot.js`、`shell.js`（`THEME_CYCLE`、顶栏切换钮、图标）和 `tokens.css` 近 150 行，收益很小。
- 默认改浅色：`public/theme-boot.js` 缺省值由 `"system"` 改为 `"light"`（`stored` 为空时），`public/shell.js:9` 的 `THEME_CYCLE` 仍保留 `system → light → dark` 三态（用户可以选“跟随系统”）。这样新访问者和未设置过的人看到的是暖纸，符合“全站铺 `#FAF9F5`”。**已选择过主题的用户（`localStorage["openmos-theme"]` 已存在）不受影响。** OAuth 授权页也引了 `/theme-boot.js`，行为一致。
- 色相口径：全阶梯带蓝紫色相（B 通道最高、R/G 依次，色相约 240°），不用纯黑、不用 R=G=B 纯灰平涂。阴影走深蓝紫 `rgba(6, 6, 14, …)`。最深的凹槽 `--bg-sunken` = `--field-bg` = `#101017`。
- **四档明暗（验收硬项）**：层级靠明暗差区分，不许同色平铺，相邻档 RGB 阶差 ≥ 8（B 通道 11–13）：

| 档位 | 变量 | 色值 | RGB | 用途 |
| --- | --- | --- | --- | --- |
| 背景（最深） | `--bg`（锚点，固定） | `#16161D` | 22,22,29 | 页面底、`.main`、侧栏底 `--sidebar-bg` |
| 卡片 | `--surface` | `#1E1E28` | 30,30,40 | `article.record`、`.card`、`.auth-card`；侧栏悬停 `--sidebar-bg-hover` 同档 |
| 浮层/弹窗/菜单 | `--surface-raised` | `#262633` | 38,38,51 | `.modal-card`、`.pop-menu`、`.action-menu-card` 等；不得与卡片同色 |
| 悬浮/选中 | `--surface-hover`、`--sidebar-active-bg` | `#2E2E40` | 46,46,64 | 行/按钮/菜单项悬停、侧栏选中；独立一档，不得与静止态同色 |

- 暗色的陶土按钮要换字色：浅色用白字，**暗色按钮底 `#D97757` 配墨字 `#16161D`（5.77:1，压 hover `#E08A6C` 6.88:1）**；旧暗色白字 3.12:1 不达标。

暗色 token（写入 `:root[data-theme="dark"]`，**并原样复制进 `@media (prefers-color-scheme: dark) { :root[data-theme="system"], :root:not([data-theme]) { … } }`**；这两份必须逐项一致，建议给 `scripts/check.mjs` 加一条“两块声明集合相等”的断言）：

```css
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #16161D;             --bg-sunken: #101017;
  --surface: #1E1E28;        --surface-hover: #2E2E40;
  --surface-raised: #262633; --field-bg: #101017;
  --overlay: rgba(10, 10, 20, 0.62);
  --border: #2E2E44;         --border-strong: #3C3C58;   --field-border: #7A7A96;
  --text: #E9E9F2;           --text-2: #C3C3D6;          --text-3: #9E9EBC;

  --accent: #D97757;         --accent-hover: #E08A6C;
  --accent-button: #D97757;  --accent-button-hover: #E08A6C;  --accent-button-active: #C9694A;
  --on-accent: #16161D;
  --accent-soft: #33334E;    --accent-text: #E7A08A;
  --focus: #E7A08A;          --focus-ring: rgba(217, 119, 87, 0.40);

  --success: #86B26A;  --success-text: #A5C98B;  --success-soft: rgba(134, 178, 106, 0.16);
  --warning: #D9A441;  --warning-text: #E3BE72;  --warning-soft: rgba(217, 164, 65, 0.16);
  --danger:  #E8776A;  --danger-text:  #F0968B;  --danger-soft:  rgba(232, 119, 106, 0.16);
  --info:    #8FB0CC;  --info-text:    #A9C4DB;  --info-soft:    rgba(143, 176, 204, 0.16);
  --on-danger: #16161D;
  --danger-bg: var(--danger-soft);  --ok-bg: var(--success-soft);  --warn-bg: var(--warning-soft);

  --switch-knob: #E9E9F2;
  --toast-bg: #E9E9F2;  --toast-ink: #16161D;

  --sidebar-bg: #16161D;  --sidebar-bg-hover: #1E1E28;  --sidebar-active-bg: #2E2E40;
  --sidebar-border: #2E2E44;
  --sidebar-text: #C3C3D6;  --sidebar-text-strong: #E9E9F2;
  --sidebar-text-muted: #9E9EBC;  --sidebar-icon: #9E9EBC;
  --sidebar-active-ink: #E9E9F2;
  --sidebar-mark-bg: transparent;  --sidebar-mark-border: transparent;
  /* --avatar-1…6：蓝紫色相阶梯内的一组装饰底（#23233A/#1F1F30/#292942/#26263E/#2C2C46/#202031） */

  --shadow-1: 0 1px 1px rgba(6, 6, 14, 0.30);
  --shadow-2: 0 8px 24px rgba(6, 6, 14, 0.45);
  --shadow-3: 0 16px 48px rgba(6, 6, 14, 0.60);
}
```

暗色对比度（WCAG 实测）：`--text` on bg/surface/raised/hover 14.92 / 13.69 / 12.36 / 11.01；`--text-2` 10.37 / 9.51 / 8.60 / 7.65；`--text-3 #9E9EBC` on bg/surface/raised/hover 6.92 / 6.35 / 5.73 / 5.10（全部 ≥ 4.5）；墨字 on `#D97757` 5.77、on `#E08A6C` 6.88；`--accent-text #E7A08A` on bg / surface / accent-soft 8.39 / 7.70 / 5.68；`--accent #D97757` on bg 5.77；`--field-border #7A7A96` on field-bg / surface 4.56 / 3.97；成功/警告/危险/信息文字 on surface 8.91 / 9.34 / 7.42 / 9.13；墨字 on `--danger #E8776A` 6.24；吐司墨字 on `--toast-bg #E9E9F2` 14.92。

---

## 6. 字体与排印

### 6.1 字体选型与自托管

Copernicus 是专有字体，不可分发。替代方案（均 SIL OFL 1.1，可自托管，来源 npm `@fontsource-variable/*@5.3.x`，下面是**实测 woff2 体积**，只取 latin 子集）：

| 角色 | 字体 | 文件（放 `public/fonts/`） | 体积 | 为什么 |
| --- | --- | --- | --- | --- |
| 衬线（标题、阅读） | **Newsreader** | `newsreader-latin-wght-normal.woff2` | 58,084 B | 为屏幕阅读设计的书卷气衬线，字形温润，最接近 Copernicus/Tiempos 一类的编辑感；可变字重。（备选：Source Serif 4 `wght` 50,936 B；Fraunces `wght` 36,620 B，但 Fraunces 个性更强，不推荐） |
| 衬线斜体（可选，仅用于引语/副标题） | Newsreader Italic | `newsreader-latin-wght-italic.woff2` | 64,520 B | 卡片里 “A study of the printed page” 那种斜体副题；不用就不要放 |
| 无衬线（界面、正文） | **Inter** | `inter-latin-wght-normal.woff2` | 48,256 B | 现有 `--font-sans` 已把它排第一，只是从没随站点分发；密集界面的中性选择 |
| 等宽（代码/ID/令牌/验证码） | **JetBrains Mono** | `jetbrains-mono-latin-wght-normal.woff2` | 40,404 B | 现有 `--font-mono` 已把它排第一，同样没分发 |

合计：必选三件约 **146.7 KB**（58,084 + 48,256 + 40,404），含斜体约 211 KB。每个文件旁放对应的 `OFL.txt`（或在 `public/fonts/LICENSES.md` 汇总）。

`tokens.css` 顶部（`Twemoji Country Flags` 的 `@font-face` 后面）加：

```css
@font-face {
  font-family: "Newsreader";
  src: url("/fonts/newsreader-latin-wght-normal.woff2") format("woff2");
  font-weight: 200 800; font-style: normal; font-display: swap;
  unicode-range: U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC,
    U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD;
}
@font-face {
  font-family: "Inter";
  src: url("/fonts/inter-latin-wght-normal.woff2") format("woff2");
  font-weight: 100 900; font-style: normal; font-display: swap;
  unicode-range: /* 同上 latin 范围 */;
}
@font-face {
  font-family: "JetBrains Mono";
  src: url("/fonts/jetbrains-mono-latin-wght-normal.woff2") format("woff2");
  font-weight: 100 800; font-style: normal; font-display: swap;
  unicode-range: /* 同上 latin 范围 */;
}
```

> 字重轴范围以字体文件为准（上游分别为 Newsreader 200–800、Inter 100–900、JetBrains Mono 100–800），agent 下载后请核对。上面的 `unicode-range` 是 fontsource 标准 latin 范围，包含 U+2000–206F（含中文弯引号 “ ” ‘ ’ 与破折号）。**可选**：把 U+2018–201D 从范围里剔掉（拆成 `U+2000-2017, U+201E-206F`），让中文弯引号由 CJK 字体渲染，避免出现西文半角引号字形。

必须同步做的两件事（§2.5）：
1. `src/index.ts` 的 `isPublicAsset()` 增加 `|| path.startsWith("/fonts/")`，否则登录页取不到字体（401 → 回退系统字体，登录页没有衬线标题）。
2. 可选：在 10 个入口 HTML 里给 Newsreader 和 Inter 加 `<link rel="preload" as="font" type="font/woff2" crossorigin href="/fonts/…">`，减少标题闪烁。

### 6.2 字体栈（改 `tokens.css:105-109`）

```css
--font-serif: "Twemoji Country Flags", "Newsreader", "Songti SC", "Source Han Serif SC",
  "Noto Serif CJK SC", "Noto Serif SC", "STSong", Georgia, "Times New Roman", serif;
--font-sans: "Twemoji Country Flags", "Inter", system-ui, -apple-system, "Segoe UI", Roboto,
  "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif;
--font-mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK SC", monospace;
```

改动点：衬线栈去掉原来的 `"SimSun"`（Windows 宋体在大字号下细而锯齿），CJK 衬线改为优先 macOS 的 Songti SC、思源宋体、Noto Serif CJK。`Twemoji Country Flags` 必须仍排在最前（`unicode-range` 只命中国旗区块，不影响其他字符）。

### 6.3 中文怎么处理

| 规则 | 说明 |
| --- | --- |
| 中文衬线只给“标题级”和“阅读正文” | 页面标题、分区标题、弹窗标题、空状态标题、品牌名；记忆正文、Soul 内容、外部指引正文。其余中文一律走黑体（PingFang/Noto Sans SC/雅黑） |
| 衬线标题字重固定 400 | 系统宋体多数只有 Regular/Bold 两档，500/600 会被合成或跳档。要强调就换层级（更大字号/换行），不要加粗。现状 `h1` 用 500，改为 400 |
| 中文不要负字距 | 现状 `base.css:28/34` 的 `letter-spacing: -0.01em/-0.02em` 对汉字会挤。改成 `html:lang(zh) h1, html:lang(zh) h2, … { letter-spacing: 0 }`（`<html lang="zh-CN">` 已在所有页面上） |
| 标题行高 ≥ 1.25 | 汉字比拉丁字母占得满，行高 1.15 会发闷。`--lh-tight` 保持 1.25；`--lh-display: 1.25` |
| 阅读正文 | `font-family: var(--font-serif); font-size: var(--fs-read) (17px); line-height: 1.7; max-width: 38em`（约 38 个汉字一行）；不用 `text-align: justify`；段间距 `0.75em` |
| 数字、ID、令牌、邮箱、URL | 一律 `--font-mono` 或 sans + `font-variant-numeric: tabular-nums`，不要用衬线数字 |
| Windows | `lang="zh-CN"` 下浏览器会把泛型 `serif` 映射成宋体。**现状同样如此**，所以标题在 Windows 上中文是宋体、英文是 Newsreader。如果要在 Windows 上也有统一的“思源宋体”观感，**可选阶段 8**：用 `pyftsubset` 把 Noto Serif SC（OFL）按“`public/*.js` 与 `*.html` 里出现过的标题字 + GB2312 一级 3755 字”子集化成 woff2 自托管，预算 ≤ 400 KB（**这是估算，必须实测**），再加进 `--font-serif` 栈的 Newsreader 之后。不做也可以接受 |

### 6.4 字号表

表中 token 列：已有变量只改值；“新增”才新建。`rem` 基于 16px。

| 角色 | token / 值 | 字体 · 字重 · 行高 | 用在这些选择器 |
| --- | --- | --- | --- |
| Poster 64px | `--fs-poster: 4rem`（新增） | serif 400 · 1.1 | **当前不用**。卡片里的 64px 是海报；本面板没有合适的大面积位置。保留变量，将来总览首屏引语用 |
| Display 页面标题 | `--fs-display: 2.25rem`（36px） | serif 400 · 1.25 | 桌面 `.topbar-title`（见 §8.2）；`h1` |
| 登录/404 标题 | `--fs-2xl 2.25rem`（36px，现值不变） | serif 400 · 1.25 | `.auth-title`（`shell.css:543`），登录卡只有 400px 宽，不上 Display |
| H2 分区标题 | `--fs-xl: 1.5rem`（24px，原 1.625rem 改小） | serif 400 · 1.3 | `h2`（`base.css:38`）、`.section-head h2`、`.settings-section h2`。**`base.css:21-26` 里 h2/h3 现在是 sans 600，h2 改成衬线 400** |
| H3 弹窗/空态/品牌 | `--fs-lg: 1.25rem`（20px） | serif 400 · 1.3 | `.modal-title`、`.empty-title`、`.brand-name`、`.auth-step-title`、`.action-menu-title`（后者用 `--fs-md` 保持 sans） |
| 小节标题 | `--fs-md: 1.0625rem`（17px） | sans 600 · 1.3 | `h3`、`.conn-section-title`、`.manage-subhead`（13px sans 600，`--text-3`）。**`.record-name`、`.manage-info-name` 从 700 改 600**，仍 sans（它们常是 ID/邮箱/主机名，属于操作信息） |
| 阅读正文 | `--fs-read: 1.0625rem`（新增，17px）+ `--lh-read: 1.7`（新增） | serif 400 | `.mem-one-line`、`.soul-card` 摘要、记忆管理弹窗“内容”段、`.guide-full/.guide-clamp`（指引正文） |
| 界面正文 | `--fs-base: 0.9375rem`（15px） | sans 400 · 1.55 | 默认 `body`、`.kv dd`、`.card-meta dd` |
| 辅助 | `--fs-sm: 0.8125rem`（13px） | sans 400 | `.subtle`、`label`、`.kv dt`、`.card-meta dt`、`.stat-label` |
| 标注 | `--fs-xs: 0.75rem`（12px） | sans 600 | `.badge/.tag`、`.field-error`、`.pager-info` |
| 统计数字 | `--fs-2xl`（36px，现值） | sans 500 + `tabular-nums` | `.stat-value`（`pages.css:27-33`，去掉 `letter-spacing: -0.03em`；字重 600→500） |
| 验证码 / 令牌 / 代码 | `--fs-sm`；验证码 24px | mono 400 | `.mono`、`code`、`.copy-text`、`.totp-code`；把 `pages.css:770/777/789` 的硬编码等宽栈改成 `var(--font-mono)` |

硬编码字号（`.manage-info-name 20px`、`.totp-code 24px`、`.account-name 15px` 等 ~16 处）：能映射到 token 的映射，映射不了的保留，不是这次的重点。

---

## 7. 间距、栅格、圆角、层级

**间距**：沿用 4px 栅格 `--space-1…12`（4–48px）。编辑部节奏 = 更大的区块间距，不是更大的组件内边距：

| 位置 | 现值 | 新值 |
| --- | --- | --- |
| `.page` 上内边距（`shell.css:499`） | `24px 0 56px` | `16px 0 80px` |
| `.stack` 区块间距（`pages.css:3`） | `gap: 16px` | `gap: 24px` |
| `.panel`/`.card` 内边距（`components.css:77`） | `20px` | `24px`（≤639px 保持 16px） |
| `.section-head` 下边距（`pages.css:7`） | `12px` | `16px` |
| `article.record` 内边距 | `18px 20px` | `20px 24px`（≤639px 保持 16px） |
| 卡片列表 `.list` / `.card-grid` 间距 | `12px` | `16px` |

**栅格**：保留现有三档断点（`tokens.css` 头部口径表：640 抽屉 / 768 内容折叠 / 1024 桌面）、侧栏 248px / 64px 图标轨、`.card-grid` 桌面固定两列（`components.css:~709`）、`--content-max: 1080px`。阅读类正文再收窄到 `max-width: 38em`。

**圆角**（`tokens.css:130-135`）：

```css
--r-xs: 4px;    /* 日历事件条、极小标签 */
--r-sm: 8px;    /* 内嵌小件：code 底、头像方块、tooltip */
--r-md: 12px;   /* 控件：按钮、输入框、下拉、页签轨道、callout（原 10px） */
--r-lg: 12px;   /* 容器：卡片、面板、弹窗、菜单 */
--r-xl: 12px;   /* 原 16px，留作别名，不删变量名（article.record、side-panel 在用） */
--r-pill: 999px;
```

输入框当前用 `--r-sm`（8px）：`components.css:3-12` 的 `input, textarea, select`、`.cs-btn` 改用 `--r-md`。

**层级（阴影）**：

| 层 | 规则 | token |
| --- | --- | --- |
| 页面、面板、卡片、行 | 零阴影，靠底色差 + 1px `--border` | 去掉 `.card, .panel` 的 `box-shadow: var(--shadow-1)`（`components.css:81`） |
| 选中的页签/分段项 | 极轻 1px 抬升 | `--shadow-1` |
| 弹出菜单 `.pop-menu`、下拉 `.cs-list`、`.group-manager-pop` | 暖色柔影 | `--shadow-2`；把 `components.css:744` 的硬编码 `rgb(0 0 0 / .16)` 换成 `var(--shadow-2)` |
| 弹窗 `.modal-card`、侧滑面板 | 暖色大柔影 | `--shadow-3` |
| 吐司 | 无阴影，墨底即层级 | `--toast-bg`；合并两份 `.toast` 规则时去掉阴影（§8.8） |

---

## 8. 组件规范

> 每条先写“选择器/文件”，再写改法。所有颜色都从 token 取，不要新增 hex。

### 8.1 品牌标志（`.brand` `.mark` `.brand-name`）

- 现状：`<span class="mark"><img src="/logo.png" alt=""></span>`（10 个页面 HTML 都有：`404 agenda agents index login machines mcp-skills memory-soul settings vault`，`src/oauth-http.ts` 授权页头部也有），`logo.png` 是黑底白点阵 512×512。
- 目标（2026-12-26 Roye 改令）：标志用 ChatGPT 配色——近黑 `#0D0D0D` 圆角底 + 白色点阵 + 中央两点墨绿 `#10A37F`，矢量主版 `public/logo.svg`，favicon/apple-touch/manifest 图标同源。旧陶土版作废。
- 旧目标：标志用陶土色点阵、透明底。已生成参考文件：`/workspace/hivemos-design/assets/logo-mark.png`（512×512，53,988 B）和 `logo-mark-128.png`（128×128，18,707 B）——就是把现有 `logo.png` 的亮度当 alpha、颜色填 `#CC785C`，**图形没动，只改色**。agent 复制 128 版到 `public/logo-mark.png`，把各页 `.mark img` 的 `src` 换成 `/logo-mark.png`（`sed` 一遍），并把 `/logo-mark.png` 加进 `src/index.ts` 的 `PUBLIC_ASSETS`（登录页要用）。
- 重新生成的命令（Pillow）：`Image.open('public/logo.png').convert('L')` 作 alpha，新建 `(0xCC,0x78,0x5C)` 的 RGBA 图 `putalpha(L)`，缩到 128 保存。
- favicon（`<link rel="icon" href="/logo.png">`）可以先不动。
- **这是品牌决策**。如果用户不同意改标志：保留 `logo.png`，只给 `.mark` 加 `border-radius: var(--r-md)` 和 1px `--border` 描边，并在 §13 验收里去掉“标志陶土色”一条。
- `.brand-name`：Newsreader 400，`--fs-lg`；这是页面里除主按钮之外**唯一**允许出现的陶土色之外的“品牌”位置（品牌名本身用墨色，不用陶土）。
- `.mark`（`base.css:~132` 有一份 `.mark { font-family: serif; color: var(--accent) }` 给纯文字 H 方块用，现已被 `shell.css` 的 `.mark{background:none}` 盖住）保持即可。
- OAuth 授权页 `.oauth-head img{border-radius:10px}` → `12px`。

### 8.2 应用壳：侧栏 `.sidebar`、顶栏 `.topbar`、抽屉

**侧栏**（`shell.css`）：
- 底色 `--sidebar-bg`（= 纸），右边 1px `--sidebar-border`，不加阴影（移动抽屉 `.sidebar` 的 `box-shadow: var(--shadow-3)` 保留，它是浮层）。
- `.sidebar-nav a`：高 40px，圆角 `--r-md`；默认 `--sidebar-text`，图标 `--sidebar-icon`；悬停 `--sidebar-bg-hover`（羊皮纸）；**选中 `a.active`：底 `--sidebar-active-bg`（凹槽）、字 `--sidebar-active-ink`（墨）、`font-weight: 600`，图标同墨色**。不再用陶土字/陶土底（`shell.css:~104-110`）。
- `.sidebar-devices` / `.device-link`：Agent 轨，选中 `.is-active` 同导航选中；状态小点 `.ui-status-dot[data-status]` 用语义色；`.device-state` 小字 `--text-3`。
- `.account-btn.active`、`.account-avatar`：头像底用 `--avatar-1…6`（暖色），字墨色；选中同导航。
- 折叠为 64px 图标轨（`:root[data-sidebar="collapsed"]`）与 640–1023 平板图标轨的悬停标签 `background: var(--text); color: var(--bg)` 已是墨/纸对调，保留。

**顶栏**（`shell.css:~425-445`、`:~599-640`）：
- 桌面/平板（≥640px）改成“编辑部页头”，并让标题与 `.page` 左对齐：

```css
@media (min-width: 640px) {
  :root { --topbar-height: 0px; }            /* scroll-margin、.settings-nav 的 sticky 偏移都按它算 */
  .topbar {
    position: static; min-height: 0;
    width: min(1080px, calc(100% - 64px)); margin: 0 auto;
    padding: 11.5px 0 20.5px; border-bottom: 0;
    background: transparent; backdrop-filter: none;
    align-items: center;
  }
  .topbar-title { font-size: var(--fs-display); line-height: var(--lh-display); }
}
@media (min-width: 640px) and (max-width: 1023px) { .topbar { width: min(1080px, calc(100% - 40px)); } }
```
  现有 `@media (min-width: 640px) and (max-width: 1023px)` 里的 `.topbar { padding-left: 20px; … }` 和 `shell.css:~600` 的规则要同步删/改，避免和上面打架。
- 手机（≤639px）保持**紧凑 sticky 顶栏**：纸底纯色（去掉 `color-mix` + `backdrop-filter`）、底部 1px `--border`、标题 `--fs-lg` 衬线、保留 `#menu-toggle`。
- 主题切换钮 `.topbar .icon-btn[data-theme-toggle]`：保持线性图标，墨色（`--text-2`），不用陶土。
- `h1.topbar-title` 在每页只有一个，保持它是唯一的 `h1`（无障碍）；**不要往 DOM 里加第二个 h1**。
- 顶栏不设小标题：`common.js` 的 `mount()` 不生成 `.topbar-lede`，也不给 `.topbar` 加 `topbar-with-lede`。页面只有一行 `.topbar-title`。

**抽屉**：`.sidebar-backdrop` 用 `--overlay`（暖黑），无模糊。

### 8.3 按钮

| 类型 | 选择器 | 样式 |
| --- | --- | --- |
| 主按钮（陶土） | `button`、`.button`、`a.button`（`base.css:45`） | 底 `--accent-button`，字 `--on-accent`，无边框，`--r-md`，高 38px（手机 44px），`font-weight: 500`；悬停 `--accent-button-hover`；按下 `--accent-button-active`（改 `pages.css:394`） |
| 次按钮 | `.secondary` | 底 `--field-bg`，字 `--text`，1px `--border-strong`；悬停底 `--surface-hover`。（现状底是 `--surface`，在羊皮纸卡片上会和卡片同色，所以改成纸色） |
| 幽灵 | `.ghost` | 透明、字 `--text-2`；悬停 `--surface-hover` |
| 图标按钮 | `.icon-btn` | 38×38，底 `--field-bg`，1px `--border-strong`，字 `--text-2`；顶栏/侧栏里的无边框版保持 |
| 危险 | `.danger`（`base.css:84-90`） | **默认描边款**：透明底、字 `--danger-text`、1px `color-mix(in srgb, var(--danger) 45%, transparent)`；悬停底 `--danger-soft`。**实心红只留给二次确认已武装态** `.is-armed`（`components.css:719`，已是 `--danger` 底 + `--on-danger` 字）和 `.unsaved-actions` 里的“不保存”。`button.danger:hover` 不再变深红实心 |
| 禁用 | `button:disabled` | `opacity: .5` |

**陶土预算（硬规则）**：每个页签/弹窗/表单区域至多一个裸 `button`（主按钮）。**全站现状有 45 个未加修饰类的 `<button`**，审计命令见 §13 阶段 4；多出来的要加 `secondary`。已知需要处理的陶土使用点：

| 选择器 | 现状 | 改成 |
| --- | --- | --- |
| `.switch[aria-checked="true"]` | 陶土底 | 墨底 `--text`，旋钮 `--bg`（暗色下是 `--text` 浅底 + 深旋钮，同一规则自动成立） |
| `.perm-save.is-dirty`、`.perm-clear.is-open` | 陶土填充 | 保存按钮 `.is-dirty` 保持主按钮（它确实是该区域主操作）；`.perm-clear.is-open` 改墨底 `--text` + 字 `--bg` |
| `.totp-chip[aria-pressed="true"]`、`.choice-row button[aria-pressed="true"]` | 陶土填充 / 陶土软底 | 墨底 `--text` + 字 `--bg`（芯片选中）；或 `--bg-sunken` + 1px `--text` 边 |
| `.pin-btn[aria-pressed="true"]` | 陶土色 + 软底 | 墨色图标 + `--bg-sunken` 底 |
| `.badge.is-accent`、`.tag.is-accent` | 陶土软底 | `--bg-sunken` 底 + 墨字（选中标签）；需要“重点”时用 `--info` |
| `.card-actions > button.accent`（`components.css:536`，`color:#fff`） | 陶土底硬编码白字 | 去掉 `.accent` 变体（卡片里最多一个主按钮时直接用裸 `button`） |
| `.cal-today`、`.cal-selected`、`.record.is-selected`、`.conn-admin .record.is-selected`、`.wiz-device:has(input:checked)` | 陶土边 | 墨色 1px/2px 边（`border-color: var(--text)`）；`:target` 高亮（`pages.css:50`）同样 |
| `.settings-nav a.is-active`、`.settings-section:target` | 陶土软底/软边 | `--bg-sunken` + 墨字 600 / `--border-strong` 边 |
| `.copy-text:hover` | `color: var(--accent)` | `color: var(--text)` + 下划线 |
| `.port-url`、`.manage-name-edit:hover` | `--accent-text` | 链接规则：墨色 + 下划线 |
| 全局 `a` | `--accent-text` | 墨色 + 下划线，悬停 `--accent-text`（§4.2） |
| `.perm-check input`、`.wiz-device input[type=checkbox]` 的 `accent-color: var(--accent)` | 陶土 | `accent-color: var(--text)` |
| `.strength` 第 3 档 | `--accent` | `--info` |

### 8.4 表单：输入框、文本域、下拉、复选、开关、分段

- `input, textarea, select`（`components.css:3-12`）：底 `--field-bg`、1px `--field-border`、圆角 `--r-md`、字 `--text`；`placeholder` 色 `--text-3`；聚焦：边框 `--focus` + `box-shadow: 0 0 0 3px var(--focus-ring)`。
- `label`（`components.css:1`）：`--fs-sm` `--text-2`，上方堆叠 6px 间距（现状）。必填/说明用 `.field-hint`（13px `--text-3`）。
- 自定义下拉 `.cs-btn`、`.cs-list`（原生 select 被隐藏，`.cs-native`）：`.cs-btn` 同输入框；`.cs-list` 用 `--surface-raised` + 1px `--border` + `--shadow-2`；选中项加 ✓ 并 `font-weight: 600`，**不要用陶土底**。
- 分段/页签 `.segmented/.segment`、`.page-tabs/.page-tab`、`.wp-tabs/.wp-tab`、`.guide-tab`：轨道 `--bg-sunken`，圆角 `--r-md`；选中项底 `--bg`（纸，最亮）+ `--shadow-1` + `font-weight: 600` + 墨字。先把 `components.css` 里重复的 `.segmented` 删掉一份。
- 密码字段：`.password-field`/`.secret-field`，眼睛按钮 `.icon-btn`/`.secret-eye` 无边框透明，悬停 `--text`。
- 搜索框 `.topbar-search`：胶囊保持，底 `--field-bg`。

### 8.5 列表与卡片（仓库没有 `<table>`）

已核实：**所有 JS/HTML 里没有 `<table>`**。数据以卡片 + 定义列表呈现：`article.record`（`C.record()`）、`.kv`/`.card-meta`（`dt` 标签 + `dd` 值）、`.feed`（动态/日志）、`.perm-mgrid`（权限矩阵，类表格网格）、`.misub-node-row`（节点列表）、`.session-row`（条目行）。不要引入 `<table>`；如果以后出现，规范是：表头 `--fs-xs` `--text-3`、行高 44px、行间 1px `--border`、无斑马纹、悬停 `--surface-hover`。

| 组件 | 规范 |
| --- | --- |
| 叶子卡片 `.card`、`article.record`、`.totp-card`、`.auth-card` | 底 `--surface`（羊皮纸）、1px `--border`、`--r-lg`、无阴影。`article.record` 的圆角 `--r-xl` 保持变量名，值已是 12px |
| 容器 `.panel`（`C.section()` 输出 `<section class="panel">`）、`.settings-section.panel` | 底 `--bg`（纸）、1px `--border`、`--r-lg`、无阴影、内边距 24px。**容器里放羊皮纸叶子卡片** |
| 嵌套 | 弹窗里（`.modal-card` 是纸）再出现叶子卡片仍用羊皮纸；羊皮纸卡片里的子块（`.manage-info-card`、`.inline-panel`、`.confirm-panel`）用 `--bg` 或 `--bg-sunken` + 1px `--border`，不要再叠第二层羊皮纸 |
| 卡片头 `.record-head` | 图标 `.record-icon`（`--text-3`）+ 名称 `.record-name`（sans 600 `--fs-lg`）+ 状态 |
| 元信息 `.card-meta`/`.kv` | `dt` `--fs-sm` `--text-3`；`dd` `--fs-base` 墨；ID/地址用 `.mono` |
| 统计卡 `.card.stat` | `.stat-label` 13px `--text-3`；`.stat-value` 36px sans 500 `tabular-nums`；数字旁说明 `.subtle` |
| 整卡可点 `.record-info[data-manage]` | 悬停底 `--surface-hover`；键盘聚焦 `inset 0 0 0 2px var(--focus-ring)`（现状） |

### 8.6 状态与标签

- `.status-indicator[data-status]`（`ok/warn/danger|bad/idle`）：8px 圆点 + 文字，文字色用 `--success-text/--warning-text/--danger-text/--text-3`，点用 `--success/--warning/--danger/--text-3`（已是现状，值变了就行）。**状态永远带文字**，不只靠颜色（`common.js` `STATUS` 表已提供中文文案）。
- `.ui-status-dot`：仅用于侧栏 Agent 轨与设备行，旁边总有名称。
- `.badge/.tag/.status-pill`：胶囊（`--r-pill`）、高 22px、底 `--bg-sunken`、字 `--text-2`、12px 600。变体 `is-warn`（`--warning-soft`/`--warning-text`）、`is-danger`、新增 `is-info`（`--info-soft`/`--info-text`）、`is-ok`（`--success-soft`/`--success-text`）；`is-accent` 见 §8.3。
- `.callout`：圆角 `--r-md`，默认 `--bg-sunken` + `--text-2`；`.warn/.danger/.ok` 用对应 soft 底 + text 色；新增 `.info`。**callout 左侧不加彩色竖条。**

### 8.7 弹窗、侧滑面板、菜单

- `dialog.modal`/`.modal-card`（`components.css:206-241`）：卡片底 `--surface-raised`、1px `--border`、`--r-lg`、`--shadow-3`、内边距 24px（手机 16px）；遮罩 `--overlay`。尺寸档 `size-sm/md/lg` 保持。
- `.modal-title`：Newsreader 400，`--fs-lg`；`.manage-info-head` 的 `.manage-info-name`：sans 600，20px。
- `dialog.side-panel`：同上，左侧圆角 `--r-lg`，进入动画保持 220ms。
- `.modal-actions`/`.manage-actions`：右对齐/等分按钮行，**最多一个主按钮**，次按钮 `.secondary`。
- 强弹窗 `.unsaved-dialog`（`components.css:1033`）：遮罩 `rgba(0,0,0,.55)` 改成 `color-mix(in srgb, var(--text) 62%, transparent)`；按钮一列：保存（主）/继续编辑（次）/不保存（实心危险）——这是实心红唯一的常驻位置。
- `.pop-menu`、`.action-menu-card`、`.group-manager-pop`：`--surface-raised` + 1px `--border` + `--shadow-2`；菜单项悬停 `--surface-hover`；危险项文字 `--danger-text`，武装态实心。

### 8.8 吐司 `.toasts/.toast`

- 保留 `C.toast()`（`common.js:93`）和 `role="status"`/`aria-live="polite"`。把 `components.css:809` 与 `pages.css:648` 两条 `.toast` **合并成一条**（保留 `display:flex; align-items:center; cursor:pointer; animation: toast-in`，颜色/圆角/阴影走 token，去掉死码 `#292524/#fafaf9`），并给它加 `pointer-events: auto`——因为 `pages.css:645` 的 `.toasts { pointer-events: none }` 会让子元素继承，导致 `common.js` 里“点击吐司关闭”的 `click` 监听目前**实际点不到**（见 §2.7）。
- 墨底 `--toast-bg`、纸字 `--toast-ink`、圆角 `--r-md`、无阴影、右下角；`.is-danger`：底 `--danger`、字 `--on-danger`（白 5.97:1）。3.6s 消失，危险 5.2s（现状）。

### 8.9 空状态 `.empty-state`

左对齐，不用插画：`.empty-title`（Newsreader 400 20px）+ 一句 `--text-2` 说明（最大 36rem），可选一个次按钮。底透明，位于面板内；整页空状态（日志“还没有记录”）上下留白 48px。

### 8.10 页签与分页

- `.page-head > .page-tabs`：页签轨道在左，`.page-head-actions`（添加设备/添加分组）在右。
- 页签选中 = 纸色 + 600，手机上平分整宽（现状）。
- 分页 `.pager`：`.pager-info` 13px `--text-3`，`.pager-btns` 两个 `.secondary`。

### 8.11 图标

`public/icons.svg`（线性、1.5px 描边、18px）保留。图标默认 `--text-3`，在按钮/选中项里随文字色。**不要给图标上陶土色**（除品牌标志）。

### 8.12 凭据 / 密钥字段（reveal + 点击复制）

> 产品决策（用户拍板）：近期提交把凭据改成**明文展示 + 点击复制**（`6eeca03`、`3f45fe1`、`a0ccd3b`，对应 `data-secret-input` 文本框、`.copy-text`、reveal 接口先写 `vault_access_log` 再返回明文）。设计只负责让它清晰、可审计，**不要改回掩码**。

现有机制：① `<span class="copy-text mono" data-copy="…" title="点击复制">` 点击复制（`common.js` 委托在约 2707 行读 `data-copy`）；② 可编辑字段 `type="text" data-secret-input`（`common.js:~402-432` 对这类字段做自动填充/密码管理器屏蔽）；③ TOTP 密钥 `.secret-field` + `.secret-eye`；④ 取明文失败回退末四位 `maskTail()`（`•••• ` + 4 位）。

规范：
- **值本体**：`--font-mono`、`--fs-sm`、底 `--bg-sunken`、`--r-sm`、内边距 4×8、`overflow-wrap: anywhere`（长密钥）或单行省略（`.copy-text` 现状）。
- **可点击性要看得出来**：`.copy-text` 悬停显示下划线 + 光标 pointer + 右侧淡出的“复制”小标（`--text-3`，`::after`，`content: "复制"`，只在悬停/聚焦时显示）；键盘可聚焦（加 `tabindex="0"`、`role="button"`，Enter/Space 触发复制；这需要在 `common.js` 渲染 `.copy-text` 的几处补属性，**可选**）。**悬停色不要用陶土**（§8.3）。
- **复制反馈**：点击后用 `C.toast("已复制")`（已有）；同时 `.copy-text` 短暂（1.2s）显示 `--success-text` 的“已复制 ✓”并配 `aria-live`，不靠颜色单独表意。
- **按需 reveal**（密码、网关密钥等“要点‘显示/查看密码’才取”的地方，`vault.js:215-245`）：未取时显示 `•••• 末四位`（`--text-3` 等宽）+ 次按钮“查看密码”；取回后换成 `.copy-text` 明文；取回过程中按钮 `aria-busy="true"` + 文案“读取中…”；失败时在字段下 `.field-error`，保留重试，不弹窗。
- **风险提示（只提示，不拦截）**：在含明文凭据的**弹窗/详情页顶部**放一条 `.callout.info`（`--info-soft`）：“凭据以明文显示，每次查看都会写入访问记录”。每个页面只放一条，可 ×（用 `localStorage` 记住）；不要在每个字段旁重复。**不要用警告色刷屏。**
- **可编辑预填**：预填明文的输入框（`data-secret-input`）正常输入框样式，不加红框/锁图标；旁边 `.subtle` 一句“留空表示不修改”（现有 placeholder 已有）。
- **TOTP 验证码卡**（`.totp-card`）：卡片底羊皮纸；验证码 `.totp-code` 24px 等宽、字距 1px（现状），倒计时圆环 `.totp-ring-arc` 平时 `--text-3`，**最后 5 秒**（`.totp-card.is-danger`）改 `--danger`（`pages.css:754` 现为 `--accent`），该卡底色 `pages.css:704` 现为 `--accent-soft`，改 `--danger-soft`；陶土不再当状态色，并同步改掉 `pages.css` 里“陶土橙只用于主按钮、选中分组与最后 5 秒状态”的旧注释。

### 8.13 令牌 / 代码块 / 接入地址

- 行内 `code`、`.mono`：`--font-mono` 13px，底 `--bg-sunken`，`--r-sm`，内边距 2×6。
- 块级 `.copy-line`（`code` + `button.copy-btn`）与 `pre`、`.recovery-codes`（`pages.css`）：底 `--bg-sunken`（在羊皮纸卡片内）或 `--surface`（在纸容器内），1px `--border`，`--r-md`，内边距 12×14，`overflow: auto`，`white-space: pre-wrap` + `overflow-wrap: anywhere`；右上角 `.copy-btn`（次按钮，高 32px）。
- MCP 接入地址、订阅链接、Agent 令牌行：标签（`.conn-field-label` 13px `--text-3`）在上，值（等宽）在下。
- Agent 管理弹窗各页签共用「接入地址」行。取到令牌后显示完整的 `域名/mcp?token=<完整令牌>`，读取中与读取失败显示状态。旧令牌仅存摘要时，轮换即可在当前弹窗显示新地址。
- Agent 接入地址与 MCP 注册表管理面板的端点使用 `.copy-text[data-endpoint-copy]` 换行显示。HTTP(S) 地址可见文本省略协议头，点击或键盘激活复制完整原始地址，并显示结果提示。

### 8.14 日历（月视图，`.cal-*`，`agenda/calendar.js`）

- 现有只有月视图网格 + 当日列表 + 订阅链接；不要凭空加周/日视图。
- `.cal-grid` 7 列 gap 6px；`.cal-dow` 12px `--text-3`；`.cal-cell` 底 `--surface`（羊皮纸）、1px `--border`、`--r-sm`；`.cal-pad` 透明；`.cal-today`：边框 `--text` 1px + 日期数字 600（**不再用陶土边**）；`.cal-selected`：`inset 0 0 0 1px var(--text)`；`.cal-day` `--text-2`。
- `.cal-event`：`--r-xs`，左侧 3px 日历色条 + 日历色 18% 透明底（`agenda/calendar.js` 内联 `style="background:#color2e;border-left:3px solid #color"`，保持），字墨色 12px。日历色是**用户自选 hex**，设计不限制。
- 日历默认色 `#D97757` → `#CC785C`（`src/calendar.ts:688` 的 `readColor`）。**只改默认值，不迁移已存数据。** 建议在颜色输入旁提供一排暖色色板（`#CC785C` 陶土、`#5E7F3B` 苔绿、`#A8731B` 赭黄、`#4F6D8A` 尘蓝、`#7A5C8A` 暗紫、`#625E53` 灰褐）做快捷选择——**可选，新增 UI**。

### 8.15 Memory / Soul：编辑与阅读

- **列表**：记忆卡 `.record.mem-card`：整张卡是可点区域 `.record-info[data-manage="memory:…"]`，里面一句话摘要 `.lede.mem-one-line`（`memory-soul.js:226-232`）。摘要改衬线 `--fs-read` / `--lh-read`（行数夹持从 2 行放宽到 3 行可选）；`.pin-btn` 在右上角。分区里的标签芯片 `.tag`，选中态按 §8.3。
- **待确认提案**（`proposalCard`，`.prop-card`）：叶子卡片；批准/拒绝现为两个 `.secondary`，保持，不放陶土主按钮。
- **阅读视图（记忆管理弹窗）**：目前“内容”段是 `<h3 class="manage-subhead">内容</h3><p>…</p>`（`memory-soul.js:~149-150`）。给这段 `<p>` 加一个 `class="prose"`，并新增：

```css
.prose { font-family: var(--font-serif); font-size: var(--fs-read); line-height: var(--lh-read);
  max-width: 38em; color: var(--text); white-space: pre-wrap; overflow-wrap: anywhere; }
```
  这是**唯一需要的 JS 改动**（一行 class）；Soul 版本全文展示（如果有）同样用 `.prose`。
- **Soul 卡**：`.soul-card`（`C.record` 生成，字段：版本 `v7`、状态）→ 叶子卡片 + `.status-indicator`；版本历史 `.soul-version` 按钮行 `.card-actions`，次按钮为主，“批准”才是主按钮（`memory-soul.js:~907`），“删除”为描边危险 + 二次确认。
- **编辑**：`<textarea name="content" rows="12">`（Soul）与 `rows="4/6"`（记忆）：**编辑时用 sans/`--fs-base`**（编辑是操作，不是阅读），`min-height: 12rem`，`resize: vertical`，字符数提示 `.field-hint`；保存主按钮，取消 `.ghost`。未保存离开 → `.unsaved-dialog`。
- **技能文档**：Skills 页（`mcp-skills.js`）卡片是注册表条目；如展示技能说明正文，同样走 `.prose`。

### 8.16 Agent 卡、任务、日志

- **Agent 卡** `article.record.agent-card`：头部 `.record-head`（机器人图标 + 名称 sans 600 + `.status-indicator`），右上 `.pin-btn`；元信息 `.card-meta` 两列（标识 `agt_…` 等宽 + 复制、权限摘要、最近调用、创建时间）；操作行 `.card-actions`（`.record.agent-card .card-actions > button { flex: 0 1 auto }` 现状）：“复制密钥”“管理 Agent”为 `.secondary`，**该卡不放主按钮**（主按钮在页头“添加设备”）。分组容器 `.panel`（纸）里放 Agent 卡（羊皮纸），分组头 `.section-head`（h2 衬线 24px + 数量 `.subtle` + `.section-actions` 改名/删除）。
- **权限矩阵** `.perm-mgrid/.perm-mrow`：容器 1px `--border`、`--r-md`；表头行 `--bg-sunken`；复选框 `accent-color: var(--text)`；`perm-check` 命中区 40×40 保持。
- **任务列表**（`agenda/todos.js`，任务经 `C.record` 呈现，状态用 `queued/active/done` 等 → `.status-indicator`）：叶子卡片；状态靠“点 + 中文文字”；完成项标题不加删除线（保持可读），只把状态点换 `--success`。
- **日志 / 动态** `.feed`（`<ol class="feed"><li><time/><span><span class="tag">模块</span> 文本</span></li></ol>`，`index.js:~232-241`）：`time` 13px `--text-3` tabular-nums；`.tag` 模块标签用 `--bg-sunken` 胶囊；条目间 1px `--border` 分隔线（现状是纯间距，可选加线）；右下 `.pager`。日志面板用 `C.section()` 的容器，筛选芯片 `.segmented` 小号。
- **告警** `.alert-row`（`tone-danger/tone-warn`）：底 `--danger-soft/--warning-soft`，图标块 28px 方块 `--r-sm`。

---

## 9. 逐页指引（只写真实存在的页面）

通用：每页 `<h1 class="topbar-title">` 是页面唯一的衬线大标题；内容在 `.page`（max 1080px）里；页首是 `.page-head`（页签轨道左 + 操作右）；分区是 `.panel`（纸）里面放羊皮纸叶子卡。

| 页面 | 要点 |
| --- | --- |
| **登录 `/login`**（`login.html`、`login.js`，`body.auth-body > main.auth-card`） | 全页纸底，居中一张 400px 羊皮纸卡（`--surface`，1px `--border`，**无阴影**，圆角 12）。顺序：陶土标志 `.mark`（现为 32px，登录卡里可放大到 40px）→ `.brand-name` → `h1.auth-title`（Newsreader 400，36px，“登录”）→ 一句 `.lede`（可选，如“欢迎回来”需产品给文案，默认不加）→ 表单。唯一的主按钮是 `#login-submit`（陶土）；“使用 GitHub 登录” `.button.secondary`；`#totp-form` 标题 `.auth-step-title`；错误 `.callout.danger[role=alert]`。`.auth-divider` 线用 `--border-strong`。**该页是未登录页**，所用字体/标志必须在 `PUBLIC_ASSETS`/`/fonts/` 白名单里（§2.5） |
| **404**（`404.html`） | 同登录卡；`h1.auth-title` “找不到这个页面”；`a.button` 回到总览是唯一主按钮 |
| **总览 `/`**（`index.js`） | 页签：总览 / 调用记录 / 系统日志。总览：统计卡 `.stat-grid > .card.stat`（羊皮纸，数字 sans 500 36px）；“最近动态” `.feed`；“告警” `.alert-list`（空态用 `.empty-state`）。调用记录/系统日志：`createLogPanel`——筛选芯片、`.feed` 行（`time` + 模块 `.tag` + 文本）、`.pager`。**页面没有主按钮**，不要硬造一个 |
| **Agents `/agents.html`**（`agents.js`） | 页签 Agents / 应用；页头右侧 `.add-bar`：“添加设备”（主，陶土）+“添加分组”（`.secondary`）。分组 `.panel`（纸）内放 `article.record.agent-card`（羊皮纸）；卡片见 §8.16。管理弹窗（`dialog.modal`，含权限选择/矩阵与危险区 `.manage-danger-zone`）、权限矩阵 §8.16 |
| **云计算资源 `/machines.html`**（`machines.js`） | 页签 服务器 / 云主机 / 边缘计算。服务器卡：IP 用 `.copy-text`；SSH 密码/私钥经 reveal（§8.12）。云主机：服务商连接向导（弹窗，`.page-tabs.auth-tabs` 选服务商、`.wiz-device` 设备勾选行，勾选态用墨边而非陶土边）、`.conn-*` 详情。MiSub 订阅列表 `.misub-*`：`.misub-meter-fill`（`pages.css:904`）改 `--text`，节点行 `.misub-node-row` 等宽字，旗帜 `.misub-flag` |
| **记忆与 Soul `/memory-soul.html`**（`memory-soul.js`） | 页签 记忆 / Soul。**最该“像书页”的页面**：记忆卡摘要衬线 17px（§8.15）；管理弹窗“内容”段 `.prose`；待确认提案卡 `.prop-card`（批准/拒绝现为两个 `.secondary`，保持）；Soul 卡为叶子卡 + 版本历史。编辑框保持 sans |
| **MCP 与 Skills `/mcp-skills.html`**（`mcp-skills.js`） | 页签 MCP / Skills / API。注册表卡；MCP 管理弹窗 `.manage-tabs`（概览 / 快照 / 设置）；接入地址 `.copy-text` 等宽 |
| **日程与待办 `/agenda.html`**（`agenda.js`） | 页签 概览 / 日历 / 待办 / 数据源 / 历史数据。任务：叶子卡 + `.status-indicator`（`queued/active/done`）。日历：月视图 §8.14、当日列表、订阅链接 `.copy-line`（令牌类链接含明文，按 §8.12） |
| **保险库 `/vault.html`**（`vault.js`、`vault-totp.js`、`vault-guide.js`） | 页签 保险库 / 验证码。条目 `.entry-row .session-row`（羊皮纸行，整行可点开管理弹窗，`row-chev` 箭头保持）；明文凭据按 §8.12；“外部指引”子层（`.guide-subtabs`、`.guide-line`、`.guide-full`）按阅读正文衬线；验证码页签 `.totp-*`（§8.12）。旧 `#gateway` 跳到模型网关页 |
| **模型网关 `/gateway.html`**（`gateway.js`） | 侧栏独立入口，紧挨保险库。渠道卡片只显示名称、端点、状态；弹窗里密钥用 `.copy-line` 全量展示并可复制，不打码。页头「用量统计」链到 `/usage.html`，本页不渲染用量区。状态下拉向下打开，勾选在右侧 |
| **设置 `/settings.html`**（`settings.js`） | 顶部 `.page-tabs`（与其它页同一组件），一次一个分区：管理员账号 / 会话管理 / 功能设置 / 同步与备份 / 系统信息。选中态沿用 `.page-tab[aria-selected=true]`（页面底 + 墨字 600）。窄屏标签横滑、不挤压。会话 `.session-row.is-current` 用 `--bg-sunken` 底 + `--text` 边 + 文字“当前会话”徽标。备份凭据（reveal+预填）按 §8.12。表单两列 `.feature-cols/.account-cols` 保持 |
| **OAuth 授权页**（`src/oauth-http.ts` `pageShell()` + `public/oauth-authorize.js`） | 服务端内联样式；改法见 §13 阶段 5：把内联 `<style>` 里的硬编码边框/圆角换成 token（`border:1px solid var(--border); border-radius:var(--r-lg); background:var(--surface)`，输入框 `var(--field-bg)` + `var(--field-border)`，`.oauth-foot button` 沿用全局按钮：**“允许”主按钮，“拒绝”`.secondary`**），标题 `h1` 用全局衬线。权限矩阵 `.oauth-matrix` 对齐 `.perm-mgrid` 的视觉 |
| 跳转桩（`memory.html` 等 6 个） | 不改。`gateway.html` 已是模型网关页，不再是跳转桩 |

---

## 10. 动效

- 目标是“安静”：只有状态过渡，没有装饰动画。时长沿用 `--dur-fast 120ms / --dur-base 180ms / --dur-slow 260ms`，缓动 `--ease: cubic-bezier(.2,.7,.2,1)`。
- 保留：按钮/导航/页签的底色与边框过渡 160ms（`pages.css` “全局交互打磨”段）；侧栏收起 180ms；侧滑面板入场 220ms（8 → 0 px 位移，**位移从 36px 改成 16px**，更轻）；吐司淡入/出 180/250ms。
- 取消：`backdrop-filter`（顶栏）、按下缩放（已无）、`@keyframes breathe`（`components.css:189`，状态点呼吸）限定为“同步中/读取中”才用，其余静态点不闪。
- **`prefers-reduced-motion: reduce`**：`base.css` 已把所有动画/过渡压到 0.01ms，保持；侧滑与吐司位移在此模式下也应直接显现。
- 页面载入不做整页淡入；字体用 `font-display: swap`，避免白屏。

---

## 11. 无障碍

- **对比度**：全站文字 ≥ 4.5:1，大字（≥24px 或 ≥18.66px 粗体）≥ 3:1，非文字控件边框/焦点 ≥ 3:1（§4.4 已逐对核算）。陶土 `#CC785C` 不单独承载文字。
- **焦点**：全站 `:focus-visible` 2px `--focus` 轮廓 + 光晕；弹窗打开聚焦第一个可操作元素、关闭回到触发元素（原生 `<dialog>` 行为，别破坏）；`.record-info[data-manage]` 已有 `tabindex="0" role="button"`，保持。
- **状态不靠颜色**：状态点旁必须有文字（`STATUS` 表）；危险操作有文字 + 二次确认。
- **触控**：≤639px 按钮/输入框 `min-height: 44px`（`base.css:~146` 现状）；`.perm-check` 40×40。
- **语义**：每页一个 `h1`；分区 `h2` 与 `aria-labelledby`（设置页已有）；页签 `role="tablist/tab"` + `aria-selected`（现有），选中状态不能只靠底色——选中项必须同时 `font-weight: 600`。
- **Live region**：吐司 `aria-live="polite"`、`role="status"`；错误 `role="alert"`（登录页已有）。复制成功要同时有文字提示。
- **缩放**：字号用 `rem`；`--fs-display` 固定 2.25rem，200% 缩放不溢出；`.copy-text` 单行省略的字段必须有 `title`/完整值在 `data-copy`（现状）。
- **衬线与可读性**：中文衬线只用于 ≥17px 的标题与阅读正文，小字号（≤15px）一律黑体，避免宋体细笔画在低分屏上发虚。

---

## 12. Do / Don’t

**Do**
- 全站纸底 `#FAF9F5`，容器纸、叶子卡羊皮纸、墨字；
- 陶土只给：品牌标志、每个区域唯一的主按钮；
- 页面大标题 Newsreader 400 + 中文系统宋体，正文 Inter + 中文系统黑体；
- 用 1px 发丝线和底色差分层；浮层才有柔影；
- 选中/开启/激活用墨色（`--text`）与凹槽底；
- 危险动作默认描边，二次确认才实心；
- 明文凭据：等宽 + 点击复制 + 访问记录提示；
- 改 token 值，不改 token 名；改完跑 `node scripts/check.mjs`。

**Don’t**
- 不用纯白 `#FFFFFF` 做卡片或页面底（只允许 `--on-accent`/`--on-danger` 的字色和画布导出）；
- 不用科技蓝光晕、渐变、玻璃拟态、彩色左边条；
- 不把陶土用作链接色、选中底、开关色、徽标色、状态色；
- 不在 CJK 标题上用 500/600 字重或负字距；
- 不用衬线做表格数字、ID、令牌；
- 不引入 Google Fonts/CDN、不加构建步骤、不加 npm 依赖；
- 不往 DOM 里加第二个 `h1`；
- 不把凭据明文改回掩码（产品决策）；也不在每个字段旁堆警告。

---

## 13. 分阶段迁移计划与验收清单

每阶段一次提交，提交信息写中文，格式沿用仓库（如“设计：…”）。**不要在没有用户确认的情况下 push 或部署。**

### 阶段 0 · 基线
- 在 `acceptance-shots-claude/before/` 按 1280 / 768 / 390 三档截全部页面（登录、总览、Agents、云计算资源、记忆与 Soul、MCP 与 Skills、任务与日历、保险库、设置、404、OAuth 授权页）浅色 + 暗色。
- 记录 `node scripts/check.mjs` 当前通过。

### 阶段 1 · Token 与字体（只加载，不应用）
- `public/css/tokens.css`：按 §4/§5/§7/§6.2 改值、增新变量、加 `@font-face`；
- 下载并放入 `public/fonts/`：三个必选 woff2 + 许可证；
- `src/index.ts`：`isPublicAsset()` 加 `/fonts/`；
- 同步更新暗色两份重复块。
- **验收**：① `node scripts/check.mjs` 通过；② 本地 `npx wrangler dev`，未登录 `curl -sI localhost:8787/fonts/newsreader-latin-wght-normal.woff2` 返回 200；③ 所有页面可正常打开，仅颜色略变。

### 阶段 2 · 排印
- `base.css`：h1/h2/`.empty-title`/`.modal-title`/`.brand-name`/`.auth-title` 用 `--font-serif` 400；h3 sans 600；`html:lang(zh)` 取消负字距；`.prose` 新增。
- `pages.css`：`.stat-value` 字重/字距、三处硬编码等宽栈改 `var(--font-mono)`。
- **验收**：中文标题在 macOS（Songti SC）与 Windows（回退宋体）下都不挤不糊；英文标题为 Newsreader；Network 面板能看到三个 woff2 命中缓存。

### 阶段 3 · 外壳
- `shell.css`：顶栏改编辑部页头（桌面）、手机紧凑 sticky；侧栏选中态去陶土；移除 `backdrop-filter`。
- 标志：生成/复制 `public/logo-mark.png`，10 个 HTML 的 `.mark img`（以及 `src/oauth-http.ts` 授权页头）改引用；`PUBLIC_ASSETS` 加 `/logo-mark.png`。
- **验收**：桌面页面标题 36px 衬线、与内容左对齐、无小标题；滚动时标题随页面滚走；≤639px 顶栏仍 sticky 且菜单键可用；设置页 `.settings-nav` sticky 偏移正确（`--topbar-height: 0`）；锚点跳转（`.record:target`、`scroll-margin-top`）不被遮挡。

### 阶段 4 · 组件与“陶土预算”
- 按 §8.3–§8.10 改 `base.css`、`components.css`、`pages.css`、`shell.css`；删重复规则（`.toast`/`.toasts` 一份、`.segmented` 一份、`.feature-cols` 一份）；
- `common.js:236-260` 注入的头像样式里的 `var(--accent)`（hover/选中）改 `--text`/`--border-strong`，`rgba(28,25,23,.38)` 改 `color-mix(in srgb, var(--text) 45%, transparent)`；
- 审计命令（在 `public/` 下）：
  ```bash
  # 1) 样式文件里不应再有硬编码颜色（tokens.css 除外）
  grep -nE "#[0-9a-fA-F]{3,8}\b|rgba?\(" css/base.css css/components.css css/shell.css css/pages.css
  # 2) 陶土变量使用点，应只剩 .mark、焦点光晕和品牌相关
  grep -nE "var\(--accent(-soft|-text)?\)|var\(--accent\)" css/*.css *.js
  # 3) 未加修饰类的裸 <button（默认=陶土主按钮），逐个确认每个视图区域至多一个
  grep -noE "<button[^>]*>" *.js | grep -vE "secondary|ghost|danger|icon-btn|page-tab|segment|switch|copy-btn|pin-btn"
  ```
- **验收**：①（1）只在 `tokens.css` 命中；②（2）命中项都已按 §8.3 表处理；③（3）每个页签/弹窗/表单区域至多 1 个主按钮；④ 开关打开是墨色；选中的页签是纸色 + 600；⑤ 删除按钮默认描边、二次确认变实心。

### 阶段 5 · 页面内容与 JS 小改动
- `memory-soul.js`：记忆管理弹窗“内容”段加 `class="prose"`；记忆卡摘要样式；
- `src/calendar.ts`：日历默认色 `#D97757` → `#CC785C`；
- `vault.js`/`machines.js`/`settings.js`：凭据字段按 §8.12（复制反馈、风险提示、`.copy-text` 悬停/聚焦样式；只加样式和提示，**不动 reveal 流程**）；
- `src/oauth-http.ts`：授权页内联样式换 token（§9）；
- `vault-totp.js:31` `AVATAR_PAIRS` 可保留；`pages.css` 的 `.totp-card.is-danger`/`.totp-ring-arc` 改危险色。
- **验收**：授权页（可用 `scripts/oauth-vectors.mjs` 的构造或本地访问 `/oauth/authorize?...`）在浅/暗色都对；日历新建默认色为 `#CC785C`；TOTP 最后 5 秒是危险色不是陶土。

### 阶段 6 · 暗色与默认主题
- `public/theme-boot.js`：缺省 `"light"`；
- 暗色 token 按 §5 写入两处；
- 在 `scripts/check.mjs` 加断言：`tokens.css` 里 `[data-theme="dark"]` 与 `prefers-color-scheme` 两块的声明集合相同；
- **验收**：清空 `localStorage` 后首次访问是浅色；切到暗色/跟随系统都正确；暗色里主按钮是 `#D97757` + 墨字；暗色截图里无纯黑、无白字压陶土。

### 阶段 7 · 文档与截图
- 更新 `docs/UI_ARCHITECTURE.md` §2（配色表）、§5（组件表）、§1 原则中“只显示末四位”的过时描述；
- 在 `acceptance-shots-claude/after/` 重新截全套，与 before 对照。

### 阶段 8 · 可选
- Noto Serif SC 子集化（§6.3，≤400KB 预算，需实测）；
- 页头副题 `.lede`（需要产品文案）；
- 日历色板、`.copy-text` 键盘可达。

### 总验收清单（全部勾上才算完成）
- [ ] 全站背景 `#FAF9F5`，**没有纯白卡片**；叶子卡片 `#EFE9DE`
- [ ] 墨色文字 `#141413`；`--text-3` 在纸/羊皮纸/凹槽上 ≥ 4.5:1
- [ ] 陶土 `#CC785C` 只出现在标志与主按钮家族（`--accent-button*`）、焦点色相；无陶土链接/选中底/开关/徽标
- [ ] 主按钮白字对比度 ≥ 4.5:1（预设 A 4.78:1，或预设 B 墨字 5.63:1）
- [ ] 页面标题 Newsreader 400（桌面 36px），无顶栏小标题，中文标题无负字距、字重 400
- [ ] 登录页未登录状态下字体与标志都能加载（`curl` 验证 200）
- [ ] 圆角统一 12px（内嵌小件 8px）；卡片零阴影
- [ ] 暗色为本征灰（`#16161D` 锚点）四档阶梯，四档明暗分明不同色平铺；默认浅色；暗色两份声明一致
- [ ] 明文凭据 + 点击复制行为不变，且有清晰的复制反馈与一次性风险提示
- [ ] `node scripts/check.mjs` 通过；1280/768/390 三档截图无横向滚动、无遮挡
- [ ] 未新增构建步骤/依赖；未引用任何外部字体 CDN

---

## 14. 可直接复制给 Agent 的提示词

```text
参考 Claude DESIGN.md：暖纸底 #FAF9F5，衬线大标题配无衬线正文，陶土橙 #CC785C 点缀主按钮。

你要把 OpenMos（仓库 chuyiyue/OpenMos，Cloudflare Workers + D1，管理面板在 public/，纯 HTML/CSS/JS，无构建、无 npm）的界面改成 Claude 设计风格。完整规范在 DESIGN.md，先读 §2.4（现状已是暖色，不是从零开始）、§4（token）、§8（组件）、§13（阶段与验收）。

硬性规则：
1. 只改 css 变量的值，不改变量名；新增变量只有 DESIGN.md §4 列出的（--surface-raised、--field-bg、--field-border、--accent-button-active、--focus、--info*、--fs-display、--lh-display、--fs-read、--lh-read、--fs-poster）。所有颜色从 public/css/tokens.css 取，除 tokens.css 外不再出现十六进制/rgba 颜色。
2. 全站纸底 #FAF9F5；容器（页面、.panel、弹窗、侧栏）是纸色，叶子卡片（.card、article.record、.auth-card）是羊皮纸 #EFE9DE，输入框填纸色；墨色文字 #141413；卡片零阴影，浮层才有暖色柔影；圆角统一 12px。
3. 陶土 #CC785C 只用于品牌标志与每个区域唯一的主按钮。主按钮底用 --accent-button #B5573A + 白字（4.78:1，因为白字压 #CC785C 只有 3.28:1，不达 AA）。陶土小字用 --accent-text #9C4A30。选中/开启/激活一律改成墨色 --text 与凹槽底，链接改墨色加下划线。按 DESIGN.md §8.3 的表逐项处理陶土使用点。
4. 字体：标题 Newsreader 400（衬线），界面 Inter，代码/ID/令牌 JetBrains Mono；三个 woff2 放 public/fonts/ 自托管（不要用任何 CDN）。中文标题走系统宋体栈，正文走系统黑体栈；中文标题不要 500/600 字重、不要负字距。阅读正文（记忆内容、Soul、指引）用衬线 17px / 行高 1.7 / 最宽 38em。
5. 必须同步改 src/index.ts 的 isPublicAsset()，放行 /fonts/，并把新标志 /logo-mark.png 加进 PUBLIC_ASSETS，否则登录页拿不到字体和标志。
6. 桌面端顶栏改成不 sticky 的编辑部页头：标题 --fs-display，与 .page 左对齐；手机端保留紧凑 sticky 顶栏。
7. 暗色模式保留，改成本征灰蓝紫色相阶梯（DESIGN.md §5：`#16161D` 锚点、背景/卡片/浮层/悬浮态四档分明），默认主题为浅色（public/theme-boot.js）。暗色里主按钮是 #D97757 + 墨字。
8. 凭据明文展示 + 点击复制是用户的既定产品决策，不要改回掩码，不要动 reveal 流程；只做 §8.12 规定的样式、复制反馈和一次性风险提示。
9. 不要引入构建步骤、npm 依赖或外部字体。不要往 DOM 里加第二个 h1。
10. 每个阶段（DESIGN.md §13）一次提交；每次提交前跑 node scripts/check.mjs。不要 push、不要部署，除非用户明确要求。完成后在 acceptance-shots-claude/ 放 before/after 截图（1280/768/390，浅色+暗色），并按 §13 总验收清单逐条自检后汇报。

按阶段 0 → 7 的顺序做，阶段 8 是可选项，先问我。
```

---

## 附录 A · 会被触及的文件

| 文件 | 阶段 | 改什么 |
| --- | --- | --- |
| `public/css/tokens.css` | 1、6 | 全部 token 值；新增变量；`@font-face`；暗色两份块 |
| `public/css/base.css` | 2、4 | 标题字体/字重/字距；按钮默认/次/幽灵/危险；`a` 链接；`:focus-visible`；`.prose` |
| `public/css/components.css` | 4 | 输入框/下拉/开关/分段/卡片/面板/徽标/callout/弹窗/菜单/吐司；删重复；`.pop-menu` 阴影；`.card-actions > button.accent` 去除；`.cs-opt.is-selected` 等陶土点 |
| `public/css/shell.css` | 3 | 顶栏、侧栏选中态、`.auth-card`、平板/手机规则、`.mark` |
| `public/css/pages.css` | 2、4、5 | `.stat-value`、等宽栈、`.cal-*`、`.page-tab`、`.settings-nav`、`.session-row.is-current`、`.totp-*`、`.misub-meter-fill`、`.wiz-device`、`@media (hover:none)` 块里的 `.secondary:hover` 底色（`--surface` → `--field-bg`） |
| `public/theme-boot.js` | 6 | 缺省主题 `light` |
| `public/shell.js` | 6（核对） | `THEME_CYCLE` 保持；确认缺省行为与文案 |
| `public/common.js` | 4、5 | 约 236–260 行注入的头像样式里的陶土色与 `rgba`；`.copy-text` 渲染处（可选加键盘属性） |
| `public/memory-soul.js` | 5 | 记忆管理弹窗“内容”段加 `.prose`；摘要样式 |
| `public/vault.js`、`vault-totp.js`、`machines.js`、`settings.js` | 5 | 凭据区的复制反馈/风险提示（只加不改流程）；`AVATAR_PAIRS` 核对 |
| `public/*.html`（10 个含 `.mark img` 的页面） | 3 | `/logo.png` → `/logo-mark.png`（favicon 先不动）；可选 preload 字体 |
| `public/fonts/` | 1 | 新增 3 个 woff2 + 许可证 |
| `public/logo-mark.png` | 3 | 新增（参考 `/workspace/hivemos-design/assets/logo-mark-128.png`） |
| `src/index.ts` | 1、3 | `isPublicAsset()` 放行 `/fonts/`；`PUBLIC_ASSETS` 加 `/logo-mark.png` |
| `src/oauth-http.ts` | 3、5 | 授权页头部标志；内联 `<style>` 改 token |
| `src/calendar.ts` | 5 | `readColor` 默认值 `#D97757` → `#CC785C`（第 688 行） |
| `scripts/check.mjs` | 6 | 加暗色两份声明一致断言（可选） |
| `docs/UI_ARCHITECTURE.md` | 7 | 更新配色/组件/原则，去掉过时的“只显示末四位”表述 |
| `acceptance-shots-claude/` | 0、7 | 新增 before/after 截图 |

**不需要改**：`public/registry.js`、`public/icons.svg`、`public/avatars.js`、`public/oauth-authorize.js`（逻辑）、跳转桩 HTML、所有 `src/*.ts` 里的业务/接口代码、`migrations/`、`wrangler.jsonc`。

## 附录 B · 对比度计算脚本

```python
def lin(c):
    c /= 255
    return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
def L(h):
    h = h.lstrip('#'); r, g, b = [int(h[i:i+2], 16) for i in (0, 2, 4)]
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
def cr(a, b):
    la, lb = sorted((L(a), L(b)), reverse=True)
    return (la + 0.05) / (lb + 0.05)

for fg, bg in [("#CC785C","#FAF9F5"), ("#FFFFFF","#CC785C"), ("#141413","#CC785C"),
               ("#FFFFFF","#B5573A"), ("#9C4A30","#EFE9DE"), ("#625E53","#E6DFD0")]:
    print(fg, bg, round(cr(fg, bg), 2))
# → 3.11, 3.28, 5.63, 4.78, 5.06, 4.88
```

## 附录 C · 现状里使用陶土变量的位置（改前清单，`main@6eeca03`）

`var(--accent)` / `--accent-soft` / `--accent-text` / `--accent-button` / `--on-accent` 的使用行（agent 逐条处理，处理方式见 §8.3 表；`base.css` 的 `.mark`、按钮本体、`:focus-visible` 属于允许项）：

- `base.css`：54-55（主按钮）、63、98（链接）、103-105（焦点）、135（`.mark`）
- `components.css`：20-21（输入聚焦）、119-120（`.badge.is-accent`）、375-376（开关）、415、421、426、428、442（`.perm-*`）、508（`.pin-btn`）、536（`.card-actions > button.accent`）、568、680（`:focus-visible` 光晕，允许）、783（`.manage-name-edit:hover`）、800（`.copy-text:hover`）、892（`.cs-btn` 聚焦）、927（`.cs-opt.is-selected`）、930（`.cs-check`）
- `shell.css`：83-87（导航选中）、218（`.sidebar-add:hover`）、268-272（`.device-link.is-active`）、291、333-334（`.account-btn.active`）、344
- `pages.css`：51（`.record:target`）、162、169、177（`.cal-today/.cal-event`）、186-187（`.cal-selected`）、215、219（`.wiz-device`）、225（`.conn-admin .record.is-selected`）、283、303（`.port-url`）、325-331（`.choice-row`、`.tag-human`）、368（`.record.is-selected`）、378、394、402、407-408（`:active`/`hover:none`）、533-534（`.settings-nav a.is-active`）、552（`.settings-section:target`）、593（`.strength`）、630（`.session-row.is-current`）、694（`.totp-chip`）、704、706、754（TOTP 最后 5 秒）、855、874（`.totp-drop.is-over`、`.totp-import-check`）、904（`.misub-meter-fill`）、920
- JS：`common.js:246、257、258`（头像样式注入）、`vault-totp.js:31`（`AVATAR_PAIRS`）

## 附录 D · 已知风险与取舍

- **陶土按钮用 `#B5573A` 而非字面 `#CC785C`**：为了 WCAG AA。想要字面陶土就用 §4.4 预设 B（墨字）。
- **默认主题改浅色**会改变已有暗色系统用户的“首次默认”，已设置过主题的人不受影响；如果用户不同意，保留 `system` 即可，其余设计不依赖这一步。
- **标志换色**是品牌决策，可以单独跳过（§8.1 有降级方案）。
- **Windows 中文标题是宋体**（现状如此）；子集化 Noto Serif SC 是可选项，体积为估算。
- **桌面顶栏不再 sticky**：长页面里看不到标题；这是“页头像书页标题”的取舍。若用户更希望标题常驻，可改为 sticky 但缩到 `--fs-xl`（24px）。
- `docs/UI_ARCHITECTURE.md` 有过时内容（§2.2 的“关键段落写死占位”等），改完样式后顺手校正，不要把它当现状的权威来源。
