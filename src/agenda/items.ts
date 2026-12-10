// 聚合只读查询层（P0-C）：事件实例展开、待办筛选、详情、来源状态。
// 面板 API 与 MCP 工具共用这一层，保证「所有查询执行服务端权限过滤」
// 只有一个实现点。重复事件展开复用 src/calendar.ts 的 parseRRule/
// expandMaster（把 agenda 行垫成旧表行形状，语义同旧日历）。

import type { D1Database } from "../env";
import { prepare } from "../registry";
import { rowsOf } from "../util";
import {
  expandMaster,
  utcToLocalParts,
  localToUtc,
  type EventRow,
  type Instance,
} from "../calendar";
import type {
  AgendaAccountRow,
  AgendaCollectionRow,
  AgendaEventRow,
  AgendaSyncStateRow,
  AgendaTodoRow,
  AgendaSourceStatus,
} from "./types";
import { AgendaError } from "./types";

// 缓存新鲜度口径：超过该时长没有成功同步即「缓存过期」。取 48 小时
//（远大于正常 1–6 小时的同步节奏，避免一次退避就误标）。
export const AGENDA_CACHE_STALE_MS = 48 * 60 * 60 * 1000;
export const AGENDA_WINDOW_MAX_MS = 13 * 30 * 24 * 60 * 60 * 1000;
export const AGENDA_PAGE_DEFAULT = 50;
export const AGENDA_PAGE_MAX = 200;

export interface AgendaItemView extends Record<string, unknown> {
  kind: "event" | "todo";
  id: string;
  title: string;
  note: string | null;
  location: string | null;
  status: string;
  start: number | null;
  end: number | null;
  all_day: boolean;
  start_date: string | null;
  end_date: string | null;
  due_at: number | null;
  due_date: string | null;
  tzid: string;
  remote_url: string | null;
  updated_at: number;
  last_synced_at: number | null;
  stale: boolean;
  timezone: string;
  source: SourceView;
  // 事件重复实例的本次发生时间（重复主事件才有，等于 start）。
  recurring?: boolean;
}

export interface SourceView extends Record<string, unknown> {
  collection_id: string;
  collection_name: string;
  account_id: string;
  account_label: string;
  provider: string;
  color: string;
  status: AgendaSourceStatus;
  last_synced_at: number | null;
}

interface CollectionJoinRow extends AgendaCollectionRow {
  account_label: string;
  provider: string;
  account_enabled: number;
  auth_status: string;
}

const SOURCE_COLUMNS = `c.*, a.label AS account_label, a.provider, a.enabled AS account_enabled, a.auth_status`;

async function loadJoinedCollections(
  db: D1Database,
  ids: string[] | null,
  keepHidden: boolean,
): Promise<CollectionJoinRow[]> {
  let rows: CollectionJoinRow[];
  if (ids && ids.length) {
    const marks = ids.map(() => "?").join(", ");
    rows = rowsOf(
      await prepare(
        db,
        `SELECT ${SOURCE_COLUMNS} FROM agenda_collections c JOIN agenda_accounts a ON a.id = c.account_id
         WHERE c.id IN (${marks})${keepHidden ? "" : " AND c.visible = 1 AND c.enabled = 1 AND a.enabled = 1"}`,
        ids,
      ).all<CollectionJoinRow>(),
    );
  } else {
    rows = rowsOf(
      await prepare(
        db,
        `SELECT ${SOURCE_COLUMNS} FROM agenda_collections c JOIN agenda_accounts a ON a.id = c.account_id
         WHERE a.id IS NOT NULL${keepHidden ? "" : " AND c.visible = 1 AND c.enabled = 1 AND a.enabled = 1"}`,
      ).all<CollectionJoinRow>(),
    );
  }
  // 传入的 id 过滤必须严格生效（包括不存在/隐藏的 id），顺序无关。
  if (ids) {
    const wanted = new Set(ids);
    rows = rows.filter((row) => wanted.has(row.id));
  }
  return rows;
}

