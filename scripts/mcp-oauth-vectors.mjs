#!/usr/bin/env node
// MCP OAuth 向量：well-known 元数据、401 挑战、动态注册、授权页二选一
// （新建/绑定已有 Agent）、PKCE S256、code 一次性、redirect 精确匹配、
// 刷新轮换与重放吊销、revoke、旧 Bearer 并存、审计脱敏、限速。
//
//   node --experimental-transform-types scripts/mcp-oauth-vectors.mjs
//   （Node 22 需要该标志才能加载含参数属性的既有源码）
//
// 全迁移落 node:sqlite，请求走 src/index.ts 的真 fetch（会话门、路由、
// /mcp 鉴权门都在内），不 mock 业务层。断言失败只报标签，不打印令牌。

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:sockets") return {
    url: "data:text/javascript,export function connect(){ throw Error('Unexpected socket'); }",
    shortCircuit: true,
  };
  try { return await next(specifier, context); } catch (error) {
    if (specifier.startsWith(".")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}
`),
);

const worker = (await import("../src/index.ts")).default;
const { sha256Hex, SESSION_COOKIE } = await import("../src/auth.ts");
const { createSession } = await import("../src/accounts.ts");
const { deleteAgent } = await import("../src/registry.ts");

let checks = 0;
let failures = 0;
async function check(label, test) {
  checks++;
  try {
    await test();
    console.log("ok   " + label);
  } catch (error) {
    failures++;
    console.error("FAIL " + label);
    if (process.env.VECTORS_DEBUG) console.error("     " + String(error?.message ?? error).slice(0, 300));
  }
}

function makeD1() {
  const raw = new DatabaseSync(":memory:");
  const files = readdirSync(new URL("../migrations/", import.meta.url))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files) {
    raw.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  const wrap = (sql, params = []) => ({
    bind: (...next) => wrap(sql, next),
    first: async () => {
      const row = raw.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    all: async () => ({ results: raw.prepare(sql).all(...params) }),
    run: async () => {
      const result = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return {
    raw,
    prepare: (sql) => wrap(sql),
    batch: async (statements) => {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  };
}

const db = makeD1();
const env = {
  DB: db,
  ASSETS: { fetch: async () => new Response("not found", { status: 404 }) },
};
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };
const ORIGIN = "https://mos.example.test";

let ipCounter = 0;
function nextIp() {
  ipCounter++;
  return `10.0.${Math.floor(ipCounter / 250)}.${ipCounter % 250}`;
}

async function req(path, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", nextIp());
  return worker.fetch(new Request(ORIGIN + path, { ...options, headers, redirect: "manual" }), env, ctx);
}

async function reqOrigin(origin, path, options = {}) {
  const headers = new Headers(options.headers ?? {});
  if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", nextIp());
  return worker.fetch(new Request(origin + path, { ...options, headers, redirect: "manual" }), env, ctx);
}

// 管理员 + 会话。
db.raw
  .prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
  .run("u_admin", "admin", "unused", "admin", 1);
const SESSION_TOKEN = "oauth-vectors-session";
await createSession(db, {
  id: await sha256Hex(SESSION_TOKEN),
  userId: "u_admin",
  userAgent: null,
  ip: null,
  expiresAt: Date.now() + 3600_000,
  createdAt: Date.now(),
});
const COOKIE = SESSION_COOKIE + "=" + SESSION_TOKEN;

// 已有 Agent：mcp + shared_info 读写，其余全关。旧 Bearer 令牌明文只在向量里。
const LEGACY_TOKEN = "hvm_agt_vectors_legacy_token_0123456789";
const EXISTING_PERMS = JSON.stringify({
  mcp: { read: true, write: true },
  shared_info: { read: true, write: true },
});
db.raw
  .prepare(
    "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
  )
  .run("agt_existing", "已有 Agent", await sha256Hex(LEGACY_TOKEN), EXISTING_PERMS, 1);

function rpc(method, params, id = 1) {
  return { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) };
}
function bearer(token) {
  return { authorization: "Bearer " + token };
}
async function pkce() {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = Buffer.from(digest).toString("base64url");
  return { verifier, challenge };
}

async function registerClient(overrides = {}) {
  const response = await req("/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "向量客户端",
      redirect_uris: ["https://client.example.test/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      ...overrides,
    }),
  });
  return { response, body: await response.json() };
}

function authorizeQuery(clientId, challenge, overrides = {}) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://client.example.test/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "state-123",
    scope: "mcp",
    resource: ORIGIN + "/mcp",
    ...overrides,
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) query.delete(key);
  }
  return query;
}

// 走完授权页批准，返回回调 URL 上的 code。
async function approveFlow(clientId, challenge, decisionFields, queryOverrides = {}) {
  const query = authorizeQuery(clientId, challenge, queryOverrides);
  const page = await req("/oauth/authorize?" + query, { headers: { cookie: COOKIE } });
  assert.equal(page.status, 200);
  const html = await page.text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(csrf);
  const form = new URLSearchParams(query);
  form.set("csrf", csrf);
  form.set("decision", "approve");
  for (const [key, value] of Object.entries(decisionFields)) form.set(key, value);
  const decision = await req("/oauth/authorize/decision", {
    method: "POST",
    headers: { cookie: COOKIE, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  assert.equal(decision.status, 302);
  const location = new URL(decision.headers.get("location"));
  assert.equal(location.searchParams.get("state"), "state-123");
  assert.equal(location.searchParams.get("iss"), ORIGIN);
  const code = location.searchParams.get("code");
  assert.ok(code);
  return code;
}

async function exchange(clientId, code, verifier, overrides = {}) {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    redirect_uri: "https://client.example.test/callback",
    code_verifier: verifier,
    resource: ORIGIN + "/mcp",
    ...overrides,
  });
  for (const [key, value] of Object.entries(overrides)) {
    if (value === null) form.delete(key);
  }
  const response = await req("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  return { response, body: await response.json() };
}

async function fullTokens(decisionFields = { mode: "existing", agent_id: "agt_existing" }) {
  const { body: client } = await registerClient();
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, decisionFields);
  const { response, body } = await exchange(client.client_id, code, verifier);
  assert.equal(response.status, 200);
  return { client, tokens: body };
}

// ---- well-known 元数据 -------------------------------------------------------

await check("PRM 元数据 200 JSON 不跳 login", async () => {
  const response = await req("/.well-known/oauth-protected-resource");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("location"), null);
  assert.match(response.headers.get("content-type"), /application\/json/);
  const body = await response.json();
  assert.equal(body.resource, ORIGIN + "/mcp");
  assert.deepEqual(body.authorization_servers, [ORIGIN]);
  assert.deepEqual(body.scopes_supported, ["mcp"]);
  assert.deepEqual(body.bearer_methods_supported, ["header"]);
});

await check("AS 元数据字段齐全", async () => {
  const response = await req("/.well-known/oauth-authorization-server");
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.issuer, ORIGIN);
  assert.equal(body.authorization_endpoint, ORIGIN + "/oauth/authorize");
  assert.equal(body.token_endpoint, ORIGIN + "/oauth/token");
  assert.equal(body.registration_endpoint, ORIGIN + "/oauth/register");
  assert.equal(body.revocation_endpoint, ORIGIN + "/oauth/revoke");
  assert.deepEqual(body.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(body.response_types_supported, ["code"]);
  assert.deepEqual(body.grant_types_supported, ["authorization_code", "refresh_token"]);
});

await check("well-known 路径插入形式 /mcp 后缀", async () => {
  for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server/mcp"]) {
    const response = await req(path);
    assert.equal(response.status, 200, path);
    await response.json();
  }
});

await check("well-known POST 405", async () => {
  const response = await req("/.well-known/oauth-protected-resource", { method: "POST" });
  assert.equal(response.status, 405);
});

// ---- /mcp 401 挑战 -----------------------------------------------------------

for (const method of ["initialize", "tools/list", "tools/call"]) {
  await check(`未授权 ${method} 直接 401 带 resource_metadata`, async () => {
    const response = await req("/mcp", rpc(method, method === "tools/call" ? { name: "mcp_search", arguments: {} } : {}));
    assert.equal(response.status, 401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    assert.match(challenge, /^Bearer /);
    assert.ok(challenge.includes(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`));
    assert.ok(challenge.includes('scope="mcp"'));
    await response.json();
  });
}

