#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "cloudflare:sockets") return {
      url: "data:text/javascript,export function connect(){ throw Error('Unexpected socket'); }", shortCircuit: true,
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
`));

const { authEndpoint, authRpc } = await import("../src/vault-auth.ts");
const { handleVaultRequest } = await import("../src/vault-http.ts");
const { handleMcp } = await import("../src/mcp.ts");
const { sha256Hex } = await import("../src/auth.ts");
const { sealSecret } = await import("../src/vault.ts");

let checks = 0;
let failures = 0;

async function check(label, test) {
  checks++;
  try {
    await test();
    console.log("ok   " + label);
  } catch {
    // Avoid printing assertion arguments, which can include fixture credentials or codes.
    failures++;
    console.error("FAIL " + label);
  }
}

const endpoint = "https://auth.example.com/mcp";
for (const input of ["auth.example.com", "http://auth.example.com/", "https://AUTH.example.com:443/mcp/",
  "http://auth.example.com:80/mcp", "auth.example.com/mcp"]) {
  await check("normalize " + input, () => assert.equal(authEndpoint(input), endpoint));
}
for (const input of ["http://", "auth", "localhost", "localhost.", "foo.localhost", "metadata.goog",
  "metadata.google.internal", "127.1", "2130706433", "0x7f000001", "[::1]", "https://user@auth.example.com",
  "https://@auth.example.com", "auth.example.com:8080", "auth.example.com?", "auth.example.com/#",
  "auth.example.com/x/../mcp", "auth.example.com/%2e/mcp", "auth.example.com/api", "auth.example.com/MCP",
  "auth.example.com/mcp//", "auth..example.com", "ftp://auth.example.com", "auth.example.com\\mcp",
  "auth.example.com:80", "http://auth.example.com:443", "auth_example.com"]) {
  await check("reject " + input, () => assert.throws(() => authEndpoint(input), { state: "invalid_address" }));
}

const token = crypto.randomUUID();
const fixtureCode = String(123456 + Math.floor(Math.random() * 800000));
const rpcResponse = (id, result) => Response.json({ jsonrpc: "2.0", id, result });
await check("initialize JSON-RPC, protocol header and Bearer only", async () => {
  const params = { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "OpenMos", version: "1" } };
  await authRpc(endpoint, token, "initialize", params, async (url, init) => {
    const headers = new Headers(init.headers);
    const message = JSON.parse(init.body);
    assert.deepEqual(message, { jsonrpc: "2.0", id: message.id, method: "initialize", params });
    assert.equal(url, endpoint);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "manual");
    assert.deepEqual([...headers.keys()].sort(), ["accept", "authorization", "content-type", "mcp-protocol-version"]);
    assert.equal(headers.get("authorization"), "Bearer " + token);
    return rpcResponse(message.id, { protocolVersion: params.protocolVersion });
  });
});

for (const [status, state] of [[401, "unauthorized"], [403, "forbidden"], [429, "rate"], [503, "unavailable"]]) {
  await check("HTTP " + status + " stops without retry", async () => {
    let calls = 0;
    await assert.rejects(authRpc(endpoint, token, "tools/call", {}, async () => {
      calls++;
      return new Response(null, { status, headers: { "retry-after": "120" } });
    }), (error) => error.state === state && (status !== 429 || error.retryAt > Date.now() + 110_000));
    assert.equal(calls, 1);
  });
}
await check("timeout aborts fetch", async () => {
  await assert.rejects(authRpc(endpoint, token, "tools/call", {}, (_, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
  }), 5), { state: "timeout" });
});
await check("oversized response is rejected", async () => {
  await assert.rejects(authRpc(endpoint, token, "tools/call", {}, async () => new Response("x".repeat(1024 * 1024 + 1))),
    { state: "response" });
});
for (const location of ["https://127.0.0.1/mcp", "https://else.example.com/mcp", "/other", "/mcp?x=1", "http://auth.example.com/mcp"]) {
  await check("reject redirect " + location, async () => {
    let calls = 0;
    await assert.rejects(authRpc(endpoint, token, "tools/call", {}, async () => {
      calls++;
      return new Response(null, { status: 307, headers: { location } });
    }), { state: "network" });
    assert.equal(calls, 1);
  });
}
await check("same endpoint redirect keeps POST and passes validation", async () => {
  let calls = 0;
  await authRpc(endpoint, token, "tools/call", {}, async (url, init) => {
    assert.equal(url, endpoint);
    assert.equal(init.method, "POST");
    if (++calls === 1) return new Response(null, { status: 307, headers: { location: "/mcp" } });
    return rpcResponse(JSON.parse(init.body).id, { structuredContent: [] });
  });
  assert.equal(calls, 2);
});

const db = new DatabaseSync(":memory:");
db.exec(`CREATE TABLE vault_access_log (
  id TEXT PRIMARY KEY, target_kind TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE agents (
  id TEXT, name TEXT, status TEXT, token_hash TEXT, permissions TEXT, last_seen_at INTEGER, call_count INTEGER DEFAULT 0
);
CREATE TABLE mcp_fetch_audit (id TEXT, agent_id TEXT, server_id TEXT, status TEXT, detail TEXT, created_at INTEGER);`);
for (const migration of ["0033_vault_totp.sql", "0091_vault_auth.sql"]) {
  db.exec(readFileSync(new URL("../migrations/" + migration, import.meta.url), "utf8"));
}
const env = {
  VAULT_KEY: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
  DB: {
    prepare(sql) {
      const statement = db.prepare(sql);
      let params = [];
      return {
        bind(...values) { params = values; return this; },
        async first() { return statement.get(...params) ?? null; },
        async all() { return { results: statement.all(...params) }; },
        async run() { return { success: true, meta: statement.run(...params) }; },
      };
    },
  },
};
const agentToken = crypto.randomUUID();
db.prepare("INSERT INTO agents (id,name,status,token_hash,permissions) VALUES (?,?,?,?,?)")
  .run("agent", "测试 Agent", "active", await sha256Hex(agentToken), '{"advanced":{"totp":{"read":true}}}');
const legacySecret = await sealSecret(env, "JBSWY3DPEHPK3PXP");
db.prepare(`INSERT INTO vault_totp (id,issuer,account,secret_enc,secret_hash,ai_read,created_at,updated_at)
  VALUES ('legacy','遗留服务','demo',?,'fixture',1,1,1)`).run(legacySecret);

const path = "/api/vault/auth/";
const ctx = { waitUntil() {} };
function input(url, method, body, headers = {}) {
  return new Request("https://openmos.example.com" + url, {
    method, headers: { ...headers, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
function panel(route, method = "GET", data, headers) {
  const request = input(route, method, data, headers);
  return handleVaultRequest(request, env, ctx, new URL(request.url).pathname);
}
function mcp(name, args) {
  return handleMcp(input("/mcp", "POST", {
    jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
  }, { authorization: "Bearer " + agentToken }), env, ctx);
}
function fixtureEntry(sourceId) {
  return { id: "shared", sourceId, issuer: "示例服务", account: "demo", type: "totp", tags: ["工作"], period: 30, digits: 6, secret: "discard" };
}

let lastCall;
let getCalls = 0;
let fault;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  assert.equal(url, endpoint);
  assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + token);
  const rpc = JSON.parse(init.body);
  assert.equal(rpc.jsonrpc, "2.0");
  assert.equal(rpc.method, "tools/call");
  assert.equal(typeof rpc.id, "string");
  const { name, arguments: args } = rpc.params;
  lastCall = { name, args };
  if (fault) return fault(rpc.id);
  let result;
  if (name === "list_sources") result = ["one", "two", "one"].map((sourceId) => ({ sourceId, name: sourceId, type: "kv", mode: "mirror" }));
  else if (name === "list_tags") result = [{ sourceId: "one", tag: "工作", count: 1 }];
  else if (name === "list_entries") result = {
    entries: args.sourceId === "one" ? [fixtureEntry("one"), fixtureEntry("one")] : [fixtureEntry("two")],
    total: args.sourceId === "one" ? 101 : 1, truncated: args.sourceId === "one",
  };
  else if (name === "get_code") {
    getCalls++;
    assert.ok(db.prepare("SELECT 1 FROM vault_access_log").get());
    result = { ...fixtureEntry(args.sourceId || "one"), code: fixtureCode, nextCode: fixtureCode, secondsRemaining: 18, counter: 7 };
  } else throw new Error("unexpected tool");
  return rpcResponse(rpc.id, { structuredContent: result });
};

try {
  await check("MCP unconfigured returns tool error despite ai_read legacy row", async () => {
    for (const [name, args] of [["vault_2fa_list", {}], ["vault_2fa_get_code", { id: "legacy" }]]) {
      const response = await (await mcp(name, args)).json();
      assert.equal(response.result.isError, true);
      assert.match(response.result.content[0].text, /尚未连接/);
    }
    assert.equal(getCalls, 0);
  });
  await check("save encrypted token, reveal only in settings, no-store", async () => {
    const saved = await panel(path + "settings", "PUT", { address: "auth.example.com", token });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).token, undefined);
    const stored = db.prepare("SELECT token_enc FROM vault_auth").get().token_enc;
    assert.ok(stored.startsWith("enc1:"));
    assert.notEqual(stored, token);
    const settings = await panel(path + "settings");
    assert.equal(settings.headers.get("cache-control"), "no-store");
    assert.equal((await settings.json()).token, token);
  });
  await check("cross-site sensitive write rejected", async () => {
    assert.equal((await panel(path + "settings", "DELETE", undefined, { "sec-fetch-site": "same-site" })).status, 403);
  });
  await check("connection test really calls list_sources", async () => {
    assert.equal((await (await panel(path + "test", "POST")).json()).count, 2);
    assert.deepEqual(lastCall, { name: "list_sources", args: {} });
  });
  await check("MCP old empty arguments aggregate by source and deduplicate by source/id", async () => {
    const { result } = await (await mcp("vault_2fa_list", {})).json();
    const data = result.structuredContent;
    assert.equal(data.entries.length, 2);
    assert.equal(data.total, 102);
    assert.equal(data.truncated, true);
    assert.deepEqual(data.truncated_sources, ["one"]);
    assert.ok(data.entries.every((entry) => !("secret" in entry) && !("code" in entry)));
    assert.equal(getCalls, 0);
  });
  await check("panel parses tags and forwards query, source, tag and limit", async () => {
    const data = await (await panel(path + "entries?source_id=one&tag=work&query=account&limit=2")).json();
    assert.equal(data.tags.length, 1);
    assert.equal(data.sources.length, 2);
    assert.equal(data.token, undefined);
    assert.deepEqual(lastCall, { name: "list_entries", args: { sourceId: "one", tag: "work", query: "account", limit: 2 } });
  });
  await check("MCP old id and optional source proxy codes, with audit before fetch", async () => {
    const result = (await (await mcp("vault_2fa_get_code", { id: "shared" })).json()).result.structuredContent;
    assert.deepEqual(lastCall, { name: "get_code", args: { entryId: "shared" } });
    assert.equal(result.code, fixtureCode);
    assert.equal(result.next_code, fixtureCode);
    assert.equal(result.expires_in, 18);
    assert.equal(result.counter, 7);
    assert.equal(result.secret, undefined);
    await mcp("vault_2fa_get_code", { id: "shared", source_id: "one" });
    assert.deepEqual(lastCall.args, { entryId: "shared", sourceId: "one" });
    const records = db.prepare("SELECT actor,target_id FROM vault_access_log ORDER BY rowid").all();
    assert.equal(records[0].actor, "测试 Agent");
    assert.equal(records[0].target_id, "shared");
    assert.equal(records[1].target_id, '["one","shared"]');
    assert.ok(!JSON.stringify(records).includes(fixtureCode) && !JSON.stringify(records).includes(token));
  });
  await check("permission remains totp.read even with vault read", async () => {
    const previous = getCalls;
    db.exec(`UPDATE agents SET permissions='{"vault":{"read":true}}'`);
    try {
      assert.equal((await mcp("vault_2fa_get_code", { id: "shared" })).status, 403);
      assert.equal(getCalls, previous);
    } finally {
      db.exec(`UPDATE agents SET permissions='{"advanced":{"totp":{"read":true}}}'`);
    }
  });
  await check("audit failure prevents outbound get_code", async () => {
    const previous = getCalls;
    db.exec("CREATE TRIGGER audit_fail BEFORE INSERT ON vault_access_log BEGIN SELECT RAISE(FAIL,'fixture'); END");
    try {
      const { result } = await (await mcp("vault_2fa_get_code", { id: "shared" })).json();
      assert.equal(result.isError, true);
      assert.equal(getCalls, previous);
    } finally {
      db.exec("DROP TRIGGER audit_fail");
    }
  });
  for (const [reason, status] of [["not_found", 404], ["unsupported_entry", 422], ["vault_unavailable", 503]]) {
    await check("Auth structured error " + reason, async () => {
      fault = (id) => rpcResponse(id, { isError: true, structuredContent: { error: reason }, content: [{ text: token }] });
      const result = await panel(path + "code", "POST", { id: "shared" });
      assert.equal(result.status, status);
      assert.ok(!(await result.text()).includes(token));
      fault = undefined;
    });
  }
  await check("429 cooldown stops subsequent RPC until window elapses", async () => {
    let calls = 0;
    fault = () => { calls++; return new Response(null, { status: 429 }); };
    assert.equal((await panel(path + "test", "POST")).status, 429);
    assert.equal((await panel(path + "test", "POST")).status, 429);
    assert.equal(calls, 1);
    fault = undefined;
    db.exec("UPDATE vault_auth SET blocked_until=0");
  });
  await check("403 cooldown keeps the Auth-disabled explanation", async () => {
    let calls = 0;
    fault = () => { calls++; return new Response(null, { status: 403 }); };
    try {
      assert.equal((await (await panel(path + "test", "POST")).json()).state, "forbidden");
      assert.equal((await (await panel(path + "test", "POST")).json()).state, "forbidden");
      assert.equal(calls, 1);
    } finally {
      fault = undefined;
      db.exec("UPDATE vault_auth SET blocked_until=0");
    }
  });
  await check("D1 lease prevents concurrent RPCs and disconnect", async () => {
    let reply;
    let entered;
    const pending = new Promise((resolve) => { entered = resolve; });
    fault = (id) => new Promise((resolve) => {
      reply = () => resolve(rpcResponse(id, { structuredContent: [] }));
      entered();
    });
    const first = panel(path + "test", "POST");
    try {
      await pending;
      assert.equal((await (await panel(path + "test", "POST")).json()).state, "busy");
      assert.equal((await panel(path + "settings", "DELETE")).status, 409);
    } finally {
      reply();
      await first;
      fault = undefined;
    }
  });
  await check("D1 rate window bounds requests even without upstream rate limiting", async () => {
    db.prepare("UPDATE vault_auth SET calls=60,window_start=?").run(Date.now());
    try {
      assert.equal((await (await panel(path + "test", "POST")).json()).state, "rate");
    } finally {
      db.exec("UPDATE vault_auth SET calls=0,window_start=0");
    }
  });
  for (const [method, route, body] of [
    ["POST", "/totp", {}], ["PATCH", "/totp/legacy", {}], ["DELETE", "/totp/legacy"],
    ["POST", "/totp/import/preview", {}], ["POST", "/totp/import/confirm", {}],
    ["POST", "/totp/export", {}], ["GET", "/totp/export"], ["POST", "/reveal", { kind: "totp", id: "legacy" }],
  ]) {
    await check("legacy route closed " + method + " " + route, async () => {
      const result = await panel("/api/vault" + route, method, body);
      assert.equal(result.status, 410);
      assert.match((await result.json()).error, /切换到 Auth/);
    });
  }
  await check("legacy panel remains read-only and can show current code", async () => {
    const entries = (await (await panel("/api/vault/totp")).json()).entries;
    assert.equal(entries.length, 1);
    assert.equal(entries[0].id, "legacy");
    const result = (await (await panel("/api/vault/totp/codes?id=legacy")).json()).entries;
    assert.match(result[0].code, /^\d{6}$/);
    assert.equal(result[0].nextCode, undefined);
  });
  await check("disconnect only removes config; local encrypted row is intact", async () => {
    assert.equal((await panel(path + "settings", "DELETE")).status, 200);
    assert.equal((await (await panel(path + "settings")).json()).configured, false);
    assert.deepEqual({ ...db.prepare("SELECT id,secret_enc,ai_read FROM vault_totp").get() },
      { id: "legacy", secret_enc: legacySecret, ai_read: 1 });
  });
} finally {
  globalThis.fetch = originalFetch;
  db.close();
}

console.log(`${checks - failures}/${checks} checks passed, ${failures} failed`);
process.exitCode = failures ? 1 : 0;
