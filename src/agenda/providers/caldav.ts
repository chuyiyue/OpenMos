// CalDAV / iCloud 日历适配器（方案 §4、§5、§7.1、§12）：通用 CalDAV 客户端，
// 只接入不自建服务端。DAV 发现（/.well-known/caldav → principal → calendar-
// home-set）+ PROPFIND / REPORT（RFC 4791）；VEVENT 与 VTODO（RFC 5545）按服务
// supported-calendar-component-set 实际支持接入，iCloud 走应用专用密码。
//
// 增量口径（按服务实际能力，不假设都支持）：
//   - supported-report-set 声明 sync-collection（RFC 6578 webdav-sync）：用
//     sync-token 增量，404 状态行传播删除；token 失效（410）返回 cursorLost
//     交引擎清游标后安全重新全量。
//   - 不支持 sync-collection：显式降级为全量 calendar-query + getctag 未变更
//     判定（ctag 即集合 ETag），能力记录写进 agenda_sync_state.capability，
//     绝不假装支持增量。
//
// 删除传播：sync-collection 的 404 条目按资源 URL 回查本缓存行（remote_url 列）
// 得到稳定 remote key / remote_id 后进 deletedRemoteKeys，由引擎墓碑。
//
// 安全：仅 https 域名、逐跳重定向校验、响应大小上限、单轮事项上限，全部走
// src/agenda/http.ts 的出站层；凭据（用户名 + 应用密码 + 服务器地址）是
// VAULT_KEY enc1: 信封里的 JSON，运行时解密，不落日志不回传前端。
//
// 防循环：OpenMos 自己的聚合订阅 feed（/agenda/feed/:token.ics、
// /cal/:token.ics）不是 CalDAV 服务端，同步时也不会消费它；账户登记侧由
// accounts.ts 在入口直接拒绝这类地址。

import { parseIcs, parseIcsDateTime } from "../../calendar";
import { loadTrustedDomains } from "../accounts";
import {
  AgendaError,
  type NormalizedEvent,
  type NormalizedTodo,
  type ProviderContext,
  type RemoteCollection,
  type SyncInput,
  type SyncPage,
} from "../types";
import { agendaFetchSafe, assertSafeHttpsUrl, readBoundedText } from "../http";
import { normalizedEventOf } from "./ics";
import type { AgendaProvider } from "./provider";

// 单轮快照的事项上限：超出说明源异常，拒绝整轮而不是悄悄截断（与 ICS 同口径）。
export const CALDAV_MAX_ITEMS_PER_SNAPSHOT = 5000;

const CALDAV_HEADERS: Record<string, string> = {
  "user-agent": "OpenMos/0.1 agenda-caldav",
  accept: "application/xml, text/xml, text/calendar, */*",
};

// todo 集合的 remote_id 后缀：同一 CalDAV 日历可同时是 calendar 与 todo 集合，
// (account_id, kind, remote_id) 唯一键要求两种 kind 的 remote_id 不同。
const TODO_SUFFIX = "::vtodo";

export interface CalDavCredential {
  server_url: string;
  username: string;
  password: string;
}

export function parseCalDavCredential(raw: string | null): CalDavCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "");
  } catch {
    throw new AgendaError(400, "no_credential", "CalDAV 凭据缺失，请重新配置");
  }
  const cred = parsed as Partial<CalDavCredential>;
  if (typeof cred.server_url !== "string" || typeof cred.username !== "string" || typeof cred.password !== "string") {
    throw new AgendaError(400, "no_credential", "CalDAV 凭据缺失，请重新配置");
  }
  return { server_url: cred.server_url, username: cred.username, password: cred.password };
}

function basicAuthHeader(username: string, password: string): string {
  const bytes = new TextEncoder().encode(username + ":" + password);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "Basic " + btoa(binary);
}

// ---- 极简 XML 读取 -----------------------------------------------------------
// DAV multistatus 是机器生成的固定形态；这里只按本地名做定向读取，不做通用
// XML 解析、不展开外部实体、不解析任何数字字符引用。第三方文本（displayname、
// 事项内容）一律按纯文本处理，落库与前端渲染另有转义。

