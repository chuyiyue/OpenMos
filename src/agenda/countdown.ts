// 倒数日（P0-C）：任意同步事件或有截止日期的待办可标记为重要日期。
// 倒数按用户显示时区的「自然日差」计算——先把两端时间换算成该时区的
// 日历日期（y/m/d），再比较日历日，不直接用毫秒差除 86400000（夏令时
// 边界会差一天）。源事件改期后倒数自动跟随（指向缓存行）；取消/删除时
// 标记失效并停止提醒（提醒侧重算见 reminders.ts）。
// 第一阶段不提供独立创建倒数日的入口：置顶都指向已同步的事项。

import type { D1Database } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import { expandMaster, utcToLocalParts, type EventRow, type Instance } from "../calendar";
import type { AgendaEventRow, AgendaTodoRow } from "./types";
import { AgendaError } from "./types";
import { getAgendaItem, listEventInstances, isoDateOfMs, type AgendaItemView } from "./items";
import { loadAgendaSettings, type AgendaSettings } from "./settings";

export type CountdownState = "upcoming" | "today" | "elapsed" | "none" | "invalid";

export interface CountdownView {
  pin_id: string;
  pinned_at: number;
  item_kind: "event" | "todo";
  item_id: string;
  label: string;
  countdown_mode: "countdown" | "elapsed" | "none";
  days: number | null;
  state: CountdownState;
  next_at: number | null;
  invalid_reason: "deleted" | "cancelled" | "missing" | null;
  item: AgendaItemView | null;
  source_summary: string | null;
}

interface AgendaPinRow {
  id: string;
  item_kind: "event" | "todo";
  item_id: string;
  display_label: string | null;
  countdown_mode: "countdown" | "elapsed" | "none";
  pinned_at: number;
  created_at: number;
}

// 自然日差：b 相对 a 的天数（b 在未来为正）。两步换算都在目标时区取
// 日历日期，再以 UTC 日历日相减——跨夏令时的两天间隔也是整数 2 天。
export function calendarDaysBetween(aMs: number, bMs: number, tzid: string): number {
  const a = utcToLocalParts(aMs, tzid);
  const b = utcToLocalParts(bMs, tzid);
  const dayA = Date.UTC(a.y, a.mo - 1, a.d);
  const dayB = Date.UTC(b.y, b.mo - 1, b.d);
  return Math.round((dayB - dayA) / 86400000);
}

// 日期字符串（YYYY-MM-DD）与时间戳的自然日差：日期串直接拆日历日。
export function calendarDaysBetweenDate(aMs: number, dateStr: string, tzid: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const a = utcToLocalParts(aMs, tzid);
  const dayA = Date.UTC(a.y, a.mo - 1, a.d);
  const dayB = Date.parse(dateStr + "T00:00:00Z");
  if (!Number.isFinite(dayB) || new Date(dayB).toISOString().slice(0, 10) !== dateStr) return null;
  return Math.round((dayB - dayA) / 86400000);
}

// ---- 置顶 CRUD ---------------------------------------------------------------

export async function createPin(
  db: D1Database,
  input: { item_kind: unknown; item_id: unknown; display_label?: unknown; countdown_mode?: unknown },
  now: number,
): Promise<AgendaPinRow> {
  const kind = input.item_kind === "event" || input.item_kind === "todo" ? (input.item_kind as "event" | "todo") : null;
  const rawId = typeof input.item_id === "string" ? input.item_id.trim() : "";
  const itemId = kind === "event" ? rawId.split("#")[0] : rawId;
  if (!kind || !itemId) throw new AgendaError(400, "parse", "请提供事项类型与 id");
  const mode =
    input.countdown_mode === "elapsed" || input.countdown_mode === "none" ? input.countdown_mode : "countdown";
  const label = typeof input.display_label === "string" ? input.display_label.trim().slice(0, 128) : null;
  // 只允许置顶已同步的事项（不提供独立创建倒数日入口）。
  const exists = await getAgendaItem(db, kind, itemId, null, now, null);
  if (!exists) throw new AgendaError(404, "parse", "事项不存在或已删除");
  const id = newId("agpn_");
  await prepare(
    db,
    `INSERT INTO agenda_pins (id, item_kind, item_id, display_label, countdown_mode, pinned_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(item_kind, item_id) DO UPDATE SET display_label = excluded.display_label, countdown_mode = excluded.countdown_mode, pinned_at = excluded.pinned_at`,
    [id, kind, itemId, label, mode, now, now],
  ).run();
  const row = await prepare(db, "SELECT * FROM agenda_pins WHERE item_kind = ? AND item_id = ?", [kind, itemId]).first<AgendaPinRow>();
  if (!row) throw new AgendaError(500, "unknown", "置顶失败");
  return row;
}

