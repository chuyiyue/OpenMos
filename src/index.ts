import { mailHttp } from "./mail/http";
import { cleanCloudMail } from "./cloudmail/service";
import {
  hashPassword,
  PBKDF2_ITERATIONS,
  requestIsSecure,
  SESSION_COOKIE,
  sessionCookieHeader,
  sha256Hex,
  storedHashIterations,
  verifyPassword,
} from "./auth";
import {
  clearLoginFailures,
  deleteSession,
  findTotpUser,
  getGithubBinding,
  getProfileUsername,
  listUserRecords,
  LOGIN_FAILURE_LIMIT,
  LOGIN_IP_FAILURE_LIMIT,
  loginRateKey,
  loginRetryAfterSeconds,
  recordLoginFailure,
  updatePasswordHash,
} from "./accounts";
import type { UserRecord } from "./accounts";
import { handleAccountRequest } from "./account-http";
import { handleTotpAccount, startTotpChallenge, verifyTotpLogin } from "./totp-http";
import type { Env, ScheduledEvent, WaitCtx } from "./env";
import { clientAddress, rejectsSensitiveWrite, json, methodNotAllowed, readCookie, readJsonLimited } from "./http";
import { handleMcp } from "./mcp";
import { handleOAuthRequest } from "./mcp-oauth";
import { handleRegistryRequest } from "./registry-http";
import { handleMemoryRequest } from "./memory-http";
import { runMemoryMaintenance } from "./memory-jobs";
import { handleSoulRequest } from "./soul-http";
import { handleMachinesRequest } from "./machines-http";
import { runKeepaliveSweep, syncAllConnections } from "./providers";
import { vaultKeyOf } from "./machines";
import { handleOverviewRequest } from "./overview-http";
import { handleVersionRequest } from "./version-http";
import { resolveAppVersion, resolveDeployedAt } from "./version";
import { handleRecordsRequest } from "./records-http";
import { handleOplogRequest } from "./oplog-http";
import { handleSystemRequest, recordCronRun } from "./system-http";
import { handleSettingsRequest } from "./settings-http";
import { cleanupAiHistory, handleAiRequest } from "./ai-assistant";
import { handleMisubRequest } from "./misub-http";
import { handleBackupRequest } from "./backup-http";
import { handleStorageRequest, handleStorageShare } from "./storage-http";
import { handleCollectAdmin, handleCollectPublic } from "./collect-http";
import { handleNotifyInbound, handleNotifyRequest } from "./notify-http";
import { maybeRunScheduledBackup } from "./backup";
import { cronTaskDue, recordCronTaskRun, type CronTaskKey } from "./settings";
import { runMisubSweep } from "./misub-store";
import { handleVaultRequest } from "./vault-http";
import { handlePasswordManagersRequest } from "./password-managers-http";
import { handleExtrasRequest } from "./extras-http";
import { handleAutoSkillRequest } from "./auto-skill-http";
import { handleGithubAuthedRequest, handleGithubPublicRequest } from "./github";
import { sweepDueAgendaSyncs } from "./agenda/sync";
import { handleAgendaOauthCallback, handleAgendaRequest } from "./agenda/agenda-http";
import { handleAgendaFeed } from "./agenda/p0c-http";
import { sweepDueReminderJobs } from "./agenda/reminders";
import { refreshActiveSnapshots } from "./registry";
import { issueSession, publicUser, requireAdminUser } from "./session";
import { getAvatarData } from "./avatar";
import { dailyRepoCheck, handleRepoStorage } from "./repo-storage";

const LOGIN_BODY_BYTES = 8 * 1024;

// Paths the login page actually loads, plus the stylesheets imported by /style.css.
const PUBLIC_ASSETS = new Set([
  "/login",
  "/logo-mark.png",
  "/logo.svg",
  "/logo-old.png",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/style.css",
  "/theme-boot.js",
  "/common.js",
  "/login.js",
  "/collect.js",
  "/file-preview.js",
  "/icons.svg",
  "/registry.js",
  "/shell.js",
]);

