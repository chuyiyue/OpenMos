// Soul module: one persona/behaviour document per agent, synced across
// devices. souls holds the current version; every write appends a full
// soul_versions row, so history is complete and a rollback is itself a new
// version (never an overwrite). Reads and writes from both the panel and
// MCP land in soul_audit, mirroring the calendar audit pattern.

import type { D1Database, D1PreparedStatement } from "./env";
import { prepare } from "./registry";
import { listCoreMemories } from "./memory";
import { rowsOf, StatusError } from "./util";
import { bytesToHex } from "./util";
import { newIdHex as newId } from "./util";

export class SoulError extends StatusError {}

export interface SoulRow {
  id: string;
  agent_name: string;
  content: string;
  version: number;
  ai_status: string | null;
  ai_summary: string | null;
  created_at: number;
  updated_at: number;
}

export interface SoulVersionRow {
  id: string;
  soul_id: string;
  version: number;
  content: string;
  source: string;
  actor: string | null;
  created_at: number;
  // Empty label means the panel shows the default name (version + time).
  label: string | null;
  // Lower comes first. Ties break by version descending, so untouched rows
  // (all 0) stay newest-first. Display order only — not the live version.
  sort_order: number;
}

const MAX_NAME_CHARS = 80;
const MAX_LABEL_CHARS = 80;
const MAX_CONTENT_CHARS = 256 * 1024;

