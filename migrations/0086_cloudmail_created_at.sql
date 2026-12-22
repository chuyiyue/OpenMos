-- Existing connections have no reliable creation timestamp.
ALTER TABLE cloudmail_connections ADD COLUMN created_at INTEGER;
