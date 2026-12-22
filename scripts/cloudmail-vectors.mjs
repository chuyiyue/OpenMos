#!/usr/bin/env node
// CloudMail 验收向量：真实 src 代码 + node:sqlite 内存 D1 + 本地模拟服务端。
//
// 出站是直连口径：Worker 自己 fetch 管理员填写的 base，不配任何出站中继变量。
// 出站防护与 Agenda 同一条路（src/agenda/http.ts 的 agendaFetchSafe /
// assertSafeHttpsUrl / readBoundedBytes），本脚本逐项核对：
//   仅 HTTPS、仅默认端口、无 userinfo、拒绝 IP 字面量/localhost/云元数据地址、
//   重定向手动跟随且逐跳校验、请求超时、响应字节上限、限速与并发、
//   连续失败冷却、401 只重登一次且只重放读、403/429 立即停、审计脱敏。
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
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
const { callCloudMail, cloudMailTools } = await import("../src/cloudmail/service.ts");
const { operations } = await import("../src/cloudmail/template.ts");
const { cloudMailBase, cloudMailRequest } = await import("../src/cloudmail/transport.ts");
const { parsePermissions } = await import("../src/permissions.ts");

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE agents(id TEXT PRIMARY KEY, name TEXT, token_hash TEXT, status TEXT, permissions TEXT, last_seen_at INTEGER, call_count INTEGER);
  CREATE TABLE oauth_apps(id TEXT PRIMARY KEY, name TEXT);
