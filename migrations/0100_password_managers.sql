-- 密码管理器真实连接（1Password / Bitwarden）：独立于 0077_vault_guide.sql 的纯指引表，
-- 保持 0077 零凭据列不变量不变。凭据以 enc1: (AES-GCM, VAULT_KEY) 密封保存；
-- 列表接口绝不返回密钥，详情接口全量返回并记脱敏审计。

CREATE TABLE password_managers (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('1password', 'bitwarden')),
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  credential_enc TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'disconnected', 'error')),
  last_check_at INTEGER,
  last_check_ok INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_password_managers_provider ON password_managers (provider);