const UNCONFIGURED = "管理员尚未同步，请先完成部署";

// ---- URL 规范路径 -----------------------------------------------------------
// 页面一律无 .html；页签是子路径（如 /agenda/todos），设置是
// /settings/<personal|system>/<分区>。子路径由这里映射回页面文件伺服，
// 页面脚本按 pathname 选页签。旧 .html 与旧跳转桩在 canonicalRedirect
// 里 301 到规范路径；带 hash 的旧深链服务端看不到，由页面脚本映射。
const PAGE_ASSETS: Record<string, string> = {
  "/calls": "/",
  "/logs": "/",
  "/machines/hosts": "/machines",
  "/machines/edge": "/machines",
  "/machines/proxy": "/machines",
  "/memory-soul/soul": "/memory-soul",
  "/mcp-skills/skills": "/mcp-skills",
  "/mcp-skills/api": "/mcp-skills",
  "/vault/password-managers": "/password-managers",
  "/vault/totp": "/vault",
  "/gateway/channels": "/gateway",
  "/gateway/cli": "/gateway",
  "/settings/personal/account": "/settings",
  "/settings/personal/sessions": "/settings",
  "/settings/system/features": "/settings",
  "/settings/system/sources": "/settings",
  "/settings/system/storage": "/settings",
  "/settings/system/backup": "/settings",
  "/settings/system/info": "/settings",
  "/settings/system/ai": "/settings",
  "/settings/system/auto-skill": "/settings",
};

const LEGACY_REDIRECTS: Record<string, string> = {
  "/index": "/",
  "/agenda": "/mail?tab=agenda",
  "/agenda/overview": "/mail?tab=agenda",
  "/agenda/calendar": "/mail?tab=agenda&view=calendar",
  "/agenda/todos": "/mail?tab=agenda&view=todos",
  "/agenda/sources": "/mail?tab=sources",
  "/settings/personal": "/settings/personal/account",
  "/settings/system": "/settings/system/features",
  "/settings/system/notifications": "/notifications",
  "/password-managers": "/vault/password-managers",
};

