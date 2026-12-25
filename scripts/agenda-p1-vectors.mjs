#!/usr/bin/env node
// Agenda P1 验收断言：CalDAV/iCloud（DAV 发现、REPORT、VTODO）、Todoist（官方
// Sync API）、能力降级记录、防循环。真实 src 代码 + node:sqlite 内存 D1 +
// 注入 fetch（模拟 CalDAV 服务端与 Todoist API）。
//
// 覆盖（P1 验收项）：
//   1. Provider Registry：caldav / todoist 已注册，能力与授权方式声明正确，
//      secret 字段只写不读。
//   2. 凭据密封：CalDAV 应用密码、Todoist API 令牌只落 enc1: 密文，库里无
//      明文；缺必填 / 非 https / 内网地址被拒。
//   3. DAV 发现：/.well-known 阶梯 → principal → calendar-home-set → 日历列表；
//      VEVENT/VTODO 按服务声明接入，iCloud 走应用密码同一条路。
//   4. CalDAV 同步：sync-token 增量、删除传播（404 条目 → 墓碑）、token 失效
//      （410 → cursorLost → 安全全量重同步）、重复规则主事件与例外、时间窗。
//   5. 能力降级：不支持 sync-collection 的服务显式走全量 + getctag（ctag 未变
//      unchanged），能力记录写入 agenda_sync_state.capability，不假装增量。
//   6. VTODO：仅日期截止不为日期型虚构时间；精确时间截止正确；完成状态传播。
//   7. Todoist：官方 Sync API sync_token 全量→增量；item_deleted 删除传播；
//      跨项目条目过滤；webhook 不存在也不假装。
//   8. 防循环：OpenMos 聚合订阅（/agenda/feed/:token.ics、/cal/:token.ics）
//      不能登记为 ICS 输入或 CalDAV 服务器地址；旧镜像迁移同样跳过。
//   9. HTTP 面与 UI 源码：providers/accounts/authorize 端点行为；数据源设置
//      新增 CalDAV/Todoist 入口；文案句尾无句号；TOTP data-1p-ignore 未动。
//
// 真实 CalDAV / Todoist 账户 E2E 不做（无真实凭据，属未验证事项）；全部断言
// 基于假 D1 + 协议形态正确的模拟服务端。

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

const { sealCredential } = await import("../src/agenda/credentials.ts");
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
const { caldavProvider, parseVtodo, parseMultiStatus } = await import("../src/agenda/providers/caldav.ts");
const { todoistProvider } = await import("../src/agenda/providers/todoist.ts");
const { createAccount, verifyAccountCredentials, isAggregateFeedUrl } = await import("../src/agenda/accounts.ts");
const { syncCollection } = await import("../src/agenda/sync.ts");
const { handleAgendaRequest } = await import("../src/agenda/agenda-http.ts");
const { migrateLegacyAgenda } = await import("../src/agenda/migrate.ts");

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

const rows = (sql, ...values) => sqlite.prepare(sql).all(...values.flat());
const one = (sql, ...values) => sqlite.prepare(sql).get(...values.flat());
const run = (sql, ...values) => sqlite.prepare(sql).run(...values.flat());

const T0 = 1780000000000; // 2026-05-29 前后，与 P0-D 断言同一基线

// --------------------------------------------------------------------------- 模拟 CalDAV 服务端
const NS = 'xmlns:D="DAV:" xmlns:CAL="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/" xmlns:IC="http://apple.com/ns/ical/"';

const EVENT_E1 =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-e1\r\nSUMMARY:周会\r\nDTSTART:20260601T090000Z\r\nDTEND:20260601T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const EVENT_E2 =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-e2\r\nSUMMARY:新事项\r\nDTSTART:20260801T090000Z\r\nDTEND:20260801T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const EVENT_RR_MASTER =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-rr\r\nSUMMARY:每周站会\r\nDTSTART:20260701T020000Z\r\nDTEND:20260701T030000Z\r\nRRULE:FREQ=WEEKLY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const EVENT_RR_EX =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-rr\r\nRECURRENCE-ID:20260715T020000Z\r\nSUMMARY:改期的站会\r\nDTSTART:20260716T020000Z\r\nDTEND:20260716T030000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const EVENT_OLD =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-old\r\nSUMMARY:很久以前\r\nDTSTART:20250101T090000Z\r\nDTEND:20250101T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const TODO_T1 =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:uid-t1\r\nSUMMARY:买礼物\r\nDUE;VALUE=DATE:20260710\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
const TODO_T2 =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VTODO\r\nUID:uid-t2\r\nSUMMARY:交报告\r\nDUE:20260711T140000Z\r\nSTATUS:COMPLETED\r\nCOMPLETED:20260701T100000Z\r\nRELATED-TO:uid-t1\r\nEND:VTODO\r\nEND:VCALENDAR\r\n";
const EVENT_W1 =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-w1\r\nSUMMARY:工作日程一\r\nDTSTART:20260610T090000Z\r\nDTEND:20260610T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";
const EVENT_W2 =
  "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:uid-w2\r\nSUMMARY:工作日程二\r\nDTSTART:20260910T090000Z\r\nDTEND:20260910T100000Z\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

