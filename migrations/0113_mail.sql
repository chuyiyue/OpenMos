CREATE TABLE mail_source(
 id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('cloudmail','outlook')), label TEXT NOT NULL,
 connection_id TEXT UNIQUE REFERENCES cloudmail_connections(id) ON DELETE CASCADE,
 oauth_id TEXT UNIQUE REFERENCES agenda_accounts(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'pending', last_sync INTEGER, failures INTEGER NOT NULL DEFAULT 0,
 cooldown INTEGER NOT NULL DEFAULT 0, cursor TEXT, generation INTEGER NOT NULL DEFAULT 0,
 lease_token INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 CHECK((kind='cloudmail')=(connection_id IS NOT NULL) AND (kind='outlook')=(oauth_id IS NOT NULL))
);
CREATE TABLE mail_account(
 source_id TEXT NOT NULL REFERENCES mail_source ON DELETE CASCADE, account_id TEXT NOT NULL,
 address TEXT NOT NULL, display_name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1,
 PRIMARY KEY(source_id,account_id)
);
CREATE TABLE mail_message(
 id INTEGER PRIMARY KEY, source_id TEXT NOT NULL, account_id TEXT NOT NULL, remote_id TEXT NOT NULL,
 message_id TEXT, thread_key TEXT, sender TEXT, sender_address TEXT, recipients TEXT,
 subject TEXT, snippet TEXT CHECK(length(snippet)<=256), received INTEGER NOT NULL,
 modified INTEGER NOT NULL, is_read INTEGER, attachments INTEGER, folder TEXT DEFAULT 'inbox',
 deleted_at INTEGER, generation INTEGER NOT NULL,
 UNIQUE(source_id,remote_id),
 FOREIGN KEY(source_id,account_id) REFERENCES mail_account ON DELETE CASCADE
);
CREATE INDEX mail_time ON mail_message(received DESC,id DESC);
CREATE INDEX mail_source_time ON mail_message(source_id,received DESC);
CREATE INDEX mail_sender ON mail_message(sender_address);
CREATE INDEX mail_subject ON mail_message(subject);