function canonicalRedirect(request: Request, url: URL, path: string): Response | null {
  const method = request.method.toUpperCase();
  if (method !== "GET" && method !== "HEAD") return null;
  let target: string | null = null;
  if (path.endsWith(".html")) {
    target = path === "/index.html" ? "/" : path.slice(0, -5) || "/";
    // 旧跳转桩的 .html 形式先落到桩路径，再由下一跳进规范路径。
    if (LEGACY_REDIRECTS[target]) target = LEGACY_REDIRECTS[target];
  } else if (LEGACY_REDIRECTS[path]) {
    target = LEGACY_REDIRECTS[path];
  } else if (path === "/mcp") {
    // POST /mcp 是 MCP 端点；GET 只有真人浏览器（Accept 含 text/html
    // 且没带 Authorization）才送去 MCP 与 Skills 页。MCP 客户端的
    // GET（SSE 探测）与带令牌的请求落到 handleMcp，未授权回 401
    // 挑战供 OAuth 发现，不能被 301 到面板页吞掉。
    const accept = request.headers.get("accept") ?? "";
    if (accept.includes("text/html") && !request.headers.get("authorization")) {
      target = "/mcp-skills";
    }
  } else if (path === "/settings" && !url.searchParams.has("scope") && !url.searchParams.has("github")) {
    target = "/settings/personal/account";
  }
  if (!target) return null;
  let location: string;
  if (target.includes("#")) {
    location = target;
  } else {
    const dest = new URL(target, url.origin);
    url.searchParams.forEach((value, key) => {
      if (!dest.searchParams.has(key)) dest.searchParams.append(key, value);
    });
    location = dest.pathname + dest.search + dest.hash;
  }
  return new Response(null, {
    status: 301,
    headers: { location, "cache-control": "no-store" },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx?: WaitCtx): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const wait = ctx ?? { waitUntil(promise: Promise<unknown>) { promise.catch(() => undefined); } };
    try {
      const canonical = canonicalRedirect(request, url, path);
      if (canonical) return canonical;
      if (isPublicAsset(path)) return serveAsset(request, env, path);
      if (path === "/api/health") {
        const build = env.BUILD_ID?.trim() || "dev";
        return json({
          ok: true,
          service: "openmos",
          version: resolveAppVersion(env),
          commit: build,
          deployedAt: resolveDeployedAt(env),
        });
      }
      const version = handleVersionRequest(request, env, path);
      if (version) return version;
      if (path === "/api/auth/login") return login(request, env);
      // The ticket is the credential. This must stay ahead of the session gate,
      // same as login, or a signed-out operator can never finish the challenge.
      if (path === "/api/auth/totp/verify") {
        if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
        return verifyTotpLogin(request, env);
      }
      // Agents POST JSON-RPC here with their own bearer (legacy Agent
      // token or OAuth access token). Every method goes to handleMcp:
      // unauthenticated requests get the 401 OAuth discovery challenge,
      // authenticated non-POST gets 405. Human GET /mcp was redirected
      // to the panel page above.
      if (path === "/mcp") return handleMcp(request, env, wait);

      // MCP OAuth: discovery metadata, dynamic registration, authorize,
      // token and revoke all sit ahead of the session gate by design
      // (clients are not logged in). The authorize handler does its own
      // admin-session check and bounces to /login when needed; the
      // well-known documents are public JSON and must never redirect.
      const oauth = await handleOAuthRequest(request, env, path);
      if (oauth) return oauth;

      // 存储空间临时分享链接：令牌即凭据，会话门之前，过期即 404。
      const shareMatch = /^\/s\/([A-Za-z0-9_-]{20,})$/.exec(path);
      if (shareMatch && shareMatch[1]) return handleStorageShare(request, env, shareMatch[1]);

      // 文件收集：链接令牌即凭据，收集页与公开上传接口都在会话门之前；
      // 收集者只能看任务说明与上传，没有任何列文件/下载入口。
      if (/^\/c\/[A-Za-z0-9_-]{20,}$/.test(path) && request.method.toUpperCase() === "GET") {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = "/collect";
        return serveAsset(new Request(assetUrl, request), env, assetUrl.pathname);
      }
      if (path.startsWith("/api/collect/")) {
        const collected = await handleCollectPublic(request, env, path);
        if (collected) return collected;
      }

      // OnPush 入站 webhook：密钥即凭据，会话门之前，内部校验密钥与限速。
      if (path === "/api/notifications/inbound" && request.method.toUpperCase() === "POST") {
        const inbound = await handleNotifyInbound(request, env, path);
        if (inbound) return inbound;
      }

      // Agenda 只读聚合订阅 feed：令牌即凭据，会话门之前（同 login 口径）。
      const agendaFeed = /^\/agenda\/feed\/([A-Za-z0-9_-]+)\.ics$/.exec(path);
      if (agendaFeed && agendaFeed[1]) return handleAgendaFeed(request, env, agendaFeed[1]);

      // GitHub OAuth: the config probe is anonymous and start/callback are
      // a cross-site redirect pair, so they stay ahead of the session gate.
      // Binding changes are dispatched behind the gate further below.
      const githubPublic = await handleGithubPublicRequest(request, env, path);
      if (githubPublic) return githubPublic;

      // Agenda OAuth 回调：提供方重定向回来的跨站 GET，必须在会话门之前处理；
      // 回调内部自行校验 state 绑定的管理员会话（防 CSRF/混淆/重放），不走
      // requireAdminUser 放行逻辑。
      if (path.startsWith("/api/agenda/oauth/")) {
        const agendaCallback = await handleAgendaOauthCallback(request, env, path);
        if (agendaCallback) return agendaCallback;
      }

      const admin = await requireAdminUser(request, env, { crossSite: wantsCrossSiteCheck(path) });
      if (admin instanceof Response) {
        // A cross-site refusal must keep its 403 text. deny() would also drop a cookie that is still valid.
        if (admin.status === 403) return admin;
        return deny(request, url, path);
      }

      if (path === "/api/auth/logout") return logout(request, env);
      if (path === "/api/auth/me") return me(request, env);
      const totpAccount = await handleTotpAccount(request, env, path);
      if (totpAccount) return totpAccount;
      const repoStorage = await handleRepoStorage(request, env, path, admin.username);
      if (repoStorage) return repoStorage;
      const account = await handleAccountRequest(request, env, path);
      if (account) return account;
      const github = await handleGithubAuthedRequest(request, env, path);
      if (github) return github;
      const registry = await handleRegistryRequest(request, env, wait, path);
      if (registry) return registry;
      const memory = await handleMemoryRequest(request, env, wait, path);
      if (memory) return memory;
      const soul = await handleSoulRequest(request, env, wait, path);
      if (soul) return soul;
      const machines = await handleMachinesRequest(request, env, wait, path);
      if (machines) return machines;
      const overview = await handleOverviewRequest(request, env, wait, path);
      if (overview) return overview;
      const records = await handleRecordsRequest(request, env, wait, path);
      if (records) return records;
      const oplog = await handleOplogRequest(request, env, wait, path);
      if (oplog) return oplog;
      const system = await handleSystemRequest(request, env, wait, path);
      if (system) return system;
      // Feature settings (定时任务频率 / 侧边栏自动展示上限) live behind the
      // same admin gate.
      const settings = await handleSettingsRequest(request, env, path);
      if (settings) return settings;
      const ai = await handleAiRequest(request, env, path);
      if (ai) return ai;
      // MiSub 瘦客户端（云计算资源「代理」页）：只读快照、密封配置、
      // 脱敏/显示与订阅组触发刷新开关。全部在管理员会话门之后，出站只
      // 发生在管理员手动请求时，与 cron sweep 无关。
      const misub = await handleMisubRequest(request, env, path);
      if (misub) return misub;
      // 同步与备份：目标配置、活体测试与手动备份。
      const backup = await handleBackupRequest(request, env, path);
      if (backup) return backup;
      const collect = await handleCollectAdmin(request, env, path);
      if (collect) return collect;
      const notifications = await handleNotifyRequest(request, env, path);
      if (notifications) return notifications;
      const storage = await handleStorageRequest(request, env, path);
      if (storage) return storage;
      const vault = await handleVaultRequest(request, env, wait, path);
      if (vault) return vault;
      const passwordManagers = await handlePasswordManagersRequest(request, env, path);
      if (passwordManagers) return passwordManagers;
      const extras = await handleExtrasRequest(request, env, wait, path);
      if (extras) return extras;
      const autoSkill = await handleAutoSkillRequest(request, env, path);
      if (autoSkill) return autoSkill;
      // 日程与待办聚合管理面：账户/集合/OAuth 启动/手动同步/健康状态，
      // 全部在管理员会话门之后，与既有面板接口同一套校验。
      if (path === "/api/mail" || path.startsWith("/api/mail/")) return mailHttp(request, env, admin, path).catch(() => json({ok:false,error:"邮件请求失败，请检查数据源设置"},502));
      if (path === "/api/agenda" || path.startsWith("/api/agenda/")) {
        const agenda = await handleAgendaRequest(request, env, wait, path, admin);
        if (agenda) return agenda;
      }
      if (path === "/api" || path.startsWith("/api/")) return json({ ok: false, error: "未找到" }, 404);
      const pageAsset = PAGE_ASSETS[path];
      if (pageAsset) {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = pageAsset;
        return serveAsset(new Request(assetUrl, request), env, assetUrl.pathname);
      }
      return serveAsset(request, env, path);
    } catch {
      return json({ ok: false, error: "服务器错误" }, 500);
    }
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: WaitCtx): Promise<void> {
    ctx.waitUntil(cleanCloudMail(env.DB).catch(() => undefined));
    ctx.waitUntil(cleanupAiHistory(env, Date.now()).catch(() => undefined));
    const now = event.scheduledTime || Date.now();
    // Repository privacy/share verification is deliberately at most daily.
    // One failed attempt is recorded by the module and never becomes a cron
    // retry storm.
    ctx.waitUntil(dailyRepoCheck(env, now).catch(() => undefined));
    // The trigger is hourly (wrangler.jsonc), the sweep runs at the interval
    // chosen in 功能设置. Between due runs this handler returns without
    // touching anything: no snapshot refresh, no probe, and
    // no stamp — the stamp only moves when a sweep actually ran.
    //
    // MiSub auto-pull follows each connection's own setting only. An unset
    // interval is off (0): that connection makes no automatic outbound call,
    // not even a list request. Manual refresh and pull-on-save are separate
    // and are not affected. This call stays outside the per-task gate because the
    // 功能设置 interval does not decide MiSub; a connection that is off still
    // spends nothing. Budget remains SWEEP_SUBREQUEST_BUDGET per invocation
    // (oldest first).
    try {
      await runMisubSweep(env, now);
    } catch {
      // Failures are recorded per row; the old node lists stay in D1.
    }
    // 逐项间隔（功能设置）：全局频率是默认值兼总开关，每项可单独设
    // 跟随全局/关闭/具体间隔；到期才跑，跑完（成败都）打自己的时间戳，
    // 失败等下一间隔，不在同一轮重试。读不到设置时按到期处理，坏行
    // 不能停掉全部任务。
    let anyRan = false;
    const runTask = async (key: CronTaskKey, fn: () => Promise<void>): Promise<void> => {
      let due = true;
      try {
        due = await cronTaskDue(env.DB, key, now);
      } catch {
        due = true;
      }
      if (!due) return;
      anyRan = true;
      try {
        await fn();
      } catch {
        // 单项失败不阻塞其它任务；下一间隔再试。
      }
      try {
        await recordCronTaskRun(env.DB, key, now);
      } catch {
        // 时间戳尽力而为，写失败不让 handler 抛错。
      }
    };
    await runTask("snapshots", () => refreshActiveSnapshots(env, ctx));
    await runTask("agenda", async () => {
      // 日程与待办聚合：同步走独立租约与 next_sync_at 节奏；失败只写状态、
      // 保留缓存，不影响本轮其它任务。提醒扫描与聚合同步共用这轮 cron
      //（小时触发，不新增 cron trigger）：同步先重算任务，扫描再发送。
      await sweepDueAgendaSyncs(env, Date.now());
      await sweepDueReminderJobs(env, Date.now());
    });
    await runTask("connections", async () => {
      await syncAllConnections(env.DB, vaultKeyOf(env), Date.now());
      await runKeepaliveSweep(env.DB, vaultKeyOf(env), Date.now());
    });
    // 自动备份不走 runTask 时间戳：它按上次成功时间 + 自己的间隔判到期
    // （backupDue），这里每小时只做一次廉价检查，避免双重门控把备份推迟。
    try {
      await maybeRunScheduledBackup(env, Date.now());
    } catch {
      // 备份失败不阻塞本轮其它任务；下一次定时任务按门控重试。
    }
    await runTask("memory", async () => {
      // 记忆后台维护：补全 pending 拆分/打标、向量回填（每批 ≤50）；与其它 sweep 共用这里的频率门控。
      await runMemoryMaintenance(env, Date.now());
    });
    if (!anyRan) return;
    try {
      // Evidence stamp for the settings page: cron status there is read
      // from this marker, never from the declared trigger config. It is also
      // the interval gate's clock, so it is written only after a real sweep.
      await recordCronRun(env.DB, now);
    } catch {
      // The stamp is best-effort; a failed write must not fail the sweep.
    }
  },
};


