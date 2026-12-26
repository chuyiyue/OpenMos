-- 文件收集上传后即焚 + OnPush 入站 webhook（2026-12-27）。
-- 即焚：首次成功上传（多文件同批算一次，burn_batch_hash 认同批后续文件，
-- 30 分钟窗口）后 burned_at 落时、token_enc 清空，链接对外显示已销毁；
-- 已上传文件保留，轮换链接清除 burned_at 重新启用。
ALTER TABLE collect_tasks ADD COLUMN burn_after_upload INTEGER NOT NULL DEFAULT 0;
ALTER TABLE collect_tasks ADD COLUMN burned_at INTEGER;
ALTER TABLE collect_tasks ADD COLUMN burn_batch_hash TEXT;

-- OnPush 入站接收：单行配置。secret_hash 校验、secret_enc 密封副本供
-- 管理员面板全量回看复制（与 OnPush 出站密钥同一口径），轮换即换新。
CREATE TABLE IF NOT EXISTS notification_inbound (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 1,
  secret_hash TEXT NOT NULL,
  secret_enc TEXT,
  last_received_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- 入站限速台账：按 IP 哈希计数（不存原始 IP），机会式清理一天前记录。
CREATE TABLE IF NOT EXISTS notification_inbound_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip_hash TEXT NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notify_inbound_attempts_lookup
  ON notification_inbound_attempts(ip_hash, at);
CREATE INDEX IF NOT EXISTS idx_notify_inbound_attempts_at
  ON notification_inbound_attempts(at);
