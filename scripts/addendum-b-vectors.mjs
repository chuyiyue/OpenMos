#!/usr/bin/env node
// Addendum B 验收向量：MCP 备注名生成名称、Skills/API 分组拆分迁移、
// CloudMail 入口迁移与权限页排序的静态断言。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const root = new URL("..", import.meta.url).pathname;
const read = (path) => readFileSync(root + path, "utf8");

// slugFromTitle 从真实源码抽出执行（去类型标注）
const registry = read("src/registry.ts");
const slugSrc = registry.slice(registry.indexOf("export function slugFromTitle"), registry.indexOf("function readServerInput"));
const slugFromTitle = eval("(" + slugSrc.replace("export function slugFromTitle(title: string): string", "function slugFromTitle(title)") + ")");
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
for (const title of ["邮件工具", "CloudMail 邮件", "Café 搜索", "123 工具", "GitHub MCP", "！！！", "a".repeat(80)]) {
  const slug = slugFromTitle(title);
  assert.match(slug, NAME_RE, title + " -> " + slug);
}
assert.equal(slugFromTitle("GitHub MCP"), "github-mcp");
assert.notEqual(slugFromTitle("邮件"), slugFromTitle("日历"), "纯中文备注名哈希应不同");
assert.equal(slugFromTitle("邮件"), slugFromTitle("邮件"), "同备注名生成稳定");
console.log("slug ok", slugFromTitle("邮件工具"), slugFromTitle("CloudMail 邮件"));

// 分组拆分迁移：共用分组被三边引用时各复制一份，空分组不复制，幂等
const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE groups (id TEXT PRIMARY KEY, scope TEXT, name TEXT, created_at INTEGER, sort_order INTEGER);
  CREATE UNIQUE INDEX idx_groups_scope_name ON groups (scope, name);
  CREATE TABLE skills (id TEXT PRIMARY KEY, group_id TEXT);
  CREATE TABLE apis (id TEXT PRIMARY KEY, group_id TEXT);
  CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, group_id TEXT);
  INSERT INTO groups VALUES ('grp_shared','mcp','常用',1,10),('grp_mcp_only','mcp','仅MCP',1,20),('grp_empty','mcp','空组',1,30);
  INSERT INTO skills VALUES ('s1','grp_shared'),('s2',NULL);
  INSERT INTO apis VALUES ('a1','grp_shared');
  INSERT INTO mcp_servers VALUES ('m1','grp_shared'),('m2','grp_mcp_only');
`);
const migration = read("migrations/0102_split_skill_api_groups.sql");
db.exec(migration);
db.exec(migration); // 幂等
const groups = db.prepare("SELECT id, scope, name FROM groups ORDER BY scope, name").all();
assert.deepEqual(groups.map((g) => g.scope + ":" + g.name), ["api:常用", "mcp:仅MCP", "mcp:常用", "mcp:空组", "skills:常用"]);
assert.equal(db.prepare("SELECT group_id FROM skills WHERE id='s1'").get().group_id, "grp_s_shared");
assert.equal(db.prepare("SELECT group_id FROM apis WHERE id='a1'").get().group_id, "grp_a_shared");
assert.equal(db.prepare("SELECT group_id FROM mcp_servers WHERE id='m1'").get().group_id, "grp_shared");
console.log("migration ok");

// 前端静态断言
const mcpSkills = read("public/mcp-skills.js");
const cloudmail = read("public/mcp-skills-cloudmail.js");
const common = read("public/common.js");
assert.ok(!cloudmail.includes('data-cm-act="add"'), "CloudMail 添加按钮应删除");
assert.ok(!mcpSkills.includes("data-api-cloudmail"), "API 页不再重复配置 CloudMail");
assert.ok(mcpSkills.includes('location.replace("/mail?tab=sources#cloudmail")'), "旧入口应转到邮件数据源");
assert.ok(read("public/mail.js").includes("window.CloudMailSection.render(cmHost)"), "邮件页应挂载 CloudMail 配置");
assert.ok(mcpSkills.includes('field("备注名"'), "MCP 添加只填备注名");
assert.ok(!mcpSkills.includes('field("版本"') && !mcpSkills.includes('field("来源"'), "Skills 不应有版本/来源字段");
assert.ok(mcpSkills.includes('groupsFor("skills")') && mcpSkills.includes('groupsFor("api")'), "分组应按页签独立");
assert.ok(mcpSkills.includes("moveServerGroup"), "MCP 添加后应可改分组");
const perm = common.slice(common.indexOf("function permMatrixHtml"));
assert.ok(perm.indexOf("perm-single-grid") < perm.indexOf("读写权限"), "单勾选应在读写条目上面");
assert.ok(perm.indexOf("写入权限") < perm.indexOf("读写权限"));
console.log("frontend ok");
console.log("addendum-b vectors passed");