export function soulSummary(row: SoulRow): Record<string, unknown> {
  return {
    id: row.id,
    agent_name: row.agent_name,
    version: row.version,
    ai_status: row.ai_status ?? null,
    ai_summary: row.ai_summary ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function soulDetail(row: SoulRow): Record<string, unknown> {
  return { ...soulSummary(row), content: row.content };
}

function sortOrderOf(row: SoulVersionRow): number {
  const value = Number(row.sort_order);
  return Number.isFinite(value) ? value : 0;
}

export function soulVersionPublic(row: SoulVersionRow): Record<string, unknown> {
  const label = typeof row.label === "string" ? row.label.trim() : "";
  return {
    version: row.version,
    content: row.content,
    source: row.source,
    actor: row.actor,
    created_at: row.created_at,
    label: label || null,
    sort_order: sortOrderOf(row),
  };
}

// ---------------------------------------------------------------------------
// Soul 分段（P2）：四段固定名 + 字符上限。souls.content 恒等于当前生效版本
// 全文；有分段时全文就是各段按 SOUL_SECTION_ORDER 拼接（段间空行分隔、
// 不加标题文字、空段不占位）。分段在 soul_patch 写入时直接同步进
// soul_sections；整篇覆盖或回滚时清除 soul_sections。

export const SOUL_SECTION_ORDER = ["persona", "rules", "tools", "learned_context"] as const;

export type SoulSectionName = (typeof SOUL_SECTION_ORDER)[number];

export const SOUL_SECTION_LIMITS: Record<SoulSectionName, number> = {
  persona: 2000,
  rules: 2000,
  tools: 2000,
  learned_context: 6000,
};

export function isSoulSectionName(value: string): value is SoulSectionName {
  return (SOUL_SECTION_ORDER as readonly string[]).includes(value);
}

export type SoulSections = Partial<Record<SoulSectionName, string>>;

export function composeSoulSections(sections: SoulSections): string {
  const parts: string[] = [];
  for (const name of SOUL_SECTION_ORDER) {
    const text = sections[name];
    if (typeof text === "string" && text.length > 0) parts.push(text);
  }
  return parts.join("\n\n");
}

export async function getSoulSections(db: D1Database, soulId: string): Promise<SoulSections | null> {
  const listed = await prepare(db, "SELECT section, content FROM soul_sections WHERE soul_id = ?", [soulId]).all<{
    section: string;
    content: string;
  }>();
  const rows = rowsOf(listed);
  if (rows.length === 0) return null;
  const sections: SoulSections = {};
  for (const row of rows) {
    if (isSoulSectionName(row.section)) sections[row.section] = row.content;
  }
  return Object.keys(sections).length > 0 ? sections : null;
}

async function replaceSoulSections(db: D1Database, soulId: string, sections: SoulSections, now: number): Promise<void> {
  const statements = [prepare(db, "DELETE FROM soul_sections WHERE soul_id = ?", [soulId])];
  for (const name of SOUL_SECTION_ORDER) {
    const text = sections[name];
    if (typeof text !== "string") continue;
    statements.push(
      prepare(db, "INSERT INTO soul_sections (soul_id, section, content, updated_at) VALUES (?, ?, ?, ?)", [soulId, name, text, now]),
    );
  }
  await db.batch(statements);
}

async function clearSoulSections(db: D1Database, soulId: string): Promise<void> {
  await prepare(db, "DELETE FROM soul_sections WHERE soul_id = ?", [soulId]).run();
}

// ---------------------------------------------------------------------------
// Storage helpers.

interface AuditFields {
  soulId: string | null;
  agentName: string | null;
  actor: string;
  action: string;
  version: number | null;
}

async function audit(db: D1Database, fields: AuditFields, now: number): Promise<void> {
  await auditStatement(db, fields, now).run();
}

function auditStatement(db: D1Database, fields: AuditFields, now: number): D1PreparedStatement {
  return prepare(
    db,
    "INSERT INTO soul_audit (id, soul_id, agent_name, actor, action, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [newId("saud_"), fields.soulId, fields.agentName, fields.actor, fields.action, fields.version, now],
  );
}

// Same row, but only lands when the guarded version row really exists. Used
// inside the transactional writes below so a failed guard leaves no audit.
function auditGuardedStatement(db: D1Database, fields: AuditFields, now: number): D1PreparedStatement {
  return prepare(
    db,
    "INSERT INTO soul_audit (id, soul_id, agent_name, actor, action, version, created_at) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM soul_versions WHERE soul_id = ? AND version = ?)",
    [newId("saud_"), fields.soulId, fields.agentName, fields.actor, fields.action, fields.version, now, fields.soulId, fields.version],
  );
}

// D1 batch results carry per-statement row counts in meta.changes. A missing
// meta (or a different count than expected) means the version guard lost a
// race and the caller must answer 409 instead of pretending it wrote.
function batchChanges(result: unknown): number[] {
  if (!Array.isArray(result)) return [];
  return result.map((entry) => {
    const meta = entry && typeof entry === "object" ? (entry as { meta?: { changes?: unknown } }).meta : undefined;
    const changes = meta && typeof meta === "object" ? meta.changes : undefined;
    return typeof changes === "number" ? changes : -1;
  });
}

function assertBatchChanges(result: unknown, expected: number[], message: string): void {
  const changes = batchChanges(result);
  if (changes.length !== expected.length || changes.some((value, index) => value !== expected[index])) {
    throw new SoulError(409, message);
  }
}

function isUniqueViolation(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return /UNIQUE constraint failed/i.test(message);
}

// One less than the current minimum, so a newly written version sorts to
// the front without renumbering the rows already on the list. The label
// stays null: the panel shows the default name until someone renames it.
async function frontSortOrder(db: D1Database, soulId: string): Promise<number> {
  const row = await prepare(
    db,
    "SELECT MIN(sort_order) AS min_sort FROM soul_versions WHERE soul_id = ?",
    [soulId],
  ).first<{ min_sort: number | null }>();
  if (!row || row.min_sort == null) return 0;
  const min = Number(row.min_sort);
  if (!Number.isFinite(min)) return 0;
  return min - 1;
}

// New versions always take MAX(version)+1 so history numbers strictly
// increase even after rollbacks or manual history deletes.
async function nextVersionNumber(db: D1Database, soulId: string): Promise<number> {
  const row = await prepare(
    db,
    "SELECT MAX(version) AS max_version FROM soul_versions WHERE soul_id = ?",
    [soulId],
  ).first<{ max_version: number | null }>();
  const max = row && row.max_version != null ? Number(row.max_version) : 0;
  return (Number.isFinite(max) ? max : 0) + 1;
}

function versionStatement(
  db: D1Database,
  soulId: string,
  version: number,
  content: string,
  source: string,
  actor: string,
  now: number,
  sortOrder: number,
): D1PreparedStatement {
  return prepare(
    db,
    "INSERT INTO soul_versions (id, soul_id, version, content, source, actor, created_at, label, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)",
    [newId("sver_"), soulId, version, content, source, actor, now, sortOrder],
  );
}

// Guarded variant for live writes: the row is only inserted when the
// souls UPDATE in the same batch really advanced to this version.
function guardedVersionStatement(
  db: D1Database,
  soulId: string,
  version: number,
  content: string,
  source: string,
  actor: string,
  now: number,
  sortOrder: number,
): D1PreparedStatement {
  return prepare(
    db,
    "INSERT INTO soul_versions (id, soul_id, version, content, source, actor, created_at, label, sort_order) SELECT ?, ?, ?, ?, ?, ?, ?, NULL, ? WHERE EXISTS (SELECT 1 FROM souls WHERE id = ? AND version = ?)",
    [newId("sver_"), soulId, version, content, source, actor, now, sortOrder, soulId, version],
  );
}

async function insertVersion(
  db: D1Database,
  soulId: string,
  version: number,
  content: string,
  source: string,
  actor: string,
  now: number,
): Promise<void> {
  const sortOrder = await frontSortOrder(db, soulId);
  await versionStatement(db, soulId, version, content, source, actor, now, sortOrder).run();
}

function readAgentName(value: unknown): string {
  if (typeof value !== "string") throw new SoulError(400, "请填写 Agent 名");
  const name = value.trim();
  if (!name || name.length > MAX_NAME_CHARS) throw new SoulError(400, "Agent 名需要 1 到 80 个字符");
  return name;
}

function readContent(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new SoulError(400, "内容格式不正确");
  if (value.length > MAX_CONTENT_CHARS) throw new SoulError(400, "内容过长");
  return value;
}

// null clears the custom name and the panel falls back to the default.
function readLabel(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value !== "string") throw new SoulError(400, "名称格式不正确");
  const label = value.trim();
  if (!label) return null;
  if (label.length > MAX_LABEL_CHARS) throw new SoulError(400, "名称需要 1 到 80 个字符");
  return label;
}

function readExpectedVersion(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new SoulError(400, "expected_version 需要是版本号");
  }
  return value;
}

