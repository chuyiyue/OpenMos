# OpenMos 验证码接入 Auth

## 盘点与设计

OpenMos 基线为 `0c67ee4f5767411906407ed4eabb92c8c85d43fe`。生产库内已有 **1 条**本地 `vault_totp` 条目，其中 `ai_read=1` 的有 **1 条**。这两个数字来自任务简报的既有盘点。本次没有查询生产库，也没有删除、迁移或导出该条目的密钥。只读参考为 Auth 标签 `deploy-20261223-9`（`3bbe9023`）。

验证码主区读取一个 Auth MCP 连接。地址规范为 `https://域名/mcp`，令牌用现有 `VAULT_KEY` 与 `enc1:` 信封密封。管理员登录后可在验证码设置侧栏读取、复制和更新完整令牌。测试按钮调用已保存连接的 `list_sources` 并显示可访问的数据源数量。断开操作经共享确认弹窗，只移除 OpenMos 的连接设置和该连接的请求控制状态。界面复用了页面分区、侧栏、徽标、确认弹窗、向下展开的自定义下拉框和 CloudMail 说明气泡。

本地验证码单独显示在管理员遗留区，并标出条数。管理员可按需查看当前码。新增、导入、编辑、删除、AI 读取开关，以及显式导出或查看密钥的入口已关闭。旧的本地写入和密钥接口返回已切换 Auth 的错误。既有备份格式保持兼容，备份生成器仍可包含 `vault_totp.secret_enc` 密文。新增连接表未加入既有备份格式。

两项 MCP 工具沿用原名和高级权限 `totp.read`。旧的 `vault_2fa_list {}` 和 `vault_2fa_get_code { id }` 可继续使用。列表可选 `query`、`source_id`、`tag` 和每数据源的 `limit`，取码可选 `source_id`。结果通过字段白名单返回。连接缺失或 Auth 报错时直接返回工具错误。本地 `ai_read` 对 MCP 无效。

取码先写既有 `vault_access_log`，审计失败则停止请求。现有表只有一个目标字段。调用给出数据源时，该字段保留数据源和条目 ID。旧调用只给 ID 时只记录该 ID。审计发生时还没有 Auth 返回的服务名、账号或解析出的数据源，因此沿用现有结构和失败即阻断的语义。审计不写入验证码或令牌。页面取码按需执行，当前码、下一码和剩余时间只用于当次显示，码到期后收起。HOTP 显示计数且取码不推进计数。

## Auth MCP 契约

对接使用 Auth 实现支持的 `2025-06-18`。请求采用无会话的 Streamable HTTP，使用 POST、Bearer 和 JSON-RPC 2.0。

| 工具 | 请求与响应 |
| --- | --- |
| `list_sources` | 请求为空对象。响应为数据源数组，包括 `sourceId`、`name`、`type`、`mode` 与 `grant`。 |
| `list_tags` | 请求为空对象。响应为包含 `sourceId`、`tag`、`count` 的数组。 |
| `list_entries` | 支持 `sourceId`、`tag`、`query`、`limit`。返回 `entries`、`total` 和可选的 `truncated`。条目包含 `id`、`sourceId`、`issuer`、`account`、`type`、`tags`、`digits`、`period`。 |
| `get_code` | 请求使用 `entryId` 和可选的 `sourceId`。响应包含条目标识、服务名、账号、类型、当前码和可选的下一码、剩余秒数或计数。 |

业务错误读取 `isError` 与 `structuredContent.error`。不存在、未授权与已回收沿用 Auth 的统一结果。客户端按来源查询，以数据源和条目 ID 去重，并同时返回匹配总数和截断数据源。筛选和搜索均传递给 Auth。

出站复用 CloudMail 使用的 HTTPS 校验和逐跳重定向实现，并限制每一跳都回到已配置的同源 `/mcp` 地址。响应读取使用 1 MiB 上限。单次 RPC 最多等待 6.5 秒，整次操作受 D1 30 秒租约约束。D1 在同一时刻只允许一个连接操作，每 60 秒最多 60 次 RPC。401、403、429 当次即停，403 进入 60 秒冷却，429 尊重上游给出的等待时间。上游原始错误文本不会回传给界面或工具。出站请求不发送 Origin。

## 变更文件

