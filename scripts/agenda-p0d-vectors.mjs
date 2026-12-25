#!/usr/bin/env node
// Agenda P0-D 验收断言：兼容迁移、备份、首页与审计。真实 src 代码 + node:sqlite
// 内存 D1 + 注入 fetch。
//
// 覆盖（P0-D 验收项）：
//   1. 旧数据导出：日历 ICS / 任务 JSON+CSV 内容正确且含旧表全部记录；导出记审计。
//   2. 备份与恢复：buildP0dBackup → 全新库 restore → 逐表 sha256 核对一致；
//      涉密表（OAuth token / state / 订阅令牌哈希）不进包，包内无明文凭据。
//   3. 无原生新建入口：面板写 API 全部 410 + 迁移说明（flag 开）；前端源码无
//      任何原生新建调用；MCP 六个旧写工具源码级守卫。
//   4. 回滚真实验证：flag 关 → 页面路由恢复旧页、调度器门控关闭、/api/agenda
//      整体 410（flag 端点除外）、旧写 API 恢复原行为、新旧表都还在。
//   5. ICS 镜像映射在真实同步路径上核对：迁移后重复同步不重复导入。
//   6. 提醒去重：重复扫描幂等，不重复投递。
//   7. 首页统计改走 agenda 聚合（旧表有数据时统计口径仍是 agenda 表）。
//   8. 权限：/api/agenda 路由在管理员会话门之后（源码序断言）。
//
// 真实账户 E2E 不做（OAuth 凭据未配置）；全部断言基于假 D1 + 注入 fetch。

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
  "0008_tasks.sql",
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
const { agendaP0dEnabled, setAgendaP0dEnabled, agendaPageRedirect, agendaSchedulerEnabled, LEGACY_WRITE_RETIRED } = await import("../src/agenda/p0d.ts");
const { handleAgendaP0dRequest } = await import("../src/agenda/p0d-http.ts");
const { handleAgendaRequest } = await import("../src/agenda/agenda-http.ts");
const { handleTasksRequest } = await import("../src/tasks-http.ts");
const { handleCalendarRequest } = await import("../src/calendar-http.ts");
const { migrateLegacyAgenda } = await import("../src/agenda/migrate.ts");
const { syncCollection } = await import("../src/agenda/sync.ts");
const { createRule, sweepDueReminderJobs } = await import("../src/agenda/reminders.ts");
const { buildP0dBackup, restoreP0dBackup, verifyP0dBackup, verifyRestoredP0dBackup } = await import("../src/agenda/p0d-backup.ts");
const { buildOverviewStats } = await import("../src/overview-http.ts");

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

const admin = { username: "admin", session_id: "sess-hash-1" };
const ORIGIN = "https://openmos.example";
const T0 = 1780000000000;

function httpRequest(method, path, body) {
  const init = { method, headers: { origin: ORIGIN } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers["content-type"] = "application/json";
  }
  return new Request(ORIGIN + path, init);
}

