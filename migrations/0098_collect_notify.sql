-- 文件收集 + 通知中心（2026-12-27）。
-- 收集任务：管理员创建，链接令牌查验只认 sha256（轮换即换哈希、旧链立即失效）；
-- token_enc 为 AES-GCM 密封副本，仅供管理员回看链接/二维码，密封不可用时为空、链接只展示一次。
-- 访问密码用 PBKDF2 哈希（与账号密码同一格式），验过发短期会话（只存哈希）。
-- 收集到的文件仍落 storage_files（category=collect），collect_id 指回任务，
-- 删任务默认保留文件（collect_id 置空），明确勾选才连文件一起删。
CREATE TABLE IF NOT EXISTS collect_tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL UNIQUE,
  token_enc TEXT,
  password_hash TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  expires_at INTEGER,
  max_file_bytes INTEGER NOT NULL DEFAULT 15728640,
  max_total_bytes INTEGER,
  max_files INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collect_tasks_created ON collect_tasks(created_at DESC);

-- 密码验过后的短期上传会话（只存 sha256，2 小时过期，机会式清理）。
CREATE TABLE IF NOT EXISTS collect_sessions (
  token_hash TEXT PRIMARY KEY,
  collect_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collect_sessions_expires ON collect_sessions(expires_at);

-- 公开面限流台账：密码尝试 / 上传，按任务 + IP 哈希计数（不存原始 IP）。
-- 机会式清理 2 天前记录，不做定时全表扫描。
CREATE TABLE IF NOT EXISTS collect_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  collect_id TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_collect_attempts_lookup ON collect_attempts(collect_id, ip_hash, kind, at);
CREATE INDEX IF NOT EXISTS idx_collect_attempts_at ON collect_attempts(at);

ALTER TABLE storage_files ADD COLUMN collect_id TEXT;
ALTER TABLE storage_files ADD COLUMN uploader_name TEXT;
ALTER TABLE storage_files ADD COLUMN uploader_note TEXT;
CREATE INDEX IF NOT EXISTS idx_storage_files_collect ON storage_files(collect_id, created_at DESC);

-- 通知中心：站内通知底座。event_type 对应 src/notify.ts 注册表，
-- 后续功能登记新类型即可接入；link 为站内跳转路径。
CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(read_at, created_at DESC);

-- 按事件类型开关（缺行 = 开）。channel_onpush 为该类是否经 OnPush 外发。
CREATE TABLE IF NOT EXISTS notification_prefs (
  event_type TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  channel_onpush INTEGER NOT NULL DEFAULT 1
);

-- OnPush 链接（单行 id=1）：地址明文、MCP 密钥 AES-GCM 密封存（VAULT_KEY），
-- 勾选渠道 id 列表 JSON。面板回显明文可复制（Roye 口径，不打码）。
CREATE TABLE IF NOT EXISTS onpush_link (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  base_url TEXT NOT NULL,
  api_key_enc TEXT NOT NULL,
  channel_ids TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