function readDirection(value: unknown): "up" | "down" {
  if (value === "up" || value === "down") return value;
  throw new SoulError(400, "请指定上移或下移");
}

export async function listSouls(db: D1Database): Promise<SoulRow[]> {
  const listed = await prepare(db, "SELECT * FROM souls ORDER BY updated_at DESC, id ASC").all<SoulRow>();
  return rowsOf(listed);
}

export async function getSoulById(db: D1Database, id: string): Promise<SoulRow | null> {
  return prepare(db, "SELECT * FROM souls WHERE id = ?", [id]).first<SoulRow>();
}

export async function getSoulByName(db: D1Database, agentName: string): Promise<SoulRow | null> {
  return prepare(db, "SELECT * FROM souls WHERE agent_name = ?", [agentName]).first<SoulRow>();
}

export async function listVersions(db: D1Database, soulId: string): Promise<SoulVersionRow[]> {
  const listed = await prepare(
    db,
    "SELECT * FROM soul_versions WHERE soul_id = ? ORDER BY sort_order ASC, version DESC",
    [soulId],
  ).all<SoulVersionRow>();
  return rowsOf(listed);
}

export async function getVersion(db: D1Database, soulId: string, version: number): Promise<SoulVersionRow | null> {
  return prepare(db, "SELECT * FROM soul_versions WHERE soul_id = ? AND version = ?", [soulId, version]).first<SoulVersionRow>();
}

// ---------------------------------------------------------------------------
// Writes. Every content write bumps souls.version and appends a history row.

export async function createSoul(
  db: D1Database,
  input: { agent_name?: unknown; content?: unknown },
  actor: string,
  source: string,
  now: number,
): Promise<SoulRow> {
  const agentName = readAgentName(input.agent_name);
  const content = readContent(input.content);
  const existing = await getSoulByName(db, agentName);
  if (existing) throw new SoulError(409, "这个 Agent 已经有 Soul，不能重复新建");
  const id = newId("soul_");
  try {
    const result = await db.batch([
      prepare(
        db,
        "INSERT INTO souls (id, agent_name, content, version, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)",
        [id, agentName, content, now, now],
      ),
      versionStatement(db, id, 1, content, source, actor, now, 0),
      auditStatement(db, { soulId: id, agentName, actor, action: "create", version: 1 }, now),
    ]);
    assertBatchChanges(result, [1, 1, 1], "Soul 写入冲突，请重新读取后再写");
  } catch (error) {
    if (isUniqueViolation(error)) throw new SoulError(409, "这个 Agent 已经有 Soul，不能重复新建");
    throw error;
  }
  const created = await getSoulById(db, id);
  if (!created) throw new SoulError(500, "创建后读取失败");
  return created;
}

