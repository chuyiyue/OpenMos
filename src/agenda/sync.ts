// 同步引擎（方案 §7）：授权→发现→选范围→全量/增量→幂等 upsert→游标提交
// →重算倒数日/提醒→定期完整校验。P0-A 落生命周期与可靠性骨架，倒数日/提醒
// 重算与面板触发在 P0-C。
//
// 可靠性口径（§7.2）：
//   - 租约 + fencing token（lease_token 单调递增）：并发同步只有一方能拿
//     租约；过期执行者的后续写入因 token 不匹配被丢弃，不会覆盖新游标。
//   - 全量快照用 generation 标记：upsert 的行带本轮 generation，只有完整
//     快照成功提交后才把旧 generation 的行标记删除；同步失败绝不清理缓存。
//   - 游标/ETag/Last-Modified 只在批次成功处理后提交。
//   - 失败退避：连续失败指数退避（封顶 24 小时）加抖动；被限流时至少
//     30 分钟后再试。429/网络/5xx 的单请求重试在 http.ts 内带上限完成。

import type { D1Database, Env } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import { revealCredential } from "./credentials";
import { recomputeCollectionReminders } from "./reminders";
import { getProvider } from "./providers/registry";
import {
  AgendaError,
  type AgendaAccountRow,
  type AgendaCollectionRow,
  type AgendaSyncStateRow,
  type NormalizedItem,
  type SyncErrorCode,
} from "./types";

// 与本仓 cron（小时触发、功能设置默认 6 小时门控）对齐的默认节奏；
// 方案建议 5–60 分钟可配，这里取上限以压低出站配额，未来设置页可调。
export const AGENDA_SYNC_INTERVAL_MS = 60 * 60 * 1000;
export const AGENDA_LEASE_MS = 10 * 60 * 1000;
export const AGENDA_FAILURE_BACKOFF_BASE_MS = 2 * 60 * 60 * 1000;
export const AGENDA_FAILURE_BACKOFF_MAX_MS = 24 * 60 * 60 * 1000;
export const AGENDA_RATE_LIMIT_MIN_DELAY_MS = 30 * 60 * 1000;
// 单轮 cron 最多处理的集合数：出站预算上限。
export const AGENDA_SWEEP_BATCH = 5;
// D1 batch 每批语句数（免费计划每次调用查询数上限口径）。
export const AGENDA_UPSERT_BATCH = 50;
// 单次同步的分页页数上限；超出则提交已完成的批次，剩余留到下一轮。
export const AGENDA_MAX_PAGES = 10;
// 同步时间窗（方案 §7.2 建议值）：过去 90 天至未来 365 天。
export const AGENDA_WINDOW_PAST_MS = 90 * 24 * 60 * 60 * 1000;
export const AGENDA_WINDOW_FUTURE_MS = 365 * 24 * 60 * 60 * 1000;

export interface SyncOutcome {
  collectionId: string;
  ok: boolean;
  unchanged?: boolean;
  upserted: number;
  deleted: number;
  // true 表示本轮没有执行（租约被并发持有/数据源停用），非失败。
  skipped?: boolean;
  errorCode?: SyncErrorCode;
}

function jitterMs(spread: number): number {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return bytes[0]! % (spread + 1);
}

function changesOf(result: unknown): number {
  const meta = (result as { meta?: { changes?: unknown } } | null)?.meta;
  const changes = meta && typeof meta === "object" ? meta.changes : undefined;
  return typeof changes === "number" ? changes : 0;
}

// ---- 租约与 fencing ---------------------------------------------------------

async function readSyncState(db: D1Database, collectionId: string): Promise<AgendaSyncStateRow | null> {
  return prepare(db, "SELECT * FROM agenda_sync_state WHERE collection_id = ?", [collectionId]).first<AgendaSyncStateRow>();
}

