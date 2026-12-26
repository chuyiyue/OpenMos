-- MCP OAuth 授权服务器（Roye 2026-12-27 新令重建，标准流程）。
-- 旧 oauth_* / apps 表已于 0095 删除，本迁移不复活旧形状：新表一律
-- mcp_oauth_ 前缀。授权码、访问令牌、刷新令牌、客户端密钥只存
-- SHA-256 哈希，明文只在签发响应里出现一次。时间戳 Unix 毫秒。
-- 这四张表不进备份板块清单（backup-schema 显式列举）：令牌哈希与
-- 一次性授权码不随备份外带，恢复后客户端重新走授权即可。

CREATE TABLE mcp_oauth_clients (
  client_id TEXT PRIMARY KEY,
  -- 公开客户端（token_endpoint_auth_method='none'，靠 PKCE）为 NULL。
  client_secret_hash TEXT,
  client_name TEXT NOT NULL DEFAULT '',
  redirect_uris_json TEXT NOT NULL,
  grant_types_json TEXT NOT NULL,
  response_types_json TEXT NOT NULL,
  token_endpoint_auth_method TEXT NOT NULL DEFAULT 'none'
    CHECK (token_endpoint_auth_method IN ('none', 'client_secret_post', 'client_secret_basic')),
  scope TEXT NOT NULL DEFAULT 'mcp',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE mcp_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'mcp',
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_mcp_oauth_codes_expires ON mcp_oauth_codes (expires_at);
CREATE INDEX idx_mcp_oauth_codes_agent ON mcp_oauth_codes (agent_id);

CREATE TABLE mcp_oauth_tokens (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('access', 'refresh')),
  token_hash TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  -- 同一次授权签发的访问/刷新令牌共享 family_id；刷新轮换沿用，
  -- 已轮换的刷新令牌被重放时整族吊销（OAuth Security BCP）。
  family_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'mcp',
  resource TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  -- 刷新令牌被轮换掉的时刻；非空后再出现即视为重放。
  rotated_at INTEGER,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE INDEX idx_mcp_oauth_tokens_family ON mcp_oauth_tokens (family_id);
CREATE INDEX idx_mcp_oauth_tokens_agent ON mcp_oauth_tokens (agent_id);
CREATE INDEX idx_mcp_oauth_tokens_expires ON mcp_oauth_tokens (expires_at);

-- 脱敏审计：只记事件、client/agent id 与简短说明，绝不记授权码、
-- 令牌、密钥、state、code_verifier。IP 只存哈希。
CREATE TABLE mcp_oauth_audit (
  id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  client_id TEXT,
  agent_id TEXT,
  detail TEXT NOT NULL DEFAULT '',
  ip_hash TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX idx_mcp_oauth_audit_created ON mcp_oauth_audit (created_at);
CREATE INDEX idx_mcp_oauth_audit_client ON mcp_oauth_audit (client_id);
