-- 指引功能整删（2026-12-27 Roye 令）：指引服务商/条目/授权/审计四表
-- 与 per-agent 指引开关列一并删除。生产四表与启用开关均为 0 行（删前实查）。
DROP TABLE IF EXISTS vault_guide_audit;
DROP TABLE IF EXISTS vault_guide_grant;
DROP TABLE IF EXISTS vault_guide_entry;
DROP TABLE IF EXISTS vault_guide_provider;
ALTER TABLE agents DROP COLUMN vault_guide_enabled;
