import { readBoundedBytes } from "./agenda/http";
import { json, methodNotAllowed } from "./http";

const USERNAME = "chuyiyue";
const BASE_URL = `https://tokens.ci/api/v1/users/${USERNAME}`;
const CACHE_MS = 60_000;
const TIMEOUT_MS = 4_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const STAT_FIELDS = ["totalTokens", "totalCost", "inputTokens", "outputTokens",
  "cacheReadTokens", "cacheWriteTokens", "reasoningTokens", "activeDays"] as const;

type Section = "stats" | "daily" | "models";
type Snapshot = {
  updatedAt: string | null;
  dateRange: { start: string; end: string } | null;
  stats?: Record<string, number>;
  rows?: { label: string; tokens: number; cost: number }[];
};
type Result = { data: Snapshot | null; stale: boolean };
type CacheEntry = Result & { expiresAt: number; pending?: Promise<Result> };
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
  try {
    const response = await fetch(url, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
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

async function snapshot(section: Section, period: string): Promise<Result> {
  const suffix = section === "daily" ? "/daily?period=month"
    : section === "models" ? "/models"
    : period === "all" ? "" : `/stats?period=${period}`;
  const url = BASE_URL + suffix;
  let entry = cache.get(url);
  if (!entry) {
    entry = { data: null, stale: false, expiresAt: 0 };
    cache.set(url, entry);
  }
  if (entry.pending) return entry.pending;
  if (Date.now() < entry.expiresAt) return { data: entry.data, stale: entry.stale };
  const pending = refresh(url, section, entry);
  entry.pending = pending;
  try {
    return await pending;
  } finally {
    entry.pending = undefined;
  }
}

export async function handleGatewayUsage(request: Request): Promise<Response> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  const period = new URL(request.url).searchParams.get("period") ?? "all";
  if (period !== "week" && period !== "month" && period !== "all") {
    return json({ ok: false, error: "用量周期不正确" }, 400);
  }
  const [stats, daily, models] = await Promise.all([
    snapshot("stats", period),
    snapshot("daily", "month"),
    snapshot("models", "all"),
  ]);
  return json({ ok: true, username: USERNAME, stats, daily, models });
}
