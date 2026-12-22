-- Execution audit rows and all live connection and grant data are retained.
DROP TABLE cloudmail_approvals;
DROP TABLE cloudmail_addresses;
ALTER TABLE cloudmail_connections DROP COLUMN approval;
ALTER TABLE cloudmail_audit DROP COLUMN approval_id;
