-- 模型网关分两类：标准 API 中转渠道（kind='api'，渠道页）与命令行工具
-- 的端点/密钥/账号（kind='cli'，CLI 页）。存量行一律是标准 API 渠道，
-- 默认值即完成分类，不搬行、不改 id/密钥/分组，两页条数之和等于总条数。
-- account 是 CLI 工具的登录账号（渠道也可填），可空。
ALTER TABLE gateways ADD COLUMN kind TEXT NOT NULL DEFAULT 'api';
ALTER TABLE gateways ADD COLUMN account TEXT NOT NULL DEFAULT '';