// 共用资源缓存：HTML 带 BUILD_ID 版本号引用 JS/CSS，版本资源一年 immutable，
// 浏览器不再每次重新加载骨架脚本样式；HTML 本身 no-cache + ETag 校验，
// 部署后新版本号自然换新资源。未带版本的静态资源短缓存 + SWR 兜底。
async function serveAsset(request: Request, env: Env, path: string): Promise<Response> {
  const url = new URL(request.url);
  const build = (env.BUILD_ID || "dev").trim() || "dev";
  const clean = new URL(url);
  clean.searchParams.delete("v");
  const assetReq = new Request(clean.toString(), request);
  const res = await env.ASSETS.fetch(assetReq);
  if (res.status === 304 || !res.ok) return res;
  const type = res.headers.get("content-type") || "";
  const headers = new Headers(res.headers);
  if (type.includes("text/html")) {
    const etag = '"' + build + "-" + (res.headers.get("etag") || "").replace(/"/g, "") + '"';
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: { etag, "cache-control": "private, no-cache" } });
    }
    let html = await res.text();
    html = html.replace(/(src|href)="(\/[^"?]+\.(?:js|css))"/g, '$1="$2?v=' + build + '"');
    html = html.replace("</head>", '<meta name="openmos-build" content="' + build + '" /></head>');
    headers.set("etag", etag);
    headers.set("cache-control", "private, no-cache");
    headers.delete("content-length");
    return new Response(html, { status: res.status, headers });
  }
  const versioned = url.searchParams.get("v") === build;
  if (type.includes("text/css")) {
    const css = (await res.text()).replace(/@import\s+url\("([^"?]+\.css)"\)/g, '@import url("$1?v=' + build + '")');
    headers.set("cache-control", versioned ? "public, max-age=31536000, immutable" : "public, max-age=300, stale-while-revalidate=86400");
    headers.delete("content-length");
    return new Response(css, { status: res.status, headers });
  }
  if (/\.(js|css)$/.test(path)) {
    headers.set("cache-control", versioned ? "public, max-age=31536000, immutable" : "public, max-age=300, stale-while-revalidate=86400");
  } else if (/\.(woff2?|ttf)$/.test(path)) {
    headers.set("cache-control", "public, max-age=2592000, immutable");
  } else if (/\.(png|jpg|jpeg|svg|ico|webp|webmanifest)$/.test(path)) {
    headers.set("cache-control", "public, max-age=3600, stale-while-revalidate=86400");
  }
  return new Response(res.body, { status: res.status, headers });
}