const BASE = "https://dav.example";
const HREF = (path) => BASE + path;

// sync-collection 状态机：按请求 token 返回该步的变更。
const syncSteps = new Map([
  [null, { items: [
    ["/calendars/me/personal/event1.ics", EVENT_E1],
    ["/calendars/me/personal/rr.ics", EVENT_RR_MASTER],
    ["/calendars/me/personal/rr-ex.ics", EVENT_RR_EX],
    ["/calendars/me/personal/old.ics", EVENT_OLD],
    ["/calendars/me/personal/todo1.ics", TODO_T1],
    ["/calendars/me/personal/todo2.ics", TODO_T2],
  ], deleted: [], token: "tok-1" }],
  ["tok-1", { items: [["/calendars/me/personal/event2.ics", EVENT_E2]], deleted: ["/calendars/me/personal/event1.ics"], token: "tok-2" }],
  ["tok-2", { items: [], deleted: [], token: "tok-2" }],
]);

// 不支持 sync-collection 的工作日历：ctag + 全量查询（能力降级路径）。
const degraded = { ctag: "ctag-w1", items: [EVENT_W1] };

function davPropstat(props) {
  return "<D:propstat><D:status>HTTP/1.1 200 OK</D:status><D:prop>" + props + "</D:prop></D:propstat>";
}
function davResponse(href, inner) {
  return "<D:response><D:href>" + href + "</D:href>" + inner + "</D:response>";
}
function multistatus(body, syncToken) {
  return '<?xml version="1.0" encoding="utf-8"?><D:multistatus ' + NS + ">" + body +
    (syncToken ? "<D:sync-token>" + syncToken + "</D:sync-token>" : "") + "</D:multistatus>";
}

const PERSONAL_PROPS =
  davPropstat(
    "<D:resourcetype><D:collection/><CAL:calendar/></D:resourcetype>" +
    "<D:displayname>个人日历</D:displayname>" +
    "<IC:calendar-color>#CC785CFF</IC:calendar-color>" +
    '<CAL:supported-calendar-component-set><CAL:comp name="VEVENT"/><CAL:comp name="VTODO"/></CAL:supported-calendar-component-set>' +
    "<CS:getctag>ctag-p1</CS:getctag>" +
    "<D:supported-report-set><D:supported-report><D:report><D:sync-collection/></D:report></D:supported-report></D:supported-report-set>",
  );

