DROP TRIGGER IF EXISTS memories_fts_ai;
DROP TRIGGER IF EXISTS memories_fts_ad;
DROP TRIGGER IF EXISTS memories_fts_au;
DROP TABLE IF EXISTS memories_fts;
DROP TABLE IF EXISTS memory_vectors;
DROP TABLE IF EXISTS memory_proposals;
DROP TABLE IF EXISTS memory_audit;
DROP TABLE IF EXISTS memories;
DROP TABLE IF EXISTS memory_groups;
DROP TABLE IF EXISTS soul_section_drafts;
DROP TABLE IF EXISTS soul_sections;
DROP TABLE IF EXISTS soul_versions;
DROP TABLE IF EXISTS soul_audit;
DROP TABLE IF EXISTS souls;

CREATE TABLE shared_info (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tags TEXT NOT NULL DEFAULT '[]' CHECK(json_type(tags) = 'array'),
  category TEXT NOT NULL DEFAULT '',
  pinned INTEGER NOT NULL DEFAULT 0 CHECK(pinned IN (0,1)),
  updated_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX shared_info_order ON shared_info(pinned DESC, updated_at DESC, id);

-- Preserve customized rules while upgrading the seeded wording from 0110.
UPDATE skill_rules SET content = replace(replace(content,
  'memory_search / memory_list', 'shared_info_list'), '记忆', '共享信息')
WHERE content LIKE '%memory_search / memory_list%';
