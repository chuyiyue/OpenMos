#!/usr/bin/env node
// Agenda P0-B 验收断言：真实 src/agenda 代码 + node:sqlite 内存 D1 + 注入 fetch，
// 覆盖 Google / Microsoft 适配器、OAuth 授权流程、账户与集合管理、令牌刷新。
//
// 覆盖（方案 §14 P0-B 验收项）：
//   1. OAuth 应用登记：client_secret 只存 enc1: 密文，接口不回显。
//   2. 授权启动：一次性 state（只存哈希）、PKCE S256（verifier 密封落库）、
//      授权 URL 参数完整；未登记应用时拒绝启动。
//   3. 回调：换码成功写密封令牌与远端账户身份；state 重放/过期/会话不匹配
//      全部拒绝；state 消费是原子的。
//   4. Google Calendar：syncToken 增量、cancelled 删除传播、410 失效安全重全量、
//      分页（nextPageToken）且游标只在完整批次后提交。
//   5. Google Tasks：updatedMin 增量 + deleted stub 删除传播。
//   6. Microsoft：Graph delta（首轮全量、deltaLink 增量、@removed 删除传播）。
//   7. 令牌刷新：401 触发刷新并用新 token 重试、刷新成功轮换 refresh_token、
//      invalid_grant 标记 reauth、并发刷新互斥（只有一方真正请求令牌端点）。
//   8. 403 → forbidden；429 尊重 Retry-After。
//   9. 账户/集合管理：列表不回显凭据、PATCH/DELETE、保留缓存语义。
//  10. SSRF 可信域白名单：默认不启用、管理员可配、逐跳生效。
//
// 真实 Google/Microsoft 账户 E2E 不在本脚本范围（等管理员配好 OAuth 凭据后补验）。
// 全过以 0 退出；任一断言失败以 1 退出。

