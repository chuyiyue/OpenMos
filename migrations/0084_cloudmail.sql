CREATE TABLE cloudmail_connections (
  id TEXT PRIMARY KEY,
  alias TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  base TEXT NOT NULL,
  email TEXT NOT NULL,
  credential_enc TEXT NOT NULL,
  accounts TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  approval INTEGER NOT NULL DEFAULT 1,
  max_rate INTEGER NOT NULL DEFAULT 30,
  max_concurrent INTEGER NOT NULL DEFAULT 2,
  version INTEGER NOT NULL DEFAULT 1,
  edit_token TEXT NOT NULL,
  failures INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE cloudmail_grants (
  connection_id TEXT NOT NULL REFERENCES cloudmail_connections(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  PRIMARY KEY (connection_id, agent_id, operation)
);
CREATE INDEX cloudmail_grants_agent ON cloudmail_grants(agent_id);

CREATE TABLE cloudmail_approvals (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL REFERENCES cloudmail_connections(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  version INTEGER NOT NULL,
  digest TEXT NOT NULL,
  payload_enc TEXT,
  state TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  expires INTEGER NOT NULL
);
CREATE INDEX cloudmail_approvals_expiry ON cloudmail_approvals(expires);

CREATE TABLE cloudmail_audit (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL,
  approval_id TEXT,
  started INTEGER NOT NULL,
  elapsed INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX cloudmail_audit_budget ON cloudmail_audit(connection_id, started);

CREATE TABLE cloudmail_mail_scope (
  connection_id TEXT NOT NULL REFERENCES cloudmail_connections(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  email_id INTEGER NOT NULL,
  account_id INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  PRIMARY KEY (connection_id, version, email_id)
);
CREATE INDEX cloudmail_mail_scope_expiry ON cloudmail_mail_scope(expires);

CREATE TABLE cloudmail_oauth_links (
  connection_id TEXT NOT NULL REFERENCES cloudmail_connections(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL REFERENCES oauth_apps(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  PRIMARY KEY(connection_id, app_id)
);

CREATE TABLE cloudmail_addresses (
  connection_id TEXT NOT NULL REFERENCES cloudmail_connections(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,
  address TEXT NOT NULL,
  PRIMARY KEY(connection_id, account_id)
);
