#!/usr/bin/env node
// Agenda P0-D 备份脚本：导出旧表 + agenda 全套业务表为带 sha256 校验和的 JSON 包，
// 并能在一份全新空库（先应用全部迁移）上真实恢复、逐表核对哈希。
//
// 用法：
//   node scripts/agenda-p0d-backup.mjs export <db.sqlite> <out-backup.json>
//       —— 对本地 D1 导出文件（如 `wrangler d1 export hivemos --local --output db.sqlite`
//          得到的 sqlite）跑备份，写出 JSON 包。
//   node scripts/agenda-p0d-backup.mjs verify <backup.json>
//       —— 新建内存库、应用 migrations/ 下全部迁移、执行恢复、逐表核对，
//          打印 PASS/FAIL 并以退出码标示。
//   node scripts/agenda-p0d-backup.mjs
//       —— 自检：内存库建种子数据 → 导出 → 另一份全新内存库恢复 → 核对。
//
// 机密口径：agenda_oauth_tokens / agenda_oauth_states / calendar_feed_tokens
// 整表不进包（OAuth token、verifier、state、订阅令牌哈希一律不导出）；
// agenda_feeds.token_hash 导出为 null；credential_ref 等 enc1: 密文与系统既有
// 备份同口径原样保留。包内不含任何明文凭据。

import { register } from "node:module";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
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

// --------------------------------------------------------------------------- D1 兼容层
class FakeStatement {
  constructor(sql, values = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values) {
    const statement = new FakeStatement(this.sql, values);
    statement.sqlite = this.sqlite;
    return statement;
  }
  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(info.changes) } };
  }
  async first() {
    const row = this.sqlite.prepare(this.sql).get(...this.values);
    return row === undefined ? null : row;
  }
  async all() {
    return { results: this.sqlite.prepare(this.sql).all(...this.values) };
  }
}