// --------------------------------------------------------------------------- 夹具：旧表数据
run(
  "INSERT INTO calendars (id, name, color, kind, timezone, created_at, updated_at) VALUES ('cal_legacy', '旧日历', '#CC785C', 'native', 'Asia/Shanghai', ?, ?)",
  [T0, T0],
);
run(
  "INSERT INTO events (id, calendar_id, uid, title, description, starts_at, ends_at, tzid, all_day, status, created_at, updated_at) VALUES ('evt_legacy1', 'cal_legacy', 'uid-l1', '旧日程一', '备注一', ?, ?, 'Asia/Shanghai', 0, 'confirmed', ?, ?)",
  [T0 + 3600_000, T0 + 7200_000, T0, T0],
);
run(
  "INSERT INTO events (id, calendar_id, uid, title, starts_at, ends_at, tzid, all_day, status, created_at, updated_at) VALUES ('evt_legacy2', 'cal_legacy', 'uid-l2', '旧日程二', ?, ?, 'Asia/Shanghai', 1, 'confirmed', ?, ?)",
  [T0 + 86400_000, T0 + 86400_000, T0, T0],
);
run(
  "INSERT INTO tasks (id, title, note, status, assignee, from_label, source, created_at, updated_at) VALUES ('task_l1', '旧任务一', '备注', 'queued', 'agent-x', '面板', 'panel', ?, ?)",
  [T0, T0],
);
run(
  "INSERT INTO tasks (id, title, note, status, source, created_at, updated_at, completed_at) VALUES ('task_l2', '旧任务二', NULL, 'done', 'panel', ?, ?, ?)",
  [T0, T0, T0 + 1000],
);
// 旧镜像订阅：供 migrateLegacyAgenda 映射核对。
run(
  "INSERT INTO calendars (id, name, color, kind, source_url, timezone, created_at, updated_at) VALUES ('cal_mirror', '旧镜像', '#4F6D8A', 'mirror', 'https://calendar.example.com/feed.ics?token=abc', 'Asia/Shanghai', ?, ?)",
  [T0, T0],
);
// agenda 侧少量数据（首页统计与回滚「新旧表都在」核对用）。
run(
  "INSERT INTO agenda_accounts (id, provider, label, remote_account_id, credential_ref, enabled, auth_status, created_at, updated_at) VALUES ('agac_seed', 'ics', '种子', 'remote:seed', ?, 1, 'ok', ?, ?)",
  [await sealCredential(env, "https://calendar.example.com/seed.ics"), T0, T0],
);
run(
  "INSERT INTO agenda_collections (id, account_id, remote_id, kind, name, color, timezone, enabled, visible, reminder_enabled, created_at, updated_at) VALUES ('agcl_seed', 'agac_seed', 'r:seed', 'calendar', '种子日历', '#4F6D8A', 'Asia/Shanghai', 1, 1, 1, ?, ?)",
  [T0, T0],
);
run(
  "INSERT INTO agenda_events (id, collection_id, remote_id, remote_key, uid, title, starts_at, ends_at, all_day, tzid, status, generation, created_at, updated_at) VALUES ('agev_seed', 'agcl_seed', 'rid:seed', 'rk:seed', 'uid-seed', '聚合日程', ?, ?, 0, 'Asia/Shanghai', 'confirmed', 1, ?, ?)",
  [T0 + 3600_000, T0 + 7200_000, T0, T0],
);
run(
  "INSERT INTO agenda_todos (id, collection_id, remote_id, title, status, due_at, generation, created_at, updated_at) VALUES ('agtd_seed', 'agcl_seed', 'rid:seed-t', '聚合待办', 'needs_action', ?, 1, ?, ?)",
  [T0 + 86400_000, T0, T0],
);
// 涉密行：备份必须不进包。
run("INSERT INTO agenda_oauth_tokens (account_id, token_ref, updated_at) VALUES ('agac_seed', 'enc1:secret-token', ?)", [T0]);
run("INSERT INTO agenda_feeds (id, label, token_hash, mode, collections_json, include_todos, created_at, updated_at) VALUES ('agfd_seed', '订阅', 'abc123hash', 'full', '[\"agcl_seed\"]', 1, ?, ?)", [T0, T0]);

