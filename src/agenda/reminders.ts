// 提醒调度（P0-C）：规则三级（单事项 > 数据源 > 全局）、持久化 job、租约、
// 幂等键、有限重试与失败记录；发送前复查事项状态、规则与同步新鲜度。
//
// 口径：
//   - 规则合并是「替换」不是叠加：事项有任一启用规则就用事项级，否则看
//     集合级，再看全局；集合 reminder_enabled=0 或账户/集合停用时全部停发。
//   - 全天事件与日期型待办：以规则时区（缺省显示时区）+ 当地时间（缺省
//     09:00，settings 可改）换算为锚点，再减 offset；跨时区/夏令时全走
//     IANA 时区换算（复用 src/calendar.ts 的 localToUtc）。
//   - 变更撤销：重算先撤销该事项全部未发送任务再按新值重建；已发送记录
//     保留（delivery_log 不删）。payload_version 用事项 updated_at，发送
//     前不匹配的任务直接作废。
//   - 补发窗口：超过 AGENDA_JOB_CATCHUP_MS 的过期任务不再补发（标记取消
//     并留 skipped 记录），不无限重试；渠道失败重试上限 3 次，之后标
//     failed 保留失败记录。
//   - 第三方原服务的提醒继续独立运行；OpenMos 只按管理员显式配置的规则
//     发附加提醒，默认不配置任何全局规则。

import type { D1Database, Env } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import { localToUtc, utcToLocalParts } from "../calendar";
import type { AgendaCollectionRow, AgendaEventRow, AgendaReminderRuleRow, AgendaTodoRow } from "./types";
import { AgendaError } from "./types";
import { loadAgendaSettings } from "./settings";
import { isSourceFresh } from "./items";
import { deliverReminder } from "./notify";

export const AGENDA_JOB_LEASE_MS = 5 * 60 * 1000;
export const AGENDA_JOB_MAX_ATTEMPTS = 3;
export const AGENDA_JOB_RETRY_BASE_MS = 2 * 60 * 1000;
export const AGENDA_JOB_RETRY_MAX_MS = 30 * 60 * 1000;
// 过期补发窗口：超过该时长的任务不再发送。
export const AGENDA_JOB_CATCHUP_MS = 6 * 60 * 60 * 1000;
// 任务创建前瞻：只为「预计发送时间在此窗口内」建任务，更远的等后续重算。
export const AGENDA_JOB_CREATE_AHEAD_MS = 45 * 24 * 60 * 60 * 1000;
// 重算锚点前瞻：事项发生时间在该窗口外的不建任务。
export const AGENDA_REMINDER_LOOKAHEAD_MS = 120 * 24 * 60 * 60 * 1000;
export const AGENDA_REMINDER_SWEEP_BATCH = 50;
export const AGENDA_MAX_OFFSET_MINUTES = 30 * 24 * 60;

// ---- 规则 CRUD --------------------------------------------------------------

export interface ReminderRuleInput {
  scope_kind?: unknown;
  scope_id?: unknown;
  offset_minutes?: unknown;
  local_time?: unknown;
  timezone?: unknown;
  channels?: unknown;
  enabled?: unknown;
}

