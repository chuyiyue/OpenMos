// 提醒分发（P0-C）：统一分发接口。现阶段落两种渠道——Webhook（地址含
// 令牌，enc1: 密封存储）与站内记录（agenda_notifications）。Telegram /
// 邮件 / Bark 等在 type 上扩展，不改这里的调用方。
//
// 幂等口径：每次投递以 delivery_log.idempotency_key（job.id + 渠道）判
// 重，已存在即跳过。第三方 webhook 不支持幂等时无法保证严格
// exactly-once——接受极少量重复风险并记录（投递日志可追溯）。

import type { D1Database, Env } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import { revealCredential, sealCredential } from "./credentials";
import { agendaFetchSafe } from "./http";
import { AgendaError } from "./types";

export interface NotifyChannelRow {
  id: string;
  type: string;
  target_ref: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

export interface ReminderPayload {
  title: string;
  body: string;
  item_kind: "event" | "todo";
  item_id: string;
  when_ms: number | null;
  when_text: string;
  source_text: string;
  job_id: string;
}

export interface DeliveryOutcome {
  channel: string;
  ok: boolean;
  skipped: boolean;
  error_code: string | null;
}

const WEBHOOK_TIMEOUT_MS = 10_000;

export async function listChannels(db: D1Database): Promise<NotifyChannelRow[]> {
  return rowsOf(await prepare(db, "SELECT * FROM agenda_notify_channels ORDER BY created_at ASC").all<NotifyChannelRow>());
}

// Webhook 地址只存密文；列表只回「已配置」布尔，不回明文。
export async function createWebhookChannel(db: D1Database, env: Env, url: string, label: string | null, now: number): Promise<{ row: NotifyChannelRow; ok: boolean }> {
  const sealed = await sealCredential(env, url);
  if (sealed == null) throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法保存 Webhook 地址");
  const id = newId("agnc_");
  await prepare(
    db,
    "INSERT INTO agenda_notify_channels (id, type, target_ref, enabled, created_at, updated_at) VALUES (?, 'webhook', ?, 1, ?, ?)",
    [id, sealed, now, now],
  ).run();
  const row = await prepare(db, "SELECT * FROM agenda_notify_channels WHERE id = ?", [id]).first<NotifyChannelRow>();
  if (!row) throw new AgendaError(500, "unknown", "渠道创建失败");
  void label;
  return { row, ok: true };
}

export async function setChannelEnabled(db: D1Database, id: string, enabled: boolean, now: number): Promise<NotifyChannelRow | null> {
  const row = await prepare(db, "SELECT * FROM agenda_notify_channels WHERE id = ?", [id]).first<NotifyChannelRow>();
  if (!row) return null;
  await prepare(db, "UPDATE agenda_notify_channels SET enabled = ?, updated_at = ? WHERE id = ?", [enabled ? 1 : 0, now, id]).run();
  return prepare(db, "SELECT * FROM agenda_notify_channels WHERE id = ?", [id]).first<NotifyChannelRow>();
}

export async function deleteChannel(db: D1Database, id: string): Promise<boolean> {
  const row = await prepare(db, "SELECT id FROM agenda_notify_channels WHERE id = ?", [id]).first<{ id: string }>();
  if (!row) return false;
  await prepare(db, "DELETE FROM agenda_notify_channels WHERE id = ?", [id]).run();
  return true;
}

export async function channelExists(db: D1Database, id: string): Promise<boolean> {
  const row = await prepare(db, "SELECT id FROM agenda_notify_channels WHERE id = ?", [id]).first<{ id: string }>();
  return row != null;
}

// 幂等判重只认「已成功」的投递：失败/跳过的记录不挡重试（重试后覆盖为
// 最新一次结果，attempt 与 job.attempts 一起构成完整轨迹）。
async function alreadyDelivered(db: D1Database, idempotencyKey: string): Promise<boolean> {
  const row = await prepare(
    db,
    "SELECT id FROM agenda_delivery_log WHERE idempotency_key = ? AND status = 'sent'",
    [idempotencyKey],
  ).first<{ id: string }>();
  return row != null;
}

async function recordDelivery(
  db: D1Database,
  input: { job_id: string; channel: string; status: "sent" | "failed" | "skipped"; attempt: number; idempotency_key: string; error_code?: string | null },
  now: number,
): Promise<void> {
  await prepare(
    db,
    `INSERT INTO agenda_delivery_log (id, job_id, channel, status, attempt, idempotency_key, delivered_at, error_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`,
    [newId("agdl_"), input.job_id, input.channel, input.status, input.attempt, input.idempotency_key, now, input.error_code ?? null],
  ).run();
  // 冲突（上一轮失败留下的行）时把结果覆盖为最新一次投递。
  await prepare(
    db,
    `UPDATE agenda_delivery_log SET status = ?, attempt = ?, delivered_at = ?, error_code = ? WHERE idempotency_key = ? AND status != 'sent'`,
    [input.status, input.attempt, now, input.error_code ?? null, input.idempotency_key],
  ).run();
}

// 站内记录：写一条用户可读的通知快照（幂等由 delivery_log 判重保证）。
export async function recordInApp(db: D1Database, payload: ReminderPayload, idempotencyKey: string, now: number): Promise<DeliveryOutcome> {
  if (await alreadyDelivered(db, idempotencyKey)) {
    return { channel: "inapp", ok: true, skipped: true, error_code: null };
  }
  await prepare(
    db,
    "INSERT INTO agenda_notifications (id, job_id, title, body, item_kind, item_id, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
    [newId("agnt_"), payload.job_id, payload.title, payload.body, payload.item_kind, payload.item_id, now],
  ).run();
  await recordDelivery(db, { job_id: payload.job_id, channel: "inapp", status: "sent", attempt: 1, idempotency_key: idempotencyKey }, now);
  return { channel: "inapp", ok: true, skipped: false, error_code: null };
}

async function postWebhook(
  env: Env,
  channel: NotifyChannelRow,
  payload: ReminderPayload,
  idempotencyKey: string,
  now: number,
  attempt: number,
  fetchImpl: typeof fetch,
): Promise<DeliveryOutcome> {
  if (await alreadyDelivered(env.DB, idempotencyKey)) {
    return { channel: "webhook:" + channel.id, ok: true, skipped: true, error_code: null };
  }
  const url = await revealCredential(env, channel.target_ref);
  if (!url) {
    await recordDelivery(env.DB, { job_id: payload.job_id, channel: "webhook:" + channel.id, status: "failed", attempt, idempotency_key: idempotencyKey, error_code: "no_credential" }, now);
    return { channel: "webhook:" + channel.id, ok: false, skipped: false, error_code: "no_credential" };
  }
  try {
    const { response } = await agendaFetchSafe(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "agenda_reminder",
        title: payload.title,
        body: payload.body,
        item_kind: payload.item_kind,
        item_id: payload.item_id,
        when: payload.when_ms,
        when_text: payload.when_text,
        source: payload.source_text,
      }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    }, { fetchImpl });
    if (response.status >= 400) {
      await recordDelivery(env.DB, { job_id: payload.job_id, channel: "webhook:" + channel.id, status: "failed", attempt, idempotency_key: idempotencyKey, error_code: "http_" + response.status }, now);
      return { channel: "webhook:" + channel.id, ok: false, skipped: false, error_code: "http_" + response.status };
    }
    await recordDelivery(env.DB, { job_id: payload.job_id, channel: "webhook:" + channel.id, status: "sent", attempt, idempotency_key: idempotencyKey }, now);
    return { channel: "webhook:" + channel.id, ok: true, skipped: false, error_code: null };
  } catch (error) {
    const code = error instanceof AgendaError ? error.code : "network";
    await recordDelivery(env.DB, { job_id: payload.job_id, channel: "webhook:" + channel.id, status: "failed", attempt, idempotency_key: idempotencyKey, error_code: code }, now);
    return { channel: "webhook:" + channel.id, ok: false, skipped: false, error_code: code };
  }
}