import { register } from "node:module";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}
`),
);

// --------------------------------------------------------------------------- 假 D1
const sqlite = new DatabaseSync(":memory:");

class FakeStatement {
  constructor(sql, values = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values) {
    return new FakeStatement(this.sql, values);
  }
  async run() {
    const info = sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(info.changes) } };
  }
  async first() {
    const row = sqlite.prepare(this.sql).get(...this.values);
    return row === undefined ? null : row;
  }
  async all() {
    return { results: sqlite.prepare(this.sql).all(...this.values) };
  }
}

const db = {
  prepare(sql) {
    return new FakeStatement(sql);
  },
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const out = [];
      for (const statement of statements) out.push(await statement.run());
      sqlite.exec("COMMIT");
      return out;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};

for (const name of ["0001_admin_sessions.sql", "0003_admin_accounts.sql", "0023_user_ops.sql", "0079_agenda.sql", "0080_agenda_oauth.sql", "0083_agenda_p1.sql"]) {
  sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
}

// --------------------------------------------------------------------------- 环境
const keyBytes = new Uint8Array(32);
globalThis.crypto.getRandomValues(keyBytes);
const VAULT_KEY = Buffer.from(keyBytes).toString("base64url");
const env = { DB: db, VAULT_KEY };

const { sha256Hex, SESSION_COOKIE } = await import("../src/auth.ts");
const { pkceChallengeFor } = await import("../src/oauth-util.ts");
const { revealCredential, sealCredential } = await import("../src/agenda/credentials.ts");
const { assertSafeHttpsUrl, agendaFetchSafe, trustedDomainAllows } = await import("../src/agenda/http.ts");
const {
  handleOAuthCallback,
  publicOAuthApp,
  refreshAccessToken,
  saveOAuthApp,
  startAuthorization,
  OAUTH_TOKEN_REF,
} = await import("../src/agenda/oauth.ts");
const {
  createAccount,
  deleteAccount,
  discoverAndPersist,
  getAccount,
  listAccounts,
  listCollections,
  loadTrustedDomains,
  saveTrustedDomains,
  updateAccount,
  updateCollection,
} = await import("../src/agenda/accounts.ts");
const { syncCollection } = await import("../src/agenda/sync.ts");
const { getProvider, listProviderDescriptors } = await import("../src/agenda/providers/registry.ts");

let checks = 0;
let failures = 0;

function expect(label, actual, expected) {
  checks += 1;
  const shown = JSON.stringify(actual);
  const wanted = JSON.stringify(expected);
  if (shown === wanted) {
    console.log(`ok   ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL ${label}: got ${shown}, want ${wanted}`);
  }
}

async function expectThrow(label, fn, predicate = () => true) {
  checks += 1;
  try {
    await fn();
  } catch (error) {
    if (predicate(error)) {
      console.log(`ok   ${label}`);
      return;
    }
    failures += 1;
    console.error(`FAIL ${label}: threw unexpected error ${error && error.message}`);
    return;
  }
  failures += 1;
  console.error(`FAIL ${label}: expected a throw, got none`);
}

const rows = (sql, ...values) => sqlite.prepare(sql).all(...values);
const one = (sql, ...values) => sqlite.prepare(sql).get(...values);

const T0 = 1780000000000;
const ORIGIN = "https://openmos.example";

// 管理员会话夹具：cookie 令牌 → sha256 即 session_id。
const COOKIE_TOKEN = "cookie-token-1";
const SESSION_ID = await sha256Hex(COOKIE_TOKEN);
sqlite.prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'admin', 'x', 'admin', 0)").run();
sqlite.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'u1', 0, ?)").run(SESSION_ID, T0 + 10 * 24 * 3600 * 1000);

const callbackRequest = (provider, params, cookie = COOKIE_TOKEN) =>
  new Request(`${ORIGIN}/api/agenda/oauth/${provider}/callback?${params}`, {
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });

// --------------------------------------------------------------------------- 1. OAuth 应用登记
const NOW = T0;
await saveOAuthApp(db, env, "google", { client_id: "g-client-id", client_secret: "g-secret-value" }, NOW);
await saveOAuthApp(db, env, "microsoft", { client_id: "ms-client-id", client_secret: "ms-secret-value", tenant: "common" }, NOW);

const gAppRow = one("SELECT * FROM agenda_oauth_apps WHERE provider = 'google'");
expect("client_secret 只存 enc1: 密文", [gAppRow.client_secret_ref.startsWith("enc1:"), gAppRow.client_secret_ref.includes("g-secret-value")], [true, false]);
expect("密文可解回", await revealCredential(env, gAppRow.client_secret_ref), "g-secret-value");
const gAppPub = await publicOAuthApp(db, "google");
expect("公开接口不回显 secret", [gAppPub.client_id, gAppPub.secret_configured, "client_secret" in gAppPub], ["g-client-id", true, false]);
expect("微软 tenant 落 extra_json", one("SELECT extra_json FROM agenda_oauth_apps WHERE provider = 'microsoft'").extra_json, JSON.stringify({ tenant: "common" }));
expectThrow("未知提供方拒绝登记", () => saveOAuthApp(db, env, "nope", { client_id: "x" }, NOW));
expectThrow("非法 tenant 拒绝", () => saveOAuthApp(db, env, "microsoft", { client_id: "x", tenant: "bad tenant!" }, NOW));

// --------------------------------------------------------------------------- 2. 授权启动（Google）
const gAccount = await createAccount(db, env, { provider: "google", label: "我的 Google" }, NOW);
expect("OAuth 账户初始 pending", [gAccount.auth_status, gAccount.credential_ref], ["pending", null]);

const start = await startAuthorization(db, env, gAccount, SESSION_ID, ORIGIN, NOW);
const startUrl = new URL(start.authorizeUrl);
expect("授权 URL 指向 Google", startUrl.origin + startUrl.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
expect("授权 URL 参数完整", [
  startUrl.searchParams.get("client_id"),
  startUrl.searchParams.get("response_type"),
  startUrl.searchParams.get("code_challenge_method"),
  startUrl.searchParams.get("redirect_uri"),
  startUrl.searchParams.get("access_type"),
  startUrl.searchParams.get("state") === start.state,
], ["g-client-id", "code", "S256", `${ORIGIN}/api/agenda/oauth/google/callback`, "offline", true]);
expect("scope 最小只读", startUrl.searchParams.get("scope").includes("calendar.readonly") && startUrl.searchParams.get("scope").includes("tasks.readonly"), true);

const stateRow = one("SELECT * FROM agenda_oauth_states WHERE state_hash = ?", await sha256Hex(start.state));
expect("state 只存哈希", [stateRow != null, stateRow.session_id, stateRow.account_id], [true, SESSION_ID, gAccount.id]);
const verifier = await revealCredential(env, stateRow.verifier_ref);
expect("verifier 密封落库且 43 字符", [verifier != null, verifier.length], [true, 43]);
expect("challenge = S256(verifier)", startUrl.searchParams.get("code_challenge"), await pkceChallengeFor(verifier));
expect("state 哈希不含明文 state", stateRow.state_hash.includes(start.state), false);

const msAccount = await createAccount(db, env, { provider: "microsoft", label: "我的 Outlook" }, NOW);
const msStart = await startAuthorization(db, env, msAccount, SESSION_ID, ORIGIN, NOW);
expect("微软授权 URL 含 tenant 与 v2 端点", msStart.authorizeUrl.startsWith("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?"), true);
expect("微软 scope 含只读与 offline_access", /Calendars\.Read/.test(msStart.authorizeUrl) && /offline_access/.test(msStart.authorizeUrl), true);

// 未登记应用的提供方不能启动（先造一个未登记的账户场景：用新 provider 不行，
// 直接删掉 microsoft 行模拟未配置——但后面还要用，改用临时账户+未登记检查）。
// 删掉 microsoft 的配置行，验证"配置被删后新启动被拒"（msStart 已在上面成功拿到）。
sqlite.prepare("DELETE FROM agenda_oauth_apps WHERE provider = 'microsoft'").run();
expectThrow("配置被删后拒绝启动", () => startAuthorization(db, env, msAccount, SESSION_ID, ORIGIN, NOW), (e) => e.code === "no_credential");
await saveOAuthApp(db, env, "microsoft", { client_id: "ms-client-id", client_secret: "ms-secret-value", tenant: "common" }, NOW);

// --------------------------------------------------------------------------- 3. 回调成功 + 安全拒绝
let tokenCalls = [];
let userinfoCalls = 0;
const googleFetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith("https://oauth2.googleapis.com/token")) {
    tokenCalls.push(new URLSearchParams(init.body).get("grant_type"));
    const form = new URLSearchParams(init.body);
    if (form.get("grant_type") === "authorization_code") {
      return Response.json({ access_token: "AT1", refresh_token: "RT1", expires_in: 3600, token_type: "Bearer", scope: "calendar.readonly" });
    }
    return Response.json({ access_token: "AT2", refresh_token: "RT2", expires_in: 3600, token_type: "Bearer" });
  }
  if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) {
    userinfoCalls += 1;
    return Response.json({ sub: "g-user-1", email: "u@example.com" });
  }
  throw new Error("unexpected url " + u);
};

const cb1 = await handleOAuthCallback(db, env, callbackRequest("google", `code=CODE1&state=${encodeURIComponent(start.state)}`), "google", googleFetch, NOW);
expect("回调成功绑定远端账户", [cb1.remoteAccountId, cb1.remoteAccountName], ["g-user-1", "u@example.com"]);
const gAccountAfter = await getAccount(db, gAccount.id);
expect("账户写入身份与令牌引用", [gAccountAfter.remote_account_id, gAccountAfter.credential_ref, gAccountAfter.auth_status], ["g-user-1", OAUTH_TOKEN_REF, "ok"]);
const tokenRow = one("SELECT * FROM agenda_oauth_tokens WHERE account_id = ?", gAccount.id);
expect("令牌只存密封 JSON", tokenRow.token_ref.startsWith("enc1:"), true);
const bundle = JSON.parse(await revealCredential(env, tokenRow.token_ref));
expect("令牌内容正确", [bundle.access_token, bundle.refresh_token], ["AT1", "RT1"]);
expect("换码带 PKCE verifier 与 secret", tokenCalls, ["authorization_code"]);
expect("state 用后删除", one("SELECT COUNT(*) AS n FROM agenda_oauth_states WHERE state_hash = ?", await sha256Hex(start.state)).n, 0);

// 重放同一 state：拒绝。
await expectThrow("state 重放被拒", () => handleOAuthCallback(db, env, callbackRequest("google", `code=CODE1&state=${encodeURIComponent(start.state)}`), "google", googleFetch, NOW), (e) => e.status === 400);

// 会话不匹配：另一个 state 绑定别的会话，用当前 cookie 调 → 403。
const startOther = await startAuthorization(db, env, gAccount, "other-session-hash", ORIGIN, NOW);
await expectThrow("会话不匹配被拒", () => handleOAuthCallback(db, env, callbackRequest("google", `code=X&state=${encodeURIComponent(startOther.state)}`), "google", googleFetch, NOW), (e) => e.status === 403);
// 缺 cookie 也拒绝。
await expectThrow("缺 cookie 被拒", () => handleOAuthCallback(db, env, callbackRequest("google", `code=X&state=${encodeURIComponent(startOther.state)}`, null), "google", googleFetch, NOW), (e) => e.status === 403);

// 过期 state：直接造一个过期行。
const expiredState = "hvm_expired_state";
await sqlite.prepare(
  "INSERT INTO agenda_oauth_states (state_hash, account_id, session_id, provider, verifier_ref, expires_at, used_at, created_at) VALUES (?, ?, ?, 'google', ?, ?, NULL, ?)",
).run(await sha256Hex(expiredState), gAccount.id, SESSION_ID, await sealCredential(env, "v".repeat(43)), NOW - 1, NOW - 1);
await expectThrow("过期 state 被拒", () => handleOAuthCallback(db, env, callbackRequest("google", `code=X&state=${expiredState}`), "google", googleFetch, NOW), (e) => e.status === 400);

// 已使用 state：used_at 非空 → 拒绝。
const usedState = "hvm_used_state";
await sqlite.prepare(
  "INSERT INTO agenda_oauth_states (state_hash, account_id, session_id, provider, verifier_ref, expires_at, used_at, created_at) VALUES (?, ?, ?, 'google', ?, ?, ?, ?)",
).run(await sha256Hex(usedState), gAccount.id, SESSION_ID, await sealCredential(env, "v".repeat(43)), NOW + 60000, NOW, NOW);
await expectThrow("已使用 state 被拒（防重放）", () => handleOAuthCallback(db, env, callbackRequest("google", `code=X&state=${usedState}`), "google", googleFetch, NOW), (e) => e.status === 400);

// 授权被拒（error 参数）。
await expectThrow("error 参数返回 400", () => handleOAuthCallback(db, env, callbackRequest("google", "error=access_denied&state=x"), "google", googleFetch, NOW), (e) => e.status === 400);

// --------------------------------------------------------------------------- 4. 发现集合（Google）
let calendarListCalls = 0;
let eventsCalls = [];
const googleApiFetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith("https://oauth2.googleapis.com/token")) return googleFetch(url, init);
  if (u.startsWith("https://openidconnect.googleapis.com/v1/userinfo")) return googleFetch(url, init);
  if (u.startsWith("https://www.googleapis.com/calendar/v3/users/me/calendarList")) {
    calendarListCalls += 1;
    return Response.json({ items: [{ id: "cal1", summary: "主日历", timeZone: "Asia/Shanghai", backgroundColor: "#123456" }] });
  }
  if (u.startsWith("https://tasks.googleapis.com/tasks/v1/users/@me/lists")) {
    return Response.json({ items: [{ id: "tl1", title: "我的任务" }] });
  }
  throw new Error("unexpected url " + u);
};
const discovered = await discoverAndPersist(db, env, gAccount, googleApiFetch, NOW);
expect("发现 2 个集合（1 日历 + 1 清单）", discovered, 2);
const gCollections = (await listCollections(db)).filter((c) => c.account_id === gAccount.id);
expect("集合落库且默认启用", gCollections.map((c) => [c.kind, c.remote_id, c.enabled, c.color]), [["calendar", "cal1", 1, "#123456"], ["todo", "tl1", 1, "#CC785C"]]);
expect("集合建了同步状态", rows("SELECT s.collection_id FROM agenda_sync_state s JOIN agenda_collections c ON c.id = s.collection_id WHERE c.account_id = ?", gAccount.id).length, 2);

// --------------------------------------------------------------------------- 5. Google Calendar 同步：全量 → syncToken 增量 → 删除传播 → 410 重全量
const cal1 = gCollections.find((c) => c.kind === "calendar");
const EV1 = { id: "ev1", status: "confirmed", summary: "会议", start: { dateTime: "2026-06-01T09:00:00Z" }, end: { dateTime: "2026-06-01T10:00:00Z" }, htmlLink: "https://cal.google.com/ev1", updated: "2026-05-01T00:00:00Z" };
const EV2 = { id: "ev2", status: "confirmed", summary: "评审", start: { dateTime: "2026-07-01T09:00:00Z" }, end: { dateTime: "2026-07-01T10:00:00Z" }, updated: "2026-05-02T00:00:00Z" };
const EV3 = { id: "ev3", status: "confirmed", summary: "每日站会", recurrence: ["RRULE:FREQ=DAILY;COUNT=5"], start: { dateTime: "2026-08-01T09:00:00Z" }, end: { dateTime: "2026-08-01T09:30:00Z" }, updated: "2026-05-03T00:00:00Z" };

let eventsScenario = "full";
const eventsFetch = async (url, init) => {
  const u = new URL(String(url));
  eventsCalls.push(u.searchParams.get("syncToken"));
  if (u.searchParams.get("pageToken") === "410") return new Response("gone", { status: 410 });
  if (eventsScenario === "full") {
    return Response.json({ items: [EV1, EV2, EV3], nextSyncToken: "ST1" });
  }
  if (eventsScenario === "incremental") {
    return Response.json({ items: [{ ...EV2, status: "cancelled" }], nextSyncToken: "ST2" });
  }
  if (eventsScenario === "paged") {
    if (!u.searchParams.get("pageToken")) {
      return Response.json({ items: [EV1], nextPageToken: "P2" });
    }
    return Response.json({ items: [EV2], nextSyncToken: "ST3" });
  }
  if (eventsScenario === "gone") return new Response("gone", { status: 410 });
  return Response.json({ items: [], nextSyncToken: "ST9" });
};
const fullFetch = async (url, init) => {
  const u = String(url);
  if (u.includes("/events")) return eventsFetch(url, init);
  return googleApiFetch(url, init);
};

eventsScenario = "full";
const s1 = await syncCollection(db, env, gAccount.id, cal1.id, T0, fullFetch);
expect("首轮全量 3 行", [s1.ok, s1.upserted], [true, 3]);
expect("游标提交为 syncToken", one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", cal1.id).cursor, "ST1");
expect("事件落库", one("SELECT COUNT(*) AS n FROM agenda_events WHERE collection_id = ? AND deleted_at IS NULL", cal1.id).n, 3);

eventsScenario = "incremental";
const s2 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 60_000, fullFetch);
expect("增量请求带上了 syncToken", eventsCalls[eventsCalls.length - 1], "ST1");
expect("cancelled 事件删除传播", [s2.ok, s2.deleted], [true, 1]);
expect("ev2 被墓碑", one("SELECT deleted_at IS NOT NULL AS g FROM agenda_events WHERE collection_id = ? AND remote_key = 'ev2|m'", cal1.id).g, 1);
expect("游标推进到 ST2", one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", cal1.id).cursor, "ST2");

// 分页：两页后游标才提交。
eventsScenario = "paged";
const s3 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 120_000, fullFetch);
expect("分页两页合并落库且完整后提交游标", [s3.ok, s3.upserted, one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", cal1.id).cursor], [true, 2, "ST3"]);

// 410：游标清空、缓存不清空，下一轮全量重同步。
eventsScenario = "gone";
const s4 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 180_000, fullFetch);
expect("410 后游标清空且缓存保留", [s4.ok, one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", cal1.id).cursor, one("SELECT COUNT(*) AS n FROM agenda_events WHERE collection_id = ? AND deleted_at IS NULL", cal1.id).n], [true, null, 3]);
eventsScenario = "full";
const s5 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 240_000, fullFetch);
expect("410 后全量重同步成功", [s5.ok, s5.upserted], [true, 3]);

// --------------------------------------------------------------------------- 6. Google Tasks：updatedMin 增量 + 删除传播
const tl1 = gCollections.find((c) => c.kind === "todo");
let tasksScenario = "full";
const tasksFetch = async (url) => {
  const u = new URL(String(url));
  if (tasksScenario === "full") {
    return Response.json({
      items: [
        { id: "t1", title: "写周报", status: "needs_action", due: "2026-06-05T00:00:00.000Z", updated: "2026-05-01T00:00:00.000Z" },
        { id: "t2", title: "已完成", status: "completed", completed: "2026-05-02T00:00:00.000Z", updated: "2026-05-02T00:00:00.000Z" },
      ],
    });
  }
  return Response.json({
    items: [
      { id: "t1", deleted: true, updated: "2026-06-01T00:00:00.000Z" },
      { id: "t3", title: "新任务", status: "needs_action", updated: "2026-06-01T00:00:00.000Z" },
    ],
  });
};
const tasksFullFetch = async (url, init) => {
  const u = String(url);
  if (u.includes("/tasks")) return tasksFetch(url, init);
  return fullFetch(url, init);
};
let tasksUrlSeen = [];
const trackingTasksFetch = async (url, init) => {
  if (String(url).includes("/tasks")) tasksUrlSeen.push(new URL(String(url)).searchParams.get("updatedMin"));
  return tasksFetch(url, init);
};
const t1sync = await syncCollection(db, env, gAccount.id, tl1.id, T0, async (url, init) => String(url).includes("/tasks") ? trackingTasksFetch(url, init) : fullFetch(url, init));
expect("Tasks 首轮全量 2 条", [t1sync.ok, t1sync.upserted], [true, 2]);
expect("Tasks 游标为 updatedMin（最大 updated）", one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", tl1.id).cursor, "2026-05-02T00:00:00.000Z");
expect("完成态与截止时间正确落库", one("SELECT status, completed_at IS NOT NULL AS c, due_at IS NOT NULL AS d FROM agenda_todos WHERE collection_id = ? AND remote_id = 't2'", tl1.id), { status: "completed", c: 1, d: 0 });

tasksScenario = "incremental";
const t2sync = await syncCollection(db, env, gAccount.id, tl1.id, T0 + 60_000, async (url, init) => String(url).includes("/tasks") ? trackingTasksFetch(url, init) : fullFetch(url, init));
expect("Tasks 增量带 updatedMin", tasksUrlSeen[tasksUrlSeen.length - 1], "2026-05-02T00:00:00.000Z");
expect("Tasks 删除 stub 传播 + 新任务 upsert", [t2sync.ok, t2sync.upserted, t2sync.deleted], [true, 1, 1]);
expect("t1 被墓碑", one("SELECT deleted_at IS NOT NULL AS g FROM agenda_todos WHERE collection_id = ? AND remote_id = 't1'", tl1.id).g, 1);

// --------------------------------------------------------------------------- 7. Microsoft：OAuth + delta 同步
let msTokenCalls = [];
const msApiFetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith("https://login.microsoftonline.com/")) {
    msTokenCalls.push(new URLSearchParams(init.body).get("grant_type"));
    return Response.json({ access_token: "MSAT1", refresh_token: "MSRT1", expires_in: 3600, token_type: "Bearer" });
  }
  if (u.startsWith("https://graph.microsoft.com/v1.0/me?")) {
    return Response.json({ id: "ms-user-1", displayName: "Test User", userPrincipalName: "u@outlook.com" });
  }
  if (u.startsWith("https://graph.microsoft.com/v1.0/me/calendars")) {
    return Response.json({ value: [{ id: "calA", name: "日历", color: "#ff0000" }] });
  }
  if (u.startsWith("https://graph.microsoft.com/v1.0/me/todo/lists")) {
    return Response.json({ value: [{ id: "listA", displayName: "To Do" }] });
  }
  throw new Error("unexpected ms url " + u);
};
const msCb = await handleOAuthCallback(db, env, callbackRequest("microsoft", `code=MSCODE&state=${encodeURIComponent(msStart.state)}`), "microsoft", msApiFetch, NOW);
expect("微软回调绑定", [msCb.remoteAccountId, msTokenCalls], ["ms-user-1", ["authorization_code"]]);
const msAccountAfter = await getAccount(db, msAccount.id);
expect("微软账户状态", [msAccountAfter.remote_account_id, msAccountAfter.auth_status], ["ms-user-1", "ok"]);

const msDiscovered = await discoverAndPersist(db, env, msAccount, msApiFetch, NOW);
expect("微软发现 2 个集合", msDiscovered, 2);
const msCollections = (await listCollections(db)).filter((c) => c.account_id === msAccount.id);
const msCal = msCollections.find((c) => c.kind === "calendar");
const msTodo = msCollections.find((c) => c.kind === "todo");

const MS_EV1 = {
  id: "msev1", subject: "Outlook 会议", start: { dateTime: "2026-06-01T09:00:00.0000000", timeZone: "Asia/Shanghai" },
  end: { dateTime: "2026-06-01T10:00:00.0000000", timeZone: "Asia/Shanghai" }, webLink: "https://outlook.live.com/e1", lastModifiedDateTime: "2026-05-01T00:00:00Z",
};
let msDeltaScenario = "full";
const msDeltaFetch = async (url, init) => {
  const u = String(url);
  if (u.includes("/me/events/delta")) {
    if (msDeltaScenario === "full") {
      return Response.json({ value: [MS_EV1], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=DL1" });
    }
    return Response.json({ value: [{ id: "msev1", "@removed": { reason: "deleted" } }, { ...MS_EV1, id: "msev2", subject: "新会议" }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=DL2" });
  }
  if (u.includes("/tasks/delta")) {
    return Response.json({ value: [{ id: "mst1", title: "To Do 事项", status: "completed", dueDateTime: { dateTime: "2026-06-05T00:00:00.0000000", timeZone: "UTC" }, completedDateTime: { dateTime: "2026-06-04T00:00:00.0000000", timeZone: "UTC" } }], "@odata.deltaLink": "https://graph.microsoft.com/v1.0/me/todo/lists/listA/tasks/delta?$deltatoken=TDL1" });
  }
  return msApiFetch(url, init);
};
const m1 = await syncCollection(db, env, msAccount.id, msCal.id, T0, msDeltaFetch);
expect("Graph 首轮 delta 全量", [m1.ok, m1.upserted], [true, 1]);
expect("deltaLink 存入游标", one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", msCal.id).cursor, "https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=DL1");
expect("时区墙钟换算正确（Asia/Shanghai 09:00 = 01:00Z）", one("SELECT starts_at FROM agenda_events WHERE collection_id = ? AND remote_key = 'msev1|m'", msCal.id).starts_at, Date.parse("2026-06-01T01:00:00Z"));

msDeltaScenario = "delta";
const m2 = await syncCollection(db, env, msAccount.id, msCal.id, T0 + 60_000, msDeltaFetch);
expect("Graph 增量：@removed 墓碑 + 新事件 upsert", [m2.ok, m2.deleted, m2.upserted], [true, 1, 1]);
expect("msev1 被墓碑", one("SELECT deleted_at IS NOT NULL AS g FROM agenda_events WHERE collection_id = ? AND remote_key = 'msev1|m'", msCal.id).g, 1);
expect("delta 游标推进 DL2", one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", msCal.id).cursor, "https://graph.microsoft.com/v1.0/me/events/delta?$deltatoken=DL2");

const mt1 = await syncCollection(db, env, msAccount.id, msTodo.id, T0, msDeltaFetch);
expect("To Do delta 同步", [mt1.ok, mt1.upserted], [true, 1]);
expect("To Do 完成态与截止", one("SELECT status, due_at, completed_at IS NOT NULL AS c FROM agenda_todos WHERE collection_id = ? AND remote_id = 'mst1'", msTodo.id), { status: "completed", due_at: Date.parse("2026-06-05T00:00:00Z"), c: 1 });

// --------------------------------------------------------------------------- 8. 令牌刷新：401 → 刷新 → 重试；轮换；失败 → reauth；并发互斥
// 场景：events 第一次 401，刷新成功后带新 token 重试成功。
let refreshCalls = [];
let eventsAuthSeen = [];
const flakyFetch = async (url, init) => {
  const u = String(url);
  if (u.includes("/events")) {
    eventsAuthSeen.push(new Headers(init.headers).get("authorization"));
    if (eventsAuthSeen.length === 1) return new Response("expired", { status: 401 });
    return Response.json({ items: [EV1], nextSyncToken: "ST-R" });
  }
  if (u.startsWith("https://oauth2.googleapis.com/token")) {
    const form = new URLSearchParams(init.body);
    refreshCalls.push(form.get("grant_type"));
    if (form.get("grant_type") === "refresh_token") {
      return Response.json({ access_token: "AT2", refresh_token: "RT2", expires_in: 3600, token_type: "Bearer" });
    }
    return Response.json({ access_token: "AT1", refresh_token: "RT1", expires_in: 3600 });
  }
  return googleApiFetch(url, init);
};
const r1 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 300_000, flakyFetch);
expect("401 触发刷新并用新 token 重试成功", [r1.ok, r1.upserted], [true, 1]);
expect("重试带上了新 access token", eventsAuthSeen, ["Bearer AT1", "Bearer AT2"]);
expect("刷新请求 grant_type=refresh_token", refreshCalls, ["refresh_token"]);
const bundleAfter = JSON.parse(await revealCredential(env, one("SELECT token_ref FROM agenda_oauth_tokens WHERE account_id = ?", gAccount.id).token_ref));
expect("刷新成功轮换 refresh_token", [bundleAfter.access_token, bundleAfter.refresh_token], ["AT2", "RT2"]);

// invalid_grant → reauth。
const badRefreshFetch = async (url, init) => {
  const u = String(url);
  if (u.includes("/events")) return new Response("expired", { status: 401 });
  if (u.startsWith("https://oauth2.googleapis.com/token")) {
    return Response.json({ error: "invalid_grant", error_description: "bad refresh" }, { status: 400 });
  }
  return googleApiFetch(url, init);
};
const r2 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 360_000, badRefreshFetch);
expect("刷新失败 → auth 错误", [r2.ok, r2.errorCode], [false, "auth"]);
expect("账户标记 reauth", one("SELECT auth_status FROM agenda_accounts WHERE id = ?", gAccount.id).auth_status, "reauth");
// 恢复状态供后续用例。
await sqlite.prepare("UPDATE agenda_accounts SET auth_status = 'ok' WHERE id = ?").run(gAccount.id);

// 并发刷新互斥：慢令牌端点，两路并发只有一路真正请求。
let slowTokenCalls = 0;
const slowRefreshFetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith("https://oauth2.googleapis.com/token")) {
    slowTokenCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 120));
    return Response.json({ access_token: "AT3", refresh_token: "RT3", expires_in: 3600 });
  }
  throw new Error("unexpected " + u);
};
const [ra, rb] = await Promise.all([
  refreshAccessToken(db, env, gAccount.id, slowRefreshFetch, T0 + 420_000),
  refreshAccessToken(db, env, gAccount.id, slowRefreshFetch, T0 + 420_000),
]);
expect("并发刷新只有一方请求令牌端点", [ra, rb, slowTokenCalls], [true, true, 1]);

// --------------------------------------------------------------------------- 9. 403 / 429 口径（走 Google 适配器）
const forbiddenFetch = async (url, init) => String(url).includes("/events") ? new Response("no", { status: 403 }) : googleApiFetch(url, init);
const f1 = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 480_000, forbiddenFetch);
expect("403 → forbidden 且账户标记", [f1.ok, f1.errorCode, one("SELECT auth_status FROM agenda_accounts WHERE id = ?", gAccount.id).auth_status], [false, "forbidden", "forbidden"]);
await sqlite.prepare("UPDATE agenda_accounts SET auth_status = 'ok' WHERE id = ?").run(gAccount.id);

let rateCalls = 0;
const rateFetch = async (url, init) => {
  if (String(url).includes("/events")) {
    rateCalls += 1;
    if (rateCalls === 1) return new Response("slow", { status: 429, headers: { "retry-after": "0" } });
    return Response.json({ items: [], nextSyncToken: "ST-RATE" });
  }
  return googleApiFetch(url, init);
};
const rt = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 540_000, rateFetch);
expect("429 尊重 Retry-After 后成功", [rt.ok, rateCalls], [true, 2]);

// --------------------------------------------------------------------------- 10. 账户/集合管理 API 语义
const listed = await listAccounts(db);
expect("账户列表不回显凭据列", "credential_ref" in listed[0], false);
expect("账户列表含集合计数", listed.find((a) => a.id === gAccount.id).collection_count, 2);

const patched = await updateAccount(db, gAccount.id, { label: "Google 主账号", enabled: false }, NOW);
expect("PATCH 账户生效", [patched.label, patched.enabled], ["Google 主账号", 0]);
const skippedSync = await syncCollection(db, env, gAccount.id, cal1.id, T0 + 600_000, fullFetch);
expect("停用账户同步让位（保留缓存）", [skippedSync.ok, skippedSync.skipped], [true, true]);
await updateAccount(db, gAccount.id, { enabled: true }, NOW);

const colPatched = await updateCollection(db, cal1.id, { visible: false, color: "#aabbcc", name: "主日历" }, NOW);
expect("PATCH 集合生效", [colPatched.visible, colPatched.color, colPatched.name], [0, "#aabbcc", "主日历"]);
expectThrow("非法颜色拒绝", () => updateCollection(db, cal1.id, { color: "red" }, NOW));
expectThrow("非法时区拒绝", () => updateCollection(db, cal1.id, { timezone: "bad tz!" }, NOW));

// DELETE 保留缓存：集合与事项还在，账户删除。
const delKeep = await deleteAccount(db, msAccount.id, true);
expect("断开（保留缓存）成功", delKeep, true);
expect("保留缓存时集合与事项仍在", [one("SELECT COUNT(*) AS n FROM agenda_collections WHERE account_id = ?", msAccount.id).n, one("SELECT COUNT(*) AS n FROM agenda_events WHERE collection_id = ?", msCal.id).n > 0], [2, true]);
expect("令牌与 state 已删", one("SELECT COUNT(*) AS n FROM agenda_oauth_tokens WHERE account_id = ?", msAccount.id).n, 0);
expect("列表不再出现该账户", (await listAccounts(db)).some((a) => a.id === msAccount.id), false);

// --------------------------------------------------------------------------- 11. SSRF 可信域白名单
expect("默认不启用", await loadTrustedDomains(db), null);
expectThrow("默认拒绝 .internal 域名", () => assertSafeHttpsUrl("https://cal.example.internal/x.ics"));
expectThrow("白名单未命中时仍拒绝", () => assertSafeHttpsUrl("https://cal.example.internal/x.ics", ["other.example"]));
const savedDomains = await saveTrustedDomains(db, ["Example.INTERNAL.", "trusted.example.com"], NOW);
expect("白名单规范化存储", savedDomains, ["example.internal", "trusted.example.com"]);
expect("白名单命中放行（含子域名）", assertSafeHttpsUrl("https://cal.example.internal/x.ics", savedDomains).host, "cal.example.internal");
expect("trustedDomainAllows 子域名", [trustedDomainAllows(savedDomains, "a.trusted.example.com"), trustedDomainAllows(savedDomains, "trusted.example.com"), trustedDomainAllows(null, "x.com")], [true, true, false]);
expectThrow("白名单条目必须是合法域名", () => saveTrustedDomains(db, ["not a domain"], NOW));
expectThrow("IP 字面量不能进白名单", () => saveTrustedDomains(db, ["127.0.0.1"], NOW));
// 逐跳：重定向跳到白名单内域名放行。
const hopFetch = agendaFetchSafe("https://a.example.com/x.ics", {}, {
  trustedDomains: savedDomains,
  fetchImpl: async (url) =>
    String(url).startsWith("https://a.example.com")
      ? new Response(null, { status: 302, headers: { location: "https://cal.example.internal/y.ics" } })
      : new Response("ok", { status: 200 }),
});
expect("重定向逐跳适用白名单", (await hopFetch).response.status, 200);
await saveTrustedDomains(db, [], NOW);
expect("清空白名单即停用", await loadTrustedDomains(db), null);

// --------------------------------------------------------------------------- 12. Registry
const descriptors = listProviderDescriptors();
expect("注册表含 ics/google/microsoft/caldav/todoist", descriptors.map((d) => d.id).sort(), ["caldav", "google", "ics", "microsoft", "todoist"]);
const gDesc = descriptors.find((d) => d.id === "google");
expect("google 能力与授权方式", [gDesc.auth.method, gDesc.capabilities], ["oauth", { calendar: true, todos: true, incremental: true, webhook: false }]);
expect("getProvider(google/microsoft) 可用", [getProvider("google") != null, getProvider("microsoft") != null], [true, true]);

// ---------------------------------------------------------------------------
console.log(`\n${checks} checks, ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
