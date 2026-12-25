#!/usr/bin/env node
// Agenda 嘀嗒清单验收断言：官方 Open API（developer.dida365.com）区域配置。
// 真实 src 代码 + node:sqlite 内存 D1 + 注入 fetch。协议形态按
// https://developer.dida365.com/docs/openapi.md （2026-11-12）核验，不沿用
// TickTick 的 /user。先加载 agenda-http，嘀嗒清单才登记进注册表；只引用
// registry 的旧脚本仍看到 P2 的六项列表。
//
// 覆盖：授权 URL / scope、令牌端点 Basic Auth + scope 表单、完整快照、
// 删除墓碑、已完成任务、仅日期截止、能力标记、凭据密封、聚合 feed 防循环、
// 429 / 401 / 403 / 5xx 退避上限、项目列表分页停止条件。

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

const sqlite = new DatabaseSync(":memory:");

class FakeStatement {
  constructor(sql, values = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values) {
    const statement = new FakeStatement(this.sql, values);
    statement.sqlite = this.sqlite;
    return statement;
  }
  async run() {
    const info = this.sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(info.changes) } };
  }
  async first() {
    const row = this.sqlite.prepare(this.sql).get(...this.values);
    return row === undefined ? null : row;
  }
  async all() {
    return { results: this.sqlite.prepare(this.sql).all(...this.values) };
  }
}