await check("未授权通知（无 id）也 401", async () => {
  const response = await req("/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  });
  assert.equal(response.status, 401);
});

await check("无效令牌 401 带 invalid_token", async () => {
  const response = await req("/mcp", { ...rpc("initialize", {}), headers: { "content-type": "application/json", ...bearer("hvm_agt_bogus") } });
  assert.equal(response.status, 401);
  assert.ok((response.headers.get("www-authenticate") ?? "").includes('error="invalid_token"'));
});

await check("GET /mcp 客户端探测未授权 401、真人浏览器 301 面板", async () => {
  const probe = await req("/mcp", { headers: { accept: "text/event-stream" } });
  assert.equal(probe.status, 401);
  assert.ok((probe.headers.get("www-authenticate") ?? "").includes("resource_metadata="));
  const human = await req("/mcp", { headers: { accept: "text/html,application/xhtml+xml" } });
  assert.equal(human.status, 301);
  assert.equal(human.headers.get("location"), "/mcp-skills");
});

await check("OPTIONS /mcp CORS 预检 204", async () => {
  const response = await req("/mcp", { method: "OPTIONS" });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
});

// ---- 旧 Bearer 并存 ----------------------------------------------------------

await check("旧 Agent Bearer initialize/tools/list/tools/call 仍通", async () => {
  const headers = { "content-type": "application/json", ...bearer(LEGACY_TOKEN) };
  const init = await req("/mcp", { ...rpc("initialize", { protocolVersion: "2025-03-26" }), headers });
  assert.equal(init.status, 200);
  assert.equal((await init.json()).result.serverInfo.name, "OpenMos");
  const list = await req("/mcp", { ...rpc("tools/list", {}), headers });
  assert.equal(list.status, 200);
  const tools = (await list.json()).result.tools.map((tool) => tool.name);
  assert.ok(tools.includes("shared_info_list"));
  assert.ok(!tools.includes("vault_list"));
  const call = await req("/mcp", { ...rpc("tools/call", { name: "mcp_search", arguments: { query: "" } }), headers });
  assert.equal(call.status, 200);
  assert.ok(!(await call.json()).result.isError);
});

await check("旧令牌 query 形式仍通", async () => {
  const response = await req("/mcp?token=" + LEGACY_TOKEN, rpc("initialize", {}));
  assert.equal(response.status, 200);
  await response.json();
});

// ---- 动态注册校验 ------------------------------------------------------------

await check("注册拒绝危险 redirect_uri", async () => {
  for (const uri of [
    "javascript:alert(1)",
    "http://evil.example.test/cb",
    "https://client.example.test/cb#frag",
    "https://user:pass@client.example.test/cb",
    "data:text/html,hi",
  ]) {
    const { response, body } = await registerClient({ redirect_uris: [uri] });
    assert.equal(response.status, 400, uri);
    assert.equal(body.error, "invalid_redirect_uri", uri);
  }
});

await check("注册放行回环 http 与应用 scheme", async () => {
  for (const uri of ["http://127.0.0.1:8765/callback", "http://localhost:3000/cb", "vscode://client/callback"]) {
    const { response } = await registerClient({ redirect_uris: [uri] });
    assert.equal(response.status, 201, uri);
  }
});

await check("注册拒绝不支持的 grant/response/auth method", async () => {
  for (const overrides of [
    { grant_types: ["client_credentials"] },
    { grant_types: ["refresh_token"] },
    { response_types: ["token"] },
    { token_endpoint_auth_method: "private_key_jwt" },
    { redirect_uris: [] },
  ]) {
    const { response } = await registerClient(overrides);
    assert.equal(response.status, 400, JSON.stringify(overrides));
  }
});

await check("公开客户端注册不发密钥、保密客户端发密钥", async () => {
  const pub = await registerClient();
  assert.equal(pub.response.status, 201);
  assert.ok(pub.body.client_id.startsWith("mcp_client_"));
  assert.equal(pub.body.client_secret, undefined);
  const conf = await registerClient({ token_endpoint_auth_method: "client_secret_basic" });
  assert.equal(conf.response.status, 201);
  assert.ok(typeof conf.body.client_secret === "string" && conf.body.client_secret.length > 20);
});

// ---- 授权端点错误路径 --------------------------------------------------------

await check("未知 client 回错误页不重定向", async () => {
  const { challenge } = await pkce();
  const response = await req("/oauth/authorize?" + authorizeQuery("mcp_client_nope", challenge), {
    headers: { cookie: COOKIE },
  });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("location"), null);
});

