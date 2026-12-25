// Agenda 共用日历工具（旧「任务与日历」系统已下线，本文件只留纯函数）：
// 时区转换（Intl，无 tz 数据库依赖）、RRULE 解析与实例展开、ICS 解析
// （Agenda 的 ICS 数据源在用）。无 DB 访问、无镜像同步、无 feed token、
// 无审计。EventRow/Instance 是展开层的数据形状，Agenda 行垫成此形状复用。
// 时间一律 epoch 毫秒；重复事件在原 tzid 下展开，DST 不漂移。

import { StatusError } from "./util";

export class CalError extends StatusError {}

export interface EventRow {
  id: string;
  calendar_id: string;
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: number;
  ends_at: number;
  tzid: string;
  all_day: number;
  rrule: string | null;
  exdates: string | null;
  rdates: string | null;
  recurrence_of: string | null;
  recurrence_id: number | null;
  status: string;
  etag: number;
  source: string;
  created_by: string | null;
  external_id: string | null;
  content_hash: string | null;
  tags_json: string | null;
  ai_status: string | null;
  related_json: string | null;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface Instance {
  eventId: string;
  masterId: string;
  calendarId: string;
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  startMs: number;
  endMs: number;
  tzid: string;
  allDay: boolean;
  status: string;
  isException: boolean;
  recurring: boolean;
  source: string;
  etag: number;
}

const MAX_WINDOW_MS = 395 * 24 * 60 * 60 * 1000; // 13 months
const MAX_INSTANCES_PER_EVENT = 1000;
const MAX_GENERATED = 10000;

export function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

export function parseIsoInstant(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : null;
}

export function parseIsoList(value: unknown): number[] | null {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const out: number[] = [];
  for (const item of value) {
    const ms = typeof item === "number" ? item : parseIsoInstant(item);
    if (ms == null || !Number.isFinite(ms)) return null;
    out.push(ms);
  }
  return out;
}

function parseMsList(json: string | null): number[] {
  if (!json) return [];
  try {
    const value = JSON.parse(json) as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
  } catch {
    return [];
  }
}

function validTimezone(tzid: string): boolean {
  if (!tzid) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tzid });
    return true;
  } catch {
    return false;
  }
}

export function requireTimezone(tzid: string): string {
  if (!validTimezone(tzid)) throw new CalError(400, "时区不正确：" + tzid);
  return tzid;
}

// ---------------------------------------------------------------------------
// Timezone conversion built on Intl (no tz database dependency).