`);
sqlite.exec(readFileSync(new URL("../migrations/0084_cloudmail.sql", import.meta.url), "utf8"));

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
for (const [agent, perms] of [["agent", permission], ["other", permission], ["old", '["api","external"]']]) {
  sqlite.prepare("INSERT INTO agents VALUES(?,?,?,'active',?,NULL,0)").run(agent, agent, hash(agent), perms);
}
const PASSWORD = "fixture-cloudmail-password";
const BODY = "fixture-sensitive-body";
const TO = "fixture-recipient@example.com";
const calls = [];
let login = 0;
let failure;
let hold;
let entered;
let oversize;
let redirect;
const mock = createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const route = url.pathname.replace("/tenant/api/", "");
  const method = req.method;
  const parts = [];
  for await (const part of req) parts.push(part);
  const body = parts.length ? JSON.parse(Buffer.concat(parts)) : {};
  calls.push({ route, method, url, body, auth: req.headers.authorization });
  let result = null;
  let code = 200;
  if (failure?.route === route || failure?.route === "*") {
    const current = failure;
    if (current.once) failure = null;
    if (current.http) res.statusCode = current.http;
    if (current.after) res.setHeader("retry-after", current.after);
    if (!current.http) code = 7001;
    result = { password: PASSWORD };
  } else if (route === "login") {
    assert.equal(body.password, PASSWORD);
    result = { token: "fixture.jwt." + ++login };
  } else {
    if (!failure || failure.route !== route) assert.equal(req.headers.authorization, "fixture.jwt." + login);
    if (route === "my/loginUserInfo") result = { email: "fixture@example.com", token: "fixture.jwt." + login, password: PASSWORD };
    if (route === "account/list") result = [{ accountId: 7, email: "scope@example.com" }, { accountId: 8, email: "outside@example.com" }];
    if (route === "email/list" || route === "allEmail/list") {
      result = { total: 1, list: [{ emailId: 42, accountId: 7, text: BODY, toEmail: TO }] };
    }
  }
  if (hold && route === "my/loginUserInfo") {
    entered();
    await hold;
  }
  if (oversize && route === "my/loginUserInfo") {
    const payload = JSON.stringify({ code: 200, message: "ok", data: { email: "x".repeat(2 * 1024 * 1024) } });
    if (oversize === "declared") res.setHeader("content-length", String(Buffer.byteLength(payload)));
    res.end(payload);
    return;
  }
  res.end(JSON.stringify({ code, message: PASSWORD, data: result }));
});
await new Promise((resolve) => mock.listen(0, "127.0.0.1", resolve));
// 直连：Worker 自己 fetch 管理员填的 base。globalThis.fetch 只在测试里把
// https://fixture.example.com 落到本地模拟服务端，并记录每一次出站。
const realFetch = globalThis.fetch;
const outbound = [];
globalThis.fetch = (input, init = {}) => {
  const target = new URL(String(input));
  assert.equal(target.protocol, "https:");
  assert.equal(target.hostname, "fixture.example.com");
  assert.equal(init.redirect, "manual");
  outbound.push({ target, init });
  const port = mock.address().port;
  if (redirect) {
    const next = redirect;
    redirect = null;
    return Promise.resolve(new Response(null, { status: 302, headers: { location: next } }));
  }
  return realFetch("http://127.0.0.1:" + port + target.pathname + target.search, init);
};

// 不配任何出站中继变量：直连路径必须能跑。
const env = { DB, VAULT_KEY: randomBytes(32).toString("base64url") };
const config = {
  alias: "test", name: "测试连接", email: "fixture@example.com", password: PASSWORD,
  base: "https://fixture.example.com/tenant/api/", enabled: true, approval: false, rate: 120, concurrent: 2,
  accounts: [7], grants: Object.keys(operations).map((operation) => ({ agent: "agent", operation })), links: [],
};
const ctx = { waitUntil() {} };
let checks = 0;
function check(name, actual, expected = true) {
  assert.deepEqual(actual, expected, name);
  ++checks;
  console.log("ok", name);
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
const fixtures = {
  identity: {}, list_email: { accountId: 7 }, send_email: { accountId: 7, receiveEmail: [TO], subject: "Fixture", content: BODY },
  delete_email: { accountId: 7, emailIds: [42] }, list_accounts: {}, add_account: { email: "add@example.com" },
  delete_account: { accountId: 7 }, list_users: {}, add_user: { email: "add@example.com", password: "fixture-user-password" },
  set_user_status: { userId: 1, status: 1 }, delete_users: { userIds: [5, 6] }, list_all_email: {},
  delete_all_email: { emailIds: [42, 43] }, list_reg_keys: {}, add_reg_key: { code: "ABCD", roleId: 1, count: 3, expireTime: "2099-12-30" },
  reg_key_history: { regKeyId: 1 }, delete_reg_keys: { regKeyIds: [1, 2] },
};

try {
  const created = await admin("POST", "", config);
  check("管理员保存连接", created.ok);
  const id = created.id;
  const update = (patch) => {
    const { version } = sqlite.prepare("SELECT version FROM cloudmail_connections WHERE id=?").get(id);
    return admin("PUT", "/connections/" + id, { ...config, password: "", ...patch, version });
  };
  check("凭据为 enc1 密文", sqlite.prepare("SELECT credential_enc FROM cloudmail_connections").get().credential_enc.startsWith("enc1:"));
  check("管理 API 不回显秘密", JSON.stringify(await admin()).includes(PASSWORD), false);
  // 面板只给一个名称字段；别名由服务端从名称派生，重名自动加后缀而不是报错。
  const aliasOf = (connectionId) => sqlite.prepare("SELECT alias FROM cloudmail_connections WHERE id=?").get(connectionId)?.alias;
  check("新建沿用显式别名", aliasOf(id), "test");
  const derived = await admin("POST", "", { ...config, alias: undefined, name: "Edge Mail" });
  check("只给名称即可新建", derived.ok);
  check("从英文名称派生别名", aliasOf(derived.id), "edge-mail");
  const cjk = await admin("POST", "", { ...config, alias: undefined, name: "公司邮局" });
  check("中文名称也能新建", cjk.ok);
  check("中文名称派生稳定标识", /^mail-[a-z0-9]{4}$/.test(aliasOf(cjk.id) || ""), true);
  const dup = await admin("POST", "", { ...config, alias: undefined, name: "Edge Mail" });
  check("重名不报错", dup.ok);
  check("重名自动加数字后缀", aliasOf(dup.id), "edge-mail-2");
  const dup2 = await admin("POST", "", { ...config, alias: undefined, name: "Edge Mail" });
  check("重名后缀递增", aliasOf(dup2.id), "edge-mail-3");
  // 旧客户端：继续显式传 alias 仍然可用，冲突时才让路加后缀
  const explicitClash = await admin("POST", "", config);
  check("显式别名冲突自动后缀", explicitClash.ok && aliasOf(explicitClash.id), "test-2");
  const legacyAlias = await admin("POST", "", { ...config, alias: "legacy" });
  check("显式别名照旧可用", aliasOf(legacyAlias.id), "legacy");
  check("非法显式别名仍拒绝", (await admin("POST", "", { ...config, alias: "Bad Alias" })).ok, false);
  const before = aliasOf(id);
  const renamed = await update({ name: "改过的名字" });
  check("编辑保存成功", renamed.ok);
  check("编辑改名不动别名", aliasOf(id), before);
  check("编辑改名换显示名", sqlite.prepare("SELECT name FROM cloudmail_connections WHERE id=?").get(id).name, "改过的名字");
  check("编辑改别名被拒", (await update({ alias: "other" })).ok, false);
  check("已授权工具名没有漂移", (await rpc("tools/list", {})).result.tools.some((x) => x.name === "test_identity"));
  for (const extra of [derived.id, dup.id, dup2.id, cjk.id, explicitClash.id, legacyAlias.id]) {
    await admin("DELETE", "/connections/" + extra);
  }
  check("无 Bearer 不泄露动态工具", (await rpc("tools/list", {}, null)).result.tools.some((x) => x.name.startsWith("test_") || x.name === "cloudmail_approval_status"), false);
  check("逐操作授权发现", (await rpc("tools/list", {})).result.tools.filter((x) => x.name.startsWith("test_") || x.name === "cloudmail_approval_status").length, 18);
  check("未授权发现", (await rpc("tools/list", {}, "other")).result.tools.some((x) => x.name.startsWith("test_") || x.name === "cloudmail_approval_status"), false);
  check("未授权直调", await call("identity", {}, "other"), "tool_denied");
  check("旧授权不扩权", await call("identity", {}, "old"), "tool_denied");
  check("越权邮箱拒绝", await call("list_email", { accountId: 8 }), "mailbox_denied");
  check("不能伪造删除归属", await call("delete_email", { accountId: 7, emailIds: [99] }), "mailbox_denied");
  check("未知字段拒绝", await call("identity", { Authorization: "foo" }), "invalid_arguments");
  check("正文单独授权", await call("list_email", { accountId: 7, full: 1 }), "body_denied");
  for (const [op, args] of Object.entries(fixtures)) {
    const result = await call(op, args);
    check(op + " 成功", result && Object.hasOwn(result, "data"));
    check(op + " HTTP 方法与路径", calls.at(-1).method + " " + calls.at(-1).route, operations[op].method + " " + operations[op].route);
    if (op === "identity") check("响应投影排除密码及 JWT", result, { data: { email: "fixture@example.com" } });
    if (op === "list_email") {
      check("摘要模式不含正文", JSON.stringify(result).includes(BODY), false);
      check("限制邮箱", calls.at(-1).url.searchParams.get("allReceive"), "0");
    }
    if (op === "list_accounts") check("邮箱列表限制", result.data.map((item) => item.accountId), [7]);
    if (op === "delete_users") check("批量删除编码", calls.at(-1).url.searchParams.get("userIds"), "5,6");
    failure = { route: operations[op].route, once: true };
    check(op + " 业务失败脱敏", await call(op, args), "upstream_business");
  }
  check("登录成功且裸 JWT", calls[0].route === "login" && calls[1].auth === "fixture.jwt.1");
  check("连接审批启用", (await update({ approval: true })).ok);
  failure = { route: "login", once: true };
  check("登录业务失败脱敏", await call("identity"), "upstream_business");
  const adminStart = calls.length;
  check("管理员连接测试成功", (await admin("POST", "/connections/" + id + "/test")).ok);
  check("管理员测试只发一条身份请求", calls.slice(adminStart).filter((entry) => entry.route === "my/loginUserInfo").length, 1);
  check("管理员邮箱选择可看到范围外的候选", (await admin("POST", "/connections/" + id + "/addresses", {})).data.length, 2);
  const start = calls.length;
  const pending = await call("send_email", fixtures.send_email);
  const review = (decision, approval = pending.approval_id) => admin("POST", "/approvals/" + approval, { decision });
  const consume = (request = fixtures.send_email, approval = pending.approval_id, agent = "agent") =>
    call("send_email", { ...request, approval_id: approval }, agent);
  const status = async (id) => (await rpc("tools/call", {
    name: "cloudmail_approval_status", arguments: { approval_id: id },
  })).result.structuredContent.state;
  check("待审批状态", await status(pending.approval_id), "pending");
  check("待批没有上游请求", calls.length, start);
  check("未批执行被拒", await consume(), "approval_invalid");
  check("面板收件及发件邮箱", (await admin()).approvals[0].details.sender, "scope@example.com");
  check("面板可查看正文摘要", (await admin()).approvals[0].details.summary, BODY);
  check("审批载荷为密文", sqlite.prepare("SELECT payload_enc FROM cloudmail_approvals").get().payload_enc.startsWith("enc1:"));
  check("批准", (await review("approved")).ok);
  check("批准绑定摘要", await consume({ ...fixtures.send_email, subject: "modified" }), "approval_invalid");
  check("批准绑定 Agent", await consume(fixtures.send_email, pending.approval_id, "other"), "tool_denied");
  const raced = await Promise.all([consume(), consume()]);
  check("批准一次执行并原子拒绝重放", raced.map((item) => typeof item).sort(), ["object", "string"]);
  check("已消费状态", await status(pending.approval_id), "consumed");
  const denied = await call("send_email", fixtures.send_email);
  check("拒绝", (await review("rejected", denied.approval_id)).ok);
  check("拒绝后无法执行", await consume(fixtures.send_email, denied.approval_id), "approval_invalid");
  const expired = await call("send_email", fixtures.send_email);
  sqlite.prepare("UPDATE cloudmail_approvals SET expires=0 WHERE id=?").run(expired.approval_id);
  check("过期无法批准", (await review("approved", expired.approval_id)).ok, false);
  check("过期状态", await status(expired.approval_id), "expired");
  check("关闭审批", (await update({ approval: false })).ok);
  check("关闭审批直通", await call("send_email", fixtures.send_email), { data: null });
  const beforeRead = calls.length;
  failure = { route: "my/loginUserInfo", http: 401, once: true };
  check("401 只重登一次并重放读", !!(await call("identity")).data);
  check("读重放序列", calls.slice(beforeRead).map((x) => x.route), ["my/loginUserInfo", "login", "my/loginUserInfo"]);
  failure = { route: "email/send", http: 401, once: true };
  const beforeWrite = calls.length;
  check("401 不重放写", await call("send_email", fixtures.send_email), "unauthorized");
  check("写请求只一次", calls.length, beforeWrite + 1);
  failure = { route: "my/loginUserInfo", http: 403, once: true };
  check("403 立即停止", await call("identity"), "forbidden");
  failure = { route: "my/loginUserInfo", http: 429, after: "120", once: true };
  const blockedBefore = sqlite.prepare("SELECT blocked_until FROM cloudmail_connections").get().blocked_until;
  check("429 立即停止", await call("identity"), "upstream_rate");
  check("429 退避", await call("identity"), "unavailable_or_limited");
  check("Retry-After 生效", sqlite.prepare("SELECT blocked_until FROM cloudmail_connections").get().blocked_until > blockedBefore + 100_000);
  sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, max_concurrent=1");
  let release;
  hold = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { entered = resolve; });
  const running = call("identity");
  await waiting;
  check("并发上限", await call("identity"), "unavailable_or_limited");
  release();
  await running;
  hold = null;
  sqlite.exec("UPDATE cloudmail_connections SET max_rate=1");
  check("调用频率上限", await call("identity"), "unavailable_or_limited");
  sqlite.exec("UPDATE cloudmail_connections SET max_rate=120");
  const beforeRedirect = calls.length;
  failure = { route: "my/loginUserInfo", http: 302, once: true };
  check("重定向不当作成功响应", await call("identity"), "upstream_http");
  check("没有第二跳", calls.length, beforeRedirect + 1);
  const unblock = () => sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, failures=0");
  unblock();
  const beforeHop = outbound.length;
  for (const [label, target] of [
    ["拒绝内网目标", "https://127.0.0.1/tenant/api/my/loginUserInfo"],
    ["拒绝明文 HTTP", "http://fixture.example.com/tenant/api/my/loginUserInfo"],
    ["拒绝 userinfo", "https://user:pass@fixture.example.com/tenant/api/my/loginUserInfo"],
    ["拒绝非默认端口", "https://fixture.example.com:8443/tenant/api/my/loginUserInfo"],
    ["拒绝云元数据地址", "https://169.254.169.254/tenant/api/my/loginUserInfo"],
  ]) {
    unblock();
    redirect = target;
    check("重定向逐跳校验" + label, await call("identity"), "network");
  }
  // 每一跳都先被校验：被拒的 5 个跳转只产生 5 次出站（首跳），没有一次打到目标。
  check("被拒的跳转不被请求", outbound.length, beforeHop + 5);
  unblock();
  redirect = "https://fixture.example.com/tenant/api/my/loginUserInfo";
  check("合法的同站重定向被跟随", !!(await call("identity")).data);
  check("重定向后只多出两次出站（首跳 + 一跳）", outbound.length, beforeHop + 7);
  unblock();
  failure = { route: "my/loginUserInfo", http: 503 };
  const beforeServer = calls.length;
  for (let i = 0; i < 3; i++) check("上游 503 不重试 " + i, await call("identity"), "upstream_server");
  check("连续 503 进入冷却", await call("identity"), "unavailable_or_limited");
  check("503 只出站三次", calls.length - beforeServer, 3);
  sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, failures=0");
  failure = { route: "email/send", http: 502, once: true };
  check("写请求不确定结果", await call("send_email", fixtures.send_email), "outcome_unknown");
  failure = null;
  const audit = JSON.stringify(sqlite.prepare("SELECT * FROM cloudmail_audit").all());
  check("审计排除凭据、JWT、正文和收件地址", [PASSWORD, "fixture.jwt", BODY, TO].some((value) => audit.includes(value)), false);
  // 直连路径上的出站防护逐项核对（全部复用 src/agenda/http.ts）。
  for (const invalid of [
    "http://fixture.example.com/api", "https://fixture.example.com:8443/api",
    "https://user:pass@fixture.example.com/api", "https://10.0.0.1/api", "https://169.254.169.254/api",
    "https://127.0.0.1/api", "https://[::1]/api", "https://localhost/api", "https://metadata.google.internal/api",
    "https://metadata.goog/api", "https://instance-data/api", "https://mail.localhost/api",
    "https://mail.internal/api", "https://printer.local/api", "https://2130706433/api", "https://0x7f000001/api",
  ]) {
    assert.throws(() => cloudMailBase(invalid));
    check("拒绝不安全地址 " + invalid, true);
  }
  sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, failures=0");
  const beforeOversize = outbound.length;
  oversize = true;
  check("响应体超过上限被拒", await call("identity"), "invalid_size");
  check("超限读取只出站一次", outbound.length, beforeOversize + 1);
  sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, failures=0");
  const beforeDeclared = outbound.length;
  oversize = "declared";
  check("声明的长度超限直接被拒", await call("identity"), "invalid_size");
  check("声明超限时只出站一次", outbound.length, beforeDeclared + 1);
  sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, failures=0");
  oversize = false;
  const beforeTimeout = calls.length;
  // 出站一直不回应：请求超时必须自己收尾（fetch 收到 abort signal 时按超时模拟）。
  const neverEnding = (_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener("abort", () => reject(new Error("aborted")));
  });
  const timeoutState = async (method, route) => {
    try {
      await cloudMailRequest("https://fixture.example.com/tenant/api", method, route, {}, "fixture.jwt.1", neverEnding);
      return "resolved";
    } catch (error) {
      return error.state;
    }
  };
  check("请求超时按可重放读处理", await timeoutState("GET", "my/loginUserInfo"), "timeout");
  check("写请求超时按结果未知处理", await timeoutState("POST", "email/send"), "outcome_unknown");
  check("超时没有把事件循环拖死", calls.length, beforeTimeout);
  sqlite.exec("UPDATE cloudmail_connections SET blocked_until=0, failures=0");
  // 不配任何出站中继变量也要能跑通一次完整调用（直连口径）。
  check("未配出站中继仍可直连", !!(await call("identity")).data);
  check("出站目标是管理员填的 base", outbound.at(-1).target.origin + outbound.at(-1).target.pathname,
    "https://fixture.example.com/tenant/api/my/loginUserInfo");
  check("出站只带裸 JWT", outbound.at(-1).init.headers.get("authorization"), "fixture.jwt." + login);
  check("出站不带中继头", outbound.at(-1).init.headers.get("x-cloudmail-destination"), null);
  const app = { agentId: "app", oauth: true, permissions: parsePermissions(permission) };
  sqlite.exec("INSERT INTO oauth_apps VALUES ('app','Fixture app')");
  check("OAuth 应用默认无连接访问", (await cloudMailTools(DB, app)).length, 0);
  check("管理员绑定 OAuth 应用及基础 Agent", (await update({ links: [{ app: "app", agent: "agent" }] })).ok);
  check("OAuth 只发现权限交集", (await cloudMailTools(DB, { ...app, permissions: parsePermissions({ external: { read: true } }) })).length, 7);
  sqlite.prepare("UPDATE agents SET permissions=? WHERE id='agent'").run("{}");
  check("OAuth 基础权限撤回立即生效", (await cloudMailTools(DB, app)).length, 0);
  check("OAuth 调用重新查基础授权", (await callCloudMail(env, app, "test_identity", {})).error, "tool_denied");
  sqlite.prepare("UPDATE agents SET permissions=? WHERE id='agent'").run(permission);
  check("禁用连接", (await update({ enabled: false })).ok);
  check("禁用立即拒绝", await call("identity"), "tool_denied");
  check("删除连接", (await admin("DELETE", "/connections/" + id)).ok);
  check("禁用立即隐藏", (await rpc("tools/list", {})).result.tools.some((x) => x.name.startsWith("test_") || x.name === "cloudmail_approval_status"), false);
  console.log(`\n${checks} checks, 0 failures`);
} finally {
  globalThis.fetch = realFetch;
  mock.closeAllConnections();
  mock.close();
}
