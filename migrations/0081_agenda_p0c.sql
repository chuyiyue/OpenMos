-- Agenda P0-C：只读聚合展示、倒数日、提醒调度、订阅 feed 的追加表。
-- 只追加新表，0079 及以前的表一律不改（列都在 0079 里预留好了）。
--
-- 凭据口径与 0079/0080 一致：Webhook 地址含令牌，只存 VAULT_KEY 的 enc1:
-- AES-GCM 信封；任何接口不回显明文。订阅 feed 与旧 /cal/:token.ics 同一口径：
-- 令牌只在创建响应里出现一次，库里只存 SHA-256 哈希。

-- 只读聚合订阅 feed：按高熵可撤销令牌访问，可限制集合、仅忙闲或隐藏备注。
-- mode：full = 标题+时间+备注+地点；busy = 只有忙闲时段（标题统一为“忙碌”）；
-- no_notes = 标题+时间但不带备注。collections_json 是明确勾选的集合 id 数组。
CREATE TABLE agenda_feeds (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  -- 令牌的 SHA-256 哈希；明文只在创建响应里给一次。
  token_hash TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'full' CHECK (mode IN ('full', 'busy', 'no_notes')),
  collections_json TEXT NOT NULL DEFAULT '[]',
  include_todos INTEGER NOT NULL DEFAULT 1,
  revoked_at INTEGER,
  last_used_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_feeds_token ON agenda_feeds (token_hash);
CREATE INDEX idx_agenda_feeds_list ON agenda_feeds (revoked_at, created_at);

-- 提醒分发渠道。P0-C 落 Webhook 与站内记录两种；Telegram / 邮件 / Bark 等
-- 后续在 type 上扩展。target_ref 是 enc1: 密封的渠道地址（Webhook URL 含令牌）。
CREATE TABLE agenda_notify_channels (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('webhook')),
  target_ref TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 站内提醒记录：供面板查看已发送的提醒，与 agenda_delivery_log 的投递审计
-- （幂等、失败）分工——这里存用户可读的内容快照。
CREATE TABLE agenda_notifications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('event', 'todo')),
  item_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);

CREATE INDEX idx_agenda_notifications_created ON agenda_notifications (created_at);
CREATE INDEX idx_agenda_notifications_job ON agenda_notifications (job_id);
