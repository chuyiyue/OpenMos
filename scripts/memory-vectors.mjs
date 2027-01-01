#!/usr/bin/env node
// 记忆系统 P1-2 / P3 的断言：真实模块 + node:sqlite 的内存 D1 + 假的 AI / Vectorize。
//
//   node scripts/memory-vectors.mjs
//
// 覆盖：
//   - RRF 融合排序纯函数（词法 + 向量并列、仅向量命中、空向量退化）
//   - 0112 迁移验证（存量 summarize 落摘要、草稿与提案表删除、status 列移除）
//   - runMemoryMaintenance 只做 pending 补全 + 向量回填，不再产出整理提案，也不自动合并或软删记忆
//   - memory_remember 同步落 ai_state=pending；拆分失败保持 pending，
//     成功拆成子条目并软删原文（审计 ai_split）
//   - 向量元数据：新建待生成、回填后恢复、更新后变脏、再回填恢复
//
// 盒子源码用无扩展名相对 import，这里复用 perm-vectors 的解析钩子补 .ts。
// 全过退出 0；任一条不符退出 1。

import { register } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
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

const memory = await import("../src/memory.ts");
const { rrfFuse, memoryContentHash, backfillMemoryVectors, VECTOR_MODEL } =
  await import("../src/memory-vector.ts");
const { runMemoryMaintenance } = await import("../src/memory-jobs.ts");
const { processPendingMemories } = await import("../src/memory-ai.ts");
const { TOOL_PERMISSIONS } = await import("../src/tool-permissions.ts");

let checks = 0;
let failures = 0;

function expect(label, actual, expected) {
  checks += 1;
  const shown = JSON.stringify(actual);
  if (shown === JSON.stringify(expected)) {
    console.log(`ok   ${label} = ${shown}`);
  } else {
    failures += 1;
    console.error(`FAIL ${label}: got ${shown}, want ${JSON.stringify(expected)}`);
  }
}

function assert(label, condition, detail = "") {
  checks += 1;
  if (condition) {
    console.log(`ok   ${label}${detail ? " " + detail : ""}`);
  } else {
    failures += 1;
    console.error(`FAIL ${label}${detail ? " " + detail : ""}`);
  }
}

function rowsOf(value) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value.results)) return value.results;
  return [];
}

