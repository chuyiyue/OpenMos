// 模型用量：服务端从 tokens.ci 的公开只读接口拉取，浏览器不直连。
//
// tokens.ci 的口径（协调员 2026-12-23 实测）：无 API key，
// GET /api/v1/users/:user（period=all 默认）、/stats?period=week|month、
// /daily?period=month、/models。结果缓存 60 秒，限流 60 次/分钟/IP。
//
// 出站纪律：单次 4 秒超时、响应上限 256 KB、重定向直接失败、失败不重试
// （只有缓存过期后的下一次面板请求会再拉一次）。拉不到就给上次数据并标
// stale，或者给空态；绝不编造数字。
//
// 账号名在系统设置（功能设置）里填，缺省 chuyiyue；不按管理员
// GitHub 用户名推导。手动刷新带 refresh=1 绕过 60 秒缓存，但服务端
// 两次真拉取至少间隔 10 秒，防连点打爆 tokens.ci。

import { readBoundedBytes } from "./agenda/http";
import type { Env } from "./env";
import { json, methodNotAllowed } from "./http";
import { getTokensCiUser } from "./settings";

const CACHE_MS = 60_000;
const FORCE_MIN_GAP_MS = 10_000;
const TIMEOUT_MS = 4_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
// 周期只有三种，每种的三个小节各一条缓存；上限防键泄漏时无界增长。
const CACHE_LIMIT = 24;
const STAT_FIELDS = ["totalTokens", "totalCost", "inputTokens", "outputTokens",
  "cacheReadTokens", "cacheWriteTokens", "reasoningTokens", "activeDays"] as const;

type Period = "all" | "week" | "month";
type Section = "stats" | "daily" | "models";
type Snapshot = {
  updatedAt: string | null;
  dateRange: { start: string; end: string } | null;
  stats?: Record<string, number>;
  rows?: { label: string; tokens: number; cost: number }[];
};
type Result = { data: Snapshot | null; stale: boolean };
type CacheEntry = Result & { expiresAt: number; lastFetchAt: number; pending?: Promise<Result> };
const cache = new Map<string, CacheEntry>();

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid usage object");
  return value as Record<string, unknown>;
}

function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid usage number");
  return value;
}

function parseUsage(payload: unknown, section: Section): Snapshot {
  const raw = record(payload);
  const range = raw.dateRange == null ? null : record(raw.dateRange);
  const snapshot: Snapshot = {
    updatedAt: typeof raw.updatedAt === "string" && Number.isFinite(Date.parse(raw.updatedAt)) ? raw.updatedAt : null,
    dateRange: typeof range?.start === "string" && typeof range.end === "string"
      ? { start: range.start, end: range.end }
      : null,
  };
  if (section === "stats") {
    const stats = record(raw.stats);
    snapshot.stats = Object.fromEntries(STAT_FIELDS.map((field) => [field, count(stats[field])]));
  } else {
    const rows = raw[section];
    if (!Array.isArray(rows)) throw new Error("Invalid usage rows");
    snapshot.rows = rows.map((value) => {
      const row = record(value);
      const label = section === "daily" ? row.date : row.model;
      if (typeof label !== "string" || !label) throw new Error("Invalid usage label");
      return { label, tokens: count(row.tokens), cost: count(row.cost) };
    });
  }
  return snapshot;
}

async function refresh(url: string, section: Section, entry: CacheEntry): Promise<Result> {
  entry.expiresAt = Date.now() + CACHE_MS;
  entry.lastFetchAt = Date.now();
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      // 不跟随重定向：tokens.ci 的只读接口不该跳走，跳走就当失败，
      // 免得把跳转页或别处的 JSON 当成用量。workerd 的 "error" 需要
      // fetch_redirect_error 兼容标志，项目统一用 "manual"。
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.type === "opaqueredirect" || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Usage redirect rejected");
    }
    if (!response.ok) {
      if (response.status === 404) entry.data = null;
      if (response.status === 429) {
        const retryAfter = response.headers.get("retry-after");
        if (retryAfter) {
          const until = /^\d+$/.test(retryAfter) ? Date.now() + Number(retryAfter) * 1000 : Date.parse(retryAfter);
          if (Number.isFinite(until)) entry.expiresAt = Math.max(entry.expiresAt, until);
        }
      }
      await response.body?.cancel();
      throw new Error("Usage unavailable");
    }
    const bytes = await readBoundedBytes(response, MAX_RESPONSE_BYTES);
    entry.data = parseUsage(JSON.parse(new TextDecoder().decode(bytes)), section);
    entry.stale = false;
  } catch {
    entry.stale = entry.data !== null;
  }
  return { data: entry.data, stale: entry.stale };
}

function sectionUrl(base: string, section: Section, period: Period): string {
  if (section === "daily") return base + "/daily?period=" + period;
  if (section === "models") return base + "/models";
  return period === "all" ? base : base + "/stats?period=" + period;
}

async function snapshot(base: string, section: Section, period: Period, force = false): Promise<Result> {
  const url = sectionUrl(base, section, period);
  let entry = cache.get(url);
  if (!entry) {
    if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
    entry = { data: null, stale: false, expiresAt: 0, lastFetchAt: 0 };
    cache.set(url, entry);
  }
  if (entry.pending) return entry.pending;
  const now = Date.now();
  const fresh = now < entry.expiresAt;
  const forceAllowed = force && now - entry.lastFetchAt >= FORCE_MIN_GAP_MS;
  if (fresh && !forceAllowed) return { data: entry.data, stale: entry.stale };
  const pending = refresh(url, section, entry);
  entry.pending = pending;
  try {
    return await pending;
  } finally {
    entry.pending = undefined;
  }
}

// 缓存存在模块作用域里（一次 Worker isolate 一份）。向量要按周期分别验证
// 首轮、60 秒内复用与「过期后刷新失败」三条路径，需要显式清空与过期；
// 线上没有调用方。
export function resetUsageCache(): void {
  cache.clear();
}

export function expireUsageCacheForTests(): void {
  for (const entry of cache.values()) entry.expiresAt = 0;
}

export async function handleGatewayUsage(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  const params = new URL(request.url).searchParams;
  const period = params.get("period") ?? "all";
  if (period !== "week" && period !== "month" && period !== "all") {
    return json({ ok: false, error: "用量周期不正确" }, 400);
  }
  const force = params.get("refresh") === "1";
  const username = await getTokensCiUser(env.DB);
  const base = "https://tokens.ci/api/v1/users/" + encodeURIComponent(username);
  const [stats, daily, models] = await Promise.all([
    snapshot(base, "stats", period, force),
    snapshot(base, "daily", period, force),
    snapshot(base, "models", period, force),
  ]);
  return json({ ok: true, username, period, stats, daily, models, fetched_at: new Date().toISOString() });
}
