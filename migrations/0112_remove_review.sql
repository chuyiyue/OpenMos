-- 全局移除审核功能（Roye 2027-01-02 令）：单管理员系统不留审核门槛。
--
-- 生产实查基线（协调员已查）：
--   souls: 2 行
--   soul_versions: 3 行（全 active）
--   soul_section_drafts: 0 行
--   memory_proposals: 5 行（全 pending summarize）
--   skills: 2 行（全 enabled）
--
-- 迁移顺序（先迁移存量有效数据，再删表与状态列）：
--   1. Soul 待批准版本直接启用：对每个 soul 取最高 status='pending' 的版本号，
--      若高于 souls.version，则同步其分段快照（若有）并推进 souls.content/version/updated_at；
--      其余历史行原样保留为普通历史版本（不删行）。
--   2. 记忆 pending summarize 提案直接落摘要：将候选摘要写入对应未删除记忆的 ai_summary
--      并推进 version+1（仅填空摘要，不覆盖已有非空摘要）；merge/expire/supersede 等会
--      软删记忆的提案不自动执行，随表删除（协调员已备份）。
--   3. 删除 soul_section_drafts、memory_proposals 表，并移除 soul_versions.status 列。

DELETE FROM soul_sections
WHERE soul_id IN (
  SELECT s.id
  FROM souls s
  JOIN soul_versions sv ON sv.soul_id = s.id AND sv.status = 'pending'
  WHERE sv.version > s.version
);

INSERT INTO soul_sections (soul_id, section, content, updated_at)
SELECT d.soul_id, j.key, j.value, d.created_at
FROM soul_section_drafts d
JOIN souls s ON s.id = d.soul_id
JOIN json_each(d.sections_json) j
WHERE d.version = (
  SELECT MAX(sv.version)
  FROM soul_versions sv
  WHERE sv.soul_id = s.id AND sv.status = 'pending'
)
  AND d.version > s.version
  AND j.key IN ('persona', 'rules', 'tools', 'learned_context')
  AND typeof(j.value) = 'text';

UPDATE souls
SET
  content = pending.content,
  version = pending.version,
  updated_at = CASE WHEN pending.created_at > souls.updated_at THEN pending.created_at ELSE souls.updated_at END
FROM (
  SELECT sv.soul_id, sv.version, sv.content, sv.created_at
  FROM soul_versions sv
  WHERE sv.status = 'pending'
    AND sv.version = (
      SELECT MAX(sv2.version)
      FROM soul_versions sv2
      WHERE sv2.soul_id = sv.soul_id AND sv2.status = 'pending'
    )
) AS pending
WHERE souls.id = pending.soul_id
  AND pending.version > souls.version;

UPDATE memories
SET
  ai_summary = prop.summary,
  version = memories.version + 1
FROM (
  SELECT
    json_extract(mp.payload_json, '$.memory_id') AS memory_id,
    TRIM(json_extract(mp.payload_json, '$.summary')) AS summary
  FROM memory_proposals mp
  WHERE mp.status = 'pending'
    AND mp.type = 'summarize'
    AND json_valid(mp.payload_json) = 1
    AND typeof(json_extract(mp.payload_json, '$.memory_id')) = 'text'
    AND typeof(json_extract(mp.payload_json, '$.summary')) = 'text'
    AND TRIM(json_extract(mp.payload_json, '$.summary')) != ''
    AND mp.rowid = (
      SELECT MAX(mp2.rowid)
      FROM memory_proposals mp2
      WHERE mp2.status = 'pending'
        AND mp2.type = 'summarize'
        AND json_valid(mp2.payload_json) = 1
        AND json_extract(mp2.payload_json, '$.memory_id') = json_extract(mp.payload_json, '$.memory_id')
        AND typeof(json_extract(mp2.payload_json, '$.summary')) = 'text'
        AND TRIM(json_extract(mp2.payload_json, '$.summary')) != ''
    )
) AS prop
WHERE memories.id = prop.memory_id
  AND memories.deleted_at IS NULL
  AND (memories.ai_summary IS NULL OR TRIM(memories.ai_summary) = '');

DROP TABLE soul_section_drafts;
DROP TABLE memory_proposals;
ALTER TABLE soul_versions DROP COLUMN status;