function xmlDecode(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// 取首个 <prefix:name ...>text</prefix:name> 的 text（可跨行）。
function xmlLocal(name: string): string {
  return "<(?:[A-Za-z0-9_-]+:)?" + name + "\\b[^>]*>";
}

function xmlTagText(xml: string, name: string): string | null {
  const match = new RegExp(xmlLocal(name) + "([\\s\\S]*?)</" + xmlLocal(name).slice(1), "i").exec(xml);
  return match ? xmlDecode(match[1] ?? "").trim() : null;
}

// 取自闭合或带体的元素原文（如 supported-report-set、resourcetype、calendar-data）。
function xmlTagRaw(xml: string, name: string): string | null {
  const open = new RegExp(xmlLocal(name), "i");
  const match = open.exec(xml);
  if (!match) return null;
  const start = match.index + match[0].length;
  const close = new RegExp("</" + xmlLocal(name).slice(1), "i").exec(xml.slice(start));
  return close ? xml.slice(start, start + close.index) : xml.slice(start);
}

export interface DavResponse {
  href: string;
  // response 级状态（sync-collection 删除条目是 404）。
  status: number | null;
  // propstat 200 的 prop 本地名 → 原文值。
  props: Record<string, string>;
}

// 解析 multistatus：按 response 分块，收集 200 propstat 的属性；非 200 的
// propstat 属性丢弃（含 404 删除条目：只有 response 级 status 有意义）。
export function parseMultiStatus(xml: string): DavResponse[] {
  const out: DavResponse[] = [];
  const responseRe = /<(?:[A-Za-z0-9_-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?response>/gi;
  let match: RegExpExecArray | null;
  while ((match = responseRe.exec(xml))) {
    const block = match[1] ?? "";
    const href = xmlTagText(block, "href");
    if (href == null) continue;
    let status: number | null = null;
    const statusMatch = /<(?:[A-Za-z0-9_-]+:)?status\b[^>]*>\s*HTTP\/[\d.]+\s+(\d+)/i.exec(block);
    if (statusMatch) status = Number(statusMatch[1]);
    const props: Record<string, string> = {};
    const propstatRe = /<(?:[A-Za-z0-9_-]+:)?propstat\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?propstat>/gi;
    let propstat: RegExpExecArray | null;
    while ((propstat = propstatRe.exec(block))) {
      const statBlock = propstat[1] ?? "";
      const statOk = /<(?:[A-Za-z0-9_-]+:)?status\b[^>]*>\s*HTTP\/[\d.]+\s+200/i.test(statBlock);
      if (!statOk) continue;
      const propRaw = xmlTagRaw(statBlock, "prop");
      if (!propRaw) continue;
      // 只取 prop 的直接子元素；闭合标签必须同名（反向引用），嵌套元素
      //（如 current-user-principal 里的 href）不会被误当子元素的边界。
      const propRe = /<(?:[A-Za-z0-9_-]+:)?([A-Za-z0-9_-]+)\b[^>]*\/>|<(?:[A-Za-z0-9_-]+:)?([A-Za-z0-9_-]+)\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?\2>/g;
      let prop: RegExpExecArray | null;
      while ((prop = propRe.exec(propRaw))) {
        const name = (prop[1] || prop[2] || "").toLowerCase();
        if (!name) continue;
        // 自闭合与带体都取原文；空元素值为 ""。
        props[name] = prop[3] ?? "";
      }
    }
    out.push({ href, status, props });
  }
  return out;
}

function hasComponent(props: Record<string, string>, component: string): boolean {
  const raw = props["supported-calendar-component-set"];
  if (raw == null) return false;
  return new RegExp('<(?:[A-Za-z0-9_-]+:)?comp\\b[^>]*name="' + component + '"', "i").test(raw);
}

function supportsSyncCollection(props: Record<string, string>): boolean {
  const raw = props["supported-report-set"];
  if (raw == null) return false;
  return new RegExp("<(?:[A-Za-z0-9_-]+:)?report\\b[^>]*>[\\s\\S]*?<(?:[A-Za-z0-9_-]+:)?sync-collection\\b", "i").test(raw);
}

function isCalendarResource(props: Record<string, string>): boolean {
  const raw = props["resourcetype"];
  if (raw == null) return false;
  return new RegExp("<(?:[A-Za-z0-9_-]+:)?calendar\\b", "i").test(raw);
}

function colorOf(props: Record<string, string>): string | null {
  const raw = props["calendar-color"];
  const match = raw != null ? /^(#[0-9a-fA-F]{6})/.exec(raw.trim()) : null;
  return match ? match[1] : null;
}

function resolveUrl(href: string, base: string | URL): string {
  const target = new URL(href, base);
  if (target.origin !== new URL(base).origin || target.username || target.password) throw new AgendaError(400, "ssrf", "拒绝跨源 CalDAV 地址");
  return target.href;
}

// ---- 出站请求 -----------------------------------------------------------------

const PROPFIND_ALL_BODY =
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<D:propfind xmlns:D="DAV:" xmlns:CAL="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:IC="http://apple.com/ns/ical/">' +
  "<D:prop>" +
  "<D:resourcetype/><D:displayname/><D:current-user-principal/><D:supported-report-set/>" +
  "<CAL:calendar-home-set/><CAL:supported-calendar-component-set/><IC:calendar-color/>" +
  "<CS:getctag/>" +
  "</D:prop></D:propfind>";

async function caldavRequest(
  ctx: ProviderContext,
  url: string,
  init: { method: string; depth?: string; body?: string },
): Promise<{ response: Response; finalUrl: URL }> {
  const cred = parseCalDavCredential(ctx.credential);
  const trustedDomains = await loadTrustedDomains(ctx.db);
  const headers: Record<string, string> = {
    ...CALDAV_HEADERS,
    authorization: basicAuthHeader(cred.username, cred.password),
  };
  if (init.depth != null) headers["depth"] = init.depth;
  if (init.body != null) headers["content-type"] = "application/xml; charset=utf-8";
  const asserted = assertSafeHttpsUrl(resolveUrl(url, cred.server_url), trustedDomains);
  return agendaFetchSafe(asserted.toString(), { method: init.method, headers, body: init.body }, {
    fetchImpl: ctx.fetchImpl,
    trustedDomains,
    validateTarget(target) { resolveUrl(target.href, asserted); },
  });
}

async function propfind(ctx: ProviderContext, url: string, depth: string): Promise<{ responses: DavResponse[]; finalUrl: URL; ok: boolean; status: number }> {
  const { response, finalUrl } = await caldavRequest(ctx, url, { method: "PROPFIND", depth, body: PROPFIND_ALL_BODY });
  if (response.status !== 207) return { responses: [], finalUrl, ok: false, status: response.status };
  const xml = await readBoundedText(response);
  return { responses: parseMultiStatus(xml), finalUrl, ok: true, status: 207 };
}

// ---- 发现 ---------------------------------------------------------------------

// DAV 发现阶梯（RFC 6764）：入口地址 PROPFIND 失败再试 /.well-known/caldav；
// 拿 principal 就补一跳 calendar-home-set；入口本身就是日历时直接单集合。
async function findCalendars(ctx: ProviderContext): Promise<Array<{ url: string; props: Record<string, string> }>> {
  const cred = parseCalDavCredential(ctx.credential);
  const entry = assertSafeHttpsUrl(cred.server_url).toString();
  const wellKnown = new URL("/.well-known/caldav", entry).toString();

  let probe = await propfind(ctx, entry, "0");
  if (!probe.ok) probe = await propfind(ctx, wellKnown, "0");
  if (!probe.ok) {
    throw new AgendaError(502, "server", "无法连接 CalDAV 服务（HTTP " + probe.status + "），请核对服务器地址与凭据");
  }

  const root = probe.responses[0]?.props ?? {};
  let homeUrl: string | null = null;
  const homeSetRaw = root["calendar-home-set"];
  if (homeSetRaw != null) {
    const href = xmlTagText(homeSetRaw, "href");
    if (href) homeUrl = resolveUrl(href, probe.finalUrl);
  }
  if (homeUrl == null) {
    const principalRaw = root["current-user-principal"];
    const principalHref = principalRaw != null ? xmlTagText(principalRaw, "href") : null;
    if (principalHref) {
      const principal = await propfind(ctx, resolveUrl(principalHref, probe.finalUrl), "0");
      const principalHome = principal.responses[0]?.props["calendar-home-set"];
      const homeHref = principalHome != null ? xmlTagText(principalHome, "href") : null;
      if (homeHref) homeUrl = resolveUrl(homeHref, principal.finalUrl);
    }
  }

  // 入口地址本身就是日历资源：不再走 home-set 列表，直接单集合。
  if (homeUrl == null && isCalendarResource(root)) {
    return [{ url: probe.finalUrl.toString(), props: root }];
  }
  // 一跳都没拿到 home-set：按入口地址尽力一搏（用户可能直接填了 home-set）。
  const listTarget = homeUrl ?? probe.finalUrl.toString();
  const list = await propfind(ctx, listTarget, "1");
  if (!list.ok) {
    throw new AgendaError(502, "server", "无法发现 CalDAV 日历（HTTP " + list.status + "）");
  }
  const calendars = list.responses.filter((item) => isCalendarResource(item.props));
  if (!calendars.length) {
    throw new AgendaError(502, "server", "CalDAV 服务上没有发现日历");
  }
  return calendars.map((item) => ({ url: resolveUrl(item.href, list.finalUrl), props: item.props }));
}

function collectionsOfCalendars(calendars: Array<{ url: string; props: Record<string, string> }>): RemoteCollection[] {
  const out: RemoteCollection[] = [];
  for (const calendar of calendars) {
    const name = xmlDecode(calendar.props["displayname"] ?? "").trim() || decodeURIComponent(calendar.url.split("/").filter(Boolean).pop() ?? "CalDAV");
    const color = colorOf(calendar.props);
    // VEVENT / VTODO 按服务声明的 supported-calendar-component-set 实际接入；
    // 未声明的服务按 VEVENT 处理（VTODO 支持与否会在同步轮的能力记录里如实标注）。
    const setKnown = calendar.props["supported-calendar-component-set"] != null;
    const supportsEvent = !setKnown || hasComponent(calendar.props, "VEVENT");
    const supportsTodo = setKnown && hasComponent(calendar.props, "VTODO");
    if (supportsEvent) {
      out.push({ remoteId: calendar.url, kind: "calendar", name: name.slice(0, 128), color });
    }
    if (supportsTodo) {
      out.push({ remoteId: calendar.url + TODO_SUFFIX, kind: "todo", name: name.slice(0, 128), color });
    }
  }
  return out;
}

// ---- VTODO 解析 --------------------------------------------------------------

function unfoldIcsLines(text: string): string[] {
  const lines: string[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length) {
      lines[lines.length - 1] += raw.slice(1);
    } else lines.push(raw);
  }
  return lines;
}

function splitProp(line: string): { name: string; params: Record<string, string>; value: string } | null {
  const colon = line.indexOf(":");
  if (colon === -1) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segments = head.split(";");
  const name = (segments[0] ?? "").toUpperCase();
  const params: Record<string, string> = {};
  for (const segment of segments.slice(1)) {
    const eq = segment.indexOf("=");
    if (eq > 0) params[segment.slice(0, eq).toUpperCase()] = segment.slice(eq + 1);
  }
  return { name, params, value };
}

function icsText(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

// 只解析待办需要的属性；区分仅日期截止与精确时间截止，不为日期型虚构时间。
export function parseVtodo(text: string, defaultTz: string): NormalizedTodo | null {
  let inTodo = false;
  let saw = false;
  let uid = "";
  let title = "";
  let note: string | null = null;
  let status: NormalizedTodo["status"] = "needs_action";
  let dueAt: number | null = null;
  let dueDate: string | null = null;
  let completedAt: number | null = null;
  let parent: string | null = null;
  let lastModified: number | null = null;

  for (const line of unfoldIcsLines(text)) {
    const upper = line.toUpperCase();
    if (upper.startsWith("BEGIN:VTODO")) {
      inTodo = true;
      saw = true;
      continue;
    }
    if (upper.startsWith("END:VTODO")) {
      inTodo = false;
      continue;
    }
    if (!inTodo) continue;
    const prop = splitProp(line);
    if (!prop) continue;
    if (prop.name === "UID") uid = prop.value.trim();
    else if (prop.name === "SUMMARY") title = icsText(prop.value).trim();
    else if (prop.name === "DESCRIPTION") note = icsText(prop.value);
    else if (prop.name === "STATUS") {
      if (prop.value.trim().toUpperCase() === "COMPLETED") status = "completed";
      else if (prop.value.trim().toUpperCase() === "CANCELLED") status = "cancelled";
    } else if (prop.name === "COMPLETED") {
      const parsed = parseIcsDateTime(prop.value, prop.params, "UTC");
      completedAt = parsed ? parsed.ms : null;
    } else if (prop.name === "DUE") {
      const parsed = parseIcsDateTime(prop.value, prop.params, defaultTz);
      if (parsed) {
        if (parsed.allDay) dueDate = new Date(parsed.ms).toISOString().slice(0, 10);
        else dueAt = parsed.ms;
      }
    } else if (prop.name === "RELATED-TO") parent = prop.value.trim();
    else if (prop.name === "LAST-MODIFIED") {
      const parsed = parseIcsDateTime(prop.value, prop.params, "UTC");
      lastModified = parsed ? parsed.ms : null;
    }
  }
  if (!saw || !uid) return null;
  return {
    kind: "todo",
    remoteId: uid,
    remoteKey: uid,
    title: title || "(无标题)",
    note,
    status,
    dueAt,
    dueDate,
    completedAt,
    parentRemoteId: parent,
    remoteUrl: null,
    remoteUpdatedAt: lastModified,
  };
}

// ---- 标准化 -------------------------------------------------------------------

function eventInWindow(item: NormalizedEvent, windowFromMs: number, windowToMs: number): boolean {
  if (item.rrule || item.rdates.length > 0) return item.startsAt <= windowToMs;
  return item.endsAt >= windowFromMs && item.startsAt <= windowToMs;
}

// calendar-data（一个资源 = 一个 VCALENDAR，内含一个 VEVENT 或 VTODO）。
function itemsOfResource(
  resourceUrl: string,
  calendarData: string,
  input: SyncInput,
  kind: "calendar" | "todo",
): { events: NormalizedEvent[]; todos: NormalizedTodo[] } {
  const events: NormalizedEvent[] = [];
  const todos: NormalizedTodo[] = [];
  if (kind === "calendar") {
    for (const parsed of parseIcs(calendarData, input.collection.timezone)) {
      const item = { ...normalizedEventOf(parsed), remoteUrl: resourceUrl };
      if (eventInWindow(item, input.windowFromMs, input.windowToMs)) events.push(item);
    }
  } else {
    const todo = parseVtodo(calendarData, input.collection.timezone);
    if (todo) todos.push({ ...todo, remoteUrl: resourceUrl });
  }
  return { events, todos };
}

// sync-collection 的 404 条目按资源 URL 回查缓存行拿稳定 key：
// 事件墓碑按 remote_key，待办墓碑按 remote_id（与引擎口径一致）。
async function deletionKeysOf(ctx: ProviderContext, collectionId: string, kind: "calendar" | "todo", urls: string[]): Promise<string[]> {
  if (!urls.length) return [];
  const marks = urls.map(() => "?").join(", ");
  const table = kind === "todo" ? "agenda_todos" : "agenda_events";
  const column = kind === "todo" ? "remote_id" : "remote_key";
  const bound = ctx.db.prepare(
    `SELECT ${column} AS key FROM ${table} WHERE collection_id = ? AND remote_url IN (${marks})`,
  ).bind(collectionId, ...urls);
  const result = (await bound.all<{ key: string }>()) as { results?: Array<{ key: string }> };
  return (result.results ?? []).map((row) => row.key).filter(Boolean);
}

function syncTokenOf(xml: string): string | null {
  // 顶层 <D:sync-token>，可能带体或自闭合。
  const match = /<(?:[A-Za-z0-9_-]+:)?sync-token\b([^>]*)>(?:([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?sync-token>)?/i.exec(xml);
  if (!match) return null;
  const value = match[2] != null ? xmlDecode(match[2]).trim() : "";
  return value || null;
}

// ---- 适配器 -------------------------------------------------------------------

export const caldavProvider: AgendaProvider = {
  id: "caldav",
  label: "CalDAV（含 iCloud 日历）",
  auth: {
    method: "credentials",
    note: "服务器地址 + 用户名 + 应用专用密码（iCloud 在 appleid.apple.com 生成）；凭据加密保存，接口不回显",
  },
  capabilities: { calendar: true, todos: true, incremental: true, webhook: false },
  configFields: [
    {
      key: "server_url",
      label: "CalDAV 服务器地址",
      type: "url",
      secret: false,
      required: true,
      help: "https:// 开头；可填服务器根地址，发现会自动走 /.well-known/caldav",
    },
    { key: "username", label: "用户名", type: "text", secret: false, required: true, help: "iCloud 用 Apple ID 邮箱" },
    {
      key: "password",
      label: "应用专用密码",
      type: "password",
      secret: true,
      required: true,
      help: "iCloud 需用应用专用密码，不能用 Apple ID 主密码",
    },
  ],

  async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
    const calendars = await findCalendars(ctx);
    return collectionsOfCalendars(calendars);
  },

  async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
    const kind = input.collection.kind === "todo" ? "todo" : "calendar";
    const calendarUrl = assertSafeHttpsUrl(input.collection.remote_id.replace(/::vtodo$/, "")).toString();

    // 每轮先探能力（一次 Depth:0 PROPFIND）：sync-collection 支持与否决定增量
    // 还是显式降级，结果如实写进 capability，不假装支持。
    const probe = await propfind(ctx, calendarUrl, "0");
    if (!probe.ok) throw new AgendaError(502, "server", "CalDAV 集合不可读（HTTP " + probe.status + "）");
    const props = probe.responses[0]?.props ?? {};
    const ctag = xmlDecode(props["getctag"] ?? "").trim() || null;
    const syncSupported = supportsSyncCollection(props);
    const vtodoHere = kind === "todo";

    if (syncSupported) {
      const tokenXml = input.cursor ? "<D:sync-token>" + input.cursor.replace(/[<>]/g, "") + "</D:sync-token>" : "";
      const body =
        '<?xml version="1.0" encoding="utf-8"?>' +
        '<D:sync-collection xmlns:D="DAV:" xmlns:CAL="urn:ietf:params:xml:ns:caldav">' +
        tokenXml +
        "<D:sync-level>1</D:sync-level>" +
        "<D:prop><D:getetag/><CAL:calendar-data/></D:prop>" +
        "</D:sync-collection>";
      const { response } = await caldavRequest(ctx, calendarUrl, { method: "REPORT", depth: "1", body });
      // token 失效（RFC 6578 410）：清游标，下一轮安全重新全量。
      if (response.status === 410) {
        return {
          upserts: [], deletedRemoteKeys: [], nextPageToken: null, nextCursor: null,
          snapshotComplete: false, cursorLost: true,
          capabilities: capabilityOf(true, "sync-token", vtodoHere),
          etag: input.etag, lastModified: input.lastModified,
        };
      }
      if (response.status !== 207) {
        throw new AgendaError(502, "server", "CalDAV 同步 REPORT 失败（HTTP " + response.status + "）");
      }
      const xml = await readBoundedText(response);
      const responses = parseMultiStatus(xml);
      const upserts = [];
      const deletedUrls: string[] = [];
      for (const item of responses) {
        const resourceUrl = resolveUrl(item.href, calendarUrl);
        if (item.status === 404) {
          deletedUrls.push(resourceUrl);
          continue;
        }
        const calendarData = item.props["calendar-data"];
        if (calendarData == null) continue;
        const { events, todos } = itemsOfResource(resourceUrl, calendarData, input, kind);
        upserts.push(...events, ...todos);
      }
      if (upserts.length > CALDAV_MAX_ITEMS_PER_SNAPSHOT) {
        throw new AgendaError(413, "parse", "CalDAV 条目数超出单轮上限（" + CALDAV_MAX_ITEMS_PER_SNAPSHOT + "）");
      }
      const deletedRemoteKeys = await deletionKeysOf(ctx, input.collection.id, kind, deletedUrls);
      const newToken = syncTokenOf(xml);
      return {
        upserts,
        deletedRemoteKeys,
        nextPageToken: null,
        // 首轮（无游标）的 sync-collection 是完整快照；增量页只含变更，必须
        // snapshotComplete=false，让引擎不做缺失删除。
        nextCursor: newToken ?? input.cursor,
        snapshotComplete: input.cursor == null,
        capabilities: capabilityOf(true, "sync-token", vtodoHere),
        etag: input.etag,
        lastModified: input.lastModified,
      };
    }

    // 显式降级：全量 calendar-query + getctag 未变更判定（ctag 即集合 ETag）。
    if (ctag != null && input.etag != null && ctag === input.etag) {
      return {
        upserts: [], deletedRemoteKeys: [], nextPageToken: null, nextCursor: input.cursor,
        snapshotComplete: true, unchanged: true,
        capabilities: capabilityOf(false, "etag-full", vtodoHere),
        etag: input.etag, lastModified: input.lastModified,
      };
    }
    const component = kind === "todo" ? "VTODO" : "VEVENT";
    const body =
      '<?xml version="1.0" encoding="utf-8"?>' +
      '<CAL:calendar-query xmlns:D="DAV:" xmlns:CAL="urn:ietf:params:xml:ns:caldav">' +
      "<D:prop><D:getetag/><CAL:calendar-data/></D:prop>" +
      '<CAL:filter><CAL:comp-filter name="VCALENDAR">' +
      '<CAL:comp-filter name="' + component + '"/>' +
      "</CAL:comp-filter></CAL:filter>" +
      "</CAL:calendar-query>";
    const { response } = await caldavRequest(ctx, calendarUrl, { method: "REPORT", depth: "1", body });
    if (response.status !== 207) {
      throw new AgendaError(502, "server", "CalDAV 查询 REPORT 失败（HTTP " + response.status + "）");
    }
    const xml = await readBoundedText(response);
    const upserts = [];
    for (const item of parseMultiStatus(xml)) {
      const calendarData = item.props["calendar-data"];
      if (calendarData == null) continue;
      const { events, todos } = itemsOfResource(resolveUrl(item.href, calendarUrl), calendarData, input, kind);
      upserts.push(...events, ...todos);
    }
    if (upserts.length > CALDAV_MAX_ITEMS_PER_SNAPSHOT) {
      throw new AgendaError(413, "parse", "CalDAV 条目数超出单轮上限（" + CALDAV_MAX_ITEMS_PER_SNAPSHOT + "）");
    }
    return {
      upserts,
      deletedRemoteKeys: [],
      nextPageToken: null,
      // 全量查询是完整快照：缺失删除靠 generation 墓碑完成。
      nextCursor: input.cursor,
      snapshotComplete: true,
      capabilities: capabilityOf(false, "etag-full", vtodoHere),
      etag: ctag,
      lastModified: null,
    };
  },

  async checkConnection(ctx: ProviderContext) {
    try {
      const calendars = await findCalendars(ctx);
      return { ok: true, message: "发现 " + calendars.length + " 个日历" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
    }
  },
};

function capabilityOf(incremental: boolean, mode: "sync-token" | "etag-full", vtodo: boolean): string {
  return JSON.stringify({ provider: "caldav", incremental, mode, vtodo });
}
