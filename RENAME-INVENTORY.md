# OpenMos 改名盘点

基线：`origin/main` = `69880dee318848fa1ed6633f3b265444086a71d8`（短号 `69880de`）。现场 `git fetch origin` 后 `git rev-parse origin/main` 与 HEAD 一致。

盘点时分支 `task/rename-openmos` 指向该提交，代码尚未改。下面行号都是改前行号。

检索：全仓大小写不敏感 `hivemos`（因此覆盖 HiveMos、hivemos、HIVEMOS）。`HiveMOS` 另搜为 0。独立 token `mos` 用词界，不按子串替换。

## 决定摘要

| 决定 | 条数 |
| --- | ---: |
| 不动-门 | 23 |
| 只登记 | 5 |
| 改 | 142 |
| 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） | 22 |

独立 token `mos`：3 处，全部不动-门 (c)。

## 不在命中里、按简报登记

| 项 | 结果 | 决定 |
| --- | --- | --- |
| `package.json` | 仓库没有这个文件。`src/version.ts` 写明 HiveMos 没有 package.json | 只登记 |
| KV 命名空间 | `wrangler.jsonc` 没有 `kv_namespaces`，源码没有 KV 绑定 | 只登记（没有以 hivemos 命名的 KV） |
| `custom.hivemos` 目录 | 本仓库没有这个目录，也没有连接器目录名 | 只登记，不改目录 |
| `public/logo-mark.png`、`public/logo-mark-128.png` | 无字陶土点阵标 | 不动 |
| 设置页 TOTP 验证码框 `data-1p-ignore` | 不在本次名称命中里。`public/settings.js` 的验证码输入没有手写该属性；`public/common.js` 会给密钥类输入补上 | 不动（2026-12-04 已关闭项） |
| Worker 脚本名 `hivemos` | `wrangler.jsonc` 的 `name` | 不动-门 (a) |
| D1 `hivemos`，id `6c07d734-ca39-41ea-ba81-2a392e4abdf2` | 绑定名 `DB`，库名保持 | 不动-门 (b) |
| 域名 `mos.loko.pp.ua`、`mos.1791147.xyz` | `routes` 与 `CUSTOM_DOMAIN` | 不动-门 (c) |
| Vectorize 索引 `hivemos-memories` | 生产资源名。改 `index_name` 会让下次部署指向不存在的索引 | 不动-门（与 D1/KV 同类，本线不改，等用户定） |
| `https://hivemos.lokfu.workers.dev` | 子域跟随 Worker 脚本名。`workers_dev: false`，线上 404 是预期 | 不动-门 (a) |

## 口径

- **改**：用户可见品牌 HiveMos 改为 OpenMos。代码里的常量、变量名、注释、本地存储键、Cookie 名、自定义事件名、下载文件名、健康检查 `service` 字段，以及文档里跟着这些标识走的句子，一起改。
- **改（兼容）**：验证码导出格式。新导出写 `app: \"openmos\"`，界面文案是 OpenMos JSON。导入仍接受旧文件的 `app: \"hivemos\"` 和请求里的 `format: \"hivemos\"`，已导出的验证码文件还能导回。
- **不动-门**：Worker 名、D1 库名、所有按这个库名调用的 wrangler 命令、生产域名、Vectorize 索引名、workers.dev 子域。文档里复述这些真实资源名的句子不改。
- **只登记**：迁移里的历史种子和注释；已提交的验收记录；DESIGN.md 里 `/workspace/hivemos-design/` 这条历史路径。
- 这些效果要等用户点头部署才会发生，本线不部署：会话 Cookie 改名后需要重新登录；`localStorage` 键改名后主题、侧栏收起、表格尺寸偏好会回到默认。验证器里已经录入的旧 issuer 名称保持到重新绑定，验证码计算不变。

## hivemos / HiveMos 逐项

