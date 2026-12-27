// 只读聚合订阅 feed（P0-C）：仅通过高熵可撤销令牌访问；令牌哈希存储，
// 明文只在创建响应出现一次；日志脱敏（任何接口与日志都不含令牌）。
// 默认只输出创建时明确勾选的集合；支持仅忙闲（busy）与隐藏备注
//（no_notes）两种降级模式。事件输出主事件 + RRULE（订阅端自行展开），
// 例外行一并输出，与旧 /cal/:token.ics 同一口径。

import { sha256Hex, randomToken } from "../auth";
import type { D1Database } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import type { AgendaEventRow, AgendaTodoRow } from "./types";
import { AgendaError } from "./types";

export type FeedMode = "full" | "busy" | "no_notes";

export interface AgendaFeedRow {
  id: string;
  label: string;
  token_hash: string;
  mode: string;
  collections_json: string;
  include_todos: number;
  revoked_at: number | null;
  last_used_at: number | null;
  created_at: number;
  updated_at: number;
}

const FEED_WINDOW_PAST_MS = 366 * 24 * 60 * 60 * 1000;
const FEED_WINDOW_FUTURE_MS = 548 * 24 * 60 * 60 * 1000;
export const FEED_LABEL_MAX = 128;

export interface FeedPublicView {
  id: string;
  label: string;
  mode: FeedMode;
  collections: string[];
  include_todos: boolean;
  revoked: boolean;
  last_used_at: number | null;
  created_at: number;
}

export function feedPublic(row: AgendaFeedRow): FeedPublicView {
  let collections: string[] = [];
  try {
    const parsed = JSON.parse(row.collections_json || "[]") as unknown;
    if (Array.isArray(parsed)) collections = parsed.filter((id): id is string => typeof id === "string");
  } catch {
    collections = [];
  }
  return {
    id: row.id,
    label: row.label,
    mode: (row.mode as FeedMode) ?? "full",
    collections,
    include_todos: row.include_todos === 1,
    revoked: row.revoked_at != null,
    last_used_at: row.last_used_at,
    created_at: row.created_at,
  };
}

export async function listFeeds(db: D1Database): Promise<FeedPublicView[]> {
  const rows = rowsOf(await prepare(db, "SELECT * FROM agenda_feeds ORDER BY created_at DESC").all<AgendaFeedRow>());
  return rows.map(feedPublic);
}

