-- 面板 AI 助手与统一 AI 配置（0105）。
-- ai_config 单行（id=1）：全项目聊天类 AI 用途共用这一份配置；
-- 密钥只存 enc1 密文（VAULT_KEY 密封），明文永不落库。
-- 缺省行不预置：代码在无行时按「启用 + Workers AI + AI_MODEL/默认模型」
-- 读取，与升级前行为一致；管理员首次保存才落行。
CREATE TABLE IF NOT EXISTS ai_config (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL DEFAULT 'workers',
  model TEXT NOT NULL DEFAULT '',
  base_url TEXT NOT NULL DEFAULT '',
  api_key_enc TEXT NOT NULL DEFAULT '',
  temperature REAL NOT NULL DEFAULT 0.7,
  max_tokens INTEGER NOT NULL DEFAULT 2048,
  daily_token_limit INTEGER NOT NULL DEFAULT 200000,
  updated_at INTEGER NOT NULL DEFAULT 0
);

-- 用量按天 × 用途累计；token 数取上游 usage，缺失时按字符估算。
CREATE TABLE IF NOT EXISTS ai_usage (
  day TEXT NOT NULL,
  purpose TEXT NOT NULL,
  calls INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, purpose)
);

CREATE TABLE IF NOT EXISTS ai_conversations (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS ai_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conv ON ai_messages (conversation_id, created_at);

-- 写操作确认卡：助手只生成待确认动作，管理员点确认才执行；
-- 一次性（status 流转后不可重放），10 分钟过期。
CREATE TABLE IF NOT EXISTS ai_pending_actions (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  args_json TEXT NOT NULL,
  summary TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  resolved_at INTEGER
);
