import { auditReveal } from "./oplog";
// 通知中心管理面（管理员会话门之后）：
//   GET    /api/notifications                 列表 + 未读数 + 事件开关 + OnPush 链接状态
//   GET    /api/notifications/unread          未读数（侧栏角标）
//   POST   /api/notifications/read            {id} 单条已读
//   POST   /api/notifications/read-all        全部已读
//   PUT    /api/notifications/prefs           {event_type, enabled, channel_onpush}
//   PUT    /api/notifications/onpush          {base_url, api_key} 保存当场校验连通并回渠道列表
//   DELETE /api/notifications/onpush          断开链接
//   GET    /api/notifications/onpush/channels 拉取渠道列表 + 当前勾选
//   PUT    /api/notifications/onpush/channels {channel_ids} 保存勾选
//   POST   /api/notifications/onpush/test     向勾选渠道发一条真实测试文案
//
// OnPush 密钥 AES-GCM 密封存 D1；面板回显明文可复制不打码（Roye 口径，
// 与其他面板密钥一致），只经管理员会话返回，永不进日志与通知文本。

import type { Env } from "./env";
import { clientAddress, json, methodNotAllowed, mutationGate, readJsonBody } from "./http";
import { sha256Hex } from "./auth";
import { logOp, panelActor } from "./oplog";
import {
  NOTIFICATION_EVENTS,
  listOnPushChannels,
  normalizeOnPushBase,
  insertNotification,
  notificationEventDef,
  notificationPref,
  onpushToolCall,
  parseChannelIds,
  readOnPushLink,
} from "./notify";
import { openSecret, sealSecret } from "./vault";

interface NotificationRow {
  id: string;
  event_type: string;
  title: string;
  body: string;
  link: string | null;
  created_at: number;
  read_at: number | null;
}

function rowsOf<T>(result: { results?: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : result.results || [];
}

async function unreadCount(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM notifications WHERE read_at IS NULL",
  ).first<{ total: number }>();
  return Number(row?.total || 0);
}

async function onpushState(env: Env, reveal = false) {
  const link = await readOnPushLink(env);
  if (!link) return null;
  let apiKey = "";
  try {
    if (reveal) apiKey = await openSecret(env, link.api_key_enc);
  } catch {
    apiKey = "";
  }
  return {
    base_url: link.base_url,
    api_key: apiKey,
    channel_ids: parseChannelIds(link.channel_ids),
    updated_at: link.updated_at,
  };
}

// ---- OnPush 入站 webhook -------------------------------------------------
// POST /api/notifications/inbound（会话门之前，密钥即凭据）：
// Authorization: Bearer <密钥>（或 X-OpenMos-Secret 头），JSON
// {title, body|text, link|url}。落通知中心展示，不回环外发 OnPush。
// 限速：单 IP 每分钟 30、每小时 300，台账只存 IP 哈希；接受与拒绝
// 都落审计（不含密钥与正文全文）。

interface InboundRow {
  enabled: number;
  secret_hash: string;
  secret_enc: string | null;
  last_received_at: number | null;
  updated_at: number;
}

async function readInbound(env: Env): Promise<InboundRow | null> {
  try {
    const row = await env.DB.prepare(
      "SELECT enabled, secret_hash, secret_enc, last_received_at, updated_at FROM notification_inbound WHERE id = 1",
    ).first<InboundRow>();
    return row ?? null;
  } catch {
    return null;
  }
}

async function inboundState(request: Request, env: Env, reveal = false) {
  const row = await readInbound(env);
  const url = new URL(request.url).origin + "/api/notifications/inbound";
  if (!row) return { configured: false, enabled: false, secret: "", url, last_received_at: null };
  let secret = "";
  if (reveal && row.secret_enc) {
    try { secret = await openSecret(env, row.secret_enc); } catch { secret = ""; }
  }
  return {
    configured: true,
    enabled: row.enabled !== 0,
    secret,
    url,
    last_received_at: row.last_received_at,
    updated_at: row.updated_at,
  };
}

function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function rotateInboundSecret(env: Env): Promise<void> {
  const secret = randomSecret();
  const sealed = await sealSecret(env, secret).catch(() => null);
  const existing = await readInbound(env);
  await env.DB.prepare(
    "INSERT INTO notification_inbound (id, enabled, secret_hash, secret_enc, last_received_at, updated_at) VALUES (1, ?, ?, ?, ?, ?) " +
    "ON CONFLICT(id) DO UPDATE SET secret_hash = excluded.secret_hash, secret_enc = excluded.secret_enc, updated_at = excluded.updated_at",
  ).bind(existing ? existing.enabled : 1, await sha256Hex(secret), sealed,
    existing ? existing.last_received_at : null, Date.now()).run();
}

function hashEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function handleNotifyInbound(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path !== "/api/notifications/inbound") return null;
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const ipHash = (await sha256Hex(clientAddress(request) || "unknown")).slice(0, 32);
  const now = Date.now();
  const attempt = await env.DB.prepare(
    `INSERT INTO notification_inbound_attempts (ip_hash, ok, at)
     SELECT ?, 0, ? WHERE (SELECT COUNT(*) FROM notification_inbound_attempts WHERE at >= ?) < 1000
       AND (SELECT COUNT(*) FROM notification_inbound_attempts WHERE ip_hash = ? AND at >= ?) < 30
       AND (SELECT COUNT(*) FROM notification_inbound_attempts WHERE ip_hash = ? AND at >= ?) < 300 RETURNING id`,
  ).bind(ipHash, now, now - 60000, ipHash, now - 60000, ipHash, now - 3600000).first<{ id: number }>();
  if (!attempt) return json({ ok: false, error: "推送太频繁，请稍后再试" }, 429);
  await env.DB.prepare("DELETE FROM notification_inbound_attempts WHERE id IN (SELECT id FROM notification_inbound_attempts WHERE at < ? LIMIT 100)")
    .bind(now - 86400000).run();
  const row = await readInbound(env);
  if (!row) { return json({ ok: false, error: "接收端点尚未开启" }, 503); }
  if (row.enabled === 0) { return json({ ok: false, error: "接收端点已关闭" }, 403); }
  const auth = request.headers.get("authorization") || "";
  const presented = (auth.startsWith("Bearer ") ? auth.slice(7) : "") ||
    request.headers.get("x-openmos-secret") || request.headers.get("x-webhook-secret") || "";
  if (!presented || !hashEqual(await sha256Hex(presented.trim()), row.secret_hash)) {
    const logged = await env.DB.prepare("INSERT INTO rate_limits(token_hash, window_start, count) VALUES ('notify:rejected', ?, 1) ON CONFLICT(token_hash, window_start) DO UPDATE SET count = count + 1 RETURNING count")
      .bind(Math.floor(now / 60000) * 60000).first<{ count: number }>();
    if (logged?.count === 1) await logOp(env.DB, {
      actor: "OnPush", module: "设置", action: "入站推送拒绝",
      text: "OnPush 入站 webhook 密钥校验失败，已拒绝",
    });
    return json({ ok: false, error: "密钥不正确" }, 401);
  }
  const body = await readJsonBody(request, 16384).catch(() => null);
  if (!body || !body.ok) { return json({ ok: false, error: "请求格式不正确" }, 400); }
  const value = body.value as Record<string, unknown>;
  const title = String(value.title || "").trim().slice(0, 200);
  const text = String(value.body || value.text || value.content || "").trim().slice(0, 1000);
  if (!title && !text) { return json({ ok: false, error: "请填写标题或正文" }, 400); }
  const rawLink = String(value.link || value.url || "").trim();
  const link = /^\/(?![\/\\])/.test(rawLink) || rawLink.startsWith("https://") ? rawLink.slice(0, 500) : null;
  const pref = await notificationPref(env, "onpush.inbound");
  await env.DB.prepare("UPDATE notification_inbound_attempts SET ok = 1 WHERE id = ?").bind(attempt.id).run();
  if (!pref.enabled) return json({ ok: true, dropped: true });
  const id = await insertNotification(env, {
    type: "onpush.inbound",
    title: title || "OnPush 推送",
    body: text,
    link,
  });
  if (!id) return json({ ok: false, error: "通知落库失败" }, 500);
  await env.DB.prepare("UPDATE notification_inbound SET last_received_at = ? WHERE id = 1")
    .bind(now).run().catch(() => undefined);
  await logOp(env.DB, {
    actor: "OnPush", module: "设置", action: "入站推送",
    targetId: id, targetName: title || "OnPush 推送",
    text: `OnPush 入站推送「${(title || text).slice(0, 80)}」已进通知中心`,
  });
  return json({ ok: true, id });
}