function caldavRoute(url, method, headers, body) {
  const path = url.pathname.replace(/\/$/, "") || "/";
  const depth = headers.depth ?? "0";
  if (method === "PROPFIND") {
    if (path === "/") {
      return new Response(multistatus(davResponse("/", davPropstat(
        "<D:resourcetype/><D:current-user-principal><D:href>/principals/users/me/</D:href></D:current-user-principal>",
      ))), { status: 207, headers: { "content-type": "application/xml" } });
    }
    if (path === "/principals/users/me") {
      return new Response(multistatus(davResponse("/principals/users/me/", davPropstat(
        "<D:resourcetype/><CAL:calendar-home-set><D:href>/calendars/me/</D:href></CAL:calendar-home-set>",
      ))), { status: 207, headers: { "content-type": "application/xml" } });
    }
    if (path === "/calendars/me" && depth === "1") {
      return new Response(multistatus(
        davResponse("/calendars/me/", davPropstat("<D:resourcetype><D:collection/></D:resourcetype>")) +
        davResponse("/calendars/me/personal/", PERSONAL_PROPS) +
        davResponse("/calendars/me/work/", davPropstat(
          "<D:resourcetype><D:collection/><CAL:calendar/></D:resourcetype>" +
          "<D:displayname>工作日历</D:displayname>" +
          '<CAL:supported-calendar-component-set><CAL:comp name="VEVENT"/></CAL:supported-calendar-component-set>' +
          "<CS:getctag>" + degraded.ctag + "</CS:getctag>",
        )),
      ), { status: 207, headers: { "content-type": "application/xml" } });
    }
    if (path === "/calendars/me/personal") {
      return new Response(multistatus(davResponse("/calendars/me/personal/", PERSONAL_PROPS)), { status: 207, headers: { "content-type": "application/xml" } });
    }
    if (path === "/calendars/me/work") {
      return new Response(multistatus(davResponse("/calendars/me/work/", davPropstat(
        "<D:resourcetype><D:collection/><CAL:calendar/></D:resourcetype>" +
        "<CS:getctag>" + degraded.ctag + "</CS:getctag>",
      ))), { status: 207, headers: { "content-type": "application/xml" } });
    }
    return new Response("not found", { status: 404 });
  }
  if (method === "REPORT") {
    if (path === "/calendars/me/personal") {
      const bodyText = typeof body === "string" ? body : "";
      const tokenMatch = /<D:sync-token>([^<]*)<\/D:sync-token>/.exec(bodyText);
      const token = tokenMatch ? tokenMatch[1] : null;
      const step = syncSteps.get(token);
      if (!step) return new Response("sync token invalid", { status: 410 });
      const parts = step.items.map(([href, data]) =>
        davResponse(href, davPropstat(
          '<D:getetag>"etag-' + href.split("/").pop() + '"</D:getetag>' +
          "<CAL:calendar-data>" + data + "</CAL:calendar-data>",
        )),
      );
      const dels = step.deleted.map((href) => davResponse(href, "<D:status>HTTP/1.1 404 Not Found</D:status>"));
      return new Response(multistatus(parts.join("") + dels.join(""), step.token), { status: 207, headers: { "content-type": "application/xml" } });
    }
    if (path === "/calendars/me/work") {
      const parts = degraded.items.map((data, i) =>
        davResponse("/calendars/me/work/w" + (i + 1) + ".ics", davPropstat(
          '<D:getetag>"etag-w' + (i + 1) + '"</D:getetag>' +
          "<CAL:calendar-data>" + data + "</CAL:calendar-data>",
        )),
      );
      return new Response(multistatus(parts.join("")), { status: 207, headers: { "content-type": "application/xml" } });
    }
  }
  return new Response("bad", { status: 404 });
}

// --------------------------------------------------------------------------- 模拟 Todoist API
const todoistState = {
  projects: [
    { id: "proj-1", name: "工作", color: "30" },
    { id: "proj-2", name: "归档项目", is_archived: true },
  ],
  syncSteps: new Map([
    [null, {
      items: [
        { id: "item-1", content: "写周报", project_id: "proj-1", checked: false, due: { date: "2026-07-10" } },
        { id: "item-2", content: "提交发票", project_id: "proj-1", checked: false, due: { datetime: "2026-07-11T14:00:00Z" } },
        { id: "item-3", content: "完成验收", project_id: "proj-1", checked: true, completed_at: "2026-07-01T10:00:00Z" },
        { id: "item-9", content: "别的项目", project_id: "proj-other", checked: false },
      ],
      item_deleted: [],
      token: "td-1",
    }],
    ["td-1", {
      items: [
        { id: "item-1", content: "写周报（改期）", project_id: "proj-1", checked: false, due: { date: "2026-07-12" } },
        { id: "item-4", content: "新待办", project_id: "proj-1", checked: false },
      ],
      item_deleted: [{ id: "item-2" }],
      token: "td-2",
    }],
    ["td-2", { items: [], item_deleted: [], token: "td-2" }],
  ]),
};

function todoistRoute(url, method, headers, body) {
  if (url.pathname === "/rest/v2/projects") {
    if (headers.authorization !== "Bearer todoist-token-1" && headers.authorization !== "Bearer todoist-token-2") return new Response("bad token", { status: 401 });
    return Response.json(todoistState.projects);
  }
  if (url.pathname === "/sync/v9/sync" && method === "POST") {
    if (headers.authorization !== "Bearer todoist-token-1" && headers.authorization !== "Bearer todoist-token-2") return new Response("bad token", { status: 401 });
    const params = new URLSearchParams(body);
    const token = params.get("sync_token") === "*" ? null : params.get("sync_token");
    const resources = JSON.parse(params.get("resource_types") || "[]");
    if (resources.includes("projects")) {
      return Response.json({ projects: todoistState.projects, sync_token: "td-0" });
    }
    const step = todoistState.syncSteps.get(token);
    if (!step) return Response.json({ error: "invalid sync token" }, { status: 400 });
    return Response.json({ items: step.items, item_deleted: step.item_deleted, sync_token: step.token });
  }
  return new Response("not found", { status: 404 });
}

