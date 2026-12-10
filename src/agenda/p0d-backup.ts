// P0-D 备份与恢复校验：把旧表（calendars/events/tasks 及其审计）与 agenda 全套
// 业务表导出为一份带校验和的 JSON 包，并能在一份全新的空库上完整恢复并逐表
// 核对——恢复链路真实可跑，不是只写文档。
//
// 机密口径（硬线）：
//   - agenda_oauth_tokens / agenda_oauth_states / calendar_feed_tokens 整表不进包
//     （OAuth token、PKCE verifier、state 哈希、订阅令牌哈希一律不导出），
//     只在 manifest.redacted 里登记表名与行数。
//   - agenda_feeds.token_hash 是不可逆哈希，导出时置 null（恢复后该订阅需重建）。
//   - credential_ref / target_ref / client_secret_ref 是 enc1: AES-GCM 密文，与
//     backup-export.ts 同口径原样导出；包内不存在任何明文凭据。
//
// 旧表与新表都原样进包——本阶段不归档、不删除、不清理旧表，备份是只读快照。

import type { D1Database } from "../env";
import { sha256Hex } from "../auth";
import { prepare } from "../registry";
import { rowsOf } from "../util";

export const P0D_BACKUP_FORMAT = "openmos.agenda-p0d-backup";
export const P0D_BACKUP_VERSION = 1;

// 进包的表：旧原生数据 + agenda 全套业务表。顺序即恢复顺序（无外键依赖，顺序不敏感）。
export const P0D_BACKUP_TABLES = [
  "calendars",
  "events",
  "tasks",
  "task_audit",
  "calendar_audit",
  "agenda_meta",
  "agenda_accounts",
  "agenda_collections",
  "agenda_events",
  "agenda_todos",
  "agenda_sync_state",
  "agenda_pins",
  "agenda_reminder_rules",
  "agenda_reminder_jobs",
  "agenda_delivery_log",
  "agenda_feeds",
  "agenda_notify_channels",
  "agenda_notifications",
  "agenda_oauth_apps",
] as const;

// 明确不进包的涉密表（只登记存在与否和行数）。
export const P0D_BACKUP_REDACTED_TABLES = [
  "agenda_oauth_tokens",
  "agenda_oauth_states",
  "calendar_feed_tokens",
] as const;

// 包内行里被抹掉的列（不可逆哈希，恢复后不可用，须重建）。
const REDACTED_COLUMNS: Record<string, string[]> = {
  agenda_feeds: ["token_hash"],
};

export interface P0dBackupTable {
  name: string;
  columns: string[];
  rows: unknown[][];
  count: number;
  sha256: string;
}

export interface P0dBackup {
  format: string;
  format_version: number;
  created_at: number;
  created_at_iso: string;
  table_count: number;
  row_count: number;
  redacted: Array<{ table: string; count: number }>;
  tables: P0dBackupTable[];
}

async function tableExists(db: D1Database, name: string): Promise<boolean> {
  try {
    const row = await prepare(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name]).first<{ name: string }>();
    return row != null;
  } catch {
    return false;
  }
}

async function columnsOf(db: D1Database, table: string): Promise<string[]> {
  const rows = rowsOf(await prepare(db, `PRAGMA table_info(${table})`).all<{ name: string }>());
  return rows.map((row) => row.name);
}

function canonical(table: P0dBackupTable): string {
  return JSON.stringify({ name: table.name, columns: table.columns, rows: table.rows });
}

function tableSnapshot(name: string, columns: string[], rawRows: Record<string, unknown>[]): P0dBackupTable {
  const redact = REDACTED_COLUMNS[name] ?? [];
  const rows = rawRows.map((raw) => columns.map((column) => (redact.includes(column) ? null : raw[column] ?? null)));
  const table: P0dBackupTable = { name, columns, rows, count: rows.length, sha256: "" };
  return table;
}

