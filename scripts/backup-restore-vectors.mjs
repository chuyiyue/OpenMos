#!/usr/bin/env node
// 恢复演练：node:sqlite 临时库按序应用全部 migrations，种夹具 → 导出 →
// 改坏副本 → dry-run（断言零写入）→ 确认码门 → apply 合并恢复 → 逐项比对 →
// 再导出幂等；负例（版本/counts/明文机密/路径穿越/错钥）断言拒绝且零写入；
// 自动备份退避/停损状态机向量。只碰内存库，不连生产、不发网络。
//
//   node scripts/backup-restore-vectors.mjs

import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

const { buildBackupPackage } = await import("../src/backup-export.ts");
const { validateBackup, dryRunRestore, applyRestore, backupFileMap } = await import("../src/backup-restore.ts");
const { zipStore, readStoredZip } = await import("../src/backup-zip.ts");
const { resolveContentKey, sealString } = await import("../src/crypto.ts");
const { sha256Hex } = await import("../src/auth.ts");
const backup = await import("../src/backup.ts");

let passed = 0;
let failed = 0;
function check(name, condition, detail = "") {
  if (condition) { passed++; console.log(`ok ${name}`); }
  else { failed++; console.error(`FAIL ${name} ${detail}`); }
}
async function rejects(name, promise) {
  try { await promise; check(name, false, "未拒绝"); }
  catch { check(name, true); }
}