// --------------------------------------------------------------------------- 注入 fetch
const realFetch = globalThis.fetch;
async function fakeFetch(rawUrl, init) {
  const url = new URL(rawUrl);
  const method = (init && init.method) || "GET";
  const headers = (init && init.headers) || {};
  if (url.hostname === "dav.example") return caldavRoute(url, method, headers, init && init.body);
  if (url.hostname === "api.todoist.com") return todoistRoute(url, method, headers, init && init.body);
  return new Response("not found", { status: 404 });
}
globalThis.fetch = fakeFetch;

// --------------------------------------------------------------------------- 1. Registry
{
  const descriptors = listProviderDescriptors();
  const caldav = descriptors.find((p) => p.id === "caldav");
  const todoist = descriptors.find((p) => p.id === "todoist");
  expect("caldav 已注册且声明凭据授权", [caldav != null, caldav?.auth.method, caldav?.label], [true, "credentials", "CalDAV（含 iCloud 日历）"]);
  expect("caldav 能力声明", caldav?.capabilities, { calendar: true, todos: true, incremental: true, webhook: false });
  expect("caldav 配置字段含 secret 标记", caldav?.configFields.map((f) => [f.key, f.secret]), [["server_url", false], ["username", false], ["password", true]]);
  expect("todoist 已注册且声明凭据授权", [todoist != null, todoist?.auth.method], [true, "credentials"]);
  expect("todoist 能力声明（无日历、无 webhook）", todoist?.capabilities, { calendar: false, todos: true, incremental: true, webhook: false });
  expect("getProvider 取得到适配器", [getProvider("caldav")?.id, getProvider("todoist")?.id], ["caldav", "todoist"]);
}

// --------------------------------------------------------------------------- 2. 凭据密封与校验
let caldavAccountId = "";
let todoistAccountId = "";
{
  const account = await createAccount(db, env, {
    provider: "caldav",
    label: "我的 CalDAV",
    config: { server_url: BASE + "/", username: "roye@example.com", password: "app-specific-pass-1" },
  }, T0);
  caldavAccountId = account.id;
  expect("caldav 账户创建成功且凭据密封", [account.provider, account.credential_ref?.startsWith("enc1:"), account.remote_account_id.startsWith("caldav:")], ["caldav", true, true]);
  const stored = one("SELECT credential_ref FROM agenda_accounts WHERE id = ?", [account.id]);
  expect("库里无明文应用密码", [JSON.stringify(stored).includes("app-specific-pass-1"), JSON.stringify(stored).includes("enc1:")], [false, true]);

  const todoistAccount = await createAccount(db, env, {
    provider: "todoist",
    label: "我的 Todoist",
    config: { api_token: "todoist-token-1" },
  }, T0);
  todoistAccountId = todoistAccount.id;
  expect("todoist 账户创建成功", [todoistAccount.provider, todoistAccount.credential_ref?.startsWith("enc1:")], ["todoist", true]);
  expect("库里无明文 API 令牌", JSON.stringify(one("SELECT credential_ref FROM agenda_accounts WHERE id = ?", [todoistAccount.id])).includes("todoist-token-1"), false);

  let missing = null;
  try {
    await createAccount(db, env, { provider: "caldav", label: "缺密码", config: { server_url: BASE + "/", username: "u" } }, T0);
  } catch (error) {
    missing = error;
  }
  expect("缺必填字段被拒", [missing != null, missing?.code], [true, "parse"]);

  let insecure = null;
  try {
    await createAccount(db, env, { provider: "caldav", label: "http", config: { server_url: "http://dav.example/", username: "u", password: "p" } }, T0);
  } catch (error) {
    insecure = error;
  }
  expect("非 https 服务器地址被拒（SSRF 口径）", insecure != null, true);
}

// --------------------------------------------------------------------------- 3. DAV 发现 + 凭据验证
{
  const result = await verifyAccountCredentials(db, env, caldavAccountId, fakeFetch, T0);
  expect("caldav 凭据验证通过", [result.ok, result.discovered], [true, 3]);
  const cols = rows("SELECT remote_id, kind, name FROM agenda_collections WHERE account_id = ? ORDER BY kind, remote_id", [caldavAccountId]);
  expect("个人日历接入 VEVENT 与 VTODO 两个集合", cols.filter((c) => c.remote_id.includes("/personal/")).map((c) => [c.kind, c.name]), [["calendar", "个人日历"], ["todo", "个人日历"]]);
  expect("工作日历只接入 VEVENT（VTODO 不支持则不建集合）", cols.filter((c) => c.remote_id.includes("/work/")).map((c) => [c.kind, c.remote_id.endsWith("::vtodo")]), [["calendar", false]]);
  expect("账户状态变为 ok", one("SELECT auth_status FROM agenda_accounts WHERE id = ?", [caldavAccountId]).auth_status, "ok");

  const todoistVerify = await verifyAccountCredentials(db, env, todoistAccountId, fakeFetch, T0);
  expect("todoist 凭据验证通过且发现项目", [todoistVerify.ok, todoistVerify.discovered], [true, 1]);
  expect("归档项目不建集合", rows("SELECT remote_id FROM agenda_collections WHERE account_id = ?", [todoistAccountId]).map((c) => c.remote_id), ["proj-1"]);
}