await check("redirect_uri 不匹配拒绝且绝不跳向未注册地址", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const query = authorizeQuery(client.client_id, challenge, { redirect_uri: "https://evil.example.test/steal" });
  const response = await req("/oauth/authorize?" + query, { headers: { cookie: COOKIE } });
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("location"), null);
  const html = await response.text();
  assert.ok(!html.includes("evil.example.test"));
});

await check("缺 PKCE / plain / 错误 response_type / 错误 resource 带 error 跳回", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const cases = [
    [{ code_challenge: null, code_challenge_method: null }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ resource: "https://evil.example.test/mcp" }, "invalid_target"],
  ];
  for (const [overrides, error] of cases) {
    const response = await req("/oauth/authorize?" + authorizeQuery(client.client_id, challenge, overrides), {
      headers: { cookie: COOKIE },
    });
    assert.equal(response.status, 302, error);
    const location = new URL(response.headers.get("location"));
    assert.equal(location.origin + location.pathname, "https://client.example.test/callback");
    assert.equal(location.searchParams.get("error"), error);
    assert.equal(location.searchParams.get("state"), "state-123");
    assert.equal(location.searchParams.get("iss"), ORIGIN);
  }
});

await check("未登录授权先跳登录页带 next、prompt=none 回 login_required", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const query = authorizeQuery(client.client_id, challenge);
  const response = await req("/oauth/authorize?" + query);
  assert.equal(response.status, 302);
  const location = response.headers.get("location") ?? "";
  assert.ok(location.startsWith("/login?next="));
  assert.ok(decodeURIComponent(location.slice("/login?next=".length)).startsWith("/oauth/authorize?"));
  const none = await req("/oauth/authorize?" + authorizeQuery(client.client_id, challenge, { prompt: "none" }));
  assert.equal(none.status, 302);
  assert.equal(new URL(none.headers.get("location")).searchParams.get("error"), "login_required");
  const noneLoggedIn = await req(
    "/oauth/authorize?" + authorizeQuery(client.client_id, challenge, { prompt: "none" }),
    { headers: { cookie: COOKIE } },
  );
  assert.equal(noneLoggedIn.status, 302);
  assert.equal(new URL(noneLoggedIn.headers.get("location")).searchParams.get("error"), "interaction_required");
});