interface LocalParts {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  dow: number; // ISO: 1 = Monday .. 7 = Sunday
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(tzid: string): Intl.DateTimeFormat {
  let cached = dtfCache.get(tzid);
  if (!cached) {
    cached = new Intl.DateTimeFormat("en-US", {
      timeZone: tzid,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    dtfCache.set(tzid, cached);
  }
  return cached;
}

const DOW_FROM_SHORT: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function utcToLocalParts(ms: number, tzid: string): LocalParts {
  const parts = dtf(tzid).formatToParts(new Date(ms));
  const bag: Record<string, string> = {};
  for (const part of parts) bag[part.type] = part.value;
  return {
    y: Number(bag.year),
    mo: Number(bag.month),
    d: Number(bag.day),
    h: Number(bag.hour) % 24,
    mi: Number(bag.minute),
    s: Number(bag.second),
    dow: DOW_FROM_SHORT[bag.weekday ?? ""] ?? 1,
  };
}

function tzOffsetMs(utcMs: number, tzid: string): number {
  const p = utcToLocalParts(utcMs, tzid);
  const localAsUtc = Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s);
  return localAsUtc - Math.floor(utcMs / 1000) * 1000;
}

export function localToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tzid: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  let utc = guess - tzOffsetMs(guess, tzid);
  utc = guess - tzOffsetMs(utc, tzid);
  return utc;
}
function addDays(y: number, mo: number, d: number, days: number): { y: number; mo: number; d: number } {
  const t = new Date(Date.UTC(y, mo - 1, d + days));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

function daysInMonth(y: number, mo: number): number {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function isoDowOfDate(y: number, mo: number, d: number): number {
  const js = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
  return js === 0 ? 7 : js;
}

// ---------------------------------------------------------------------------
// RRULE: parse + expand the common subset (FREQ / INTERVAL / COUNT / UNTIL /
// BYDAY / BYMONTHDAY / BYMONTH). Anything else in the rule is ignored.

export interface RRule {
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";
  interval: number;
  count: number | null;
  untilMs: number | null;
  untilDate: { y: number; mo: number; d: number } | null;
  byday: Array<{ ord: number | null; dow: number }>;
  bymonthday: number[];
  bymonth: number[];
}

const DOW_FROM_CODE: Record<string, number> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };

export function parseRRule(text: string): RRule {
  const rule: RRule = { freq: "DAILY", interval: 1, count: null, untilMs: null, untilDate: null, byday: [], bymonthday: [], bymonth: [] };
  let freqSeen = false;
  for (const part of text.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const key = part.slice(0, eq).trim().toUpperCase();
    const value = part.slice(eq + 1).trim();
    if (key === "FREQ") {
      const freq = value.toUpperCase();
      if (freq !== "DAILY" && freq !== "WEEKLY" && freq !== "MONTHLY" && freq !== "YEARLY") {
        throw new CalError(400, "暂不支持的重复频率：" + value);
      }
      rule.freq = freq;
      freqSeen = true;
    } else if (key === "INTERVAL") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 1) rule.interval = Math.floor(n);
    } else if (key === "COUNT") {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 1) rule.count = Math.floor(n);
    } else if (key === "UNTIL") {
      const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
      if (dateOnly) {
        rule.untilDate = { y: Number(dateOnly[1]), mo: Number(dateOnly[2]), d: Number(dateOnly[3]) };
      } else {
        const parsed = parseIcsDateTime(value, {}, "UTC");
        if (parsed) rule.untilMs = parsed.ms;
      }
    } else if (key === "BYDAY") {
      for (const token of value.split(",")) {
        const match = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(token.trim().toUpperCase());
        if (!match) continue;
        const dow = DOW_FROM_CODE[match[2] ?? ""];
        if (!dow) continue;
        rule.byday.push({ ord: match[1] ? Number(match[1]) : null, dow });
      }
    } else if (key === "BYMONTHDAY") {
      for (const token of value.split(",")) {
        const n = Number(token.trim());
        if (Number.isFinite(n) && n !== 0) rule.bymonthday.push(n);
      }
    } else if (key === "BYMONTH") {
      for (const token of value.split(",")) {
        const n = Number(token.trim());
        if (Number.isFinite(n) && n >= 1 && n <= 12) rule.bymonth.push(n);
      }
    }
  }
  if (!freqSeen) throw new CalError(400, "重复规则缺少 FREQ");
  return rule;
}