// --------------------------------------------------------------------------- 1. 旧数据导出
{
  const ics = await handleAgendaP0dRequest(httpRequest("GET", "/api/agenda/legacy/export/calendar.ics"), env, {}, "/api/agenda/legacy/export/calendar.ics", admin);
  const icsText = await ics.text();
  expect("日历导出 200 且为 ICS", [ics.status, icsText.startsWith("BEGIN:VCALENDAR"), ics.headers.get("content-disposition")?.includes(".ics")], [200, true, true]);
  expect("ICS 含旧表全部事件", [icsText.includes("UID:uid-l1"), icsText.includes("UID:uid-l2"), icsText.includes("SUMMARY:旧日程一"), icsText.includes("SUMMARY:旧日程二")], [true, true, true, true]);
  expect("ICS 事件数 = 旧表未删除事件数", (icsText.match(/BEGIN:VEVENT/g) || []).length, 2);

  const jsonRes = await handleAgendaP0dRequest(httpRequest("GET", "/api/agenda/legacy/export/tasks.json"), env, {}, "/api/agenda/legacy/export/tasks.json", admin);
  const jsonBody = await jsonRes.json();
  expect("任务 JSON 导出 200", [jsonRes.status, jsonBody.count], [200, 2]);
  expect("JSON 含旧表全部任务", [jsonBody.count, new Set(jsonBody.tasks.map((t) => t.id))], [2, new Set(["task_l1", "task_l2"])]);

  const csvRes = await handleAgendaP0dRequest(httpRequest("GET", "/api/agenda/legacy/export/tasks.csv"), env, {}, "/api/agenda/legacy/export/tasks.csv", admin);
  const csvText = await csvRes.text();
  const csvLines = csvText.trim().split("\r\n");
  expect("任务 CSV 导出含表头 + 全部任务行", [csvRes.status, csvLines.length, csvLines[0].startsWith("id,title,"), csvText.includes("旧任务一"), csvText.includes("旧任务二")], [200, 3, true, true, true]);

  const summary = await handleAgendaP0dRequest(httpRequest("GET", "/api/agenda/legacy"), env, {}, "/api/agenda/legacy", admin);
  const summaryBody = await summary.json();
  // calendars 含 0006 迁移自带的默认日历种子行，共 3 个。
  expect("历史摘要只读标记与计数", [summaryBody.ok, summaryBody.legacy.read_only, summaryBody.legacy.events, summaryBody.legacy.tasks, summaryBody.legacy.calendars], [true, true, 2, 2, 3]);

  const listEvents = await handleAgendaP0dRequest(httpRequest("GET", "/api/agenda/legacy/events?limit=10"), env, {}, "/api/agenda/legacy/events", admin);
  const listEventsBody = await listEvents.json();
  expect("历史日程只读列表", [listEvents.status, listEventsBody.events.length], [200, 2]);
  const writeAttempt = await handleAgendaP0dRequest(httpRequest("POST", "/api/agenda/legacy/events", {}), env, {}, "/api/agenda/legacy/events", admin);
  expect("历史区无写入入口（POST 被拒）", writeAttempt.status, 405);
  const deleteAttempt = await handleAgendaP0dRequest(httpRequest("DELETE", "/api/agenda/legacy/tasks"), env, {}, "/api/agenda/legacy/tasks", admin);
  expect("历史区无删除入口（DELETE 被拒）", deleteAttempt.status, 405);

  const auditRows = rows("SELECT module, action, target_id FROM user_ops WHERE module = '日程与待办' AND action = '导出' ORDER BY rowid");
  expect("三次导出均记审计日志", auditRows.map((r) => r.target_id), ["legacy_calendar_ics", "legacy_tasks_json", "legacy_tasks_csv"]);
}

// --------------------------------------------------------------------------- 2. 备份与恢复
{
  const backup = await buildP0dBackup(db, T0);
  const selfCheck = await verifyP0dBackup(backup);
  expect("备份包自校验通过", selfCheck.ok, true);
  expect("备份含新旧表", backup.tables.map((t) => t.name).filter((n) => ["tasks", "events", "calendars", "agenda_events", "agenda_todos", "agenda_accounts"].includes(n)).sort(), ["agenda_accounts", "agenda_events", "agenda_todos", "calendars", "events", "tasks"]);
  const backupText = JSON.stringify(backup);
  expect("包内无明文 OAuth token", backupText.includes("enc1:secret-token"), false);
  expect("涉密表只登记不进包", backup.redacted.map((r) => r.table).sort(), ["agenda_oauth_states", "agenda_oauth_tokens", "calendar_feed_tokens"]);
  const feedsTable = backup.tables.find((t) => t.name === "agenda_feeds");
  expect("feed token_hash 被脱敏为 null", feedsTable.rows[0][feedsTable.columns.indexOf("token_hash")], null);

  // 全新库恢复 + 逐表核对（真实恢复链路，不是文档）。
  const fresh = new DatabaseSync(":memory:");
  for (const name of ["0001_admin_sessions.sql", "0003_admin_accounts.sql", "0006_calendar.sql", "0008_tasks.sql", "0023_user_ops.sql", "0079_agenda.sql", "0080_agenda_oauth.sql", "0081_agenda_p0c.sql", "0082_agenda_p0d.sql", "0083_agenda_p1.sql"]) {
    fresh.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
  }
  const freshDb = {
    prepare(sql) {
      const statement = new FakeStatement(sql);
      statement.sqlite = fresh;
      return statement;
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
    },
  };
  const { restored } = await restoreP0dBackup(freshDb, backup);
  expect("恢复行数与包一致", [restored.tasks, restored.events, restored.agenda_todos], [2, 2, 1]);
  const restoredCheck = await verifyRestoredP0dBackup(freshDb, backup);
  expect("恢复后逐表 sha256 核对一致", restoredCheck.ok, true);
  expect("恢复后旧表与新表都在", [
    fresh.prepare("SELECT COUNT(*) AS n FROM tasks").get().n,
    fresh.prepare("SELECT COUNT(*) AS n FROM agenda_events").get().n,
    fresh.prepare("SELECT COUNT(*) AS n FROM agenda_oauth_tokens").get().n,
  ], [2, 1, 0]);
}

