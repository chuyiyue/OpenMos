import { revealCredential } from "./agenda/credentials";
import { agendaFetchSafe, assertSafeHttpsUrl } from "./agenda/http";
import { boundedJson, retryAtOf } from "./cloudmail/transport";
import type { Env } from "./env";
import { newId } from "./vault";

const protocolVersion = "2025-06-18";
const leaseMs = 30_000;
const rateWindowMs = 60_000;
const maxCalls = 60;

const messages = {
  invalid_address: "请输入 Auth 主域名，可带默认端口和 MCP 路径",
  invalid_params: "请检查筛选条件、条目标识或令牌",
  not_configured: "尚未连接 Auth，请在设置中填写地址和令牌",
  credential: "无法读取密封令牌，请检查保险库密钥后重新保存令牌",
  unauthorized: "Auth 令牌无效，请在设置中替换令牌",
  forbidden: "Auth MCP 已关闭或拒绝访问，请在 Auth 中检查开关和授权",
  rate: "请求过于频繁，请稍后再试",
  busy: "连接正在处理请求，请稍后再试",
  timeout: "Auth 响应超时，请检查连接后重试",
  unavailable: "Auth 服务暂不可用，请稍后测试连接",
  response: "Auth 返回异常，请检查地址和 Auth 服务",
  network: "无法连接 Auth，请检查地址和重定向后重试",
  not_found: "找不到可读取的验证码条目，请刷新列表",
  unsupported_entry: "Auth 不支持此条目的取码方式，请在 Auth 中查看",
  audit: "访问记录写入失败，未读取验证码",
} as const;

export class VaultAuthError extends Error {
  constructor(readonly state: keyof typeof messages, readonly retryAt = 0) {
    super(messages[state]);
  }
}

export function authEndpoint(raw: string): string {
  const input = raw.trim();
  const scheme = /^(https?):\/\//i.exec(input);
  const match = /^([^\s/@?#\\:%]+)(?::(\d+))?(?:\/mcp)?\/?$/.exec(input.slice(scheme?.[0].length ?? 0));
  const port = scheme?.[1].toLowerCase() === "http" ? 80 : 443;
  if (!match || input.includes("..") || raw.length > 1000 || (match[2] && Number(match[2]) !== port)) {
    throw new VaultAuthError("invalid_address");
  }
  try {
    const url = assertSafeHttpsUrl("https://" + match[1] + "/mcp");
    const labels = url.hostname.replace(/\.$/, "").split(".");
    if (labels.length < 2 || !labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
      throw new VaultAuthError("invalid_address");
    }
    return url.href;
  } catch {
    throw new VaultAuthError("invalid_address");
  }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new VaultAuthError("response");
  return value as Record<string, unknown>;
}

function fields<T extends Record<string, "string" | "number">>(value: unknown, spec: T) {
  const record = object(value);
  return Object.fromEntries(Object.entries(spec).map(([key, type]) => {
    if (typeof record[key] !== type) throw new VaultAuthError("response");
    return [key, record[key]];
  })) as { [K in keyof T]: T[K] extends "string" ? string : number };
}

function array<T>(value: unknown, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new VaultAuthError("response");
  return value.map(parse);
}

export async function authRpc(
  endpoint: string, token: string, method: "initialize" | "tools/call", params: object,
  fetcher: typeof fetch = fetch, timeout = 6500,
): Promise<unknown> {
  if (authEndpoint(endpoint) !== endpoint) throw new VaultAuthError("invalid_address");
  const id = crypto.randomUUID();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const { response } = await agendaFetchSafe(endpoint, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-protocol-version": protocolVersion,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: controller.signal,
    }, {
      fetchImpl: fetcher, retry: false, returnHttpErrors: true,
      validateTarget(url) {
        // Keep the credential on the configured origin and endpoint on every hop.
        if (url.href !== endpoint) throw new VaultAuthError("network");
      },
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401) throw new VaultAuthError("unauthorized");
      if (response.status === 403) throw new VaultAuthError("forbidden", Date.now() + rateWindowMs);
      if (response.status === 429) throw new VaultAuthError("rate", Math.max(Date.now() + 1000, retryAtOf(response)));
      throw new VaultAuthError(response.status >= 500 ? "unavailable" : "response");
    }
    const rpc = object(await boundedJson(response, 1024 * 1024).catch((error) => {
      if (controller.signal.aborted) throw error;
      throw new VaultAuthError("response");
    }));
    if (rpc.id !== id || rpc.jsonrpc !== "2.0") throw new VaultAuthError("response");
    const result = object(rpc.result);
    if (method === "initialize") {
      if (result.protocolVersion !== protocolVersion) throw new VaultAuthError("response");
      return result;
    }
    if (result.isError === true) {
      const reason = object(result.structuredContent).error;
      if (reason === "not_found" || reason === "unsupported_entry" || reason === "invalid_params") {
        throw new VaultAuthError(reason);
      }
      throw new VaultAuthError(reason === "vault_unavailable" ? "unavailable" : "response");
    }
    return result.structuredContent;
  } catch (error) {
    if (error instanceof VaultAuthError) throw error;
    throw new VaultAuthError(controller.signal.aborted ? "timeout" : "network");
  } finally {
    clearTimeout(timer);
  }
}

