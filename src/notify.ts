import { readBoundedText } from "./agenda/http";
// 通知中心底座：统一 notify() 入口 + 事件类型注册表 + OnPush 外发。
//
// 后续功能接入通知只需两步：
//   1. 在 NOTIFICATION_EVENTS 登记一个事件类型（key / 名称 / 来源功能）；
//   2. 事件发生时调用 notify(env, { type, title, body, link })。
// 站内通知永远留底（通知中心列表）；OnPush 是可选外发渠道，管理员在
// 系统设置「通知中心」链接 OnPush 并勾选渠道后才外发，可按事件类型关。
//
// 出站纪律：外发只发生在事件当下的一次请求内，最多重试 1 次（网络错
// 或 5xx，间隔 800ms），失败落审计后放弃，不排队、不无限重试。外发
// 内容只含标题/正文/站内链接，密钥与令牌永不进入通知文本。

import type { Env } from "./env";
import { openSecret } from "./vault";
import { logOp } from "./oplog";

export interface NotificationEventDef {
  key: string;
  label: string;
  source: string;
  description: string;
}

export const NOTIFICATION_EVENTS: NotificationEventDef[] = [
  {
    key: "onpush.inbound",
    label: "OnPush 推送",
    source: "OnPush",
    description: "OnPush 经入站 webhook 推到 OpenMos 的通知",
  },
  {
    key: "collect.upload",
    label: "文件收集上传成功",
    source: "存储空间",
    description: "有人通过收集链接上传文件时通知管理员",
  },
];

export function notificationEventDef(key: string): NotificationEventDef | null {
  return NOTIFICATION_EVENTS.find((entry) => entry.key === key) ?? null;
}

export interface NotifyInput {
  type: string;
  title: string;
  body?: string;
  link?: string | null;
}

export interface NotifyResult {
  delivered: boolean;
  id: string | null;
  onpush: "sent" | "skipped" | "failed";
}

function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface PrefRow {
  enabled: number;
  channel_onpush: number;
}

export async function notificationPref(env: Env, type: string): Promise<{ enabled: boolean; onpush: boolean }> {
  try {
    const row = await env.DB.prepare(
      "SELECT enabled, channel_onpush FROM notification_prefs WHERE event_type = ?",
    ).bind(type).first<PrefRow>();
    if (!row) return { enabled: true, onpush: true };
    return { enabled: row.enabled !== 0, onpush: row.channel_onpush !== 0 };
  } catch {
    return { enabled: true, onpush: true };
  }
}

// 只落站内通知、不外发：入站 webhook 用它，避免推回 OnPush 成环。
export async function insertNotification(
  env: Env,
  input: NotifyInput,
): Promise<string | null> {
  const def = notificationEventDef(input.type);
  if (!def) return null;
  const id = randomId();
  const title = String(input.title || def.label).slice(0, 200);
  const body = String(input.body || "").slice(0, 1000);
  const rawLink = input.link ? String(input.link).slice(0, 500) : null;
  const link = rawLink && (rawLink.startsWith("/") || rawLink.startsWith("https://")) ? rawLink : null;
  try {
    await env.DB.prepare(
      "INSERT INTO notifications (id, event_type, title, body, link, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, NULL)",
    ).bind(id, input.type, title, body, link, Date.now()).run();
    return id;
  } catch {
    return null;
  }
}

export async function notify(
  env: Env,
  input: NotifyInput,
  fetchImpl: typeof fetch = fetch,
): Promise<NotifyResult> {
  const def = notificationEventDef(input.type);
  if (!def) return { delivered: false, id: null, onpush: "skipped" };
  const pref = await notificationPref(env, input.type);
  if (!pref.enabled) return { delivered: false, id: null, onpush: "skipped" };
  const title = String(input.title || def.label).slice(0, 200);
  const body = String(input.body || "").slice(0, 1000);
  const link = input.link && /^\/(?![\/\\])/.test(input.link) && !/[\x00-\x1f]/.test(input.link) ? input.link.slice(0, 300) : null;
  const id = await insertNotification(env, { type: input.type, title, body, link });
  if (!id) return { delivered: false, id: null, onpush: "skipped" };
  let onpush: NotifyResult["onpush"] = "skipped";
  if (pref.onpush) {
    onpush = await sendViaOnPush(env, { title, body, link }, fetchImpl).catch(() => "failed" as const);
    if (onpush === "failed") {
      await logOp(env.DB, {
        actor: "系统", module: "设置", action: "通知外发失败",
        targetId: id, targetName: def.label,
        text: `通知「${title}」经 OnPush 外发失败（已重试 1 次上限，站内通知已留底）`,
      });
    }
  }
  return { delivered: true, id, onpush };
}

// ---- OnPush 链接（MCP push 档：list_channels / send_push） ----------------

export interface OnPushLink {
  base_url: string;
  api_key_enc: string;
  channel_ids: string;
  updated_at: number;
}

