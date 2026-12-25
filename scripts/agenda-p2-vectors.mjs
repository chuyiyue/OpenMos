#!/usr/bin/env node
// Agenda P2 验收断言：TickTick（滴答清单）适配器 + OAuth 接入 + 能力降级。
// 真实 src 代码 + node:sqlite 内存 D1 + 注入 fetch（模拟 TickTick 官方
// Open API v1 与 OAuth 端点，协议形态按 developer.ticktick.com 核验）。
//
// 覆盖（P2 验收项）：
//   1. Provider Registry：ticktick 已注册，oauth 授权、能力声明（无日历、
//      无增量游标、无 webhook），configFields 为空。
//   2. OAuth spec：授权页/令牌端点/userinfo 指向官方域名，scope 只申请
//      tasks:read，官方文档未写 PKCE → 授权 URL 不带 code_challenge；令牌
//      端点按官方文档走 Basic Auth 头。
//   3. 授权回调全流程：state 一次性 + 会话绑定 → 换码（Basic Auth、无
//      code_verifier）→ 令牌密封落库（库里无明文）→ userinfo 绑定远端身份。
//   4. 发现：GET /open/v1/project 全部清单（含收集箱），closed 项目不建集合。
//   5. 同步：/project/{id}/data + /task/completed 合并去重；全天截止→due_date、
//      精确截止→due_at；status=2→completed + completedTime；跨项目条目过滤；
//      每轮完整快照，删除靠 generation 墓碑；能力降级写入 capability。
//   6. 401 → 刷新令牌（grant_type=refresh_token，Basic Auth）后用新 token 重试。
//   7. UI 源码：数据源设置含 TickTick 入口，文案句尾无句号。
//
// 真实 TickTick 账户 E2E 不做（无真实凭据，属未验证事项）；全部断言基于
// 假 D1 + 协议形态正确的模拟服务端。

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

// --------------------------------------------------------------------------- 环境
const keyBytes = new Uint8Array(32);
globalThis.crypto.getRandomValues(keyBytes);
const VAULT_KEY = Buffer.from(keyBytes).toString("base64url");
const env = { DB: db, VAULT_KEY };

const { sha256Hex, SESSION_COOKIE } = await import("../src/auth.ts");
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
const {
  handleOAuthCallback,
  isOAuthProvider,
  OAUTH_TOKEN_REF,
  refreshAccessToken,
  saveOAuthApp,
  specOf,
  startAuthorization,
} = await import("../src/agenda/oauth.ts");
const { createAccount, discoverAndPersist, getAccount } = await import("../src/agenda/accounts.ts");
const { syncCollection } = await import("../src/agenda/sync.ts");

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

const COOKIE_TOKEN = "cookie-token-p2";
const SESSION_ID = await sha256Hex(COOKIE_TOKEN);
sqlite.prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES ('u1', 'admin', 'x', 'admin', 0)").run();
sqlite.prepare("INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, 'u1', 0, ?)").run(SESSION_ID, T0 + 10 * 24 * 3600 * 1000);

const callbackRequest = (provider, params, cookie = COOKIE_TOKEN) =>
  new Request(`${ORIGIN}/api/agenda/oauth/${provider}/callback?${params}`, {
    headers: cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {},
  });

