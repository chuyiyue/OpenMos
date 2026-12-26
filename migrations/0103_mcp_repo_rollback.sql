-- MCP 仓库存储回撤（Roye 2026-12-27 02:26）：MCP 只存 D1，不再进仓库。
-- 本迁移只清影子索引里的 mcp 行；仓库 mcp/*.json 的数据迁回由
-- POST /api/repo-storage/restore-mcp（或每日检查自动）幂等执行，不覆盖
-- 已有 D1 行。cutover_domains_json 里的 mcp 标记由迁回逻辑摘除，代码读
-- 路径也已过滤，残留标记无副作用。
DELETE FROM repo_shadow_index WHERE domain = 'mcp';