export async function readOnPushLink(env: Env): Promise<OnPushLink | null> {
  try {
    const row = await env.DB.prepare(
      "SELECT base_url, api_key_enc, channel_ids, updated_at FROM onpush_link WHERE id = 1",
    ).first<OnPushLink>();
    return row ?? null;
  } catch {
    return null;
  }
}

export function parseChannelIds(raw: string): string[] {
  try {
    const value = JSON.parse(raw || "[]") as unknown;
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string" && item.length > 0).slice(0, 50);
  } catch {
    return [];
  }
}

// 管理员填的 OnPush 地址：只收 https 公网地址（本机 http 仅供本地向量
// 测试时由调用方显式放行，生产路径不放）。返回规范化 origin+path 或 null。
export function normalizeOnPushBase(raw: string, allowLocalHttp = false): string | null {
  let url: URL;
  try {
    url = new URL(String(raw || "").trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (url.protocol === "http:" && !(allowLocalHttp && isLocal)) return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!allowLocalHttp && isPrivateHost(host)) return null;
  if (url.username || url.password) return null;
  // 允许填到 /mcp 本身，统一剥掉尾部 /mcp 与斜杠。
  let path = url.pathname.replace(/\/+$/, "");
  if (path.endsWith("/mcp")) path = path.slice(0, -4);
  return url.origin + path;
}

function isPrivateHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".local") || host === "::1") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 10 || a === 127 || a === 0 || (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
}

export interface OnPushChannel {
  id: string;
  name: string;
  type: string;
  status: string;
}

// MCP Streamable HTTP（无状态 JSON 响应）：POST /mcp，Bearer 密钥，
// JSON-RPC tools/call。响应可能是纯 JSON 或 SSE，两种都解。
export async function onpushToolCall(
  baseUrl: string,
  apiKey: string,
  tool: string,
  args: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const response = await fetchImpl(baseUrl + "/mcp", {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer " + apiKey,
      "mcp-protocol-version": "2025-03-26",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: tool, arguments: args },
    }),
  });
  const text = await readBoundedText(response, 1024 * 1024);
  if (!response.ok) {
    throw Object.assign(new Error(
      response.status === 401 ? "OnPush 密钥不正确" : `OnPush 返回 ${response.status}`,
    ), { status: response.status });
  }
  let payload: Record<string, unknown> | null = null;
  try {
    payload = JSON.parse(text) as Record<string, unknown>;
  } catch {
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        try { payload = JSON.parse(line.slice(5).trim()) as Record<string, unknown>; } catch { /* 继续找 */ }
      }
    }
  }
  if (!payload) throw new Error("OnPush 响应无法解析");
  if (payload.error) {
    const message = (payload.error as { message?: string }).message || "OnPush 调用失败";
    throw new Error(message);
  }
  const result = payload.result as { content?: Array<{ type?: string; text?: string }>; isError?: boolean } | undefined;
  const firstText = result?.content?.find((item) => item.type === "text")?.text ?? "";
  if (result?.isError) throw new Error(firstText || "OnPush 调用失败");
  try {
    return JSON.parse(firstText) as unknown;
  } catch {
    return firstText;
  }
}

export async function listOnPushChannels(
  baseUrl: string,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<OnPushChannel[]> {
  const data = await onpushToolCall(baseUrl, apiKey, "list_channels", {}, fetchImpl);
  if (!Array.isArray(data)) throw new Error("OnPush 渠道列表格式不正确");
  return data
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      id: String(item.id || ""),
      name: String(item.name || item.id || "未命名渠道"),
      type: String(item.type || ""),
      status: String(item.status || "active"),
    }))
    .filter((item) => item.id);
}

async function sendViaOnPush(
  env: Env,
  message: { title: string; body: string; link: string | null },
  fetchImpl: typeof fetch,
): Promise<"sent" | "skipped" | "failed"> {
  const link = await readOnPushLink(env);
  if (!link) return "skipped";
  const channelIds = parseChannelIds(link.channel_ids);
  if (!channelIds.length) return "skipped";
  let apiKey: string;
  try {
    apiKey = await openSecret(env, link.api_key_enc);
  } catch {
    return "failed";
  }
  if (!apiKey) return "failed";
  const args: Record<string, unknown> = {
    channelIds,
    title: message.title,
    text: message.body || message.title,
  };
  // 链接只发站内路径说明，不拼收集令牌等敏感地址（link 本就是站内路径）。
  if (message.link) args.url = message.link;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await onpushToolCall(link.base_url, apiKey, "send_push", args, fetchImpl);
      return "sent";
    } catch (error) {
      const status = (error as { status?: number }).status || 0;
      const retryable = status === 0 || status >= 500;
      if (!retryable || attempt === 1) return "failed";
      await new Promise((resolve) => setTimeout(resolve, 800));
    }
  }
  return "failed";
}