function parseRuleInput(input: ReminderRuleInput, partial: AgendaReminderRuleRow | null, now: number): Omit<AgendaReminderRuleRow, "id"> {
  const base: AgendaReminderRuleRow = partial ?? {
    id: "",
    scope_kind: "global",
    scope_id: null,
    offset_minutes: null,
    local_time: null,
    timezone: "Asia/Shanghai",
    channels_json: "[]",
    enabled: 1,
    created_at: now,
    updated_at: now,
  };
  const out: Omit<AgendaReminderRuleRow, "id"> = { ...base };
  if (input.scope_kind !== undefined || partial == null) {
    const kind = input.scope_kind ?? "global";
    if (kind !== "global" && kind !== "collection" && kind !== "item") {
      throw new AgendaError(400, "parse", "规则层级不正确");
    }
    out.scope_kind = kind;
    const scopeId = typeof input.scope_id === "string" ? input.scope_id.trim() : "";
    if (kind === "global") out.scope_id = null;
    else if (kind === "collection") {
      if (!scopeId) throw new AgendaError(400, "parse", "数据源级规则需要集合 id");
      out.scope_id = scopeId;
    } else {
      if (!scopeId) throw new AgendaError(400, "parse", "事项级规则需要事项 id");
      out.scope_id = scopeId;
    }
  }
  if (input.offset_minutes !== undefined) {
    if (input.offset_minutes === null) {
      out.offset_minutes = null;
    } else {
      const n = Number(input.offset_minutes);
      if (!Number.isFinite(n) || n < 0 || n > AGENDA_MAX_OFFSET_MINUTES) {
        throw new AgendaError(400, "parse", "提前量不正确（0 到 30 天）");
      }
      out.offset_minutes = Math.floor(n);
    }
  }
  if (input.local_time !== undefined) {
    if (input.local_time === null || input.local_time === "") {
      out.local_time = null;
    } else if (typeof input.local_time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(input.local_time)) {
      out.local_time = input.local_time;
    } else {
      throw new AgendaError(400, "parse", "固定时间格式不正确，请用 HH:MM");
    }
  }
  if (out.offset_minutes == null && out.local_time == null) {
    throw new AgendaError(400, "parse", "规则需要提前量或固定时间之一");
  }
  if (input.timezone !== undefined && input.timezone !== null && input.timezone !== "") {
    const tz = String(input.timezone);
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      out.timezone = tz;
    } catch {
      throw new AgendaError(400, "parse", "时区不正确");
    }
  }
  if (input.channels !== undefined) {
    if (!Array.isArray(input.channels) || input.channels.some((id) => typeof id !== "string")) {
      throw new AgendaError(400, "parse", "渠道列表不正确");
    }
    out.channels_json = JSON.stringify((input.channels as string[]).filter((id) => id.length > 0).slice(0, 20));
  }
  if (typeof input.enabled === "boolean") out.enabled = input.enabled ? 1 : 0;
  out.updated_at = now;
  return out;
}

export async function listRules(db: D1Database): Promise<AgendaReminderRuleRow[]> {
  return rowsOf(await prepare(db, "SELECT * FROM agenda_reminder_rules ORDER BY created_at ASC").all<AgendaReminderRuleRow>());
}

export async function getRule(db: D1Database, id: string): Promise<AgendaReminderRuleRow | null> {
  return prepare(db, "SELECT * FROM agenda_reminder_rules WHERE id = ?", [id]).first<AgendaReminderRuleRow>();
}

