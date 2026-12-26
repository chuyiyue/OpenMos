import type { D1Database } from "./env.ts";
import { rowsOf } from "./util";
import { BACKUP_BOARDS, SETTINGS, OAUTH_ACCOUNT_REF, backupColumn, backupFilter, backupPath, isSecretColumn, parseMisub, sealedOrEmpty, soulBodyPath } from "./backup-schema";
import type { BackupBoard, BackupRow } from "./backup-schema";

export const BACKUP_FORMAT = "openmos.backup";
export const BACKUP_FORMAT_VERSION = 1;

export interface BackupFile {
  path: string;
  text: string;
}

export interface BackupManifest {
  format: string;
  format_version: number;
  exported_at: number;
  exported_at_iso: string;
  generated_by: string;
  secrets: string;
  counts: Record<string, number>;
  file_count: number;
  source_bytes: number;
}

export interface BackupPackage {
  files: BackupFile[];
  counts: Record<string, number>;
  manifest: BackupManifest;
  source_bytes: number;
}

export const PACKAGE_README = `# OpenMos 系统配置备份

在「设置 → 同步与备份 → 恢复备份」上传 OpenMos 的 ZIP 文件，先预览计划，再确认合并恢复。
恢复按主键新增或更新，目标库独有的记录会保留。请保存恢复前快照。
要还原被覆盖的配置，请将该快照作为新备份上传，重新预览并确认。快照合并会保留上次恢复新增的行。
管理员账号、会话、日程订阅链接及 OAuth 会话凭据需按面板流程单独管理或重新授权。

- \`manifest.json\` 记录版本与各板块条数。系统设置按键计数，Soul 正文与元数据合计为一条记录
- 机密字段只保存 \`enc1:\` 密文，恢复凭据需要原来的 VAULT_KEY
- 备份和恢复前快照包含私有数据，请妥善保存
`;

export type BackupState = Map<string, BackupRow[]>;

export async function readBackupRows(
  db: D1Database,
  board: BackupBoard,
  columns = board.columns,
): Promise<BackupRow[] | null> {
  const projection = columns.map((column) => `${backupColumn(board, column)} AS "${column}"`).join(", ");
  try {
    return rowsOf(await db.prepare(
      `SELECT ${projection} FROM ${board.table}${backupFilter(board)} ORDER BY ${board.pk.join(", ")}`,
    ).all<BackupRow>());
  } catch (error) {
    // A pre-migration installation may lack a board. Any other read failure
    // must fail the backup rather than silently emit an incomplete package.
    if (error instanceof Error && error.message.includes(`no such table: ${board.table}`)) return null;
    throw error;
  }
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

export async function buildBackupPackage(db: D1Database, now: number, captured?: BackupState): Promise<BackupPackage> {
  const files: BackupFile[] = [{ path: "README.md", text: PACKAGE_README }];
  const counts: Record<string, number> = {};
  const paths = new Set<string>();

  for (const board of BACKUP_BOARDS) {
    if (board.skip && board.key !== "agenda_feeds") continue;
    const rows = captured ? captured.get(board.key) : await readBackupRows(db, board);
    if (!rows) continue;
    if (board === SETTINGS) {
      const settings = Object.fromEntries(rows.map(({ key, value }) => {
        if (key === "misub_connections") parseMisub(String(value));
        return [key, value];
      }));
      counts.settings = rows.length;
      files.push({ path: "settings/system.json", text: json(settings) });
      continue;
    }
    for (const row of rows) {
      const exported = Object.fromEntries(board.columns.map((key) => {
        let value = row[key] ?? null;
        if (board.key === "agenda_accounts" && key === "credential_ref" && value === OAUTH_ACCOUNT_REF) value = null;
        if (isSecretColumn(key) && !sealedOrEmpty(value)) throw new Error(`${board.label}包含未密封的凭据`);
        return [key, value];
      }));
      const path = backupPath(board, exported);
      if (paths.has(path)) throw new Error(`${board.label}存在重复备份路径`);
      paths.add(path);
      counts[board.key] = (counts[board.key] ?? 0) + 1;
      if (board.key === "souls" || board.key === "soul_versions") {
        files.push({ path: soulBodyPath(path), text: String(exported.content ?? "") });
        delete exported.content;
      }
      files.push({ path, text: json(exported) });
    }
  }

  const encoder = new TextEncoder();
  const sourceBytes = files.reduce((size, file) => size + encoder.encode(file.text).byteLength, 0);
  const manifest: BackupManifest = {
    format: BACKUP_FORMAT,
    format_version: BACKUP_FORMAT_VERSION,
    exported_at: now,
    exported_at_iso: new Date(now).toISOString(),
    generated_by: "OpenMos",
    secrets: "sealed_only",
    counts,
    file_count: files.length + 1,
    source_bytes: sourceBytes,
  };
  files.unshift({ path: "manifest.json", text: json(manifest) });
  return { files, counts, manifest, source_bytes: sourceBytes };
}

export function backupSummary(counts: Record<string, number>): string {
  return BACKUP_BOARDS.filter(({ key }) => (counts[key] ?? 0) > 0)
    .map(({ key, label }) => `${label} ${counts[key]}`).join("、");
}