export async function createFeed(
  db: D1Database,
  input: { label?: unknown; mode?: unknown; collections?: unknown; include_todos?: unknown },
  now: number,
): Promise<{ view: FeedPublicView; token: string }> {
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || label.length > FEED_LABEL_MAX) throw new AgendaError(400, "parse", "请填写 1 到 128 字的名称");
  const mode: FeedMode = input.mode === "busy" || input.mode === "no_notes" ? input.mode : "full";
  let collections: string[] = [];
  if (Array.isArray(input.collections)) {
    collections = input.collections.filter((id): id is string => typeof id === "string" && id.length > 0);
  }
  if (!collections.length) throw new AgendaError(400, "parse", "请至少选择一个日历或清单");
  // 勾选的集合必须真实存在（默认只选择明确授权的集合）。
  const known = rowsOf(
    await prepare(db, "SELECT id FROM agenda_collections WHERE id IN (SELECT value FROM json_each(?))", [JSON.stringify(collections)]).all<{ id: string }>(),
  );
  if (known.length !== collections.length) throw new AgendaError(400, "parse", "集合不存在");
  const includeTodos = input.include_todos === false ? 0 : 1;
  const token = randomToken();
  const id = newId("agfd_");
  await prepare(
    db,
    `INSERT INTO agenda_feeds (id, label, token_hash, mode, collections_json, include_todos, revoked_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
    [id, label, await sha256Hex(token), mode, JSON.stringify(collections), includeTodos, now, now],
  ).run();
  const row = await prepare(db, "SELECT * FROM agenda_feeds WHERE id = ?", [id]).first<AgendaFeedRow>();
  if (!row) throw new AgendaError(500, "unknown", "创建订阅失败");
  return { view: feedPublic(row), token };
}

export async function revokeFeed(db: D1Database, id: string, now: number): Promise<boolean> {
  const row = await prepare(db, "SELECT id, revoked_at FROM agenda_feeds WHERE id = ?", [id]).first<{ id: string; revoked_at: number | null }>();
  if (!row) return false;
  await prepare(db, "UPDATE agenda_feeds SET revoked_at = COALESCE(revoked_at, ?), updated_at = ? WHERE id = ?", [now, now, id]).run();
  return true;
}

// 令牌解析：按哈希查行，吊销即失效；last_used_at 限频更新。
export async function resolveFeed(db: D1Database, token: string, now: number): Promise<AgendaFeedRow | null> {
  if (!token || token.length > 256) return null;
  const row = await prepare(db, "SELECT * FROM agenda_feeds WHERE token_hash = ?", [await sha256Hex(token)]).first<AgendaFeedRow>();
  if (!row || row.revoked_at != null) return null;
  if (row.last_used_at == null || now - row.last_used_at >= 60_000) {
    await prepare(db, "UPDATE agenda_feeds SET last_used_at = ? WHERE id = ?", [now, row.id]).run();
  }
  return row;
}

function feedCollections(row: AgendaFeedRow): string[] {
  try {
    const parsed = JSON.parse(row.collections_json || "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
}

export interface FeedData {
  events: AgendaEventRow[];
  todos: AgendaTodoRow[];
}

export async function feedData(db: D1Database, row: AgendaFeedRow, now: number): Promise<FeedData> {
  const collections = feedCollections(row);
  if (!collections.length) return { events: [], todos: [] };
  const marks = "SELECT value FROM json_each(?)";
  const fromMs = now - FEED_WINDOW_PAST_MS;
  const toMs = now + FEED_WINDOW_FUTURE_MS;
  // 主事件（含重复规则）+ 例外行都输出；订阅端自行展开重复。
  const events = rowsOf(
    await prepare(
      db,
      `SELECT * FROM agenda_events WHERE deleted_at IS NULL AND status != 'cancelled' AND collection_id IN (SELECT c.id FROM agenda_collections c JOIN agenda_accounts a ON c.account_id = a.id WHERE c.enabled = 1 AND a.enabled = 1) AND collection_id IN (${marks})
       AND (recurrence_of IS NOT NULL OR starts_at <= ?) AND (ends_at >= ? OR rrule IS NOT NULL)`,
      [JSON.stringify(collections), toMs, fromMs],
    ).all<AgendaEventRow>(),
  );
  const todoCollections = row.include_todos === 1 ? collections : [];
  let todos: AgendaTodoRow[] = [];
  if (todoCollections.length) {
    const todoMarks = marks;
    todos = rowsOf(
      await prepare(
        db,
        `SELECT * FROM agenda_todos WHERE deleted_at IS NULL AND collection_id IN (SELECT c.id FROM agenda_collections c JOIN agenda_accounts a ON c.account_id = a.id WHERE c.enabled = 1 AND a.enabled = 1) AND collection_id IN (${todoMarks}) AND status = 'needs_action'`,
        [JSON.stringify(todoCollections)],
      ).all<AgendaTodoRow>(),
    );
  }
  return { events, todos };
}

// ---- ICS 输出 ----------------------------------------------------------------

function icsEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function icsFold(line: string): string {
  // RFC 5545 75 八进制折叠；长行按 74 字节折。
  const out: string[] = [];
  let remaining = line;
  while (remaining.length > 74) {
    out.push(remaining.slice(0, 74));
    remaining = " " + remaining.slice(74);
  }
  out.push(remaining);
  return out.join("\r\n");
}

function icsStamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function icsDateOf(dateStr: string | null, ms: number | null, allDay: boolean): string {
  if (allDay && dateStr) return dateStr.replace(/-/g, "");
  return icsStamp(ms ?? 0);
}

export function buildAgendaIcs(row: AgendaFeedRow, data: FeedData, now: number): string {
  const busy = row.mode === "busy";
  const hideNotes = busy || row.mode === "no_notes";
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OpenMos//Agenda//ZH",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${icsEscape(row.label)}`,
  ];
  for (const event of data.events) {
    const allDay = event.all_day === 1;
    lines.push("BEGIN:VEVENT");
    lines.push(`UID:${icsEscape(event.remote_key + "@openmos-agenda")}`);
    if (event.recurrence_id != null) lines.push(`RECURRENCE-ID:${icsStamp(event.recurrence_id)}`);
    lines.push(`DTSTAMP:${icsStamp(event.remote_updated_at ?? event.updated_at ?? now)}`);
    lines.push(`DTSTART${allDay ? ";VALUE=DATE" : ""}:${icsDateOf(event.start_date, event.starts_at, allDay)}`);
    if (event.recurrence_of == null) {
      lines.push(`DTEND${allDay ? ";VALUE=DATE" : ""}:${icsDateOf(event.end_date, event.ends_at, allDay)}`);
    }
    lines.push(`SUMMARY:${icsEscape(busy ? "忙碌" : event.title)}`);
    if (!hideNotes && event.description) lines.push(icsFold(`DESCRIPTION:${icsEscape(event.description)}`));
    if (!busy && event.location) lines.push(`LOCATION:${icsEscape(event.location)}`);
    if (event.rrule) lines.push(`RRULE:${event.rrule.replace(/[\r\n]/g, "")}`);
    if (event.status === "tentative") lines.push("STATUS:TENTATIVE");
    lines.push("TRANSP:OPAQUE");
    lines.push("END:VEVENT");
  }
  for (const todo of data.todos) {
    lines.push("BEGIN:VTODO");
    lines.push(`UID:${icsEscape(todo.remote_id + "@openmos-agenda")}`);
    lines.push(`DTSTAMP:${icsStamp(todo.remote_updated_at ?? todo.updated_at ?? now)}`);
    if (todo.due_at != null) lines.push(`DUE:${icsStamp(todo.due_at)}`);
    else if (todo.due_date) lines.push(`DUE;VALUE=DATE:${todo.due_date.replace(/-/g, "")}`);
    lines.push(`SUMMARY:${icsEscape(busy ? "待办" : todo.title)}`);
    if (!hideNotes && todo.note) lines.push(icsFold(`DESCRIPTION:${icsEscape(todo.note)}`));
    lines.push("END:VTODO");
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}
