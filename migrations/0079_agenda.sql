-- 日程与待办聚合（Agenda P0-A，方案 §6）：标准化缓存模型。
-- 全部新表，不动 0006_calendar / 0008_tasks 的旧表；旧原生 CRUD 冻结只读，
-- 旧表不直接改造成缓存表。时间戳一律 Unix 毫秒；全天/日期型另存日期字符串。
--
-- 凭据口径：agenda_accounts.credential_ref 只存 VAULT_KEY 的 enc1: AES-GCM
-- 信封（或未来 OAuth 模块的安全引用），永不存明文；备份导出含它也无法解密。
--
-- 唯一键口径：事项唯一键落在非 NULL 的 remote_key 上（uid + '|' + 重复实例
-- key），避开 SQLite 唯一索引对 NULL 一视同仁的漏洞；collection 唯一键
-- (account_id, kind, remote_id)；提醒任务唯一键 (rule_id, item_id,
-- occurrence_key, scheduled_at)，occurrence_key 用 '' 而不是 NULL 占位；
-- 渠道投递用独立幂等键。

CREATE TABLE agenda_accounts (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  remote_account_id TEXT NOT NULL,
  -- 凭据密文（enc1: 信封）或安全引用；列表接口不得返回此列。
  credential_ref TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  -- pending = 未验证；ok = 可用；reauth = 令牌失效需重新授权；
  -- forbidden = 权限不足；error = 其它失败。
  auth_status TEXT NOT NULL DEFAULT 'pending' CHECK (auth_status IN ('pending', 'ok', 'reauth', 'forbidden', 'error')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_accounts_remote ON agenda_accounts (provider, remote_account_id);
CREATE INDEX idx_agenda_accounts_enabled ON agenda_accounts (enabled, updated_at);

-- 一个账户下的日历/清单集合。
CREATE TABLE agenda_collections (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('calendar', 'todo')),
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#CC785C',
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  enabled INTEGER NOT NULL DEFAULT 1,
  visible INTEGER NOT NULL DEFAULT 1,
  reminder_enabled INTEGER NOT NULL DEFAULT 1,
  last_success_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_collections_remote ON agenda_collections (account_id, kind, remote_id);
CREATE INDEX idx_agenda_collections_account ON agenda_collections (account_id, enabled);

-- 标准化事件缓存。starts_at/ends_at 为 UTC 毫秒；全天事件另有日期字符串。
-- remote_key 非空参与唯一键；recurrence_of 指向本表主事件行（例外行用）。
-- generation 由同步引擎维护：仅在完整快照成功后，旧 generation 且未被本快照
-- 覆盖的行才标记 deleted_at；同步失败绝不触达已缓存数据。
CREATE TABLE agenda_events (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  remote_key TEXT NOT NULL,
  uid TEXT NOT NULL,
  recurrence_id INTEGER,
  recurrence_of TEXT,
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  all_day INTEGER NOT NULL DEFAULT 0,
  start_date TEXT,
  end_date TEXT,
  tzid TEXT NOT NULL DEFAULT '',
  rrule TEXT,
  -- 受限扩展 JSON：exdates / rdates 等数组；不存整份原始响应。
  extras_json TEXT,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed', 'cancelled', 'tentative')),
  remote_url TEXT,
  remote_updated_at INTEGER,
  generation INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_events_key ON agenda_events (collection_id, remote_key);
CREATE INDEX idx_agenda_events_time ON agenda_events (collection_id, starts_at, ends_at);
CREATE INDEX idx_agenda_events_master ON agenda_events (recurrence_of);
CREATE INDEX idx_agenda_events_deleted ON agenda_events (deleted_at);

-- 标准化待办缓存。区分无截止 / 仅日期截止（due_date）/ 精确时间截止
-- （due_at），不为日期型虚构时间。
CREATE TABLE agenda_todos (
  id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL,
  remote_id TEXT NOT NULL,
  title TEXT NOT NULL,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'needs_action' CHECK (status IN ('needs_action', 'completed', 'cancelled')),
  due_at INTEGER,
  due_date TEXT,
  completed_at INTEGER,
  parent_remote_id TEXT,
  remote_url TEXT,
  remote_updated_at INTEGER,
  extras_json TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_todos_key ON agenda_todos (collection_id, remote_id);
CREATE INDEX idx_agenda_todos_due ON agenda_todos (collection_id, status, due_at, due_date);
CREATE INDEX idx_agenda_todos_deleted ON agenda_todos (deleted_at);

-- 每个集合一行同步状态。cursor/etag/last_modified 仅在成功处理完整批次后
-- 提交；lease_until + lease_token（fencing token，单调递增）防并发写与过期
-- 执行者覆盖新游标。generation 与 agenda_events.generation 配套。
CREATE TABLE agenda_sync_state (
  collection_id TEXT PRIMARY KEY,
  cursor TEXT,
  etag TEXT,
  last_modified TEXT,
  last_attempt_at INTEGER,
  last_success_at INTEGER,
  next_sync_at INTEGER,
  failure_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  error_message TEXT,
  generation INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  lease_token INTEGER,
  page_token TEXT
);

CREATE INDEX idx_agenda_sync_due ON agenda_sync_state (next_sync_at);

-- 重要日期（倒数日）标记：指向缓存事项，源改期自动跟随，取消/删除时由
-- 应用层标记失效。P0-A 只落模型，倒数日计算在 P0-C。
CREATE TABLE agenda_pins (
  id TEXT PRIMARY KEY,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('event', 'todo')),
  item_id TEXT NOT NULL,
  display_label TEXT,
  -- countdown = 倒数天数；elapsed = 已过去天数；none = 只置顶。
  countdown_mode TEXT NOT NULL DEFAULT 'countdown' CHECK (countdown_mode IN ('countdown', 'elapsed', 'none')),
  pinned_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_pins_item ON agenda_pins (item_kind, item_id);

-- 提醒规则：global > collection > item 由应用层合并（单事项 > 数据源 > 全局）。
-- offset_minutes 与 local_time 二选一；local_time 用于全天事件和日期型待办的
-- 当地固定时间（默认 09:00），时区用 IANA 名。
CREATE TABLE agenda_reminder_rules (
  id TEXT PRIMARY KEY,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('global', 'collection', 'item')),
  scope_id TEXT,
  offset_minutes INTEGER,
  local_time TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  channels_json TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_agenda_rules_scope ON agenda_reminder_rules (scope_kind, scope_id, enabled);

-- 提醒任务：持久化 job + 租约 + 幂等唯一键 + 有限重试（attempts）。
-- occurrence_key 用 '' 占位避免 NULL 唯一键漏洞；payload_version 用于发送前
-- 校验事项变更后撤销旧任务。P0-A 只落模型，调度在 P0-C。
CREATE TABLE agenda_reminder_jobs (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL,
  item_id TEXT NOT NULL,
  occurrence_key TEXT NOT NULL DEFAULT '',
  scheduled_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'leased', 'sent', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER,
  lease_until INTEGER,
  lease_token INTEGER,
  payload_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX idx_agenda_jobs_dedup ON agenda_reminder_jobs (rule_id, item_id, occurrence_key, scheduled_at);
CREATE INDEX idx_agenda_jobs_due ON agenda_reminder_jobs (status, next_attempt_at);

-- 渠道投递记录：幂等键唯一，重复投递（第三方不支持幂等时的极小概率）可
-- 追溯，已发送记录保留。
CREATE TABLE agenda_delivery_log (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  attempt INTEGER NOT NULL DEFAULT 1,
  idempotency_key TEXT NOT NULL,
  delivered_at INTEGER NOT NULL,
  error_code TEXT
);

CREATE UNIQUE INDEX idx_agenda_delivery_idem ON agenda_delivery_log (idempotency_key);
CREATE INDEX idx_agenda_delivery_job ON agenda_delivery_log (job_id, delivered_at);

-- 引擎级键值状态。P0-A 用于旧镜像订阅迁移标记（legacy_mirror:<calendar_id>）：
-- 标记存在即不再迁移，避免管理员删除聚合账户后被下一轮 cron 复活。
CREATE TABLE agenda_meta (
  key TEXT PRIMARY KEY,
  value_json TEXT,
  updated_at INTEGER NOT NULL
);
