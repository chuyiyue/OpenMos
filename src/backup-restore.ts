import { verifyRestoredRepo } from "./repo-storage";
import type { Env as RestoreEnv } from "./env";
// Restore uses the export allowlist. No uploaded identifier is interpolated in SQL.
import { isOAuthProvider } from "./agenda/oauth";
import { sha256Hex } from "./auth";
import { BACKUP_FORMAT, BACKUP_FORMAT_VERSION, buildBackupPackage, readBackupRows } from "./backup-export";
import type { BackupFile, BackupState } from "./backup-export";
import { BackupError } from "./backup-net";
import {
  AGENDA_KEYS, BACKUP_BOARDS, OAUTH_ACCOUNT_REF, SETTINGS, SYSTEM_KEYS,
  backupColumn, backupFilter, backupPath, boardStateColumns, isSecretColumn, parseMisub, sealedOrEmpty, soulBodyPath,
} from "./backup-schema";
import type { BackupBoard, BackupRow } from "./backup-schema";
import { decryptString, vaultKeyOf } from "./crypto";
import type { D1Database, D1PreparedStatement } from "./env";
import { opStatement } from "./oplog";
import { rowsOf } from "./util";

import { MAX_BACKUP_BYTES, MAX_BACKUP_FILES, validateBackupPath, storedZipSize } from "./backup-zip";
const encoder = new TextEncoder();

function invalid(message: string): never {
  throw new BackupError(message, 400);
}

function object(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* return a fixed message */ }
  return invalid("备份含无效 JSON");
}

function columnsOf(board: BackupBoard, raw: Record<string, unknown>): BackupRow {
  const row: BackupRow = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!board.columns.includes(key) && !board.legacy.includes(key)) invalid(`${board.label}含未知字段`);
    if (value !== null && typeof value !== "string" && !(typeof value === "number" && Number.isFinite(value))) {
      invalid(`${board.label}的字段值无效`);
    }
    if (isSecretColumn(key) && !sealedOrEmpty(value)) {
      if (board.key === "agenda_accounts" && value === OAUTH_ACCOUNT_REF) row[key] = null;
      else invalid(`${board.label}含未密封的凭据`);
    } else if (board.columns.includes(key)) {
      row[key] = value as BackupRow[string];
    }
  }
  for (const key of board.pk) {
    if (row[key] === null || row[key] === "" || row[key] === undefined) invalid(`${board.label}缺少主键`);
  }
  if (board.key === "agent_avatars" && (typeof row.data !== "string" || !/^(?:[0-9A-F]{2})+$/.test(row.data))) {
    invalid("Agent 头像数据无效");
  }
  if (board.key === "agenda_meta" && !AGENDA_KEYS.includes(String(row.key))) invalid("备份含未知日程设置");
  if (board.key === "agenda_meta" && typeof row.value_json === "string") {
    try { JSON.parse(row.value_json); } catch { invalid("备份含无效日程设置"); }
  }
  return row;
}

function primaryKey(board: BackupBoard, row: BackupRow): string {
  return JSON.stringify(board.pk.map((key) => row[key]));
}