interface LocalDateTime {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function monthDays(y: number, mo: number, rule: RRule, start: LocalParts): number[] {
  const dim = daysInMonth(y, mo);
  const days = new Set<number>();
  if (rule.bymonthday.length) {
    for (const raw of rule.bymonthday) {
      const day = raw > 0 ? raw : dim + raw + 1;
      if (day >= 1 && day <= dim) days.add(day);
    }
  } else if (rule.byday.length) {
    for (const item of rule.byday) {
      if (item.ord == null) {
        for (let d = 1; d <= dim; d++) if (isoDowOfDate(y, mo, d) === item.dow) days.add(d);
      } else if (item.ord > 0) {
        let seen = 0;
        for (let d = 1; d <= dim; d++) {
          if (isoDowOfDate(y, mo, d) === item.dow) {
            seen++;
            if (seen === item.ord) days.add(d);
          }
        }
      } else {
        let seen = 0;
        for (let d = dim; d >= 1; d--) {
          if (isoDowOfDate(y, mo, d) === item.dow) {
            seen++;
            if (seen === -item.ord) days.add(d);
          }
        }
      }
    }
  } else if (start.d <= dim) {
    days.add(start.d);
  }
  return [...days].sort((a, b) => a - b);
}

// Generates the series' local start times in chronological order. Stops at
// COUNT / UNTIL / stopAfterUtcMs, with a hard generation cap.
function* seriesStarts(ev: EventRow, tzid: string, stopAfterUtcMs: number): Generator<LocalDateTime> {
  if (!ev.rrule) return;
  const rule = parseRRule(ev.rrule);
  const start = ev.all_day ? utcToLocalParts(ev.starts_at, "UTC") : utcToLocalParts(ev.starts_at, tzid);
  const time = { h: start.h, mi: start.mi, s: start.s };
  let produced = 0;
  let generated = 0;

  const accept = (cand: LocalDateTime): boolean => {
    // Returns false when generation must stop entirely.
    generated++;
    if (generated > MAX_GENERATED) return false;
    if (rule.bymonth.length && !rule.bymonth.includes(cand.mo)) return true;
    if (rule.freq === "DAILY" || rule.freq === "WEEKLY") {
      if (rule.bymonthday.length) {
        const dim = daysInMonth(cand.y, cand.mo);
        const ok = rule.bymonthday.some((raw) => (raw > 0 ? raw : dim + raw + 1) === cand.d);
        if (!ok) return true;
      }
      if ((rule.freq === "DAILY" || rule.byday.some((b) => b.ord != null)) && rule.byday.length && rule.freq === "DAILY") {
        if (!rule.byday.some((b) => b.dow === isoDowOfDate(cand.y, cand.mo, cand.d))) return true;
      }
    }
    if (rule.untilDate) {
      const cmp = cand.y * 10000 + cand.mo * 100 + cand.d;
      const until = rule.untilDate.y * 10000 + rule.untilDate.mo * 100 + rule.untilDate.d;
      if (cmp > until) return false;
    }
    const utcMs = ev.all_day
      ? Date.UTC(cand.y, cand.mo - 1, cand.d)
      : localToUtc(cand.y, cand.mo, cand.d, cand.h, cand.mi, cand.s, tzid);
    if (rule.untilMs != null && utcMs > rule.untilMs) return false;
    if (utcMs > stopAfterUtcMs) return false;
    return true;
  };

  if (rule.freq === "DAILY") {
    for (let i = 0; ; i++) {
      const date = addDays(start.y, start.mo, start.d, i * rule.interval);
      const cand = { ...date, ...time };
      if (!accept(cand)) return;
      produced++;
      yield cand;
      if (rule.count != null && produced >= rule.count) return;
    }
  } else if (rule.freq === "WEEKLY") {
    const startDow = isoDowOfDate(start.y, start.mo, start.d);
    const monday = addDays(start.y, start.mo, start.d, -(startDow - 1));
    const dows = rule.byday.length ? [...new Set(rule.byday.map((b) => b.dow))].sort((a, b) => a - b) : [startDow];
    for (let w = 0; ; w++) {
      const weekBase = addDays(monday.y, monday.mo, monday.d, w * rule.interval * 7);
      let stopped = false;
      for (const dow of dows) {
        const date = addDays(weekBase.y, weekBase.mo, weekBase.d, dow - 1);
        const cand = { ...date, ...time };
        const candUtc = ev.all_day
          ? Date.UTC(cand.y, cand.mo - 1, cand.d)
          : localToUtc(cand.y, cand.mo, cand.d, cand.h, cand.mi, cand.s, tzid);
        if (candUtc < ev.starts_at) continue;
        if (!accept(cand)) {
          stopped = true;
          break;
        }
        produced++;
        yield cand;
        if (rule.count != null && produced >= rule.count) return;
      }
      if (stopped) return;
    }
  } else if (rule.freq === "MONTHLY") {
    for (let m = 0; ; m++) {
      const totalMonths = start.y * 12 + (start.mo - 1) + m * rule.interval;
      const y = Math.floor(totalMonths / 12);
      const mo = (totalMonths % 12) + 1;
      let stopped = false;
      for (const day of monthDays(y, mo, rule, start)) {
        const cand = { y, mo, d: day, ...time };
        const candUtc = ev.all_day
          ? Date.UTC(y, mo - 1, day)
          : localToUtc(y, mo, day, cand.h, cand.mi, cand.s, tzid);
        if (candUtc < ev.starts_at) continue;
        if (!accept(cand)) {
          stopped = true;
          break;
        }
        produced++;
        yield cand;
        if (rule.count != null && produced >= rule.count) return;
      }
      if (stopped) return;
    }
  } else {
    // YEARLY
    for (let yy = 0; ; yy++) {
      const y = start.y + yy * rule.interval;
      const months = rule.bymonth.length ? [...rule.bymonth].sort((a, b) => a - b) : [start.mo];
      let stopped = false;
      for (const mo of months) {
        for (const day of monthDays(y, mo, rule, start)) {
          const cand = { y, mo, d: day, ...time };
          const candUtc = ev.all_day
            ? Date.UTC(y, mo - 1, day)
            : localToUtc(y, mo, day, cand.h, cand.mi, cand.s, tzid);
          if (candUtc < ev.starts_at) continue;
          if (!accept(cand)) {
            stopped = true;
            break;
          }
          produced++;
          yield cand;
          if (rule.count != null && produced >= rule.count) return;
        }
        if (stopped) break;
      }
      if (stopped) return;
    }
  }
}

// Expands one master event into instances overlapping [fromMs, toMs).
// Exceptions are merged by listInstances, not here.
export function expandMaster(ev: EventRow, fromMs: number, toMs: number, exceptionIds: Set<number>): Instance[] {
  const tzid = ev.tzid || "UTC";
  const duration = ev.ends_at - ev.starts_at;
  const exdates = new Set(parseMsList(ev.exdates));
  const out: Instance[] = [];
  const pushInstance = (startMs: number) => {
    if (out.length >= MAX_INSTANCES_PER_EVENT) return;
    if (startMs + duration <= fromMs || startMs >= toMs) return;
    if (exdates.has(startMs)) return;
    if (exceptionIds.has(startMs)) return;
    out.push({
      eventId: ev.id,
      masterId: ev.id,
      calendarId: ev.calendar_id,
      uid: ev.uid,
      title: ev.title,
      description: ev.description,
      location: ev.location,
      startMs,
      endMs: startMs + duration,
      tzid: ev.tzid,
      allDay: ev.all_day === 1,
      status: ev.status,
      isException: false,
      recurring: Boolean(ev.rrule),
      source: ev.source,
      etag: ev.etag,
    });
  };
  if (!ev.rrule) {
    pushInstance(ev.starts_at);
  } else {
    for (const cand of seriesStarts(ev, tzid, toMs)) {
      const startMs = ev.all_day
        ? Date.UTC(cand.y, cand.mo - 1, cand.d)
        : localToUtc(cand.y, cand.mo, cand.d, cand.h, cand.mi, cand.s, tzid);
      if (startMs + duration > fromMs) pushInstance(startMs);
      if (out.length >= MAX_INSTANCES_PER_EVENT) break;
    }
  }
  for (const extra of parseMsList(ev.rdates)) pushInstance(extra);
  out.sort((a, b) => a.startMs - b.startMs);
  return out;
}

// ---------------------------------------------------------------------------

// ICS parse（Agenda ICS 数据源用；旧系统的 ICS 生成/导入已下线）。

export interface IcsDateTime {
  ms: number;
  tzid: string;
  allDay: boolean;
}

export function parseIcsDateTime(value: string, params: Record<string, string>, defaultTz: string): IcsDateTime | null {
  const dateOnly = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (dateOnly) {
    return { ms: Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])), tzid: "", allDay: true };
  }
  const timed = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/.exec(value);
  if (!timed) return null;
  const y = Number(timed[1]);
  const mo = Number(timed[2]);
  const d = Number(timed[3]);
  const h = Number(timed[4]);
  const mi = Number(timed[5]);
  const s = Number(timed[6]);
  if (timed[7] === "Z") return { ms: Date.UTC(y, mo - 1, d, h, mi, s), tzid: "UTC", allDay: false };
  const tzid = params.TZID && validTimezone(params.TZID) ? params.TZID : defaultTz;
  return { ms: localToUtc(y, mo, d, h, mi, s, tzid), tzid, allDay: false };
}