export async function handleNotifyRequest(
  request: Request,
  env: Env,
  path: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response | null> {
  if (path !== "/api/notifications" && !path.startsWith("/api/notifications/")) return null;
  const method = request.method.toUpperCase();

  if (path === "/api/notifications/unread") {
    if (method !== "GET") return methodNotAllowed("GET");
    return json({ ok: true, unread: await unreadCount(env).catch(() => 0) });
  }

  if (path === "/api/notifications/onpush/reveal" || path === "/api/notifications/inbound/reveal") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const outbound = path.endsWith("/onpush/reveal");
    await auditReveal(env.DB, { actor: await panelActor(request, env), module: "设置", action: "查看", text: outbound ? "查看 OnPush 密钥" : "查看入站密钥" });
    return json({ ok: true, secret: outbound ? (await onpushState(env, true))?.api_key : (await inboundState(request, env, true)).secret });
  }
  if (path === "/api/notifications/settings") {
    if (method !== "GET") return methodNotAllowed("GET");
    return json({
      ok: true,
      onpush: await onpushState(env),
      inbound: await inboundState(request, env),
    });
  }

  if (path === "/api/notifications") {
    if (method !== "GET") return methodNotAllowed("GET");
    const rows = rowsOf(await env.DB.prepare(
      "SELECT id, event_type, title, body, link, created_at, read_at FROM notifications ORDER BY created_at DESC LIMIT 100",
    ).all<NotificationRow>());
    const events = [];
    for (const def of NOTIFICATION_EVENTS) {
      const pref = await notificationPref(env, def.key);
      events.push({ ...def, enabled: pref.enabled, channel_onpush: pref.onpush });
    }
    return json({
      ok: true,
      unread: await unreadCount(env),
      notifications: rows.map((row) => ({
        ...row,
        source: notificationEventDef(row.event_type)?.source || "",
        event_label: notificationEventDef(row.event_type)?.label || row.event_type,
      })),
      events,
      onpush: await readOnPushLink(env) ? { configured: true } : null,
      inbound: { configured: !!(await readInbound(env)) },
    });
  }

  if (path === "/api/notifications/read" || path === "/api/notifications/read-all") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const now = Date.now();
    if (path.endsWith("read-all")) {
      await env.DB.prepare("UPDATE notifications SET read_at = ? WHERE read_at IS NULL").bind(now).run();
    } else {
      const body = await readJsonBody(request, 4096).catch(() => null);
      const id = body && body.ok ? String(body.value.id || "") : "";
      if (!/^[a-f0-9]{24}$/.test(id)) return json({ ok: false, error: "通知不存在" }, 404);
      await env.DB.prepare("UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL").bind(now, id).run();
    }
    return json({ ok: true, unread: await unreadCount(env) });
  }

  if (path === "/api/notifications/prefs") {
    if (method !== "PUT") return methodNotAllowed("PUT");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 4096).catch(() => null);
    if (!body || !body.ok) return json({ ok: false, error: "请求格式不正确" }, 400);
    const type = String(body.value.event_type || "");
    if (!notificationEventDef(type)) return json({ ok: false, error: "事件类型不正确" }, 400);
    const current = await notificationPref(env, type);
    const enabled = typeof body.value.enabled === "boolean" ? body.value.enabled : current.enabled;
    const onpush = typeof body.value.channel_onpush === "boolean" ? body.value.channel_onpush : current.onpush;
    await env.DB.prepare(
      "INSERT INTO notification_prefs (event_type, enabled, channel_onpush) VALUES (?, ?, ?) " +
      "ON CONFLICT(event_type) DO UPDATE SET enabled = excluded.enabled, channel_onpush = excluded.channel_onpush",
    ).bind(type, enabled ? 1 : 0, onpush ? 1 : 0).run();
    return json({ ok: true, event_type: type, enabled, channel_onpush: onpush });
  }

  if (path === "/api/notifications/onpush") {
    if (method === "DELETE") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      await env.DB.prepare("DELETE FROM onpush_link WHERE id = 1").run();
      await logOp(env.DB, {
        actor: await panelActor(request, env), module: "设置", action: "断开 OnPush",
        text: "通知中心断开 OnPush 链接",
      });
      return json({ ok: true });
    }
    if (method !== "PUT") return methodNotAllowed("PUT, DELETE");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 8192).catch(() => null);
    if (!body || !body.ok) return json({ ok: false, error: "请求格式不正确" }, 400);
    const base = normalizeOnPushBase(String(body.value.base_url || ""));
    if (!base) return json({ ok: false, error: "请填写 OnPush 的 https 地址（如 https://push.outtw.com）" }, 400);
    const apiKey = String(body.value.api_key || "").trim();
    if (!apiKey || apiKey.length > 512) return json({ ok: false, error: "请填写 OnPush MCP 密钥" }, 400);
    // 保存当场校验：拉一次渠道列表，通了才落库。
    let channels;
    try {
      channels = await listOnPushChannels(base, apiKey, fetchImpl);
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : "OnPush 连通校验失败" }, 502);
    }
    let sealed: string;
    try {
      sealed = await sealSecret(env, apiKey);
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : "密钥保存失败" }, 503);
    }
    const existing = await readOnPushLink(env);
    const keepChannels = existing && existing.base_url === base ? existing.channel_ids : "[]";
    await env.DB.prepare(
      "INSERT INTO onpush_link (id, base_url, api_key_enc, channel_ids, updated_at) VALUES (1, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET base_url = excluded.base_url, api_key_enc = excluded.api_key_enc, " +
      "channel_ids = excluded.channel_ids, updated_at = excluded.updated_at",
    ).bind(base, sealed, keepChannels, Date.now()).run();
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "设置", action: "链接 OnPush",
      text: `通知中心链接 OnPush（${base}，${channels.length} 个渠道）`,
    });
    return json({ ok: true, onpush: await onpushState(env), channels });
  }

  if (path === "/api/notifications/onpush/channels") {
    const link = await readOnPushLink(env);
    if (!link) return json({ ok: false, error: "尚未链接 OnPush" }, 409);
    if (method === "GET") {
      let apiKey: string;
      try {
        apiKey = await openSecret(env, link.api_key_enc);
      } catch {
        return json({ ok: false, error: "OnPush 密钥无法读取，请重新链接" }, 503);
      }
      try {
        const channels = await listOnPushChannels(link.base_url, apiKey, fetchImpl);
        return json({ ok: true, channels, channel_ids: parseChannelIds(link.channel_ids) });
      } catch (error) {
        return json({ ok: false, error: error instanceof Error ? error.message : "渠道拉取失败" }, 502);
      }
    }
    if (method !== "PUT") return methodNotAllowed("GET, PUT");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 8192).catch(() => null);
    if (!body || !body.ok) return json({ ok: false, error: "请求格式不正确" }, 400);
    const ids = Array.isArray(body.value.channel_ids)
      ? [...new Set(body.value.channel_ids.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 128))].slice(0, 50)
      : null;
    if (!ids) return json({ ok: false, error: "渠道选择格式不正确" }, 400);
    await env.DB.prepare("UPDATE onpush_link SET channel_ids = ?, updated_at = ? WHERE id = 1")
      .bind(JSON.stringify(ids), Date.now()).run();
    return json({ ok: true, channel_ids: ids });
  }

  if (path === "/api/notifications/onpush/test") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const link = await readOnPushLink(env);
    if (!link) return json({ ok: false, error: "尚未链接 OnPush" }, 409);
    const channelIds = parseChannelIds(link.channel_ids);
    if (!channelIds.length) return json({ ok: false, error: "先勾选至少一个通知渠道" }, 400);
    let apiKey: string;
    try {
      apiKey = await openSecret(env, link.api_key_enc);
    } catch {
      return json({ ok: false, error: "OnPush 密钥无法读取，请重新链接" }, 503);
    }
    try {
      await onpushToolCall(link.base_url, apiKey, "send_push", {
        channelIds,
        title: "OpenMos 通知测试",
        text: "这是 OpenMos 通知中心经 OnPush 发出的测试通知，收到说明渠道已通",
      }, fetchImpl);
    } catch (error) {
      return json({ ok: false, error: error instanceof Error ? error.message : "测试发送失败" }, 502);
    }
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "设置", action: "通知测试",
      text: `通知中心向 OnPush ${channelIds.length} 个渠道发送测试通知`,
    });
    return json({ ok: true });
  }

  if (path === "/api/notifications/inbound") {
    if (method !== "PUT") return methodNotAllowed("PUT");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 4096).catch(() => null);
    if (!body || !body.ok || typeof body.value.enabled !== "boolean") {
      return json({ ok: false, error: "请求格式不正确" }, 400);
    }
    if (!(await readInbound(env))) await rotateInboundSecret(env);
    await env.DB.prepare("UPDATE notification_inbound SET enabled = ?, updated_at = ? WHERE id = 1")
      .bind(body.value.enabled ? 1 : 0, Date.now()).run();
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "设置",
      action: body.value.enabled ? "开启入站接收" : "关闭入站接收",
      text: `OnPush 入站接收已${body.value.enabled ? "开启" : "关闭"}`,
    });
    return json({ ok: true, inbound: await inboundState(request, env) });
  }

  if (path === "/api/notifications/inbound/rotate") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    await rotateInboundSecret(env);
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "设置", action: "轮换入站密钥",
      text: "OnPush 入站 webhook 密钥已轮换，旧密钥立即失效",
    });
    return json({ ok: true, inbound: await inboundState(request, env, true) });
  }

  return json({ ok: false, error: "未找到" }, 404);
}