// --------------------------------------------------------------------------- 3. 无原生新建入口（面板 API，flag 开）
{
  expect("flag 默认开启（0082 种子 on）", await agendaP0dEnabled(db), true);
  const cases = [
    ["POST", "/api/tasks", { title: "新任务" }],
    ["PATCH", "/api/tasks/task_l1", { title: "改" }],
    ["DELETE", "/api/tasks/task_l1"],
    ["POST", "/api/tasks/task_l1/complete", {}],
  ];
  for (const [method, path, body] of cases) {
    const res = await handleTasksRequest(httpRequest(method, path, body), env, {}, path);
    const parsed = await res.json();
    expect(`旧任务写 ${method} ${path} → 410 + 迁移说明`, [res.status, parsed.ok, parsed.code, parsed.error === LEGACY_WRITE_RETIRED], [410, false, "legacy_write_retired", true]);
  }
  expect("旧任务写被拒后未创建本地记录", one("SELECT COUNT(*) AS n FROM tasks WHERE title = '新任务'").n, 0);
  const calCases = [
    ["POST", "/api/calendar/events", { calendar_id: "cal_legacy", title: "新日程", starts_at: T0, ends_at: T0 + 1000 }],
    ["PATCH", "/api/calendar/events/evt_legacy1", { title: "改" }],
    ["DELETE", "/api/calendar/events/evt_legacy1"],
    ["POST", "/api/calendar/import", { ics: "BEGIN:VCALENDAR\r\nEND:VCALENDAR" }],
    ["POST", "/api/calendar/calendars", { name: "新日历", kind: "native" }],
    ["DELETE", "/api/calendar/calendars/cal_legacy"],
  ];
  for (const [method, path, body] of calCases) {
    const res = await handleCalendarRequest(httpRequest(method, path, body), env, {}, path);
    const parsed = await res.json();
    expect(`旧日历写 ${method} ${path} → 410 + 迁移说明`, [res.status, parsed.ok, parsed.code], [410, false, "legacy_write_retired"]);
  }
  expect("旧日历写被拒后未创建本地记录", one("SELECT COUNT(*) AS n FROM events WHERE title = '新日程'").n, 0);
  // 读接口不受影响。
  const readTasks = await handleTasksRequest(httpRequest("GET", "/api/tasks"), env, {}, "/api/tasks");
  const readTasksBody = await readTasks.json();
  expect("旧任务读接口仍可用（兼容层）", [readTasks.status, readTasksBody.tasks.length], [200, 2]);
  const readEvents = await handleCalendarRequest(httpRequest("GET", "/api/calendar/events?from=" + (T0 - 1000) + "&to=" + (T0 + 90 * 86400_000)), env, {}, "/api/calendar/events");
  expect("旧日历读接口仍可用（兼容层）", readEvents.status, 200);

  // 前端源码核查：聚合页与全站页面脚本不存在任何原生新建调用。
  const agendaScripts = ["api.js", "overview.js", "calendar.js", "todos.js", "reminders.js", "sources.js", "history.js", "config.js"].map(
    (name) => readFileSync(new URL(`../public/agenda/${name}`, import.meta.url), "utf8"),
  );
  agendaScripts.push(readFileSync(new URL("../public/agenda.js", import.meta.url), "utf8"));
  expect("聚合页前端无原生新建 API 调用", agendaScripts.some((src) => /api\/(tasks|calendar\/(events|calendars|import))/.test(src) && /POST|PATCH|DELETE/.test(src) && !/legacy\/export/.test(src)), false);
  const registrySource = readFileSync(new URL("../public/registry.js", import.meta.url), "utf8");
  expect("一级导航已改为日程与待办指向 /agenda.html", [registrySource.includes('title: "日程与待办"'), registrySource.includes('href: "/agenda.html"'), registrySource.includes("tasks-calendar.html")], [true, true, false]);

  // MCP 源码级守卫：六个旧写工具在 flag 开启时返回明确错误。
  const mcpSource = readFileSync(new URL("../src/mcp.ts", import.meta.url), "utf8");
  for (const tool of ["calendar_create_event", "calendar_update_event", "calendar_delete_event", "tasks_create", "tasks_update", "tasks_complete"]) {
    const re = new RegExp(`name === "${tool}"\\)[\\s\\S]{0,300}?agendaP0dEnabled`);
    expect(`MCP ${tool} 已挂退役守卫`, re.test(mcpSource), true);
  }
}

