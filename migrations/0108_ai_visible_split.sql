-- AI 助手入口桌面/移动分别开关（0108，Roye 2026-12-27）。
ALTER TABLE ai_config ADD COLUMN assistant_visible_desktop INTEGER NOT NULL DEFAULT 1;
ALTER TABLE ai_config ADD COLUMN assistant_visible_mobile INTEGER NOT NULL DEFAULT 1;
UPDATE ai_config SET assistant_visible_desktop = assistant_visible, assistant_visible_mobile = assistant_visible;