await check("授权页二选一：新建可命名、已有列表、客户端与回调可见", async () => {
  const { body: client } = await registerClient({ client_name: "Claude 向量" });
  const { challenge } = await pkce();
  const response = await req("/oauth/authorize?" + authorizeQuery(client.client_id, challenge), {
    headers: { cookie: COOKIE },
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(html.includes("创建新的 Agent 连接"));
  assert.ok(html.includes("绑定到已有 Agent"));
  assert.ok(html.includes("已有 Agent"));
  assert.ok(html.includes("Claude 向量"));
  assert.ok(html.includes("https://client.example.test/callback"));
  assert.equal(response.headers.get("x-frame-options"), "DENY");
  assert.ok((response.headers.get("content-security-policy") ?? "").includes("form-action 'self' https://client.example.test"));
  assert.equal(response.headers.get("cache-control"), "no-store");
});

// ---- 授权决定与换令牌 --------------------------------------------------------

await check("决定端点：未登录 401、坏 CSRF 403、跨站 403", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const query = authorizeQuery(client.client_id, challenge);
  const form = new URLSearchParams(query);
  form.set("decision", "approve");
  form.set("mode", "existing");
  form.set("agent_id", "agt_existing");
  form.set("csrf", "bogus");
  const noCookie = await req("/oauth/authorize/decision", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  assert.equal(noCookie.status, 401);
  const badCsrf = await req("/oauth/authorize/decision", {
    method: "POST",
    headers: { cookie: COOKIE, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  assert.equal(badCsrf.status, 403);
  const crossSite = await req("/oauth/authorize/decision", {
    method: "POST",
    headers: {
      cookie: COOKIE,
      "content-type": "application/x-www-form-urlencoded",
      "sec-fetch-site": "cross-site",
      origin: "https://evil.example.test",
    },
    body: form.toString(),
  });
  assert.equal(crossSite.status, 403);
});

await check("拒绝授权跳回 access_denied", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const query = authorizeQuery(client.client_id, challenge);
  const page = await req("/oauth/authorize?" + query, { headers: { cookie: COOKIE } });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1];
  const form = new URLSearchParams(query);
  form.set("csrf", csrf);
  form.set("decision", "deny");
  const response = await req("/oauth/authorize/decision", {
    method: "POST",
    headers: { cookie: COOKIE, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  assert.equal(response.status, 302);
  const location = new URL(response.headers.get("location"));
  assert.equal(location.searchParams.get("error"), "access_denied");
  assert.equal(location.searchParams.get("state"), "state-123");
  assert.equal(location.searchParams.get("code"), null);
});

await check("绑定已有 Agent 全流程：code 换令牌、权限沿用、code 一次性", async () => {
  const { body: client } = await registerClient();
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, { mode: "existing", agent_id: "agt_existing" });
  const wrongVerifier = await exchange(client.client_id, code, "A".repeat(43));
  assert.equal(wrongVerifier.response.status, 400);
  assert.equal(wrongVerifier.body.error, "invalid_grant");
  const wrongRedirect = await exchange(client.client_id, code, verifier, {
    redirect_uri: "https://client.example.test/other",
  });
  assert.equal(wrongRedirect.body.error, "invalid_grant");
  const ok = await exchange(client.client_id, code, verifier);
  assert.equal(ok.response.status, 200);
  assert.equal(ok.body.token_type, "Bearer");
  assert.equal(ok.body.scope, "mcp");
  assert.equal(ok.body.expires_in, 3600);
  assert.ok(ok.body.access_token.startsWith("hvm_oat_"));
  assert.ok(ok.body.refresh_token.startsWith("hvm_ort_"));
  const reuse = await exchange(client.client_id, code, verifier);
  assert.equal(reuse.response.status, 400);
  assert.equal(reuse.body.error, "invalid_grant");

  const headers = { "content-type": "application/json", ...bearer(ok.body.access_token) };
  const init = await req("/mcp", { ...rpc("initialize", { protocolVersion: "2025-03-26" }), headers });
  assert.equal(init.status, 200);
  await init.json();
  const list = await req("/mcp", { ...rpc("tools/list", {}), headers });
  const tools = (await list.json()).result.tools.map((tool) => tool.name);
  assert.ok(tools.includes("shared_info_list"));
  assert.ok(!tools.includes("vault_list"));
  const call = await req("/mcp", { ...rpc("tools/call", { name: "mcp_search", arguments: { query: "" } }), headers });
  assert.equal(call.status, 200);
  assert.ok(!(await call.json()).result.isError);
});

await check("OAuth 令牌 query 形式拒绝、异主机受众拒绝", async () => {
  const { tokens } = await fullTokens();
  const viaQuery = await req("/mcp?token=" + tokens.access_token, rpc("initialize", {}));
  assert.equal(viaQuery.status, 401);
  const otherHost = await reqOrigin("https://other.example.test", "/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(tokens.access_token) },
  });
  assert.equal(otherHost.status, 401);
});

await check("仅登记授权码的客户端不签发刷新令牌", async () => {
  const { body: client } = await registerClient({ grant_types: ["authorization_code"] });
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, { mode: "existing", agent_id: "agt_existing" });
  const issued = await exchange(client.client_id, code, verifier);
  assert.equal(issued.response.status, 200);
  assert.equal(issued.body.refresh_token, undefined);
});

await check("新建 Agent：可命名、默认只剩基础只读、重名回授权页报错", async () => {
  const { tokens } = await fullTokens({ mode: "new", new_agent_name: "向量新 Agent" });
  const row = db.raw.prepare("SELECT id, permissions, token_enc, token_hash FROM agents WHERE name = ?").get("向量新 Agent");
  assert.ok(row);
  assert.equal(row.token_enc, null);
  assert.equal(row.token_hash, "oauth-only:" + row.id);
  const headers = { "content-type": "application/json", ...bearer(tokens.access_token) };
  const init = await req("/mcp", { ...rpc("initialize", {}), headers });
  assert.equal(init.status, 200);
  await init.json();
  const list = await req("/mcp", { ...rpc("tools/list", {}), headers });
  const newTools = (await list.json()).result.tools.map((tool) => tool.name);
  // 既有权限模型：基础域只读恒开（mcp_get 除外），写入与敏感域默认关。
  assert.ok(newTools.includes("shared_info_list"));
  assert.ok(!newTools.includes("shared_info_upsert"));
  assert.ok(!newTools.includes("mcp_get"));
  assert.ok(!newTools.includes("vault_list"));

  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const query = authorizeQuery(client.client_id, challenge);
  const page = await req("/oauth/authorize?" + query, { headers: { cookie: COOKIE } });
  const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())?.[1];
  const form = new URLSearchParams(query);
  form.set("csrf", csrf);
  form.set("decision", "approve");
  form.set("mode", "new");
  form.set("new_agent_name", "向量新 Agent");
  const duplicate = await req("/oauth/authorize/decision", {
    method: "POST",
    headers: { cookie: COOKIE, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  assert.equal(duplicate.status, 409);
  assert.ok((await duplicate.text()).includes("已存在"));
});

await check("scope 请求 openid 时授予仍只有 mcp", async () => {
  const { body: client } = await registerClient();
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(
    client.client_id,
    challenge,
    { mode: "existing", agent_id: "agt_existing" },
    { scope: "openid profile" },
  );
  const { body } = await exchange(client.client_id, code, verifier);
  assert.equal(body.scope, "mcp");
});

await check("PKCE 失败 5 次烧码", async () => {
  const { body: client } = await registerClient();
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, { mode: "existing", agent_id: "agt_existing" });
  for (let i = 0; i < 5; i++) {
    const attempt = await exchange(client.client_id, code, "B".repeat(43));
    assert.equal(attempt.body.error, "invalid_grant");
  }
  const correct = await exchange(client.client_id, code, verifier);
  assert.equal(correct.body.error, "invalid_grant");
});

await check("过期 code 与过期访问令牌拒绝", async () => {
  const { body: client } = await registerClient();
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, { mode: "existing", agent_id: "agt_existing" });
  db.raw.prepare("UPDATE mcp_oauth_codes SET expires_at = ? WHERE code_hash = ?").run(1, await sha256Hex(code));
  const expired = await exchange(client.client_id, code, verifier);
  assert.equal(expired.body.error, "invalid_grant");

  const { tokens } = await fullTokens();
  db.raw
    .prepare("UPDATE mcp_oauth_tokens SET expires_at = ? WHERE token_hash = ?")
    .run(1, await sha256Hex(tokens.access_token));
  const response = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(tokens.access_token) },
  });
  assert.equal(response.status, 401);
});

