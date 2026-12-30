# OpenMos 卡片点击统一与字段缺失盘点报告

- 分支：`task/card-field-sweep`
- 基线：`main` (`a5ce43c`)
- 日期：2026-12-31
- 范围：未重做 `a5ce43c` 已上线项（云主机密钥返回、邮箱范围默认全开排除、API/CloudMail 卡片点击、机器 `ai_summary`/`ai_tags`、连接 `has_secret`、备份 `excluded_accounts`）。

## 一、全局卡片点击统一盘点表

| 页面 | 卡片 / 组件 | 原行为 | 改后行为 | 纯信息 / 保留理由 |
| --- | --- | --- | --- | --- |
| `/agents` | `card` (`C.record`, `manage: "agent:..."`) | 已支持主体点击打开管理弹窗 + Enter/Space + `aria-haspopup="dialog"` | 保持一致，收紧点击排除选择器至 `button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge` | 基准实现 |
| `/gateway` | `gatewayCard` (`C.record`, `manage: "gateway:..."`) | 已支持主体点击打开编辑弹窗 | 保持一致，统一排除选择器 | — |
| `/mcp-skills` | `card` (MCP server, `manage: "mcp:..."`) | 已支持主体点击打开管理弹窗 | 保持一致，统一排除选择器 | — |
| `/mcp-skills` | `skillsCard` (`manage: "skills:..."`) | 已支持主体点击打开管理弹窗 | 保持一致，统一排除选择器 | — |
| `/mcp-skills` (API) | `apiCard` (`C.apiConnectionRow`, `manage: "api:..."`) | `a5ce43c` 已支持 | 保持一致，统一排除选择器 | — |
| `/mcp-skills` (CloudMail) | CloudMail 连接行 (`manage: "cloudmail:..."`) | `a5ce43c` 已支持 | 保持一致，统一排除选择器 | — |
| `/vault` | `entryRow` (`.entry-row .session-row[data-manage]`) | 已支持主体点击打开管理弹窗 + Enter/Space + `aria-haspopup="dialog"` | 保持一致，统一排除选择器 | — |
| `/vault/password-managers` | `connectionCardHtml` (`C.record`) | `manage: null`，仅点「详情」图标按钮可打开详情 | 改为 `manage: "pm:" + item.id`，点卡片主体直接打开详情弹窗；自动继承 `role="button"`、`tabindex="0"`、`aria-haspopup="dialog"`、`aria-label="管理：..."` 及全局 Enter/Space 委托 | — |
| `/vault/totp` | `.totp-card` (`public/vault-totp.js`) | 仅「取码」「复制」两个动作按钮 | 不改 | 无详情/管理弹窗，纯操作卡 |
| `/storage` | 文件行 (`.storage-row .storage-file`) | 仅点「预览」图标按钮打开预览弹窗 | `.storage-file` 加 `data-manage="storage-file:..."` + `role="button"` + `tabindex="0"` + `aria-haspopup="dialog"` + `aria-label="预览：..."`，点主体打开预览；不包裹操作按钮 | — |
| `/storage` (分享面板) | 分享行 (`.storage-row .storage-file`) | 仅点「预览」按钮打开预览 | `.storage-file` 加 `data-manage="storage-share:..."`，点主体打开预览 | — |
| `/storage` (收集面板) | 收集行 (`.collect-row .storage-file`) | 仅点「编辑」图标按钮打开编辑 | `.storage-file` 加 `data-manage="storage-collect:..."`，点主体打开编辑 | — |
| `/machines` | `machineCard` (`server` / `host` / `worker`, `manage: "machine:..."`) | 已支持主体点击打开管理弹窗 | 保持一致，统一排除选择器（补齐 `.copy-text, [data-copy], .cm-dot, .perm-badge`） | — |
| `/machines` | `connCardsHtml` (`manage: "provider:..."`) | 已支持主体点击选中连接 | 保持一致 | — |
| `/machines` | `misubPanelCardsHtml` (`manage: "misubconn:..."`) | 已支持主体点击选中数据源（已带 `.copy-text` 排除） | 保持一致 | — |
| `/machines` | `assetRecord` (zones/d1/r2/vdomains/deployments/default) | 无管理弹窗 | 不改 | CF/Vercel 只读资源信息卡（`deployments` 仅外部打开链接） |
| `/machines` | `workers` 列表 (`public/machines.js:2656`) | 无管理弹窗，仅外部「访问/控制台」按钮 | 不改 | 只读资源卡 |
| `/machines` | `misubSubscriptionCard` / `misubProfileCard` | 无管理弹窗，仅可选「刷新」按钮 | 不改 | MiSub 同步只读卡 |
| `/memory-soul` | `memoryCard` (`.record-info[data-manage="memory:..."]`) | 已支持主体点击查看/管理 + Enter/Space | 保持一致，统一排除选择器 | — |
| `/memory-soul` | `soulCard` (`manage: "soul:..."`) | 已支持主体点击管理 | 保持一致，统一排除选择器 | — |
| `/memory-soul` | `proposalCard` (`public/memory-soul.js:338`) | 仅「批准」「拒绝」按钮 | 不改 | 无详情弹窗，纯审批操作卡 |
| `/memory-soul` | `historyVersionRow` (`public/memory-soul.js:940`) | 弹窗内历史版本列表 | 不改 | 内联版本操作列表 |
| `/agenda` | `itemCard` (`manage: "item:..."`) | 已支持主体点击打开事项详情 | 保持一致，统一排除选择器 | — |
| `/agenda` | `countdownCard` (`manage: "item:..."`) | 有效关联事项已支持点击打开详情；失效/无 `item` 时为空 | 不改 | 失效条目无关联详情 |
| `/agenda` & `/settings` | `accountCard` / `collectionCard` / `feedsSection` / `displayAccountCard` / `displayCollectionCard` | 无管理弹窗（仅同步/授权/开关/断开等行内按钮或纯展示） | 不改 | 无详情入口，不硬加弹窗 |
| `/agenda` & `/settings` | `ruleRow` / `channelRow` / `itemRulesHtml` | 仅启停/删除按钮 | 不改 | 无详情弹窗 |
| `/settings` | `sessionRow` (`public/settings.js:587`) | 仅「撤销/退出此会话」按钮 | 不改 | 无详情弹窗 |
| 多页 | `card stat` (`common.js`, `vault.js`, `usage.js`, `usage-format.js`) | 统计指标展示 | 不改 | 纯信息指标卡 |