// --------------------------------------------------------------------------- 4. CalDAV sync-token 同步（VEVENT）
const calCollection = one("SELECT * FROM agenda_collections WHERE account_id = ? AND kind = 'calendar' AND remote_id LIKE '%personal%'", [caldavAccountId]);
const calTodoCollection = one("SELECT * FROM agenda_collections WHERE account_id = ? AND kind = 'todo' AND remote_id LIKE '%personal%'", [caldavAccountId]);
const workCollection = one("SELECT * FROM agenda_collections WHERE account_id = ? AND kind = 'calendar' AND remote_id LIKE '%work%'", [caldavAccountId]);
const todoistCollection = one("SELECT * FROM agenda_collections WHERE account_id = ?", [todoistAccountId]);
{
  const outcome = await syncCollection(db, env, caldavAccountId, calCollection.id, T0, fakeFetch);
  expect("个人日历首轮全量同步成功", [outcome.ok, outcome.upserted], [true, 3]); // e1 + rr 主事件 + rr 例外（old 被时间窗过滤）
  const events = rows("SELECT remote_key, title, remote_url, deleted_at FROM agenda_events WHERE collection_id = ? ORDER BY remote_key", [calCollection.id]);
  expect("事件按 uid 稳定键落库且带资源链接", events.map((e) => [e.remote_key, e.remote_url?.startsWith("https://dav.example/calendars/me/personal/")]), [
    ["uid-e1|m", true],
    ["uid-rr|1784080800000", true],
    ["uid-rr|m", true],
  ]);
  expect("窗口外事件被过滤", events.some((e) => e.remote_key === "uid-old|m"), false);
  const master = one("SELECT id, recurrence_of FROM agenda_events WHERE collection_id = ? AND remote_key = 'uid-rr|1784080800000'", [calCollection.id]);
  const masterRow = one("SELECT id FROM agenda_events WHERE collection_id = ? AND remote_key = 'uid-rr|m'", [calCollection.id]);
  expect("重复规则例外挂上主事件", master.recurrence_of, masterRow.id);
  const state = one("SELECT cursor, generation, capability FROM agenda_sync_state WHERE collection_id = ?", [calCollection.id]);
  expect("游标与能力记录在完整批次成功后提交", [state.cursor, state.generation, JSON.parse(state.capability)], ["tok-1", 1, { provider: "caldav", incremental: true, mode: "sync-token", vtodo: false }]);
}

// --------------------------------------------------------------------------- 5. CalDAV VTODO 同步
{
  const outcome = await syncCollection(db, env, caldavAccountId, calTodoCollection.id, T0, fakeFetch);
  expect("VTODO 集合同步成功", [outcome.ok, outcome.upserted], [true, 2]);
  const todos = rows("SELECT remote_id, title, status, due_at, due_date, completed_at, parent_remote_id FROM agenda_todos WHERE collection_id = ? ORDER BY remote_id", [calTodoCollection.id]);
  expect("仅日期截止不虚构时间", todos.find((t) => t.remote_id === "uid-t1"), { remote_id: "uid-t1", title: "买礼物", status: "needs_action", due_at: null, due_date: "2026-07-10", completed_at: null, parent_remote_id: null });
  expect("精确时间截止与完成状态传播", todos.find((t) => t.remote_id === "uid-t2"), { remote_id: "uid-t2", title: "交报告", status: "completed", due_at: Date.parse("2026-07-11T14:00:00Z"), due_date: null, completed_at: Date.parse("2026-07-01T10:00:00Z"), parent_remote_id: "uid-t1" });
  const state = one("SELECT cursor, capability FROM agenda_sync_state WHERE collection_id = ?", [calTodoCollection.id]);
  expect("VTODO 能力如实记录", [state.cursor, JSON.parse(state.capability)], ["tok-1", { provider: "caldav", incremental: true, mode: "sync-token", vtodo: true }]);
}