await check("令牌端点错误形状：缺 verifier、unsupported grant、未知 client", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, { mode: "existing", agent_id: "agt_existing" });
  const noVerifier = await exchange(client.client_id, code, "", { code_verifier: null });
  assert.equal(noVerifier.body.error, "invalid_request");
  const form = new URLSearchParams({ grant_type: "password", client_id: client.client_id });
  const unsupported = await req("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  assert.equal((await unsupported.json()).error, "unsupported_grant_type");
  const unknown = await exchange("mcp_client_nope", code, "A".repeat(43));
  assert.equal(unknown.body.error, "invalid_client");
});

await check("保密客户端：无密钥/错密钥拒绝、Basic 正确通过", async () => {
  const { body: client } = await registerClient({ token_endpoint_auth_method: "client_secret_basic" });
  const { verifier, challenge } = await pkce();
  const code = await approveFlow(client.client_id, challenge, { mode: "existing", agent_id: "agt_existing" });
  const noSecret = await exchange(client.client_id, code, verifier);
  assert.equal(noSecret.body.error, "invalid_client");
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: "https://client.example.test/callback",
    code_verifier: verifier,
  });
  const wrong = await req("/oauth/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + Buffer.from(client.client_id + ":wrong-secret").toString("base64"),
    },
    body: form.toString(),
  });
  assert.equal(wrong.status, 401);
  assert.match(wrong.headers.get("www-authenticate") ?? "", /^Basic /);
  const right = await req("/oauth/token", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      authorization: "Basic " + Buffer.from(client.client_id + ":" + client.client_secret).toString("base64"),
    },
    body: form.toString(),
  });
  assert.equal(right.status, 200);
  assert.ok((await right.json()).access_token);
});