type Connection = { endpoint: string; token_enc: string; blocked_until: number; blocked_reason: string };
export function authConnection(env: Env) {
  return env.DB.prepare("SELECT endpoint, token_enc, blocked_until, blocked_reason FROM vault_auth WHERE id=1").first<Connection>();
}

export async function authToken(env: Env, connection: Connection): Promise<string> {
  const token = await revealCredential(env, connection.token_enc);
  if (!token) throw new VaultAuthError("credential");
  return token;
}

type Call = (name: string, args?: object) => Promise<unknown>;
async function withAuth<T>(env: Env, work: (call: Call) => Promise<T>): Promise<T> {
  const now = Date.now();
  const lease = crypto.randomUUID();
  const db = env.DB;
  const connection = await db.prepare(`UPDATE vault_auth SET lease=?, lease_until=?
    WHERE id=1 AND lease_until<=? AND blocked_until<=? RETURNING endpoint, token_enc, blocked_until, blocked_reason`)
    .bind(lease, now + leaseMs, now, now).first<Connection>();
  if (!connection) {
    const current = await authConnection(env);
    throw new VaultAuthError(!current ? "not_configured" : current.blocked_until > now ? (current.blocked_reason === "forbidden" ? "forbidden" : "rate") : "busy");
  }
  let blockedUntil = 0;
  let blockedReason = "";
  try {
    const token = await authToken(env, connection);
    return await work(async (name, args = {}) => {
      const time = Date.now();
      if (time >= now + leaseMs - 1000) throw new VaultAuthError("timeout");
      const cutoff = time - rateWindowMs;
      const slot = await db.prepare(`UPDATE vault_auth SET
        calls=CASE WHEN window_start<=? THEN 1 ELSE calls+1 END,
        window_start=CASE WHEN window_start<=? THEN ? ELSE window_start END
        WHERE id=1 AND lease=? AND lease_until>? AND (window_start<=? OR calls<?) RETURNING calls`)
        .bind(cutoff, cutoff, time, lease, time, cutoff, maxCalls).first();
      if (!slot) throw new VaultAuthError("rate");
      const remaining = now + leaseMs - Date.now() - 500;
      if (remaining <= 0) throw new VaultAuthError("timeout");
      return authRpc(connection.endpoint, token, "tools/call", { name, arguments: args }, fetch, Math.min(6500, remaining));
    });
  } catch (error) {
    if (error instanceof VaultAuthError && error.retryAt) {
      blockedUntil = Math.min(error.retryAt, Number.MAX_SAFE_INTEGER);
      blockedReason = error.state;
    }
    throw error;
  } finally {
    await db.prepare("UPDATE vault_auth SET lease=NULL, lease_until=0, blocked_until=?, blocked_reason=? WHERE id=1 AND lease=?")
      .bind(blockedUntil, blockedReason, lease).run();
  }
}