async function loadSyncStates(db: D1Database, collectionIds: string[]): Promise<Map<string, AgendaSyncStateRow>> {
  const map = new Map<string, AgendaSyncStateRow>();
  if (!collectionIds.length) return map;
  const marks = collectionIds.map(() => "?").join(", ");
  const rows = rowsOf(
    await prepare(db, `SELECT * FROM agenda_sync_state WHERE collection_id IN (${marks})`, collectionIds).all<AgendaSyncStateRow>(),
  );
  for (const row of rows) map.set(row.collection_id, row);
  return map;
}

// 来源状态七态：未接入 / 同步中 / 正常 / 缓存过期 / 授权失效 / 同步失败 /
// 已暂停。同步失败仍显示可用缓存（数据照常返回，只标状态）。
export function sourceStatusOf(
  collection: { enabled: number; last_success_at: number | null },
  account: { enabled: number; auth_status: string } | null,
  state: AgendaSyncStateRow | null,
  now: number,
): AgendaSourceStatus {
  if (!account) return "not_connected";
  if (account.auth_status === "pending") return "not_connected";
  if (account.enabled !== 1 || collection.enabled !== 1) return "paused";
  if (account.auth_status === "reauth" || account.auth_status === "forbidden") return "auth_failed";
  if (state?.lease_until != null && state.lease_until > now) return "syncing";
  const lastSuccess = collection.last_success_at ?? state?.last_success_at ?? null;
  if (state?.error_code && (lastSuccess == null || (state.last_attempt_at ?? 0) > lastSuccess)) return "sync_failed";
  if (lastSuccess == null) return "syncing";
  if (now - lastSuccess > AGENDA_CACHE_STALE_MS) return "stale";
  return "ok";
}

export function isSourceFresh(collection: { last_success_at: number | null }, now: number): boolean {
  return collection.last_success_at != null && now - collection.last_success_at <= AGENDA_CACHE_STALE_MS;
}

function sourceViewOf(collection: CollectionJoinRow, state: AgendaSyncStateRow | null, now: number): SourceView {
  return {
    collection_id: collection.id,
    collection_name: collection.name,
    account_id: collection.account_id,
    account_label: collection.account_label,
    provider: collection.provider,
    color: collection.color,
    status: sourceStatusOf(collection, collection, state, now),
    last_synced_at: collection.last_success_at ?? state?.last_success_at ?? null,
  };
}

// ---- 事件实例展开 -----------------------------------------------------------

function toLegacyEventRow(row: AgendaEventRow): EventRow {
  let exdates: number[] = [];
  let rdates: number[] = [];
  try {
    const parsed = row.extras_json ? (JSON.parse(row.extras_json) as { exdates?: unknown; rdates?: unknown }) : {};
    if (Array.isArray(parsed.exdates)) exdates = parsed.exdates.filter((v): v is number => typeof v === "number");
    if (Array.isArray(parsed.rdates)) rdates = parsed.rdates.filter((v): v is number => typeof v === "number");
  } catch {
    // extras 损坏按无例外处理，不炸查询。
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
    created_at: row.created_at,
    updated_at: row.updated_at,
    deleted_at: row.deleted_at,
  } as unknown as EventRow;
}

export interface ExpandedInstance {
  instance: Instance;
  row: AgendaEventRow;
  masterId: string;
  isException: boolean;
}

function clampWindow(fromMs: number, toMs: number): { fromMs: number; toMs: number } {
  let from = fromMs;
  let to = toMs;
  if (!Number.isFinite(from)) from = Date.now();
  if (!Number.isFinite(to) || to <= from) to = from + 24 * 60 * 60 * 1000;
  if (to - from > AGENDA_WINDOW_MAX_MS) to = from + AGENDA_WINDOW_MAX_MS;
  return { fromMs: from, toMs: to };
}