// ---- 刷新与吊销 --------------------------------------------------------------

async function refresh(clientId, refreshToken) {
  const form = new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken });
  const response = await req("/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
  });
  return { response, body: await response.json() };
}

await check("刷新轮换：新令牌可用、旧访问令牌吊销、旧刷新重放整族吊销", async () => {
  const { client, tokens } = await fullTokens();
  const rotated = await refresh(client.client_id, tokens.refresh_token);
  assert.equal(rotated.response.status, 200);
  assert.notEqual(rotated.body.access_token, tokens.access_token);
  assert.notEqual(rotated.body.refresh_token, tokens.refresh_token);
  const oldAccess = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(tokens.access_token) },
  });
  assert.equal(oldAccess.status, 401);
  const newAccess = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(rotated.body.access_token) },
  });
  assert.equal(newAccess.status, 200);
  await newAccess.json();
  const replay = await refresh(client.client_id, tokens.refresh_token);
  assert.equal(replay.body.error, "invalid_grant");
  const familyDead = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(rotated.body.access_token) },
  });
  assert.equal(familyDead.status, 401);
  const refreshDead = await refresh(client.client_id, rotated.body.refresh_token);
  assert.equal(refreshDead.body.error, "invalid_grant");
});

await check("revoke 访问令牌与刷新令牌整族、未知令牌 200", async () => {
  const { client, tokens } = await fullTokens();
  const revoke = async (token) => {
    const form = new URLSearchParams({ client_id: client.client_id, token });
    return req("/oauth/revoke", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
  };
  assert.equal((await revoke(tokens.access_token)).status, 200);
  const after = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(tokens.access_token) },
  });
  assert.equal(after.status, 401);
  assert.equal((await revoke("hvm_oat_unknown")).status, 200);
  assert.equal((await revoke(tokens.refresh_token)).status, 200);
  const refreshAfter = await refresh(client.client_id, tokens.refresh_token);
  assert.equal(refreshAfter.body.error, "invalid_grant");
});