CSS 同步：在 `public/css/components.css` 新增 `.storage-file[data-manage]` 的 `cursor: pointer` 与 `:focus-visible` 聚焦环，样式与 `.record-info[data-manage]` / `.entry-row .session-row[data-manage]` 一致。

## 二、字段缺失 / 语义盘点

### 1. 本次已补齐（小而明确、向后兼容）

| 模块 / 文件 | 接口 / 函数 | 原情况 | 改动 | 断言 / 向量 |
| --- | --- | --- | --- | --- |
| 密码管理器 (`src/password-managers.ts`) | `listPasswordManagersForMcp` (`password_manager_list`) | 底层 `listPasswordManagers` 已返回 `host`、`note`、`has_credential`、`created_at`、`updated_at`，MCP 视图将其裁掉 | 补齐返回 `host`、`note`、`has_credential`、`created_at`、`updated_at`（不返回任何密钥/凭据明文） | `scripts/password-managers-vectors.mjs` 新增 5 项断言 |
| Soul (`src/soul.ts`) | `soulSummary` / `soulDetail` (`soul_list` 等) | `SoulRow` 与数据库表已存 `ai_status`、`ai_summary`，摘要投影未返回 | 补齐 `ai_status: row.ai_status ?? null`、`ai_summary: row.ai_summary ?? null` | `scripts/repo-storage-vectors.mjs` 新增 2 项断言 |
| Skills / APIs (`src/extras.ts`) | `skillSummary` / `apiSummary` (`skills_list` / `apis_list` / `apis_get`) | `SKILL_COLUMNS` / `API_COLUMNS` 已 SELECT `created_at`，摘要投影未返回 | 补齐 `created_at: row.created_at` | `scripts/repo-storage-vectors.mjs` 新增 `skillSummary.created_at` 断言 |

### 2. 仅登记不改（有意省略或涉及契约调整）

| 模块 / 文件 | 字段 | 说明 |
| --- | --- | --- |
| `src/machines.ts` (`machinePublic`) | `ssh_user` | 代码注释明确有意不在 list/get 暴露，仅随 `reveal` / `machines_get_access` 返回（安全契约，保持不动）。 |
| `src/machines.ts` (`machinePublic`) | `has_api_token` | 当前表达式为 `Boolean(row.api_token_enc \|\| row.connection_id)`；若关联的 `provider_connections` 行异常缺失 `config_enc`，语义上可能与实际可用密钥不一致。 |
| `src/cloudmail/admin.ts` | `accounts` 与 `excludedAccounts` | 同时返回旧白名单列 `accounts` 与新黑名单列 `excludedAccounts`（`a5ce43c` 后前端只读 `excludedAccounts`），涉及兼容契约清理，仅登记。 |
| `src/cloudmail/admin.ts` | `failures` / `blocked_until` / `has_credential` | 列表未暴露退避状态字段；新建强校验必填密码，无 `has_credential` 布尔字段。 |
| `src/registry.ts` (`toPublic`) | `content_hash` | 内部变更检测哈希，有意不暴露。 |
| `src/vault.ts` (`entryPublic` / `gatewayPublic`) | `password_enc` / `key_enc` | 密文列有意不暴露，已以 `has_password` / `has_key` 表达。 |
| `src/agenda/accounts.ts` (`PublicAccount`) | `credential_ref` | 凭据引用列有意不暴露。 |

报告与日志未回显任何密钥值。

## 三、验证结果

- `node scripts/check.mjs`：通过（CSS/JS 检查与深浅主题声明一致）。
- `node scripts/repo-storage-vectors.mjs`：`70 passed, 0 failed`。
- `node scripts/storage-vectors.mjs`：`14 passed, 0 failed`。
- `node scripts/password-managers-vectors.mjs`：`72 checks, 0 failure(s)`（`password-managers vectors passed`，含新增 5 项 MCP 字段断言）。
- `node scripts/cloudmail-vectors.mjs`：在 Node v22.23.3 strip-only 默认环境下于 `src/vault-auth.ts:31` 报错 `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`（TypeScript parameter property）；加 `--experimental-transform-types` 后在既有 `管理员保存连接` 断言处失败（line 215）。本分支未修改 `src/cloudmail/*` 与 `src/vault-auth.ts`，属既有环境/基线问题，非本线回归。
- 卡片点击静态断言（10 个 JS 文件统一排除选择器、`manage` 属性、CSS 规则）：通过。
- Headless Chromium CDP 实测（桌面 1280×800 `/vault/password-managers` + 移动 390×844 `/storage`）：
  - 桌面 1280：校验 `role="button"`、`tabindex="0"`、`aria-haspopup="dialog"`，点击卡片主体打开详情弹窗，键盘 `Enter` 打开详情弹窗，已留存截图 `pm-desktop-1280.png`（验证用临时产物）。
  - 移动 390：校验 `role="button"`、`tabindex="0"`，点击文件行主体打开预览弹窗，已留存截图 `storage-mobile-390.png`（验证用临时产物）。
