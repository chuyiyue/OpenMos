-- AI 助手悬浮球开关 + 面板提示词（0106，Roye 2026-12-27）。
-- assistant_visible 缺省 1（显示）；assistant_prompt 空串表示用代码默认
-- 提示词，管理员在系统设置 AI 功能页改过才落自定义文本，恢复默认即清空。
ALTER TABLE ai_config ADD COLUMN assistant_visible INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_config ADD COLUMN assistant_prompt TEXT NOT NULL DEFAULT '';