await check("停用 Agent 后 OAuth 令牌立即失效", async () => {
  const { tokens } = await fullTokens();
  db.raw.prepare("UPDATE agents SET status = 'disabled' WHERE id = 'agt_existing'").run();
  const response = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(tokens.access_token) },
  });
  assert.equal(response.status, 401);
  db.raw.prepare("UPDATE agents SET status = 'active' WHERE id = 'agt_existing'").run();
});

await check("删除 Agent 清掉其 OAuth 令牌", async () => {
  const { tokens } = await fullTokens({ mode: "new", new_agent_name: "待删 Agent" });
  const row = db.raw.prepare("SELECT id FROM agents WHERE name = ?").get("待删 Agent");
  const deleted = await deleteAgent(db, row.id);
  assert.equal(deleted.ok, true);
  const remaining = db.raw.prepare("SELECT COUNT(*) AS n FROM mcp_oauth_tokens WHERE agent_id = ?").get(row.id);
  assert.equal(remaining.n, 0);
  const response = await req("/mcp", {
    ...rpc("initialize", {}),
    headers: { "content-type": "application/json", ...bearer(tokens.access_token) },
  });
  assert.equal(response.status, 401);
});

// ---- 审计脱敏与限速 ----------------------------------------------------------

await check("审计有事件且不含码/令牌/密钥明文", async () => {
  const { tokens } = await fullTokens();
  const rows = db.raw.prepare("SELECT event, client_id, agent_id, detail, ip_hash FROM mcp_oauth_audit").all();
  assert.ok(rows.length > 0);
  const events = new Set(rows.map((row) => row.event));
  for (const event of ["client_register", "authorize_grant", "token_issued"]) assert.ok(events.has(event), event);
  const text = JSON.stringify(rows);
  assert.ok(!text.includes(tokens.access_token));
  assert.ok(!text.includes(tokens.refresh_token));
  assert.ok(!text.includes("hvm_oac_"));
  assert.ok(!text.includes("mcp_secret_"));
});