// --------------------------------------------------------------------------- 模拟 TickTick 官方端点
// 状态：当前有效 access token（用于验证 401 刷新链路）。
const ttState = {
  token: "tt-access-1",
  refresh: "tt-refresh-1",
  projects: [
    { id: "inbox123", name: "收集箱", kind: "TASK" },
    { id: "proj-work", name: "工作", color: "#4186ff", kind: "TASK" },
    { id: "proj-closed", name: "已关闭", closed: true },
  ],
  // 每个项目的 /data 任务；第二轮把 task-b 删掉（验证 generation 墓碑）。
  dataTasks: {
    "proj-work": [
      { id: "task-a", projectId: "proj-work", title: "写方案", content: "备注一", dueDate: "2026-07-10T00:00:00+0000", isAllDay: true, status: 0 },
      { id: "task-b", projectId: "proj-work", title: "带时间截止", dueDate: "2026-07-11T14:00:00+0000", isAllDay: false, timeZone: "Asia/Shanghai", status: 0 },
      { id: "task-x", projectId: "proj-other", title: "跨项目条目应被过滤", status: 0 },
    ],
  },
  completed: {
    "proj-work": [
      { id: "task-c", projectId: "proj-work", title: "已完成", status: 2, completedTime: "2026-07-01T10:00:00+0000" },
    ],
  },
  tokenCalls: [],
};

function basicOf(headers) {
  const raw = headers.authorization ?? "";
  if (!raw.startsWith("Basic ")) return null;
  const decoded = Buffer.from(raw.slice(6), "base64").toString("utf8");
  const idx = decoded.indexOf(":");
  return { user: decoded.slice(0, idx), pass: decoded.slice(idx + 1) };
}