export interface SoulWriteOptions {
  expectedVersion?: number | null;
  sections?: SoulSections;
}

// Shared by the panel PATCH and the MCP soul_update/soul_patch tools.
// Renaming alone does not bump the version; a content change always does
// and takes effect immediately.
export async function updateSoul(
  db: D1Database,
  id: string,
  input: { agent_name?: unknown; content?: unknown },
  actor: string,
  source: string,
  now: number,
  options: SoulWriteOptions = {},
): Promise<SoulRow> {
  const row = await getSoulById(db, id);
  if (!row) throw new SoulError(404, "Soul 不存在");
  if (options.expectedVersion != null && options.expectedVersion !== row.version) {
    throw new SoulError(409, `Soul 版本已变化（当前版本 v${row.version}），请先读取最新版本再重试`);
  }
  let agentName = row.agent_name;
  if (input.agent_name !== undefined) {
    agentName = readAgentName(input.agent_name);
    if (agentName !== row.agent_name) {
      const clash = await getSoulByName(db, agentName);
      if (clash && clash.id !== id) throw new SoulError(409, "这个 Agent 名已经被占用");
    }
  }
  const hasContent = input.content !== undefined;
  const content = hasContent ? readContent(input.content) : row.content;
  if (hasContent && content !== row.content) {
    const version = await nextVersionNumber(db, id);
    const sortOrder = await frontSortOrder(db, id);
    let result: unknown;
    try {
      result = await db.batch([
        prepare(db, "UPDATE souls SET agent_name = ?, content = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?", [
          agentName,
          content,
          version,
          now,
          id,
          row.version,
        ]),
        guardedVersionStatement(db, id, version, content, source, actor, now, sortOrder),
        auditGuardedStatement(db, { soulId: id, agentName, actor, action: "update", version }, now),
      ]);
    } catch (error) {
      if (isUniqueViolation(error)) throw new SoulError(409, "这个版本号刚被其他写入占用，请重试");
      throw error;
    }
    assertBatchChanges(result, [1, 1, 1], "Soul 当前版本已被其他写入更新，请刷新后重试");
    if (options.sections) {
      await replaceSoulSections(db, id, options.sections, now);
    } else {
      // 整篇覆盖全文：旧分段不再与全文对应，立即清掉，回到未分段状态，
      // 直到下一次 soul_patch 重新分段。
      await clearSoulSections(db, id);
    }
  } else if (agentName !== row.agent_name) {
    await prepare(db, "UPDATE souls SET agent_name = ?, updated_at = ? WHERE id = ?", [agentName, now, id]).run();
  }
  const updated = await getSoulById(db, id);
  if (!updated) throw new SoulError(500, "保存后读取失败");
  return updated;
}

// MCP soul_update addresses a soul by agent name and creates it on first
// write (directly live at version 1). Every write takes effect immediately;
// expected_version turns a stale write into a 409 instead of silently
// overwriting whatever the agent has not seen.
export async function upsertSoulByName(
  db: D1Database,
  agentNameRaw: unknown,
  contentRaw: unknown,
  expectedVersionRaw: unknown,
  actor: string,
  source: string,
  now: number,
): Promise<SoulRow> {
  const agentName = readAgentName(agentNameRaw);
  const expectedVersion = readExpectedVersion(expectedVersionRaw);
  const existing = await getSoulByName(db, agentName);
  if (!existing) {
    const current = 0;
    if (expectedVersion !== null && expectedVersion !== current) {
      throw new SoulError(409, `Soul 版本已变化（当前版本 v${current}），请先读取最新版本再重试`);
    }
    return createSoul(db, { agent_name: agentName, content: contentRaw }, actor, source, now);
  }
  return updateSoul(
    db,
    existing.id,
    { content: contentRaw },
    actor,
    source,
    now,
    { expectedVersion },
  );
}

