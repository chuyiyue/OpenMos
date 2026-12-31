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
const { operations, permissionClasses, permissionClassLabels, permissionClassNames } = await import("../src/cloudmail/template.ts");
const { cloudMailBase, cloudMailRequest } = await import("../src/cloudmail/transport.ts");
const { parsePermissions } = await import("../src/permissions.ts");

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE agents(id TEXT PRIMARY KEY, name TEXT, token_hash TEXT, status TEXT, permissions TEXT, last_seen_at INTEGER, call_count INTEGER);
  CREATE TABLE user_ops(id INTEGER PRIMARY KEY, at INTEGER, actor TEXT, module TEXT, action TEXT, target_id TEXT, target_name TEXT, text TEXT);
`);
sqlite.exec(readFileSync(new URL("../migrations/0084_cloudmail.sql", import.meta.url), "utf8"));
sqlite.exec(readFileSync(new URL("../migrations/0086_cloudmail_created_at.sql", import.meta.url), "utf8"));
sqlite.exec(readFileSync(new URL("../migrations/0095_drop_apps_oauth_server.sql", import.meta.url), "utf8"));
sqlite.exec(readFileSync(new URL("../migrations/0109_cloudmail_excluded_accounts.sql", import.meta.url), "utf8"));
const migration85 = readFileSync(new URL("../migrations/0085_cloudmail_permission_classes.sql", import.meta.url), "utf8");

class Statement {
  constructor(sql, args = []) { this.sql = sql; this.args = args; }
  bind(...args) { return new Statement(this.sql, args); }
  async first() { return sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.args) }; }
  async run() { const meta = sqlite.prepare(this.sql).run(...this.args); return { ...meta, success: true, meta }; }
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
const calls = [];
let login = 0;
let failure;
let hold;
let entered;
let oversize;
let redirect;
let allMailNoBody;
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
  if (failure?.route === route || failure?.route === "*" || (Array.isArray(failure?.route) && failure.route.includes(route))) {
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
    if (allMailNoBody && route === "allEmail/message") {
      const wanted = Number(url.searchParams.get("emailId"));
      result = { emailId: wanted, accountId: 7, text: BODY, content: "<p>" + BODY + "</p>",
        attList: [{ attId: 1, filename: "a.txt", size: 3 }] };
    }
    if (route === "email/list" || route === "allEmail/list") {
      if (allMailNoBody && route === "allEmail/list") {
        // 旧 fork 形态：full=1 也不回正文，且有一封收件邮箱不在管理员账号映射内。
        result = { total: 2, list: [
          { emailId: 42, toEmail: "scope@example.com", userEmail: "scope@example.com", type: 0, subject: "s42" },
          { emailId: 43, toEmail: "ling@fixture.example.com", userEmail: null, type: 0, subject: "s43" },
        ] };
      } else if (allMailNoBody && route === "email/list") {
        result = { total: 1, list: [{ emailId: 42, accountId: 7, text: BODY, content: "<p>" + BODY + "</p>",
          attList: [{ attId: 1, filename: "a.txt", size: 3 }] }] };
      } else {
        result = { total: 1, list: [{ emailId: 42, accountId: 7, text: BODY, toEmail: TO }] };
      }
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
  base: "https://fixture.example.com/tenant/api/", enabled: true, rate: 120, concurrent: 2,
  excludedAccounts: [8], grants: Object.keys(operations).map((operation) => ({ agent: "agent", operation })),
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
  sqlite.exec(`INSERT INTO user_ops(at, actor, module, action, target_name, text) VALUES
    (1, 'fixture', '任务', '添加', 'title', 'detail'),
    (2, 'fixture', '保险库', '查看', 'sensitive name', 'sensitive detail')`);
  const baseline = await rpc("tools/call", { name: "logs_list", arguments: { limit: 1 } }, "other");
  check("Agent 基础日志只返回公开板块元数据", baseline.result?.structuredContent?.entries, [
    { at: 1, module: "任务", action: "添加" },
  ]);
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
  // 地址只填主域名：裸域名、http/https、尾斜杠、带不带 /api 都收，一律落成 https://域名/api
  const baseOf = (connectionId) => sqlite.prepare("SELECT base FROM cloudmail_connections WHERE id=?").get(connectionId)?.base;
  for (const [label, input, expected] of [
    ["裸域名", "mail.outtw.com", "https://mail.outtw.com/api"],
    ["带 https", "https://mail.outtw.com", "https://mail.outtw.com/api"],
    ["带 http", "http://mail.outtw.com", "https://mail.outtw.com/api"],
    ["带尾斜杠", "mail.outtw.com/", "https://mail.outtw.com/api"],
    ["带 /api", "mail.outtw.com/api", "https://mail.outtw.com/api"],
    ["带 /api/", "https://mail.outtw.com/api/", "https://mail.outtw.com/api"],
    ["大写域名", "HTTPS://Mail.Outtw.com/API/", "https://mail.outtw.com/api"],
    ["首尾空格", "  https://mail.outtw.com/  ", "https://mail.outtw.com/api"],
    ["反代子路径", "https://panel.example.com/cloudmail", "https://panel.example.com/cloudmail/api"],
    ["子路径带 api", "panel.example.com/cloudmail/api/", "https://panel.example.com/cloudmail/api"],
    ["默认端口", "https://mail.outtw.com:443", "https://mail.outtw.com/api"],
  ]) {
    const made = await admin("POST", "", { ...config, alias: undefined, name: "地址形态 " + label, base: input });
    check("地址形态可保存：" + label, made.ok);
    check("地址规范化：" + label, baseOf(made.id), expected);
    await admin("DELETE", "/connections/" + made.id);
  }
  check("地址规范化幂等", cloudMailBase(cloudMailBase("mail.outtw.com")), "https://mail.outtw.com/api");
  for (const bad of ["", "   ", "mail.outtw.com/../admin", "mail.outtw.com?a=1", "mail.outtw.com#x",
    "not-a-domain", "ftp://mail.outtw.com", "http://127.0.0.1", "https://10.0.0.1"]) {
    assert.throws(() => cloudMailBase(bad), undefined, bad);
    check("拒绝非法地址 " + (bad || "空"), true);
  }
  check("非法地址保存被拒", (await admin("POST", "", { ...config, alias: undefined, name: "坏地址", base: "mail.outtw.com/../x" })).ok, false);
  // 编辑地址只改写法不改域名时不需要重填密码
  const editBaseId = (await admin("POST", "", { ...config, alias: undefined, name: "编辑地址", base: "mail.editz.example.com/api" })).id;
  const editVersion = () => sqlite.prepare("SELECT version FROM cloudmail_connections WHERE id=?").get(editBaseId).version;
  check("编辑地址换写法保存成功", (await admin("PUT", "/connections/" + editBaseId,
    { ...config, alias: undefined, name: "编辑地址", base: "https://mail.editz.example.com/", password: "", version: editVersion() })).ok);
  check("编辑地址落成规范值", baseOf(editBaseId), "https://mail.editz.example.com/api");
  check("编辑改域名要重填密码", (await admin("PUT", "/connections/" + editBaseId,
    { ...config, alias: undefined, name: "编辑地址", base: "other.editz.example.com", password: "", version: editVersion() })).ok, false);
  await admin("DELETE", "/connections/" + editBaseId);
  // ---- 四分类授权（追加二）：17 个操作恰好各归一类，服务端展开成逐操作授权 ----
  const allOps = Object.keys(operations);
  const classified = permissionClassNames.flatMap((name) => permissionClasses[name].operations);
  check("四分类恰好覆盖 17 个操作", [classified.length, new Set(classified).size, allOps.length], [17, 17, 17]);
  check("四分类不丢不重", allOps.slice().sort(), classified.slice().sort());
  check("分类顺序与契约一致", permissionClassNames, ["read_account", "read_admin_mail", "edit_user", "edit_admin"]);
  check("只读账号邮箱三个操作", permissionClasses.read_account.operations, ["identity", "list_accounts", "list_email"]);
  check("只读管理员全部邮件是正文类", [permissionClasses.read_admin_mail.operations, permissionClasses.read_admin_mail.body], [["list_all_email"], true]);
  check("编辑普通用户三个操作", permissionClasses.edit_user.operations, ["send_email", "delete_email", "delete_account"]);
  check("编辑-管理员权限十个操作", permissionClasses.edit_admin.operations.length, 10);
  // 分类名与说明由服务端下发，面板不再各写一份
  check("每个分类都有面板文案", permissionClassNames.every((name) => permissionClassLabels[name].name && permissionClassLabels[name].hint.length > 8));
  check("分类名按简报口径", permissionClassNames.map((name) => permissionClassLabels[name].name),
    ["只读账号邮箱", "只读管理员全部邮件", "编辑普通用户", "编辑-管理员权限"]);
  // 直接用 DatabaseSync 取：本脚本的 DB 适配层把 all() 包成了 {results}，
  // 断言里的位置参数也省掉了绑定这一层
  const opsOf = (connectionId, agent = "agent") => sqlite.prepare(
    "SELECT operation FROM cloudmail_grants WHERE connection_id=? AND agent_id=? ORDER BY operation").all(connectionId, agent)
    .map((row) => row.operation);
  // 按分类授权：只提交分类名，落库时展开成逐操作（正文跟随只读类）
  const byClass = await admin("POST", "", { ...config, alias: undefined, name: "分类授权",
    grants: [{ agent: "agent", operation: "read_account" }] });
  check("按分类保存成功", byClass.ok);
  check("只读类展开成三个操作并带上正文授权", opsOf(byClass.id),
    ["identity", "list_accounts", "list_email", "list_email:full"]);
  check("只读类不会拼出不存在的 identity:full", opsOf(byClass.id).includes("identity:full"), false);
  // 删掉其它连接的授权，只留这一条，工具名就只来自它
  const readOnlyTools = (await (async () => {
    sqlite.prepare("DELETE FROM cloudmail_grants WHERE connection_id<>?").run(byClass.id);
    return rpc("tools/list", {});
  })()).result.tools.map((tool) => tool.name).filter((name) => name.endsWith("_identity") ||
    name.endsWith("_list_accounts") || name.endsWith("_list_email"));
  const byClassAlias = sqlite.prepare("SELECT alias FROM cloudmail_connections WHERE id=?").get(byClass.id).alias;
  check("只读类只给三个工具", readOnlyTools,
    ["_identity", "_list_accounts", "_list_email"].map((suffix) => byClassAlias + suffix));
  const saveClass = async (name, operation) => {
    const saved = await admin("POST", "", { ...config, alias: undefined, name,
      base: "https://fixture.example.com/api", grants: [{ agent: "agent", operation }] });
    check("按分类保存：" + name, saved.ok);
    return saved.id;
  };
  // 迁移口径：旧的整类逐操作授权，经面板按分类再保存一次，落到同样的操作集（不多不少），
  // 正文也还在——「按分类保存」与「旧数据原样」两条路最终授权等价。
  const legacySame = await admin("POST", "", { ...config, alias: undefined, name: "旧整类",
    base: "https://fixture.example.com/api",
    grants: ["identity", "list_accounts", "list_email", "list_email:full"]
      .map((operation) => ({ agent: "agent", operation })) });
  check("旧整类逐操作授权保存成功", legacySame.ok);
  const legacyOps = opsOf(legacySame.id);
  const readClassSaved = await admin("POST", "", { ...config, alias: undefined, name: "新整类",
    base: "https://fixture.example.com/api", grants: [{ agent: "agent", operation: "read_account" }] });
  check("旧整类与按分类保存的授权等价", [legacyOps, opsOf(readClassSaved.id)],
    [["identity", "list_accounts", "list_email", "list_email:full"],
      ["identity", "list_accounts", "list_email", "list_email:full"]]);
  await admin("DELETE", "/connections/" + legacySame.id);
  await admin("DELETE", "/connections/" + readClassSaved.id);
  check("旧整类里单独的正文授权保存后不丢",
    opsOf((await admin("POST", "", { ...config, alias: undefined, name: "旧正文",
      base: "https://fixture.example.com/api",
      grants: [{ agent: "agent", operation: "list_email:full" }] })).id), ["list_email:full"]);
  const adminMailId = await saveClass("全站只读", "read_admin_mail");
  check("管理员全站只读含正文", opsOf(adminMailId), ["list_all_email", "list_all_email:full"]);
  const editUserId = await saveClass("普通用户编辑", "edit_user");
  check("编辑普通用户类展开成三个操作", opsOf(editUserId), ["delete_account", "delete_email", "send_email"]);
  const editAdminId = await saveClass("管理员编辑", "edit_admin");
  check("管理员编辑类展开成十个操作", opsOf(editAdminId).length, 10);
  check("管理员编辑类不含正文", opsOf(editAdminId).includes("list_all_email:full"), false);
  // 正文跟随只读类：执行层仍然按 list_email:full 判，面板不再单独摆这一行。
  // 工具名按「别名_操作」解析，先只留这一条连接上对应的授权，再去掉正文那条看反应。
  sqlite.prepare("DELETE FROM cloudmail_grants WHERE NOT (connection_id=? AND (operation='identity' OR operation='list_accounts' OR operation='list_email'))")
    .run(byClass.id);
  check("只读类三个工具都在", (await rpc("tools/list", {})).result.tools
    .filter((tool) => tool.name.startsWith(byClassAlias + "_")).map((tool) => tool.name),
    ["_identity", "_list_accounts", "_list_email"].map((suffix) => byClassAlias + suffix));
  sqlite.prepare("DELETE FROM cloudmail_grants WHERE connection_id=? AND operation='list_email:full'").run(byClass.id);
  // 直接用别名发一次，看执行层对这条工具的实际答复（call() 走的是固定前缀的旧别名）
  check("去掉正文授权后读正文被拒", (await rpc("tools/call", { name: byClassAlias + "_list_email", arguments: { accountId: 7, full: 1 } }))
    .result.content?.[0]?.text, "body_denied");
  sqlite.prepare("INSERT INTO cloudmail_grants VALUES (?,?,?)").run(byClass.id, "agent", "list_email:full");
  check("补回正文授权后能读正文", (await rpc("tools/call", { name: byClassAlias + "_list_email", arguments: { accountId: 7, full: 1 } }))
    .result.structuredContent.data.list.length, 1);
  // 界面保存 -> 落库 -> 读正文，一条链路断言：面板勾的是分类名（public/mcp-skills-cloudmail.js
  // 的 classGrants 只提交 { agent, operation: 分类名 }，不发正文行），正文只能由「只读账号
  // 邮箱」这一类的展开带出来。这里按面板的真实提交体走一遍，不手工补 :full。
  const fromPanel = await admin("POST", "", { ...config, alias: undefined, name: "界面勾只读",
    grants: [{ agent: "agent", operation: "read_account" }] });
  check("界面只提交分类名也能保存", fromPanel.ok);
  check("界面勾只读账号邮箱后正文授权落库", opsOf(fromPanel.id), ["identity", "list_accounts", "list_email", "list_email:full"]);
  // 只留这一条连接的授权：工具名与执行层答复都只反映面板勾的这一类
  sqlite.prepare("DELETE FROM cloudmail_grants WHERE connection_id<>?").run(fromPanel.id);
  const panelAlias = sqlite.prepare("SELECT alias FROM cloudmail_connections WHERE id=?").get(fromPanel.id).alias;
  const panelBody = await rpc("tools/call", { name: panelAlias + "_list_email", arguments: { accountId: 7, full: 1 } });
  check("界面勾完 full=1 真的返回正文", panelBody.result.structuredContent.data.list[0].text, BODY);
  const panelPlain = await rpc("tools/call", { name: panelAlias + "_list_email", arguments: { accountId: 7 } });
  check("同一连接 full=0 只给摘要", JSON.stringify(panelPlain.result.structuredContent).includes(BODY), false);
  // 分类只对提交它的 Agent 生效：另一个 Agent 不进这一格，也就没有工具
  const panelView = (await admin()).grantsByClass.find((item) => item.connection_id === fromPanel.id).cells;
  check("分类授权只落给提交的 Agent", [panelView.agent.read_account, Object.keys(panelView)], [true, ["agent"]]);
  await admin("DELETE", "/connections/" + fromPanel.id);
  await admin("DELETE", "/connections/" + byClass.id);
  await admin("DELETE", "/connections/" + adminMailId);
  await admin("DELETE", "/connections/" + editUserId);
  await admin("DELETE", "/connections/" + editAdminId);
  check("未知分类被拒", (await admin("POST", "", { ...config, alias: undefined, name: "坏分类",
    grants: [{ agent: "agent", operation: "read_everything" }] })).ok, false);
  check("分类名不能混进正文后缀", (await admin("POST", "", { ...config, alias: undefined, name: "坏后缀",
    grants: [{ agent: "agent", operation: "read_account:full" }] })).ok, false);
  // 旧逐操作授权照旧收：正文那条只要在正文授权表里就原样留着，不丢也不扩
  const legacyGrant = await admin("POST", "", { ...config, alias: undefined, name: "旧逐操作",
    grants: [{ agent: "agent", operation: "list_email" }, { agent: "agent", operation: "list_email:full" }] });
  check("旧逐操作原样保留，不多加别的操作", opsOf(legacyGrant.id), ["list_email", "list_email:full"]);
  const legacyBody = await admin("POST", "", { ...config, alias: undefined, name: "旧全站正文",
    grants: [{ agent: "agent", operation: "list_all_email:full" }] });
  check("旧全站正文授权原样保留", opsOf(legacyBody.id), ["list_all_email:full"]);
  await admin("DELETE", "/connections/" + legacyBody.id);
  await admin("DELETE", "/connections/" + legacyGrant.id);
  const legacyPlain = await admin("POST", "", { ...config, alias: undefined, name: "旧逐操作无正文",
    grants: [{ agent: "agent", operation: "list_email" }] });
  check("旧逐操作不会顺带扩出正文", opsOf(legacyPlain.id), ["list_email"]);
  const panel = await admin();
  check("面板拿到四个分类", panel.permissionClasses.map((item) => item.key), permissionClassNames);
  check("面板分类带展开结果", panel.permissionClasses[1].expanded, ["list_all_email", "list_all_email:full"]);
  check("面板分类带名称与说明", panel.permissionClasses.map((item) => [item.name, typeof item.hint, item.hint.length > 8]),
    permissionClassNames.map((name) => [permissionClassLabels[name].name, "string", true]));
  check("面板分类带管理员标记", panel.permissionClasses.map((item) => item.admin), [false, true, false, true]);
  check("部分授权不算整类勾上", panel.grantsByClass.find((item) => item.connection_id === legacyPlain.id).cells.agent.read_account, false);
  const fullRead = await admin("PUT", "/connections/" + legacyPlain.id, {
    ...config, alias: undefined, name: "旧逐操作无正文", password: "",
    grants: [{ agent: "agent", operation: "list_email" }, { agent: "agent", operation: "identity" },
      { agent: "agent", operation: "list_accounts" }],
    version: sqlite.prepare("SELECT version FROM cloudmail_connections WHERE id=?").get(legacyPlain.id).version,
  });
  // 补齐三条操作、但没补正文授权：只读类要连正文一起齐才算整类勾上，
  // 所以这里仍是未勾——不把「没正文」画成「有正文」。
  check("补齐三条操作但缺正文，仍不算整类勾上", fullRead.ok && (await admin()).grantsByClass
    .find((item) => item.connection_id === legacyPlain.id).cells.agent.read_account, false);
  const fullBody = await admin("PUT", "/connections/" + legacyPlain.id, {
    ...config, alias: undefined, name: "旧逐操作无正文", password: "",
    grants: ["identity", "list_accounts", "list_email", "list_email:full"].map((operation) => ({ agent: "agent", operation })),
    version: sqlite.prepare("SELECT version FROM cloudmail_connections WHERE id=?").get(legacyPlain.id).version,
  });
  check("补齐正文授权后整类勾上", fullBody.ok && (await admin()).grantsByClass
    .find((item) => item.connection_id === legacyPlain.id).cells.agent.read_account, true);
  // ---- 迁移：旧库的地址与授权迁移后不丢、不扩 ----
  const legacyDb = new DatabaseSync(":memory:");
  legacyDb.exec("CREATE TABLE agents(id TEXT PRIMARY KEY, name TEXT);");
  legacyDb.prepare("INSERT INTO agents VALUES (?,?)").run("agent", "agent");
  legacyDb.exec(readFileSync(new URL("../migrations/0084_cloudmail.sql", import.meta.url), "utf8"));
  const legacyInsert = legacyDb.prepare(`INSERT INTO cloudmail_connections
    (id,alias,name,base,email,credential_enc,accounts,edit_token) VALUES (?,?,?,?,'old@example.com','enc1:x','[7]','t')`);
  for (const [id, base] of [
    ["old-api", "https://mail.old.example.com/api"],
    ["old-http", "http://mail.old.example.com"],
    ["old-slash", "https://mail.old.example.com/api/"],
    ["old-path", "https://panel.old.example.com/cloudmail/api"],
  ]) legacyInsert.run(id, id, id, base);
  const grantInsert = legacyDb.prepare("INSERT INTO cloudmail_grants VALUES (?,?,?)");
  for (const operation of ["identity", "list_accounts", "list_email"]) grantInsert.run("old-api", "agent", operation);
  grantInsert.run("old-http", "agent", "list_email");
  grantInsert.run("old-slash", "agent", "list_email:full");
  grantInsert.run("old-path", "agent", "send_email");
  const beforeGrants = legacyDb.prepare("SELECT * FROM cloudmail_grants ORDER BY connection_id, operation").all();
  legacyDb.exec(migration85);
  const afterGrants = legacyDb.prepare("SELECT * FROM cloudmail_grants ORDER BY connection_id, operation").all();
  check("迁移不动任何授权", JSON.parse(JSON.stringify(afterGrants)), JSON.parse(JSON.stringify(beforeGrants)));
  check("迁移后授权条数不变", afterGrants.length, beforeGrants.length);
  check("迁移补成规范地址", Object.fromEntries(legacyDb.prepare("SELECT id, base FROM cloudmail_connections").all()
    .map((row) => [row.id, row.base])), {
    "old-api": "https://mail.old.example.com/api",
    "old-http": "https://mail.old.example.com/api",
    "old-slash": "https://mail.old.example.com/api",
    "old-path": "https://panel.old.example.com/cloudmail/api",
  });
  const migrated = legacyDb.prepare("SELECT base FROM cloudmail_connections").all().map((row) => row.base);
  check("迁移后地址已规范（再规范化不变）", migrated.map((base) => cloudMailBase(base)), migrated);
  // 迁移后按分类归并：整类齐的显示勾上，只有一条的不勾上（不扩权）
  const legacyClasses = (id) => permissionClassNames.map((name) => [name, permissionClasses[name].operations
    .every((operation) => afterGrants.some((row) => row.connection_id === id && row.operation === operation))]);
  check("迁移后整类授权仍整类勾上", legacyClasses("old-api"), [["read_account", true],
    ["read_admin_mail", false], ["edit_user", false], ["edit_admin", false]]);
  check("迁移后部分授权不扩成整类", legacyClasses("old-http"), [["read_account", false],
    ["read_admin_mail", false], ["edit_user", false], ["edit_admin", false]]);
  check("迁移后单独正文授权保留但不算整类", legacyClasses("old-slash")[1], ["read_admin_mail", false]);
  legacyDb.close();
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
  // OAuth 线后未授权 tools/list 直接 401 挑战（HTTP 层断言在
  // mcp-oauth-vectors），这里只验不回工具列表、不泄露动态工具。
  const unauthList = await rpc("tools/list", {}, null);
  check("无 Bearer 不泄露动态工具", unauthList.result?.tools?.some((x) => x.name.startsWith("test_")) ?? false, false);
  check("无 Bearer tools/list 回鉴权错误", typeof unauthList.error?.message, "string");
  check("逐操作授权发现", (await rpc("tools/list", {})).result.tools.filter((x) => x.name.startsWith("test_")).length, 17);
  check("未授权发现", (await rpc("tools/list", {}, "other")).result.tools.some((x) => x.name.startsWith("test_")), false);
  check("未授权直调", await call("identity", {}, "other"), "tool_denied");
  check("无 external 授权不扩权", await call("identity", {}, "noexternal"), "tool_denied");
  check("排除邮箱拒绝", await call("list_email", { accountId: 8 }), "mailbox_denied");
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
  const historicalApproval = crypto.randomUUID();
  sqlite.prepare(`INSERT INTO cloudmail_approvals
    (id, connection_id, agent_id, operation, version, digest, state, expires)
    VALUES (?, ?, 'agent', 'send_email', 1, 'fixture', 'pending', 0)`).run(historicalApproval, id);
  sqlite.prepare(`INSERT INTO cloudmail_audit
    (id, connection_id, actor, operation, approval_id, started, state)
    VALUES (?, ?, 'agent', 'send_email', ?, ?, 'pending')`).run(crypto.randomUUID(), id, historicalApproval, Date.now() + 10000);
  sqlite.prepare("INSERT INTO cloudmail_addresses VALUES (?, 7, 'fixture@example.com')").run(id);
  const retained = {
    cloudmail_connections: "id,alias,name,base,email,credential_enc,accounts,enabled,max_rate,max_concurrent,version,edit_token,failures,blocked_until,created_at",
    cloudmail_grants: "*",
    cloudmail_mail_scope: "*",
    cloudmail_audit: "id,connection_id,actor,operation,started,elapsed,state,count,lease_until",
  };
  const snapshot = () => Object.fromEntries(Object.entries(retained).map(([table, columns]) =>
    [table, sqlite.prepare(`SELECT ${columns} FROM ${table} ORDER BY rowid`).all()]));
  const beforeMigration = snapshot();
  sqlite.exec(readFileSync(new URL("../migrations/0087_cloudmail_remove_legacy.sql", import.meta.url), "utf8"));
  for (const [table, rows] of Object.entries(snapshot())) {
    check("迁移保留行与数据 " + table, rows, beforeMigration[table]);
  }
  check("旧审批与地址表已删除", sqlite.prepare("SELECT name FROM sqlite_schema WHERE name IN ('cloudmail_approvals', 'cloudmail_addresses')").all(), []);
  check("旧审批字段已删除", [
    sqlite.prepare("PRAGMA table_info(cloudmail_connections)").all().some((column) => column.name === "approval"),
    sqlite.prepare("PRAGMA table_info(cloudmail_audit)").all().some((column) => column.name === "approval_id"),
  ], [false, false]);
  check("更新连接并重置会话", (await update({})).ok);
  failure = { route: "login", once: true };
  check("登录业务失败脱敏", await call("identity"), "upstream_business");
  const adminStart = calls.length;
  check("管理员连接测试成功", (await admin("POST", "/connections/" + id + "/test")).ok);
  check("管理员测试只发一条身份请求", calls.slice(adminStart).filter((entry) => entry.route === "my/loginUserInfo").length, 1);
  check("管理员邮箱选择可看到范围外的候选", (await admin("POST", "/connections/" + id + "/addresses", {})).data.length, 2);
  const tools = (await rpc("tools/list", {})).result.tools;
  sqlite.prepare("UPDATE agents SET permissions=? WHERE id='other'").run(JSON.stringify({
    vault: { read: true, write: true },
  }));
  const withVault = (await rpc("tools/list", {}, "other")).result.tools.map((tool) => tool.name);
  check("保险库条目与网关仍可通过 MCP 发现", ["vault_get_entry", "vault_get_gateway"].every((name) => withVault.includes(name)));
  check("保险库邮箱工具已从 MCP 消失", withVault.some((name) => /^vault_.*_emails?$/.test(name)), false);
  check("工具列表无审批状态工具", tools.some((tool) => tool.name === "cloudmail_approval_status"), false);
  check("CloudMail schema 无审批参数", tools.filter((tool) => tool.name.startsWith("test_"))
    .every((tool) => !Object.hasOwn(tool.inputSchema.properties, "approval_id")));
  const start = calls.length;
  const auditCount = () => sqlite.prepare("SELECT count(*) AS n FROM cloudmail_audit WHERE connection_id=? AND operation='send_email' AND actor='agent' AND state='ok'").get(id).n;
  const audited = auditCount();
  check("授权写操作直接执行", await call("send_email", fixtures.send_email), { data: null });
  check("直接执行只发一个写请求", calls.slice(start).map((entry) => entry.route), ["email/send"]);
  check("直接执行写入审计", auditCount(), audited + 1);
  check("拒绝旧审批参数", await call("send_email", { ...fixtures.send_email, approval_id: crypto.randomUUID() }), "invalid_arguments");
  const settings = await admin("POST", "/connections/" + id + "/credential");
  check("管理员设置读取完整凭据", settings.value, PASSWORD);
  check("连接列表不返回凭据", JSON.stringify(await admin()).includes(PASSWORD), false);
  const connection = (await admin()).connections.find((item) => item.id === id);
  check("创建时间来自连接记录", connection.created_at > 0);
  check("最后活动来自审计", connection.last_activity_at,
    sqlite.prepare("SELECT max(started) AS started FROM cloudmail_audit WHERE connection_id=? AND state<>'pending'").get(id).started);
  check("管理面板不返回审批队列", Object.hasOwn(await admin(), "approvals"), false);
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
  // http:// 不再算不安全：它只是写法，规范化成 https 后照样过同一套主机校验。
  check("http 前缀规范化成 https", cloudMailBase("http://fixture.example.com/api"), "https://fixture.example.com/api");
  for (const invalid of [
    "https://fixture.example.com:8443/api",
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
  check("未知 Agent 无连接访问", (await cloudMailTools(DB, { agentId: "unknown", permissions: parsePermissions(permission) })).length, 0);
  // list_all_email full=1 上游无正文时内部补齐：account/list 建映射（不外泄），
  // email/list 按邮箱+类型取正文合并；映射外邮箱保留原项，不猜 accountId。
  sqlite.exec("UPDATE cloudmail_connections SET max_rate=1000");
  sqlite.prepare("INSERT INTO cloudmail_grants VALUES (?,?,?)").run(id, "agent", "list_all_email:full");
  allMailNoBody = true;
  const fillStart = calls.length;
  const filledAll = await call("list_all_email", { size: 5, full: 1 });
  const filledList = filledAll.data.list;
  check("list_all 无正文时补齐 text/content/attList/accountId",
    [filledList[0].text, filledList[0].content, filledList[0].accountId, filledList[0].attList.length],
    [BODY, "<p>" + BODY + "</p>", 7, 1]);
  check("映射外邮箱经详情接口同样补齐", filledList[1].text, BODY);
  check("补齐出站顺序有界", calls.slice(fillStart).map((entry) => entry.route),
    ["allEmail/list", "allEmail/message", "allEmail/message"]);
  check("详情补齐逐封带 emailId",
    calls.slice(fillStart + 1).map((entry) => entry.url.searchParams.get("emailId")), ["42", "43"]);
  // 详情接口不可用时退到 account/list 映射 + email/list 分组补齐；
  // 映射外邮箱这条路补不到，保留原项不猜 accountId。
  failure = { route: "allEmail/message" };
  const mappedStart = calls.length;
  const mappedAll = await call("list_all_email", { size: 5, full: 1 });
  failure = null;
  check("详情不可用时映射路补齐", mappedAll.data.list[0].text, BODY);
  check("映射路映射外邮箱保留原项无正文",
    ["text" in mappedAll.data.list[1], mappedAll.data.list[1].subject], [false, "s43"]);
  check("映射路出站顺序", calls.slice(mappedStart).map((entry) => entry.route),
    ["allEmail/list", "allEmail/message", "allEmail/message", "account/list", "email/list"]);
  const fillQuery = calls.at(-1).url.searchParams;
  check("补齐 email/list 参数", ["accountId", "type", "full", "allReceive", "size", "emailId", "timeSort"]
    .map((key) => fillQuery.get(key)), ["7", "0", "1", "0", "1", "43", "0"]);
  const plainStart = calls.length;
  const plainAll = await call("list_all_email", { size: 5 });
  check("无 full 不触发补齐", calls.slice(plainStart).map((entry) => entry.route), ["allEmail/list"]);
  check("无 full 仍无正文", JSON.stringify(plainAll).includes(BODY), false);
  failure = { route: ["allEmail/message", "account/list", "email/list"] };
  const unfilled = await call("list_all_email", { size: 5, full: 1 });
  failure = null;
  check("补不到保留原项不拖垮整表",
    [unfilled.data.list.length, "text" in unfilled.data.list[0], unfilled.data.list[0].subject],
    [2, false, "s42"]);
  allMailNoBody = false;
  const upstreamStart = calls.length;
  const upstreamAll = await call("list_all_email", { size: 5, full: 1 });
  check("上游已回正文不触发补齐", calls.slice(upstreamStart).map((entry) => entry.route), ["allEmail/list"]);
  check("上游正文原样返回", upstreamAll.data.list[0].text, BODY);
  sqlite.prepare("DELETE FROM cloudmail_grants WHERE connection_id=? AND operation='list_all_email:full'").run(id);
  check("禁用连接", (await update({ enabled: false })).ok);
  check("禁用立即拒绝", await call("identity"), "tool_denied");
  check("删除连接", (await admin("DELETE", "/connections/" + id)).ok);
  check("禁用立即隐藏", (await rpc("tools/list", {})).result.tools.some((x) => x.name.startsWith("test_")), false);
  console.log(`\n${checks} checks, 0 failures`);
} finally {
  globalThis.fetch = realFetch;
  mock.closeAllConnections();
  mock.close();
}
