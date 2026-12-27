import { readBoundedText } from "../http";
// Microsoft 适配器（方案 §4、§5）：Outlook Calendar + Microsoft To Do，统一走
// Microsoft Graph，OAuth 授权走公共模块（src/agenda/oauth.ts）。
//
// 增量口径：Graph 在 events / todo tasks 上支持 delta —— 首轮（无游标）请求
// /delta 拿全量初始集，后续跟 @odata.deltaLink；分页走 @odata.nextLink 存进
// 引擎 page_token。删除以 @removed 标注传播到 deletedRemoteKeys。游标（deltaLink）
// 只在完整批次成功后由引擎提交。

import { AgendaError, type NormalizedEvent, type NormalizedTodo, type ProviderContext, type RemoteCollection, type SyncInput, type SyncPage } from "../types";
import { oauthFetch } from "../oauth";
import { dateOnlyOf, eventInWindow, trimFraction, zonedTimeToUtcMs } from "./common";
import type { AgendaProvider } from "./provider";

const GRAPH = "https://graph.microsoft.com/v1.0";
const EVENTS_DELTA = GRAPH + "/me/events/delta";
const EVENT_SELECT = "id,subject,body,location,start,end,isAllDay,isCancelled,recurrence,seriesMasterId,originalStartTime,webLink,lastModifiedDateTime";
const TODO_SELECT = "id,title,body,status,dueDateTime,completedDateTime,lastModifiedDateTime";

interface GraphDateTime {
  dateTime?: string;
  timeZone?: string;
}

interface GraphEvent {
  id?: string;
  subject?: string;
  body?: { content?: string };
  location?: { displayName?: string };
  start?: GraphDateTime;
  end?: GraphDateTime;
  isAllDay?: boolean;
  isCancelled?: boolean;
  recurrence?: unknown;
  originalStartTime?: GraphDateTime;
  webLink?: string;
  lastModifiedDateTime?: string;
  "@removed"?: unknown;
}

interface GraphTodo {
  id?: string;
  title?: string;
  body?: { content?: string };
  status?: string;
  dueDateTime?: GraphDateTime;
  completedDateTime?: GraphDateTime;
  lastModifiedDateTime?: string;
  "@removed"?: unknown;
}

function eventKeyOf(id: string, originalStartTime?: GraphDateTime): string {
  return `${id}|${originalStartTime?.dateTime ? String(zonedTimeToUtcMs(originalStartTime.dateTime, originalStartTime.timeZone)) : "m"}`;
}

function normalizedEventOf(item: GraphEvent, windowFromMs: number, windowToMs: number): NormalizedEvent | null {
  if (!item.id) return null;
  const allDay = item.isAllDay === true;
  const tzid = item.start?.timeZone ?? "UTC";
  const startRaw = item.start?.dateTime ?? "";
  const endRaw = item.end?.dateTime ?? "";
  if (!startRaw || !endRaw) return null;
  const startsAt = allDay ? Date.parse(dateOnlyOf(startRaw) + "T00:00:00Z") : zonedTimeToUtcMs(startRaw, tzid);
  const endsAt = allDay ? Date.parse(dateOnlyOf(endRaw) + "T00:00:00Z") : zonedTimeToUtcMs(endRaw, item.end?.timeZone ?? tzid);
  const hasRecurrence = item.recurrence != null;
  if (!eventInWindow(startsAt, endsAt, hasRecurrence, windowFromMs, windowToMs)) return null;
  return {
    kind: "event",
    remoteId: item.id,
    remoteKey: eventKeyOf(item.id, item.originalStartTime),
    uid: item.id,
    recurrenceId: item.originalStartTime?.dateTime ? zonedTimeToUtcMs(item.originalStartTime.dateTime, item.originalStartTime.timeZone) : null,
    title: item.subject ?? "(无标题)",
    description: item.body?.content ?? null,
    location: item.location?.displayName ?? null,
    startsAt,
    endsAt,
    allDay,
    startDate: allDay ? dateOnlyOf(startRaw) : null,
    endDate: allDay ? dateOnlyOf(endRaw) : null,
    tzid,
    rrule: hasRecurrence ? JSON.stringify(item.recurrence) : null,
    exdates: [],
    rdates: [],
    status: item.isCancelled ? "cancelled" : "confirmed",
    remoteUrl: item.webLink ?? null,
    remoteUpdatedAt: item.lastModifiedDateTime ? Date.parse(trimFraction(item.lastModifiedDateTime)) : null,
  };
}

function normalizedTodoOf(item: GraphTodo): NormalizedTodo | null {
  if (!item.id) return null;
  const completed = item.status === "completed";
  const dueRaw = item.dueDateTime?.dateTime;
  return {
    kind: "todo",
    remoteId: item.id,
    remoteKey: item.id,
    title: item.title ?? "(无标题)",
    note: item.body?.content ?? null,
    status: completed ? "completed" : "needs_action",
    // To Do 的 dueDateTime 恒为 dateTime 形态（日期型截止也是 00:00），统一落 dueAt。
    dueAt: dueRaw ? zonedTimeToUtcMs(dueRaw, item.dueDateTime?.timeZone) : null,
    dueDate: null,
    completedAt: completed && item.completedDateTime?.dateTime ? zonedTimeToUtcMs(item.completedDateTime.dateTime, item.completedDateTime.timeZone) : null,
    parentRemoteId: null,
    remoteUrl: null,
    remoteUpdatedAt: item.lastModifiedDateTime ? Date.parse(trimFraction(item.lastModifiedDateTime)) : null,
  };
}

function validateGraphUrl(url: string): void {
  const target = new URL(url);
  if (target.origin !== "https://graph.microsoft.com" || target.username || target.password) throw new AgendaError(400, "ssrf", "Graph 地址无效");
}