// MCP soul_patch: change one section without resubmitting the whole
// document. The composed full text and soul_sections take effect immediately.
// On an unsectioned soul the current full text is treated as learned_context,
// so a first patch never destroys existing prose (the cap only applies to the
// patched section's new text).
export async function patchSoulByName(
  db: D1Database,
  agentNameRaw: unknown,
  sectionRaw: unknown,
  contentRaw: unknown,
  expectedVersionRaw: unknown,
  actor: string,
  source: string,
  now: number,
): Promise<SoulRow & { sections: SoulSections | null }> {
  const agentName = readAgentName(agentNameRaw);
  if (typeof sectionRaw !== "string" || !isSoulSectionName(sectionRaw.trim())) {
    throw new SoulError(400, "section 只能是 persona、rules、tools、learned_context");
  }
  const section = sectionRaw.trim() as SoulSectionName;
  const content = readContent(contentRaw);
  const limit = SOUL_SECTION_LIMITS[section];
  if (content.length > limit) {
    throw new SoulError(400, `section「${section}」超出上限 ${content.length - limit} 字（当前 ${content.length} 字，上限 ${limit} 字）`);
  }
  const expectedVersion = readExpectedVersion(expectedVersionRaw);
  const existing = await getSoulByName(db, agentName);
  if (!existing) {
    if (expectedVersion !== null && expectedVersion !== 0) {
      throw new SoulError(409, "Soul 版本已变化（当前版本 v0），请先读取最新版本再重试");
    }
    const sections: SoulSections = { [section]: content };
    const created = await createSoul(db, { agent_name: agentName, content: composeSoulSections(sections) }, actor, source, now);
    await replaceSoulSections(db, created.id, sections, now);
    return Object.assign(created, { sections });
  }
  const stored = await getSoulSections(db, existing.id);
  const base: SoulSections = stored ? { ...stored } : existing.content ? { learned_context: existing.content } : {};
  const next: SoulSections = { ...base, [section]: content };
  const composed = composeSoulSections(next);
  if (composed === existing.content) {
    if (expectedVersion !== null && expectedVersion !== existing.version) {
      throw new SoulError(409, `Soul 版本已变化（当前版本 v${existing.version}），请先读取最新版本再重试`);
    }
    if (!stored) {
      await replaceSoulSections(db, existing.id, next, now);
      return Object.assign(existing, { sections: next });
    }
    return Object.assign(existing, { sections: stored });
  }
  const updated = await updateSoul(db, existing.id, { content: composed }, actor, source, now, { expectedVersion, sections: next });
  return Object.assign(updated, { sections: next });
}

export async function rollbackSoul(
  db: D1Database,
  id: string,
  targetVersion: unknown,
  actor: string,
  now: number,
): Promise<SoulRow> {
  const row = await getSoulById(db, id);
  if (!row) throw new SoulError(404, "Soul 不存在");
  if (typeof targetVersion !== "number" || !Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new SoulError(400, "请提供要回滚到的版本号");
  }
  const target = await getVersion(db, id, targetVersion);
  if (!target) throw new SoulError(404, "这个版本不存在");
  const version = await nextVersionNumber(db, id);
  const sortOrder = await frontSortOrder(db, id);
  let result: unknown;
  try {
    result = await db.batch([
      prepare(db, "UPDATE souls SET content = ?, version = ?, updated_at = ? WHERE id = ? AND version = ?", [
        target.content,
        version,
        now,
        id,
        row.version,
      ]),
      guardedVersionStatement(db, id, version, target.content, "rollback", actor, now, sortOrder),
      auditGuardedStatement(db, { soulId: id, agentName: row.agent_name, actor, action: "rollback", version }, now),
    ]);
  } catch (error) {
    if (isUniqueViolation(error)) throw new SoulError(409, "这个版本号刚被其他写入占用，请重试");
    throw error;
  }
  assertBatchChanges(result, [1, 1, 1], "Soul 当前版本已被其他写入更新，请刷新后重试");
  // 回滚把全文换成历史版本，分段与全文不再对应，一并清掉。
  await clearSoulSections(db, id);
  const updated = await getSoulById(db, id);
  if (!updated) throw new SoulError(500, "回滚后读取失败");
  return updated;
}