- `migrations/0091_vault_auth.sql` 新建单连接配置表，保存密封令牌、租约、限速窗口和冷却状态。
- `src/vault-auth.ts` 负责 Auth 地址和 transport 防护、RPC 解析、聚合和取码审计。`src/vault-auth-http.ts` 提供管理员设置、连接测试、列表与取码接口。
- `src/agenda/http.ts` 为共享 transport 增加逐跳约束与上游 HTTP 状态处理选项。`src/cloudmail/transport.ts` 共享现有的 Retry-After 解析。
- `src/mcp.ts` 接通两项代理工具。`src/vault-http.ts` 与 `src/vault-totp.ts` 封闭本地写入和显式密钥出口，同时保留遗留当前码。
- `public/vault.html`、`public/vault.js`、`public/vault-totp.js` 和 `public/css/pages.css` 实现验证码页、连接设置和遗留区。
- `scripts/vault-auth-vectors.mjs` 使用内存 SQLite 及注入的假 Auth fetch 运行集成向量。

## 验证

`node scripts/check.mjs` 通过，覆盖 21 个 JavaScript 文件、6 个 CSS 文件和暗色令牌一致性检查。Worker 入口用 esbuild 完成本地打包。

全量运行仓库的 22 个 `scripts/*-vectors.mjs`，共 **1,429 条检查，0 条失败**。其中 Auth 新增向量为 **71/71**，既有 Vault 2FA 为 **40/40**，权限为 **220/220**，OAuth 为 **33/33**，CloudMail 为 **260/260**。本次 OAuth 运行的是默认逻辑向量。逐脚本计数在 `/data/workspace/openmos-vault2fa-verification/`。

以下 16 张截图来自本地 HTTP 服务、真实面板代码、内存 SQLite 和注入的假 Auth 响应。浏览器实测了未配置、保存、连接测试、显示截断、TOTP/HOTP 取码、遗留取码、确认断开及窄屏横向溢出检查。图像保存在 `/data/workspace/openmos-vault2fa-shots/`，下表文件名均相对于该目录。

| 视口和主题 | 未配置 | 设置 | 已连接 | 取码与遗留区 |
| --- | --- | --- | --- | --- |
| 1280 浅色 | `desktop-light-unconfigured.png` | `desktop-light-settings.png` | `desktop-light-connected.png` | `desktop-light-codes-legacy.png` |
| 1280 暗色 | `desktop-dark-unconfigured.png` | `desktop-dark-settings.png` | `desktop-dark-connected.png` | `desktop-dark-codes-legacy.png` |
| 390 浅色 | `mobile-light-unconfigured.png` | `mobile-light-settings.png` | `mobile-light-connected.png` | `mobile-light-codes-legacy.png` |
| 390 暗色 | `mobile-dark-unconfigured.png` | `mobile-dark-settings.png` | `mobile-dark-connected.png` | `mobile-dark-codes-legacy.png` |

Auth 设置侧栏复核发现，原有的滑入动画会在入场时把侧栏移出右边缘。Auth 设置改用原位淡入，沿用共享侧栏的 520 像素桌面宽度和移动端 92vw 宽度。表单列允许收缩，令牌框只允许纵向调整尺寸。重新生成了上表截图，并实际查看了桌面暗色和移动浅色设置图。浏览器逐帧检查了两种视口、两种主题下的侧栏边界、内容滚动宽度和六个表单控件的右边界。1280 和 390 像素视口下，控件最右分别为 1255 和 373 像素。

## 已知限制

Auth 的条目接口每个数据源单次最多返回 100 条且没有分页。列表会明确标出截断，搜索由 Auth 处理。聚合需要完成每个所选数据源的查询，响应延迟较大时可能在整次操作的租约期限内超时。

与 CloudMail 一样，出站安全检查在 URL 层逐跳执行。Worker 未钉扎 DNS 解析结果，因此仍有 DNS rebinding 残留。

本次仅用测试夹具核验实际请求形状和结果，真实 Auth 实例、令牌授权和生产网络连通性由协调员部署后验证。

## Roye 配置步骤

1. 协调员集成后先应用 `0091_vault_auth.sql`，确认 OpenMos 的 `VAULT_KEY` 可用。
2. 在自己的 Auth 实例开启 MCP，创建只覆盖所需数据源和标签的 MCP 令牌。
3. 登录 OpenMos，打开「保险库 → 验证码 → 设置」，填写 Auth 主域名和 MCP 令牌，点击「保存」后点击「测试」，核对可访问的数据源数量。
4. 回到列表，用来源、标签和搜索检查授权范围，再选择一条测试条目取码。需要使用 MCP 的 Agent 或应用沿用既有 `totp.read` 授权。
