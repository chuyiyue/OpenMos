import { readBoundedText } from "../http";
// Google 适配器（方案 §4、§5）：Calendar API + Tasks API，OAuth 授权走公共模块
// （src/agenda/oauth.ts）。
//
// 增量口径（按各服务实际能力，不假设都有 delta）：
//   - Calendar：events.list 带 syncToken；410 Gone 表示 token 失效，返回
//     snapshotComplete=false 且游标清空，引擎下一轮安全重新全量。
//   - Tasks：没有 syncToken，用 updatedMin（RFC 3339，存于引擎游标）+ showDeleted
//     增量；删除以墓碑 stub 传播。updatedMin 用本轮 seen 的最大 updated，幂等重叠无碍。
//
// 删除传播：Calendar 的 status=cancelled 与 Tasks 的 deleted stub 都进
// deletedRemoteKeys，由引擎墓碑。分页走 pageToken/nextPageToken，单轮页数上限
// 由引擎（AGENDA_MAX_PAGES）兜底，游标只在完整批次成功后提交。

import { AgendaError, type NormalizedEvent, type NormalizedTodo, type ProviderContext, type RemoteCollection, type SyncInput, type SyncPage } from "../types";
import { oauthFetch } from "../oauth";
import { dateOnlyOf, eventInWindow, zonedTimeToUtcMs } from "./common";
import type { AgendaProvider } from "./provider";

const CALENDAR_LIST_URL = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const TASKS_LISTS_URL = "https://tasks.googleapis.com/tasks/v1/users/@me/lists";
const PAGE_SIZE = 250;
const TASKS_PAGE_SIZE = 100;

interface GoogleEventItem {
  id?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: { dateTime?: string; date?: string };
  htmlLink?: string;
  updated?: string;
}

interface GoogleTaskItem {
  id?: string;
  title?: string;
  notes?: string;
  status?: string;
  due?: string;
  completed?: string;
  updated?: string;
  deleted?: boolean;
}

function eventKeyOf(item: { id: string; originalStartTime?: { dateTime?: string; date?: string } }): string {
  const orig = item.originalStartTime?.dateTime ?? item.originalStartTime?.date;
  return `${item.id}|${orig ? String(zonedTimeToUtcMs(orig, "UTC")) : "m"}`;
}

function normalizedEventOf(item: GoogleEventItem, windowFromMs: number, windowToMs: number): NormalizedEvent | null {
  if (!item.id) return null;
  const allDay = !item.start?.dateTime;
  const startRaw = item.start?.dateTime ?? item.start?.date ?? "";
  const endRaw = item.end?.dateTime ?? item.end?.date ?? "";
  const tzid = item.start?.timeZone ?? "UTC";
  const startsAt = allDay ? Date.parse(startRaw + "T00:00:00Z") : zonedTimeToUtcMs(startRaw, tzid);
  // 全天事件的 end.date 是排他的；endsAt 落排他值，另存 endDate 字符串。
  const endsAt = allDay ? Date.parse(endRaw + "T00:00:00Z") : zonedTimeToUtcMs(endRaw, item.end?.timeZone ?? tzid);
  const rrule = item.recurrence?.length ? item.recurrence.join(";") : null;
  if (!eventInWindow(startsAt, endsAt, rrule != null, windowFromMs, windowToMs)) return null;
  const recurrenceId = item.originalStartTime
    ? zonedTimeToUtcMs(item.originalStartTime.dateTime ?? item.originalStartTime.date ?? "", "UTC")
    : null;
  return {
    kind: "event",
    remoteId: item.id,
    remoteKey: eventKeyOf({ id: item.id, originalStartTime: item.originalStartTime }),
    uid: item.id,
    recurrenceId,
    title: item.summary ?? "(无标题)",
    description: item.description ?? null,
    location: item.location ?? null,
    startsAt,
    endsAt,
    allDay,
    startDate: allDay ? dateOnlyOf(startRaw) : null,
    endDate: allDay ? dateOnlyOf(endRaw) : null,
    tzid,
    rrule,
    exdates: [],
    rdates: [],
    status: item.status === "tentative" ? "tentative" : "confirmed",
    remoteUrl: item.htmlLink ?? null,
    remoteUpdatedAt: item.updated ? Date.parse(item.updated) : null,
  };
}

function normalizedTodoOf(item: GoogleTaskItem): NormalizedTodo | null {
  if (!item.id) return null;
  const completed = item.status === "completed";
  const due = item.due ?? null;
  return {
    kind: "todo",
    remoteId: item.id,
    remoteKey: item.id,
    title: item.title ?? "(无标题)",
    note: item.notes ?? null,
    status: completed ? "completed" : "needs_action",
    // Tasks 的 due 是 RFC 3339 dateTime；纯日期形态单独立档，不虚构时间。
    dueAt: due && !/^\d{4}-\d{2}-\d{2}$/.test(due) ? Date.parse(due) : null,
    dueDate: due && /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
    completedAt: completed && item.completed ? Date.parse(item.completed) : null,
    parentRemoteId: null,
    remoteUrl: null,
    remoteUpdatedAt: item.updated ? Date.parse(item.updated) : null,
  };
}

async function getJson(ctx: ProviderContext, url: string): Promise<{ response: Response; body: Record<string, unknown> }> {
  const response = await oauthFetch(ctx.db, ctx.env, ctx.account, url, { headers: { accept: "application/json" } }, ctx.fetchImpl, ctx.now);
  // 410 Gone 是 syncToken 失效信号，交给调用方处理，不算未知错误。
  if (response.status === 410) return { response, body: {} };
  if (!response.ok) throw new AgendaError(502, "server", "Google API 返回 HTTP " + response.status);
  return { response, body: (JSON.parse(await readBoundedText(response))) as Record<string, unknown> };
}

