# 日程与待办聚合（Agenda）与旧系统下线说明

旧「任务与日历」系统已全部下线：页面（`tasks-calendar.html` / `tasks.html` /
`calendar.html`）、面板 API（`/api/tasks*`、`/api/calendar*`、旧 ICS 订阅
`/cal/*.ics`）、MCP 工具（`tasks_list` / `tasks_get` /
`calendar_list_calendars` / `calendar_list_events` / `calendar_get_event` /
`calendar_search`）、镜像同步与旧镜像迁移、P0-D feature flag 与回滚导航、
聚合页「历史数据」页签及旧数据导出，均已删除。Agenda 恒开，无回滚开关。

## 旧表

旧表（`tasks` / `calendars` / `events` / `task_audit` / `calendar_audit` /
`calendar_feed_tokens`）**保留未删**，等管理员确认后再决定是否删表；本次
下线不写删表迁移。旧审计记录仍可在总览「调用记录」按「日历（旧）」/
「任务（旧）」筛选查看，系统日志的「日程与待办」板块仍含历史模块名。

## 现行口径

- 日程与待办只走 Agenda 聚合（`/agenda.html`，概览 / 日历 / 待办 / 数据源
  四个页签；MCP `agenda_*` 只读工具），数据来自已接入的外部服务，只读展示。
- `src/calendar.ts` 只保留 Agenda 共用纯函数：时区转换、RRULE 解析与展开、
  ICS 解析；无 DB 访问。
- 备份（`src/backup-export.ts`）只导出 Agenda 实体，不再导出旧
  tasks/calendars/events；P0-D 迁移备份脚本已删除。
- agenda 相关操作统一写 `user_ops`（模块「日程与待办」），在总览「系统
  日志」按板块「日程与待办」筛选。