// Rename and in-place content edit. Neither bumps souls.version nor inserts
// a history row. Editing the live version also writes souls.content, so the
// entry and its current history row stay one copy of the same text.
export async function updateSoulVersion(
  db: D1Database,
  soulId: string,
  version: number,
  input: { label?: unknown; content?: unknown },
  now: number,
): Promise<{ soul: SoulRow; version: SoulVersionRow; contentChanged: boolean }> {
  const soul = await getSoulById(db, soulId);
  if (!soul) throw new SoulError(404, "Soul 不存在");
  const row = await getVersion(db, soulId, version);
  if (!row) throw new SoulError(404, "这个版本不存在");
  const hasLabel = input.label !== undefined;
  const hasContent = input.content !== undefined;
  if (!hasLabel && !hasContent) throw new SoulError(400, "没有要保存的内容");

  const label = hasLabel ? readLabel(input.label) : row.label ?? null;
  const content = hasContent ? readContent(input.content) : row.content;
  const labelChanged = hasLabel && label !== (row.label ?? null);
  const contentChanged = hasContent && content !== row.content;
  if (labelChanged || contentChanged) {
    const statements = [
      prepare(db, "UPDATE soul_versions SET label = ?, content = ? WHERE soul_id = ? AND version = ?", [
        label,
        content,
        soulId,
        version,
      ]),
    ];
    if (contentChanged && version === soul.version) {
      statements.push(
        prepare(db, "UPDATE souls SET content = ?, updated_at = ? WHERE id = ? AND version = ?", [
          content,
          now,
          soulId,
          version,
        ]),
      );
    }
    await db.batch(statements);
  }
  if (contentChanged && version === soul.version) {
    // 就地改了生效全文，分段与全文不再对应，清掉分段。
    await clearSoulSections(db, soulId);
  }
  const updatedSoul = await getSoulById(db, soulId);
  const updatedVersion = await getVersion(db, soulId, version);
  if (!updatedSoul || !updatedVersion) throw new SoulError(500, "保存后读取失败");
  return { soul: updatedSoul, version: updatedVersion, contentChanged };
}

export async function deleteSoulVersion(
  db: D1Database,
  soulId: string,
  version: number,
): Promise<{ agentName: string; version: number }> {
  const soul = await getSoulById(db, soulId);
  if (!soul) throw new SoulError(404, "Soul 不存在");
  const row = await getVersion(db, soulId, version);
  if (!row) throw new SoulError(404, "这个版本不存在");
  const versions = await listVersions(db, soulId);
  if (versions.length <= 1) throw new SoulError(400, "至少保留一个版本");
  if (version === soul.version) {
    throw new SoulError(400, "当前生效版本不能删除，请先回滚到其他版本再删");
  }
  await prepare(db, "DELETE FROM soul_versions WHERE soul_id = ? AND version = ?", [soulId, version]).run();
  return { agentName: soul.agent_name, version };
}

// Swaps with the neighbour in display order, then rewrites sort_order as
// 0..n-1. The live version number and souls.version are left alone.
export async function moveSoulVersion(
  db: D1Database,
  soulId: string,
  version: number,
  directionRaw: unknown,
): Promise<{ versions: SoulVersionRow[]; currentVersion: number }> {
  const soul = await getSoulById(db, soulId);
  if (!soul) throw new SoulError(404, "Soul 不存在");
  const direction = readDirection(directionRaw);
  const versions = await listVersions(db, soulId);
  const index = versions.findIndex((entry) => entry.version === version);
  if (index < 0) throw new SoulError(404, "这个版本不存在");
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= versions.length) {
    return { versions, currentVersion: soul.version };
  }
  const next = versions.slice();
  const current = next[index];
  const neighbor = next[target];
  if (!current || !neighbor) return { versions, currentVersion: soul.version };
  next[index] = neighbor;
  next[target] = current;
  await db.batch(
    next.map((entry, order) =>
      prepare(db, "UPDATE soul_versions SET sort_order = ? WHERE soul_id = ? AND version = ?", [
        order,
        soulId,
        entry.version,
      ]),
    ),
  );
  const listed = await listVersions(db, soulId);
  return { versions: listed, currentVersion: soul.version };
}