| 文件 | 行 | 原文片段 | 类别 | 决定 |
| --- | ---: | --- | --- | --- |
| `wrangler.jsonc` | 3 | "name": "hivemos", | 生产资源 | 不动-门 |
| `wrangler.jsonc` | 23 | "vectorize": [{ "binding": "MEMORY_VECTORS", "index_name": "hivemos-memories" }], | 生产资源 | 不动-门 |
| `wrangler.jsonc` | 34 | "database_name": "hivemos", | 生产资源 | 不动-门 |
| `wrangler.jsonc` | 35 | // 部署前用 wrangler d1 create hivemos 回填 | 生产资源 | 不动-门 |
| `docs/UI_ARCHITECTURE.md` | 1 | # HiveMos UI 架构 | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 104 | `public/theme-boot.js` 在样式表之前运行，读取 `localStorage["hivemos-theme"]`（`light`、`dark` 或 `system`，缺省 `light`），写到 `<html data-theme>`。顶栏按钮按「跟随系统 → 浅色 → 深色」循环，并把同一键... | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 113 | .sidebar-brand-row        品牌（H + HiveMos）+ 收起按钮 | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 130 | \| 桌面 \| 1024px \| `min-width: 1024px` \| 侧栏 248px，可收成 64px 图标轨。收起状态记在 `localStorage["hivemos-sidebar"]`。内容区 `min(1080px, 100% - 64px)` 居中 \| | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 215 | - **MCP 设置**：聚合入口 `https://hivemos.example/mcp`（可复制）、访问令牌只显示 `•••• 88c0`、已登记服务列表（与 MCP 页同一组服务，状态用已启用 / 已停用）。 | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 276 | wrangler.jsonc          name: hivemos，assets: ./public，D1 绑定 DB，main: src/index.ts | 文档 | 不动-门 |
| `docs/UI_ARCHITECTURE.md` | 292 | registry.js           HIVEMOS_MODULES | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 308 | `wrangler.jsonc` 的 `compatibility_date` 是 `2026-10-30`。`assets.run_worker_first` 是 `["/*"]`，请求先进入 Worker，会话通过后才 `env.ASSETS.fetch`。`html_handling` 为 `auto-tr... | 文档 | 不动-门 |
| `docs/UI_ARCHITECTURE.md` | 329 | { "ok": true, "service": "hivemos" } | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 430 | 登录成功生成 32 字节随机数，Cookie 里是带 `hvm_` 前缀的明文，D1 只存这段明文的 SHA-256 十六进制。Cookie 名 `hivemos_session`，属性为 HttpOnly、Path=/、SameSite=Lax，Max-Age 等于 `SESSION_TTL_SECONDS`（... | 文档 | 改 |
| `docs/UI_ARCHITECTURE.md` | 444 | `wrangler.jsonc` 的 D1 绑定名是 `DB`，`database_name` 是 `hivemos`，`database_id` 先留空字符串。部署前执行 `npx wrangler d1 create hivemos`，把返回的 UUID 填回 `database_id`，再执行 `npx w... | 文档 | 不动-门 |
| `docs/MCP_REGISTRY.md` | 1 | # HiveMos MCP 注册表 | 文档 | 改 |
| `docs/MCP_REGISTRY.md` | 3 | 注册表只负责发现。Agent 从 `POST /mcp` 查到条目、取回端点和配置模板，然后自己直连下游。调用流量不经过 HiveMos。本期不做端到端加密，也不做密钥租约。 | 文档 | 改 |
| `docs/MCP_REGISTRY.md` | 142 | 拿到上面的对象之后，Agent 按 `transport` 自己连接 `endpoint_url`。`config` 是模板，把 `{{vault://…}}` 换成自己保险库里的值再发出去。HiveMos 不代发，也看不到下游调用。 | 文档 | 改 |
| `docs/MCP_REGISTRY.md` | 188 | 种子写在 `migrations/0002_mcp_registry.sql` 末尾，没有单独的 `seed.sql`。`npx wrangler d1 migrations apply hivemos --local`（或 `--remote`）会建表并插入这两行。说明里都标了「种子条目」。 | 文档 | 不动-门 |
| `docs/MCP_REGISTRY.md` | 202 | npx wrangler d1 migrations apply hivemos --local | 文档 | 不动-门 |
| `src/backup-github.ts` | 48 | "user-agent": "HiveMos-Backup", | 内部标识 | 改 |
| `src/env.ts` | 45 | // 记忆向量索引（hivemos-memories）。本地 dev 不绑定，搜索与回填自动降级。 | 内部标识 | 不动-门 |
| `src/totp.ts` | 17 | export const TOTP_ISSUER = "HiveMos"; | 内部标识 | 改 |
| `src/backup-export.ts` | 16 | export const BACKUP_FORMAT = "hivemos.backup"; | 内部标识 | 改 |
| `src/backup-export.ts` | 45 | const PACKAGE_README = `# HiveMos 系统配置备份 | 内部标识 | 改 |
| `src/backup-export.ts` | 47 | 本目录由 HiveMos 的「同步与备份」导出，供人工查看与将来的恢复使用。 | 内部标识 | 改 |
| `src/backup-export.ts` | 605 | generated_by: "HiveMos", | 内部标识 | 改 |
| `src/ssh-probe.ts` | 49 | const CLIENT_VERSION = "SSH-2.0-HiveMosProbe_1.0"; | 内部标识 | 改 |
| `src/version.ts` | 2 | // from package.json; HiveMos has no package.json, so these stay source | 内部标识 | 改 |
| `src/machines.ts` | 1016 | // HiveMos has no registered trigger, so there is deliberately no scheduled | 内部标识 | 改 |
| `src/registry.ts` | 861 | clientInfo: { name: "HiveMos", version: "0.1.0" }, | 内部标识 | 改 |
| `src/auth.ts` | 4 | export const SESSION_COOKIE = "hivemos_session"; | 内部标识 | 改 |
| `src/providers.ts` | 611 | clientInfo: { name: "HiveMos", version: "1" }, | 内部标识 | 改 |
| `src/vault-http.ts` | 542 | const formatValue = body["format"] === undefined ? "hivemos" : body["format"]; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-http.ts` | 543 | if (formatValue !== "hivemos" && formatValue !== "aegis" && formatValue !== "otpauth") { | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-http.ts` | 544 | return json({ ok: false, error: "导出格式只支持 hivemos、aegis、otpauth" }, 400); | 用户可见文案 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-http.ts` | 549 | if (encrypt && format !== "hivemos") { | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-http.ts` | 550 | return json({ ok: false, error: "只有 HiveMos 格式支持口令加密" }, 400); | 用户可见文案 | 改 |
| `src/system-http.ts` | 26 | const DATABASE_NAME = "hivemos"; // d1_databases[0].database_name | 生产资源 | 不动-门 |
| `src/system-http.ts` | 28 | const WORKERS_DEV_URL = "https://hivemos.lokfu.workers.dev"; // workers_dev subdomain | 生产资源 | 不动-门 |
| `src/calendar.ts` | 910 | const uid = typeof input.uid === "string" && input.uid.trim() ? input.uid.trim() : id + "@hivemos"; | 内部标识 | 改 |
| `src/calendar.ts` | 1435 | "PRODID:-//HiveMos//Calendar 1.0//CN", | 内部标识 | 改 |
| `src/calendar.ts` | 1520 | id, cal.id, uidOverride ?? (parsed.uid \|\| id + "@hivemos"), parsed.title, parsed.description, parsed.location, | 内部标识 | 改 |
| `src/calendar.ts` | 1583 | const headers: Record<string, string> = { "user-agent": "HiveMos/0.1 calendar-sync", accept: "text/calendar, text/plain, */*" }; | 内部标识 | 改 |
| `src/mcp.ts` | 1121 | serverInfo: { name: "HiveMos", version: "0.1.0" }, | 内部标识 | 改 |
| `src/backup-webdav.ts` | 149 | "hivemos-backup-" + | 内部标识 | 改 |
| `src/memory-vector.ts` | 1 | // 记忆向量：Workers AI（@cf/baai/bge-m3）+ Vectorize（hivemos-memories）。 | 内部标识 | 不动-门 |
| `src/vault-totp.ts` | 925 | // ---- HiveMos JSON（明文或口令加密信封） ------------------------------------ | 用户可见文案 | 改 |
| `src/vault-totp.ts` | 927 | function parseHivemos(root: JsonRecord): { format: string; entries: RawEntry[] } { | 内部标识 | 改 |
| `src/vault-totp.ts` | 929 | if (!Array.isArray(list)) throw new VaultError("不是 HiveMos 验证码导出文件"); | 内部标识 | 改 |
| `src/vault-totp.ts` | 949 | if (entries.length === 0) throw new VaultError("HiveMos 导出文件里没有验证码条目"); | 内部标识 | 改 |
| `src/vault-totp.ts` | 950 | return { format: "hivemos", entries }; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 955 | async function decryptHivemosEnvelope(root: JsonRecord, password: string): Promise<JsonRecord> { | 内部标识 | 改 |
| `src/vault-totp.ts` | 1023 | if (rootLooksHivemos(json)) { | 内部标识 | 改 |
| `src/vault-totp.ts` | 1026 | parsed = parseHivemos(await decryptHivemosEnvelope(json, password)); | 内部标识 | 改 |
| `src/vault-totp.ts` | 1028 | parsed = parseHivemos(json); | 内部标识 | 改 |
| `src/vault-totp.ts` | 1035 | throw new VaultError("无法识别的备份格式（既不是 HiveMos、Aegis 也不是 2FAS）"); | 内部标识 | 改 |
| `src/vault-totp.ts` | 1201 | // 判定的公共入口：`app:"hivemos"` / `kind:"totp-export"` 二选一即可，都对 | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1203 | function rootLooksHivemos(root: JsonRecord): boolean { | 内部标识 | 改 |
| `src/vault-totp.ts` | 1204 | return root["app"] === "hivemos" \|\| root["kind"] === "totp-export" \|\| (root["encrypted"] === true && !!root["data"]); | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1209 | // 三种格式：hivemos（本系统 JSON，可再导回，encrypt=true 走口令信封）、aegis | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1214 | export type TotpExportFormat = "hivemos" \| "aegis" \| "otpauth"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1231 | return value === "hivemos" \|\| value === "aegis" \|\| value === "otpauth"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1242 | if (format === "otpauth") return `hivemos-totp-${stamp}.txt`; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1243 | return `hivemos-${format}-${stamp}.json`; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1269 | app: "hivemos", | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1288 | if (!isExportFormat(options.format)) throw new VaultError("导出格式只支持 hivemos、aegis、otpauth"); | 用户可见文案 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1291 | if (options.encrypt && options.format !== "hivemos") { | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/vault-totp.ts` | 1292 | throw new VaultError("只有 HiveMos 格式支持口令加密"); | 用户可见文案 | 改 |
| `src/vault-totp.ts` | 1391 | app: "hivemos", | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `src/calendar-http.ts` | 76 | "content-disposition": "attachment; filename=\"hivemos.ics\"", | 内部标识 | 改 |
| `src/vault-guide.ts` | 3 | // 定位写死：HiveMos 只告诉被授权的 agent「这条凭据在哪个服务商、引用是 | 内部标识 | 改 |
| `src/index.ts` | 86 | if (path === "/api/health") return json({ ok: true, service: "hivemos" }); | 内部标识 | 改 |
| `src/oauth-http.ts` | 193 | "<title>" + escapeHtml(title) + " · HiveMos</title>\n" + | 用户可见文案 | 改 |
| `src/oauth-http.ts` | 285 | " 正在请求创建一个应用，代表它访问你的 HiveMos</p>" + | 内部标识 | 改 |
| `src/github.ts` | 38 | export const GITHUB_STATE_COOKIE = "hivemos_gh_state"; | 内部标识 | 改 |
| `src/github.ts` | 39 | export const GITHUB_INTENT_COOKIE = "hivemos_gh_intent"; | 内部标识 | 改 |
| `src/github.ts` | 333 | "user-agent": "HiveMos", | 内部标识 | 改 |
| `src/github.ts` | 352 | "user-agent": "HiveMos", | 内部标识 | 改 |
| `src/oauth.ts` | 1 | // HiveMos 自身的 OAuth 2.0 授权服务器（授权码 + PKCE S256）。 | 内部标识 | 改 |
| `.github/workflows/deploy.yml` | 1 | # CI deploy for HiveMos — the SMSinBox model: repository secrets are the | 内部标识 | 改 |
| `.github/workflows/deploy.yml` | 13 | #                          run D1 commands against the hivemos database | 内部标识 | 不动-门 |
| `.github/workflows/deploy.yml` | 14 | #   CLOUDFLARE_ACCOUNT_ID  Cloudflare account that owns the hivemos Worker | 内部标识 | 不动-门 |
| `.github/workflows/deploy.yml` | 43 | group: hivemos-production-deploy | 内部标识 | 改 |
| `DESIGN.md` | 1 | # HiveMos · DESIGN.md（Claude 风格：Paper, ink & clay） | 文档 | 改 |
| `DESIGN.md` | 3 | > 给 AI 编码 Agent 看的 UI/UX 改造规范。目标：把 HiveMos 管理面板（`public/` 下的无构建 HTML/CSS/JS）改成 getdesign.md 上 “Claude” 那套设计：**暖纸底、墨色文字、衬线大标题、陶土色只给主按钮和标志**。 | 文档 | 改 |
| `DESIGN.md` | 4 | > 依据：仓库 `chuyiyue/HiveMos` `main @ 6eeca03`（本文所有文件路径、类名、变量名都已对照该提交核实）。设计参照：两张 Claude 设计卡（“Paper, ink & clay / A page to think on”与 “暖纸书卷”）。 | 文档 | 改 |
| `DESIGN.md` | 61 | 侧栏导航由 `public/registry.js`（`window.HIVEMOS_MODULES`）→ `public/shell.js` 渲染：总览 / Agents / 云计算资源 / 记忆与 Soul / MCP 与 Skills / 任务与日历 / 保险库；设置和登录 `nav: false`（设置入... | 文档 | 改 |
| `DESIGN.md` | 287 | - 默认改浅色：`public/theme-boot.js` 缺省值由 `"system"` 改为 `"light"`（`stored` 为空时），`public/shell.js:9` 的 `THEME_CYCLE` 仍保留 `system → light → dark` 三态（用户可以选“跟随系统”）。这样新... | 文档 | 改 |
| `DESIGN.md` | 476 | - 目标：标志用陶土色点阵、透明底。已生成参考文件：`/workspace/hivemos-design/assets/logo-mark.png`（512×512，53,988 B）和 `logo-mark-128.png`（128×128，18,707 B）——就是把现有 `logo.png` 的亮度当 al... | 文档 | 只登记 |
| `DESIGN.md` | 808 | 你要把 HiveMos（仓库 chuyiyue/HiveMos，Cloudflare Workers + D1，管理面板在 public/，纯 HTML/CSS/JS，无构建、无 npm）的界面改成 Claude 设计风格。完整规范在 DESIGN.md，先读 §2.4（现状已是暖色，不是从零开始）、§4（tok... | 文档 | 改 |
| `DESIGN.md` | 844 | \| `public/logo-mark.png` \| 3 \| 新增（参考 `/workspace/hivemos-design/assets/logo-mark-128.png`） \| | 文档 | 只登记 |
| `README.md` | 2 | <img src="public/logo-mark.png" alt="HiveMos" width="120"> | 文档 | 改 |
| `README.md` | 5 | <h1 align="center">HiveMos</h1> | 文档 | 改 |
| `README.md` | 11 | HiveMos 是为多个 AI Agent 准备的「中枢」：每个 Agent 的身份、权限、记忆、人格（Soul）、技能、任务和日历都集中存放在一处，由 Agent 通过 MCP 协议随时取用和更新，管理员则通过一个 Web 面板统一管理。 | 文档 | 改 |
| `README.md` | 13 | 它解决的是多 Agent 场景下配置四处散落的问题：不用再把每个 Agent 的记忆、技能包、接入凭据分别塞进每台机器。Workers 端是唯一事实来源，Agent 在哪里运行，就从哪里连回 HiveMos 拿自己的配置。 | 文档 | 改 |
| `README.md` | 30 | - 下游 MCP 服务注册表：登记名称、端点与连接配置，Agent 用 `mcp_search` / `mcp_list` 发现服务，用 `mcp_get` 取连接配置去直连——HiveMos 只做注册与发现，不代理转发流量 | 文档 | 改 |
| `README.md` | 121 | npx wrangler d1 create hivemos | 文档 | 不动-门 |
| `README.md` | 135 | npx wrangler d1 migrations apply hivemos --local | 文档 | 不动-门 |
| `README.md` | 139 | 未登录访问页面会跳转到 `/login.html`；`GET /api/health` 返回 `{"ok":true,"service":"hivemos"}`。 | 文档 | 改 |
| `README.md` | 152 | HiveMos 是个人自托管项目，按现状提供。数据全部存放在部署者自己的 Cloudflare 账号内，不经过任何第三方服务。 | 文档 | 改 |
| `public/agents.js` | 573 | window.dispatchEvent(new CustomEvent("hivemos:sidebar-refresh")); | 内部标识 | 改 |
| `public/agents.js` | 689 | window.dispatchEvent(new CustomEvent("hivemos:sidebar-refresh")); | 内部标识 | 改 |
| `public/agents.js` | 715 | window.dispatchEvent(new CustomEvent("hivemos:sidebar-refresh")); | 内部标识 | 改 |
| `public/tasks.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/sidebar-boot.js` | 14 | var SIDEBAR_KEY = "hivemos-sidebar"; | 内部标识 | 改 |
| `public/sidebar-boot.js` | 16 | window.__HIVEMOS_SIDEBAR_BOOT__ = true; | 内部标识 | 改 |
| `public/sidebar-boot.js` | 47 | var items = window.HIVEMOS_MODULES \|\| []; | 内部标识 | 改 |
| `public/theme-boot.js` | 2 | var stored = localStorage.getItem("hivemos-theme"); | 内部标识 | 改 |
| `public/mcp.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/index.js` | 351 | sizeKey: "hivemos-records-size", | 内部标识 | 改 |
| `public/index.js` | 377 | sizeKey: "hivemos-oplog-size", | 内部标识 | 改 |
| `public/tasks-calendar.html` | 7 | <title>任务与日历 · HiveMos</title> | 用户可见文案 | 改 |
| `public/tasks-calendar.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/tasks-calendar.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/mcp-skills.html` | 7 | <title>MCP 与 Skills · HiveMos</title> | 用户可见文案 | 改 |
| `public/mcp-skills.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/mcp-skills.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/skills.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/settings.js` | 820 | window.dispatchEvent(new CustomEvent("hivemos:sidebar-refresh")); | 内部标识 | 改 |
| `public/settings.js` | 958 | '<label>仓库名<input data-field="ghRepo" name="ghRepo" type="text" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="例如 h... | 用户可见文案 | 改 |
| `public/settings.js` | 1001 | '<label>远程目录<input data-field="wdDir" name="wdDir" type="text" maxlength="300" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="可留空，例... | 用户可见文案 | 改 |
| `public/shell.js` | 7 | var THEME_KEY = "hivemos-theme"; | 内部标识 | 改 |
| `public/shell.js` | 8 | var SIDEBAR_KEY = "hivemos-sidebar"; | 内部标识 | 改 |
| `public/shell.js` | 138 | var items = window.HIVEMOS_MODULES \|\| []; | 内部标识 | 改 |
| `public/shell.js` | 504 | window.addEventListener("hivemos:sidebar-refresh", loadSidebarAgents); | 内部标识 | 改 |
| `public/shell.js` | 505 | var chromeDone = !!window.__HIVEMOS_SIDEBAR_BOOT__ && | 内部标识 | 改 |
| `public/404.html` | 7 | <title>找不到页面 · HiveMos</title> | 用户可见文案 | 改 |
| `public/404.html` | 16 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/agents.html` | 7 | <title>Agents · HiveMos</title> | 用户可见文案 | 改 |
| `public/agents.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/agents.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/vault.html` | 7 | <title>保险库 · HiveMos</title> | 用户可见文案 | 改 |
| `public/vault.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/vault.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/login.html` | 7 | <title>登录 · HiveMos</title> | 用户可见文案 | 改 |
| `public/login.html` | 16 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/memory-soul.html` | 7 | <title>记忆与 Soul · HiveMos</title> | 用户可见文案 | 改 |
| `public/memory-soul.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/memory-soul.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/machines.html` | 7 | <title>云计算资源 · HiveMos</title> | 用户可见文案 | 改 |
| `public/machines.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/machines.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/common.js` | 1083 | window.dispatchEvent(new CustomEvent("hivemos:sidebar-refresh")); | 内部标识 | 改 |
| `public/common.js` | 1482 | var AVATAR_RECENT_KEY = "hivemos-avatar-recent"; | 内部标识 | 改 |
| `public/common.js` | 2424 | if (localStorage.getItem("hivemos-credential-notice:" + location.pathname)) return ""; | 内部标识 | 改 |
| `public/common.js` | 2740 | localStorage.setItem("hivemos-credential-notice:" + location.pathname, "1"); | 内部标识 | 改 |
| `public/gateway.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/settings.html` | 7 | <title>设置 · HiveMos</title> | 用户可见文案 | 改 |
| `public/settings.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/settings.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/memory.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/css/components.css` | 203 | button, in HiveMos colors). Opens a form dialog; forms never sit inline | 用户可见文案 | 改 |
| `public/vault-totp.js` | 1285 | "<div class=\"tag-field\"><span>格式</span>" + segmentedHtml("exp_format", [["hivemos", "HiveMos JSON"], ["aegis", "Aegis JSON"], ["otpauth", "验证码链接"]], "hivem... | 用户可见文案 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `public/vault-totp.js` | 1387 | var format = formVal(dialog, "exp_format") \|\| "hivemos"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `public/vault-totp.js` | 1389 | var isHivemos = format === "hivemos"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `public/vault-totp.js` | 1394 | if (encRow) encRow.hidden = !isHivemos; | 内部标识 | 改 |
| `public/vault-totp.js` | 1395 | if (pwRow) pwRow.hidden = !(isHivemos && encryptOn); | 内部标识 | 改 |
| `public/vault-totp.js` | 1396 | if (note) note.hidden = !(isHivemos && encryptOn); | 内部标识 | 改 |
| `public/vault-totp.js` | 1397 | if (warn) warn.hidden = isHivemos; | 内部标识 | 改 |
| `public/vault-totp.js` | 1477 | var format = formVal(dialog, "exp_format") \|\| "hivemos"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `public/vault-totp.js` | 1482 | var encrypt = format === "hivemos" && formVal(dialog, "exp_encrypt") === "1"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `public/vault-totp.js` | 1495 | a.download = result.data.filename \|\| "hivemos-totp.json"; | 内部标识 | 改（写入与界面改为 openmos；导入仍接受旧值 hivemos） |
| `public/icons.js` | 2 | // HiveMos shared icon registry. One place describes every brand icon the app | 用户可见文案 | 改 |
| `public/soul.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/index.html` | 7 | <title>总览 · HiveMos</title> | 用户可见文案 | 改 |
| `public/index.html` | 9 | <script>try{document.documentElement.setAttribute("data-sidebar",localStorage.getItem("hivemos-sidebar")==="collapsed"?"collapsed":"expanded")}catch(error){d... | 内部标识 | 改 |
| `public/index.html` | 19 | <span class="brand-name">HiveMos</span> | 用户可见文案 | 改 |
| `public/registry.js` | 11 | window.HIVEMOS_MODULES = Object.freeze([ | 内部标识 | 改 |
| `public/calendar.html` | 5 | <title>跳转 · HiveMos</title> | 用户可见文案 | 改 |
| `public/vault-guide.js` | 34 | connect_guide: "用 op CLI 2.x 读取，服务账号令牌由使用者在自己设备上保存，HiveMos 不经手。库名「AI 凭据」，引用形如 op://AI 凭据/<条目>/<字段>，字段名按条目页签里的实际名称填写", | 用户可见文案 | 改 |
| `public/vault-guide.js` | 42 | connect_guide: "Bitwarden Secrets Manager，组织「HiveMos 运维」。用 bws CLI 以机器账号登录后按机密 ID 读取，引用写成「项目名 / 机密 ID」，项目在 Secrets Manager 控制台的 Projects 页查看", | 用户可见文案 | 改 |
| `migrations/0009_machines.sql` | 55 | ('wk_hivemos', 'worker', 'hivemos', '', '', '本控制面', '最新提交', 'active', '', | 历史迁移 | 只登记 |
| `migrations/0077_vault_guide.sql` | 3 | -- （没有 token / password / secret / value 类列名）；HiveMos 对 | 历史迁移 | 只登记 |
| `migrations/0014_cleanup_seeds.sql` | 4 | DELETE FROM machines WHERE id IN ('pc_hk', 'pc_local', 'sv_sg', 'sv_sh', 'wk_hivemos', 'wk_mail', 'wk_sms'); | 历史迁移 | 只登记 |
| `scripts/cred-reveal2-vectors.mjs` | 162 | "https://dav.example.test/", "davuser", wdEnc, WD_PASS.slice(-4), "hivemos", 0, 1, "", "", 1, 1, | 内部标识 | 改 |
| `scripts/backup-dryrun.mjs` | 7 | // 产物落在 /tmp/hivemos-backup-dryrun/（目录树 + 同名 zip），终端打印包内 | 内部标识 | 改 |
| `scripts/backup-dryrun.mjs` | 16 | const OUT = "/tmp/hivemos-backup-dryrun"; | 内部标识 | 改 |
| `scripts/backup-dryrun.mjs` | 150 | repo: "hivemos-config", | 内部标识 | 改 |
| `scripts/backup-dryrun.mjs` | 152 | path_prefix: "backups/hivemos", | 内部标识 | 改 |
| `scripts/backup-dryrun.mjs` | 275 | const zipName = "hivemos-backup-20261108-000000.zip"; | 内部标识 | 改 |
| `scripts/check.mjs` | 2 | // Pre-deploy guard for HiveMos. | 内部标识 | 改 |
| `scripts/deploy.sh` | 2 | # Deploy HiveMos — always through the guard. | 内部标识 | 改 |
| `scripts/sync-admin.mjs` | 22 | const DB = "hivemos"; | 内部标识 | 不动-门 |
| `scripts/sync-admin.mjs` | 75 | const path = join(tmpdir(), `hivemos-sync-admin-${process.pid}.sql`); | 内部标识 | 改 |
| `scripts/oauth-vectors.mjs` | 140 | execFileSync("npx", ["wrangler", "d1", "execute", "hivemos", "--local", "--command", command], { | 内部标识 | 不动-门 |
| `scripts/oauth-vectors.mjs` | 181 | execFileSync("bash", ["-c", "yes \| npx wrangler d1 migrations apply hivemos --local"], { | 内部标识 | 不动-门 |
| `scripts/oauth-vectors.mjs` | 199 | const adminCookie = { cookie: `hivemos_session=${sessionToken}` }; | 内部标识 | 改 |
| `scripts/export-d1-manual.mjs` | 2 | // Manual full dump of the hivemos D1 database (schema + data as SQL), | 内部标识 | 不动-门 |
| `scripts/export-d1-manual.mjs` | 25 | ["wrangler", "d1", "execute", "hivemos", "--remote", "--json", "--command", sql], | 内部标识 | 不动-门 |
| `scripts/export-d1-manual.mjs` | 50 | lines.push("-- HiveMos D1 full export (manual dump; wrangler d1 export cannot handle FTS5)"); | 内部标识 | 改 |
| `scripts/export-d1-manual.mjs` | 51 | lines.push("-- Database: hivemos (6c07d734-ca39-41ea-ba81-2a392e4abdf2)"); | 内部标识 | 不动-门 |

## 独立 token mos

只用词界。不按子串改 `mos`。

| 文件 | 行 | 原文片段 | 类别 | 决定 |
| --- | ---: | --- | --- | --- |
| `wrangler.jsonc` | 9 | { "pattern": "mos.loko.pp.ua", "custom_domain": true }, | 生产资源 | 不动-门 (c) |
| `wrangler.jsonc` | 10 | { "pattern": "mos.1791147.xyz", "custom_domain": true } | 生产资源 | 不动-门 (c) |
| `src/system-http.ts` | 27 | const CUSTOM_DOMAIN = "mos.loko.pp.ua"; // routes[0].pattern | 生产资源 | 不动-门 (c) |

## 计数

- 大小写不敏感 hivemos：192
- 独立 mos：3
