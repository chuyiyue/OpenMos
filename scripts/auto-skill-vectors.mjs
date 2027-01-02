#!/usr/bin/env node
// 自动生成对接 Skill 向量：真实 src 代码 + node:sqlite 内存 D1（全量迁移）。
//
//   node --experimental-transform-types scripts/auto-skill-vectors.mjs
//   （transform-types 是因为 mcp.ts 依赖链里有参数属性语法，strip-only 跑不了；
//    与 cloudmail-vectors 同口径）
//
// 覆盖：生成落库（全局 + 每 Agent）、生成工具名集合与同 Agent tools/list
// 逐名相等、initialize.instructions 注入与权限裁剪（无 skills 读权限不含
// 索引）、规则层保存后自动重生成、过期指纹与原因（规则/权限/注册表/版本）、
// skills_get 过期标记、失效工具引用扫描、仓库不可用降级只写 D1、
// 触发条件进索引与摘要。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:sockets") return {
    shortCircuit: true, url: "data:text/javascript,export function connect(){ throw Error('unexpected network') }"
  };
  if (specifier.endsWith("ssh-probe") || specifier.endsWith("ssh-probe.ts")) return {
    shortCircuit: true,
    url: "data:text/javascript,export class SshProbeError extends Error {} export async function sshProbe(){ throw new Error('ssh probe unavailable in vectors') }",
  };
  try { return await next(specifier, context); } catch (error) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}
`),
);

const autoSkill = await import("../src/auto-skill.ts");
const { setProfileUsername } = await import("../src/accounts.ts");
const { handleMcp } = await import("../src/mcp.ts");
const { parsePermissions } = await import("../src/permissions.ts");
const { encodeEntity } = await import("../src/repo-storage.ts");
const { handleExtrasRequest } = await import("../src/extras-http.ts");

const sqlite = new DatabaseSync(":memory:");
for (const name of readdirSync(new URL("../migrations/", import.meta.url)).sort()) {
  if (name.endsWith(".sql")) {
    sqlite.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
}

class Statement {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sql, args); }
  async first() { return sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args) }; }
  async run() { const meta = sqlite.prepare(this.sql).run(...this.args); return { ...meta, success: true, meta }; }
}
const DB = {
  prepare: (sql) => new Statement(sql),
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const results = statements.map(({ sql, args }) => sqlite.prepare(sql).run(...args));
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};
const env = { DB, BUILD_ID: "vecbuild1" };
const ctx = { waitUntil() {} };
const hash = (s) => createHash("sha256").update(s).digest("hex");

let checks = 0;
function check(name, actual, expected = true) {
  assert.deepEqual(actual, expected, name);
  ++checks;
  console.log("ok", name);
}

// 两个 Agent：full 全开，limited 只有记忆读（无 skills 读、无保险库）。
const fullPerms = JSON.stringify({
  mcp: { read: true, write: true }, skills: { read: true, write: true },
  api: { read: true, write: true }, memory: { read: true, write: true },
  soul: { read: true, write: true }, agenda: { read: true, write: true },
  vault: { read: true, write: true }, machines: { read: true, write: true },
  external: { read: true, write: true },
  advanced: {
    agents_other: { read: true, write: true }, soul_other: { read: true, write: true },
    totp: { read: true, write: false }, agenda_reminders: { read: true, write: false },
  },
});
const limitedPerms = JSON.stringify({ memory: { read: true, write: false } });
const now = Date.now();
sqlite.prepare(
  "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
).run("agent_full", "Full", hash("full-token"), fullPerms, now);
sqlite.prepare(
  "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
).run("agent_limited", "Limited", hash("limited-token"), limitedPerms, now);

const { handleRegistryRequest } = await import("../src/registry-http.ts");
async function badgeCounts() {
  const path = "/api/agents";
  const response = await handleRegistryRequest(new Request("https://example.test" + path), env, ctx, path);
  return Object.fromEntries((await response.json()).agents.map(a => [a.name, [a.mcp_count, a.skill_count]]));
}
sqlite.exec("SAVEPOINT empty_cards; DELETE FROM mcp_servers");
check("Agent 卡空库", await badgeCounts(), { Full: [0, 0], Limited: [0, 0] });
sqlite.exec("ROLLBACK TO empty_cards; RELEASE empty_cards");

// 一条带触发条件的手写 Skill + 一条引用不存在工具的手写 Skill。
sqlite.prepare(
  "INSERT INTO skills (id, name, description, source, trigger, content, status, version, used_by, created_at, updated_at) VALUES (?, ?, ?, 'manual', ?, ?, 'enabled', '1', '', ?, ?)",
).run("skill_manual", "删除规矩", "删除前先报清单", "涉及删除前必读", "先用 `memory_search` 查证，再动手。", now, now);
sqlite.prepare(
  "INSERT INTO skills (id, name, description, source, trigger, content, status, version, used_by, created_at, updated_at) VALUES (?, ?, ?, 'manual', '', ?, 'enabled', '1', '', ?, ?)",
).run("skill_broken", "旧规矩", "引用了已下线工具", "调用 `memory_teleport` 和 legacy_warp_tool 完成。", now, now);

sqlite.exec("SAVEPOINT badges; DELETE FROM mcp_servers");
sqlite.exec(`
  INSERT INTO mcp_servers(id,name,transport,auth_type,status,created_at,updated_at)
  VALUES ('a','a','http','none','active',1,1), ('b','b','http','none','disabled',1,1);
  INSERT INTO skills(id,name,source,status,created_at,updated_at)
  VALUES ('auto','auto','auto','enabled',1,1), ('off','off','manual','disabled',1,1);