export async function deletePin(db: D1Database, id: string): Promise<boolean> {
  const row = await prepare(db, "SELECT id FROM agenda_pins WHERE id = ?", [id]).first<{ id: string }>();
  if (!row) return false;
  await prepare(db, "DELETE FROM agenda_pins WHERE id = ?", [id]).run();
  return true;
}

export async function listPins(db: D1Database): Promise<AgendaPinRow[]> {
  return rowsOf(await prepare(db, "SELECT * FROM agenda_pins ORDER BY pinned_at DESC").all<AgendaPinRow>());
}

// ---- 倒数计算 ----------------------------------------------------------------

function instanceAtOrAfter(row: AgendaEventRow, afterMs: number): Instance | null {
  const legacy = toLegacy(row);
  const instances = expandMaster(legacy, afterMs - 24 * 60 * 60 * 1000, afterMs + 366 * 24 * 60 * 60 * 1000, new Set());
  if (!instances.length) return null;
  const next = instances.find((instance) => instance.startMs >= afterMs);
  return next ?? instances[instances.length - 1]!;
}

function toLegacy(row: AgendaEventRow): EventRow {
  let exdates: number[] = [];
  let rdates: number[] = [];
  try {
    const parsed = row.extras_json ? (JSON.parse(row.extras_json) as { exdates?: unknown; rdates?: unknown }) : {};
    if (Array.isArray(parsed.exdates)) exdates = parsed.exdates.filter((v): v is number => typeof v === "number");
    if (Array.isArray(parsed.rdates)) rdates = parsed.rdates.filter((v): v is number => typeof v === "number");
  } catch {
    // extras 损坏按无例外处理。
  }
  return {
    id: row.id,
    calendar_id: row.collection_id,
    uid: row.uid,
    title: row.title,
    description: row.description,
    location: row.location,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    tzid: row.tzid,
    all_day: row.all_day,
    rrule: row.rrule,
    exdates: JSON.stringify(exdates),
    rdates: JSON.stringify(rdates),
    recurrence_of: row.recurrence_of,
    recurrence_id: row.recurrence_id,
    status: row.status,
    etag: 0,
    source: "agenda",
  } as unknown as EventRow;
}

function countdownOfPin(
  pin: AgendaPinRow,
  anchorMs: number | null,
  anchorDateStr: string | null,
  nowMs: number,
  tzid: string,
  invalidReason: CountdownView["invalid_reason"],
): Pick<CountdownView, "days" | "state"> {
  if (invalidReason) return { days: null, state: "invalid" };
  if (anchorMs == null && anchorDateStr == null) return { days: null, state: "none" };
  const days = anchorDateStr != null
    ? calendarDaysBetweenDate(nowMs, anchorDateStr, tzid)
    : calendarDaysBetween(nowMs, anchorMs!, tzid);
  if (days == null) return { days: null, state: "none" };
  if (days === 0) return { days: 0, state: "today" };
  if (days < 0) return { days, state: "elapsed" };
  return { days, state: "upcoming" };
}