// 原子取租约：无行则插入，有行且租约已过期则递增 token 抢占。
// changes != 1 说明租约被并发执行者持有，本轮直接让位。
async function acquireLease(db: D1Database, collectionId: string, now: number, manual: boolean): Promise<number | null> {
  const state = await readSyncState(db, collectionId);
  const token = (state?.lease_token ?? 0) + 1;
  const result = await prepare(
    db,
    `INSERT INTO agenda_sync_state (collection_id, lease_until, lease_token, last_attempt_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(collection_id) DO UPDATE SET
       lease_until = excluded.lease_until,
       lease_token = COALESCE(agenda_sync_state.lease_token, 0) + 1,
       last_attempt_at = excluded.last_attempt_at
     WHERE (agenda_sync_state.lease_until IS NULL OR agenda_sync_state.lease_until < ?)
       AND (? = 0 OR (COALESCE(agenda_sync_state.last_attempt_at, 0) <= ?
        AND (COALESCE(agenda_sync_state.failure_count, 0) = 0 OR COALESCE(agenda_sync_state.next_sync_at, 0) <= ?)))`,
    [collectionId, now + AGENDA_LEASE_MS, token, now, now, Number(manual), now - 30000, now],
  ).run();
  return changesOf(result) === 1 ? token : null;
}

// 所有状态写入都必须带 token 校验：租约过期后执行者的写入全部落空。
async function fencedUpdate(
  db: D1Database,
  collectionId: string,
  token: number,
  sets: string,
  values: Array<string | number | null>,
): Promise<boolean> {
  const result = await prepare(
    db,
    `UPDATE agenda_sync_state SET ${sets} WHERE collection_id = ? AND lease_token = ?`,
    [...values, collectionId, token],
  ).run();
  if (changesOf(result) !== 1) {
    throw new AgendaError(409, "unknown", "同步租约已被接管，本轮终止");
  }
  return true;
}

// ---- 幂等 upsert ------------------------------------------------------------

function eventUpsertSql(): string {
  return `INSERT INTO agenda_events
    (id, collection_id, remote_id, remote_key, uid, recurrence_id, recurrence_of, title, description, location,
     starts_at, ends_at, all_day, start_date, end_date, tzid, rrule, extras_json, status, remote_url,
     remote_updated_at, generation, deleted_at, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ? WHERE EXISTS (SELECT 1 FROM agenda_sync_state WHERE collection_id = ? AND lease_token = ? AND lease_until IS NOT NULL)
    ON CONFLICT (collection_id, remote_key) DO UPDATE SET
      remote_id = excluded.remote_id, uid = excluded.uid, recurrence_id = excluded.recurrence_id,
      recurrence_of = excluded.recurrence_of, title = excluded.title, description = excluded.description,
      location = excluded.location, starts_at = excluded.starts_at, ends_at = excluded.ends_at,
      all_day = excluded.all_day, start_date = excluded.start_date, end_date = excluded.end_date,
      tzid = excluded.tzid, rrule = excluded.rrule, extras_json = excluded.extras_json,
      status = excluded.status, remote_url = excluded.remote_url,
      remote_updated_at = excluded.remote_updated_at, generation = excluded.generation,
      deleted_at = NULL, updated_at = excluded.updated_at`;
}

function todoUpsertSql(): string {
  return `INSERT INTO agenda_todos
    (id, collection_id, remote_id, title, note, status, due_at, due_date, completed_at, parent_remote_id,
     remote_url, remote_updated_at, extras_json, generation, deleted_at, created_at, updated_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ? WHERE EXISTS (SELECT 1 FROM agenda_sync_state WHERE collection_id = ? AND lease_token = ? AND lease_until IS NOT NULL)
    ON CONFLICT (collection_id, remote_id) DO UPDATE SET
      title = excluded.title, note = excluded.note, status = excluded.status, due_at = excluded.due_at,
      due_date = excluded.due_date, completed_at = excluded.completed_at,
      parent_remote_id = excluded.parent_remote_id, remote_url = excluded.remote_url,
      remote_updated_at = excluded.remote_updated_at, extras_json = excluded.extras_json,
      generation = excluded.generation, deleted_at = NULL, updated_at = excluded.updated_at`;
}