function isPublicAsset(path: string): boolean {
  return PUBLIC_ASSETS.has(path) || path.startsWith("/css/") || path.startsWith("/fonts/");
}

function wantsCrossSiteCheck(path: string): boolean {
  return path === "/mcp" || path.startsWith("/mcp/") || path === "/api" || path.startsWith("/api/");
}

function isDocument(path: string): boolean {
  if (path === "/") return true;
  if (path.endsWith(".html")) return true;
  const leaf = path.slice(path.lastIndexOf("/") + 1);
  return leaf.length > 0 && !leaf.includes(".");
}

function loginLocation(url: URL): string {
  const next = url.pathname + url.search;
  if (next.length === 0 || next.length > 2048) return "/login";
  return "/login?next=" + encodeURIComponent(next);
}

function deny(request: Request, url: URL, path: string): Response {
  const headers = new Headers();
  if (readCookie(request.headers.get("cookie"), SESSION_COOKIE)) {
    headers.set("set-cookie", sessionCookieHeader("", requestIsSecure(request), 0));
  }
  if (path === "/mcp" || path.startsWith("/mcp/") || path === "/api" || path.startsWith("/api/")) {
    return json({ ok: false, error: "未登录" }, 401, headers);
  }
  if (isDocument(path)) {
    headers.set("location", loginLocation(url));
    headers.set("cache-control", "no-store");
    return new Response(null, { status: 302, headers });
  }
  return json({ ok: false, error: "未登录" }, 401, headers);
}