async function syncCalendar(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
  const params = new URLSearchParams({
    showDeleted: "true",
    singleEvents: "false",
    maxResults: String(PAGE_SIZE),
    timeMin: new Date(input.windowFromMs).toISOString(),
    timeMax: new Date(input.windowToMs).toISOString(),
  });
  if (input.cursor) params.set("syncToken", input.cursor);
  if (input.pageToken) params.set("pageToken", input.pageToken);
  const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(input.collection.remote_id)}/events?${params.toString()}`;
  const { response, body } = await getJson(ctx, url);
  if (response.status === 410) {
    // syncToken 失效：cursorLost 让引擎清空游标，下一轮安全全量重同步。
    return { upserts: [], deletedRemoteKeys: [], nextPageToken: null, nextCursor: null, snapshotComplete: false, cursorLost: true, etag: null, lastModified: null };
  }
  const items = Array.isArray(body.items) ? (body.items as GoogleEventItem[]) : [];
  const upserts: NormalizedEvent[] = [];
  const deletedRemoteKeys: string[] = [];
  for (const item of items) {
    if (!item.id) continue;
    if (item.status === "cancelled") {
      deletedRemoteKeys.push(eventKeyOf({ id: item.id, originalStartTime: item.originalStartTime }));
      continue;
    }
    const normalized = normalizedEventOf(item, input.windowFromMs, input.windowToMs);
    if (normalized) upserts.push(normalized);
  }
  const nextPageToken = typeof body.nextPageToken === "string" ? body.nextPageToken : null;
  return {
    upserts,
    deletedRemoteKeys,
    nextPageToken,
    // nextSyncToken 只在最后一页出现；引擎在完整批次成功后才提交它。
    nextCursor: typeof body.nextSyncToken === "string" ? body.nextSyncToken : null,
    // 只有没带 syncToken 的首轮全量才是完整快照；增量页只含变更。
    snapshotComplete: nextPageToken == null && !input.cursor,
    etag: null,
    lastModified: null,
  };
}

async function syncTasks(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
  const params = new URLSearchParams({
    showCompleted: "true",
    showHidden: "true",
    showDeleted: "true",
    maxResults: String(TASKS_PAGE_SIZE),
  });
  // Tasks API 无 syncToken：updatedMin 走引擎游标做增量。
  if (input.cursor) params.set("updatedMin", input.cursor);
  if (input.pageToken) params.set("pageToken", input.pageToken);
  const url = `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(input.collection.remote_id)}/tasks?${params.toString()}`;
  const { body } = await getJson(ctx, url);
  const items = Array.isArray(body.items) ? (body.items as GoogleTaskItem[]) : [];
  const upserts: NormalizedTodo[] = [];
  const deletedRemoteKeys: string[] = [];
  let maxUpdated: string | null = null;
  for (const item of items) {
    if (!item.id) continue;
    if (item.deleted === true) {
      deletedRemoteKeys.push(item.id);
      continue;
    }
    if (item.updated && (maxUpdated == null || item.updated > maxUpdated)) maxUpdated = item.updated;
    const normalized = normalizedTodoOf(item);
    if (normalized) upserts.push(normalized);
  }
  const nextPageToken = typeof body.nextPageToken === "string" ? body.nextPageToken : null;
  return {
    upserts,
    deletedRemoteKeys,
    nextPageToken,
    nextCursor: nextPageToken == null ? maxUpdated ?? new Date(ctx.now).toISOString() : null,
    // 首轮（无 updatedMin）才是完整快照；增量页只含变更，不能触发缺失删除。
    snapshotComplete: nextPageToken == null && !input.cursor,
    etag: null,
    lastModified: null,
  };
}

export const googleProvider: AgendaProvider = {
  id: "google",
  label: "Google 日历与 Tasks",
  auth: {
    method: "oauth",
    note: "OAuth 2.0 + PKCE，最小只读 scope；client_id/secret 由管理员在面板登记，代码不内置凭据。",
  },
  capabilities: { calendar: true, todos: true, incremental: true, webhook: false },
  configFields: [],

  async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
    const out: RemoteCollection[] = [];
    const calendars = await getJson(ctx, CALENDAR_LIST_URL + "?maxResults=250");
    for (const item of Array.isArray(calendars.body.items) ? (calendars.body.items as Array<Record<string, unknown>>) : []) {
      if (typeof item.id !== "string" || !item.id) continue;
      out.push({
        remoteId: item.id,
        kind: "calendar",
        name: typeof item.summary === "string" && item.summary ? item.summary : item.id,
        color: typeof item.backgroundColor === "string" ? item.backgroundColor : null,
        timezone: typeof item.timeZone === "string" ? item.timeZone : null,
      });
    }
    const lists = await getJson(ctx, TASKS_LISTS_URL);
    for (const item of Array.isArray(lists.body.items) ? (lists.body.items as Array<Record<string, unknown>>) : []) {
      if (typeof item.id !== "string" || !item.id) continue;
      out.push({
        remoteId: item.id,
        kind: "todo",
        name: typeof item.title === "string" && item.title ? item.title : item.id,
      });
    }
    return out;
  },

  async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
    return input.collection.kind === "todo" ? syncTasks(ctx, input) : syncCalendar(ctx, input);
  },

  async checkConnection(ctx: ProviderContext) {
    try {
      const { response } = await getJson(ctx, CALENDAR_LIST_URL + "?maxResults=1");
      return { ok: response.ok, message: "HTTP " + response.status };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
    }
  },
};