// ---- 假 D1（node:sqlite） ---------------------------------------------------
const sqlite = new DatabaseSync(":memory:");
const migrationDir = new URL("../migrations/", import.meta.url).pathname;
for (const file of readdirSync(migrationDir).filter((name) => name.endsWith(".sql")).sort()) {
  sqlite.exec(readFileSync(migrationDir + file, "utf8"));
}
function statement(sql, values = []) {
  return {
    bind: (...bound) => statement(sql, bound),
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    run: async () => { sqlite.prepare(sql).run(...values); return { success: true }; },
    _sql: sql,
    _values: values,
  };
}
const db = {
  prepare: (sql) => statement(sql),
  batch: async (statements) => {
    sqlite.exec("BEGIN");
    try {
      for (const item of statements) sqlite.prepare(item._sql).run(...item._values);
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
    return statements.map(() => ({ success: true }));
  },
};
const query = (sql, ...values) => sqlite.prepare(sql).all(...values);
const one = (sql, ...values) => sqlite.prepare(sql).get(...values);

// ---- 夹具 -------------------------------------------------------------------
const NOW = 1794096000000;
const vaultKey = Buffer.alloc(32, 7).toString("base64url");
const wrongKey = Buffer.alloc(32, 9).toString("base64url");
const env = { DB: db, VAULT_KEY: vaultKey };
const key = resolveContentKey(vaultKey);
const agentToken = "agent-token-plain-1";
const totpSecret = "JBSWY3DPEHPK3PXP";
sqlite.exec(`
  INSERT INTO groups (id, scope, name, created_at, sort_order) VALUES ('grp_1', 'agent', '主力', ${NOW}, 1);
  INSERT INTO schema_meta (key, value) VALUES
    ('backup_auto_enabled', '1'), ('backup_target', 'webdav'), ('cron_interval_hours', '6');
  INSERT INTO backup_targets (id, enabled, base_url, username, remote_dir, created_at, updated_at)
    VALUES ('webdav', 1, 'https://dav.example.com', 'roye', 'openmos', ${NOW}, ${NOW});
`);
sqlite.prepare(
  "INSERT INTO agents (id, name, token_hash, token_enc, group_id, permissions, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
).run("agt_1", "ledger", await sha256Hex(agentToken), await sealString(key, agentToken), "grp_1", '["registry"]', NOW);
sqlite.prepare(
  "INSERT INTO vault_entries (id, name, url, username, password_enc, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
).run("vlt_1", "示例站", "https://example.com", "roye", await sealString(key, "hunter2-secret"), "", NOW, NOW);
sqlite.prepare(
  "INSERT INTO souls (id, agent_name, content, version, created_at, updated_at) VALUES ('soul_1', 'ledger', '# 人格\n', 1, ?, ?)",
).run(NOW, NOW);
sqlite.prepare(
  "INSERT INTO soul_versions (id, soul_id, version, content, source, actor, created_at, sort_order) VALUES ('sver_1', 'soul_1', 1, '# 人格\n', 'panel', 'roye', ?, 0)",
).run(NOW);
check("遗留本地验证码表已随迁移删除", !one("SELECT name FROM sqlite_master WHERE type='table' AND name='vault_totp'"));

// ---- 导出 + zip 往返 ---------------------------------------------------------
const pkg = await buildBackupPackage(db, NOW);
const files = backupFileMap(pkg.files);
check("导出含 manifest 与各板块", pkg.manifest.format === "openmos.backup" && pkg.counts.agents === 1 && pkg.counts.vault_entries === 1);
check("导出不再含 vault_totp 板块", !("vault_totp" in pkg.counts) && ![...files.keys()].some((path) => path.startsWith("vault/totp/")));
check("导出无明文机密", ![...files.values()].some((text) => text.includes(agentToken) || text.includes("hunter2-secret") || text.includes(totpSecret)));
const zipFiles = readStoredZip(zipStore(pkg.files, new Date(NOW)));
check("zip 往返文件一致", zipFiles.size === files.size && [...files].every(([path, text]) => zipFiles.get(path) === text));
validateBackup(zipFiles);
check("校验通过", true);
{
  // 旧备份包兼容：带 vault/totp 文件与计数、以及旧 soul_versions 的 status 字段时均兼容通过。
  const legacy = new Map(zipFiles);
  legacy.set("vault/totp/totp_1.json", JSON.stringify({ id: "totp_1", issuer: "Example", secret_enc: "enc1:legacy" }));
  const verMeta = JSON.parse(legacy.get("soul/soul_1/versions/1.json"));
  check("新导出 soul_versions 不含 status 列", !("status" in verMeta) && ![...files.keys()].some((path) => path.startsWith("soul/drafts/")));
  verMeta.status = "active";
  legacy.set("soul/soul_1/versions/1.json", JSON.stringify(verMeta));
  const manifest = JSON.parse(legacy.get("manifest.json"));
  manifest.file_count = legacy.size;
  manifest.counts.vault_totp = 1;
  legacy.set("manifest.json", JSON.stringify(manifest));
  const state = validateBackup(legacy);
  check("旧包 vault/totp 被跳过且旧 soul_versions.status 兼容忽略",
    !state.has("vault_totp") && state.get("agents")?.length === 1 && !("status" in (state.get("soul_versions")?.[0] ?? {})));
}

// ---- 改坏副本 ---------------------------------------------------------------
sqlite.exec(`
  DELETE FROM vault_entries WHERE id = 'vlt_1';
  UPDATE agents SET name = '改坏的名字', token_hash = 'broken' WHERE id = 'agt_1';
  INSERT INTO groups (id, scope, name, created_at, sort_order) VALUES ('grp_extra', 'agent', '目标独有', ${NOW}, 2);
  UPDATE schema_meta SET value = '0' WHERE key = 'backup_auto_enabled';
`);
const beforeDry = JSON.stringify(query("SELECT * FROM agents")) + JSON.stringify(query("SELECT * FROM vault_entries"));
const preview = await dryRunRestore(db, zipFiles, env);
check("dry-run 计划计数", preview.plan.vault_entries?.insert === 1 && preview.plan.agents?.update === 1,
  JSON.stringify(preview.plan));
check("dry-run 零写入",
  beforeDry === JSON.stringify(query("SELECT * FROM agents")) + JSON.stringify(query("SELECT * FROM vault_entries")));
check("dry-run 给确认码", /^[a-f0-9]{64}$/.test(preview.confirmation_code));

await rejects("错确认码拒绝", applyRestore(db, zipFiles, env, "0".repeat(64), "演练", NOW));
check("错确认码零写入", one("SELECT name FROM agents WHERE id = 'agt_1'").name === "改坏的名字");

// ---- apply 合并恢复 -----------------------------------------------------------
const { result, snapshot } = await applyRestore(db, zipFiles, env, preview.confirmation_code, "演练", NOW + 1000);
check("apply 变更条数", result.changed >= 3, String(result.changed));
check("恢复前快照已生成", snapshot.manifest.file_count > 0 && result.snapshot.file_count === snapshot.manifest.file_count);
check("被删条目恢复", one("SELECT name FROM vault_entries WHERE id = 'vlt_1'")?.name === "示例站");
const agent = one("SELECT name, token_hash FROM agents WHERE id = 'agt_1'");
check("Agent 恢复且 token_hash 由密文重建", agent.name === "ledger" && agent.token_hash === await sha256Hex(agentToken));
check("目标独有行保留（合并语义）", Boolean(one("SELECT id FROM groups WHERE id = 'grp_extra'")));
check("系统设置恢复", one("SELECT value FROM schema_meta WHERE key = 'backup_auto_enabled'").value === "1");
check("恢复落操作日志", query("SELECT * FROM user_ops WHERE action = '恢复备份'").length === 1);

// ---- 幂等：再导出 → dry-run 全 unchanged --------------------------------------
const pkg2 = await buildBackupPackage(db, NOW + 2000);
const preview2 = await dryRunRestore(db, backupFileMap(pkg2.files), env);
const writes2 = Object.values(preview2.plan).reduce((sum, board) => sum + board.insert + board.update, 0);
check("再导出恢复零变更（幂等）", writes2 === 0, JSON.stringify(preview2.plan));

// ---- 负例 ---------------------------------------------------------------------
function tampered(mutate) {
  const copy = new Map(zipFiles);
  mutate(copy);
  return copy;
}
await rejects("manifest 版本不对拒绝", dryRunRestore(db, tampered((copy) => {
  const manifest = JSON.parse(copy.get("manifest.json"));
  manifest.format_version = 99;
  copy.set("manifest.json", JSON.stringify(manifest));
}), env));
await rejects("counts 对不上拒绝", dryRunRestore(db, tampered((copy) => {
  const manifest = JSON.parse(copy.get("manifest.json"));
  manifest.counts.agents = 5;
  copy.set("manifest.json", JSON.stringify(manifest));
}), env));
await rejects("明文机密拒绝", dryRunRestore(db, tampered((copy) => {
  const path = [...copy.keys()].find((name) => name.startsWith("vault/entries/"));
  const row = JSON.parse(copy.get(path));
  row.password_enc = "hunter2-secret";
  copy.set(path, JSON.stringify(row));
}), env));
await rejects("路径穿越拒绝", dryRunRestore(db, tampered((copy) => {
  copy.set("../evil.json", "{}");
  const manifest = JSON.parse(copy.get("manifest.json"));
  manifest.file_count = copy.size;
  copy.set("manifest.json", JSON.stringify(manifest));
}), env));
const wrongPreview = await dryRunRestore(db, zipFiles, { DB: db, VAULT_KEY: wrongKey });
const unreadable = Object.values(wrongPreview.plan).reduce((sum, board) => sum + board.unreadable, 0);
check("错 VAULT_KEY 警告不可解凭据", unreadable > 0, JSON.stringify(wrongPreview.plan));

// ---- 自动备份退避/停损 ---------------------------------------------------------
const fail = (at) => backup.recordRun(db, {
  ok: false, target: "webdav", trigger: "scheduled", at, files: 0,
  source_bytes: 0, bytes: 0, duration_ms: 1, error: "连接失败", detail: "", counts: {},
}, "定时任务");
check("退避序列 1/2/4/8/16h",
  [1, 2, 3, 4, 5].map((n) => backup.backupBackoffMs(n) / 3600000).join(",") === "1,2,4,8,16");
await fail(NOW);
let schedule = await backup.readBackupSchedule(db);
check("首次失败记数并退避 1h", schedule.consecutive_failures === 1 && schedule.next_attempt_at === NOW + 3600000);
check("退避期内不到期", !(await backup.backupDue(db, schedule, NOW + 1800000)).due);
check("退避期满到期重试", (await backup.backupDue(db, schedule, NOW + 3600000)).due);
for (let i = 2; i <= backup.BACKUP_MAX_CONSECUTIVE_FAILURES; i++) await fail(NOW + i * 3600000);
schedule = await backup.readBackupSchedule(db);
check("连续失败达上限停损", schedule.auto_stopped_at !== null && schedule.consecutive_failures === backup.BACKUP_MAX_CONSECUTIVE_FAILURES);
check("停损后永不到期", !(await backup.backupDue(db, schedule, NOW + 30 * 24 * 3600000)).due);
await backup.recordRun(db, {
  ok: true, target: "webdav", trigger: "manual", at: NOW + 40 * 3600000, files: 3,
  source_bytes: 100, bytes: 100, duration_ms: 1, error: "", detail: "", counts: {},
}, "演练");
schedule = await backup.readBackupSchedule(db);
check("手动成功清零停损", schedule.consecutive_failures === 0 && schedule.auto_stopped_at === null && schedule.next_attempt_at === null);
await fail(NOW + 50 * 3600000);
await backup.writeBackupSchedule(db, { auto_enabled: true, target: "webdav" });
schedule = await backup.readBackupSchedule(db);
check("改配置清退避", schedule.consecutive_failures === 0 && schedule.next_attempt_at === null);

console.log(`\nbackup-restore vectors: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
