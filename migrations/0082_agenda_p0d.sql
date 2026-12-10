-- Agenda P0-D：兼容迁移、备份、首页与审计。只追加一条 feature flag 种子，
-- 不建新表、不动 0081 及以前的任何表与旧表（0006/0008）。
--
-- p0d_enabled 是 P0-D 切换的总闸（agenda_meta 键值）：
--   "on"  = 新聚合入口启用（默认）：一级导航「日程与待办」、旧 tasks-calendar.html
--           跳转 /agenda.html、旧 API/MCP 写入退役返回明确错误、新同步/提醒
--           调度器运行。
--   "off" = 回滚态：恢复旧导航与旧页面路由（/agenda.html 跳回旧页）、新调度器
--           停用、旧写入恢复原行为；新旧表一律保留不删。
-- 缺省（键不存在，如迁移未应用的旧库）按 "on" 处理，与 P0-D 发布后的默认态一致。

INSERT INTO agenda_meta (key, value_json, updated_at)
VALUES ('p0d_enabled', '"on"', 0)
ON CONFLICT(key) DO NOTHING;