async function login(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  if (rejectsSensitiveWrite(request)) return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  const body = await readJsonLimited(request, LOGIN_BODY_BYTES);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  // Admin-init design: the administrator row is aligned from the repo
  // secrets at deploy time by scripts/sync-admin.mjs. Login reads the
  // database only — no environment bootstrap, no env-password recovery
  // path, nothing here writes the row.
  const users = await listUserRecords(env.DB);
  if (users.length === 0) return json({ ok: false, error: UNCONFIGURED }, 503);
  const password = readLoginPassword(body.value);
  if (password === null) return json({ ok: false, error: "请填写密码" }, 400);
  if (users.length > 1) {
    return json({ ok: false, error: "存在多个管理员账号，无法确定管理员" }, 409);
  }
  const user = users[0]!;

  const now = Date.now();
  const submittedName = readSubmittedUsername(body.value);
  const ip = clientAddress(request);
  const name = (submittedName ?? "").trim().toLowerCase();
  const keys = await Promise.all([
    loginRateKey("ip", ip ?? ""),
    loginRateKey("user", JSON.stringify([name, ip])),
    loginRateKey("user", JSON.stringify([name])),
  ]);
  for (const [i, key] of keys.entries()) {
    if (await recordLoginFailure(env.DB, key, now) > (i === 0 ? LOGIN_IP_FAILURE_LIMIT : LOGIN_FAILURE_LIMIT)) {
      return loginLimited(now);
    }
  }

  // Timing-constant: the password verification always runs against the
  // row hash first; username match and password correctness combine
  // afterwards, and both failures answer the same 401.
  const passwordOk = await verifyPassword(password, user.password_hash);
  const nameOk = submittedName !== null && usernamesEqual(submittedName, user.username);
  if (!passwordOk || !nameOk) {
    return json({ ok: false, error: "密码错误" }, 401);
  }
  if (user.disabled_at != null) return json({ ok: false, error: "账号已停用" }, 401);
  if (user.role !== "admin") return json({ ok: false, error: "仅管理员可以登录" }, 401);

  // Opportunistic upgrade: rehash at the current iteration count when
  // the stored hash predates it. A failed write never blocks login.
  if (storedHashIterations(user.password_hash) < PBKDF2_ITERATIONS) {
    try {
      await updatePasswordHash(env.DB, user.id, await hashPassword(password));
    } catch {
      // Retried on the next successful login.
    }
  }

  await Promise.all(keys.map(key => clearLoginFailures(env.DB, key, now)));
  return issueSessionFor(request, env, user);
}