async function runBatched(db: D1Database, statements: Array<ReturnType<D1Database["prepare"]>>): Promise<void> {
  for (let i = 0; i < statements.length; i += AGENDA_UPSERT_BATCH) {
    await db.batch(statements.slice(i, i + AGENDA_UPSERT_BATCH));
  }
}

// 应用一页 upsert，事件按主事件→例外两阶段落库：先写主事件批次，再查回
// 主事件行 id 给例外行回填 recurrence_of，最后写待办批次。
async function applyUpserts(
  db: D1Database,
  items: NormalizedItem[],
  collection: AgendaCollectionRow,
  generation: number,
  now: number,
  token: number,
): Promise<number> {
  const events = items.filter((item): item is Extract<NormalizedItem, { kind: "event" }> => item.kind === "event");
  const todos = items.filter((item): item is Extract<NormalizedItem, { kind: "todo" }> => item.kind === "todo");
  const masters = events.filter((item) => item.recurrenceId == null);
  const exceptions = events.filter((item) => item.recurrenceId != null);
  let applied = 0;

  const masterStatements = masters.map((item) =>
    prepare(db, eventUpsertSql(), [
      newId("agev_"), collection.id, item.remoteId, item.remoteKey, item.uid, null, null,
      item.title, item.description, item.location, item.startsAt, item.endsAt,
      item.allDay ? 1 : 0, item.startDate, item.endDate, item.tzid, item.rrule,
      JSON.stringify({ exdates: item.exdates, rdates: item.rdates }), item.status,
      item.remoteUrl, item.remoteUpdatedAt, generation, now, now, collection.id, token,
    ]),
  );
  if (masterStatements.length) {
    await runBatched(db, masterStatements);
    applied += masterStatements.length;
  }

  if (exceptions.length) {
    const masterKeys = [...new Set(exceptions.map((item) => item.uid + "|m"))];
    const masterIds = new Map<string, string>();
    for (let offset = 0; offset < masterKeys.length; offset += 90) {
      const chunk = masterKeys.slice(offset, offset + 90);
      const marks = chunk.map(() => "?").join(", ");
      const rows = rowsOf(await prepare(db, `SELECT id, remote_key FROM agenda_events WHERE collection_id = ? AND remote_key IN (${marks})`,
        [collection.id, ...chunk]).all<{ id: string; remote_key: string }>());
      for (const row of rows) masterIds.set(row.remote_key, row.id);
    }
    const exceptionStatements = [] as Array<ReturnType<D1Database["prepare"]>>;
    for (const item of exceptions) {
      const masterId = masterIds.get(item.uid + "|m") ?? null;
      // 孤儿例外（主事件被窗口过滤掉）跳过，不产生悬空行。
      if (!masterId) continue;
      exceptionStatements.push(
        prepare(db, eventUpsertSql(), [
          newId("agev_"), collection.id, item.remoteId, item.remoteKey, item.uid, item.recurrenceId, masterId,
          item.title, item.description, item.location, item.startsAt, item.endsAt,
          item.allDay ? 1 : 0, item.startDate, item.endDate, item.tzid, item.rrule,
          JSON.stringify({ exdates: item.exdates, rdates: item.rdates }), item.status,
          item.remoteUrl, item.remoteUpdatedAt, generation, now, now, collection.id, token,
        ]),
      );
    }
    if (exceptionStatements.length) {
      await runBatched(db, exceptionStatements);
      applied += exceptionStatements.length;
    }
  }

  if (todos.length) {
    const todoStatements = todos.map((item) =>
      prepare(db, todoUpsertSql(), [
        newId("agtd_"), collection.id, item.remoteId, item.title, item.note, item.status,
        item.dueAt, item.dueDate, item.completedAt, item.parentRemoteId, item.remoteUrl,
        item.remoteUpdatedAt, JSON.stringify({}), generation, now, now, collection.id, token,
      ]),
    );
    await runBatched(db, todoStatements);
    applied += todoStatements.length;
  }
  return applied;
}