export function validateBackup(files: ReadonlyMap<string, string>): BackupState {
  if (files.size > MAX_BACKUP_FILES) invalid("备份文件数量超限");
  let size = 0;
  for (const [path, text] of files) {
    validateBackupPath(path);
    size += encoder.encode(text).byteLength;
    if (size > MAX_BACKUP_BYTES) invalid("备份大小超限");
  }
  const manifest = object(files.get("manifest.json") ?? "");
  if (manifest.format !== BACKUP_FORMAT || manifest.format_version !== BACKUP_FORMAT_VERSION) invalid("备份格式或版本不受支持");
  if (manifest.file_count !== files.size) invalid("备份文件总数与清单不一致");
  const counts = manifest.counts;
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) invalid("备份清单缺少板块计数");

  const state: BackupState = new Map();
  const used = new Set(["manifest.json"]);
  if (files.has("README.md")) used.add("README.md");
  const settings = files.get("settings/system.json");
  if (settings !== undefined) {
    const entries = Object.entries(object(settings));
    for (const [key, value] of entries) {
      if (!SYSTEM_KEYS.includes(key) || typeof value !== "string") invalid("备份含未知系统设置或设置值无效");
      if (key === "misub_connections") {
        try { parseMisub(value); } catch { invalid("代理连接格式无效或含未密封的凭据"); }
      }
    }
    state.set("settings", entries.map(([key, value]) => ({ key, value: value as string })));
    used.add("settings/system.json");
  }

  // 遗留本地验证码已整删：旧备份包里的 vault/totp/*.json 直接跳过，
  // 不恢复、不整包拒绝（其余板块照常恢复）。
  let legacyTotpFiles = 0;
  for (const [path, text] of files) {
    if (used.has(path) || !path.endsWith(".json")) continue;
    if (/^vault\/totp\/[^/]+\.json$/.test(path)) { legacyTotpFiles += 1; used.add(path); continue; }
    const dir = path.slice(0, path.lastIndexOf("/"));
    const board = path.startsWith("soul/") && path.endsWith("/meta.json")
      ? BACKUP_BOARDS.find(({ key }) => key === "souls")
      : /^soul\/[^/]+\/versions\/[^/]+\.json$/.test(path)
        ? BACKUP_BOARDS.find(({ key }) => key === "soul_versions")
        : BACKUP_BOARDS.find((entry) => entry.dir === dir && entry.dir !== "soul" && entry !== SETTINGS);
    if (!board) invalid("备份含未知板块或文件路径");
    const row = columnsOf(board, object(text));
    if (path !== backupPath(board, row) && path !== backupPath(board, row, true)) invalid(`${board.label}的文件路径与主键不一致`);
    if (board.key === "souls" || board.key === "soul_versions") {
      const body = soulBodyPath(path);
      if (!files.has(body)) invalid("Soul 缺少正文文件");
      row.content = files.get(body)!;
      used.add(body);
    }
    const rows = state.get(board.key) ?? [];
    rows.push(row);
    state.set(board.key, rows);
    used.add(path);
  }
  if (used.size !== files.size) invalid("备份含未知文件或未配对的正文");
  for (const [key, count] of Object.entries(counts)) {
    if (key === "vault_totp") {
      if (!Number.isSafeInteger(count) || count !== legacyTotpFiles) invalid("备份板块条数与清单不一致");
      continue;
    }
    if (!BACKUP_BOARDS.some((board) => board.key === key)) invalid("备份清单含未知板块");
    if (!Number.isSafeInteger(count) || count !== (state.get(key)?.length ?? 0)) invalid("备份板块条数与清单不一致");
  }
  for (const [key, rows] of state) {
    if (!Object.hasOwn(counts, key)) invalid("备份清单缺少板块计数");
    const board = BACKUP_BOARDS.find((entry) => entry.key === key)!;
    if (new Set(rows.map((row) => primaryKey(board, row))).size !== rows.length) invalid(`${board.label}存在重复主键`);
  }
  return state;
}

interface BoardPlan {
  label: string;
  insert: number;
  update: number;
  unchanged: number;
  skip: number;
  unreadable: number;
  reasons: string[];
  sensitive_changes?: string[];
}

interface ColumnInfo { name: string; type: string; notnull: number; dflt_value: string | null }
type Write = { board: BackupBoard; row: BackupRow; exists: boolean };

function validateRow(board: BackupBoard, row: BackupRow, current: BackupRow | undefined, info: ColumnInfo[]): void {
  for (const column of info) {
    const value = Object.hasOwn(row, column.name) ? row[column.name] : current?.[column.name];
    if (column.notnull && (value === null || (value === undefined && column.dflt_value === null))) {
      invalid(`${board.label}缺少必填字段`);
    }
    if (value == null) continue;
    if ((column.type === "INTEGER" && !Number.isSafeInteger(value)) ||
        (column.type === "TEXT" && typeof value !== "string")) invalid(`${board.label}的字段类型不正确`);
  }
}