function parseIcsDurationMs(value: string): number | null {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(value.trim());
  if (!match) return null;
  const sign = match[1] === "-" ? -1 : 1;
  const total =
    (Number(match[2] ?? 0) * 7 * 24 * 3600 + Number(match[3] ?? 0) * 24 * 3600 +
      Number(match[4] ?? 0) * 3600 + Number(match[5] ?? 0) * 60 + Number(match[6] ?? 0)) * 1000;
  return sign * total;
}

function icsUnescape(value: string): string {
  return value.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
}

function icsEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/,/g, "\\,").replace(/;/g, "\\;");
}

export interface ParsedEvent {
  uid: string;
  title: string;
  description: string | null;
  location: string | null;
  startsAt: number;
  endsAt: number;
  tzid: string;
  allDay: boolean;
  rrule: string | null;
  exdates: number[];
  rdates: number[];
  recurrenceId: number | null;
  status: string;
}

export function parseIcs(text: string, defaultTz: string): ParsedEvent[] {
  const rawLines = text.split(/\r\n|\r|\n/);
  const lines: string[] = [];
  for (const raw of rawLines) {
    if ((raw.startsWith(" ") || raw.startsWith("\t")) && lines.length) {
      lines[lines.length - 1] += raw.slice(1);
    } else lines.push(raw);
  }
  const events: ParsedEvent[] = [];
  let current: Record<string, Array<{ value: string; params: Record<string, string> }>> | null = null;
  const pushProp = (name: string, value: string, params: Record<string, string>) => {
    if (!current) return;
    const list = current[name] ?? [];
    list.push({ value, params });
    current[name] = list;
  };
  for (const line of lines) {
    const upper = line.toUpperCase();
    if (upper.startsWith("BEGIN:VEVENT")) {
      current = {};
      continue;
    }
    if (upper.startsWith("END:VEVENT")) {
      if (current) {
        const parsed = finishParsedEvent(current, defaultTz);
        if (parsed) events.push(parsed);
      }
      current = null;
      continue;
    }
    if (!current) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const segments = head.split(";");
    const name = (segments[0] ?? "").toUpperCase();
    const params: Record<string, string> = {};
    for (const segment of segments.slice(1)) {
      const eq = segment.indexOf("=");
      if (eq > 0) params[segment.slice(0, eq).toUpperCase()] = segment.slice(eq + 1);
    }
    pushProp(name, value, params);
  }
  return events;
}

