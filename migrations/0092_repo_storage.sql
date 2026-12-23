CREATE TABLE IF NOT EXISTS repo_storage_config (
  id INTEGER PRIMARY KEY CHECK (id = 1), app_id TEXT, app_slug TEXT, private_key_enc TEXT,
  installation_id TEXT, repo_id TEXT, repo_full_name TEXT, default_branch TEXT DEFAULT 'main',
  status TEXT NOT NULL DEFAULT 'unconfigured', shared_count INTEGER NOT NULL DEFAULT 0,
  shared_names_json TEXT NOT NULL DEFAULT '[]', last_checked_at TEXT, last_error TEXT,
  cutover_domains_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS repo_shadow_index (
 domain TEXT NOT NULL, entity_id TEXT NOT NULL, path TEXT NOT NULL, sha256 TEXT NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, commit_sha TEXT, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(domain, entity_id)
);
CREATE TABLE IF NOT EXISTS repo_storage_audit (
 id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT, action TEXT NOT NULL, domain TEXT,
 entity_id TEXT, commit_sha TEXT, result TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO repo_storage_config(id,status) VALUES(1,'unconfigured');