// 列出倒数日：置顶事项 + 倒数信息 + 失效标记。collectionIds 供 MCP 做
// 服务端过滤（面板传 null）。
export async function listCountdowns(
  db: D1Database,
  options: { now: number; tzid?: string | null; collectionIds?: string[] | null },
): Promise<CountdownView[]> {
  const settings: AgendaSettings = await loadAgendaSettings(db);
  const tzid = options.tzid && options.tzid.trim() ? options.tzid.trim() : settings.display_timezone;
  const pins = await listPins(db);
  const out: CountdownView[] = [];
  for (const pin of pins) {
    const view = await countdownForPin(db, pin, options.now, tzid, options.collectionIds ?? null);
    out.push(view);
  }
  // 置顶优先，其余按倒数天数升序（失效排最后）。
  out.sort((a, b) => {
    const rank = (view: CountdownView) => (view.state === "invalid" ? 3 : Math.abs(view.days ?? 9999));
    return rank(a) - rank(b) || a.pinned_at - b.pinned_at;
  });
  return out;
}

async function countdownForPin(
  db: D1Database,
  pin: AgendaPinRow,
  now: number,
  tzid: string,
  collectionIds: string[] | null,
): Promise<CountdownView> {
  const base: CountdownView = {
    pin_id: pin.id,
    pinned_at: pin.pinned_at,
    item_kind: pin.item_kind,
    item_id: pin.item_id,
    label: pin.display_label ?? "",
    countdown_mode: pin.countdown_mode,
    days: null,
    state: "none",
    next_at: null,
    invalid_reason: null,
    item: null,
    source_summary: null,
  };
  if (pin.item_kind === "todo") {
    const row = await prepare(db, "SELECT * FROM agenda_todos WHERE id = ? AND deleted_at IS NULL", [pin.item_id]).first<AgendaTodoRow>();
    if (!row) return { ...base, state: "invalid", invalid_reason: "deleted" };
    if (collectionIds && !collectionIds.includes(row.collection_id)) return { ...base, state: "invalid", invalid_reason: "missing" };
    if (row.status === "cancelled") return { ...base, state: "invalid", invalid_reason: "cancelled" };
    const item = await getAgendaItem(db, "todo", pin.item_id, null, now, null);
    const days = countdownOfPin(pin, row.due_at, row.due_date, now, tzid, null);
    return {
      ...base,
      days: row.due_at == null && row.due_date == null ? null : days.days,
      state: row.due_at == null && row.due_date == null ? "none" : days.state,
      next_at: row.due_at,
      item,
      source_summary: item ? `${item.source.account_label} / ${item.source.collection_name}` : null,
    };
  }
  const row = await prepare(db, "SELECT * FROM agenda_events WHERE id = ? AND deleted_at IS NULL", [pin.item_id]).first<AgendaEventRow>();
  if (!row) return { ...base, state: "invalid", invalid_reason: "deleted" };
  if (collectionIds && !collectionIds.includes(row.collection_id)) return { ...base, state: "invalid", invalid_reason: "missing" };
  if (row.status === "cancelled") return { ...base, state: "invalid", invalid_reason: "cancelled" };
  // 重复事件取「下一次发生」：没有未来发生时取最后一次（已过去口径）。
  let anchorMs: number | null = row.starts_at;
  if (row.rrule) {
    const next = instanceAtOrAfter(row, now - 24 * 60 * 60 * 1000);
    if (next) anchorMs = next.startMs;
  } else if (row.recurrence_of != null) {
    anchorMs = row.starts_at;
  }
  const item = await getAgendaItem(db, "event", pin.item_id, null, now, null);
  const days = countdownOfPin(pin, row.all_day === 1 ? null : anchorMs, row.start_date, now, tzid, null);
  const hasDate = anchorMs != null || row.start_date != null;
  return {
    ...base,
    days: hasDate ? days.days : null,
    state: hasDate ? days.state : "none",
    next_at: anchorMs,
    item,
    source_summary: item ? `${item.source.account_label} / ${item.source.collection_name}` : null,
  };
}

// 概览用：今天开始之后的近期事件实例（供倒数页外的时间线展示）。
export { isoDateOfMs, listEventInstances };
