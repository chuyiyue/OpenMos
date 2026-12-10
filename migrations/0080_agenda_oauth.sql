-- Agenda P0-B：OAuth 接入支撑表（方案 §10、§12）。只追加，不动 0079 及以前。
--
-- 凭据口径与 0079 一致：client_secret、PKCE verifier、token 全部只存
-- VAULT_KEY 的 enc1: AES-GCM 信封；state 只存 SHA-256 哈希；任何接口不回显
-- 明文 secret / verifier / token。

-- 管理员事后配置的 OAuth 应用登记（每个提供方一行）。client_id 非敏感；
-- client_secret_ref 为 enc1: 信封，NULL 表示该提供方走公共客户端（不用 secret）。
-- extra_json 预留租户等提供方参数（如微软 tenant，缺省 common）。
CREATE TABLE agenda_oauth_apps (
  provider TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  client_secret_ref TEXT,
  extra_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 一次性授权 state：回调时校验存在、未使用、未过期，并绑定发起授权的
-- 管理员会话（session_id 是会话令牌的 SHA-256）与账户，防 CSRF、授权账户
-- 混淆与回放。state 与 verifier 永不落库明文。
CREATE TABLE agenda_oauth_states (
  state_hash TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  verifier_ref TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_agenda_oauth_states_account ON agenda_oauth_states (account_id);
CREATE INDEX idx_agenda_oauth_states_expires ON agenda_oauth_states (expires_at);

-- 每个 OAuth 账户的令牌。token_ref 是 enc1: 密封的 JSON（access_token /
-- refresh_token / expires_at / scope / token_type），刷新时整体轮换写入。
-- refresh_lease_until + refresh_lease_token 是刷新并发互斥锁（fencing），
-- 与同步租约同一口径：只有持锁方能写新 token。
CREATE TABLE agenda_oauth_tokens (
  account_id TEXT PRIMARY KEY,
  token_ref TEXT NOT NULL,
  refresh_lease_until INTEGER,
  refresh_lease_token INTEGER,
  updated_at INTEGER NOT NULL
);