async function sourcesOf(call: Call) {
  const rows = array(await call("list_sources"), (row) => fields(row, {
    sourceId: "string", name: "string", type: "string", mode: "string",
  }));
  return [...new Map(rows.map((row) => [row.sourceId, row])).values()].slice(0, 20);
}

export function testAuth(env: Env) {
  return withAuth(env, async (call) => ({ count: (await sourcesOf(call)).length }));
}

function optionalText(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || value.length > 200) throw new VaultAuthError("invalid_params");
  return value;
}

export function listAuth(env: Env, args: Record<string, unknown>, panel = false) {
  const sourceId = optionalText(args.source_id);
  const tag = optionalText(args.tag);
  const query = optionalText(args.query);
  const limit = args.limit ?? 100;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new VaultAuthError("invalid_params");
  }
  return withAuth(env, async (call) => {
    const sources = panel || !sourceId ? await sourcesOf(call) : [];
    const tags = panel ? array(await call("list_tags"), (tag) => fields(tag, {
      sourceId: "string", tag: "string", count: "number",
    })) : [];
    const entries = new Map<string, ReturnType<typeof entryOf>>();
    const truncatedSources: string[] = [];
    let total = 0;
    for (const source of sourceId ? [sourceId] : sources.map((row) => row.sourceId)) {
      const page = object(await call("list_entries", { sourceId: source, tag, query, limit }));
      const rows = array(page.entries, entryOf);
      const count = fields(page, { total: "number" }).total;
      total += count;
      if (page.truncated === true || count > rows.length) truncatedSources.push(source);
      for (const row of rows) entries.set(JSON.stringify([row.source_id, row.id]), row);
    }
    return {
      entries: [...entries.values()], total, truncated: truncatedSources.length > 0,
      truncated_sources: truncatedSources, ...(panel ? { sources, tags } : {}),
    };
  });
}

function entryOf(value: unknown) {
  const { sourceId, ...entry } = fields(value, {
    id: "string", sourceId: "string", issuer: "string", account: "string",
    type: "string", digits: "number", period: "number",
  });
  const tags = array(object(value).tags, (tag) => {
    if (typeof tag !== "string") throw new VaultAuthError("response");
    return tag;
  });
  return { ...entry, source_id: sourceId, tags };
}

export function codeFromAuth(env: Env, args: Record<string, unknown>, agent: string | null) {
  const entryId = optionalText(args.id);
  if (!entryId) throw new VaultAuthError("invalid_params");
  const sourceId = optionalText(args.source_id);
  return withAuth(env, async (call) => {
    // The existing audit schema has one target column. Store the source hint with
    // the id when provided. Auth metadata is unavailable before the audit gate.
    try {
      const audit = await env.DB.prepare(`INSERT INTO vault_access_log
        (id, target_kind, target_id, action, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(newId("va"), "totp", sourceId ? JSON.stringify([sourceId, entryId]) : entryId,
          "reveal", agent, Date.now()).run();
      if (!audit.success) throw new VaultAuthError("audit");
    } catch {
      throw new VaultAuthError("audit");
    }
    const value = object(await call("get_code", { entryId, sourceId }));
    const { sourceId: source, ...result } = fields(value, {
      id: "string", sourceId: "string", issuer: "string", account: "string", type: "string", code: "string",
    });
    return {
      ...result, source_id: source,
      ...(typeof value.nextCode === "string" ? { next_code: value.nextCode } : {}),
      ...(typeof value.secondsRemaining === "number" ? { expires_in: value.secondsRemaining } : {}),
      ...(typeof value.counter === "number" || typeof value.counter === "string" ? { counter: value.counter } : {}),
    };
  });
}