async function prepareRestore(db: D1Database, files: ReadonlyMap<string, string>, env: unknown) {
  const incoming = validateBackup(files);
  const key = vaultKeyOf(env);
  const state: BackupState = new Map();
  const missing: BackupBoard[] = [];
  const metadata = new Map<string, ColumnInfo[]>();
  await Promise.all(BACKUP_BOARDS.filter((board) => !board.skip || board.key === "agenda_feeds").map(async (board) => {
    const rows = await readBackupRows(db, board, boardStateColumns(board));
    if (rows === null) missing.push(board);
    else state.set(board.key, rows);
    if (rows !== null && incoming.has(board.key) && !board.skip) {
      metadata.set(board.key, rowsOf(await db.prepare(`PRAGMA table_info(${board.table})`).all<ColumnInfo>()));
    }
  }));

  const plan: Record<string, BoardPlan> = {};
  const writes: Write[] = [];
  for (const board of BACKUP_BOARDS) {
    const source = incoming.get(board.key);
    if (!source?.length) continue;
    const counts: BoardPlan = { label: board.label, insert: 0, update: 0, unchanged: 0, skip: 0, unreadable: 0, reasons: [] };
    plan[board.key] = counts;
    const reasons = new Set<string>();
    const current = state.get(board.key);
    const existing = new Map(current?.map((row) => [primaryKey(board, row), row]));
    const info = metadata.get(board.key) ?? [];
    for (const item of source) {
      const row = { ...item };
      const previous = existing.get(primaryKey(board, row));
      if (["ssrf_trusted_domains", "mcp_agent_sources"].includes(String(row.key)) ||
          (previous && Object.keys(previous).some(k => isSecretColumn(k) && previous[k] && k in row && !row[k]))) {
        counts.skip++;
        reasons.add("保留现有信任设置和非空密文，需单独配置");
        continue;
      }
      let credential: string | null = null;
      let unreadable = false;
      const sealed = Object.entries(row).filter(([column, value]) => isSecretColumn(column) && value);
      if (board === SETTINGS && row.key === "misub_connections") {
        for (const connection of parseMisub(String(row.value)).connections) sealed.push(["token_enc", String(connection.token_enc)]);
      }
      for (const [column, value] of sealed) {
        const clear = key.state === "on" ? await decryptString(key.raw, String(value)) : null;
        if (!clear) { counts.unreadable++; unreadable = true; }
        if (board.key === "agents" && column === "token_enc") credential = clear;
      }
      if (unreadable) reasons.add("部分凭据无法使用当前密钥解开，相关记录已跳过");
      const skip = board.skip || (!current && "目标库缺少此表") || (unreadable && "凭据无法解密");
      if (skip) { counts.skip++; reasons.add(skip); continue; }

      if (board.key === "agents") {
        if (!credential) {
          counts.skip++;
          reasons.add("缺少可用凭据，无法重建必填摘要");
          continue;
        }
        row.token_hash = await sha256Hex(credential);
      }
      if (board.key === "cloudmail_grants" && !state.get("agents")?.some((agent) => agent.id === row.agent_id) &&
          !writes.some((write) => write.board.key === "agents" && write.row.id === row.agent_id)) {
        counts.skip++; reasons.add("缺少对应的 Agent"); continue;
      }
      if (board.key === "cloudmail_grants" && !state.get("cloudmail_connections")?.some((connection) => connection.id === row.connection_id) &&
          !writes.some((write) => write.board.key === "cloudmail_connections" && write.row.id === row.connection_id)) {
        counts.skip++; reasons.add("缺少对应的云邮箱连接"); continue;
      }
      if (board.key === "cloudmail_connections") {
        // Preserve the edit fence for comparisons. Changed rows rotate it at write time.
        row.edit_token = previous?.edit_token ?? "new";
      }
      if (board.key === "agenda_accounts" && isOAuthProvider(String(row.provider))) {
        const same = previous?.provider === row.provider && previous?.remote_account_id === row.remote_account_id;
        if (same && previous?.credential_ref === OAUTH_ACCOUNT_REF) {
          row.credential_ref = OAUTH_ACCOUNT_REF;
          row.auth_status = previous.auth_status!;
        } else {
          // An existing token is keyed only by account ID. Changing the remote
          // identity could attach that token to the wrong account.
          if (previous) { counts.skip++; reasons.add("请重新连接日程 OAuth 账户以变更身份"); continue; }
          row.credential_ref = null;
          row.auth_status = "reauth";
          row.enabled = 0;
          reasons.add("新增的日程 OAuth 账户需重新授权");
        }
      }
      if (board.key === "mcp_servers") reasons.add("MCP 启动和连接参数需在目标库单独配置");
      if (board.key === "repo_storage_config") {
        row.status = "pending";
        reasons.add("仓库恢复后重新验证私有性及协作者");
      }
      const fields = Object.keys(row).filter(k => previous?.[k] !== row[k] &&
        /url|host|endpoint|enabled|permission|grant|scope|owner|repo|provider|auth|branch|access|credential|token|password|secret|operation|agent_id|status|target_ref|key_enc/i.test(k));
      if (fields.length) {
        const changes = counts.sensitive_changes ??= [];
        const fmt = (key: string, value: unknown) => {
          if (value == null || value === "") return "空";
          if (key === "enabled") return Number(value) === 1 ? "启用" : "停用";
          if (isSecretColumn(key) || /token|password|secret/i.test(key)) return "已设置";
          if (/url|endpoint/i.test(key)) {
            try { return new URL(String(value)).origin; } catch { return "已设置"; }
          }
          if (/host|branch|owner|repo|provider|operation|scope|status/i.test(key)) return String(value).slice(0, 100);
          return "已设置";
        };
        const diff = fields.map(k => k + " " + fmt(k, previous?.[k]) + " → " + fmt(k, row[k]));
        changes.push("第 " + (counts.insert + counts.update + counts.skip + counts.unchanged + 1) + " 条 " + diff.join("、"));
      }
      validateRow(board, row, previous, info);
      if (previous && Object.entries(row).every(([column, value]) => previous[column] === value)) counts.unchanged++;
      else {
        if (previous) counts.update++;
        else counts.insert++;
        writes.push({ board, row, exists: previous !== undefined });
      }
    }
    counts.reasons = [...reasons];
  }
  const ordered = BACKUP_BOARDS.map(({ key }) => [key, state.get(key) ?? null]);
  const input = [...files].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const confirmation_code = await sha256Hex(JSON.stringify([input, ordered, plan]));
  return { preview: { plan, confirmation_code }, writes, state, missing };
}

