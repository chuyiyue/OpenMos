# 日程与待办聚合（Agenda）兼容与迁移策略（P0-D）

本文是旧「任务与日历」与新「日程与待办」聚合之间的兼容口径，面板内相同说明见聚合页「历史数据」页签。

## 总闸：feature flag

`agenda_meta.p0d_enabled`（迁移 `0082_agenda_p0d.sql` 种默认 `"on"`；键缺失按 `on`）。

- `on`（默认）：一级导航为「日程与待办」（`/agenda.html`）；旧 `/tasks-calendar.html` 302 到新聚合页；旧 API/MCP 写入退役；新同步/提醒调度器运行。
- `off`（回滚）：`/tasks-calendar.html` 直接可访问，`/agenda.html` 302 回旧页；导航换回「任务与日历」；`/api/agenda/*` 整体 410（flag 管理端点除外）；旧写 API 恢复原行为；新调度器停用。**回滚不删除新旧任何表**。
- 切换入口：`PUT /api/agenda/p0d/flag { "enabled": true|false }`（管理员会话 + 防跨站），切换动作记审计日志。

## 旧数据

- 旧表（`calendars` / `events` / `tasks` 及审计表）**保留、不归档、不清理**；本阶段不执行任何破坏性迁移。
- 旧原生事项进入聚合页「历史数据」只读区，默认不参与新聚合与提醒；只读区无编辑/完成/删除入口。
- 导出：`GET /api/agenda/legacy/export/calendar.ics`（日历 ICS）、`GET /api/agenda/legacy/export/tasks.json`、`GET /api/agenda/legacy/export/tasks.csv`。导出仅本地下载，**不自动上传任何私人数据**；导入所选第三方服务由管理员手动操作（各服务入口不同）。
- 旧镜像订阅（`calendars.kind='mirror'`）由 `migrateLegacyAgenda` 幂等映射为 agenda 账户/集合，重复同步不重复导入。

## 旧 API / MCP 写入退役

flag 开启时，以下写入一律返回 **410 + 迁移说明**，不偷偷创建本地记录；读接口保持兼容：

- 面板：`POST/PATCH/DELETE /api/tasks*`、`POST/PATCH/DELETE /api/calendar/events*`、`POST /api/calendar/import`、`POST/PATCH/DELETE /api/calendar/calendars*`（镜像刷新 `POST .../refresh` 是同步动作，不受影响）。
- MCP：`tasks_create` / `tasks_update` / `tasks_complete` / `calendar_create_event` / `calendar_update_event` / `calendar_delete_event`。
- 兼容读层：`GET /api/tasks*`、`GET /api/calendar/events*`、MCP `tasks_list` / `tasks_get` / `calendar_list_events` 继续读旧表，**不静默改变 ID 语义**（聚合工具读 `agenda_*` 表，两套 ID 不串）。

## 备份

`node scripts/agenda-p0d-backup.mjs export <db.sqlite> <out.json>` 导出旧表 + agenda 全套业务表（带逐表 sha256）；`verify <backup.json>` 在全新库上应用全部迁移后真实恢复并逐表核对。涉密表（`agenda_oauth_tokens` / `agenda_oauth_states` / `calendar_feed_tokens`）不进包，`agenda_feeds.token_hash` 脱敏为 null；包内不含任何明文凭据。

## 审计

agenda 相关操作（账户/集合管理、授权、同步、置顶、提醒规则、订阅创建/吊销、渠道、导出、flag 切换、退役拒绝）统一写 `user_ops`（模块「日程与待办」），在总览「系统日志」按板块「日程与待办」筛选。
