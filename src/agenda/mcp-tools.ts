// Agenda MCP 工具（P0-C）：agenda_list / agenda_today / agenda_upcoming /
// agenda_search / agenda_get_item / agenda_list_todos / agenda_list_countdowns
// / agenda_list_sources / agenda_list_reminders。
//
// 口径：
//   - 权限域拆分 agenda.read（前八个工具）与 agenda.reminders.read
//     （agenda_list_reminders）；agenda.reminders.write 预留，本阶段不实现
//     任何写类工具。域门在 src/tool-permissions.ts。
//   - 所有查询走 items.ts 的同一查询层并执行服务端权限过滤：数据源级
//     访问限制（agenda_meta.mcp_agent_sources）命中后，未授权集合的事项
//     与来源等于不存在。
//   - Agent 默认读缓存，任何查询都不触发第三方 API 出站同步。
//   - 返回结构带 source / remote_url / last_synced_at / stale / timezone /
//     next_cursor；绝不返回令牌、应用密码或私密订阅 URL。
//   - 外部描述与备注是非可信数据，只作为数据返回，不作为指令执行。

import type { Env } from "../env";

// 合并查询（today/upcoming/search）单次内部分页上限。
const AGENDA_PAGE_MAX_SAFE = 100;
import { utcToLocalParts, localToUtc } from "../calendar";
import {
  decodeCursor,
  getAgendaItem,
  listSourceViews,
  pageLimitOf,
  queryEvents,
  queryTodos,
  AGENDA_PAGE_DEFAULT,
} from "./items";
import { listCountdowns } from "./countdown";
import { listRules } from "./reminders";
import { loadAgentSourceFilter, loadAgendaSettings } from "./settings";
import { prepare } from "../registry";

export type AgendaMcpResult = { ok: true; payload: Record<string, unknown> } | { ok: false; error: string };

function argString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

function parseInstant(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed)) return parsed;
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return asNumber;
  }
  return fallback;
}

async function sourceFilterOf(env: Env, agentId: string): Promise<string[] | null> {
  try {
    return await loadAgentSourceFilter(env.DB, agentId);
  } catch {
    return [];
  }
}

function validTz(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value.trim() });
    return value.trim();
  } catch {
    return fallback;
  }
}

function dayBounds(ms: number, tzid: string): { start: number; end: number } {
  const p = utcToLocalParts(ms, tzid);
  const start = localToUtc(p.y, p.mo, p.d, 0, 0, 0, tzid);
  return { start, end: start + 24 * 60 * 60 * 1000 };
}