await check("注册限速：同 IP 30 次/小时后 429", async () => {
  const ip = "203.0.113.9";
  let lastStatus = 0;
  for (let i = 0; i < 31; i++) {
    const response = await req("/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": ip },
      body: JSON.stringify({ client_name: "限速", redirect_uris: ["https://client.example.test/cb"] }),
    });
    lastStatus = response.status;
    await response.text();
  }
  assert.equal(lastStatus, 429);
});

await check("redirect_uri 省略：单注册值和多注册值均拒绝", async () => {
  const { body: client } = await registerClient();
  const { challenge } = await pkce();
  const single = await req(
    "/oauth/authorize?" + authorizeQuery(client.client_id, challenge, { redirect_uri: null }),
    { headers: { cookie: COOKIE } },
  );
  assert.equal(single.status, 400);
  await single.text();
  const multi = await registerClient({
    redirect_uris: ["https://a.example.test/cb", "https://b.example.test/cb"],
  });
  const { challenge: challenge2 } = await pkce();
  const omitted = await req(
    "/oauth/authorize?" + authorizeQuery(multi.body.client_id, challenge2, { redirect_uri: null }),
    { headers: { cookie: COOKIE } },
  );
  assert.equal(omitted.status, 400);
  assert.equal(omitted.headers.get("location"), null);
});

console.log(`\n${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