// --------------------------------------------------------------------------- 4. 回滚真实验证（flag 关）
{
  await setAgendaP0dEnabled(db, false, T0);
  expect("flag 可关闭", await agendaP0dEnabled(db), false);
  expect("路由：flag 关 → 旧页面直接服务、新聚合页跳回旧页", [
    agendaPageRedirect("/tasks-calendar.html", false),
    agendaPageRedirect("/agenda.html", false),
    agendaPageRedirect("/tasks-calendar.html", true),
    agendaPageRedirect("/agenda.html", true),
  ], [null, "/tasks-calendar.html", "/agenda.html", null]);
  expect("调度器门控：flag 关 → 新同步/提醒调度器停用", await agendaSchedulerEnabled(db), false);
  const agendaApi = await handleAgendaRequest(httpRequest("GET", "/api/agenda/events?from=" + T0 + "&to=" + (T0 + 86400_000)), env, {}, "/api/agenda/events", admin);
  expect("flag 关 → /api/agenda 整体 410", [agendaApi.status, (await agendaApi.json()).code], [410, "agenda_disabled"]);
  const flagApi = await handleAgendaRequest(httpRequest("GET", "/api/agenda/p0d/flag"), env, {}, "/api/agenda/p0d/flag", admin);
  expect("flag 关 → flag 管理端点仍可用（才能再打开）", [flagApi.status, (await flagApi.json()).enabled], [200, false]);
  const flagPut = await handleAgendaRequest(httpRequest("PUT", "/api/agenda/p0d/flag", { enabled: true }), env, {}, "/api/agenda/p0d/flag", admin);
  expect("flag 端点可重新打开", [flagPut.status, (await flagPut.json()).enabled], [200, true]);
  expect("重新打开后调度器恢复", await agendaSchedulerEnabled(db), true);

  // 回滚态旧写 API 恢复原行为（不删表、不删数据）。
  await setAgendaP0dEnabled(db, false, T0);
  const rollbackCreate = await handleTasksRequest(httpRequest("POST", "/api/tasks", { title: "回滚态任务" }), env, {}, "/api/tasks");
  expect("flag 关 → 旧写 API 恢复原行为（201 创建）", [rollbackCreate.status, (await rollbackCreate.json()).ok], [201, true]);
  run("DELETE FROM tasks WHERE title = '回滚态任务'");
  run("DELETE FROM task_audit WHERE action = 'create' AND json_extract(diff_json, '$.title') = '回滚态任务'");
  await setAgendaP0dEnabled(db, true, T0);
  expect("新旧表在回滚前后都还在", [
    one("SELECT COUNT(*) AS n FROM sqlite_master WHERE name IN ('tasks','events','calendars','agenda_events','agenda_todos','agenda_accounts')").n,
    one("SELECT COUNT(*) AS n FROM tasks").n,
    one("SELECT COUNT(*) AS n FROM agenda_todos").n,
  ], [6, 2, 1]);
}

// --------------------------------------------------------------------------- 5. ICS 镜像映射在真实同步路径上核对（重复同步无重复）
{
  const report = await migrateLegacyAgenda(env, T0);
  expect("旧镜像订阅映射为 agenda 账户", [report.migrated, report.skipped], [1, 0]);
  const mapped = one("SELECT a.id AS account_id, c.id AS collection_id FROM agenda_accounts a JOIN agenda_collections c ON c.account_id = a.id WHERE a.remote_account_id = 'legacy-mirror:cal_mirror'");
  expect("映射行存在", [Boolean(mapped), mapped ? one("SELECT COUNT(*) AS n FROM agenda_sync_state WHERE collection_id = ?", [mapped.collection_id]).n : 0], [true, 1]);
  const icsBody = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//test//p0d//ZH",
    "BEGIN:VEVENT",
    "UID:mirror-1@example.com",
    "DTSTART:20260601T090000Z",
    "DTEND:20260601T100000Z",
    "SUMMARY:镜像事件",
    "END:VEVENT",
    "END:VCALENDAR",
    "",
  ].join("\r\n");
  const icsFetch = async () => new Response(icsBody, { status: 200, headers: { etag: '"m1"', "content-type": "text/calendar" } });
  const first = await syncCollection(db, env, mapped.account_id, mapped.collection_id, T0, icsFetch);
  const second = await syncCollection(db, env, mapped.account_id, mapped.collection_id, T0 + 1000, icsFetch);
  expect("真实同步路径两轮均成功", [first.ok, second.ok], [true, true]);
  expect("重复同步无重复导入（行数稳定为 1）", one("SELECT COUNT(*) AS n FROM agenda_events WHERE collection_id = ?", [mapped.collection_id]).n, 1);
  const again = await migrateLegacyAgenda(env, T0 + 2000);
  expect("重复迁移幂等（已标记不再迁移）", [again.migrated, again.skipped], [0, 1]);
}