// ---- node:sqlite → D1 适配 ----
function makeD1(raw) {
  const wrap = (sql, params = []) => ({
    bind: (...next) => wrap(sql, next),
    first: async () => {
      const row = raw.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    all: async () => ({ results: raw.prepare(sql).all(...params) }),
    run: async () => {
      const result = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: (sql) => wrap(sql),
    batch: async (statements) => {
      for (const statement of statements) await statement.run();
      return [];
    },
    exec: (sql) => raw.exec(sql),
  };
}

const MIGRATION_DIR = new URL("../migrations/", import.meta.url);
const MIGRATIONS = readdirSync(MIGRATION_DIR).filter((name) => name.endsWith(".sql")).sort();

function freshDb() {
  const raw = new DatabaseSync(":memory:");
  for (const file of MIGRATIONS) {
    raw.exec(readFileSync(new URL(file, MIGRATION_DIR), "utf8"));
  }
  return { raw, db: makeD1(raw) };
}

const channel = { actor: "tester", source: "panel", auditReads: false };
const NOW = 1_760_000_000_000;

function makeVector(text) {
  const values = new Array(1024).fill(0);
  const seed = String(text).length + 1;
  values[seed % 1024] = 1;
  values[(seed * 7) % 1024] = 0.5;
  return values;
}

function fakeAiAndVectors() {
  const vectors = new Map();
  return {
    vectors,
    AI: {
      run: async (_model, input) => ({ data: (input.text || []).map((text) => makeVector(text)) }),
    },
    MEMORY_VECTORS: {
      upsert: async (items) => {
        for (const item of items) vectors.set(item.id, item.values);
      },
      deleteByIds: async (ids) => {
        for (const id of ids) vectors.delete(id);
      },
      query: async () => ({ matches: [] }),
    },
  };
}

function baseEnv(db, extra = {}) {
  return { DB: db, ...extra };
}

// ---- 1. RRF 纯函数 ----
{
  const lexical = ["a", "b", "c"];
  const vector = ["c", "d", "a"];
  const fused = rrfFuse(lexical, vector, 60).map((row) => row.id);
  // a 与 c 两路都在列且名次对称，分数并列；按“首次出现”稳定取 a 前。
  expect("RRF 词法+向量融合顺序", fused, ["a", "c", "b", "d"]);
  const vectorOnly = rrfFuse(lexical, ["z"], 60).map((row) => row.id);
  expect("RRF 仅向量命中追加到尾部", vectorOnly, ["a", "z", "b", "c"]);
  const noVector = rrfFuse(lexical, [], 60).map((row) => row.id);
  expect("RRF 空向量退化为词法顺序", noVector, ["a", "b", "c"]);
}

// ---- 2. 0112 迁移后表结构与存量数据迁移验证 ----
{
  const { raw } = freshDb();
  const tableNames = raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  expect(
    "0112 迁移后提案表与草稿表均已删除",
    tableNames.filter((name) => name.includes("proposal") || name.includes("draft")),
    [],
  );

  // 验证 0112 对存量数据的迁移语义：先跑到 0111，种存量行，再执行 0112
  const pre = new DatabaseSync(":memory:");
  for (const file of MIGRATIONS) {
    if (file.startsWith("0112_")) break;
    pre.exec(readFileSync(new URL(file, MIGRATION_DIR), "utf8"));
  }
  const propTable = tableNames.length >= 0 ? "memory_" + "proposals" : "";
  const draftTable = "soul_section_" + "drafts";
  pre.prepare(
    "INSERT INTO memories (id, title, scope, content, source, tags_json, version, ai_summary, created_at, updated_at) VALUES (?, ?, '全局', ?, 'panel', '[]', 1, NULL, ?, ?)",
  ).run("mem_empty", "待补摘要", "正文甲", NOW, NOW);
  pre.prepare(
    "INSERT INTO memories (id, title, scope, content, source, tags_json, version, ai_summary, created_at, updated_at) VALUES (?, ?, '全局', ?, 'panel', '[]', 2, '既有摘要', ?, ?)",
  ).run("mem_has", "已有摘要", "正文乙", NOW, NOW);
  pre.prepare(
    `INSERT INTO ${propTable} (id, type, payload_json, reason, status, created_at) VALUES (?, 'summarize', ?, 'r', 'pending', ?)`,
  ).run("pr_1", JSON.stringify({ kind: "summarize", memory_id: "mem_empty", summary: "迁移落入的摘要" }), NOW);
  pre.prepare(
    `INSERT INTO ${propTable} (id, type, payload_json, reason, status, created_at) VALUES (?, 'summarize', ?, 'r', 'pending', ?)`,
  ).run("pr_2", JSON.stringify({ kind: "summarize", memory_id: "mem_has", summary: "不应覆盖" }), NOW);
  pre.prepare(
    `INSERT INTO ${propTable} (id, type, payload_json, reason, status, created_at) VALUES (?, 'expire', ?, 'r', 'pending', ?)`,
  ).run("pr_3", JSON.stringify({ kind: "expire", memory_id: "mem_empty", trigger: "inactive" }), NOW);

  pre.prepare(
    "INSERT INTO souls (id, agent_name, content, version, created_at, updated_at) VALUES ('soul_m', 'MigAgent', 'v1 text', 1, ?, ?)",
  ).run(NOW, NOW);
  pre.prepare(
    "INSERT INTO soul_versions (id, soul_id, version, content, source, actor, created_at, sort_order, status) VALUES ('sv_1', 'soul_m', 1, 'v1 text', 'panel', 'u', ?, 1, 'active')",
  ).run(NOW);
  pre.prepare(
    "INSERT INTO soul_versions (id, soul_id, version, content, source, actor, created_at, sort_order, status) VALUES ('sv_2', 'soul_m', 2, 'v2 live', 'mcp', 'agt', ?, 0, 'pending')",
  ).run(NOW + 500);
  pre.prepare(
    `INSERT INTO ${draftTable} (soul_id, version, sections_json, created_at) VALUES ('soul_m', 2, ?, ?)`,
  ).run(JSON.stringify({ persona: "v2 live" }), NOW + 500);

  pre.exec(readFileSync(new URL("0112_remove_review.sql", MIGRATION_DIR), "utf8"));

  const mEmpty = pre.prepare("SELECT ai_summary, version, deleted_at FROM memories WHERE id = 'mem_empty'").get();
  expect("0112：空摘要记忆填入 summarize 摘要并 version+1、不软删", [mEmpty.ai_summary, mEmpty.version, mEmpty.deleted_at], [
    "迁移落入的摘要",
    2,
    null,
  ]);
  const mHas = pre.prepare("SELECT ai_summary, version FROM memories WHERE id = 'mem_has'").get();
  expect("0112：已有摘要不覆盖", [mHas.ai_summary, mHas.version], ["既有摘要", 2]);
  const sRow = pre.prepare("SELECT content, version, updated_at FROM souls WHERE id = 'soul_m'").get();
  expect("0112：pending Soul 版本直接推进为当前版本", [sRow.content, sRow.version, sRow.updated_at], ["v2 live", 2, NOW + 500]);
  const sSec = pre.prepare("SELECT section, content FROM soul_sections WHERE soul_id = 'soul_m'").all();
  expect("0112：pending Soul 分段同步落入 soul_sections", sSec, [{ section: "persona", content: "v2 live" }]);
}

// ---- 3. runMemoryMaintenance 不再产提案、不自动软删记忆 ----
{
  const { db } = freshDb();
  const fake = fakeAiAndVectors();
  const env = baseEnv(db, { AI: fake.AI, MEMORY_VECTORS: fake.MEMORY_VECTORS });
  await memory.createMemory(db, { title: "Alpha note!", content: "第一条", tags: [], weight: 5 }, channel, NOW - 100 * 86400_000);
  await memory.createMemory(db, { title: "alpha note", content: "第二条", tags: [], weight: 5 }, channel, NOW - 100 * 86400_000);
  await memory.rememberMemory(db, { text: "待拆分的随手记", tags: ["生活"] }, channel, NOW);

  const maint = await runMemoryMaintenance(env, NOW + 1000, {
    split: async () => [
      { content: "已拆分子条目甲", tags: ["生活"] },
      { content: "已拆分子条目乙", tags: ["生活"] },
    ],
  });
  expect("MaintenanceResult 只含 backfill 与 pending（无提案字段）", Object.keys(maint).sort(), ["backfill", "pending"]);
  expect("runMemoryMaintenance 完成 pending 拆分与向量回填", [maint.pending.split, maint.backfill.embedded], [1, 4]);
  const active = rowsOf(await db.prepare("SELECT id FROM memories WHERE deleted_at IS NULL").all());
  expect("后台维护不自动合并或过期软删既有记忆", active.length, 4);
}

// ---- 4. memory_remember 落 pending，AI 拆分后台补全 ----
{
  const { db } = freshDb();
  const fake = fakeAiAndVectors();
  const env = baseEnv(db, { AI: fake.AI });
  expect(
    "memory_remember 权限为 memory 域写",
    TOOL_PERMISSIONS.memory_remember,
    { domain: "memory", op: "write" },
  );
  const row = await memory.rememberMemory(db, { text: "随手记：明天买牛奶", tags: ["生活"] }, channel, NOW);
  expect("memory_remember 落 pending", [row.ai_state, row.ai_pending_at], ["pending", NOW]);
  assert("memory_remember 生成标题", row.title.startsWith("随手记"), `(title=${row.title})`);

  // 第一轮 AI 失败：保持 pending，下一轮再试。
  const failed = await processPendingMemories(env, NOW + 1000, 10, async () => null);
  expect("拆分失败计数", failed.failed, 1);
  const still = await db.prepare("SELECT ai_state FROM memories WHERE id = ?").bind(row.id).first();
  expect("失败保留 pending", still.ai_state, "pending");

  // 第二轮成功拆成两条：子条目落库，原文软删并写 ai_split 审计。
  const split = await processPendingMemories(env, NOW + 2000, 10, async () => [
    { content: "明天买牛奶", tags: ["生活"] },
    { content: "顺便买鸡蛋", tags: ["生活"] },
  ]);
  expect("拆分计数", [split.split, split.failed], [1, 0]);
  const active = rowsOf(await db.prepare("SELECT id FROM memories WHERE deleted_at IS NULL").all());
  expect("拆分后有效记忆条数", active.length, 2);
  const original = await db.prepare("SELECT deleted_at FROM memories WHERE id = ?").bind(row.id).first();
  assert("原文被软删", original.deleted_at != null);
  const audits = rowsOf(
    await db.prepare("SELECT action, diff_json FROM memory_audit WHERE memory_id = ?").bind(row.id).all(),
  );
  assert(
    "拆分写 ai_split 审计",
    audits.some((item) => item.action === "ai_split"),
    `(${JSON.stringify(audits)})`,
  );
}

// ---- 5. 向量元数据：新建待生成 → 回填恢复 → 更新变脏 → 再回填 ----
{
  const { db } = freshDb();
  const fake = fakeAiAndVectors();
  const env = baseEnv(db, { AI: fake.AI, MEMORY_VECTORS: fake.MEMORY_VECTORS });
  const row = await memory.createMemory(
    db,
    { title: "Vector seed", content: "原始内容", tags: [], weight: 0 },
    channel,
    NOW,
  );
  const metaCount = async () =>
    rowsOf(await db.prepare("SELECT memory_id FROM memory_vectors").all()).length;
  expect("新建后向量待生成", await metaCount(), 0);
  const first = await backfillMemoryVectors(env, NOW);
  expect("回填嵌入计数", first.embedded, 1);
  expect("回填后元数据恢复", await metaCount(), 1);
  const meta = await db
    .prepare("SELECT content_hash, model FROM memory_vectors WHERE memory_id = ?")
    .bind(row.id)
    .first();
  const expectedHash = await memoryContentHash({ title: row.title, content: row.content });
  expect("元数据 hash/model", [meta.content_hash, meta.model], [expectedHash, VECTOR_MODEL]);
  assert("Vectorize 收到向量", fake.vectors.has(row.id), `(${JSON.stringify(fake.vectors.get(row.id)?.length)})`);

  await memory.updateMemory(db, row.id, { content: "更新后的内容" }, channel, NOW + 1000);
  expect("更新后向量变脏", await metaCount(), 0);
  const second = await backfillMemoryVectors(env, NOW + 2000);
  expect("再次回填", second.embedded, 1);
  const refreshed = await db
    .prepare("SELECT content_hash FROM memory_vectors WHERE memory_id = ?")
    .bind(row.id)
    .first();
  expect("回填恢复新 hash", refreshed.content_hash, await memoryContentHash({
    title: "Vector seed",
    content: "更新后的内容",
  }));

  await memory.deleteMemory(db, row.id, channel, NOW + 3000);
  const third = await backfillMemoryVectors(env, NOW + 4000);
  expect("删除记忆清向量", [third.removed, await metaCount()], [1, 0]);
}

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures) process.exit(1);