function fakeD1(sqlite) {
  return {
    prepare(sql) {
      const statement = new FakeStatement(sql);
      statement.sqlite = sqlite;
      return statement;
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const statement of statements) out.push(await statement.run());
        sqlite.exec("COMMIT");
        return out;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function applyAllMigrations(sqlite) {
  const dir = new URL("../migrations/", import.meta.url);
  const names = readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  for (const name of names) {
    sqlite.exec(readFileSync(new URL(name, dir), "utf8"));
  }
  return names;
}

const { buildP0dBackup, restoreP0dBackup, verifyP0dBackup, verifyRestoredP0dBackup } = await import(
  "../src/agenda/p0d-backup.ts"
);

const mode = process.argv[2] ?? "self-test";

if (mode === "export") {
  const [, , , dbPath, outPath] = process.argv;
  if (!dbPath || !outPath) {
    console.error("用法: node scripts/agenda-p0d-backup.mjs export <db.sqlite> <out-backup.json>");
    process.exit(2);
  }
  const sqlite = new DatabaseSync(dbPath);
  const backup = await buildP0dBackup(fakeD1(sqlite), Date.now());
  const selfCheck = await verifyP0dBackup(backup);
  writeFileSync(outPath, JSON.stringify(backup, null, 2));
  console.log(
    `已导出 ${backup.table_count} 张表、${backup.row_count} 行到 ${outPath}；包内自校验 ${selfCheck.ok ? "PASS" : "FAIL: " + selfCheck.problems.join("; ")}`,
  );
  console.log(`脱敏未导出: ${backup.redacted.map((item) => `${item.table}(${item.count} 行)`).join("、") || "无"}`);
  process.exit(selfCheck.ok ? 0 : 1);
}

if (mode === "verify") {
  const [, , , backupPath] = process.argv;
  if (!backupPath) {
    console.error("用法: node scripts/agenda-p0d-backup.mjs verify <backup.json>");
    process.exit(2);
  }
  const backup = JSON.parse(readFileSync(backupPath, "utf8"));
  const selfCheck = await verifyP0dBackup(backup);
  if (!selfCheck.ok) {
    console.error("FAIL 包自身校验失败: " + selfCheck.problems.join("; "));
    process.exit(1);
  }
  const sqlite = new DatabaseSync(":memory:");
  const migrations = applyAllMigrations(sqlite);
  await restoreP0dBackup(fakeD1(sqlite), backup);
  const restoredCheck = await verifyRestoredP0dBackup(fakeD1(sqlite), backup);
  if (!restoredCheck.ok) {
    console.error("FAIL 恢复后核对失败: " + restoredCheck.problems.join("; "));
    process.exit(1);
  }
  console.log(
    `PASS：${migrations.length} 个迁移已应用到全新库，${backup.table_count} 张表 / ${backup.row_count} 行恢复并逐表 sha256 核对一致`,
  );
  process.exit(0);
}

if (mode === "self-test") {
  const sqlite = new DatabaseSync(":memory:");
  applyAllMigrations(sqlite);
  const now = Date.now();
  // 种子：旧表 + 新表各几行，覆盖「旧数据可导出、新旧表都在」的核对面。
  sqlite.exec(`
    INSERT INTO calendars (id, name, color, kind, timezone, created_at, updated_at) VALUES ('cal_legacy', '旧日历', '#CC785C', 'native', 'Asia/Shanghai', ${now}, ${now});
    INSERT INTO events (id, calendar_id, uid, title, starts_at, ends_at, tzid, all_day, status, created_at, updated_at)
      VALUES ('evt_legacy', 'cal_legacy', 'uid-legacy-1', '旧日程', ${now + 3600000}, ${now + 7200000}, 'Asia/Shanghai', 0, 'confirmed', ${now}, ${now});
    INSERT INTO tasks (id, title, note, status, source, created_at, updated_at) VALUES ('task_legacy', '旧任务', NULL, 'queued', 'panel', ${now}, ${now});
    INSERT INTO agenda_accounts (id, provider, label, remote_account_id, credential_ref, enabled, auth_status, created_at, updated_at)
      VALUES ('agac_seed', 'ics', '种子订阅', 'remote:seed', NULL, 1, 'ok', ${now}, ${now});
    INSERT INTO agenda_collections (id, account_id, remote_id, kind, name, color, timezone, enabled, visible, reminder_enabled, created_at, updated_at)
      VALUES ('agcl_seed', 'agac_seed', 'r:seed', 'calendar', '种子日历', '#4F6D8A', 'Asia/Shanghai', 1, 1, 1, ${now}, ${now});
    INSERT INTO agenda_events (id, collection_id, remote_id, remote_key, uid, title, starts_at, ends_at, all_day, tzid, status, generation, created_at, updated_at)
      VALUES ('agev_seed', 'agcl_seed', 'rid:seed', 'rk:seed', 'uid-seed', '聚合日程', ${now + 3600000}, ${now + 7200000}, 0, 'Asia/Shanghai', 'confirmed', 1, ${now}, ${now});
    INSERT INTO agenda_todos (id, collection_id, remote_id, title, status, generation, created_at, updated_at)
      VALUES ('agtd_seed', 'agcl_seed', 'rid:seed-t', '聚合待办', 'needs_action', 1, ${now}, ${now});
    INSERT INTO agenda_feeds (id, label, token_hash, mode, collections_json, include_todos, created_at, updated_at)
      VALUES ('agfd_seed', '种子订阅', 'deadbeef', 'full', '[]', 1, ${now}, ${now});
    INSERT INTO agenda_oauth_tokens (account_id, token_ref, updated_at) VALUES ('agac_seed', 'enc1:fake', ${now});
  `);
  const backup = await buildP0dBackup(fakeD1(sqlite), now);
  const selfCheck = await verifyP0dBackup(backup);
  if (!selfCheck.ok) {
    console.error("FAIL 自校验: " + selfCheck.problems.join("; "));
    process.exit(1);
  }
  const backupText = JSON.stringify(backup);
  if (backupText.includes("enc1:fake")) {
    console.error("FAIL 脱敏：OAuth token 进了备份包");
    process.exit(1);
  }
  const fresh = new DatabaseSync(":memory:");
  applyAllMigrations(fresh);
  await restoreP0dBackup(fakeD1(fresh), JSON.parse(backupText));
  const restoredCheck = await verifyRestoredP0dBackup(fakeD1(fresh), JSON.parse(backupText));
  if (!restoredCheck.ok) {
    console.error("FAIL 恢复核对: " + restoredCheck.problems.join("; "));
    process.exit(1);
  }
  const legacyTask = fresh.prepare("SELECT COUNT(*) AS n FROM tasks WHERE id = 'task_legacy'").get();
  const agendaTodo = fresh.prepare("SELECT COUNT(*) AS n FROM agenda_todos WHERE id = 'agtd_seed'").get();
  const oauthTokens = fresh.prepare("SELECT COUNT(*) AS n FROM agenda_oauth_tokens").get();
  if (legacyTask.n !== 1 || agendaTodo.n !== 1 || oauthTokens.n !== 0) {
    console.error("FAIL 恢复内容抽查失败", { legacyTask, agendaTodo, oauthTokens });
    process.exit(1);
  }
  console.log(`PASS：自检通过——${backup.table_count} 张表 / ${backup.row_count} 行备份，全新库恢复逐表哈希一致，旧表与新表均在，涉密表未进包`);
  process.exit(0);
}

console.error(`未知模式: ${mode}`);
process.exit(2);