// 增量删除传播：按 remote key 墓碑。
async function tombstoneKeys(db: D1Database, collection: AgendaCollectionRow, keys: string[], now: number, token: number): Promise<number> {
  if (keys.length > 90) {
    let count = 0;
    for (let i = 0; i < keys.length; i += 90) count += await tombstoneKeys(db, collection, keys.slice(i, i + 90), now, token);
    return count;
  }
  if (!keys.length) return 0;
  const marks = keys.map(() => "?").join(", ");
  const table = collection.kind === "todo" ? "agenda_todos" : "agenda_events";
  const column = collection.kind === "todo" ? "remote_id" : "remote_key";
  const result = await prepare(
    db,
    `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE collection_id = ? AND ${column} IN (${marks}) AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM agenda_sync_state WHERE collection_id = ? AND lease_token = ? AND lease_until IS NOT NULL)`,
    [now, now, collection.id, ...keys, collection.id, token],
  ).run();
  return changesOf(result);
}

// 完整快照成功后：旧 generation 且未被本轮覆盖的行标记删除。失败路径永远
// 走不到这里，所以失败不可能清空缓存。
async function tombstoneStaleGeneration(
  db: D1Database,
  collection: AgendaCollectionRow,
  generation: number,
  now: number,
  token: number,
): Promise<number> {
  const table = collection.kind === "todo" ? "agenda_todos" : "agenda_events";
  const result = await prepare(
    db,
    `UPDATE ${table} SET deleted_at = ?, updated_at = ? WHERE collection_id = ? AND generation < ? AND deleted_at IS NULL AND EXISTS (SELECT 1 FROM agenda_sync_state WHERE collection_id = ? AND lease_token = ? AND lease_until IS NOT NULL)`,
    [now, now, collection.id, generation, collection.id, token],
  ).run();
  return changesOf(result);
}

// ---- 失败处理 -------------------------------------------------------------

function failureDelayMs(code: SyncErrorCode, failures: number): number {
  const base = code === "rate_limited" ? AGENDA_RATE_LIMIT_MIN_DELAY_MS : AGENDA_FAILURE_BACKOFF_BASE_MS;
  const backoff = Math.min(base * 2 ** Math.min(Math.max(failures - 1, 0), 5), AGENDA_FAILURE_BACKOFF_MAX_MS);
  return backoff + jitterMs(60_000);
}

function toAgendaError(error: unknown): AgendaError {
  if (error instanceof AgendaError) return error;
  return new AgendaError(500, "unknown", error instanceof Error ? error.message : "同步失败");
}

async function recordFailure(db: D1Database, collectionId: string, token: number, error: AgendaError, now: number): Promise<void> {
  const state = await readSyncState(db, collectionId);
  const failures = (state?.failure_count ?? 0) + 1;
  await fencedUpdate(
    db,
    collectionId,
    token,
    "last_attempt_at = ?, failure_count = ?, error_code = ?, error_message = ?, next_sync_at = ?, page_token = NULL",
    [now, failures, error.code, error.message.slice(0, 200), now + failureDelayMs(error.code, failures)],
  );
}

// ---- 单集合同步 ------------------------------------------------------------

