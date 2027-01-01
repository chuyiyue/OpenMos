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
import { BUILD_COMMIT, resolveAppVersion, resolveDeployedAt } from "./version";
import { STORAGE_QUOTA_BYTES } from "./storage-http";

// Constants that mirror wrangler.jsonc; the Worker cannot read its own
// config at runtime, so they are restated here next to their source.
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
    version: resolveAppVersion(env),
    build_commit: deployedCommit(env),
    deployed_at: resolveDeployedAt(env),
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
    services: await buildServices(db, now),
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

// 系统状态：逐功能列依赖服务的真实连接状态与缺口。全部实查 D1 配置表，
// 不写死；单项查询失败只标该项「读取失败」，不拖垮整页。status 口径：
// ok 已连接 / gap 缺口（未配置，功能不可用）/ warn 异常或待处理 / off 已关闭。
type ServiceStatus = {
  key: string; label: string; status: "ok" | "gap" | "warn" | "off";
  summary: string; href: string;
};

export async function buildServices(db: D1Database, now: number): Promise<ServiceStatus[]> {
  let readFailed = false;
  const one = async <T,>(sql: string): Promise<T | null> => {
    try { return await db.prepare(sql).first<T>(); } catch { readFailed = true; return null; }
  };
  const all = async <T,>(sql: string): Promise<T[]> => {
    try { const r = await db.prepare(sql).all<T>(); return Array.isArray(r) ? r : r.results || []; } catch { readFailed = true; return []; }
  };
  const out: ServiceStatus[] = [];
  // 同一服务可能依赖多个查询，任一失败都不能当作空配置。
  const add = (service: ServiceStatus) => {
    if (readFailed) {
      service.status = "warn";
      service.summary = "读取失败";
    }
    out.push(service);
    readFailed = false;
  };

  const repo = await one<{ status: string; repo_full_name: string | null; cutover_domains_json: string; last_error: string | null }>(
    "SELECT status, repo_full_name, cutover_domains_json, last_error FROM repo_storage_config WHERE id = 1");
  let cutover = 0;
  try { const v = JSON.parse(repo?.cutover_domains_json || "[]"); if (Array.isArray(v)) cutover = v.length; } catch { /* 坏 JSON 按 0 */ }
  add({
    key: "repo", label: "仓库存储", href: "/settings/system/storage",
    status: !repo || repo.status === "unconfigured" ? "gap" : repo.status === "ready" ? "ok" : "warn",
    summary: !repo || repo.status === "unconfigured" ? "未绑定 GitHub 仓库"
      : (repo.repo_full_name || "已配置应用") + " · 切读 " + cutover + "/4" + (repo.last_error ? " · " + repo.last_error : ""),
  });

  const storage = await one<{ total: number; n: number }>(
    "SELECT COALESCE(SUM(size),0) AS total, COUNT(*) AS n FROM storage_files");
  add({
    key: "storage", label: "文件存储", href: "/storage", status: storage ? "ok" : "warn",
    summary: storage ? storage.n + " 个文件 · " + fmtBytes(storage.total) + " / " + fmtBytes(STORAGE_QUOTA_BYTES) : "读取失败",
  });

  const auth = await one<{ endpoint: string; blocked_until: number }>(
    "SELECT endpoint, blocked_until FROM vault_auth WHERE id = 1");
  add({
    key: "auth", label: "Auth 验证码", href: "/settings/system/sources",
    status: !auth ? "gap" : auth.blocked_until > now ? "warn" : "ok",
    summary: !auth ? "未连接" : auth.endpoint + (auth.blocked_until > now ? " · 暂时受限" : ""),
  });

  const mail = await one<{ total: number; enabled: number; failures: number }>(
    "SELECT COUNT(*) AS total, COALESCE(SUM(enabled),0) AS enabled, COALESCE(SUM(failures),0) AS failures FROM cloudmail_connections");
  add({
    key: "cloudmail", label: "CloudMail", href: "/mcp-skills/api#cloudmail",
    status: !mail || mail.total === 0 ? "gap" : mail.enabled === 0 ? "off" : mail.failures > 0 ? "warn" : "ok",
    summary: !mail || mail.total === 0 ? "未连接邮箱" : mail.enabled + "/" + mail.total + " 个连接启用" + (mail.failures > 0 ? " · 失败 " + mail.failures + " 次" : ""),
  });

  const onpush = await one<{ base_url: string; channel_ids: string }>(
    "SELECT base_url, channel_ids FROM onpush_link WHERE id = 1");
  let channels = 0;
  try { const v = JSON.parse(onpush?.channel_ids || "[]"); if (Array.isArray(v)) channels = v.length; } catch { /* 同上 */ }
  const inbound = await one<{ enabled: number; last_received_at: number | null }>(
    "SELECT enabled, last_received_at FROM notification_inbound WHERE id = 1");
  add({
    key: "onpush", label: "OnPush 通知", href: "/notifications",
    status: !onpush ? "gap" : channels === 0 ? "warn" : "ok",
    summary: !onpush ? "未链接，事件不会外发"
      : "已链接 · " + channels + " 个渠道 · 接收" + (inbound ? (inbound.enabled ? "已开启" : "已关闭") : "未开启"),
  });

  const apps = await one<{ n: number; with_secret: number }>(
    "SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN client_secret_ref IS NOT NULL AND client_secret_ref != '' THEN 1 ELSE 0 END),0) AS with_secret FROM agenda_oauth_apps");
  const accounts = await all<{ auth_status: string; n: number }>(
    "SELECT auth_status, COUNT(*) AS n FROM agenda_accounts WHERE enabled = 1 GROUP BY auth_status");
  const accTotal = accounts.reduce((a, r) => a + r.n, 0);
  const accBad = accounts.filter((r) => r.auth_status !== "ok").reduce((a, r) => a + r.n, 0);
  add({
    key: "agenda", label: "日程数据源", href: "/settings/system/sources",
    status: accTotal === 0 ? "gap" : accBad > 0 ? "warn" : "ok",
    summary: accTotal === 0 ? "还没有日历账户"
      : accTotal + " 个账户" + (accBad > 0 ? " · " + accBad + " 个需重新授权" : " · 全部正常")
        + " · OAuth 应用 " + (apps ? apps.with_secret : 0) + "/4 已登记",
  });

  const gw = await one<{ total: number; active: number }>(
    "SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END),0) AS active FROM gateways");
  add({
    key: "gateway", label: "模型网关", href: "/gateway",
    status: !gw || gw.total === 0 ? "gap" : gw.active === 0 ? "off" : "ok",
    summary: !gw || gw.total === 0 ? "还没有渠道" : gw.active + "/" + gw.total + " 个渠道启用",
  });

  const targets = await all<{ id: string; enabled: number; last_test_ok: number; last_error: string }>(
    "SELECT id, enabled, last_test_ok, last_error FROM backup_targets");
  const enabledTargets = targets.filter((t) => t.enabled === 1);
  add({
    key: "backup", label: "备份", href: "/settings/system/backup",
    status: enabledTargets.length === 0 ? "gap" : enabledTargets.some((t) => t.last_error) ? "warn" : "ok",
    summary: enabledTargets.length === 0 ? "没有启用的备份目标"
      : enabledTargets.map((t) => t.id === "github" ? "GitHub" : "WebDAV").join("、") + " 已启用",
  });

  const tokens = await one<{ value: string }>(
    "SELECT value FROM schema_meta WHERE key = 'tokens_ci_user'");
  add({
    key: "tokens", label: "tokens.ci 用量", href: "/settings/system/sources",
    status: tokens && tokens.value ? "ok" : "warn",
    summary: tokens && tokens.value ? "账号 " + tokens.value : "未设置账号（用默认）",
  });

  return out;
}

function fmtBytes(n: number): string {
  if (n >= 1024 * 1024 * 1024) return (n / (1024 * 1024 * 1024)).toFixed(1) + " GB";
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + " B";
}
