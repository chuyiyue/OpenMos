-- GitHub 登录与仓库存储统一到同一个 GitHub App：App 的 Client ID 与
-- Client secret（加密保存）存进 repo_storage_config，登录走 App 的
-- user-to-server 授权，不再单独维护一个 OAuth App 与 Worker 机密。
ALTER TABLE repo_storage_config ADD COLUMN client_id TEXT;
ALTER TABLE repo_storage_config ADD COLUMN client_secret_enc TEXT;