export async function syncCollection(
  db: D1Database,
  env: Env,
  accountId: string,
  collectionId: string,
  now: number,
  fetchImpl: typeof fetch = fetch,
  manual = false,
): Promise<SyncOutcome> {
  const account = await prepare(db, "SELECT * FROM agenda_accounts WHERE id = ?", [accountId]).first<AgendaAccountRow>();
  const collection = await prepare(db, "SELECT * FROM agenda_collections WHERE id = ?", [collectionId]).first<AgendaCollectionRow>();
  if (!account || !collection || collection.account_id !== accountId) {
    return { collectionId, ok: false, upserted: 0, deleted: 0, errorCode: "unknown" };
  }
  // 数据源停用/暂停：不同步也不提醒，保留缓存（方案 §7.2 暂停口径）。
  if (account.enabled !== 1 || collection.enabled !== 1) {
    return { collectionId, ok: true, skipped: true, upserted: 0, deleted: 0 };
  }

  const token = await acquireLease(db, collection.id, now, manual);
  if (token == null) {
    // 并发同步/重复点击让位：另一执行者正在处理。
    return { collectionId, ok: true, skipped: true, upserted: 0, deleted: 0 };
  }

  let upserted = 0;
  let deleted = 0;
  try {
    const provider = getProvider(account.provider);
    if (!provider) throw new AgendaError(400, "unknown_provider", "未知数据源：" + account.provider);
    const credential = await revealCredential(env, account.credential_ref);
    const ctx = { db, env, account, credential, now, fetchImpl };

    const state = await readSyncState(db, collection.id);
    const generation = (state?.generation ?? 0) + 1;
    const baseInput = {
      collection,
      cursor: state?.cursor ?? null,
      etag: state?.etag ?? null,
      lastModified: state?.last_modified ?? null,
      windowFromMs: now - AGENDA_WINDOW_PAST_MS,
      windowToMs: now + AGENDA_WINDOW_FUTURE_MS,
    };

    let pageToken: string | null = state?.page_token ?? null;
    let newEtag = baseInput.etag;
    let newLastModified = baseInput.lastModified;
    let newCursor = baseInput.cursor;
    // P1 能力记录：适配器每页报告的探测结果，只在成功提交时落库。
    let newCapability = state?.capability ?? null;
    let unchanged = true;
    let snapshotComplete = false;

    for (let page = 0; ; page += 1) {
      const result = await provider.sync(ctx, { ...baseInput, pageToken });
      if (!result.unchanged) {
        unchanged = false;
        upserted += await applyUpserts(db, result.upserts, collection, generation, now, token);
        if (result.deletedRemoteKeys.length) {
          deleted += await tombstoneKeys(db, collection, result.deletedRemoteKeys, now, token);
        }
      }
      newEtag = result.etag ?? newEtag;
      newLastModified = result.lastModified ?? newLastModified;
      // cursorLost（如 syncToken 410 失效）必须清空游标，不能用 ?? 兜住旧值。
      newCursor = result.cursorLost ? null : result.nextCursor ?? newCursor;
      newCapability = result.capabilities ?? newCapability;
      snapshotComplete = result.snapshotComplete;
      pageToken = result.nextPageToken;
      if (!pageToken) break;
      if (page + 1 >= AGENDA_MAX_PAGES) {
        // 页数超限：提交已处理的批次与续页标记，剩余留给下一轮调度。
        await fencedUpdate(
          db, collection.id, token,
          "cursor = ?, etag = ?, last_modified = ?, page_token = ?, next_sync_at = ?",
          [newCursor, newEtag, newLastModified, pageToken, now + AGENDA_SYNC_INTERVAL_MS],
        );
        return { collectionId, ok: true, upserted, deleted, skipped: true };
      }
    }

    if (unchanged) {
      // 304：提交成功但不提升 generation，不做缺失删除。
      await fencedUpdate(
        db, collection.id, token,
        "last_attempt_at = ?, last_success_at = ?, next_sync_at = ?, failure_count = 0, error_code = NULL, error_message = NULL, page_token = NULL, capability = ?",
        [now, now, now + AGENDA_SYNC_INTERVAL_MS, newCapability],
      );
      return { collectionId, ok: true, unchanged: true, upserted, deleted };
    }

    if (snapshotComplete) {
      // 完整快照成功：提交游标与 generation，再标记缺失删除。两步都带
      // fencing；generation 提交失败时租约已被接管，直接终止。
      await fencedUpdate(
        db, collection.id, token,
        "cursor = ?, etag = ?, last_modified = ?, generation = ?, last_attempt_at = ?, last_success_at = ?, next_sync_at = ?, failure_count = 0, error_code = NULL, error_message = NULL, page_token = NULL, capability = ?",
        [newCursor, newEtag, newLastModified, generation, now, now, now + AGENDA_SYNC_INTERVAL_MS, newCapability],
      );
      deleted += await tombstoneStaleGeneration(db, collection, generation, now, token);
    } else {
      // 未收尾（游标失效/提供方限制）：只提交游标，不动 generation 与缓存。
      await fencedUpdate(
        db, collection.id, token,
        "cursor = ?, etag = ?, last_modified = ?, last_attempt_at = ?, next_sync_at = ?, page_token = NULL, capability = ?",
        [newCursor, newEtag, newLastModified, now, now + AGENDA_SYNC_INTERVAL_MS, newCapability],
      );
    }

    await prepare(db, "UPDATE agenda_collections SET last_success_at = ?, updated_at = ? WHERE id = ?", [now, now, collection.id]).run();
    if (account.auth_status !== "ok") {
      await prepare(db, "UPDATE agenda_accounts SET auth_status = 'ok', updated_at = ? WHERE id = ?", [now, account.id]).run();
    }
    // 同步成功后重算该集合的提醒任务（P0-C）：源改期/删除在这里撤销旧
    // 任务并重建。重算失败不影响同步结果本身。
    try {
      await recomputeCollectionReminders(db, env, collection.id, now);
    } catch {
      // 留给下一轮同步后重算或发送前检查兜底。
    }
    return { collectionId, ok: true, upserted, deleted };
  } catch (error) {
    const agendaError = toAgendaError(error);
    try {
      await recordFailure(db, collection.id, token, agendaError, now);
      if (agendaError.code === "auth" || agendaError.code === "no_credential") {
        await prepare(db, "UPDATE agenda_accounts SET auth_status = 'reauth', updated_at = ? WHERE id = ?", [now, account.id]).run();
      } else if (agendaError.code === "forbidden") {
        await prepare(db, "UPDATE agenda_accounts SET auth_status = 'forbidden', updated_at = ? WHERE id = ?", [now, account.id]).run();
      }
    } catch {
      // 租约被接管时状态写入失败是预期行为：新执行者已接管。
    }
    return { collectionId, ok: false, upserted, deleted, errorCode: agendaError.code };
  } finally {
    try {
      await prepare(db, "UPDATE agenda_sync_state SET lease_until = NULL WHERE collection_id = ? AND lease_token = ?", [collection.id, token]).run();
    } catch {
      // 释放失败不影响结果；租约会按 lease_until 自然过期。
    }
  }
}