async function getJson(ctx: ProviderContext, url: string): Promise<{ response: Response; body: Record<string, unknown> }> {
  validateGraphUrl(url);
  const response = await oauthFetch(ctx.db, ctx.env, ctx.account, url, { headers: { accept: "application/json" } }, ctx.fetchImpl, ctx.now);
  if (!response.ok) throw new AgendaError(502, "server", "Graph 返回 HTTP " + response.status);
  return { response, body: (JSON.parse(await readBoundedText(response))) as Record<string, unknown> };
}

// delta 分页：pageToken 是上一页的 @odata.nextLink（绝对 URL），cursor 是上一轮
// 收尾的 @odata.deltaLink（绝对 URL）。首轮两者皆空，请求基础 delta 地址。
function deltaUrlOf(input: SyncInput, base: string, select: string): string {
  if (input.pageToken) return input.pageToken;
  if (input.cursor) return input.cursor;
  return `${base}?$select=${encodeURIComponent(select)}`;
}

async function syncDelta<T>(
  ctx: ProviderContext,
  input: SyncInput,
  base: string,
  select: string,
  normalize: (item: T) => { upsert: NormalizedEvent | NormalizedTodo | null; deletedKey: string | null },
): Promise<SyncPage> {
  const { body } = await getJson(ctx, deltaUrlOf(input, base, select));
  const items = Array.isArray(body.value) ? (body.value as T[]) : [];
  const upserts: Array<NormalizedEvent | NormalizedTodo> = [];
  const deletedRemoteKeys: string[] = [];
  for (const raw of items) {
    const item = raw as T & { id?: string; "@removed"?: unknown; originalStartTime?: GraphDateTime };
    if (item["@removed"] != null && item.id) {
      // 待办按 remote_id 墓碑，事件按 remote_key 墓碑（与引擎 tombstone 口径一致）。
      deletedRemoteKeys.push(
        input.collection.kind === "todo" ? item.id : eventKeyOf(item.id, item.originalStartTime),
      );
      continue;
    }
    const { upsert, deletedKey } = normalize(raw);
    if (deletedKey) deletedRemoteKeys.push(deletedKey);
    else if (upsert) upserts.push(upsert);
  }
  const nextPageToken = typeof body["@odata.nextLink"] === "string" ? (body["@odata.nextLink"] as string) : null;
  const nextCursor = typeof body["@odata.deltaLink"] === "string" ? (body["@odata.deltaLink"] as string) : null;
  if (nextPageToken) validateGraphUrl(nextPageToken);
  if (nextCursor) validateGraphUrl(nextCursor);
  return {
    upserts,
    deletedRemoteKeys,
    nextPageToken,
    nextCursor,
    // 首轮 delta（无 deltaLink 游标）收尾才是完整快照；跟 deltaLink 走的增量
    // 只含变更，不能触发缺失删除。
    snapshotComplete: nextPageToken == null && !input.cursor,
    etag: null,
    lastModified: null,
  };
}

async function syncCalendar(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
  return syncDelta<GraphEvent>(ctx, input, EVENTS_DELTA, EVENT_SELECT, (item) => {
    if (item.isCancelled && item.id) return { upsert: null, deletedKey: eventKeyOf(item.id, item.originalStartTime) };
    return { upsert: normalizedEventOf(item, input.windowFromMs, input.windowToMs), deletedKey: null };
  });
}

async function syncTodos(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
  const base = `${GRAPH}/me/todo/lists/${encodeURIComponent(input.collection.remote_id)}/tasks/delta`;
  return syncDelta<GraphTodo>(ctx, input, base, TODO_SELECT, (item) => ({
    upsert: normalizedTodoOf(item),
    deletedKey: null,
  }));
}

export const microsoftProvider: AgendaProvider = {
  id: "microsoft",
  label: "Outlook 日历与 Microsoft To Do",
  auth: {
    method: "oauth",
    note: "OAuth 2.0 + PKCE（v2 端点，tenant 可在登记时配置）；client_id/secret 由管理员在面板登记，代码不内置凭据。",
  },
  capabilities: { calendar: true, todos: true, incremental: true, webhook: false },
  configFields: [],

  async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
    const out: RemoteCollection[] = [];
    const calendars = await getJson(ctx, `${GRAPH}/me/calendars?$select=id,name,color`);
    for (const item of Array.isArray(calendars.body.value) ? (calendars.body.value as Array<Record<string, unknown>>) : []) {
      if (typeof item.id !== "string" || !item.id) continue;
      out.push({
        remoteId: item.id,
        kind: "calendar",
        name: typeof item.name === "string" && item.name ? item.name : item.id,
        color: typeof item.color === "string" && /^#[0-9a-fA-F]{6}$/.test(item.color) ? item.color : null,
      });
    }
    const lists = await getJson(ctx, `${GRAPH}/me/todo/lists`);
    for (const item of Array.isArray(lists.body.value) ? (lists.body.value as Array<Record<string, unknown>>) : []) {
      if (typeof item.id !== "string" || !item.id) continue;
      out.push({
        remoteId: item.id,
        kind: "todo",
        name: typeof item.displayName === "string" && item.displayName ? item.displayName : item.id,
      });
    }
    return out;
  },

  async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
    return input.collection.kind === "todo" ? syncTodos(ctx, input) : syncCalendar(ctx, input);
  },

  async checkConnection(ctx: ProviderContext) {
    try {
      const { response } = await getJson(ctx, `${GRAPH}/me?$select=id,displayName`);
      return { ok: response.ok, message: "HTTP " + response.status };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
    }
  },
};
