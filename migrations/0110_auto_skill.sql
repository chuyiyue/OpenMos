-- 自动生成对接 Skill：触发条件、生成指纹记录与规则层单行配置。
-- 编号以 origin/main 现行最大号 0109 + 1 为准。

ALTER TABLE skills ADD COLUMN trigger TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS skill_generations (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL UNIQUE,
  skill_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  build_id TEXT NOT NULL,
  generated_at INTEGER NOT NULL,
  stale_reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_skill_generations_skill_id ON skill_generations(skill_id);

CREATE TABLE IF NOT EXISTS skill_rules (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  content TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

INSERT OR IGNORE INTO skill_rules (id, content, updated_at) VALUES (
  1,
  '- 先查记忆再回答：涉及过往约定、账号背景、环境现状或历史决定时，先调 memory_search / memory_list 查证，不凭印象猜。
- 删除与高危操作先确认：任何删除、轮换令牌、修改权限或停用操作前，先向 Roye 报明对象清单与影响，确认后再执行。
- 涉及凭证最小读取：只在当前任务明确需要时读取保险库或机器访问信息，绝不把明文令牌、密码或私钥写进记忆、日志或回复以外的地方。
- 汇报用完整句：结论先行，说明改了什么、验证了什么、有无残留，避免半截词或省略主语。
- 信息以实时工具为准：工具参数细节以 tools/list 的 inputSchema 为准；不要调用自己无权限的域。',
  0
);