// 只读导出：不写源库任何一行。
export async function buildP0dBackup(db: D1Database, now: number): Promise<P0dBackup> {
  const tables: P0dBackupTable[] = [];
  const redacted: Array<{ table: string; count: number }> = [];
  for (const name of P0D_BACKUP_TABLES) {
    if (!(await tableExists(db, name))) continue;
    const columns = await columnsOf(db, name);
    const raw = rowsOf(await prepare(db, `SELECT * FROM ${name} ORDER BY rowid`).all<Record<string, unknown>>());
    tables.push(tableSnapshot(name, columns, raw));
  }
  for (const name of P0D_BACKUP_REDACTED_TABLES) {
    if (!(await tableExists(db, name))) continue;
    const row = await prepare(db, `SELECT COUNT(*) AS n FROM ${name}`).first<{ n: number }>();
    redacted.push({ table: name, count: row?.n ?? 0 });
  }
  for (const table of tables) table.sha256 = await sha256Hex(canonical(table));
  return {
    format: P0D_BACKUP_FORMAT,
    format_version: P0D_BACKUP_VERSION,
    created_at: now,
    created_at_iso: new Date(now).toISOString(),
    table_count: tables.length,
    row_count: tables.reduce((sum, table) => sum + table.count, 0),
    redacted,
    tables,
  };
}

// 恢复：清空目标表后按列名回插。目标库须先应用全部迁移（表已存在）。
// 被脱敏的列（如 agenda_feeds.token_hash）在包里是 null，恢复时写入
// "redacted:<表>:<id>" 占位——不可逆哈希本来就无法还原，该订阅恢复后需重建。
export async function restoreP0dBackup(db: D1Database, backup: P0dBackup): Promise<{ restored: Record<string, number> }> {
  if (backup.format !== P0D_BACKUP_FORMAT) throw new Error("备份格式不匹配");
  const restored: Record<string, number> = {};
  for (const table of backup.tables) {
    if (!(await tableExists(db, table.name))) throw new Error("目标库缺少表：" + table.name);
    const redact = REDACTED_COLUMNS[table.name] ?? [];
    const idColumn = table.columns.includes("id") ? table.columns.indexOf("id") : -1;
    await prepare(db, `DELETE FROM ${table.name}`).run();
    const marks = table.columns.map(() => "?").join(", ");
    for (const row of table.rows) {
      const values = row.map((value, index) => {
        if (value === null && redact.includes(table.columns[index]!)) {
          const id = idColumn >= 0 ? String(row[idColumn] ?? "") : "";
          return `redacted:${table.name}:${id}`;
        }
        return value;
      });
      await prepare(db, `INSERT INTO ${table.name} (${table.columns.join(", ")}) VALUES (${marks})`, values as Array<string | number | null>).run();
    }
    restored[table.name] = table.count;
  }
  return { restored };
}

// 校验：包自身的每表哈希是否一致（防损坏/篡改）。
export async function verifyP0dBackup(backup: P0dBackup): Promise<{ ok: boolean; problems: string[] }> {
  const problems: string[] = [];
  if (backup.format !== P0D_BACKUP_FORMAT) problems.push("format 不匹配");
  if (backup.format_version !== P0D_BACKUP_VERSION) problems.push("format_version 不匹配");
  for (const table of backup.tables) {
    if (table.count !== table.rows.length) problems.push(`${table.name}: count 与 rows 行数不一致`);
    const digest = await sha256Hex(canonical(table));
    if (digest !== table.sha256) problems.push(`${table.name}: sha256 校验失败`);
  }
  return { ok: problems.length === 0, problems };
}

// 恢复后核对：现场库逐表重算哈希与行数，必须与包一致。
export async function verifyRestoredP0dBackup(db: D1Database, backup: P0dBackup): Promise<{ ok: boolean; problems: string[] }> {
  const problems: string[] = [];
  for (const table of backup.tables) {
    const columns = await columnsOf(db, table.name);
    if (JSON.stringify(columns) !== JSON.stringify(table.columns)) {
      problems.push(`${table.name}: 列结构不一致`);
      continue;
    }
    const raw = rowsOf(await prepare(db, `SELECT * FROM ${table.name} ORDER BY rowid`).all<Record<string, unknown>>());
    // 恢复时脱敏列写的是占位符，核对哈希前还原成 null 与包内口径一致。
    const redact = REDACTED_COLUMNS[table.name] ?? [];
    for (const row of raw) {
      for (const column of redact) {
        if (typeof row[column] === "string" && row[column].startsWith(`redacted:${table.name}:`)) row[column] = null;
      }
    }
    const live = tableSnapshot(table.name, columns, raw);
    live.sha256 = await sha256Hex(canonical(live));
    if (live.sha256 !== table.sha256) problems.push(`${table.name}: 恢复后内容哈希不一致`);
    if (live.count !== table.count) problems.push(`${table.name}: 恢复后行数不一致`);
  }
  return { ok: problems.length === 0, problems };
}