export async function dryRunRestore(db: D1Database, files: ReadonlyMap<string, string>, env: unknown) {
  return (await prepareRestore(db, files, env)).preview;
}

// Recheck the captured values within the write transaction. A failed check
// inserts NULL into a NOT NULL column and rolls back the complete batch.
function stateGuards(db: D1Database, state: BackupState, missing: BackupBoard[]): D1PreparedStatement[] {
  const guard = (query: string, value: string | number) => db.prepare(
    `UPDATE schema_meta SET value = CASE WHEN (${query}) THEN value ELSE NULL END WHERE key = 'backup_restore_last_summary'`,
  ).bind(value);
  const checks = missing.map((board) => guard(
    "NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?)", board.table,
  ));
  for (const board of BACKUP_BOARDS) {
    const rows = state.get(board.key);
    if (!rows) continue;
    const columns = boardStateColumns(board);
    const count = `(SELECT COUNT(*) FROM ${board.table}${backupFilter(board)}) = ?`;
    checks.push(guard(count, rows.length));
    const compare = (column: string) => {
      const index = columns.indexOf(column);
      return `${backupColumn(board, column)} COLLATE BINARY IS json_extract(expected.value, '$[${index}]')`;
    };
    const match = [...board.pk, ...columns.filter((column) => !board.pk.includes(column))].map(compare).join(" AND ");
    const query = `NOT EXISTS (SELECT 1 FROM json_each(?) expected WHERE NOT EXISTS (SELECT 1 FROM ${board.table} WHERE ${match}))`;
    let chunk: string[] = [];
    let size = 0;
    for (const row of rows) {
      const json = JSON.stringify(columns.map((column) => row[column]));
      const bytes = encoder.encode(json).byteLength + 1;
      if (bytes > 1_800_000) invalid("目标库的单行数据超出恢复校验上限");
      if (size + bytes > 1_800_000) {
        checks.push(guard(query, `[${chunk.join(",")}]`));
        chunk = [];
        size = 0;
      }
      chunk.push(json);
      size += bytes;
    }
    if (chunk.length) checks.push(guard(query, `[${chunk.join(",")}]`));
  }
  return checks;
}