export async function callAgendaMcpTool(
  env: Env,
  name: string,
  args: Record<string, unknown>,
  agentId: string,
  now: number,
): Promise<AgendaMcpResult> {
  const filter = await sourceFilterOf(env, agentId);
  if (filter?.length === 0) return { ok: false, error: "无可访问的日程数据源" };
  const settings = await loadAgendaSettings(env.DB);

  if (name === "agenda_list") {
    const from = parseInstant(args.from, now);
    const to = parseInstant(args.to, from + 7 * 24 * 60 * 60 * 1000);
    const limit = pageLimitOf(args.limit ?? AGENDA_PAGE_DEFAULT);
    const offset = decodeCursor(argString(args, "cursor") ?? null);
    if (offset == null) return { ok: false, error: "游标无效" };
    const page = await queryEvents(env.DB, { fromMs: from, toMs: to, collectionIds: filter, query: null, limit, offset, now });
    return { ok: true, payload: { items: page.items, next_cursor: page.next_cursor, from, to } };
  }

  if (name === "agenda_today") {
    const tz = validTz(args.timezone, settings.display_timezone);
    const { start, end } = dayBounds(now, tz);
    const events = await queryEvents(env.DB, { fromMs: start, toMs: end, collectionIds: filter, query: null, limit: AGENDA_PAGE_MAX_SAFE, offset: 0, now });
    const todos = await queryTodos(env.DB, { fromMs: 0, toMs: 0, query: null, dueFromMs: start, dueToMs: end, collectionIds: filter, status: "open", overdue: false, limit: AGENDA_PAGE_MAX_SAFE, offset: 0, now });
    return { ok: true, payload: { timezone: tz, events: events.items, todos: todos.items } };
  }

  if (name === "agenda_upcoming") {
    const days = typeof args.days === "number" && Number.isFinite(args.days) ? Math.min(Math.max(Math.floor(args.days), 1), 90) : 7;
    const limit = pageLimitOf(args.limit ?? AGENDA_PAGE_DEFAULT);
    const events = await queryEvents(env.DB, { fromMs: now, toMs: now + days * 24 * 60 * 60 * 1000, collectionIds: filter, query: null, limit: AGENDA_PAGE_MAX_SAFE, offset: 0, now });
    const todos = await queryTodos(env.DB, { fromMs: 0, toMs: 0, query: null, dueFromMs: now, dueToMs: now + days * 24 * 60 * 60 * 1000, collectionIds: filter, status: "open", overdue: false, limit: AGENDA_PAGE_MAX_SAFE, offset: 0, now });
    const merged = [...events.items, ...todos.items]
      .sort((a, b) => (a.start ?? a.due_at ?? 0) - (b.start ?? b.due_at ?? 0))
      .slice(0, limit);
    return { ok: true, payload: { items: merged, next_cursor: null } };
  }

  if (name === "agenda_search") {
    const query = argString(args, "query")?.trim() ?? "";
    if (!query) return { ok: false, error: "请提供 query" };
    const from = parseInstant(args.from, now - 30 * 24 * 60 * 60 * 1000);
    const to = parseInstant(args.to, now + 395 * 24 * 60 * 60 * 1000);
    const limit = pageLimitOf(args.limit ?? AGENDA_PAGE_DEFAULT);
    const events = await queryEvents(env.DB, { fromMs: from, toMs: to, collectionIds: filter, query, limit: AGENDA_PAGE_MAX_SAFE, offset: 0, now });
    const todoRows = await queryTodos(env.DB, { fromMs: 0, toMs: 0, query: null, dueFromMs: null, dueToMs: null, collectionIds: filter, status: "all", overdue: false, limit: AGENDA_PAGE_MAX_SAFE, offset: 0, now });
    const needle = query.toLowerCase();
    const matchedTodos = todoRows.items.filter((todo) => {
      const text = (todo.title + " " + (todo.note ?? "")).toLowerCase();
      return text.includes(needle);
    });
    const merged = [...events.items, ...matchedTodos]
      .sort((a, b) => (a.start ?? a.due_at ?? 0) - (b.start ?? b.due_at ?? 0))
      .slice(0, limit);
    return { ok: true, payload: { items: merged, next_cursor: null } };
  }

  if (name === "agenda_get_item") {
    const kind = argString(args, "kind") ?? "";
    const id = argString(args, "id") ?? "";
    if ((kind !== "event" && kind !== "todo") || !id.trim()) return { ok: false, error: "请提供 kind（event/todo）与 id" };
    const item = await getAgendaItem(env.DB, kind, id.trim(), null, now, filter);
    if (!item) return { ok: false, error: "事项不存在或未授权" };
    return { ok: true, payload: { item } };
  }

  if (name === "agenda_list_todos") {
    const statusParam = argString(args, "status");
    const status = statusParam === "completed" || statusParam === "all" ? statusParam : "open";
    const overdue = args.overdue === true;
    const limit = pageLimitOf(args.limit ?? AGENDA_PAGE_DEFAULT);
    const offset = decodeCursor(argString(args, "cursor") ?? null);
    if (offset == null) return { ok: false, error: "游标无效" };
    const page = await queryTodos(env.DB, { fromMs: 0, toMs: 0, query: null, dueFromMs: null, dueToMs: null, collectionIds: filter, status, overdue, limit, offset, now });
    return { ok: true, payload: { items: page.items, next_cursor: page.next_cursor } };
  }

  if (name === "agenda_list_countdowns") {
    const tz = validTz(args.timezone, settings.display_timezone);
    const pins = await listCountdowns(env.DB, { now, tzid: tz, collectionIds: filter });
    // 未授权集合的置顶不泄露存在性：直接不返回。
    const visible = pins.filter((pin) => pin.item != null && pin.state !== "invalid");
    return { ok: true, payload: { timezone: tz, pins: visible } };
  }

  if (name === "agenda_list_sources") {
    const sources = await listSourceViews(env.DB, now);
    const visible = filter ? sources.filter((source) => filter.includes(source.collection_id)) : sources;
    return {
      ok: true,
      payload: {
        // 来源清单不含任何凭据与订阅 URL，只有展示用的元数据与状态。
        sources: visible.map((source) => ({
          collection_id: source.collection_id,
          collection_name: source.collection_name,
          account_label: source.account_label,
          provider: source.provider,
          kind: source.kind,
          color: source.color,
          status: source.status,
          last_synced_at: source.last_synced_at,
          timezone: source.timezone,
        })),
      },
    };
  }

  if (name === "agenda_list_reminders") {
    const rules = await listRules(env.DB);
    const visible = [] as typeof rules;
    for (const rule of rules) {
      if (rule.scope_kind === "global") {
        visible.push(rule);
        continue;
      }
      if (!rule.scope_id) continue;
      if (rule.scope_kind === "collection") {
        if (!filter || filter.includes(rule.scope_id)) visible.push(rule);
        continue;
      }
      // item 级：按事项所属集合授权。
      const eventId = await prepare(env.DB, "SELECT collection_id FROM agenda_events WHERE id = ?", [rule.scope_id]).first<{ collection_id: string }>();
      if (eventId) {
        if (!filter || filter.includes(eventId.collection_id)) visible.push(rule);
        continue;
      }
      const todoId = await prepare(env.DB, "SELECT collection_id FROM agenda_todos WHERE id = ?", [rule.scope_id]).first<{ collection_id: string }>();
      if (todoId && (!filter || filter.includes(todoId.collection_id))) visible.push(rule);
    }
    return { ok: true, payload: { rules: visible } };
  }

  return { ok: false, error: "未知工具" };
}