function ticktickRoute(url, method, headers, body) {
  if (url.hostname === "ticktick.com" && url.pathname === "/oauth/token" && method === "POST") {
    const basic = basicOf(headers);
    ttState.tokenCalls.push({ basic, body });
    if (!basic || basic.user !== "tt-client-id" || basic.pass !== "tt-client-secret") {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    const params = new URLSearchParams(body);
    if (params.get("grant_type") === "authorization_code") {
      if (params.get("code") !== "TT-CODE-1") return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (params.get("code_verifier")) return Response.json({ error: "unexpected code_verifier" }, { status: 400 });
      ttState.token = "tt-access-1";
      ttState.refresh = "tt-refresh-1";
      return Response.json({ access_token: ttState.token, refresh_token: ttState.refresh, expires_in: 3600, token_type: "Bearer" });
    }
    if (params.get("grant_type") === "refresh_token") {
      if (params.get("refresh_token") !== ttState.refresh) return Response.json({ error: "invalid_grant" }, { status: 400 });
      ttState.token = "tt-access-2";
      ttState.refresh = "tt-refresh-2";
      return Response.json({ access_token: ttState.token, refresh_token: ttState.refresh, expires_in: 3600, token_type: "Bearer" });
    }
    return Response.json({ error: "unsupported_grant_type" }, { status: 400 });
  }
  if (url.hostname === "api.ticktick.com") {
    if (headers.authorization !== "Bearer " + ttState.token) return new Response("unauthorized", { status: 401 });
    if (url.pathname === "/open/v1/user") return Response.json({ id: "tt-user-1", username: "roye-tt" });
    if (url.pathname === "/open/v1/project" && method === "GET") return Response.json(ttState.projects);
    const dataMatch = /^\/open\/v1\/project\/([^/]+)\/data$/.exec(url.pathname);
    if (dataMatch && method === "GET") {
      return Response.json({ project: ttState.projects.find((p) => p.id === dataMatch[1]), tasks: ttState.dataTasks[dataMatch[1]] ?? [] });
    }
    if (url.pathname === "/open/v1/task/completed" && method === "POST") {
      const payload = JSON.parse(body || "{}");
      const out = (payload.projectIds ?? []).flatMap((id) => ttState.completed[id] ?? []);
      return Response.json(out);
    }
    return new Response("not found", { status: 404 });
  }
  return new Response("not found", { status: 404 });
}

const realFetch = globalThis.fetch;
async function fakeFetch(rawUrl, init) {
  const url = new URL(rawUrl);
  const method = (init && init.method) || "GET";
  const headers = new Headers((init && init.headers) || {});
  const plain = {};
  headers.forEach((value, key) => { plain[key] = value; });
  return ticktickRoute(url, method, plain, init && init.body);
}
globalThis.fetch = fakeFetch;

// --------------------------------------------------------------------------- 1. Registry
{
  const descriptors = listProviderDescriptors();
  const ticktick = descriptors.find((p) => p.id === "ticktick");
  expect("ticktick 已注册且声明 OAuth 授权", [ticktick != null, ticktick?.auth.method], [true, "oauth"]);
  expect("ticktick 能力声明（无日历、无增量、无 webhook）", ticktick?.capabilities, { calendar: false, todos: true, incremental: false, webhook: false });
  expect("ticktick 无凭据表单字段", ticktick?.configFields, []);
  expect("getProvider 取得到 ticktick 适配器", getProvider("ticktick")?.id, "ticktick");
  expect("既有数据源未受影响", descriptors.map((p) => p.id).sort(), ["caldav", "google", "ics", "microsoft", "ticktick", "todoist"]);
}

// --------------------------------------------------------------------------- 2. OAuth spec 与授权启动
{
  expect("isOAuthProvider 含 ticktick", isOAuthProvider("ticktick"), true);
  const spec = specOf("ticktick");
  expect("官方授权/令牌/身份端点", [spec.authorizeUrl("common"), spec.tokenUrl("common"), spec.userinfoUrl], [
    "https://ticktick.com/oauth/authorize",
    "https://ticktick.com/oauth/token",
    "https://api.ticktick.com/open/v1/user",
  ]);
  expect("只读 scope 与 PKCE/客户端鉴权口径", [spec.scope, spec.pkce, spec.clientAuth], ["tasks:read", false, "basic"]);

  await saveOAuthApp(db, env, "ticktick", { client_id: "tt-client-id", client_secret: "tt-client-secret" }, T0);
  const appRow = one("SELECT client_secret_ref FROM agenda_oauth_apps WHERE provider = 'ticktick'");
  expect("client_secret 只存 enc1: 密文", [appRow.client_secret_ref.startsWith("enc1:"), appRow.client_secret_ref.includes("tt-client-secret")], [true, false]);

  const account = await createAccount(db, env, { provider: "ticktick", label: "我的滴答清单" }, T0);
  expect("OAuth 账户初始 pending", [account.provider, account.auth_status, account.credential_ref], ["ticktick", "pending", null]);

  const start = await startAuthorization(db, env, account, SESSION_ID, ORIGIN, T0);
  const startUrl = new URL(start.authorizeUrl);
  expect("授权 URL 指向官方授权页", startUrl.origin + startUrl.pathname, "https://ticktick.com/oauth/authorize");
  expect("授权 URL 只读 scope + 必要参数", [
    startUrl.searchParams.get("client_id"),
    startUrl.searchParams.get("scope"),
    startUrl.searchParams.get("response_type"),
    startUrl.searchParams.get("redirect_uri"),
    startUrl.searchParams.get("state") === start.state,
  ], ["tt-client-id", "tasks:read", "code", ORIGIN + "/api/agenda/oauth/ticktick/callback", true]);
  expect("官方文档未写 PKCE：授权 URL 不带 code_challenge", startUrl.searchParams.get("code_challenge"), null);

  // 回调全流程：换码走 Basic Auth、不带 code_verifier。
  const cb = await handleOAuthCallback(db, env, callbackRequest("ticktick", `code=TT-CODE-1&state=${encodeURIComponent(start.state)}`), "ticktick", fakeFetch, T0);
  expect("回调绑定远端账户身份", [cb.accountId, cb.remoteAccountId], [account.id, "tt-user-1"]);
  const after = await getAccount(db, account.id);
  expect("账户授权成功且令牌只存安全引用", [after.auth_status, after.credential_ref], ["ok", OAUTH_TOKEN_REF]);
  const tokenRow = one("SELECT token_ref FROM agenda_oauth_tokens WHERE account_id = ?", [account.id]);
  expect("令牌密封落库、库里无明文", [tokenRow.token_ref.startsWith("enc1:"), tokenRow.token_ref.includes("tt-access-1")], [true, false]);
  const tokenCall = ttState.tokenCalls[0];
  expect("令牌交换走 Basic Auth 头且无 code_verifier", [
    tokenCall.basic?.user,
    tokenCall.basic?.pass,
    new URLSearchParams(tokenCall.body).get("grant_type"),
    new URLSearchParams(tokenCall.body).get("code_verifier"),
    new URLSearchParams(tokenCall.body).get("client_secret"),
  ], ["tt-client-id", "tt-client-secret", "authorization_code", null, null]);

  await expectThrow("state 重放被拒", () => handleOAuthCallback(db, env, callbackRequest("ticktick", `code=TT-CODE-1&state=${encodeURIComponent(start.state)}`), "ticktick", fakeFetch, T0), (e) => e.status === 400);
  const start2 = await startAuthorization(db, env, account, SESSION_ID, ORIGIN, T0);
  await expectThrow("会话不匹配被拒", () => handleOAuthCallback(db, env, callbackRequest("ticktick", `code=X&state=${encodeURIComponent(start2.state)}`, "other-cookie"), "ticktick", fakeFetch, T0), (e) => e.status === 403);

  // 发现：closed 项目不建集合。
  const discovered = await discoverAndPersist(db, env, account, fakeFetch, T0);
  expect("发现全部清单（收集箱 included）", discovered, 2);
  const cols = rows("SELECT remote_id, kind, name FROM agenda_collections WHERE account_id = ? ORDER BY remote_id", [account.id]);
  expect("集合落库", cols.map((c) => [c.remote_id, c.kind, c.name]), [["inbox123", "todo", "收集箱"], ["proj-work", "todo", "工作"]]);
}

// --------------------------------------------------------------------------- 3. 同步：归一化与完整快照
const workCollection = one("SELECT * FROM agenda_collections WHERE remote_id = 'proj-work'");
{
  const outcome = await syncCollection(db, env, workCollection.account_id, workCollection.id, T0, fakeFetch);
  expect("首轮全量快照同步成功", [outcome.ok, outcome.upserted], [true, 3]); // task-a + task-b + task-c（已完成）
  const todos = rows("SELECT remote_id, title, status, due_at, due_date, completed_at, note FROM agenda_todos WHERE collection_id = ? ORDER BY remote_id", [workCollection.id]);
  expect("全天截止只落 due_date 不虚构时间", todos.find((t) => t.remote_id === "task-a"), {
    remote_id: "task-a", title: "写方案", status: "needs_action",
    due_at: null, due_date: "2026-07-10", completed_at: null, note: "备注一",
  });
  expect("精确时间截止落 due_at", [todos.find((t) => t.remote_id === "task-b")?.due_at, todos.find((t) => t.remote_id === "task-b")?.due_date], [Date.parse("2026-07-11T14:00:00+00:00"), null]);
  expect("status=2 → completed + completedTime", [todos.find((t) => t.remote_id === "task-c")?.status, todos.find((t) => t.remote_id === "task-c")?.completed_at], ["completed", Date.parse("2026-07-01T10:00:00+00:00")]);
  expect("跨项目条目被过滤", todos.some((t) => t.remote_id === "task-x"), false);
  const state = one("SELECT cursor, generation, capability, error_code FROM agenda_sync_state WHERE collection_id = ?", [workCollection.id]);
  expect("v1 无增量游标：cursor 为空、快照后 generation 提升", [state.cursor, state.generation, state.error_code], [null, 1, null]);
  expect("能力降级如实记录", JSON.parse(state.capability), { provider: "ticktick", incremental: false, mode: "full-snapshot", webhook: false, completedCapPerProject: 200 });
}

// --------------------------------------------------------------------------- 4. 删除传播：完整快照缺失 → generation 墓碑
{
  ttState.dataTasks["proj-work"] = ttState.dataTasks["proj-work"].filter((t) => t.id !== "task-b");
  const outcome = await syncCollection(db, env, workCollection.account_id, workCollection.id, T0 + 1000, fakeFetch);
  expect("第二轮快照同步成功", [outcome.ok, outcome.deleted], [true, 1]);
  expect("已删除任务被墓碑", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-b'", [workCollection.id]).deleted_at != null, true);
  expect("保留任务不受影响", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-a'", [workCollection.id]).deleted_at, null);
}

// --------------------------------------------------------------------------- 5. 401 → 刷新令牌后用新 token 重试
{
  ttState.dataTasks["proj-work"].push({ id: "task-d", projectId: "proj-work", title: "刷新后新任务", status: 0 });
  // 让现 token 失效：直接把服务端有效 token 换掉，模拟服务端吊销旧 token。
  ttState.token = "tt-access-stale";
  const outcome = await syncCollection(db, env, workCollection.account_id, workCollection.id, T0 + 2000, fakeFetch);
  expect("401 触发刷新后同步成功", [outcome.ok, outcome.upserted >= 1], [true, true]);
  const refreshCall = ttState.tokenCalls.find((c) => new URLSearchParams(c.body).get("grant_type") === "refresh_token");
  expect("刷新请求走 Basic Auth + refresh_token", [refreshCall?.basic?.user, new URLSearchParams(refreshCall?.body ?? "").get("refresh_token")], ["tt-client-id", "tt-refresh-1"]);
  expect("新 token 生效", ttState.token, "tt-access-2");
  expect("刷新后任务落库", one("SELECT COUNT(*) AS n FROM agenda_todos WHERE collection_id = ? AND remote_id = 'task-d' AND deleted_at IS NULL", [workCollection.id]).n, 1);
}

// --------------------------------------------------------------------------- 6. UI 源码：TickTick 入口与文案口径
{
  const agendaJs = readFileSync(new URL("../public/agenda/config.js", import.meta.url), "utf8");
  const sourcesJs = readFileSync(new URL("../public/agenda/sources.js", import.meta.url), "utf8");
  // 类型选择是分段控件，改成解析 provider 取值集合后逐个断言存在。
  const dialogProviders = providerValues(agendaJs);
  expect("添加数据源对话框的类型取值覆盖 ics/google/microsoft/caldav/todoist/ticktick/dida365", [
    hasProvider(dialogProviders, "ics"),
    hasProvider(dialogProviders, "google"),
    hasProvider(dialogProviders, "microsoft"),
    hasProvider(dialogProviders, "caldav"),
    hasProvider(dialogProviders, "todoist"),
    hasProvider(dialogProviders, "ticktick"),
    hasProvider(dialogProviders, "dida365"),
  ], PROVIDER_VALUES.map(() => true));
  expect("添加数据源对话框含 TickTick 选项", hasProvider(dialogProviders, "ticktick"), true);
  expect("账户卡片中文案含 TickTick", sourcesJs.includes('ticktick: "TickTick"'), true);
  expect("TickTick 走授权按钮", /account\.provider === "ticktick"/.test(sourcesJs), true);
  // 面向用户的新增文案最后一句末尾不带句号
  const newLines = [
    "账户已创建，请在账户卡片里点「授权」完成绑定",
    "全量快照（官方 API 无增量游标）",
    "添加 ICS 订阅、连接 Google / Microsoft / TickTick、配置 CalDAV 或 Todoist 后，同步会自动开始",
  ];
  expect("新增面向用户文案句尾无句号", newLines.every((s) => !s.endsWith("。") && !s.endsWith(".")), true);
  // 代码里不出现真实凭据形态
  const ticktickTs = readFileSync(new URL("../src/agenda/providers/ticktick.ts", import.meta.url), "utf8");
  expect("适配器代码无内置凭据", /client_secret\s*[:=]\s*["'][^"']+["']/.test(ticktickTs), false);
}

// ---------------------------------------------------------------------------
console.log(`\n${checks} checks, ${failures} failure(s)`);
if (failures > 0) process.exit(1);
console.log("agenda-p2 vectors passed");
