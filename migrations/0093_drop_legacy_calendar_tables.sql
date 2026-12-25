-- 旧「任务与日历」系统已下线（页面/API/MCP 工具/镜像均已删除，Agenda 恒开），
-- 六张旧表无人再读写，Roye 2026-12-26 批准删除。
-- 删除时生产行数：tasks 11、calendars 1、events 0、task_audit 28、
-- calendar_audit 0、calendar_feed_tokens 0。
-- 表间无外键约束（calendar_id/task_id 等均为普通文本列），顺序不敏感；
-- 先删审计与令牌，再删主体表。IF EXISTS 保证重复应用与全新库都安全。
DROP TABLE IF EXISTS calendar_audit;
DROP TABLE IF EXISTS task_audit;
DROP TABLE IF EXISTS calendar_feed_tokens;
DROP TABLE IF EXISTS events;
DROP TABLE IF EXISTS calendars;
DROP TABLE IF EXISTS tasks;