// ---- 定时扫描入口（scheduled 挂这里） -----------------------------------

export async function sweepDueAgendaSyncs(
  env: Env,
  now: number,
  fetchImpl: typeof fetch = fetch,
): Promise<{ synced: number; skipped: number; failed: number }> {
  const db = env.DB;
  const due = rowsOf(
    await prepare(
      db,
      `SELECT c.id AS collection_id, c.account_id
       FROM agenda_collections c
       JOIN agenda_accounts a ON a.id = c.account_id
       LEFT JOIN agenda_sync_state s ON s.collection_id = c.id
       WHERE a.enabled = 1 AND c.enabled = 1
         AND COALESCE(s.lease_until, 0) < ?
         AND COALESCE(s.next_sync_at, 0) <= ?
       ORDER BY COALESCE(s.next_sync_at, 0) ASC
       LIMIT ?`,
      [now, now, AGENDA_SWEEP_BATCH],
    ).all<{ collection_id: string; account_id: string }>(),
  );
  let synced = 0;
  let skipped = 0;
  let failed = 0;
  for (const row of due) {
    try {
      const outcome = await syncCollection(db, env, row.account_id, row.collection_id, now, fetchImpl);
      if (outcome.skipped) skipped += 1;
      else if (outcome.ok) synced += 1;
      else failed += 1;
    } catch {
      // 单个集合失败不阻塞本轮其它集合；缓存保持原样，下一轮按退避重试。
      failed += 1;
    }
  }
  return { synced, skipped, failed };
}