// 展开窗口内的事件实例：主事件按 RRULE 展开（例外行顶掉对应发生），
// 例外行本身作为实例参与。collectionIds 是已经过权限过滤的最终白名单。
export async function listEventInstances(
  db: D1Database,
  options: {
    fromMs: number;
    toMs: number;
    collectionIds: string[] | null;
    query?: string | null;
    now: number;
  },
): Promise<ExpandedInstance[]> {
  const { fromMs, toMs } = clampWindow(options.fromMs, options.toMs);
  const collections = await loadJoinedCollections(db, options.collectionIds, false);
  if (!collections.length) return [];
  const collectionById = new Map(collections.map((row) => [row.id, row]));
  const ids = collections.map((row) => row.id);
  const marks = ids.map(() => "?").join(", ");
  const masters = rowsOf(
    await prepare(
      db,
      `SELECT * FROM agenda_events WHERE deleted_at IS NULL AND recurrence_of IS NULL AND collection_id IN (${marks})
       AND status != 'cancelled' AND starts_at < ? AND (ends_at > ? OR rrule IS NOT NULL)`,
      [...ids, toMs, fromMs],
    ).all<AgendaEventRow>(),
  );
  const out: ExpandedInstance[] = [];
  if (masters.length) {
    const masterMarks = masters.map(() => "?").join(", ");
    const exceptions = rowsOf(
      await prepare(
        db,
        `SELECT * FROM agenda_events WHERE deleted_at IS NULL AND recurrence_of IN (${masterMarks})`,
        masters.map((row) => row.id),
      ).all<AgendaEventRow>(),
    );
    const byMaster = new Map<string, AgendaEventRow[]>();
    for (const ex of exceptions) {
      if (!collectionById.has(ex.collection_id)) continue;
      const list = byMaster.get(ex.recurrence_of ?? "") ?? [];
      list.push(ex);
      byMaster.set(ex.recurrence_of ?? "", list);
    }
    for (const master of masters) {
      const exs = byMaster.get(master.id) ?? [];
      const exceptionIds = new Set(exs.map((ex) => ex.recurrence_id).filter((v): v is number => v != null));
      const legacy = toLegacyEventRow(master);
      for (const instance of expandMaster(legacy, fromMs, toMs, exceptionIds)) {
        if (instance.status === "cancelled") continue;
        out.push({ instance, row: master, masterId: master.id, isException: false });
      }
      for (const ex of exs) {
        if (ex.status === "cancelled") continue;
        if (ex.starts_at >= toMs || ex.ends_at <= fromMs) continue;
        out.push({
          instance: {
            eventId: ex.id,
            masterId: master.id,
            calendarId: ex.collection_id,
            uid: ex.uid,
            title: ex.title,
            description: ex.description,
            location: ex.location,
            startMs: ex.starts_at,
            endMs: ex.ends_at,
            tzid: ex.tzid,
            allDay: ex.all_day === 1,
            status: ex.status,
            isException: true,
            recurring: true,
            source: "agenda",
            etag: 0,
          },
          row: ex,
          masterId: master.id,
          isException: true,
        });
      }
    }
  }
  out.sort((a, b) => a.instance.startMs - b.instance.startMs || a.instance.endMs - b.instance.endMs);
  const query = options.query?.trim().toLowerCase() ?? "";
  if (!query) return out;
  return out.filter((item) => {
    const ex = item;
    const text = (ex.row.title + " " + (ex.row.description ?? "") + " " + (ex.row.location ?? "")).toLowerCase();
    return text.includes(query);
  });
}

// ---- 待办 -------------------------------------------------------------------

export interface TodoFilter {
  collectionIds: string[] | null;
  status: "open" | "completed" | "all";
  // overdue=1 只看已过期未完成（按 nowMs 比较）；dueBeforeMs / dueAfterMs
  // 按截止时间过滤，日期型待办用自然日字符串比较（同为 UTC 日期）。
  overdue: boolean;
  nowMs: number;
  dueBeforeMs: number | null;
  dueAfterMs: number | null;
}

export interface TodoRowWithContext {
  row: AgendaTodoRow;
  collection: CollectionJoinRow;
}

const TODO_SORT_KEY = "COALESCE(due_at, CAST(strftime('%s', due_date) AS INTEGER) * 1000, 9223372036854775807)";

