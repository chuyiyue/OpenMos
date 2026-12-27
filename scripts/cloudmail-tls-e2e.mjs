#!/usr/bin/env node
// 仅在 fetch 边界映射到回环。每次请求独立握手，使用临时测试 CA。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import https from "node:https";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  import { stripTypeScriptTypes } from "node:module";
  import { readFile } from "node:fs/promises";
  export async function load(url, context, next) {
    if (!url.startsWith("file:") || !url.endsWith(".ts")) return next(url, context);
    const source = stripTypeScriptTypes(await readFile(new URL(url), "utf8"), { mode: "transform" });
    return { shortCircuit: true, format: "module", source };
  }
  export async function resolve(specifier, context, next) {
    if (specifier === "cloudflare:sockets") return {
      shortCircuit: true, url: "data:text/javascript,export function connect(){ throw Error('unexpected network') }"
    };
    // ssh-probe 用了 node strip 模式不支持的参数属性；本脚本不走 SSH 探活路径。
    if (specifier.endsWith("ssh-probe") || specifier.endsWith("ssh-probe.ts")) return {
      shortCircuit: true,
      url: "data:text/javascript,export class SshProbeError extends Error {} export async function sshProbe(){ throw new Error('ssh probe unavailable in vectors') }",
    };
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

const { handleMcp } = await import("../src/mcp.ts");
const { handleCloudMailAdmin } = await import("../src/cloudmail/admin.ts");
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE agents(id TEXT PRIMARY KEY, name TEXT, token_hash TEXT, status TEXT, permissions TEXT, last_seen_at INTEGER, call_count INTEGER);
  CREATE TABLE user_ops(id INTEGER PRIMARY KEY, at INTEGER, actor TEXT, module TEXT, action TEXT, target_id TEXT, target_name TEXT, text TEXT);
`);
sqlite.exec(readFileSync(new URL("../migrations/0084_cloudmail.sql", import.meta.url), "utf8"));
sqlite.exec(readFileSync(new URL("../migrations/0086_cloudmail_created_at.sql", import.meta.url), "utf8"));
sqlite.exec(readFileSync(new URL("../migrations/0095_drop_apps_oauth_server.sql", import.meta.url), "utf8"));
class Statement {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sql, args); }
  async first() { return sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args) }; }
  async run() { return sqlite.prepare(this.sql).run(...this.args); }
}
const DB = {
  prepare: (sql) => new Statement(sql),
  async batch(statements) {
    sqlite.exec("BEGIN");
    try {
      const results = statements.map(({ sql, args }) => sqlite.prepare(sql).run(...args));
      sqlite.exec("COMMIT");
      return results;
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};

const permission = JSON.stringify({ external: { read: true, write: true } });
const hash = (s) => createHash("sha256").update(s).digest("hex");
for (const [agent, perms] of [["agent", permission], ["other", permission], ["noexternal", JSON.stringify({ vault: { read: true } })]]) {
  sqlite.prepare("INSERT INTO agents VALUES(?,?,?,'active',?,NULL,0)").run(agent, agent, hash(agent), perms);
}
const PASSWORD = "fixture-cloudmail-password";
const BODY = "fixture-sensitive-body";
const TO = "fixture-recipient@example.com";
const env = { DB, VAULT_KEY: randomBytes(32).toString("base64url") };
const config = {
  alias: "test", name: "测试连接", email: "fixture@example.com", password: PASSWORD,
  base: "fixture.example.com", enabled: true, rate: 120, concurrent: 2,
  accounts: [7], grants: ["identity", "list_accounts", "list_email", "send_email"].map((operation) => ({ agent: "agent", operation })),
};
const ctx = { waitUntil() {} };
let checks = 0;
function check(name, actual, expected = true) {
  assert.deepEqual(actual, expected, name);
  ++checks;
  console.log("PASS", name);
}
async function admin(method = "GET", suffix = "", body) {
  const path = "/api/cloudmail" + suffix;
  return (await handleCloudMailAdmin(new Request("https://panel.example.com" + path,
    { method, body: body && JSON.stringify(body), headers: { "content-type": "application/json" } }), env, path)).json();
}
async function rpc(method, params, agent = "agent") {
  return (await handleMcp(new Request("https://panel.example.com/mcp", {
    method: "POST", headers: agent ? { authorization: "Bearer " + agent } : {},
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), env, ctx)).json();
}
async function call(op, args = {}, agent = "agent") {
  const result = await rpc("tools/call", { name: "test_" + op, arguments: args }, agent);
  return result.result?.isError ? result.result.content[0].text : result.result?.structuredContent;
}

const host = config.base;
const origin = "https://" + host;
const dir = mkdtempSync(join(tmpdir(), "cloudmail-tls-"));
function openssl(...args) {
  try {
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  } catch (error) {
    if (error.code === "ENOENT") throw Error("缺少 openssl，无法执行 TLS E2E");
    throw error;
  }
}
function certificates() {
  const read = name => readFileSync(join(dir, name));
  const keyArgs = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  for (const ca of ["trusted", "foreign"]) {
    openssl("req", "-x509", ...keyArgs, "-subj", "/CN=" + ca, "-days", "1",
      "-addext", "basicConstraints=critical,CA:TRUE", "-keyout", ca + ".key", "-out", ca);
  }
  openssl("req", "-new", ...keyArgs, "-subj", "/CN=fixture", "-keyout", "leaf.key", "-out", "csr");
  function leaf(ca, domain, ...dates) {
    writeFileSync(join(dir, "ext"), "subjectAltName=DNS:" + domain + "\nextendedKeyUsage=serverAuth\n");
    openssl("x509", "-req", "-in", "csr", "-CA", ca, "-CAkey", ca + ".key",
      "-extfile", "ext", "-out", "leaf", ...dates);
    return { key: read("leaf.key"), cert: read("leaf") };
  }
  return {
    ca: read("trusted"), valid: leaf("trusted", host), foreign: leaf("foreign", host),
    mismatch: leaf("trusted", "other.example.com"),
    expired: leaf("trusted", host, "-not_before", "20200101000000Z", "-not_after", "20200102000000Z"),
  };
}

const routes = [];
const identity = "my/loginUserInfo";
let login = 0;
let reply;
let negotiated;
async function mock(req, res) {
  const socket = req.socket;
  assert.equal(socket.encrypted, true);
  assert.equal(socket.servername, host);
  assert.equal(req.headers.host, host);
  assert.match(socket.getProtocol(), /^TLSv/);
  assert.ok(socket.getCipher().name);
  negotiated = [socket.getProtocol(), socket.getCipher().name];
  const url = new URL(req.url, origin);
  const route = url.pathname.slice("/api/".length);
  routes.push(route);
  const parts = [];
  for await (const part of req) parts.push(part);
  let data;
  if (route === "login") {
    assert.equal(req.method, "POST");
    assert.deepEqual(JSON.parse(Buffer.concat(parts)), { email: config.email, password: PASSWORD });
    data = { token: "fixture.jwt." + ++login };
  } else {
    assert.equal(req.headers.authorization, "fixture.jwt." + login);
    if (reply) {
      const current = reply;
      reply = undefined;
      if (current === "slow") return; // 等客户端 AbortSignal 关闭连接
      res.writeHead(...current);
      res.end();
      return;
    }
    if (route === identity || route === "next") data = { email: config.email };
    else if (route === "account/list") data = [{ accountId: 7, email: TO }];
    else if (route === "email/list") {
      assert.equal(url.searchParams.get("full"), "1");
      data = { total: 1, list: [{ accountId: 7, emailId: 42, text: BODY }] };
    } else assert.fail(route);
  }
  res.end(JSON.stringify({ code: 200, data }));
}

const realFetch = globalThis.fetch;
let server;
let attempts = 0;
let connections = 0;
let lastError;
async function listen(next) {
  server = next;
  server.on("connection", () => ++connections);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
}
async function close() {
  if (!server?.listening) return;
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
function adapter(ca) {
  return async (input, init) => {
    ++attempts;
    const url = new URL(input);
    assert.equal(url.origin, origin);
    assert.equal(init.redirect, "manual");
    lastError = undefined;
    return new Promise((resolve, reject) => {
      const request = https.request({
        hostname: "127.0.0.1", port: server.address().port, servername: url.hostname,
        ca, rejectUnauthorized: true, agent: false, signal: init.signal,
        method: init.method, path: url.pathname + url.search,
        headers: { ...Object.fromEntries(new Headers(init.headers)), host: url.host },
      }, response => resolve(new Response(response, { status: response.statusCode, headers: response.headers })));
      request.on("error", error => {
        lastError = error.code;
        reject(error);
      });
      request.setTimeout(12000, () => request.destroy(Error("fixture watchdog")));
      request.end(init.body);
    });
  };
}

// 同时核对 fetch、TCP 和到达应用层的请求，防止失败回退或额外重试。
async function trace(action, expected, count = expected.length) {
  const before = [attempts, connections, routes.length];
  const result = await action();
  assert.deepEqual([attempts - before[0], connections - before[1], routes.slice(before[2])],
    [count, count, expected]);
  return result;
}
const read = () => call("identity");
try {
  const cert = certificates();
  globalThis.fetch = adapter(cert.ca);
  await listen(https.createServer(cert.valid, mock));
  const created = await admin("POST", "", config);
  assert.ok(created.ok);
  const id = created.id;
  check("管理员裸域名规范化", sqlite.prepare("SELECT base FROM cloudmail_connections").get().base, origin + "/api");
  const test = id => admin("POST", "/connections/" + id + "/test");
  check("管理员 TLS 登录、SNI、Host", (await trace(() => test(id), ["login", identity])).ok);
  console.log("协商结果", ...negotiated);
  check("MCP 工具发现", (await rpc("tools/list", {})).result.tools.some(t => t.name === "test_list_email"));
  check("无 grant 零出站", await trace(() => call("identity", {}, "other"), []), "tool_denied");
  const mail = () => call("list_email", { accountId: 7, full: 1 });
  check("无正文授权零出站", await trace(mail, []), "body_denied");
  sqlite.prepare("INSERT INTO cloudmail_grants VALUES (?,?,?)").run(id, "agent", "list_email:full");
  check("读取账号", (await trace(() => call("list_accounts"), ["account/list"])).data[0].email, TO);
  check("授权正文复用 JWT", [(await trace(mail, ["email/list"])).data.list[0].text, login], [BODY, 1]);
  reply = [401];
  check("401 只重登并重放一次读", [(await trace(read, [identity, "login", identity])).data.email, login], [config.email, 2]);
  reply = [401];
  check("401 写不重放", await trace(() => call("send_email", {
    accountId: 7, receiveEmail: [TO], subject: "Fixture", content: BODY,
  }), ["email/send"]), "unauthorized");
  reply = [302, { location: origin + "/api/next" }];
  check("同主机 HTTPS 第二跳", (await trace(read, [identity, "next"])).data.email, config.email);
  for (const target of ["mail.internal", "10.0.0.1", "localhost", host + ":8443"]) {
    reply = [302, { location: "https://" + target + "/" }];
    check("拒绝第二跳 " + target, await trace(read, [identity]), "network");
    // 成功请求打断连续失败，避免触发三次失败冷却。
    assert.equal((await trace(read, [identity])).data.email, config.email);
  }
  reply = [403];
  check("403 立即停", await trace(read, [identity]), "forbidden");
  reply = "slow";
  const start = Date.now();
  assert.equal(await trace(read, [identity]), "timeout");
  const elapsed = Date.now() - start;
  check("慢响应中止 " + elapsed + "ms", elapsed >= 6000 && elapsed < 11000 && lastError === "ABORT_ERR");
  reply = [429, { "retry-after": "120" }];
  const now = Date.now();
  assert.equal(await trace(read, [identity]), "upstream_rate");
  assert.equal(await trace(read, []), "unavailable_or_limited");
  const until = sqlite.prepare("SELECT blocked_until FROM cloudmail_connections").get().blocked_until;
  check("429 冷却 120 秒且不重试", until >= now + 120000 && until <= Date.now() + 120000);
  await close();

  for (const [kind, code] of [
    ["foreign", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"],
    ["mismatch", "ERR_TLS_CERT_ALTNAME_INVALID"],
    ["expired", "CERT_HAS_EXPIRED"],
    ["plaintext", "EPROTO"],
  ]) {
    const bad = await admin("POST", "", { ...config, name: kind, alias: kind, grants: [] });
    assert.ok(bad.ok);
    await listen(kind === "plaintext" ? createServer(mock) : https.createServer(cert[kind], mock));
    const result = await trace(() => test(bad.id), [], 1);
    check(kind + " 握手拒绝", [result.ok, result.error, lastError], [false, "network", code]);
    await close();
  }
  // 管理员查看夹具密码会产生 user_ops 记录，避免空表误通过。
  assert.equal((await admin("POST", "/connections/" + id + "/credential")).value, PASSWORD);
  for (const table of ["user_ops", "cloudmail_audit"]) {
    const rows = sqlite.prepare("SELECT * FROM " + table).all();
    assert.ok(rows.length);
    const audit = JSON.stringify(rows);
    check(table + " 审计脱敏", !audit.includes(PASSWORD) && !audit.includes("fixture.jwt."));
  }
  assert.equal(checks, 23);
  console.log(`cloudmail-tls-e2e: ${checks}/${checks} passed`);
} finally {
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
  sqlite.close();
  await close();
}