// --------------------------------------------------------------------------- 6. 提醒去重（重复投递幂等）
{
  run(
    "INSERT INTO agenda_reminder_rules (id, scope_kind, scope_id, offset_minutes, timezone, channels_json, enabled, created_at, updated_at) VALUES ('agrr_dedup', 'item', 'agev_seed', 0, 'Asia/Shanghai', '[]', 1, ?, ?)",
    [T0, T0],
  );
  run(
    "INSERT INTO agenda_reminder_jobs (id, rule_id, item_id, occurrence_key, scheduled_at, status, attempts, next_attempt_at, payload_version, created_at, updated_at) VALUES ('agjb_dedup', 'agrr_dedup', 'agev_seed', '', ?, 'pending', 0, ?, ?, ?, ?)",
    [T0 + 3600_000, T0 + 3600_000, T0, T0, T0],
  );
  run("UPDATE agenda_collections SET last_success_at = ? WHERE id = 'agcl_seed'", [T0 + 500 * 86400_000]);
  let sent = 0;
  const countingFetch = async () => {
    sent += 1;
    return new Response("{}", { status: 200 });
  };
  const sweep1 = await sweepDueReminderJobs(env, T0 + 3600_000 + 1, countingFetch);
  const sweep2 = await sweepDueReminderJobs(env, T0 + 3600_000 + 2, countingFetch);
  const sweep3 = await sweepDueReminderJobs(env, T0 + 3600_000 + 3, countingFetch);
  expect("首轮投递 1 次，重复扫描不补发", [sweep1.sent, sweep2.sent, sweep3.sent], [1, 0, 0]);
  expect("任务状态 sent 且幂等投递只记一次", [
    one("SELECT status FROM agenda_reminder_jobs WHERE id = 'agjb_dedup'").status,
    one("SELECT COUNT(*) AS n FROM agenda_delivery_log WHERE job_id = 'agjb_dedup' AND status = 'sent'").n,
  ], ["sent", 1]);
}

// --------------------------------------------------------------------------- 7. 首页统计改走 agenda 聚合
{
  const stats = await buildOverviewStats(db, T0 + 2 * 86400_000);
  // 旧 tasks 表有 2 条，但统计口径必须是 agenda_todos（1 条）。
  expect("任务统计来自 agenda 待办而非旧表", [stats.tasks.total, stats.tasks.open, stats.tasks.done], [1, 1, 0]);
  // cal 集合数 = 种子集合 + 迁移出的旧镜像集合（第 5 节已映射 1 个）。
  expect("日历统计来自 agenda 集合与事件", [stats.calendars.total, stats.calendars.events_next_7d], [2, 1]);
}

// --------------------------------------------------------------------------- 8. 权限：会话门在前（源码序）
{
  const indexSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const gateAt = indexSource.indexOf("requireAdminUser(request, env");
  const agendaAt = indexSource.indexOf("handleAgendaRequest(request, env");
  expect("/api/agenda 路由在管理员会话门之后", gateAt > 0 && agendaAt > gateAt, true);
  const redirectAt = indexSource.indexOf("agendaPageRedirect(path");
  const assetsAt = indexSource.lastIndexOf("env.ASSETS.fetch(request)");
  expect("页面路由切换在 ASSETS 兜底之前", redirectAt > 0 && assetsAt > redirectAt, true);
  const schedAt = indexSource.indexOf("agendaSchedulerEnabled(env.DB)");
  expect("scheduled 内 agenda 三件套受 flag 门控", schedAt > 0, true);
}

// --------------------------------------------------------------------------- 汇总
console.log(`\n${checks} checks, ${failures} failure(s)`);
if (failures > 0) process.exit(1);