function upsert(db: D1Database, { board, row, exists }: Write): D1PreparedStatement {
  if (board.key === "cloudmail_connections") row = { ...row, edit_token: crypto.randomUUID() };
  const columns = Object.keys(row);
  const parameter = (column: string) => board.key === "agent_avatars" && column === "data" ? "unhex(?)" : "?";
  if (exists) {
    const changed = columns.filter((column) => !board.pk.includes(column));
    const update = changed.map((column) => `"${column}" = ${parameter(column)}`);
    if (board.key === "cloudmail_connections") update.push("version = version + 1");
    const where = board.pk.map((column) => `"${column}" = ?`).join(" AND ");
    return db.prepare(`UPDATE ${board.table} SET ${update.join(", ")} WHERE ${where}`)
      .bind(...[...changed, ...board.pk].map((column) => row[column]!));
  }
  return db.prepare(
    `INSERT INTO ${board.table} (${columns.map((column) => `"${column}"`).join(", ")}) VALUES (${columns.map(parameter).join(", ")})`,
  ).bind(...columns.map((column) => row[column]!));
}

async function confirmedRestore(db: D1Database, files: ReadonlyMap<string, string>, env: unknown, code: string, now: number) {
  const prepared = await prepareRestore(db, files, env);
  if (code !== prepared.preview.confirmation_code) throw new BackupError("确认码已失效，请重新预览", 409);
  const snapshot = await buildBackupPackage(db, now, prepared.state);
  if (snapshot.files.length > MAX_BACKUP_FILES || storedZipSize(snapshot.files) > MAX_BACKUP_BYTES) {
    throw new BackupError("恢复前快照超过大小上限", 413);
  }
  return { ...prepared, snapshot };
}

export async function snapshotBeforeRestore(db: D1Database, files: ReadonlyMap<string, string>, env: unknown, code: string, now: number) {
  return (await confirmedRestore(db, files, env, code, now)).snapshot;
}

export async function applyRestore(db: D1Database, files: ReadonlyMap<string, string>, env: unknown, code: string, actor: string, now: number) {
  const { preview, writes, state, missing, snapshot } = await confirmedRestore(db, files, env, code, now);
  const { exported_at, format_version, file_count, counts } = snapshot.manifest;
  const snapshotSummary = { exported_at, format_version, file_count, counts };
  const result = { at: now, changed: writes.length, plan: preview.plan, snapshot: snapshotSummary };
  const summary = db.prepare(
    "INSERT INTO schema_meta (key, value) VALUES ('backup_restore_last_summary', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).bind(JSON.stringify(result));

  const statements = [
    summary,
    ...stateGuards(db, state, missing),
    ...writes.map((write) => upsert(db, write)),
    opStatement(db, {
      actor, module: "设置", action: "恢复备份", targetId: "backup", targetName: "同步与备份",
      text: `合并恢复 ${writes.length} 条，恢复前快照 ${JSON.stringify(snapshotSummary)}`,
    }, now),
  ];
  try {
    await db.batch(statements);
  } catch {
    throw new BackupError("恢复未提交，请重新预览并检查数据冲突", 409);
  }
  if (writes.some(w => w.board.key === "repo_storage_config")) {
    await verifyRestoredRepo({ ...(env as RestoreEnv), DB: db });
  }
  return { result, snapshot };
}

export function backupFileMap(files: BackupFile[]): Map<string, string> {
  const map = new Map(files.map(({ path, text }) => [path, text]));
  if (map.size !== files.length) invalid("备份含重复路径");
  return map;
}
