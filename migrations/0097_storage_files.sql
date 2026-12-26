-- 存储空间（R2）：文件元数据。字节在 R2 桶 openmos-storage，key 存 r2_key。
-- category: backup 备份包 / artifact Agent 产物 / attachment 配置附件 / share 临时分享
-- share_hash 只存分享令牌的 sha256；expires_at 到期文件由列表请求顺带清理。
CREATE TABLE IF NOT EXISTS storage_files (
  id TEXT PRIMARY KEY,
  r2_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  size INTEGER NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  source TEXT NOT NULL DEFAULT 'upload',
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  share_hash TEXT,
  share_expires_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_storage_files_created ON storage_files(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_storage_files_share ON storage_files(share_hash);
