-- 渠道只保存端点、加密密钥和管理元数据。协议和手填模型均不参与调用。
ALTER TABLE gateways DROP COLUMN proto;
ALTER TABLE gateways DROP COLUMN models;
ALTER TABLE gateways DROP COLUMN tail;
ALTER TABLE vault_entries DROP COLUMN tail;
ALTER TABLE machines DROP COLUMN ssh_tail;
ALTER TABLE machines DROP COLUMN api_token_tail;
ALTER TABLE provider_connections DROP COLUMN config_tail;
ALTER TABLE backup_targets DROP COLUMN token_tail;
ALTER TABLE backup_targets DROP COLUMN password_tail;
