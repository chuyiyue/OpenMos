-- Skills / API 分组与 MCP 分组拆开独立（scope=skills / scope=api）。
-- 存量三页签共用 scope=mcp 分组池：被 Skills 条目引用的分组复制一份到
-- scope=skills 并改指，被 API 条目引用的同理复制到 scope=api；同一分组
-- 被两边引用时各复制一份、互不影响。只被 MCP 引用的分组原地不动；
-- 无人引用的空分组不复制（留在 MCP 池）。新 id 由旧 id 派生，重复执行
-- 靠 INSERT OR IGNORE 与改指后的不再命中保持幂等。

INSERT OR IGNORE INTO groups (id, scope, name, created_at, sort_order)
SELECT 'grp_s_' || substr(g.id, 5), 'skills', g.name, g.created_at, g.sort_order
FROM groups AS g
WHERE g.scope = 'mcp'
  AND EXISTS (SELECT 1 FROM skills AS s WHERE s.group_id = g.id);

UPDATE skills
SET group_id = 'grp_s_' || substr(group_id, 5)
WHERE group_id IN (SELECT id FROM groups WHERE scope = 'mcp');

INSERT OR IGNORE INTO groups (id, scope, name, created_at, sort_order)
SELECT 'grp_a_' || substr(g.id, 5), 'api', g.name, g.created_at, g.sort_order
FROM groups AS g
WHERE g.scope = 'mcp'
  AND EXISTS (SELECT 1 FROM apis AS a WHERE a.group_id = g.id);

UPDATE apis
SET group_id = 'grp_a_' || substr(group_id, 5)
WHERE group_id IN (SELECT id FROM groups WHERE scope = 'mcp');
