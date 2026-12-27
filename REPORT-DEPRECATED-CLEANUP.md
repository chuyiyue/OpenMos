# 废弃功能下掉 · 2026-12-27

基线生产 BUILD_ID `aa0d48b`。全项目盘点页面、路由、API、表、MCP 工具、旧深链与死代码后删除：

- 桌面上方条空隙收窄：上方条上边距 16px→10px，主面板上边距 20px→10px，移动端不变。
- 旧深链重定向删除：`/memory`、`/soul`、`/skills`、`/usage`、`/tasks`、`/calendar`、`/vault/guide`（指引功能已整删）。现行规范路径与设置层级跳转保留。
- MCP 仓库存储回撤的一次性迁回整删：`restoreMcpFromRepo`、`POST /api/repo-storage/restore-mcp`、每日检查自动迁回及其向量用例。MCP 只存 D1，仓库 `mcp/*.json` 不再读。
- 备份清单去掉已下线的 Agenda 回滚开关 `p0d_enabled`。
- 死 CSS 85 个类整删（旧本地验证码导入/扫码/图标、旧日历、旧权限选择器、旧搜索框、旧设置行等），含只服务它们的规则；动态拼接类（`is-`/`tag-`/`tone-`/`pm-`/`status-`）保留。
- `common.js` 删 7 个零调用导出。

盘点后保留（现行功能或数据兼容，不是废弃残留）：

- 表：迁移建表 105、已删 27，现行 78 张全部有代码消费者，无死表，未新增迁移，无删表。
- MCP 工具：生产 94 个与代码注册表一致，无残留工具。
- 权限旧数组/旧布尔读库兼容、旧备份包 `vault/totp` 跳过：删掉会让存量数据失效，保留。
- MiSub、Agenda 提醒渠道、机器保活、仓库影子索引：均有现行页面与调用方，保留。

验证：`node scripts/check.mjs` 通过；repo-storage 向量 69/69；backup-restore 向量 33/33。