`);
check("排除停用和自动对接，凭据需授权，Skill 基础读默认开启", await badgeCounts(), { Full: [1, 2], Limited: [0, 2] });
const pinPath = "/api/agents/agent_full";
const pinResponse = await handleRegistryRequest(new Request("https://example.test" + pinPath, {
  method: "PATCH", headers: { "content-type": "application/json", origin: "https://example.test" },
  body: JSON.stringify({ pinned: true }),
}), env, ctx, pinPath);
const pinned = (await pinResponse.json()).agent;
check("单 Agent 更新回包保持计数", [pinned.mcp_count, pinned.skill_count], [1, 2]);
sqlite.exec("UPDATE agents SET status='disabled' WHERE id='agent_full'");
check("停用 Agent 不显示可用连接", (await badgeCounts()).Full, [0, 0]);
sqlite.exec("ROLLBACK TO badges; RELEASE badges");

async function rpc(method, params, token) {
  const res = await handleMcp(new Request("https://panel.example.com/mcp", {
    method: "POST",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), env, ctx);
  return res.json();
}

// ---- 未生成前 initialize.instructions：提示管理员生成 + 默认中性称呼 ----
{
  const preInit = await rpc("initialize", { protocolVersion: "2025-03-26" }, "full-token");
  const preIns = preInit.result.instructions;
  check("未生成时摘要提示管理员生成", preIns.includes("未生成") && preIns.includes("提醒管理员"), true);
  check("无账号记录时回退中性称呼面板管理员", preIns.includes("面板管理员"), true);
  check("默认草稿与未生成摘要不含写死名字",
    !autoSkill.DEFAULT_SKILL_RULES.includes("Roye") && !preIns.includes("Roye"), true);
}

// ---- 生成落库：全局 + 每 Agent，仓库不可用降级 d1-only ----
const generated = await autoSkill.generateAllSkills(env, "vector", now);
check("生成份数 = 全局 + 2 个 Agent", generated.length, 3);
check("仓库不可用降级只写 D1", generated.every((g) => g.repoSync === "d1-only"), true);
const autoRows = sqlite.prepare("SELECT name, source, trigger FROM skills WHERE source = 'auto' ORDER BY name").all();
check("落库三份 source=auto", autoRows.length, 3);
check("全局版命名", autoRows.some((r) => r.name === "openmos-对接"), true);
check("Agent 版带触发条件", autoRows.every((r) => r.trigger.length > 0), true);

// ---- 生成工具名集合与同 Agent tools/list 逐名相等 ----
for (const [agentId, token] of [["agent_full", "full-token"], ["agent_limited", "limited-token"]]) {
  const listed = await rpc("tools/list", {}, token);
  const listedNames = listed.result.tools.map((t) => t.name).sort();
  const status = await autoSkill.getAgentAutoSkillStatus(env, agentId, now);
  const generatedNames = autoSkill.extractToolNamesFromSkill(status.content).sort();
  check(agentId + " 生成清单与 tools/list 逐名相等", generatedNames, listedNames);
  check(agentId + " 状态最新", [status.exists, status.stale], [true, false]);
}
const globalStatus = (await autoSkill.getAutoSkillStatus(env, now)).global;
const fullAgentStatus = await autoSkill.getAgentAutoSkillStatus(env, "agent_full", now);
const limitedAgentStatus = await autoSkill.getAgentAutoSkillStatus(env, "agent_limited", now);
check("全局版含全部静态工具", globalStatus.tool_count >= 60, true);
check("全局版不含令牌明文", globalStatus.content.includes("full-token"), false);

// ---- initialize.instructions：注入、裁剪、长度上限 ----
const initFull = await rpc("initialize", { protocolVersion: "2025-03-26" }, "full-token");
const insFull = initFull.result.instructions;
check("initialize 返回 instructions", typeof insFull === "string" && insFull.length > 100, true);
check("instructions 含规则层草稿", insFull.includes("先查记忆再回答"), true);
check("instructions 含触发条件索引", insFull.includes("涉及删除前必读"), true);
check("instructions 长度上限 ≤ 1200 字（精简后显著短于旧版）", insFull.length <= 1200 && insFull.length < 1000, true);
check("全文长度显著精简（全局与全权限 Agent ≤ 2600 字，受限 Agent ≤ 1500 字）",
  globalStatus.content.length <= 2600 && fullAgentStatus.content.length <= 2600 && limitedAgentStatus.content.length <= 1500, true);
check("Skills 索引排在工具名之前（触发条件优先）",
  insFull.indexOf("Skills 索引") > -1 && insFull.indexOf("Skills 索引") < insFull.indexOf("可用工具"), true);
const initLimited = await rpc("initialize", {}, "limited-token");
const insLimited = initLimited.result.instructions;
check("受限 Agent 摘要长度 ≤ 600 字", insLimited.length <= 600, true);
check("无 skills 读权限不含 Skill 索引", insLimited.includes("Skills 索引"), false);
check("受限 Agent 摘要不含保险库工具", insLimited.includes("vault_list"), false);
check("受限 Agent 摘要含记忆工具", insLimited.includes("memory_search"), true);

// ---- 精简与去易变变量断言（全文 + 摘要） ----
for (const [label, doc] of [
  ["全局全文", globalStatus.content],
  ["Full 全文", fullAgentStatus.content],
  ["Limited 全文", limitedAgentStatus.content],
  ["Full 摘要", insFull],
  ["Limited 摘要", insLimited],
]) {
  check(label + " 不含写死名字", doc.includes("Roye"), false);
  check(label + " 不含 BUILD_ID 与面板版本",
    doc.includes("vecbuild1") || doc.includes("面板版本") || doc.includes("版本："), false);
  check(label + " 不含生成时间戳",
    doc.includes("生成时间") || doc.includes("UTC+8") || /\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/.test(doc), false);
  check(label + " 不含工具计数（共 N 个 / 域计数）",
    /共\s*\d+\s*个/.test(doc) || /（\d+）/.test(doc) || /\d+\s*个工具/.test(doc), false);
  check(label + " 不含写死双域名",
    doc.includes("mos.loko.pp.ua") || doc.includes("mos.1791147.xyz"), false);
  check(label + " 含权限裁剪声明（无权限域不要尝试）",
    doc.includes("无权限域") && doc.includes("不要尝试"), true);
  check(label + " 含过期声明（以 tools/list 为准）",
    doc.includes("tools/list") && (doc.includes("过期") || doc.includes("重新生成")), true);
  check(label + " 含触发条件提示",
    doc.includes("触发") || doc.includes("必读"), true);
}
check("全文含 skills_get 取全文路径与面板复制接入地址说明",
  globalStatus.content.includes("skills_get") && globalStatus.content.includes("Agents"), true);
check("有 skills 读权限的摘要含 skills_get 取全文路径", insFull.includes("skills_get"), true);
check("全文工具清单不展开必填参数细节",
  globalStatus.content.includes("必填参数：") || globalStatus.content.includes("无必填参数"), false);

// ---- 超预算截断优先级（a8d757f）：触发索引优先于工具名截断 ----
{
  const extraIds = [];
  for (let i = 0; i < 14; i++) {
    const id = "skill_extra_" + i;
    extraIds.push(id);
    sqlite.prepare(
      "INSERT INTO skills (id, name, description, source, trigger, content, status, version, used_by, created_at, updated_at) VALUES (?, ?, ?, 'manual', ?, '# x', 'enabled', '1', '', ?, ?)",
    ).run(id, "专项规范" + i, "专项操作前置检查说明" + i, "执行专项任务" + i + "前必读", now, now);
  }
  const cappedIns = (await rpc("initialize", {}, "full-token")).result.instructions;
  check("超长时摘要仍严格 ≤ 1200 字", cappedIns.length <= 1200, true);
  check("超长时先截工具名、保留全部触发条件索引",
    cappedIns.includes("执行专项任务13前必读") && cappedIns.includes("其余工具以 tools/list 为准"), true);
  for (const id of extraIds) sqlite.prepare("DELETE FROM skills WHERE id = ?").run(id);
}

// ---- 面板用户名动态注入、优先级与旧规则层草稿兼容 ----
{
  // 1) users.username 回退
  sqlite.prepare(
    "INSERT INTO users (id, username, password_hash, role, disabled_at, created_at) VALUES ('u_admin', 'lin_ops', 'h', 'admin', NULL, ?)",
  ).run(now);
  const insFromUser = (await rpc("initialize", {}, "full-token")).result.instructions;
  check("无 profile_username 时回退 users.username（instructions 现生成即跟随）",
    insFromUser.includes("lin_ops") && !insFromUser.includes("Roye"), true);

  // 2) profile_username 优先于 users.username
  await setProfileUsername(DB, "阿月");
  const insFromProfile = (await rpc("initialize", {}, "full-token")).result.instructions;
  check("设置 profile_username 后优先采用（instructions 现生成即跟随）",
    insFromProfile.includes("阿月") && !insFromProfile.includes("lin_ops") && !insFromProfile.includes("Roye"), true);
  await autoSkill.generateAllSkills(env, "vector", now + 500);
  const fullAfterProfile = (await autoSkill.getAutoSkillStatus(env, now + 500)).global.content;
  check("重新生成全文后跟随 profile_username",
    fullAfterProfile.includes("阿月") && !fullAfterProfile.includes("Roye"), true);

  // 3) 改名后重新生成与 instructions 同步跟随 + 已落库旧草稿名字替换且不改用户其它规则
  await setProfileUsername(DB, "楚一");
  const legacyPlusCustom = "- 删除与高危操作先确认：操作前先向 Roye 报明对象清单与影响\n- 周日凌晨禁跑重任务：保留手写原句一字不差";
  await autoSkill.saveSkillRules(DB, legacyPlusCustom, now + 600);
  const storedRawRule = sqlite.prepare("SELECT content FROM skill_rules WHERE id = 1").get().content;
  check("不擅自回写篡改用户落库规则原文", storedRawRule, legacyPlusCustom);
  const insLegacySanitized = (await rpc("initialize", {}, "full-token")).result.instructions;
  check("摘要对旧草稿写死名字动态替换为新用户名且保留手写条款",
    !insLegacySanitized.includes("Roye") &&
    insLegacySanitized.includes("先向 楚一 报明") &&
    insLegacySanitized.includes("周日凌晨禁跑重任务：保留手写原句一字不差"), true);
  await autoSkill.generateAllSkills(env, "vector", now + 700);
  const fullLegacySanitized = (await autoSkill.getAutoSkillStatus(env, now + 700)).global.content;
  check("全文对旧草稿写死名字动态替换为新用户名且保留手写条款",
    !fullLegacySanitized.includes("Roye") &&
    fullLegacySanitized.includes("先向 楚一 报明") &&
    fullLegacySanitized.includes("周日凌晨禁跑重任务：保留手写原句一字不差"), true);
}

// ---- 失效引用扫描：标出不存在工具，不改正文 ----
const status1 = await autoSkill.getAutoSkillStatus(env, now);
const broken = status1.broken_refs.find((b) => b.skill_id === "skill_broken");
check("失效引用被标出", !!broken && broken.invalid_tools.includes("memory_teleport"), true);
check("正常引用不误报", status1.broken_refs.some((b) => b.skill_id === "skill_manual"), false);
check("扫描不改正文",
  sqlite.prepare("SELECT content FROM skills WHERE id = 'skill_broken'").get().content.includes("memory_teleport"), true);

// ---- 规则层保存 + 自动重生成 ----
await autoSkill.saveSkillRules(DB, "- 自定义规矩甲：先报清单再动手", now + 1000);
const staleAfterRules = await autoSkill.getAutoSkillStatus(env, now + 1000);
check("改规则层后状态过期且原因正确",
  staleAfterRules.global.stale && staleAfterRules.global.stale_reasons.includes("规则层已更新"), true);
const regenerated = await autoSkill.autoRegenerateSkills(env, { actor: "vector", reason: "规则层已更新", now: now + 2000 });
check("自动重生成全部已生成份数", regenerated, 3);
const status2 = await autoSkill.getAutoSkillStatus(env, now + 2000);
check("重生成后回到最新", status2.summary.stale_count, 0);
check("新规则拼入全文", status2.global.content.includes("自定义规矩甲"), true);
const insAfter = (await rpc("initialize", {}, "full-token")).result.instructions;
check("instructions 现生成带新规则", insAfter.includes("自定义规矩甲"), true);

// ---- 权限变更过期 + skills_get 过期标记 ----
sqlite.prepare("UPDATE agents SET permissions = ? WHERE id = 'agent_limited'").run(
  JSON.stringify({ memory: { read: true, write: true }, skills: { read: true, write: false } }),
);
const limitedStatus = await autoSkill.getAgentAutoSkillStatus(env, "agent_limited", now + 3000);
check("改权限后该 Agent 过期且原因正确",
  limitedStatus.stale && limitedStatus.stale_reasons.includes("Agent 权限已变化"), true);
const got = await rpc("tools/call", { name: "skills_get", arguments: { name: "openmos-对接-Limited" } }, "full-token");
const gotText = JSON.stringify(got.result);
check("skills_get 过期带 stale 标记", gotText.includes('"stale":true') || gotText.includes("stale"), true);
check("skills_get 过期带重新生成提示", gotText.includes("重新生成"), true);

// ---- 注册表变化过期 ----
sqlite.prepare(
  "INSERT INTO apis (id, name, base_url, auth_note, note, status, created_at, updated_at) VALUES ('api_x', '示例 API', 'https://api.example.com/v1', 'Bearer', '示例', 'active', ?, ?)",
).run(now, now);
const status3 = await autoSkill.getAutoSkillStatus(env, now + 4000);
check("加 API 后全局过期且原因正确",
  status3.global.stale && status3.global.stale_reasons.includes("注册表与连接已变化"), true);

// ---- 部署版本变化过期 ----
const envNext = { DB, BUILD_ID: "vecbuild2" };
const status4 = await autoSkill.getAutoSkillStatus(envNext, now + 5000);
check("BUILD_ID 变化后过期且原因正确",
  status4.global.stale && status4.global.stale_reasons.includes("部署版本已更新"), true);

// ---- 仓库同步 frontmatter 含 trigger ----
const encoded = encodeEntity("skill", {
  id: "skill_x", name: "openmos-对接", description: "d", source: "auto",
  trigger: "接入前必读", status: "enabled", version: "20270101-1", used_by: "全局",
  group_id: null, created_at: now, updated_at: now, content: "# 正文",
});
check("仓库文件路径在 skills/ 下", encoded.path, "skills/skill_x.md");
check("frontmatter 含 trigger", encoded.content.includes("trigger:") && encoded.content.includes("接入前必读"), true);

// ---- 面板 AI 工具清单段由生成器输出 ----
const section = autoSkill.generateAiAssistantToolListSection([
  { name: "memory_search", write: false, describe: "查记忆" },
  { name: "memory_remember", write: true, describe: "写记忆" },
]);
check("AI 提示词段标注写工具需确认", section.includes("memory_remember（写，需用户确认）"), true);
const mcpBrief = autoSkill.generateMcpCapabilitiesBrief();
check("MCP 能力简报覆盖域且不含工具计数",
  mcpBrief.includes("记忆") && mcpBrief.includes("CloudMail") && !/\d+\s*个/.test(mcpBrief) && !mcpBrief.includes("共"), true);

// ---- Agent 面板入口位置校验：概览有对接 Skill 入口，高级区无旧入口 ----
{
  const commonJs = readFileSync(new URL("../public/common.js", import.meta.url), "utf8");
  const advBlock = /var advanced =\s*([\s\S]*?);\s*var permSection/.exec(commonJs)?.[1] ?? "";
  const ovBlock = /data-mpanel=\\"overview\\"([\s\S]*?)data-mpanel=\\"records\\"/.exec(commonJs)?.[1] ?? "";
  check("Agent 高级区已移除旧对接 Skill 入口", advBlock.includes("auto-skill"), false);
  check("Agent 概览区含对接 Skill 状态与生成/复制入口",
    ovBlock.includes("data-agent-auto-skill-status") &&
    ovBlock.includes("auto-skill-generate") &&
    ovBlock.includes("auto-skill-copy"), true);
}

// ---- 板块分离：面板 Skills 集合与分组计数排除 auto，MCP skills_list 保留 ----
// 对接 Skill 管理在系统设置，Skills 板块只存外部 Skill；外部 AI 靠
// skills_list 发现对接全文再 skills_get 取，工具行为不能跟着板块走。
{
  const panelList = await (await handleExtrasRequest(
    new Request("https://panel.example.com/api/extras/skills"), env, ctx, "/api/extras/skills",
  )).json();
  check("面板 Skills 集合不含生成产物", panelList.skills.some((r) => r.source === "auto"), false);
  check("面板 Skills 集合仍含外部 Skill", panelList.skills.some((r) => r.id === "skill_manual"), true);
  const mcpList = await rpc("tools/call", { name: "skills_list", arguments: {} }, "full-token");
  check("MCP skills_list 仍含对接 Skill", JSON.stringify(mcpList.result).includes("openmos-对接"), true);
}

// ---- 删除生成产物不复活 ----
const globalSkillId = status4.global.skill_id;
sqlite.prepare("DELETE FROM skills WHERE id = ?").run(globalSkillId);
const regenAfterDelete = await autoSkill.autoRegenerateSkills(env, { actor: "vector", reason: "Skill 索引已变化", now: now + 6000 });
check("已删除的生成产物不被自动复活",
  sqlite.prepare("SELECT COUNT(*) AS n FROM skills WHERE id = ?").get(globalSkillId).n, 0);
check("其余份数仍自动重生成", regenAfterDelete >= 1, true);

console.log("\n全部通过：" + checks + " 条检查（生成落库 / tools-list 逐名相等 / instructions 裁剪 / 规则层自动重生成 / 过期原因 / stale 标记 / 失效引用 / frontmatter trigger）");