const db = {
  prepare(sql) {
    const statement = new FakeStatement(sql);
    statement.sqlite = sqlite;
    return statement;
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

for (const name of [
  "0001_admin_sessions.sql",
  "0003_admin_accounts.sql",
  "0006_calendar.sql",
  "0023_user_ops.sql",
  "0079_agenda.sql",
  "0080_agenda_oauth.sql",
  "0081_agenda_p0c.sql",
  "0082_agenda_p0d.sql",
  "0083_agenda_p1.sql",
]) {
  sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
}

const keyBytes = new Uint8Array(32);
globalThis.crypto.getRandomValues(keyBytes);
const VAULT_KEY = Buffer.from(keyBytes).toString("base64url");
const env = { DB: db, VAULT_KEY };

await import("../src/agenda/agenda-http.ts");
// 添加数据源对话框的 provider 取值集合：从 public/agenda/config.js 解析（连接配置），不依赖具体
// 控件形态。三种形态都认——
//   1. 原生下拉的 <option value="ics"> 字面量；
//   2. 分段 / 按钮上的 data-provider="ics" 字面量；
//   3. 分段控件用的取值表（SOURCE_TYPES = [["ics", "ICS 订阅"], …]）。
// 第 3 种是现在 agenda/config.js 的样子：标签在表里，按钮由表渲染，所以只扫属性
// 会漏掉除默认值以外的取值。
const PROVIDER_VALUES = ["ics", "google", "microsoft", "caldav", "todoist", "ticktick", "dida365"];
function providerValues(source) {
  const found = new Set();
  for (const match of source.matchAll(/data-provider="([a-z0-9]+)"|value="([a-z0-9]+)"/g)) {
    found.add(match[1] || match[2]);
  }
  // 取值表：SOURCE_TYPES = [["ics", "ICS 订阅"], …] —— 取每一组的第一个元素。
  const table = source.match(/(?:SOURCE_TYPES|PROVIDER_TYPES|ADD_SOURCE_TYPES)\s*=\s*\[([\s\S]*?)\n\s*\];/);
  if (table) {
    for (const group of table[1].matchAll(/\[\s*"([a-z0-9]+)"\s*,\s*"([^"]*)"\s*\]/g)) found.add(group[1]);
  }
  return [...found];
}
function hasProvider(list, value) {
  return list.includes(value);
}

const { getProvider, listProviderDescriptors } = await import("../src/agenda/providers/registry.ts");
const { sha256Hex, SESSION_COOKIE } = await import("../src/auth.ts");
const {
  handleOAuthCallback,
  isOAuthProvider,
  OAUTH_TOKEN_REF,
  saveOAuthApp,
  specOf,
  startAuthorization,
} = await import("../src/agenda/oauth.ts");
const { revealCredential } = await import("../src/agenda/credentials.ts");
const { assertNotAggregateFeedInput, createAccount, discoverAndPersist, getAccount, isAggregateFeedUrl } = await import("../src/agenda/accounts.ts");
const { syncCollection } = await import("../src/agenda/sync.ts");
const { assertSafeHttpsUrl, AGENDA_FETCH_MAX_ATTEMPTS, AGENDA_RETRY_AFTER_MAX_MS } = await import("../src/agenda/http.ts");
const { AGENDA_FAILURE_BACKOFF_MAX_MS } = await import("../src/agenda/sync.ts");

let checks = 0;
let failures = 0;

function expect(label, actual, expected) {
  checks += 1;
  const shown = JSON.stringify(actual);
  const wanted = JSON.stringify(expected);
  if (shown === wanted) console.log(`ok   ${label}`);
  else {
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

const rows = (sql, ...values) => sqlite.prepare(sql).all(...values.flat());
const one = (sql, ...values) => sqlite.prepare(sql).get(...values.flat());

const T0 = 1780000000000;
const ORIGIN = "https://openmos.example";
const COOKIE_TOKEN = "cookie-token-dida";
const SESSION_ID = await sha256Hex(COOKIE_TOKEN);
sqlite.prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'admin', 'x', 'admin', 0)").run();
sqlite.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'u1', 0, ?)").run(SESSION_ID, T0 + 10 * 24 * 3600 * 1000);

const callbackRequest = (params, cookie = COOKIE_TOKEN) =>
  new Request(`${ORIGIN}/api/agenda/oauth/dida365/callback?${params}`, {
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });

const dd = {
  seq: 0,
  refresh: "dd-refresh-1",
  validTokens: new Set(),
  omitRefresh: false,
  lastAccess: "",
  tokenCalls: [],
  userHits: 0,
  projectGets: [],
  pagedGets: [],
  memberIds: [],
  dataGets: [],
  apiAttempts: 0,
  completedBodies: [],
  listMode: "short",
  fault: null,
  fault429Left: 0,
  tasks: {
    "proj-work": [
      { id: "task-a", projectId: "proj-work", title: "写方案", content: "备注一", dueDate: "2026-07-10T00:00:00+0000", isAllDay: true, status: 0, priority: 5, tags: ["工作"] },
      { id: "task-b", projectId: "proj-work", title: "带时间截止", dueDate: "2026-07-11T14:00:00+0000", isAllDay: false, timeZone: "Asia/Shanghai", status: 0 },
      { id: "task-x", projectId: "proj-other", title: "跨项目条目应被过滤", status: 0 },
      { id: "task-p", projectId: "proj-work", title: "父任务", status: 0 },
      { id: "task-child", projectId: "proj-work", title: "子任务", status: 0, parentId: "task-p" },
      { id: "task-empty-parent", projectId: "proj-work", title: "空父级", status: 0, parentId: "" },
      { id: "task-drop", projectId: "proj-work", title: "已放弃", status: -1 },
      { id: "task-check", projectId: "proj-work", title: "带检查项", status: 0, items: [{ id: "sub-1", title: "子项", status: 0 }] },
    ],
  },
  completed: {
    "proj-work": [
      { id: "task-c", projectId: "proj-work", title: "已完成", status: 2, completedTime: "2026-07-01T10:00:00+0000" },
    ],
  },
};

const identityProjects = [
  { id: "proj-work", name: "工作", color: "#4186ff", kind: "TASK" },
  { id: "proj-closed", name: "已关闭", closed: true, kind: "TASK" },
];

function basicOf(headers) {
  const raw = headers.authorization ?? "";
  if (!raw.startsWith("Basic ")) return null;
  const decoded = Buffer.from(raw.slice(6), "base64").toString("utf8");
  const idx = decoded.indexOf(":");
  return { user: decoded.slice(0, idx), pass: decoded.slice(idx + 1) };
}

function projectsPage(offset) {
  if (dd.listMode === "short") return offset === 0 ? identityProjects : [];
  if (dd.listMode === "two") {
    if (offset === 0) return Array.from({ length: 200 }, (_, i) => ({ id: "p" + i, name: "n" + i, kind: "TASK" }));
    if (offset === 200) return [
      { id: "p200", name: "n200", kind: "TASK" },
      { id: "p201", name: "n201", kind: "TASK" },
      { id: "p202", name: "n202", kind: "TASK" },
    ];
    return [];
  }
  if (dd.listMode === "oversize") {
    if (offset === 0) return Array.from({ length: 201 }, (_, i) => ({ id: "big" + i, name: "b" + i, kind: "TASK" }));
    return [];
  }
  if (dd.listMode === "dup") {
    return Array.from({ length: 200 }, (_, i) => ({ id: "d" + i, name: "d" + i, kind: "TASK" }));
  }
  return Array.from({ length: 200 }, (_, i) => ({ id: "o" + (offset + i), name: "o" + (offset + i), kind: "TASK" }));
}

function didaRoute(url, method, headers, body) {
  if (url.pathname.includes("/user")) {
    dd.userHits += 1;
    return new Response("no user endpoint", { status: 500 });
  }
  if (url.hostname === "dida365.com" && url.pathname === "/oauth/token" && method === "POST") {
    const basic = basicOf(headers);
    dd.tokenCalls.push({ basic, body });
    if (!basic || basic.user !== "dd-client-id" || basic.pass !== "dd-client-secret") {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    const params = new URLSearchParams(body);
    if (params.get("code_verifier")) return Response.json({ error: "unexpected code_verifier" }, { status: 400 });
    if (params.has("client_secret") || params.has("client_id")) {
      return Response.json({ error: "client credentials belong in basic" }, { status: 400 });
    }
    if (params.get("grant_type") === "authorization_code") {
      if (!String(params.get("code") || "").startsWith("DD-CODE-")) return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (params.get("scope") !== "tasks:read") return Response.json({ error: "invalid_scope" }, { status: 400 });
      dd.seq += 1;
      const access = "dd-access-" + dd.seq;
      dd.lastAccess = access;
      dd.validTokens.add(access);
      const payload = { access_token: access, expires_in: 3600, token_type: "Bearer" };
      if (!dd.omitRefresh) {
        dd.refresh = "dd-refresh-" + dd.seq;
        payload.refresh_token = dd.refresh;
      }
      return Response.json(payload);
    }
    if (params.get("grant_type") === "refresh_token") {
      if (params.get("refresh_token") !== dd.refresh) return Response.json({ error: "invalid_grant" }, { status: 400 });
      dd.seq += 1;
      const access = "dd-access-" + dd.seq;
      dd.refresh = "dd-refresh-" + dd.seq;
      dd.lastAccess = access;
      dd.validTokens.add(access);
      return Response.json({ access_token: access, refresh_token: dd.refresh, expires_in: 3600, token_type: "Bearer" });
    }
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }
  if (url.hostname === "api.dida365.com") {
    dd.apiAttempts += 1;
    const bearer = headers.authorization ?? "";
    const token = bearer.startsWith("Bearer ") ? bearer.slice(7) : "";
    if (!dd.validTokens.has(token)) return new Response("unauthorized", { status: 401 });
    if (url.pathname === "/open/v1/project" && method === "GET") {
      dd.projectGets.push(url.search);
      if (!url.searchParams.has("offset") && !url.searchParams.has("limit")) return Response.json(identityProjects);
      const offset = Number(url.searchParams.get("offset") || "0");
      dd.pagedGets.push({ offset, limit: url.searchParams.get("limit") });
      return Response.json(projectsPage(offset));
    }
    const memberMatch = /^\/open\/v1\/project\/([^/]+)\/members$/.exec(url.pathname);
    if (memberMatch && method === "GET") {
      dd.memberIds.push(decodeURIComponent(memberMatch[1]));
      if (memberMatch[1] === "inbox") {
        const member = dd.memberOverride ?? { username: "roye@dida.example", displayName: "Roye", self: true };
        return Response.json([member]);
      }
      return Response.json([{ username: "other@dida.example", displayName: "Other", self: false }]);
    }
    const dataMatch = /^\/open\/v1\/project\/([^/]+)\/data$/.exec(url.pathname);
    if (dataMatch && method === "GET") {
      dd.dataGets.push(dataMatch[1]);
      if (dd.fault === "403") return new Response("forbidden", { status: 403 });
      if (dd.fault === "500") return new Response("down", { status: 500 });
      if (dd.fault === "429") {
        if (dd.fault429Left > 0) {
          dd.fault429Left -= 1;
          return new Response("slow", { status: 429, headers: { "retry-after": "0" } });
        }
      }
      if (dd.fault === "huge") return new Response("x".repeat(8 * 1024 * 1024 + 1), { status: 200, headers: { "content-type": "application/json" } });
      if (dd.fault === "many") {
        const tasks = [];
        for (let i = 0; i < 5001; i += 1) tasks.push({ id: "m" + i, projectId: dataMatch[1], title: "t" + i, status: 0 });
        return Response.json({ tasks });
      }
      return Response.json({ project: { id: dataMatch[1] }, tasks: dd.tasks[dataMatch[1]] ?? [] });
    }
    if (url.pathname === "/open/v1/task/completed" && method === "POST") {
      const payload = JSON.parse(body || "{}");
      dd.completedBodies.push(payload);
      const out = (payload.projectIds ?? []).flatMap((id) => dd.completed[id] ?? []);
      return Response.json(out);
    }
    return new Response("not found", { status: 404 });
  }
  return new Response("not found", { status: 404 });
}

async function fakeFetch(rawUrl, init) {
  const url = new URL(rawUrl);
  const method = (init && init.method) || "GET";
  const headers = new Headers((init && init.headers) || {});
  const plain = {};
  headers.forEach((value, key) => { plain[key] = value; });
  return didaRoute(url, method, plain, init && init.body);
}
globalThis.fetch = fakeFetch;

{
  let hostOk = true;
  try {
    assertSafeHttpsUrl("https://api.dida365.com/open/v1/project");
    assertSafeHttpsUrl("https://dida365.com/oauth/token");
  } catch {
    hostOk = false;
  }
  expect("官方域名通过出站主机校验", hostOk, true);
  expect("出站重试与 Retry-After 上限仍是 P0-A 常量", [AGENDA_FETCH_MAX_ATTEMPTS, AGENDA_RETRY_AFTER_MAX_MS, AGENDA_FAILURE_BACKOFF_MAX_MS], [3, 20000, 24 * 60 * 60 * 1000]);
}

{
  const descriptors = listProviderDescriptors();
  const dida = descriptors.find((p) => p.id === "dida365");
  expect("dida365 已注册且声明 OAuth", [dida != null, dida?.auth.method, dida?.label], [true, "oauth", "嘀嗒清单"]);
  expect("能力：无日历、无增量、无 webhook", dida?.capabilities, { calendar: false, todos: true, incremental: false, webhook: false });
  expect("无凭据表单字段", dida?.configFields, []);
  expect("注册表含嘀嗒清单且保留既有六项", descriptors.map((p) => p.id).sort(), ["caldav", "dida365", "google", "ics", "microsoft", "ticktick", "todoist"]);
  expect("isOAuthProvider 含 dida365", isOAuthProvider("dida365"), true);
  const spec = specOf("dida365");
  const ticktick = specOf("ticktick");
  expect("授权/令牌端点与身份入口", [spec.authorizeUrl("common"), spec.tokenUrl("common"), spec.userinfoUrl], [
    "https://dida365.com/oauth/authorize",
    "https://dida365.com/oauth/token",
    "https://api.dida365.com/open/v1/project",
  ]);
  expect("只读 scope、无 PKCE、Basic、换码带 scope", [spec.scope, spec.pkce, spec.clientAuth, spec.tokenIncludesScope === true], ["tasks:read", false, "basic", true]);
  expect("TickTick spec 未被嘀嗒清单改写", [ticktick.authorizeUrl("common"), ticktick.tokenUrl("common"), ticktick.userinfoUrl, ticktick.scope, ticktick.pkce, ticktick.clientAuth, ticktick.tokenIncludesScope ?? null], [
    "https://ticktick.com/oauth/authorize",
    "https://ticktick.com/oauth/token",
    "https://api.ticktick.com/open/v1/user",
    "tasks:read",
    false,
    "basic",
    null,
  ]);
}

await saveOAuthApp(db, env, "dida365", { client_id: "dd-client-id", client_secret: "dd-client-secret" }, T0);
{
  const appRow = one("SELECT client_secret_ref FROM agenda_oauth_apps WHERE provider = 'dida365'");
  expect("client_secret 只存 enc1: 密文", [appRow.client_secret_ref.startsWith("enc1:"), appRow.client_secret_ref.includes("dd-client-secret")], [true, false]);
}

const account = await createAccount(db, env, { provider: "dida365", label: "我的嘀嗒清单" }, T0);
expect("OAuth 账户初始 pending，且不接收订阅地址", [account.provider, account.auth_status, account.credential_ref], ["dida365", "pending", null]);

const start = await startAuthorization(db, env, account, SESSION_ID, ORIGIN, T0);
{
  const startUrl = new URL(start.authorizeUrl);
  expect("授权 URL 指向官方授权页", startUrl.origin + startUrl.pathname, "https://dida365.com/oauth/authorize");
  expect("授权参数只申请 tasks:read", [
    startUrl.searchParams.get("client_id"),
    startUrl.searchParams.get("scope"),
    startUrl.searchParams.get("response_type"),
    startUrl.searchParams.get("redirect_uri"),
    startUrl.searchParams.get("state") === start.state,
    startUrl.searchParams.get("code_challenge"),
  ], ["dd-client-id", "tasks:read", "code", ORIGIN + "/api/agenda/oauth/dida365/callback", true, null]);
}

const cb = await handleOAuthCallback(db, env, callbackRequest(`code=DD-CODE-1&state=${encodeURIComponent(start.state)}`), "dida365", fakeFetch, T0);
expect("身份取自成员 self 的 username，不调用 /user", [cb.remoteAccountId, cb.remoteAccountName, dd.userHits], ["roye@dida.example", "Roye", 0]);
expect("成员探测含文档中的 inbox 别名", dd.memberIds, ["proj-work", "proj-closed", "inbox"]);
expect("回调期间只拉一次不带分页的项目列表", dd.projectGets, [""]);
{
  const after = await getAccount(db, account.id);
  expect("授权成功且令牌只存安全引用", [after.auth_status, after.credential_ref], ["ok", OAUTH_TOKEN_REF]);
  const tokenRow = one("SELECT token_ref FROM agenda_oauth_tokens WHERE account_id = ?", [account.id]);
  expect("令牌密封落库、库里无明文", [tokenRow.token_ref.startsWith("enc1:"), tokenRow.token_ref.includes("dd-access-1")], [true, false]);
  const plain = await revealCredential(env, tokenRow.token_ref);
  const bundle = JSON.parse(plain);
  expect("文档未写 refresh 时仍保存响应里的 refresh_token", typeof bundle.refresh_token === "string" && bundle.refresh_token.startsWith("dd-refresh-"), true);
  const tokenCall = dd.tokenCalls[0];
  const form = new URLSearchParams(tokenCall.body);
  expect("换码走 Basic，表单带 scope，不带 client_secret / code_verifier", [
    tokenCall.basic?.user,
    tokenCall.basic?.pass,
    form.get("grant_type"),
    form.get("code"),
    form.get("redirect_uri"),
    form.get("scope"),
    form.get("code_verifier"),
    form.get("client_secret"),
  ], ["dd-client-id", "dd-client-secret", "authorization_code", "DD-CODE-1", ORIGIN + "/api/agenda/oauth/dida365/callback", "tasks:read", null, null]);
}

const discovered = await discoverAndPersist(db, env, account, fakeFetch, T0);
expect("发现清单数（closed 跳过，不另造 inbox）", discovered, 1);
{
  const cols = rows("SELECT remote_id, kind, name, color FROM agenda_collections WHERE account_id = ? ORDER BY remote_id", [account.id]);
  expect("集合落库", cols.map((c) => [c.remote_id, c.kind, c.name, c.color]), [["proj-work", "todo", "工作", "#4186ff"]]);
  expect("发现带官方分页参数", dd.pagedGets, [{ offset: 0, limit: "200" }]);
}

const provider = getProvider("dida365");
const ctx = { db, env, account, credential: null, now: T0, fetchImpl: fakeFetch };
{
  const ping = await provider.checkConnection(ctx);
  expect("连接探测打 GET /project 而不是 /user", [ping.ok, dd.userHits], [true, 0]);
}

const work = one("SELECT * FROM agenda_collections WHERE remote_id = 'proj-work'");
{
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0, fakeFetch);
  expect("首轮全量快照", [outcome.ok, outcome.upserted], [true, 8]);
  const todos = rows("SELECT remote_id, title, status, due_at, due_date, completed_at, note, parent_remote_id, remote_url, extras_json FROM agenda_todos WHERE collection_id = ? ORDER BY remote_id", [work.id]);
  expect("全天截止只落 due_date", todos.find((t) => t.remote_id === "task-a"), {
    remote_id: "task-a", title: "写方案", status: "needs_action",
    due_at: null, due_date: "2026-07-10", completed_at: null, note: "备注一",
    parent_remote_id: null, remote_url: null, extras_json: "{}",
  });
  expect("精确时间落 due_at，不写 due_date", [
    todos.find((t) => t.remote_id === "task-b")?.due_at,
    todos.find((t) => t.remote_id === "task-b")?.due_date,
  ], [Date.parse("2026-07-11T14:00:00+00:00"), null]);
  expect("status=2 为 completed", [
    todos.find((t) => t.remote_id === "task-c")?.status,
    todos.find((t) => t.remote_id === "task-c")?.completed_at,
  ], ["completed", Date.parse("2026-07-01T10:00:00+00:00")]);
  expect("status=-1 为 cancelled", todos.find((t) => t.remote_id === "task-drop")?.status, "cancelled");
  expect("parentId 连到父任务，空父级保持 null", [
    todos.find((t) => t.remote_id === "task-child")?.parent_remote_id,
    todos.find((t) => t.remote_id === "task-empty-parent")?.parent_remote_id,
  ], ["task-p", null]);
  expect("检查项不另建待办，跨项目条目被过滤", [todos.some((t) => t.remote_id === "sub-1"), todos.some((t) => t.remote_id === "task-x")], [false, false]);
  expect("remote_url 一律不编造", todos.every((t) => t.remote_url == null), true);
  expect("已完成请求不带日期窗口", dd.completedBodies[0], { projectIds: ["proj-work"] });
  const state = one("SELECT cursor, generation, capability, error_code FROM agenda_sync_state WHERE collection_id = ?", [work.id]);
  expect("无增量游标", [state.cursor, state.generation, state.error_code], [null, 1, null]);
  expect("能力标记按嘀嗒清单口径", JSON.parse(state.capability), {
    provider: "dida365", incremental: false, mode: "full-snapshot", webhook: false, completedCapPerProject: 200,
  });
}

{
  dd.tasks["proj-work"] = dd.tasks["proj-work"].filter((t) => t.id !== "task-b");
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 1000, fakeFetch);
  expect("第二轮快照把缺失任务墓碑", [outcome.ok, outcome.deleted], [true, 1]);
  expect("task-b 已墓碑", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-b'", [work.id]).deleted_at != null, true);
  expect("task-a 仍在", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-a'", [work.id]).deleted_at, null);
}

{
  const current = dd.lastAccess;
  dd.validTokens.delete(current);
  const beforeRefresh = dd.tokenCalls.filter((c) => new URLSearchParams(c.body).get("grant_type") === "refresh_token").length;
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 2000, fakeFetch);
  const refreshCalls = dd.tokenCalls.filter((c) => new URLSearchParams(c.body).get("grant_type") === "refresh_token");
  expect("有 refresh_token 时 401 只刷新一次并成功", [outcome.ok, refreshCalls.length - beforeRefresh], [true, 1]);
  expect("刷新走 Basic，且不把 scope 塞进刷新表单", [
    refreshCalls.at(-1)?.basic?.user,
    new URLSearchParams(refreshCalls.at(-1)?.body ?? "").get("grant_type"),
    new URLSearchParams(refreshCalls.at(-1)?.body ?? "").get("scope"),
    new URLSearchParams(refreshCalls.at(-1)?.body ?? "").get("client_secret"),
  ], ["dd-client-id", "refresh_token", null, null]);
}

{
  dd.fault = "429";
  dd.fault429Left = 1;
  const before = dd.dataGets.length;
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 3000, fakeFetch);
  dd.fault = null;
  expect("429 尊重 Retry-After: 0 后成功，且没有把快照打成失败", [outcome.ok, dd.dataGets.length - before], [true, 2]);
}

const generationAfterOk = one("SELECT generation FROM agenda_sync_state WHERE collection_id = ?", [work.id]).generation;
{
  dd.fault = "500";
  const before = dd.dataGets.length;
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 4000, fakeFetch);
  dd.fault = null;
  const state = one("SELECT generation, failure_count, error_code, next_sync_at FROM agenda_sync_state WHERE collection_id = ?", [work.id]);
  const delay = state.next_sync_at - (T0 + 4000);
  expect("5xx 最多 3 次后停止", [outcome.ok, outcome.errorCode, dd.dataGets.length - before], [false, "server", 3]);
  expect("失败不抬 generation、不墓碑已有任务", [
    state.generation,
    one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-a'", [work.id]).deleted_at,
  ], [generationAfterOk, null]);
  expect("失败退避落在 2 小时到 24 小时加抖动上限之间", delay >= 2 * 60 * 60 * 1000 && delay <= 24 * 60 * 60 * 1000 + 60_000, true);
  expect("失败计数增加", state.failure_count >= 1, true);
}

{
  dd.fault = "huge";
  const before = dd.dataGets.length;
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 5000, fakeFetch);
  dd.fault = null;
  expect("超过 8MB 的响应按 413 拒绝且不重试", [outcome.ok, outcome.errorCode, dd.dataGets.length - before], [false, "parse", 1]);
  expect("超大响应没有墓碑 task-a", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-a'", [work.id]).deleted_at, null);
}

{
  dd.fault = "many";
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 6000, fakeFetch);
  dd.fault = null;
  expect("超过 5000 条任务拒绝整轮", [outcome.ok, outcome.errorCode], [false, "parse"]);
  expect("超限没有墓碑 task-a", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-a'", [work.id]).deleted_at, null);
  expect("超限后 generation 仍停在上次成功", one("SELECT generation FROM agenda_sync_state WHERE collection_id = ?", [work.id]).generation, generationAfterOk);
}

{
  dd.fault = "403";
  const before = dd.dataGets.length;
  const completedBefore = dd.completedBodies.length;
  const outcome = await syncCollection(db, env, work.account_id, work.id, T0 + 7000, fakeFetch);
  dd.fault = null;
  const state = one("SELECT failure_count, error_code, next_sync_at FROM agenda_sync_state WHERE collection_id = ?", [work.id]);
  const delay = state.next_sync_at - (T0 + 7000);
  expect("403 不重试", [outcome.ok, outcome.errorCode, dd.dataGets.length - before, dd.completedBodies.length - completedBefore], [false, "forbidden", 1, 0]);
  expect("403 把账户标为权限不足", (await getAccount(db, account.id)).auth_status, "forbidden");
  expect("403 的下次同步仍被 24 小时上限卡住", delay >= 2 * 60 * 60 * 1000 && delay <= 24 * 60 * 60 * 1000 + 60_000, true);
  expect("403 后 failure_count 为正", state.failure_count >= 1 && state.error_code === "forbidden", true);
}

async function discoverIds() {
  dd.pagedGets = [];
  const found = await provider.discover(ctx);
  return found.map((item) => item.remoteId);
}

{
  dd.listMode = "two";
  const ids = await discoverIds();
  expect("满页后再跟一短页，两页合并", [ids.length, dd.pagedGets.map((p) => p.offset)], [203, [0, 200]]);
  dd.listMode = "oversize";
  const big = await discoverIds();
  expect("首页超过 200 条视为未分页，不再请求第二页", [big.length, dd.pagedGets.length], [201, 1]);
  dd.listMode = "dup";
  const dup = await discoverIds();
  expect("重复页停止，不继续翻", [dup.length, dd.pagedGets.map((p) => p.offset)], [200, [0, 200]]);
  dd.listMode = "overflow";
  dd.pagedGets = [];
  await expectThrow("连续 25 个满页后拒绝", () => provider.discover(ctx), (error) => error.status === 413);
  expect("溢出恰好请求 25 页", dd.pagedGets.length, 25);
  dd.listMode = "short";
}

{
  dd.omitRefresh = true;
  dd.memberOverride = { username: "norefresh@dida.example", displayName: "NoRefresh", self: true };
  const second = await createAccount(db, env, { provider: "dida365", label: "无刷新令牌" }, T0 + 8000);
  const start2 = await startAuthorization(db, env, second, SESSION_ID, ORIGIN, T0 + 8000);
  const tokenCallsBefore = dd.tokenCalls.length;
  await handleOAuthCallback(db, env, callbackRequest(`code=DD-CODE-2&state=${encodeURIComponent(start2.state)}`), "dida365", fakeFetch, T0 + 8000);
  const issued = JSON.parse(await revealCredential(env, one("SELECT token_ref FROM agenda_oauth_tokens WHERE account_id = ?", [second.id]).token_ref));
  expect("令牌响应没有 refresh_token 时存 null", issued.refresh_token, null);
  dd.omitRefresh = false;
  await discoverAndPersist(db, env, second, fakeFetch, T0 + 8000);
  const secondWork = one("SELECT * FROM agenda_collections WHERE account_id = ? AND remote_id = 'proj-work'", [second.id]);
  dd.validTokens.delete(dd.lastAccess);
  const callsBeforeSync = dd.tokenCalls.length;
  const apiBefore = dd.apiAttempts;
  const outcome = await syncCollection(db, env, second.id, secondWork.id, T0 + 9000, fakeFetch);
  expect("没有 refresh_token 时 401 只请求一次且不打令牌端点", [outcome.ok, outcome.errorCode, dd.tokenCalls.length - callsBeforeSync, dd.apiAttempts - apiBefore], [false, "auth", 0, 1]);
  expect("401 后账户改为需重新授权", (await getAccount(db, second.id)).auth_status, "reauth");
  expect("这次回调确实打过换码", dd.tokenCalls.length > tokenCallsBefore, true);
}

{
  await expectThrow(
    "聚合 feed 不能登记为 ICS 输入",
    () => createAccount(db, env, { provider: "ics", label: "loop", source_url: "https://openmos.example/agenda/feed/tok_abc.ics" }, T0),
    (error) => error.status === 400,
  );
  await expectThrow(
    "旧日历令牌路径不能登记为输入",
    () => createAccount(db, env, { provider: "ics", label: "loop2", source_url: "https://openmos.example/cal/tok_abc.ics" }, T0),
    (error) => error.status === 400,
  );
  expect("聚合 feed 路径识别", [
    isAggregateFeedUrl("https://openmos.example/agenda/feed/tok_abc.ics"),
    isAggregateFeedUrl("https://openmos.example/cal/tok_abc.ics"),
    isAggregateFeedUrl("https://api.dida365.com/open/v1/project"),
  ], [true, true, false]);
  await expectThrow("assertNotAggregateFeedInput 拒绝聚合输出", () => {
    assertNotAggregateFeedInput("https://openmos.example/agenda/feed/tok_abc.ics");
  }, (error) => error.status === 400);
}

{
  const agendaJs = readFileSync(new URL("../public/agenda/config.js", import.meta.url), "utf8");
  const sourcesJs = readFileSync(new URL("../public/agenda/sources.js", import.meta.url), "utf8");
  const didaTs = readFileSync(new URL("../src/agenda/providers/dida365.ts", import.meta.url), "utf8");
  // 添加数据源的类型选择是分段控件，不再是 <option> 字面量：断言改成解析
  // provider 取值集合，逐个取值断言存在（合并成一条也不削弱覆盖）。
  const dialogProviders = providerValues(agendaJs);
  expect("对话框的类型选项覆盖 ics/google/microsoft/caldav/todoist/ticktick/dida365", [
    hasProvider(dialogProviders, "ics"),
    hasProvider(dialogProviders, "google"),
    hasProvider(dialogProviders, "microsoft"),
    hasProvider(dialogProviders, "caldav"),
    hasProvider(dialogProviders, "todoist"),
    hasProvider(dialogProviders, "ticktick"),
    hasProvider(dialogProviders, "dida365"),
  ], [true, true, true, true, true, true, true]);
  expect("对话框在 TickTick 之外有嘀嗒清单（两者是两个独立类型）", [
    hasProvider(dialogProviders, "ticktick") && hasProvider(dialogProviders, "dida365"),
    PROVIDER_VALUES.filter((value) => dialogProviders.includes(value)).length,
  ], [true, PROVIDER_VALUES.length]);
  expect("账户卡片文案是嘀嗒清单", sourcesJs.includes('dida365: "嘀嗒清单"'), true);
  expect("授权按钮覆盖 dida365", sourcesJs.includes('account.provider === "dida365"'), true);
  const lines = [
    "OAuth 应用在 developer.dida365.com/manage 登记，回调填 /api/agenda/oauth/dida365/callback",
    "Google / Microsoft / TickTick / 嘀嗒清单先建账户，保存后在账户卡片里点「授权」",
    "全量快照（官方 API 无增量游标）",
    "添加 ICS 订阅、连接 Google / Microsoft / TickTick / 嘀嗒清单、配置 CalDAV 或 Todoist 后，同步会自动开始",
  ];
  expect("新增文案都在源码里且句尾无句号", lines.every((line) => (agendaJs.includes(line) || sourcesJs.includes(line)) && !line.endsWith("。") && !line.endsWith(".")), true);
  expect("适配器代码无内置凭据", /client_secret\s*[:=]\s*["'][^"']+["']/.test(didaTs), false);
  expect("全程没有调用 /user", dd.userHits, 0);
}

console.log(`\n${checks} checks, ${failures} failure(s)`);
if (failures > 0) process.exit(1);
console.log("agenda-dida365 vectors passed");