export async function createRule(db: D1Database, env: Env, input: ReminderRuleInput, now: number): Promise<AgendaReminderRuleRow> {
  const parsed = parseRuleInput(input, null, now);
  if (parsed.scope_kind === "collection") {
    const collection = await prepare(db, "SELECT id FROM agenda_collections WHERE id = ?", [parsed.scope_id]).first<{ id: string }>();
    if (!collection) throw new AgendaError(404, "parse", "集合不存在");
  } else if (parsed.scope_kind === "item") {
    const exists = await itemOfId(db, parsed.scope_id!);
    if (!exists) throw new AgendaError(404, "parse", "事项不存在");
  }
  const id = newId("agrr_");
  await prepare(
    db,
    `INSERT INTO agenda_reminder_rules (id, scope_kind, scope_id, offset_minutes, local_time, timezone, channels_json, enabled, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, parsed.scope_kind, parsed.scope_id, parsed.offset_minutes, parsed.local_time, parsed.timezone, parsed.channels_json, parsed.enabled, now, now],
  ).run();
  await recomputeRuleScope(db, env, { ...parsed, id }, now);
  const rule = await getRule(db, id);
  if (!rule) throw new AgendaError(404, "parse", "提醒规则不存在");
  return rule;
}

export async function updateRule(db: D1Database, env: Env, id: string, input: ReminderRuleInput, now: number): Promise<AgendaReminderRuleRow | null> {
  const existing = await getRule(db, id);
  if (!existing) return null;
  const parsed = parseRuleInput(input, existing, now);
  await prepare(
    db,
    `UPDATE agenda_reminder_rules SET scope_kind = ?, scope_id = ?, offset_minutes = ?, local_time = ?, timezone = ?, channels_json = ?, enabled = ?, updated_at = ? WHERE id = ?`,
    [parsed.scope_kind, parsed.scope_id, parsed.offset_minutes, parsed.local_time, parsed.timezone, parsed.channels_json, parsed.enabled, now, id],
  ).run();
  // 层级可能挪动：旧作用域与新作用域都重算。
  if (existing.scope_kind !== parsed.scope_kind || existing.scope_id !== parsed.scope_id) {
    await recomputeRuleScope(db, env, existing, now);
  }
  await recomputeRuleScope(db, env, { ...parsed, id }, now);
  return getRule(db, id);
}

export async function deleteRule(db: D1Database, env: Env, id: string, now: number): Promise<boolean> {
  const existing = await getRule(db, id);
  if (!existing) return false;
  await prepare(db, "DELETE FROM agenda_reminder_rules WHERE id = ?", [id]).run();
  await prepare(db, "UPDATE agenda_reminder_jobs SET status = 'cancelled' WHERE rule_id = ? AND status IN ('pending', 'leased')", [id]).run();
  await recomputeRuleScope(db, env, existing, now);
  return true;
}

// ---- 生效规则与任务时间计算 --------------------------------------------------

export async function effectiveRulesForItem(
  db: D1Database,
  kind: "event" | "todo",
  itemId: string,
  collectionId: string,
): Promise<AgendaReminderRuleRow[]> {
  const rules = await listRules(db);
  const enabled = rules.filter((rule) => rule.enabled === 1);
  const itemRules = enabled.filter((rule) => rule.scope_kind === "item" && rule.scope_id === itemId);
  if (itemRules.length) return itemRules;
  const collectionRules = enabled.filter((rule) => rule.scope_kind === "collection" && rule.scope_id === collectionId);
  if (collectionRules.length) return collectionRules;
  return enabled.filter((rule) => rule.scope_kind === "global");
}

interface ItemAnchor {
  kind: "event" | "todo";
  itemId: string;
  collectionId: string;
  // 精确时间锚点（定时事件 / due_at 待办）。
  anchorMs: number | null;
  // 日期锚点（全天事件 / 日期型待办），格式 YYYY-MM-DD。
  anchorDate: string | null;
  title: string;
  sourceText: string;
  whenText: string;
  updated_at: number;
  // 提醒用的时区（规则可覆盖；缺省集合时区）。
  tzid: string;
}

async function itemOfId(db: D1Database, id: string): Promise<{ kind: "event" | "todo"; ok: boolean } | null> {
  const eventRow = await prepare(db, "SELECT id FROM agenda_events WHERE id = ? AND deleted_at IS NULL", [id]).first<{ id: string }>();
  if (eventRow) return { kind: "event", ok: true };
  const todoRow = await prepare(db, "SELECT id FROM agenda_todos WHERE id = ? AND deleted_at IS NULL", [id]).first<{ id: string }>();
  if (todoRow) return { kind: "todo", ok: true };
  return null;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function describeWhen(ms: number | null, dateStr: string | null, tzid: string): string {
  if (ms != null) {
    const p = utcToLocalParts(ms, tzid);
    return `${p.y}-${pad2(p.mo)}-${pad2(p.d)} ${pad2(p.h)}:${pad2(p.mi)}`;
  }
  if (dateStr) return dateStr;
  return "无时间";
}

// 单条规则对一个事项算出预计发送时间；返回 null 表示该规则不适用
//（如无锚点、时间已出窗）。
function scheduleOfRule(rule: AgendaReminderRuleRow, anchor: ItemAnchor, defaultLocalTime: string, now: number): number | null {
  if (anchor.anchorMs != null) {
    if (rule.offset_minutes != null) return anchor.anchorMs - rule.offset_minutes * 60 * 1000;
    // 定时事项的「当天固定时间」：锚点当天的当地 HH:MM。
    const tz = rule.timezone || anchor.tzid || "UTC";
    const p = utcToLocalParts(anchor.anchorMs, tz);
    const [h, m] = (rule.local_time ?? defaultLocalTime).split(":").map(Number);
    return localToUtc(p.y, p.mo, p.d, h ?? 9, m ?? 0, 0, tz);
  }
  if (anchor.anchorDate != null) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchor.anchorDate);
    if (!match) return null;
    const tz = rule.timezone || anchor.tzid || "UTC";
    const [y, mo, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const [h, m] = (rule.local_time ?? defaultLocalTime).split(":").map(Number);
    const nominal = localToUtc(y, mo, d, h ?? 9, m ?? 0, 0, tz);
    if (rule.offset_minutes != null) return nominal - rule.offset_minutes * 60 * 1000;
    return nominal;
  }
  return null;
}

// ---- 任务重算 ----------------------------------------------------------------

function parseChannels(rule: AgendaReminderRuleRow): string[] | null {
  try {
    const parsed = JSON.parse(rule.channels_json || "[]") as unknown;
    if (Array.isArray(parsed) && parsed.length) return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    // 解析失败按「全部启用渠道」。
  }
  return null;
}

async function cancelPendingJobsOfItem(db: D1Database, itemId: string, now: number): Promise<void> {
  await prepare(db, "UPDATE agenda_reminder_jobs SET status = 'cancelled', updated_at = ? WHERE item_id = ? AND status = 'pending'", [now, itemId]).run();
}

// 撤销旧任务并按当前生效规则重建。invalid=true（删除/取消/完成/停用）时
// 只撤销不重建。写入带 attempts/版本；幂等键 (rule,item,'',scheduled_at)
// 用 ON CONFLICT DO NOTHING 保证重算不重复。
export async function recomputeItemReminders(
  db: D1Database,
  env: Env,
  anchor: ItemAnchor,
  collection: AgendaCollectionRow | null,
  now: number,
): Promise<number> {
  await cancelPendingJobsOfItem(db, anchor.itemId, now);
  if (!collection) return 0;
  if (collection.reminder_enabled !== 1) return 0;
  if (anchor.anchorMs == null && anchor.anchorDate == null) return 0;
  if (anchor.anchorMs != null && (anchor.anchorMs < now - AGENDA_JOB_CATCHUP_MS || anchor.anchorMs > now + AGENDA_REMINDER_LOOKAHEAD_MS)) return 0;
  const settings = await loadAgendaSettings(db);
  const rules = await effectiveRulesForItem(db, anchor.kind, anchor.itemId, collection.id);
  let created = 0;
  for (const rule of rules) {
    const scheduledAt = scheduleOfRule(rule, anchor, settings.default_local_time, now);
    if (scheduledAt == null) continue;
    if (scheduledAt < now - AGENDA_JOB_CATCHUP_MS) continue;
    if (scheduledAt > now + AGENDA_JOB_CREATE_AHEAD_MS) continue;
    await prepare(
      db,
      `INSERT INTO agenda_reminder_jobs (id, rule_id, item_id, occurrence_key, scheduled_at, status, attempts, next_attempt_at, payload_version, created_at, updated_at)
       VALUES (?, ?, ?, '', ?, 'pending', 0, ?, ?, ?, ?)
       ON CONFLICT(rule_id, item_id, occurrence_key, scheduled_at) DO UPDATE SET
         payload_version = excluded.payload_version,
         status = CASE WHEN agenda_reminder_jobs.status = 'sent' THEN 'sent' ELSE 'pending' END,
         next_attempt_at = excluded.next_attempt_at,
         updated_at = excluded.updated_at`,
      [newId("agrj_"), rule.id, anchor.itemId, scheduledAt, scheduledAt, anchor.updated_at, now, now],
    ).run();
    created += 1;
  }
  return created;
}

// 事件主事件 → 锚点。重复事件按主事件锚点提醒（例外实例的重算走集合重算
// 的例外分支；P0-C 不为每次发生单独建任务，提前量按主事件时间算）。
async function anchorsOfCollection(db: D1Database, collection: AgendaCollectionRow, now: number): Promise<ItemAnchor[]> {
  const out: ItemAnchor[] = [];
  if (collection.kind === "todo") {
    const rows = rowsOf(
      await prepare(
        db,
        `SELECT * FROM agenda_todos WHERE collection_id = ? AND deleted_at IS NULL AND status = 'needs_action'
         AND (due_at IS NOT NULL OR due_date IS NOT NULL)
         AND (due_at IS NULL OR (due_at >= ? AND due_at <= ?))`,
        [collection.id, now - AGENDA_JOB_CATCHUP_MS, now + AGENDA_REMINDER_LOOKAHEAD_MS],
      ).all<AgendaTodoRow>(),
    );
    for (const row of rows) {
      out.push({
        kind: "todo",
        itemId: row.id,
        collectionId: collection.id,
        anchorMs: row.due_at,
        anchorDate: row.due_date,
        title: row.title,
        sourceText: collection.name,
        whenText: describeWhen(row.due_at, row.due_date, collection.timezone),
        updated_at: row.updated_at,
        tzid: collection.timezone,
      });
    }
    return out;
  }
  const masters = rowsOf(
    await prepare(
      db,
      `SELECT * FROM agenda_events WHERE collection_id = ? AND deleted_at IS NULL AND recurrence_of IS NULL
       AND status != 'cancelled' AND starts_at <= ? AND (ends_at >= ? OR rrule IS NOT NULL)`,
      [collection.id, now + AGENDA_REMINDER_LOOKAHEAD_MS, now - AGENDA_JOB_CATCHUP_MS],
    ).all<AgendaEventRow>(),
  );
  for (const row of masters) {
    out.push({
      kind: "event",
      itemId: row.id,
      collectionId: collection.id,
      anchorMs: row.all_day === 1 ? null : row.starts_at,
      anchorDate: row.start_date,
      title: row.title,
      sourceText: collection.name,
      whenText: describeWhen(row.all_day === 1 ? null : row.starts_at, row.start_date, row.tzid || collection.timezone),
      updated_at: row.updated_at,
      tzid: row.tzid || collection.timezone,
    });
  }
  return out;
}

// 集合级重算：同步成功后调用。先把已删除/取消/完成事项的任务全部作废，
// 再对窗口内的有效事项逐个重算。
export async function recomputeCollectionReminders(db: D1Database, env: Env, collectionId: string, now: number): Promise<number> {
  const collection = await prepare(db, "SELECT * FROM agenda_collections WHERE id = ?", [collectionId]).first<AgendaCollectionRow>();
  if (!collection) return 0;
  await prepare(
    db,
    `UPDATE agenda_reminder_jobs SET status = 'cancelled', updated_at = ?
     WHERE status = 'pending' AND (
       item_id IN (SELECT id FROM agenda_events WHERE collection_id = ? AND (deleted_at IS NOT NULL OR status = 'cancelled'))
       OR item_id IN (SELECT id FROM agenda_todos WHERE collection_id = ? AND (deleted_at IS NOT NULL OR status != 'needs_action')))`,
    [now, collectionId, collectionId],
  ).run();
  const anchors = await anchorsOfCollection(db, collection, now);
  let created = 0;
  for (const anchor of anchors) {
    created += await recomputeItemReminders(db, env, anchor, collection, now);
  }
  return created;
}

// 全局规则变化：重算所有启用集合（停用集合不建任务，靠发送前检查兜底）。
export async function recomputeAllReminders(db: D1Database, env: Env, now: number): Promise<number> {
  const collections = rowsOf(
    await prepare(db, "SELECT * FROM agenda_collections WHERE enabled = 1").all<AgendaCollectionRow>(),
  );
  let created = 0;
  for (const collection of collections) {
    created += await recomputeCollectionReminders(db, env, collection.id, now);
  }
  return created;
}

export async function recomputeRuleScope(db: D1Database, env: Env, rule: Pick<AgendaReminderRuleRow, "id" | "scope_kind" | "scope_id">, now: number): Promise<void> {
  if (rule.scope_kind === "global") {
    await recomputeAllReminders(db, env, now);
    return;
  }
  if (rule.scope_kind === "collection" && rule.scope_id) {
    await recomputeCollectionReminders(db, env, rule.scope_id, now);
    return;
  }
  if (rule.scope_kind === "item" && rule.scope_id) {
    const eventRow = await prepare(db, "SELECT * FROM agenda_events WHERE id = ?", [rule.scope_id]).first<AgendaEventRow>();
    if (eventRow) {
      const collection = await prepare(db, "SELECT * FROM agenda_collections WHERE id = ?", [eventRow.collection_id]).first<AgendaCollectionRow>();
      await recomputeItemReminders(
        db, env,
        {
          kind: "event",
          itemId: eventRow.id,
          collectionId: eventRow.collection_id,
          anchorMs: eventRow.all_day === 1 ? null : eventRow.starts_at,
          anchorDate: eventRow.start_date,
          title: eventRow.title,
          sourceText: collection?.name ?? "",
          whenText: describeWhen(eventRow.all_day === 1 ? null : eventRow.starts_at, eventRow.start_date, eventRow.tzid || "UTC"),
          updated_at: eventRow.updated_at,
          tzid: eventRow.tzid || collection?.timezone || "UTC",
        },
        collection,
        now,
      );
      return;
    }
    const todoRow = await prepare(db, "SELECT * FROM agenda_todos WHERE id = ?", [rule.scope_id]).first<AgendaTodoRow>();
    if (todoRow) {
      const collection = await prepare(db, "SELECT * FROM agenda_collections WHERE id = ?", [todoRow.collection_id]).first<AgendaCollectionRow>();
      await recomputeItemReminders(
        db, env,
        {
          kind: "todo",
          itemId: todoRow.id,
          collectionId: todoRow.collection_id,
          anchorMs: todoRow.due_at,
          anchorDate: todoRow.due_date,
          title: todoRow.title,
          sourceText: collection?.name ?? "",
          whenText: describeWhen(todoRow.due_at, todoRow.due_date, collection?.timezone ?? "UTC"),
          updated_at: todoRow.updated_at,
          tzid: collection?.timezone ?? "UTC",
        },
        collection,
        now,
      );
    }
  }
}

// ---- 扫描与发送 ----------------------------------------------------------------

interface JobRow {
  id: string;
  rule_id: string;
  item_id: string;
  occurrence_key: string;
  scheduled_at: number;
  status: string;
  attempts: number;
  next_attempt_at: number | null;
  lease_until: number | null;
  lease_token: number | null;
  payload_version: number;
  created_at: number;
  updated_at: number;
}

function changesOf(result: unknown): number {
  const meta = (result as { meta?: { changes?: unknown } } | null)?.meta;
  const changes = meta && typeof meta === "object" ? meta.changes : undefined;
  return typeof changes === "number" ? changes : 0;
}

async function markJob(db: D1Database, jobId: string, leaseToken: number, sets: string, values: Array<string | number | null>): Promise<boolean> {
  const result = await prepare(
    db,
    `UPDATE agenda_reminder_jobs SET ${sets} WHERE id = ? AND lease_token = ? AND status = 'leased'`,
    [...values, jobId, leaseToken],
  ).run();
  return changesOf(result) === 1;
}

function jitterMs(spread: number): number {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return bytes[0]! % (spread + 1);
}

function retryDelayMs(attempts: number): number {
  const delay = Math.min(AGENDA_JOB_RETRY_BASE_MS * 2 ** Math.max(attempts - 1, 0), AGENDA_JOB_RETRY_MAX_MS);
  return delay + jitterMs(30_000);
}

export interface ReminderSweepReport {
  sent: number;
  skipped: number;
  cancelled: number;
  failed: number;
}

// 到期任务扫描：scheduled() 每小时触发（沿用既有 cron，不新增 trigger）。
// 发送前复查：事项状态、规则启用、集合/账户启用、缓存新鲜度、payload
// 版本与补发窗口。
export async function sweepDueReminderJobs(
  env: Env,
  now: number,
  fetchImpl: typeof fetch = fetch,
): Promise<ReminderSweepReport> {
  const db = env.DB;
  await prepare(db, `UPDATE agenda_reminder_jobs SET status = 'pending', lease_until = NULL,
    lease_token = COALESCE(lease_token, 0) + 1, next_attempt_at = ?, updated_at = ? WHERE status = 'leased' AND lease_until <= ?`, [now, now, now]).run();
  const due = rowsOf(
    await prepare(
      db,
      `SELECT * FROM agenda_reminder_jobs
       WHERE status = 'pending' AND next_attempt_at IS NOT NULL AND next_attempt_at <= ?
       ORDER BY scheduled_at ASC LIMIT ?`,
      [now, AGENDA_REMINDER_SWEEP_BATCH],
    ).all<JobRow>(),
  );
  const report: ReminderSweepReport = { sent: 0, skipped: 0, cancelled: 0, failed: 0 };
  for (const job of due) {
    const token = (job.lease_token ?? 0) + 1;
    const leased = changesOf(
      await prepare(
        db,
        `UPDATE agenda_reminder_jobs SET status = 'leased', lease_until = ?, lease_token = ?, attempts = attempts + 1, updated_at = ?
         WHERE id = ? AND status = 'pending'`,
        [now + AGENDA_JOB_LEASE_MS, token, now, job.id],
      ).run(),
    );
    if (leased !== 1) continue;
    const attempts = job.attempts + 1;
    const outcome = await processJob(db, env, { ...job, attempts, lease_token: token }, now, fetchImpl);
    if (outcome === "sent") report.sent += 1;
    else if (outcome === "failed") report.failed += 1;
    else if (outcome === "cancelled") report.cancelled += 1;
    else report.skipped += 1;
  }
  return report;
}

async function logSkip(db: D1Database, job: JobRow, channel: string, errorCode: string, now: number): Promise<void> {
  await prepare(
    db,
    `INSERT INTO agenda_delivery_log (id, job_id, channel, status, attempt, idempotency_key, delivered_at, error_code)
     VALUES (?, ?, ?, 'skipped', ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`,
    [newId("agdl_"), job.id, channel, job.attempts, `${job.id}:${channel}:skip:${job.attempts}`, now, errorCode],
  ).run();
}

type JobOutcome = "sent" | "failed" | "cancelled" | "skipped";

async function processJob(db: D1Database, env: Env, job: JobRow, now: number, fetchImpl: typeof fetch): Promise<JobOutcome> {
  // 1) 补发窗口：过期的任务不再发送。
  if (job.scheduled_at < now - AGENDA_JOB_CATCHUP_MS) {
    await logSkip(db, job, "guard", "expired", now);
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "cancelled";
  }
  // 2) 规则仍在且启用。
  const rule = await prepare(db, "SELECT * FROM agenda_reminder_rules WHERE id = ?", [job.rule_id]).first<AgendaReminderRuleRow>();
  if (!rule || rule.enabled !== 1) {
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "cancelled";
  }
  // 3) 事项仍有效（未删除、事件未取消、待办未完成）。
  const eventRow = await prepare(db, "SELECT * FROM agenda_events WHERE id = ?", [job.item_id]).first<AgendaEventRow>();
  const todoRow = eventRow ? null : await prepare(db, "SELECT * FROM agenda_todos WHERE id = ?", [job.item_id]).first<AgendaTodoRow>();
  const item = eventRow ?? todoRow;
  if (!item) {
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "cancelled";
  }
  const invalid =
    item.deleted_at != null ||
    (eventRow != null && (item as AgendaEventRow).status === "cancelled") ||
    (todoRow != null && (item as AgendaTodoRow).status !== "needs_action");
  if (invalid) {
    await logSkip(db, job, "guard", "item_inactive", now);
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "cancelled";
  }
  // 4) 版本：事项变更后旧任务作废（重算会按新值重建）。
  if (item.updated_at !== job.payload_version) {
    await logSkip(db, job, "guard", "payload_stale", now);
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "cancelled";
  }
  // 5) 数据源可用与提醒开关。
  const collection = await prepare(db, "SELECT * FROM agenda_collections WHERE id = ?", [item.collection_id]).first<AgendaCollectionRow>();
  const account = collection
    ? await prepare(db, "SELECT enabled FROM agenda_accounts WHERE id = ?", [collection.account_id]).first<{ enabled: number }>()
    : null;
  if (!collection || !account || account.enabled !== 1 || collection.enabled !== 1 || collection.reminder_enabled !== 1) {
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "cancelled";
  }
  // 6) 同步新鲜度：缓存过期按「不确定」跳过，不盲发。
  if (!isSourceFresh(collection, now)) {
    await logSkip(db, job, "guard", "stale_cache", now);
    await markJob(db, job.id, job.lease_token!, "status = 'cancelled', updated_at = ?", [now]);
    return "skipped";
  }
  // 发送。
  const whenText = eventRow
    ? describeWhen((item as AgendaEventRow).all_day === 1 ? null : (item as AgendaEventRow).starts_at, (item as AgendaEventRow).start_date, (item as AgendaEventRow).tzid || collection.timezone)
    : describeWhen((item as AgendaTodoRow).due_at, (item as AgendaTodoRow).due_date, collection.timezone);
  const outcomes = await deliverReminder(
    db, env,
    {
      title: `提醒：${item.title}`,
      body: `${whenText} · 来自 ${collection.name}，提前量见提醒规则`,
      item_kind: eventRow ? "event" : "todo",
      item_id: item.id,
      when_ms: eventRow ? (item as AgendaEventRow).starts_at : (item as AgendaTodoRow).due_at,
      when_text: whenText,
      source_text: collection.name,
      job_id: job.id,
    },
    { job_id: job.id, attempt: job.attempts, channelIds: parseChannels(rule), fetchImpl },
    now,
  );
  const failed = outcomes.filter((outcome) => !outcome.ok && !outcome.skipped);
  if (failed.length && job.attempts < AGENDA_JOB_MAX_ATTEMPTS) {
    await markJob(db, job.id, job.lease_token!, "status = 'pending', next_attempt_at = ?, updated_at = ?", [now + retryDelayMs(job.attempts), now]);
    return "failed";
  }
  if (failed.length) {
    await markJob(db, job.id, job.lease_token!, "status = 'failed', updated_at = ?", [now]);
    return "failed";
  }
  await markJob(db, job.id, job.lease_token!, "status = 'sent', updated_at = ?", [now]);
  return "sent";
}

// 面板可追踪：近期任务与投递记录。
export interface ReminderJobView extends JobRow {}

export async function listRecentJobs(db: D1Database, limit: number): Promise<JobRow[]> {
  return rowsOf(await prepare(db, "SELECT * FROM agenda_reminder_jobs ORDER BY updated_at DESC LIMIT ?", [Math.min(limit, 200)]).all<JobRow>());
}

export async function listDeliveryLog(db: D1Database, limit: number): Promise<Array<{ id: string; job_id: string; channel: string; status: string; attempt: number; idempotency_key: string; delivered_at: number; error_code: string | null }>> {
  return rowsOf(await prepare(db, "SELECT * FROM agenda_delivery_log ORDER BY delivered_at DESC LIMIT ?", [Math.min(limit, 200)]).all());
}
