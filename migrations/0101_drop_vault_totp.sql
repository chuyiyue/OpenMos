-- 彻底移除遗留本地验证码表 vault_totp（Roye 2026-12-27 02:09 明令整删，
-- 验证码只留 Auth 拉取）。部署前先 SELECT COUNT(*) FROM vault_totp 记录行数
-- 再应用本迁移；索引 idx_vault_totp_secret_hash / idx_vault_totp_group 随表
-- 自动删除。vault_access_log 历史审计记录保留不删。
DROP TABLE IF EXISTS vault_totp;
