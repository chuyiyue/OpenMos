// Panel REST for the settings page's system panel. Read-only; the gate in
// index.ts has already authenticated the admin session, same as the other
// module handlers. Counts reuse the overview aggregation (buildOverviewStats)
// so this panel and the overview page can never disagree.
//
// Cron status is evidence-based, not config-based: wrangler.jsonc declares
// the trigger, but a declaration is not a registration (the account's cron
// quota can silently refuse it). The scheduled handler stamps
// schema_meta[cron_last_run_at] after every sweep via recordCronRun, and
// this endpoint reports "active" only when a stamp exists and is fresh
// relative to the interval chosen in 功能设置.
//
// Two clocks, on purpose: the trigger fires hourly (CRON_TRIGGER below), and
// the sweep only runs when the configured interval has elapsed. Freshness
// therefore follows the interval, not the trigger.

import { json } from "./http";
import type { D1Database, Env, WaitCtx } from "./env";
import { buildOverviewStats } from "./overview-http";
import { MCP_TOOL_COUNT } from "./mcp";
import { CRON_LAST_RUN_KEY, HOUR_MS, readCronState } from "./settings";
import { APP_VERSION, BUILD_COMMIT } from "./version";

// Constants that mirror wrangler.jsonc; the Worker cannot read its own
// config at runtime, so they are restated here next to their source.
const DATABASE_NAME = "hivemos"; // d1_databases[0].database_name
const CUSTOM_DOMAIN = "mos.loko.pp.ua"; // routes[0].pattern
const WORKERS_DEV_URL = "https://hivemos.lokfu.workers.dev"; // workers_dev subdomain
const CRON_TRIGGER = "0 * * * *"; // triggers.crons[0]: hourly, gated by the interval

// The trigger fires hourly and the sweep interval comes from 功能设置. Allow
// two fully missed triggers on top of the interval before the panel stops
// calling the schedule active.
const CRON_STALE_GRACE_MS = 2 * HOUR_MS;

export async function handleSystemRequest(
  request: Request,
  env: Env,
  ctx: WaitCtx,
  path: string,
): Promise<Response | null> {
  void ctx;
  if (path !== "/api/system/info") return null;
  if (request.method.toUpperCase() !== "GET") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET" });
  }
  try {
    const data = await buildSystemInfo(env, Date.now());
    return json({ ok: true, ...data });
  } catch {
    return json({ ok: false, error: "暂时无法读取系统信息" }, 503);
  }
}

async function buildSystemInfo(env: Env, now: number) {
  const db = env.DB;
  const stats = await buildOverviewStats(db, now);
  const cronState = await readCronState(db);
  const cronLastRun = cronState.last_run_at;
  return {
    version: APP_VERSION,
    build_commit: deployedCommit(env),
    runtime: "Cloudflare Workers + D1",
    database_name: DATABASE_NAME,
    domain: CUSTOM_DOMAIN,
    workers_dev_url: WORKERS_DEV_URL,
    mcp_endpoint: "/mcp",
    mcp_tools: MCP_TOOL_COUNT,
    counts: {
      agents: stats.agents.total,
      mcp_servers: stats.mcp_servers.total,
      memories: stats.memories,
      souls: stats.souls,
      tasks: stats.tasks.total,
      calendars: stats.calendars.total,
      events: await countEvents(db),
      machines: stats.machines.total,
      vault_entries: stats.vault_entries,
    },
    cron: {
      schedule: CRON_TRIGGER,
      interval_hours: cronState.interval_hours,
      last_run_at: cronLastRun,
      active:
        cronLastRun != null && now - cronLastRun <= cronState.interval_hours * HOUR_MS + CRON_STALE_GRACE_MS,
    },
    generated_at: now,
  };
}

// buildOverviewStats counts only the next 7 days of agenda events; the
// settings panel wants the all-time total, so it gets its own tolerant count.
async function countEvents(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL")
      .first<{ n: number }>();
    return row && typeof row.n === "number" ? row.n : 0;
  } catch {
    return 0;
  }
}

// 部署提交取运行时的 BUILD_ID（scripts/deploy.sh 用 git rev-parse --short HEAD
// 注入），与 /api/version 读到的是同一个值，所以系统信息面板和前端构建轮询
// 不会再各说各话。BUILD_COMMIT 只是源码常量，源码树被复制到别处后它不会自己
// 移动，所以仅在没有 BUILD_ID 的本地/测试运行时兜底。
function deployedCommit(env: Env) {
  const build = env.BUILD_ID?.trim();
  return build || BUILD_COMMIT;
}

// Called by the scheduled handler in index.ts after each sweep. Writing
// the stamp is best-effort: a failed stamp must never fail the sweep. It is
// also the interval gate's clock, so it is only written when a sweep ran.
export async function recordCronRun(db: D1Database, at: number): Promise<void> {
  await db
    .prepare(
      "INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(CRON_LAST_RUN_KEY, String(at))
    .run();
}