export async function listTodoRows(db: D1Database, filter: TodoFilter): Promise<TodoRowWithContext[]> {
  const collections = await loadJoinedCollections(db, filter.collectionIds, false);
  if (!collections.length) return [];
  const ids = collections.map((row) => row.id);
  const marks = ids.map(() => "?").join(", ");
  const conditions = [`deleted_at IS NULL`, `collection_id IN (${marks})`];
  const values: Array<string | number> = [...ids];
  if (filter.status === "open") conditions.push("status = 'needs_action'");
  else if (filter.status === "completed") conditions.push("status IN ('completed', 'cancelled')");
  if (filter.overdue) {
    // 已过期未完成：精确时间早于 now，或日期型早于今天（不含今天）。
    const today = isoDateOfMs(filter.nowMs, "UTC");
    conditions.push(`status = 'needs_action' AND ((due_at IS NOT NULL AND due_at < ?) OR (due_at IS NULL AND due_date IS NOT NULL AND due_date < ?))`);
    values.push(filter.nowMs, today);
  } else {
    if (filter.dueBeforeMs != null) {
      conditions.push(`((due_at IS NOT NULL AND due_at < ?) OR (due_at IS NULL AND due_date IS NOT NULL AND due_date < ?))`);
      values.push(filter.dueBeforeMs, isoDateOfMs(filter.dueBeforeMs, "UTC"));
    }
    if (filter.dueAfterMs != null) {
      conditions.push(`((due_at IS NOT NULL AND due_at >= ?) OR (due_at IS NULL AND due_date IS NOT NULL AND due_date >= ?))`);
      values.push(filter.dueAfterMs, isoDateOfMs(filter.dueAfterMs, "UTC"));
    }
  }
  const rows = rowsOf(
    await prepare(
      db,
      `SELECT * FROM agenda_todos WHERE ${conditions.join(" AND ")} ORDER BY ${TODO_SORT_KEY}, created_at LIMIT 1000`,
      values,
    ).all<AgendaTodoRow>(),
  );
  const byId = new Map(collections.map((row) => [row.id, row]));
  return rows.map((row) => ({ row, collection: byId.get(row.collection_id)! })).filter((item) => item.collection);
}

// ---- 公共视图 ----------------------------------------------------------------

export function eventViewOf(
  item: ExpandedInstance,
  collection: CollectionJoinRow,
  state: AgendaSyncStateRow | null,
  now: number,
): AgendaItemView {
  const view: AgendaItemView = {
    kind: "event",
    id: item.row.id,
    // 重复事项用「主事件 id#发生时间」定位单次实例；详情仍落到主事件行。
    instance_id: item.isException ? item.row.id : item.instance.eventId + "#" + item.instance.startMs,
    master_id: item.masterId,
    title: item.instance.title,
    note: item.instance.description,
    location: item.instance.location,
    status: item.instance.status,
    start: item.instance.startMs,
    end: item.instance.endMs,
    all_day: item.instance.allDay,
    start_date: item.row.start_date,
    end_date: item.row.end_date,
    due_at: null,
    due_date: null,
    tzid: item.instance.tzid,
    remote_url: item.row.remote_url,
    updated_at: item.row.updated_at,
    last_synced_at: collection.last_success_at,
    stale: !isSourceFresh(collection, now),
    timezone: item.instance.tzid || collection.timezone,
    source: sourceViewOf(collection, state, now),
    recurring: item.instance.recurring,
  };
  return view;
}

export function todoViewOf(
  item: TodoRowWithContext,
  state: AgendaSyncStateRow | null,
  now: number,
): AgendaItemView {
  return {
    kind: "todo",
    id: item.row.id,
    title: item.row.title,
    note: item.row.note,
    location: null,
    status: item.row.status,
    start: null,
    end: null,
    all_day: false,
    start_date: null,
    end_date: null,
    due_at: item.row.due_at,
    due_date: item.row.due_date,
    tzid: item.collection.timezone,
    remote_url: item.row.remote_url,
    updated_at: item.row.updated_at,
    last_synced_at: item.collection.last_success_at,
    stale: !isSourceFresh(item.collection, now),
    timezone: item.collection.timezone,
    source: sourceViewOf(item.collection, state, now),
  };
}