function firstProp(
  props: Record<string, Array<{ value: string; params: Record<string, string> }>>,
  name: string,
): { value: string; params: Record<string, string> } | null {
  const list = props[name];
  return list && list.length ? list[0]! : null;
}

function finishParsedEvent(
  props: Record<string, Array<{ value: string; params: Record<string, string> }>>,
  defaultTz: string,
): ParsedEvent | null {
  const uidProp = firstProp(props, "UID");
  const startProp = firstProp(props, "DTSTART");
  if (!startProp) return null;
  const start = parseIcsDateTime(startProp.value.trim(), startProp.params, defaultTz);
  if (!start) return null;
  let endMs: number;
  const endProp = firstProp(props, "DTEND");
  const durationProp = firstProp(props, "DURATION");
  if (endProp) {
    const end = parseIcsDateTime(endProp.value.trim(), endProp.params, defaultTz);
    endMs = end ? end.ms : start.ms;
  } else if (durationProp) {
    const duration = parseIcsDurationMs(durationProp.value);
    endMs = start.ms + (duration ?? 0);
  } else {
    endMs = start.ms + (start.allDay ? 24 * 60 * 60 * 1000 : 60 * 60 * 1000);
  }
  const collectDates = (name: string): number[] => {
    const out: number[] = [];
    for (const prop of props[name] ?? []) {
      for (const piece of prop.value.split(",")) {
        const parsed = parseIcsDateTime(piece.trim(), prop.params, start.tzid || defaultTz);
        if (parsed) out.push(parsed.ms);
      }
    }
    return out;
  };
  const recurrenceProp = firstProp(props, "RECURRENCE-ID");
  const recurrence = recurrenceProp ? parseIcsDateTime(recurrenceProp.value.trim(), recurrenceProp.params, start.tzid || defaultTz) : null;
  const rruleProp = firstProp(props, "RRULE");
  let rrule: string | null = null;
  if (rruleProp) {
    try {
      parseRRule(rruleProp.value.trim());
      rrule = rruleProp.value.trim();
    } catch {
      rrule = null;
    }
  }
  const statusProp = firstProp(props, "STATUS");
  return {
    uid: uidProp ? uidProp.value.trim() : "",
    title: icsUnescape(firstProp(props, "SUMMARY")?.value ?? "").trim() || "（无标题）",
    description: firstProp(props, "DESCRIPTION") ? icsUnescape(firstProp(props, "DESCRIPTION")!.value) : null,
    location: firstProp(props, "LOCATION") ? icsUnescape(firstProp(props, "LOCATION")!.value) : null,
    startsAt: start.ms,
    endsAt: endMs,
    tzid: start.allDay ? "" : start.tzid,
    allDay: start.allDay,
    rrule,
    exdates: collectDates("EXDATE"),
    rdates: collectDates("RDATE"),
    recurrenceId: recurrence ? recurrence.ms : null,
    status: statusProp && statusProp.value.trim().toUpperCase() === "CANCELLED" ? "cancelled" : "confirmed",
  };
}

function foldLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (currentBytes + bytes > limit) {
      parts.push(current);
      current = ch;
      currentBytes = bytes;
      limit = 74;
    } else {
      current += ch;
      currentBytes += bytes;
    }
  }
  if (current) parts.push(current);
  return parts.join("\r\n ");
}

function formatIcsDateTime(ms: number, tzid: string, allDay: boolean): string {
  if (allDay) {
    const d = new Date(ms);
    const pad = (n: number) => String(n).padStart(2, "0");
    return ";VALUE=DATE:" + d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate());
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  if (tzid && tzid !== "UTC" && validTimezone(tzid)) {
    const p = utcToLocalParts(ms, tzid);
    return ";TZID=" + tzid + ":" + p.y + pad(p.mo) + pad(p.d) + "T" + pad(p.h) + pad(p.mi) + pad(p.s);
  }
  const d = new Date(ms);
  return ":" + d.getUTCFullYear() + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()) + "T" + pad(d.getUTCHours()) + pad(d.getUTCMinutes()) + pad(d.getUTCSeconds()) + "Z";
}