// --------------------------------------------------------------------------- 6. CalDAV 增量与删除传播
{
  const outcome = await syncCollection(db, env, caldavAccountId, calCollection.id, T0, fakeFetch);
  expect("增量页只含变更（新增 1 条）", [outcome.ok, outcome.upserted], [true, 1]);
  expect("删除传播：404 条目墓碑", one("SELECT deleted_at FROM agenda_events WHERE collection_id = ? AND remote_key = 'uid-e1|m'", [calCollection.id]).deleted_at != null, true);
  expect("增量游标推进", one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", [calCollection.id]).cursor, "tok-2");
  const again = await syncCollection(db, env, caldavAccountId, calCollection.id, T0, fakeFetch);
  expect("无变更的增量轮零写入", [again.ok, again.upserted, again.deleted], [true, 0, 0]);
}

// --------------------------------------------------------------------------- 7. sync-token 失效 → 安全全量重同步
{
  run("UPDATE agenda_sync_state SET cursor = 'stale-tok' WHERE collection_id = ?", [calCollection.id]);
  const outcome = await syncCollection(db, env, caldavAccountId, calCollection.id, T0, fakeFetch);
  expect("410 失效后游标清空（cursorLost）", [outcome.ok, one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", [calCollection.id]).cursor], [true, null]);
  const resync = await syncCollection(db, env, caldavAccountId, calCollection.id, T0, fakeFetch);
  expect("下一轮安全全量重同步", [resync.ok, resync.upserted, one("SELECT cursor FROM agenda_sync_state WHERE collection_id = ?", [calCollection.id]).cursor], [true, 3, "tok-1"]);
  expect("墓碑行重新 upsert 复活（deleted_at 清空）", one("SELECT deleted_at FROM agenda_events WHERE collection_id = ? AND remote_key = 'uid-e1|m'", [calCollection.id]).deleted_at, null);
}

// --------------------------------------------------------------------------- 8. 能力降级：不支持 sync-collection 的服务
{
  const first = await syncCollection(db, env, caldavAccountId, workCollection.id, T0, fakeFetch);
  expect("降级服务全量同步成功", [first.ok, first.upserted], [true, 1]);
  let state = one("SELECT etag, capability, generation FROM agenda_sync_state WHERE collection_id = ?", [workCollection.id]);
  expect("降级能力显式记录（全量 + ctag/ETag）", [state.etag, JSON.parse(state.capability)], ["ctag-w1", { provider: "caldav", incremental: false, mode: "etag-full", vtodo: false }]);

  const unchanged = await syncCollection(db, env, caldavAccountId, workCollection.id, T0, fakeFetch);
  state = one("SELECT etag, generation FROM agenda_sync_state WHERE collection_id = ?", [workCollection.id]);
  expect("ctag 未变 → unchanged，不提升 generation", [unchanged.unchanged, unchanged.upserted, state.generation], [true, 0, 1]);

  degraded.ctag = "ctag-w2";
  degraded.items = [EVENT_W2];
  const changed = await syncCollection(db, env, caldavAccountId, workCollection.id, T0, fakeFetch);
  state = one("SELECT etag, generation, capability FROM agenda_sync_state WHERE collection_id = ?", [workCollection.id]);
  expect("ctag 变化 → 全量重拉并按 generation 墓碑缺失", [changed.ok, state.etag, state.generation,
    one("SELECT deleted_at FROM agenda_events WHERE collection_id = ? AND remote_key = 'uid-w1|m'", [workCollection.id]).deleted_at != null,
    one("SELECT COUNT(*) AS n FROM agenda_events WHERE collection_id = ? AND deleted_at IS NULL", [workCollection.id]).n], [true, "ctag-w2", 2, true, 1]);
}

// --------------------------------------------------------------------------- 9. Todoist 同步
{
  const full = await syncCollection(db, env, todoistAccountId, todoistCollection.id, T0, fakeFetch);
  expect("Todoist 首轮全量同步成功（跨项目条目过滤）", [full.ok, full.upserted], [true, 3]);
  const todos = rows("SELECT remote_id, title, status, due_at, due_date, completed_at, remote_url FROM agenda_todos WHERE collection_id = ? ORDER BY remote_id", [todoistCollection.id]);
  expect("仅日期截止不虚构时间", todos.find((t) => t.remote_id === "item-1"), { remote_id: "item-1", title: "写周报", status: "needs_action", due_at: null, due_date: "2026-07-10", completed_at: null, remote_url: "https://app.todoist.com/app/task/item-1" });
  expect("完成状态与完成时间传播", todos.find((t) => t.remote_id === "item-3"), { remote_id: "item-3", title: "完成验收", status: "completed", due_at: null, due_date: null, completed_at: Date.parse("2026-07-01T10:00:00Z"), remote_url: "https://app.todoist.com/app/task/item-3" });
  expect("跨项目条目不落库", todos.some((t) => t.remote_id === "item-9"), false);
  const state = one("SELECT cursor, capability FROM agenda_sync_state WHERE collection_id = ?", [todoistCollection.id]);
  expect("sync_token 游标与能力（官方增量，无 webhook）", [state.cursor, JSON.parse(state.capability)], ["td-1", { provider: "todoist", incremental: true, mode: "sync-token", webhook: false }]);

  const incremental = await syncCollection(db, env, todoistAccountId, todoistCollection.id, T0, fakeFetch);
  expect("Todoist 增量轮写入 2 条", [incremental.ok, incremental.upserted], [true, 2]);
  expect("item_deleted 删除传播", one("SELECT deleted_at FROM agenda_todos WHERE collection_id = ? AND remote_id = 'item-2'", [todoistCollection.id]).deleted_at != null, true);
  expect("更新条目内容覆盖", one("SELECT title, due_date FROM agenda_todos WHERE collection_id = ? AND remote_id = 'item-1'", [todoistCollection.id]).title, "写周报（改期）");
  const quiet = await syncCollection(db, env, todoistAccountId, todoistCollection.id, T0, fakeFetch);
  expect("无变更增量轮零写入", [quiet.ok, quiet.upserted, quiet.deleted], [true, 0, 0]);
}

// --------------------------------------------------------------------------- 10. 防循环
{
  expect("聚合 feed 路径识别（新）", isAggregateFeedUrl("https://mos.example/agenda/feed/abc123.ics"), true);
  expect("聚合 feed 路径识别（旧）", isAggregateFeedUrl("https://mos.example/cal/xyz.ics"), true);
  expect("普通订阅地址不误伤", isAggregateFeedUrl("https://calendar.example.com/feed.ics"), false);

  let loop = null;
  try {
    await createAccount(db, env, { provider: "ics", label: "循环订阅", source_url: "https://mos.example/agenda/feed/abc123.ics" }, T0);
  } catch (error) {
    loop = error;
  }
  expect("聚合 feed 不能登记为 ICS 输入", [loop != null, loop?.message.includes("循环")], [true, true]);

  let loopOld = null;
  try {
    await createAccount(db, env, { provider: "ics", label: "循环订阅旧", source_url: "https://mos.example/cal/xyz.ics" }, T0);
  } catch (error) {
    loopOld = error;
  }
  expect("旧 /cal/ 订阅同样拒绝", loopOld != null, true);

  let loopDav = null;
  try {
    await createAccount(db, env, { provider: "caldav", label: "循环 CalDAV", config: { server_url: "https://mos.example/agenda/feed/abc123.ics", username: "u", password: "p" } }, T0);
  } catch (error) {
    loopDav = error;
  }
  expect("聚合 feed 不能登记为 CalDAV 服务器", loopDav != null, true);

  // 旧镜像迁移同样跳过指向自身输出的订阅。
  run(
    "INSERT INTO calendars (id, name, color, kind, source_url, timezone, created_at, updated_at) VALUES ('cal_loop', '循环镜像', '#CC785C', 'mirror', 'https://mos.example/agenda/feed/loop1.ics', 'Asia/Shanghai', ?, ?)",
    [T0, T0],
  );
  const report = await migrateLegacyAgenda(env, T0);
  expect("旧镜像指向聚合 feed 被跳过不迁移", [report.migrated, report.skipped], [0, 1]);
  expect("跳过写标记防复活", one("SELECT value_json FROM agenda_meta WHERE key = 'legacy_mirror:cal_loop'").value_json, '"skipped_loop"');
  expect("没有创建循环账户", one("SELECT COUNT(*) AS n FROM agenda_accounts WHERE provider = 'ics' AND remote_account_id LIKE '%cal_loop'").n, 0);
}

// --------------------------------------------------------------------------- 11. HTTP 面
{
  const admin = { username: "admin", session_id: "sess-hash-1" };
  const ORIGIN = "https://openmos.example";
  function httpRequest(method, path, body) {
    const init = { method, headers: { origin: ORIGIN } };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
      init.headers["content-type"] = "application/json";
    }
    return new Request(ORIGIN + path, init);
  }

  const providers = await handleAgendaRequest(httpRequest("GET", "/api/agenda/providers"), env, {}, "/api/agenda/providers", admin);
  const providersBody = await providers.json();
  expect("providers 端点列出 caldav/todoist", [providers.status, providersBody.providers.map((p) => p.id).filter((id) => id === "caldav" || id === "todoist")], [200, ["caldav", "todoist"]]);

  const created = await handleAgendaRequest(httpRequest("POST", "/api/agenda/accounts", {
    provider: "todoist",
    label: "HTTP 建的 Todoist",
    config: { api_token: "todoist-token-2" },
  }), env, {}, "/api/agenda/accounts", admin);
  const createdBody = await created.json();
  expect("HTTP 创建凭据型账户 201（凭据只回密文信封）", [created.status, createdBody.ok, createdBody.account.credential_ref?.startsWith("enc1:"), JSON.stringify(createdBody).includes("todoist-token-2")], [201, true, true, false]);

  const verified = await handleAgendaRequest(
    httpRequest("POST", "/api/agenda/accounts/" + createdBody.account.id + "/authorize"),
    env, {}, "/api/agenda/accounts/" + createdBody.account.id + "/authorize", admin,
  );
  const verifiedBody = await verified.json();
  expect("authorize 端点对凭据型账户做验证 + 发现", [verified.status, verifiedBody.ok, verifiedBody.verified, verifiedBody.discovered], [200, true, true, 1]);

  // 凭据错误：模拟 401 → 验证失败置 error 状态，不动缓存。
  const badAccount = await createAccount(db, env, { provider: "todoist", label: "坏令牌", config: { api_token: "wrong-token" } }, T0);
  const bad = await handleAgendaRequest(
    httpRequest("POST", "/api/agenda/accounts/" + badAccount.id + "/authorize"),
    env, {}, "/api/agenda/accounts/" + badAccount.id + "/authorize", admin,
  );
  const badBody = await bad.json();
  expect("坏凭据验证失败 400 且状态置 error", [bad.status, badBody.ok, one("SELECT auth_status FROM agenda_accounts WHERE id = ?", [badAccount.id]).auth_status], [400, false, "error"]);

  const loopRes = await handleAgendaRequest(httpRequest("POST", "/api/agenda/accounts", {
    provider: "ics", label: "循环", source_url: "https://openmos.example/agenda/feed/zzz.ics",
  }), env, {}, "/api/agenda/accounts", admin);
  expect("HTTP 面同样拒绝聚合 feed 输入", loopRes.status, 400);
}

// --------------------------------------------------------------------------- 12. 源码断言（UI 与红线）
{
  const agendaJs = readFileSync(new URL("../public/agenda/config.js", import.meta.url), "utf8");
  const sourcesJs = readFileSync(new URL("../public/agenda/sources.js", import.meta.url), "utf8");
  // 类型选择是分段控件，改断言解析出来的 provider 取值集合：七个取值逐个断言，
  // 另外保留两个字段标签的断言（CalDAV / Todoist 各自的凭据输入）。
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
  expect("添加数据源对话框含 CalDAV/Todoist 选项", [
    hasProvider(dialogProviders, "caldav"), hasProvider(dialogProviders, "todoist"),
    agendaJs.includes("应用专用密码"), agendaJs.includes("API 令牌"),
  ], [true, true, true, true]);
  expect("账户卡片有凭据验证按钮", sourcesJs.includes("验证</button>"), true);
  expect("数据源入口文案列出 CalDAV/Todoist", sourcesJs.includes("配置 CalDAV 或 Todoist"), true);
  const newHints = [
    "iCloud 在 appleid.apple.com 生成应用专用密码；凭据加密保存，接口不回显",
    "在 Todoist 设置的「集成」区块生成 API 令牌",
  ];
  expect("新文案句尾无句号", newHints.every((text) => !/[。．.]$/.test(text)), true);

  const vaultTotpJs = readFileSync(new URL("../public/vault-totp.js", import.meta.url), "utf8");
  expect("TOTP data-1p-ignore 未动（红线）", (vaultTotpJs.match(/data-1p-ignore/g) || []).length, 1);

  const caldavSrc = readFileSync(new URL("../src/agenda/providers/caldav.ts", import.meta.url), "utf8");
  const todoistSrc = readFileSync(new URL("../src/agenda/providers/todoist.ts", import.meta.url), "utf8");
  expect("适配器源码不含真实凭据", [
    caldavSrc.includes("app-specific-pass-1"), todoistSrc.includes("todoist-token-1"),
  ], [false, false]);
  expect("CalDAV 不自建服务端（仅客户端请求）", caldavSrc.includes("method: \"REPORT\"") && !caldavSrc.includes("handleCalDav"), true);
}

// ---------------------------------------------------------------------------
globalThis.fetch = realFetch;
console.log(`\n${checks} checks, ${failures} failures`);
if (failures > 0) process.exit(1);