export function isoDateOfMs(ms: number, tzid: string): string {
  const p = utcToLocalParts(ms, tzid);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}`;
}

// ---- 顶层查询（面板与 MCP 共用）----------------------------------------------

export interface AgendaQueryOptions {
  fromMs: number;
  toMs: number;
  // 权限过滤后的集合白名单；null = 全部可见集合。
  collectionIds: string[] | null;
  query?: string | null;
  limit: number;
  offset: number;
  now: number;
}

export interface AgendaPage<T> {
  items: T[];
  next_cursor: string | null;
}

export function encodeCursor(offset: number): string {
  return btoa(String(offset));
}

export function decodeCursor(cursor: string | null): number | null {
  if (!cursor) return 0;
  try {
    const text = atob(cursor);
    if (!/^\d+$/.test(text)) return null;
    const offset = Number(text);
    return Number.isSafeInteger(offset) && offset >= 0 ? offset : null;
  } catch {
    return null;
  }
}

function clampLimit(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(n) || n <= 0) return AGENDA_PAGE_DEFAULT;
  return Math.min(Math.floor(n), AGENDA_PAGE_MAX);
}

export function pageLimitOf(raw: unknown): number {
  return clampLimit(raw);
}

export async function queryEvents(db: D1Database, options: AgendaQueryOptions): Promise<AgendaPage<AgendaItemView>> {
  const expanded = await listEventInstances(db, {
    fromMs: options.fromMs,
    toMs: options.toMs,
    collectionIds: options.collectionIds,
    query: options.query ?? null,
    now: options.now,
  });
  if (!expanded.length) return { items: [], next_cursor: null };
  const collectionIds = [...new Set(expanded.map((item) => item.row.collection_id))];
  const collections = await loadJoinedCollections(db, collectionIds, false);
  const byId = new Map(collections.map((row) => [row.id, row]));
  const states = await loadSyncStates(db, collectionIds);
  const hasMore = expanded.length > options.offset + options.limit;
  const slice = expanded.slice(options.offset, options.offset + options.limit);
  const items = slice
    .map((item) => {
      const collection = byId.get(item.row.collection_id);
      return collection ? eventViewOf(item, collection, states.get(collection.id) ?? null, options.now) : null;
    })
    .filter((view): view is AgendaItemView => view != null);
  return { items, next_cursor: hasMore ? encodeCursor(options.offset + options.limit) : null };
}

export async function queryTodos(
  db: D1Database,
  options: AgendaQueryOptions & { status: "open" | "completed" | "all"; overdue: boolean; dueFromMs: number | null; dueToMs: number | null },
): Promise<AgendaPage<AgendaItemView>> {
  const rows = await listTodoRows(db, {
    collectionIds: options.collectionIds,
    status: options.status,
    overdue: options.overdue,
    nowMs: options.now,
    dueBeforeMs: options.dueToMs,
    dueAfterMs: options.dueFromMs,
  });
  if (!rows.length) return { items: [], next_cursor: null };
  const collectionIds = [...new Set(rows.map((item) => item.row.collection_id))];
  const states = await loadSyncStates(db, collectionIds);
  const hasMore = rows.length > options.offset + options.limit;
  const slice = rows.slice(options.offset, options.offset + options.limit);
  const items = slice.map((item) => todoViewOf(item, states.get(item.collection.id) ?? null, options.now));
  return { items, next_cursor: hasMore ? encodeCursor(options.offset + options.limit) : null };
}

// 单条详情：重复事件可带 anchor（某次发生的开始毫秒），不传时取下一次
// 未来发生（无则取主事件自身）。
export async function getAgendaItem(
  db: D1Database,
  kind: string,
  id: string,
  anchorMs: number | null,
  now: number,
  collectionIds: string[] | null,
): Promise<AgendaItemView | null> {
  if (kind !== "event" && kind !== "todo") throw new AgendaError(400, "parse", "事项类型不正确");
  if (kind === "todo") {
    const row = await prepare(db, "SELECT * FROM agenda_todos WHERE id = ? AND deleted_at IS NULL", [id]).first<AgendaTodoRow>();
    if (!row) return null;
    const collections = await loadJoinedCollections(db, [row.collection_id], false);
    const collection = collections.find((c) => c.id === row.collection_id);
    if (!collection) return null;
    if (collectionIds && !collectionIds.includes(row.collection_id)) return null;
    const state = await loadSyncStates(db, [row.collection_id]);
    return todoViewOf({ row, collection }, state.get(row.collection_id) ?? null, now);
  }
  const eventId = id.split("#")[0] ?? id;
  const row = await prepare(db, "SELECT * FROM agenda_events WHERE id = ? AND deleted_at IS NULL", [eventId]).first<AgendaEventRow>();
  if (!row) return null;
  const collections = await loadJoinedCollections(db, [row.collection_id], false);
  const collection = collections.find((c) => c.id === row.collection_id);
  if (!collection) return null;
  if (collectionIds && !collectionIds.includes(row.collection_id)) return null;
  const state = await loadSyncStates(db, [row.collection_id]);
  const anchor = anchorMs != null && Number.isFinite(anchorMs) ? anchorMs : null;
  const legacy = toLegacyEventRow(row);
  let instance: Instance | null = null;
  if (row.rrule || row.recurrence_of != null) {
    const from = Number.isFinite(anchor) ? anchor! - 1 : row.starts_at - 1;
    const found = expandMaster(legacy, from, from + 2, new Set());
    instance = found.find((item) => item.startMs === anchor) ?? found[0] ?? null;
  } else if (row.status !== "cancelled") {
    instance = {
      eventId: row.id,
      masterId: row.recurrence_of ?? row.id,
      calendarId: row.collection_id,
      uid: row.uid,
      title: row.title,
      description: row.description,
      location: row.location,
      startMs: row.starts_at,
      endMs: row.ends_at,
      tzid: row.tzid,
      allDay: row.all_day === 1,
      status: row.status,
      isException: row.recurrence_of != null,
      recurring: row.rrule != null,
      source: "agenda",
      etag: 0,
    };
  }
  if (!instance) return null;
  const expanded: ExpandedInstance = {
    instance,
    row,
    masterId: row.recurrence_of ?? row.id,
    isException: row.recurrence_of != null,
  };
  return eventViewOf(expanded, collection, state.get(row.collection_id) ?? null, now);
}

// 来源清单（数据源设置页 + agenda_list_sources）：含隐藏集合与全部状态。
export interface SourceItemView extends SourceView {
  kind: "calendar" | "todo";
  timezone: string;
  enabled: boolean;
  visible: boolean;
  reminder_enabled: boolean;
  error_code: string | null;
  error_message: string | null;
  capability: string | null;
  next_sync_at: number | null;
  account_enabled: boolean;
  auth_status: string;
}

export async function listSourceViews(db: D1Database, now: number): Promise<SourceItemView[]> {
  const collections = rowsOf(
    await prepare(db, `SELECT ${SOURCE_COLUMNS} FROM agenda_collections c JOIN agenda_accounts a ON a.id = c.account_id ORDER BY a.created_at ASC, c.created_at ASC`).all<CollectionJoinRow>(),
  );
  const states = await loadSyncStates(db, collections.map((row) => row.id));
  return collections.map((collection) => {
    const state = states.get(collection.id) ?? null;
    return {
      ...sourceViewOf(collection, state, now),
      kind: collection.kind as "calendar" | "todo",
      timezone: collection.timezone,
      enabled: collection.enabled === 1,
      visible: collection.visible === 1,
      reminder_enabled: collection.reminder_enabled === 1,
      error_code: state?.error_code ?? null,
      error_message: state?.error_message ?? null,
      // P1：适配器探测到的实际能力（如 caldav 不支持 sync-token 时显式降级为
      // 全量 + ETag），面板据此如实展示，不假装支持。
      capability: state?.capability ?? null,
      next_sync_at: state?.next_sync_at ?? null,
      account_enabled: collection.account_enabled === 1,
      auth_status: collection.auth_status,
    };
  });
}

// 下一批即将到期的事务（概览「今日与近期安排」用同一查询层）。
export function localDayStart(ms: number, tzid: string): number {
  const p = utcToLocalParts(ms, tzid);
  return localToUtc(p.y, p.mo, p.d, 0, 0, 0, tzid);
}
