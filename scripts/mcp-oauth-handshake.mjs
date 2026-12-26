#!/usr/bin/env node
// MCP OAuth 本地真实客户端握手：起一个 HTTP 服务跑真 worker fetch，
// 再以普通 HTTP 客户端走完整发现与授权流程（不 mock 业务层）：
//
//   node --experimental-transform-types scripts/mcp-oauth-handshake.mjs
//     未授权 initialize 401 挑战 → PRM/AS 元数据 → 动态注册 → 授权页
//     批准（绑定已有 Agent）→ PKCE 换令牌 → initialize/tools/list/
//     tools/call → 刷新轮换 → revoke 后 401。
//
//   node --experimental-transform-types scripts/mcp-oauth-handshake.mjs --serve
//     只起服务并把授权页 URL 与管理员 cookie 写到
//     /tmp/mcp-oauth-serve.json，供截图脚本使用（PORT 环境变量选端口）。
//
// 数据库是内存 sqlite 跑全迁移，种子只有管理员、会话与一个已有 Agent。

import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { register } from "node:module";
import { extname, join } from "node:path";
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

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};

// 本地静态资源伺服，模拟 Workers Assets 的 auto-trailing-slash。
const publicDir = new URL("../public/", import.meta.url).pathname;
async function serveAsset(request) {
  const { pathname } = new URL(request.url);
  const candidates = pathname === "/"
    ? ["index.html"]
    : [pathname.slice(1), pathname.slice(1) + ".html", pathname.slice(1) + "/index.html"];
  for (const candidate of candidates) {
    if (candidate.includes("..")) continue;
    try {
      const bytes = readFileSync(join(publicDir, candidate));
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": MIME[extname(candidate)] ?? "application/octet-stream" },
      });
    } catch {
      // 试下一个候选。
    }
  }
  return new Response("not found", { status: 404 });
}

const db = makeD1();
const env = { DB: db, ASSETS: { fetch: serveAsset } };
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };

db.raw
  .prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
  .run("u_admin", "admin", "unused", "admin", 1);
const SESSION_TOKEN = "oauth-handshake-session";
await createSession(db, {
  id: await sha256Hex(SESSION_TOKEN),
  userId: "u_admin",
  userAgent: null,
  ip: null,
  expiresAt: Date.now() + 3600_000,
  createdAt: Date.now(),
});
const COOKIE = SESSION_COOKIE + "=" + SESSION_TOKEN;
db.raw
  .prepare(
    "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
  )
  .run(
    "agt_existing",
    "已有 Agent",
    await sha256Hex("hvm_agt_handshake_legacy"),
    JSON.stringify({ mcp: { read: true, write: true }, memory: { read: true, write: true } }),
    1,
  );
db.raw
  .prepare(
    "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
  )
  .run("agt_second", "第二个 Agent", await sha256Hex("hvm_agt_handshake_second"), JSON.stringify({}), 2);

const server = createServer(async (nodeRequest, nodeResponse) => {
  try {
    const url = "http://" + nodeRequest.headers.host + nodeRequest.url;
    const chunks = [];
    for await (const chunk of nodeRequest) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const request = new Request(url, {
      method: nodeRequest.method,
      headers: nodeRequest.headers,
      body: body.length > 0 ? body : undefined,
      redirect: "manual",
    });
    const response = await worker.fetch(request, env, ctx);
    nodeResponse.writeHead(response.status, Object.fromEntries(response.headers));
    nodeResponse.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    nodeResponse.writeHead(500, { "content-type": "text/plain" });
    nodeResponse.end(String(error?.message ?? error));
  }
});

const serveMode = process.argv.includes("--serve");
const port = serveMode ? Number(process.env.PORT ?? 4789) : 0;
await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
console.log("server " + base);

async function pkce() {
  const verifier = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: Buffer.from(digest).toString("base64url") };
}

async function registerClient(name) {
  const response = await fetch(base + "/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: ["https://client.example.test/callback"],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  });
  assert.equal(response.status, 201);
  return response.json();
}

function authorizeUrl(clientId, challenge) {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: "https://client.example.test/callback",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "handshake-state",
    scope: "mcp",
    resource: base + "/mcp",
  });
  return base + "/oauth/authorize?" + query;
}

