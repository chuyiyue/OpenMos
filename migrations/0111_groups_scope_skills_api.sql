-- 修复 groups.scope CHECK 未包含 skills / api：0102 拆分 Skills/API 分组时
-- INSERT OR IGNORE 被旧约束（agent/mcp/machines）静默跳过，Skills/API
-- 分组在生产一直建不了。SQLite 不能改 CHECK，重建表放宽到五个 scope，
-- 行与索引无损搬运（成员以纯 TEXT id 引用，无外键）；随后重跑 0102 的
-- 复制与改指（幂等），并修复已被 0102 改指到 grp_s_/grp_a_ 派生 id
-- 却因约束没建成行的悬空引用。

CREATE TABLE groups_new (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('agent', 'mcp', 'machines', 'skills', 'api')),
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

INSERT INTO groups_new (id, scope, name, created_at, sort_order)
SELECT id, scope, name, created_at, sort_order FROM groups;

DROP TABLE groups;
ALTER TABLE groups_new RENAME TO groups;

CREATE UNIQUE INDEX idx_groups_scope_name ON groups (scope, name);
CREATE INDEX idx_groups_scope_created ON groups (scope, created_at);
CREATE INDEX idx_groups_scope_sort ON groups (scope, sort_order);

INSERT OR IGNORE INTO groups (id, scope, name, created_at, sort_order)
SELECT 'grp_s_' || substr(g.id, 5), 'skills', g.name, g.created_at, g.sort_order
FROM groups AS g
WHERE g.scope = 'mcp'
  AND EXISTS (SELECT 1 FROM skills AS s WHERE s.group_id = g.id);

UPDATE skills
SET group_id = 'grp_s_' || substr(group_id, 5)
WHERE group_id IN (SELECT id FROM groups WHERE scope = 'mcp');

INSERT OR IGNORE INTO groups (id, scope, name, created_at, sort_order)
SELECT s.group_id, 'skills', g.name, g.created_at, g.sort_order
FROM skills AS s
JOIN groups AS g ON g.id = 'grp_' || substr(s.group_id, 7) AND g.scope = 'mcp'
WHERE s.group_id LIKE 'grp_s_%'
  AND NOT EXISTS (SELECT 1 FROM groups AS x WHERE x.id = s.group_id);

INSERT OR IGNORE INTO groups (id, scope, name, created_at, sort_order)
SELECT 'grp_a_' || substr(g.id, 5), 'api', g.name, g.created_at, g.sort_order
FROM groups AS g
WHERE g.scope = 'mcp'
  AND EXISTS (SELECT 1 FROM apis AS a WHERE a.group_id = g.id);

UPDATE apis
SET group_id = 'grp_a_' || substr(group_id, 5)
WHERE group_id IN (SELECT id FROM groups WHERE scope = 'mcp');

INSERT OR IGNORE INTO groups (id, scope, name, created_at, sort_order)
SELECT a.group_id, 'api', g.name, g.created_at, g.sort_order
FROM apis AS a
JOIN groups AS g ON g.id = 'grp_' || substr(a.group_id, 7) AND g.scope = 'mcp'
WHERE a.group_id LIKE 'grp_a_%'
  AND NOT EXISTS (SELECT 1 FROM groups AS x WHERE x.id = a.group_id);