// 统一分发：站内记录永远落一条；Webhook 按 rule 指定渠道（未指定 = 全部
// 启用中的渠道）。返回逐渠道结果，调用方按结果决定重试。
export async function deliverReminder(
  db: D1Database,
  env: Env,
  payload: ReminderPayload,
  options: { job_id: string; attempt: number; channelIds: string[] | null; fetchImpl?: typeof fetch },
  now: number,
): Promise<DeliveryOutcome[]> {
  const outcomes: DeliveryOutcome[] = [];
  const inApp = await recordInApp(db, payload, `${options.job_id}:inapp`, now);
  outcomes.push(inApp);
  const channels = await listChannels(db);
  const enabled = channels.filter((channel) => {
    if (channel.enabled !== 1) return false;
    if (options.channelIds && options.channelIds.length) return options.channelIds.includes(channel.id);
    return true;
  });
  for (const channel of enabled) {
    if (channel.type !== "webhook") continue;
    const outcome = await postWebhook(env, channel, payload, `${options.job_id}:webhook:${channel.id}`, now, options.attempt, options.fetchImpl ?? fetch);
    outcomes.push(outcome);
  }
  return outcomes;
}

export async function listNotifications(db: D1Database, limit: number): Promise<Array<{ id: string; job_id: string; title: string; body: string | null; item_kind: string; item_id: string; created_at: number; read_at: number | null }>> {
  return rowsOf(
    await prepare(db, "SELECT * FROM agenda_notifications ORDER BY created_at DESC LIMIT ?", [Math.min(limit, 200)]).all(),
  );
}
