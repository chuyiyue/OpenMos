-- Agenda P1：CalDAV / iCloud、VTODO、Todoist。能力降级必须显式记录，不假装
-- 支持：agenda_sync_state 追加 capability 列，适配器在同步时把实际探测到的
-- 服务能力（JSON 文本，如 {"provider":"caldav","incremental":true,"mode":
-- "sync-token","vtodo":false}）随游标一起提交；引擎只在完整批次成功后写入。
-- 只追加列，不改 0079–0082 的任何既有表结构与数据。

ALTER TABLE agenda_sync_state ADD COLUMN capability TEXT;