if (serveMode) {
  const client = await registerClient("Claude");
  const { challenge } = await pkce();
  const info = { base, authorizeUrl: authorizeUrl(client.client_id, challenge), cookie: COOKIE };
  writeFileSync("/tmp/mcp-oauth-serve.json", JSON.stringify(info));
  console.log("authorize page ready, info in /tmp/mcp-oauth-serve.json");
} else {
  const rpc = (method, params = {}) => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });

  // 1. 未授权握手：401 + 发现挑战。
  const unauth = await fetch(base + "/mcp", rpc("initialize", { protocolVersion: "2025-03-26" }));
  assert.equal(unauth.status, 401);
  const challengeHeader = unauth.headers.get("www-authenticate") ?? "";
  assert.ok(challengeHeader.includes(`resource_metadata="${base}/.well-known/oauth-protected-resource"`));
  console.log("ok   未授权 initialize 401，挑战头带 resource_metadata");
  await unauth.text();

  const unauthList = await fetch(base + "/mcp", rpc("tools/list"));
  assert.equal(unauthList.status, 401);
  console.log("ok   未授权 tools/list 401");
  await unauthList.text();

  // 2. 发现：PRM → AS 元数据。
  const prm = await (await fetch(base + "/.well-known/oauth-protected-resource")).json();
  assert.equal(prm.resource, base + "/mcp");
  const asMeta = await (await fetch(prm.authorization_servers[0] + "/.well-known/oauth-authorization-server")).json();
  assert.equal(asMeta.code_challenge_methods_supported[0], "S256");
  console.log("ok   PRM/AS 元数据发现，registration_endpoint=" + asMeta.registration_endpoint);

  // 3. 动态注册 + 授权页批准（绑定已有 Agent）。
  const client = await registerClient("握手客户端");
  const { verifier, challenge } = await pkce();
  const authUrl = authorizeUrl(client.client_id, challenge);
  const bounced = await fetch(authUrl, { redirect: "manual" });
  assert.equal(bounced.status, 302);
  assert.ok((bounced.headers.get("location") ?? "").startsWith("/login?next="));
  console.log("ok   未登录打开授权页先跳登录");
  const page = await fetch(authUrl, { headers: { cookie: COOKIE } });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes("创建新的 Agent 连接") && html.includes("绑定到已有 Agent"));
  const csrf = /name="csrf" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(csrf);
  console.log("ok   授权页二选一渲染（新建/绑定已有）");
  const form = new URLSearchParams(new URL(authUrl).searchParams);
  form.set("csrf", csrf);
  form.set("decision", "approve");
  form.set("mode", "existing");
  form.set("agent_id", "agt_existing");
  const decision = await fetch(base + "/oauth/authorize/decision", {
    method: "POST",
    headers: { cookie: COOKIE, "content-type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    redirect: "manual",
  });
  assert.equal(decision.status, 302);
  const callback = new URL(decision.headers.get("location"));
  assert.equal(callback.searchParams.get("state"), "handshake-state");
  const code = callback.searchParams.get("code");
  assert.ok(code);
  console.log("ok   批准后带 code/state/iss 跳回回调");

  // 4. PKCE 换令牌。
  const tokenResponse = await fetch(asMeta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: client.client_id,
      code,
      redirect_uri: "https://client.example.test/callback",
      code_verifier: verifier,
      resource: base + "/mcp",
    }).toString(),
  });
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  assert.equal(tokens.scope, "mcp");
  console.log("ok   PKCE 换到访问/刷新令牌，scope=mcp expires_in=" + tokens.expires_in);

  // 5. 授权后握手与调用。
  const authed = (method, params) => ({
    ...rpc(method, params),
    headers: { "content-type": "application/json", authorization: "Bearer " + tokens.access_token },
  });
  const init = await fetch(base + "/mcp", authed("initialize", { protocolVersion: "2025-03-26" }));
  assert.equal(init.status, 200);
  console.log("ok   授权后 initialize 200，server=" + (await init.json()).result.serverInfo.name);
  const list = await fetch(base + "/mcp", authed("tools/list"));
  const tools = (await list.json()).result.tools.map((tool) => tool.name);
  assert.ok(tools.includes("memory_search") && !tools.includes("vault_list"));
  console.log(`ok   授权后 tools/list 200，共 ${tools.length} 个工具（权限沿用已有 Agent）`);
  const call = await fetch(base + "/mcp", authed("tools/call", { name: "mcp_search", arguments: { query: "" } }));
  assert.equal(call.status, 200);
  assert.ok(!(await call.json()).result.isError);
  console.log("ok   授权后 tools/call mcp_search 成功");

  // 6. 刷新轮换 + revoke。
  const refreshed = await fetch(asMeta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: client.client_id,
      refresh_token: tokens.refresh_token,
    }).toString(),
  });
  assert.equal(refreshed.status, 200);
  const rotated = await refreshed.json();
  const afterRefresh = await fetch(base + "/mcp", {
    ...rpc("initialize"),
    headers: { "content-type": "application/json", authorization: "Bearer " + rotated.access_token },
  });
  assert.equal(afterRefresh.status, 200);
  await afterRefresh.text();
  console.log("ok   刷新轮换后新令牌可用");
  const revoke = await fetch(asMeta.revocation_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: client.client_id, token: rotated.refresh_token }).toString(),
  });
  assert.equal(revoke.status, 200);
  const afterRevoke = await fetch(base + "/mcp", {
    ...rpc("initialize"),
    headers: { "content-type": "application/json", authorization: "Bearer " + rotated.access_token },
  });
  assert.equal(afterRevoke.status, 401);
  console.log("ok   revoke 刷新令牌后整族失效，initialize 回到 401");

  console.log("\nhandshake passed");
  server.close();
}