export async function deleteSoul(db: D1Database, id: string, actor: string, now: number): Promise<void> {
  const row = await getSoulById(db, id);
  if (!row) throw new SoulError(404, "Soul 不存在");
  await prepare(db, "DELETE FROM soul_versions WHERE soul_id = ?", [id]).run();
  await prepare(db, "DELETE FROM soul_sections WHERE soul_id = ?", [id]).run();
  await prepare(db, "DELETE FROM souls WHERE id = ?", [id]).run();
  await audit(db, { soulId: id, agentName: row.agent_name, actor, action: "delete", version: row.version }, now);
}

// MCP reads are audited like registry config fetches: knowing which agent
// pulled which persona, and when, is the point of the audit trail.
export async function recordSoulRead(db: D1Database, row: SoulRow, actor: string, version: number, now: number): Promise<void> {
  await audit(db, { soulId: row.id, agentName: row.agent_name, actor, action: "read", version }, now);
}

// ---------------------------------------------------------------------------
// soul_diff 与带分段/核心记忆的完整视图。

export interface SoulDiff {
  agent_name: string;
  from_version: number;
  to_version: number;
  added_lines: string[];
  removed_lines: string[];
  unchanged_lines: number;
}

// 行级 diff（简单版）：掐掉公共前缀与公共后缀行，中间整段算增删，不做
// LCS，大文档也保持线性时间。只回增删行，不回显两份全文。缺省对比当前
// 版本与上一个历史版本。
export async function diffSoulVersions(
  db: D1Database,
  agentNameRaw: unknown,
  fromVersionRaw: unknown,
  toVersionRaw: unknown,
): Promise<SoulDiff> {
  const agentName = readAgentName(agentNameRaw);
  const soul = await getSoulByName(db, agentName);
  if (!soul) throw new SoulError(404, "这个 Agent 还没有 Soul");
  const readVersionArg = (value: unknown): number | null => {
    if (value == null) return null;
    if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
      throw new SoulError(400, "版本号格式不正确");
    }
    return value;
  };
  const toVersion = readVersionArg(toVersionRaw) ?? soul.version;
  let fromVersion = readVersionArg(fromVersionRaw);
  if (fromVersion === null) {
    const prev = await prepare(
      db,
      "SELECT version FROM soul_versions WHERE soul_id = ? AND version < ? ORDER BY version DESC LIMIT 1",
      [soul.id, toVersion],
    ).first<{ version: number }>();
    fromVersion = prev ? Number(prev.version) : toVersion;
  }
  const fromRow = await getVersion(db, soul.id, fromVersion);
  const toRow = await getVersion(db, soul.id, toVersion);
  if (!fromRow || !toRow) throw new SoulError(404, "这个版本不存在");
  const fromLines = fromRow.content.split("\n");
  const toLines = toRow.content.split("\n");
  let head = 0;
  while (head < fromLines.length && head < toLines.length && fromLines[head] === toLines[head]) head++;
  let tail = 0;
  while (
    tail < fromLines.length - head &&
    tail < toLines.length - head &&
    fromLines[fromLines.length - 1 - tail] === toLines[toLines.length - 1 - tail]
  ) {
    tail++;
  }
  return {
    agent_name: soul.agent_name,
    from_version: fromVersion,
    to_version: toVersion,
    added_lines: toLines.slice(head, toLines.length - tail),
    removed_lines: fromLines.slice(head, fromLines.length - tail),
    unchanged_lines: head + tail,
  };
}

// soul_get 的完整视图：全文 + 分段（未分段为 null）+ 常驻核心记忆。
// MCP 与面板共用这一个函数，两边口径一致。
export async function soulFullView(db: D1Database, row: SoulRow, now: number): Promise<Record<string, unknown>> {
  const [sections, coreMemories] = await Promise.all([
    getSoulSections(db, row.id),
    listCoreMemories(db, row.agent_name, now),
  ]);
  return { ...soulDetail(row), sections, core_memories: coreMemories };
}