// Session issuance stays in one place so the bootstrap path and the normal
// path cannot drift apart (including the TOTP challenge).
async function issueSessionFor(request: Request, env: Env, user: UserRecord): Promise<Response> {
  const totp = await findTotpUser(env.DB, user.id);
  if (totp?.totp_enabled_at != null && totp.totp_secret != null) {
    return startTotpChallenge(env, user);
  }
  return issueSession(request, env, { ...user, totp_enabled_at: totp?.totp_enabled_at ?? null });
}

async function logout(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  if (rejectsSensitiveWrite(request)) return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (token) await deleteSession(env.DB, await sha256Hex(token));
  const headers = new Headers();
  headers.set("set-cookie", sessionCookieHeader("", requestIsSecure(request), 0));
  return json({ ok: true }, 200, headers);
}

async function me(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  const user = await requireAdminUser(request, env);
  if (user instanceof Response) return user;
  const profileUsername = await getProfileUsername(env.DB);
  const username = profileUsername !== "" ? profileUsername : user.username;
  const binding = await getGithubBinding(env.DB, user.id);
  const avatarData = await getAvatarData(env.DB);
  return json({
    ok: true,
    user: publicUser(user),
    username,
    profile_username: profileUsername,
    avatar_data: avatarData,
    github_avatar_url: binding?.github_avatar_url ?? null,
  });
}

function loginLimited(now: number): Response {
  return json({ ok: false, error: "登录尝试过多，请稍后再试" }, 429, {
    "retry-after": String(loginRetryAfterSeconds(now)),
  });
}

function readLoginPassword(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const password = (value as Record<string, unknown>).password;
  if (typeof password !== "string") return null;
  if (password.length === 0 || password.length > 256) return null;
  return password;
}

function readSubmittedUsername(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (!Object.prototype.hasOwnProperty.call(value, "username")) return null;
  const username = (value as Record<string, unknown>).username;
  if (typeof username !== "string") return null;
  return username;
}

function usernamesEqual(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}
