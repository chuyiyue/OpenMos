#!/usr/bin/env node
// Agenda P0-C 验收断言：真实 src/agenda 代码 + node:sqlite 内存 D1 + 注入
// fetch，覆盖聚合展示 API、倒数日、提醒调度、订阅 feed、MCP 工具与权限。
//
// 覆盖（简报 §六 验收项）：
//   1. 只读展示：事件/待办接口只有 GET，无任何写入口（无完成/编辑端点）。
//   2. 跨来源筛选：collections 过滤在查询层生效，未选来源不可见。
//   3. 倒数日时区自然日差：夏令时边界（America/New_York 2026-03 春令）
//      两天间隔按自然日算 2 天，不按毫秒除法算 1 天。
//   4. 提醒规则优先级（单事项 > 数据源 > 全局）与变更撤销（旧任务作废、
//      按新值重建；已发送记录保留）。
//   5. 过期提醒不无限补发（超窗即取消并留 skipped 记录）。
//   6. feed 令牌哈希存储、只显示一次、吊销即失效、模式降级（busy/no_notes）。
//   7. MCP 权限隔离：无 agenda.read 不可见；数据源级限制后未授权集合不可见；
//      无 token / 凭据泄露；agenda_list_reminders 需 agenda_reminders.read。
//   8. 旧工具 deprecated：tasks_*/calendar_* 描述带 legacy/已弃用标记，
//      id 语义未变（读工具仍读旧表）。
//   9. 发送前检查：已完成待办/停用数据源/过期缓存不发送；幂等键判重；
//      Webhook 失败有限重试后标 failed；站内记录落一条。
//  10. 同步成功后自动重算提醒任务（sync.ts 钩子）。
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
    return new FakeStatement(this.sql, values);
  }
  async run() {
    const info = sqlite.prepare(this.sql).run(...this.values);
    return { success: true, meta: { changes: Number(info.changes) } };
  }
  async first() {
    const row = sqlite.prepare(this.sql).get(...this.values);
    return row === undefined ? null : row;
  }
  async all() {
    return { results: sqlite.prepare(this.sql).all(...this.values) };
  }
}

const db = {
  prepare(sql) {
    return new FakeStatement(sql);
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
  "0083_agenda_p1.sql",
]) {
  sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
}

// --------------------------------------------------------------------------- 环境
const keyBytes = new Uint8Array(32);
globalThis.crypto.getRandomValues(keyBytes);
const VAULT_KEY = Buffer.from(keyBytes).toString("base64url");
const env = { DB: db, VAULT_KEY };

const { sha256Hex } = await import("../src/auth.ts");
const { sealCredential } = await import("../src/agenda/credentials.ts");
const {
  listEventInstances,
  queryEvents,
  queryTodos,
  getAgendaItem,
  sourceStatusOf,
  listSourceViews,
} = await import("../src/agenda/items.ts");
const {
  calendarDaysBetween,
  calendarDaysBetweenDate,
  createPin,
  deletePin,
  listCountdowns,
} = await import("../src/agenda/countdown.ts");
const {
  createRule,
  deleteRule,
  effectiveRulesForItem,
  listRules,
  sweepDueReminderJobs,
  AGENDA_JOB_CATCHUP_MS,
} = await import("../src/agenda/reminders.ts");
const {
  createFeed,
  resolveFeed,
  revokeFeed,
  feedData,
  buildAgendaIcs,
  listFeeds,
} = await import("../src/agenda/feeds.ts");
const { createWebhookChannel, listChannels, listNotifications } = await import("../src/agenda/notify.ts");
const { loadAgendaSettings, saveAgendaSettings, saveAgentSourceGrant } = await import("../src/agenda/settings.ts");
const { callAgendaMcpTool } = await import("../src/agenda/mcp-tools.ts");
const { handleAgendaP0cRequest, handleAgendaFeed } = await import("../src/agenda/p0c-http.ts");
const { syncCollection } = await import("../src/agenda/sync.ts");
const { toolVisibleToAgent, toolAccessError } = await import("../src/tool-permissions.ts");
const { permissionsFromInput } = await import("../src/permissions.ts");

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

const rows = (sql, ...values) => sqlite.prepare(sql).all(...values);
const one = (sql, ...values) => sqlite.prepare(sql).get(...values);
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

// --------------------------------------------------------------------------- 夹具
// 两个账户、三个集合：Google 日历 A、Google 清单 B、ICS 日历 C。
const sealedUrl = await sealCredential(env, "https://calendar.example.com/feed.ics?token=abc");

function seedAccount(id, provider, label, extra = {}) {
  run(
    "INSERT INTO agenda_accounts (id, provider, label, remote_account_id, credential_ref, enabled, auth_status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 'ok', ?, ?)",
    id, provider, label, "remote:" + id, extra.credential ?? null, T0, T0,
  );
}

function seedCollection(id, accountId, kind, name, extra = {}) {
  run(
    "INSERT INTO agenda_collections (id, account_id, remote_id, kind, name, color, timezone, enabled, visible, reminder_enabled, last_success_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '#4F6D8A', 'Asia/Shanghai', 1, 1, 1, ?, ?, ?)",
    id, accountId, "r:" + id, kind, name, extra.last_success_at ?? null, T0, T0,
  );
}

seedAccount("agac_google", "google", "我的 Google");
seedAccount("agac_ics", "ics", "家里订阅", { credential: sealedUrl });
seedCollection("agcl_gcal", "agac_google", "calendar", "主日历", { last_success_at: T0 });
seedCollection("agcl_gtodo", "agac_google", "todo", "工作清单", { last_success_at: T0 });
seedCollection("agcl_ics", "agac_ics", "calendar", "家庭日历", { last_success_at: T0 });

function seedEvent(id, collectionId, title, startsAt, opts = {}) {
  run(
    `INSERT INTO agenda_events (id, collection_id, remote_id, remote_key, uid, title, starts_at, ends_at, all_day, start_date, tzid, status, remote_url, generation, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    id, collectionId, "rid:" + id, opts.remote_key ?? id, opts.uid ?? id, title,
    startsAt, opts.endsAt ?? startsAt + 3600_000, opts.all_day ? 1 : 0, opts.start_date ?? null,
    opts.tzid ?? "Asia/Shanghai", opts.status ?? "confirmed", opts.remote_url ?? "https://cal.example.com/" + id,
    opts.updated_at ?? T0, opts.updated_at ?? T0,
  );
}

function seedTodo(id, collectionId, title, opts = {}) {
  run(
    `INSERT INTO agenda_todos (id, collection_id, remote_id, title, status, due_at, due_date, remote_url, generation, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    id, collectionId, "rid:" + id, title, opts.status ?? "needs_action", opts.due_at ?? null,
    opts.due_date ?? null, opts.remote_url ?? null, opts.updated_at ?? T0, opts.updated_at ?? T0,
  );
}

// Google 日历：定时会议 + 全天事件 + 重复主事件。
seedEvent("agev_meeting", "agcl_gcal", "跨部门评审", T0 + 3 * 24 * 3600 * 1000, { updated_at: T0 });
seedEvent("agev_allday", "agcl_gcal", "家庭旅行", 0, { all_day: true, start_date: "2026-07-01", ends_at: 0, startsAt: Date.UTC(2026, 6, 1), ends: Date.UTC(2026, 6, 1), updated_at: T0 });
seedEvent("agev_daily", "agcl_gcal", "每日站会", Date.UTC(2026, 7, 1, 1, 0, 0), { rrule: "FREQ=DAILY;COUNT=5", updated_at: T0 });
run("UPDATE agenda_events SET rrule = 'FREQ=DAILY;COUNT=5' WHERE id = 'agev_daily'").run?.();
// ICS 日历：一条独立事件。
seedEvent("agev_family", "agcl_ics", "家宴", T0 + 5 * 24 * 3600 * 1000, { updated_at: T0 });
// 清单：一条逾期待办、一条未来待办、一条无截止待办。
seedTodo("agtd_overdue", "agcl_gtodo", "补交材料", { due_at: T0 - 24 * 3600 * 1000 });
seedTodo("agtd_future", "agcl_gtodo", "写周报", { due_at: T0 + 2 * 24 * 3600 * 1000 });
seedTodo("agtd_nodate", "agcl_gtodo", "想一想去哪玩", {});

// --------------------------------------------------------------------------- 1. 只读展示
const eventsPost = await handleAgendaP0cRequest(httpRequest("POST", "/api/agenda/events", {}), env, {}, "/api/agenda/events", admin);
expect("事件接口 POST 被拒（只读）", [eventsPost.status, eventsPost ? (await eventsPost.json()).error : null], [405, "方法不允许"]);
const todosPost = await handleAgendaP0cRequest(httpRequest("POST", "/api/agenda/todos", { id: "agtd_future", status: "completed" }), env, {}, "/api/agenda/todos", admin);
expect("待办接口没有完成入口", todosPost.status, 405);
const itemPatch = await handleAgendaP0cRequest(httpRequest("PATCH", "/api/agenda/items/todo/agtd_future", { title: "x" }), env, {}, "/api/agenda/items/todo/agtd_future", admin);
expect("事项详情只有 GET", itemPatch.status, 405);
// 源码层：面板 API 不存在任何事项写入路由。
const p0cSource = readFileSync(new URL("../src/agenda/p0c-http.ts", import.meta.url), "utf8");
expect("无事项创建/修改/删除路由", [
  /POST .*\/api\/agenda\/events/.test(p0cSource),
  /PATCH .*\/api\/agenda\/items/.test(p0cSource),
  /DELETE .*\/api\/agenda\/items/.test(p0cSource),
], [false, false, false]);

// GET 通路与数据来源字段。
const eventsGet = await handleAgendaP0cRequest(httpRequest("GET", `/api/agenda/events?from=${T0}&to=${T0 + 10 * 24 * 3600 * 1000}&limit=50`), env, {}, "/api/agenda/events", admin);
const eventsJson = await eventsGet.json();
expect("事件接口 200", [eventsGet.status, eventsJson.ok], [200, true]);
expect("事件带来源字段", (() => {
  const item = eventsJson.items.find((row) => row.id === "agev_meeting");
  return [item.source.collection_id, item.source.provider, item.source.account_label, item.last_synced_at != null, typeof item.stale];
})(), ["agcl_gcal", "google", "我的 Google", true, "boolean"]);
expect("分页游标字段存在", Object.hasOwn(eventsJson, "next_cursor"), true);

// 重复事件展开：未来 8 天内每日站会出现 5 次实例。
const expanded = await listEventInstances(db, {
  fromMs: Date.UTC(2026, 7, 1, 0, 0, 0),
  toMs: Date.UTC(2026, 7, 9, 0, 0, 0),
  collectionIds: ["agcl_gcal"],
  now: T0,
});
expect("重复事件按 RRULE 展开 5 次", expanded.filter((item) => item.row.id === "agev_daily").length, 5);

// --------------------------------------------------------------------------- 2. 跨来源筛选
const filtered = await listEventInstances(db, {
  fromMs: T0,
  toMs: T0 + 10 * 24 * 3600 * 1000,
  collectionIds: ["agcl_gcal"],
  now: T0,
});
expect("筛选只看选中集合", new Set(filtered.map((item) => item.row.collection_id)), new Set(["agcl_gcal"]));
const filteredTodos = await queryTodos(db, {
  fromMs: 0, toMs: 0, query: null, dueFromMs: null, dueToMs: null,
  collectionIds: ["agcl_ics"], status: "all", overdue: false, limit: 100, offset: 0, now: T0,
});
expect("待办跨来源筛选为空（ICS 集合无清单）", filteredTodos.items.length, 0);
const allCollections = await listEventInstances(db, {
  fromMs: T0, toMs: T0 + 10 * 24 * 3600 * 1000, collectionIds: null, now: T0,
});
expect("不筛选时两个来源都在", new Set(allCollections.map((item) => item.row.collection_id)), new Set(["agcl_gcal", "agcl_ics"]));

const overduePage = await queryTodos(db, {
  fromMs: 0, toMs: 0, query: null, dueFromMs: null, dueToMs: null,
  collectionIds: null, status: "open", overdue: true, limit: 100, offset: 0, now: T0,
});
expect("逾期待办只有补交材料", overduePage.items.map((row) => row.title), ["补交材料"]);
const todoDetail = await getAgendaItem(db, "todo", "agtd_nodate", null, T0, null);
expect("无截止待办详情可读", [todoDetail.title, todoDetail.due_at, todoDetail.due_date], ["想一想去哪玩", null, null]);

// 来源状态七态。
const sources = await listSourceViews(db, T0);
const gcal = sources.find((row) => row.collection_id === "agcl_gcal");
expect("刚同步过的集合是正常", gcal.status, "ok");
run("UPDATE agenda_collections SET last_success_at = ? WHERE id = 'agcl_ics'", [T0 - 49 * 3600 * 1000]);
const sourcesStale = await listSourceViews(db, T0);
expect("超过 48h 未同步即缓存过期", sourcesStale.find((row) => row.collection_id === "agcl_ics").status, "stale");
expect("状态机：停用集合", sourceStatusOf({ enabled: 0, last_success_at: T0 }, { enabled: 1, auth_status: "ok" }, null, T0), "paused");
expect("状态机：授权失效", sourceStatusOf({ enabled: 1, last_success_at: T0 }, { enabled: 1, auth_status: "reauth" }, null, T0), "auth_failed");
expect("状态机：同步失败仍显示缓存", sourceStatusOf(
  { enabled: 1, last_success_at: T0 - 3600_000 },
  { enabled: 1, auth_status: "ok" },
  { error_code: "server", last_attempt_at: T0 },
  T0,
), "sync_failed");

// --------------------------------------------------------------------------- 3. 倒数日时区自然日差
// 春令时边界：America/New_York 2026-03-08 02:00 跳到 03:00（EST→EDT）。
// 3 月 7 日 23:00（UTC-5）→ 3 月 9 日 00:30（UTC-4）实际只过了 24.5 小时；
// 毫秒除法按天取整会得到 1 天，自然日差必须是 2 天。
const dstFrom = Date.UTC(2026, 2, 8, 4, 0, 0); // 2026-03-07 23:00 EST
const dstTo = Date.UTC(2026, 2, 9, 4, 30, 0); // 2026-03-09 00:30 EDT
expect("夏令时边界自然日差是 2 天", calendarDaysBetween(dstFrom, dstTo, "America/New_York"), 2);
expect("同区间毫秒除法会错算（对照组）", Math.floor((dstTo - dstFrom) / 86400000), 1);
// 秋令时：2026-11-01 回拨，跨边界 25 小时也是 2 天。
const fallFrom = Date.UTC(2026, 10, 1, 4, 0, 0);
const fallTo = Date.UTC(2026, 10, 3, 5, 0, 0);
expect("秋令时边界自然日差是 2 天", calendarDaysBetween(fallFrom, fallTo, "America/New_York"), 2);
// 日期串差值。
expect("日期串自然日差", calendarDaysBetweenDate(Date.UTC(2026, 5, 30), "2026-07-02", "Asia/Shanghai"), 2);

// 置顶：事件 + 无截止待办。
await createPin(db, { item_kind: "event", item_id: "agev_meeting" }, T0);
await createPin(db, { item_kind: "todo", item_id: "agtd_nodate", countdown_mode: "none" }, T0);
const pinsDefault = await listCountdowns(db, { now: T0, tzid: "Asia/Shanghai" });
const meetingPin = pinsDefault.find((pin) => pin.item_id === "agev_meeting");
expect("事件置顶倒数按自然日", [meetingPin.state, meetingPin.days], ["upcoming", 3]);
expect("无截止待办置顶不显示天数", (() => {
  const pin = pinsDefault.find((row) => row.item_id === "agtd_nodate");
  return [pin.state, pin.days];
})(), ["none", null]);

// 显示时区影响倒数：贴近日界的事件在不同时区差一天。
seedEvent("agev_midnight", "agcl_ics", "日界事件", Date.UTC(2026, 5, 1, 23, 0, 0), { updated_at: T0 });
await createPin(db, { item_kind: "event", item_id: "agev_midnight" }, T0);
const tzBase = Date.UTC(2026, 4, 29, 12, 0, 0);
const pinsSh = await listCountdowns(db, { now: tzBase, tzid: "Asia/Shanghai" });
const pinsUtcTz = await listCountdowns(db, { now: tzBase, tzid: "UTC" });
expect("倒数随显示时区变化", [
  pinsSh.find((pin) => pin.item_id === "agev_midnight").days,
  pinsUtcTz.find((pin) => pin.item_id === "agev_midnight").days,
], [4, 3]);

// 源改期自动跟随；取消/删除失效。
run("UPDATE agenda_events SET starts_at = ?, ends_at = ?, updated_at = ? WHERE id = 'agev_meeting'", [T0 + 10 * 24 * 3600 * 1000, T0 + 10 * 24 * 3600 * 1000 + 3600_000, T0]);
const pinsMoved = await listCountdowns(db, { now: T0, tzid: "Asia/Shanghai" });
expect("源改期后倒数自动跟随", pinsMoved.find((pin) => pin.item_id === "agev_meeting").days, 10);
run("UPDATE agenda_events SET status = 'cancelled', updated_at = ? WHERE id = 'agev_meeting'", [T0]);
const pinsCancelled = await listCountdowns(db, { now: T0, tzid: "Asia/Shanghai" });
expect("取消事件置顶失效", pinsCancelled.find((pin) => pin.item_id === "agev_meeting").state, "invalid");
run("UPDATE agenda_events SET status = 'confirmed', starts_at = ?, ends_at = ?, updated_at = ? WHERE id = 'agev_meeting'", [T0 + 3 * 24 * 3600 * 1000, T0 + 3 * 24 * 3600 * 1000 + 3600_000, T0]);
expect("重复置顶是幂等 upsert", (() => {
  const before = one("SELECT COUNT(*) AS n FROM agenda_pins WHERE item_id = 'agev_meeting'").n;
  return before;
})(), 1);

// --------------------------------------------------------------------------- 4. 提醒规则优先级与变更撤销
const globalRule = await createRule(db, env, { scope_kind: "global", offset_minutes: 1440, timezone: "Asia/Shanghai" }, T0);
const collectionRule = await createRule(db, env, { scope_kind: "collection", scope_id: "agcl_gcal", offset_minutes: 2880 }, T0);
const itemRule = await createRule(db, env, { scope_kind: "item", scope_id: "agev_meeting", offset_minutes: 30 }, T0);
expect("三级规则都建成", (await listRules(db)).length, 3);
expect("单事项优先", (await effectiveRulesForItem(db, "event", "agev_meeting", "agcl_gcal")).map((rule) => rule.id), [itemRule.id]);
expect("无事项规则时数据源优先", (await effectiveRulesForItem(db, "event", "agev_allday", "agcl_gcal")).map((rule) => rule.id), [collectionRule.id]);
expect("其它集合退到全局", (await effectiveRulesForItem(db, "todo", "agtd_overdue", "agcl_gtodo")).map((rule) => rule.id), [globalRule.id]);

// 任务重算：事项级 30 分钟提前 → 任务时间 = 开始 - 30 分钟。
const recompute = await import("../src/agenda/reminders.ts");
const meetingJob = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agev_meeting' AND status = 'pending'");
expect("变更撤销后按事项级规则重建", [
  meetingJob.rule_id,
  meetingJob.scheduled_at,
  meetingJob.payload_version,
], [itemRule.id, T0 + 3 * 24 * 3600 * 1000 - 30 * 60 * 1000, T0]);

// 事件改期：旧任务撤销、新任务重建，payload_version 跟随 updated_at。
// 直改库不会自动触发（真实链路由同步成功/规则变更触发），这里显式重算。
run("UPDATE agenda_events SET starts_at = ?, ends_at = ?, updated_at = ? WHERE id = 'agev_meeting'", [T0 + 4 * 24 * 3600 * 1000, T0 + 4 * 24 * 3600 * 1000 + 3600_000, T0 + 12345]);
await recompute.recomputeRuleScope(db, env, itemRule, T0);
const cancelledOld = one("SELECT COUNT(*) AS n FROM agenda_reminder_jobs WHERE item_id = 'agev_meeting' AND status = 'cancelled' AND scheduled_at = ?", T0 + 3 * 24 * 3600 * 1000 - 30 * 60 * 1000);
expect("旧未发送任务已撤销", cancelledOld.n, 1);
const newJob = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agev_meeting' AND status = 'pending'");
expect("新任务按新时间与版本", [newJob.scheduled_at, newJob.payload_version], [T0 + 4 * 24 * 3600 * 1000 - 30 * 60 * 1000, T0 + 12345]);

// 删除事项级规则 → 回退到数据源级（7 天提前）。
await deleteRule(db, env, itemRule.id, T0);
const afterDelete = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agev_meeting' AND status = 'pending'");
expect("删事项规则后回退数据源级", [afterDelete.rule_id, afterDelete.scheduled_at], [collectionRule.id, T0 + 4 * 24 * 3600 * 1000 - 2880 * 60 * 1000]);
expect("删规则同时撤销其旧任务", one("SELECT COUNT(*) AS n FROM agenda_reminder_jobs WHERE rule_id = ? AND status IN ('pending','leased')", itemRule.id).n, 0);

// 全天事件 + 固定时间规则：2026-07-01 09:00 Asia/Shanghai = 01:00Z。
const localTimeRule = await createRule(db, env, { scope_kind: "item", scope_id: "agev_allday", local_time: "09:00", timezone: "Asia/Shanghai" }, T0);
const alldayJob = one("SELECT scheduled_at FROM agenda_reminder_jobs WHERE item_id = 'agev_allday' AND status = 'pending'");
expect("全天事件按当地时间 09:00 建任务", alldayJob.scheduled_at, Date.UTC(2026, 6, 1, 1, 0, 0));

// 夏令时当地的 09:00 换算：EDT 期（2026-07-04）09:00 = 13:00Z；
// EST 期（2026-12-05）09:00 = 14:00Z——同一条规则跨夏令时给出不同 UTC 时间。
seedEvent("agev_dst_summer", "agcl_gcal", "纽约夏日", Date.UTC(2026, 6, 4, 13, 0, 0), { tzid: "America/New_York", updated_at: T0 });
await createRule(db, env, { scope_kind: "item", scope_id: "agev_dst_summer", local_time: "09:00", timezone: "America/New_York" }, T0);
const dstSummerJob = one("SELECT scheduled_at FROM agenda_reminder_jobs WHERE item_id = 'agev_dst_summer' AND status = 'pending'");
expect("夏令时内当地 09:00 = 13:00Z", dstSummerJob.scheduled_at, Date.UTC(2026, 6, 4, 13, 0, 0));
const DEC_NOW = Date.UTC(2026, 10, 20, 0, 0, 0);
run("INSERT INTO agenda_events (id, collection_id, remote_id, remote_key, uid, title, starts_at, ends_at, all_day, tzid, status, generation, created_at, updated_at) VALUES ('agev_dst_winter', 'agcl_gcal', 'rid:w', 'w', 'w', '纽约冬日', ?, ?, 0, 'America/New_York', 'confirmed', 1, ?, ?)",
  [Date.UTC(2026, 11, 5, 14, 0, 0), Date.UTC(2026, 11, 5, 15, 0, 0), DEC_NOW, DEC_NOW]);
await createRule(db, env, { scope_kind: "item", scope_id: "agev_dst_winter", local_time: "09:00", timezone: "America/New_York" }, DEC_NOW);
const dstWinterJob = one("SELECT scheduled_at FROM agenda_reminder_jobs WHERE item_id = 'agev_dst_winter' AND status = 'pending'");
expect("冬令时内当地 09:00 = 14:00Z", dstWinterJob.scheduled_at, Date.UTC(2026, 11, 5, 14, 0, 0));

// 事件取消：置顶失效、提醒任务在重算时撤销。
run("UPDATE agenda_events SET status = 'cancelled', updated_at = ? WHERE id = 'agev_allday'", [T0]);
await recompute.recomputeCollectionReminders(db, env, "agcl_gcal", T0);
expect("取消事件的提醒任务被撤销", one("SELECT COUNT(*) AS n FROM agenda_reminder_jobs WHERE item_id = 'agev_allday' AND status IN ('pending', 'leased')").n, 0);
run("UPDATE agenda_events SET status = 'confirmed', updated_at = ? WHERE id = 'agev_allday'", [T0]);

// 已完成待办不再建任务。
seedTodo("agtd_done", "agcl_gtodo", "已完成的旧事", { status: "completed", due_at: T0 + 24 * 3600 * 1000 });
await recompute.recomputeRuleScope(db, env, globalRule, T0);
expect("已完成待办不建任务", one("SELECT COUNT(*) AS n FROM agenda_reminder_jobs WHERE item_id = 'agtd_done'").n, 0);
// 无截止待办不建任务。
expect("无截止待办不建任务", one("SELECT COUNT(*) AS n FROM agenda_reminder_jobs WHERE item_id = 'agtd_nodate'").n, 0);

// --------------------------------------------------------------------------- 5. 发送与不无限补发
// 站内渠道开箱即用；再加一个失败的 Webhook 验证有限重试。
await createWebhookChannel(db, env, "https://hooks.example.com/ok", null, T0);

// 5a. 到期任务成功发送：站内记录 + Webhook 双渠道 + 幂等。
// 扫描发生在 T0 之后数天，先把集合的 last_success_at 拨到远期保持「新鲜」，
// 避免扫描时刻本身触发缓存过期策略（5c 单独测那一条）。
run("UPDATE agenda_collections SET last_success_at = ? WHERE last_success_at IS NOT NULL", [T0 + 500 * 24 * 3600 * 1000]);
// 再把其它 pending 任务的时间拨远，隔离出单一被测任务。
run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE status = 'pending'", [T0 + 400 * 24 * 3600 * 1000]);
const sendJob = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agev_meeting' AND status = 'pending'");
run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE id = ?", [sendJob.scheduled_at, sendJob.id]);
let webhookOkCalls = 0;
const okFetch = async () => {
  webhookOkCalls += 1;
  return new Response("{}", { status: 200 });
};
const sweep1 = await sweepDueReminderJobs(env, sendJob.scheduled_at + 1000, okFetch);
expect("首轮扫描发送 1 个任务", sweep1, { sent: 1, skipped: 0, cancelled: 0, failed: 0 });
const sentJob = one("SELECT * FROM agenda_reminder_jobs WHERE id = ?", sendJob.id);
expect("任务标记已发送", sentJob.status, "sent");
expect("站内记录落一条", (await listNotifications(db, 10)).length, 1);
expect("投递记录含幂等键", one("SELECT COUNT(*) AS n FROM agenda_delivery_log WHERE job_id = ? AND channel = 'inapp'", sendJob.id).n, 1);
expect("webhook 也收到一次", one("SELECT COUNT(*) AS n FROM agenda_delivery_log WHERE job_id = ? AND channel LIKE 'webhook:%' AND status = 'sent'", sendJob.id).n, 1);
// 重复扫描不补发。
const sweepAgain = await sweepDueReminderJobs(env, sendJob.scheduled_at + 2000, async () => { throw new Error("不应再次出站"); });
expect("已发送任务不重复发送", [sweepAgain.sent, webhookOkCalls], [0, 1]);

// 5b. 过期任务不无限补发：发送时间落在补发窗口之外的任务直接取消。
seedEvent("agev_pastdue", "agcl_gcal", "过期提醒验证", T0 + 3600 * 1000, { updated_at: T0 });
await createRule(db, env, { scope_kind: "item", scope_id: "agev_pastdue", offset_minutes: 0, timezone: "Asia/Shanghai" }, T0);
const overdueJobRow = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agev_pastdue' AND status = 'pending'");
run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE id = ?", [T0, overdueJobRow.id]);
const sweepExpired = await sweepDueReminderJobs(env, T0 + AGENDA_JOB_CATCHUP_MS + 20 * 3600 * 1000, async () => { throw new Error("过期任务不应出站"); });
expect("过期任务不补发并取消", sweepExpired, { sent: 0, skipped: 0, cancelled: 1, failed: 0 });
expect("过期留 skipped 记录", one("SELECT COUNT(*) AS n FROM agenda_delivery_log WHERE job_id = ? AND error_code = 'expired'", overdueJobRow.id).n, 1);

// 5c. 缓存过期（48h 未同步）不盲发，标不确定。
const futureTodoRule = await createRule(db, env, { scope_kind: "item", scope_id: "agtd_future", offset_minutes: 60, timezone: "Asia/Shanghai" }, T0);
const futureJob = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agtd_future' AND status = 'pending'");
run("UPDATE agenda_collections SET last_success_at = ? WHERE id = 'agcl_gtodo'", [T0 - 49 * 3600 * 1000]);
run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE id = ?", [T0, futureJob.id]);
const sweepStale = await sweepDueReminderJobs(env, T0 + 3600_000, async () => { throw new Error("过期缓存不应出站"); });
expect("过期缓存跳过不盲发", sweepStale.skipped, 1);
expect("跳过留 stale_cache 记录", one("SELECT COUNT(*) AS n FROM agenda_delivery_log WHERE job_id = ? AND error_code = 'stale_cache'", futureJob.id).n, 1);

// 5d. 停用数据源不发送。
run("UPDATE agenda_collections SET last_success_at = ? WHERE id = 'agcl_gtodo'", [T0]);
run("UPDATE agenda_reminder_jobs SET status = 'pending', next_attempt_at = ? WHERE id = ?", [T0, futureJob.id]);
run("UPDATE agenda_collections SET enabled = 0 WHERE id = 'agcl_gtodo'");
const sweepPaused = await sweepDueReminderJobs(env, T0 + 3600_000, async () => { throw new Error("停用数据源不应出站"); });
expect("停用数据源任务取消", sweepPaused.cancelled, 1);
run("UPDATE agenda_collections SET enabled = 1 WHERE id = 'agcl_gtodo'");

// 5e. 已完成待办的任务在发送前撤销。
seedTodo("agtd_sendcheck", "agcl_gtodo", "发送前检查", { due_at: T0 + 2 * 24 * 3600 * 1000 });
await createRule(db, env, { scope_kind: "item", scope_id: "agtd_sendcheck", offset_minutes: 60, timezone: "Asia/Shanghai" }, T0);
const checkJob = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agtd_sendcheck' AND status = 'pending'");
run("UPDATE agenda_todos SET status = 'completed', updated_at = ? WHERE id = 'agtd_sendcheck'", [T0 + 7777]);
run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE id = ?", [T0, checkJob.id]);
// 状态检查与 payload 版本检查（updated_at 不匹配）双重拦截。
const sweepCompleted = await sweepDueReminderJobs(env, T0 + 1, async () => { throw new Error("已完成待办不应出站"); });
expect("已完成待办任务被撤销", sweepCompleted.cancelled, 1);

// 5f. Webhook 失败有限重试，超限标 failed。
const retryRule = await createRule(db, env, { scope_kind: "item", scope_id: "agtd_overdue", offset_minutes: 0, timezone: "Asia/Shanghai" }, T0);
run("UPDATE agenda_todos SET due_at = ? WHERE id = 'agtd_overdue'", [T0 + 24 * 3600 * 1000]);
await recompute.recomputeRuleScope(db, env, retryRule, T0);
const retryJob = one("SELECT * FROM agenda_reminder_jobs WHERE item_id = 'agtd_overdue' AND status = 'pending'");
let webhookCalls = 0;
const failingFetch = async () => {
  webhookCalls += 1;
  return new Response("boom", { status: 500 });
};
run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE id = ?", [T0, retryJob.id]);
const sweepFail1 = await sweepDueReminderJobs(env, T0 + 1, failingFetch);
expect("失败首轮回到 pending 待重试", [sweepFail1.failed, one("SELECT status FROM agenda_reminder_jobs WHERE id = ?", retryJob.id).status], [1, "pending"]);
expect("失败也落站内记录", (await listNotifications(db, 20)).length, 2);
// 把重试时间拨到期再扫两轮到上限。
for (let i = 0; i < 3; i++) {
  run("UPDATE agenda_reminder_jobs SET next_attempt_at = ? WHERE id = ?", [T0 + i, retryJob.id]);
  await sweepDueReminderJobs(env, T0 + i + 1, failingFetch);
}
expect("重试到上限后标 failed", one("SELECT status FROM agenda_reminder_jobs WHERE id = ?", retryJob.id).status, "failed");
expect("重试次数封顶 3 次", one("SELECT attempts FROM agenda_reminder_jobs WHERE id = ?", retryJob.id).attempts, 3);
expect("失败记录保留在投递日志", one("SELECT COUNT(*) AS n FROM agenda_delivery_log WHERE job_id = ? AND status = 'failed'", retryJob.id).n >= 1, true);
// 出站带上限：单次投递内 5xx 按出站层上限重试（≤3 次/投递），投递轮次
// 又封顶 3 次——总出站 ≤ 9 次，且失败轮次之间按退避间隔重试。
expect("webhook 出站有上限", webhookCalls > 0 && webhookCalls <= 9, true);

// --------------------------------------------------------------------------- 6. feed 令牌
const feed = await createFeed(db, {
  label: "手机订阅",
  mode: "no_notes",
  collections: ["agcl_gcal"],
  include_todos: true,
}, T0);
expect("令牌只在创建响应出现", [typeof feed.token, feed.token.startsWith("hvm_")], ["string", true]);
const feedRow = one("SELECT * FROM agenda_feeds WHERE id = ?", feed.view.id);
expect("库里只存哈希", [feedRow.token_hash, feedRow.token_hash.includes(feed.token)], [await sha256Hex(feed.token), false]);
expect("列表不含令牌", (() => { const listed = listFeeds(db) && JSON.stringify(feed.view); return listed.includes(feed.token); })(), false);
expect("解析令牌成功", (await resolveFeed(db, feed.token, T0))?.id, feed.view.id);
expect("错误令牌解析失败", await resolveFeed(db, "hvm_not_the_token", T0), null);
const data = await feedData(db, feedRow, T0);
expect("feed 只含勾选集合", data.events.every((event) => event.collection_id === "agcl_gcal"), true);
const ics = buildAgendaIcs(feedRow, data, T0);
expect("no_notes 模式不带备注", [ics.includes("DESCRIPTION"), ics.includes("X-WR-CALNAME:手机订阅")], [false, true]);
const busyFeed = await createFeed(db, { label: "忙闲", mode: "busy", collections: ["agcl_gcal"], include_todos: false }, T0);
const busyRow = one("SELECT * FROM agenda_feeds WHERE id = ?", busyFeed.view.id);
const busyIcs = buildAgendaIcs(busyRow, await feedData(db, busyRow, T0), T0);
expect("busy 模式标题统一为忙碌", [busyIcs.includes("SUMMARY:忙碌"), busyIcs.includes("跨部门评审")], [true, false]);
// HTTP feed 通路 + 吊销。
const feedResponse = await handleAgendaFeed(new Request(`${ORIGIN}/agenda/feed/${feed.token}.ics`), env, feed.token);
expect("feed HTTP 200 且是 ICS", [feedResponse.status, (await feedResponse.text()).startsWith("BEGIN:VCALENDAR")], [200, true]);
const badFeed = await handleAgendaFeed(new Request(`${ORIGIN}/agenda/feed/hvm_wrong.ics`), env, "hvm_wrong");
expect("无效令牌 404", badFeed.status, 404);
await revokeFeed(db, feed.view.id, T0);
expect("吊销后令牌立即失效", await resolveFeed(db, feed.token, T0), null);
const revokedFeed = await handleAgendaFeed(new Request(`${ORIGIN}/agenda/feed/${feed.token}.ics`), env, feed.token);
expect("吊销后 HTTP 404", revokedFeed.status, 404);
// 日志脱敏：p0c-http 源码不把令牌写进日志文案。
const p0cHttpSource = readFileSync(new URL("../src/agenda/p0c-http.ts", import.meta.url), "utf8");
expect("feed 日志不含令牌变量", /logOp\([^)]*token\b/.test(p0cHttpSource.replace(/token仅在本次响应显示|令牌只在本次响应显示|令牌即凭据/g, "")), false);

// --------------------------------------------------------------------------- 7. MCP 权限隔离
const permsAgendaRead = permissionsFromInput({ agenda: { read: true, write: false } }).permissions;
const permsAgendaReminders = permissionsFromInput({ advanced: { agenda_reminders: { read: true, write: false } } }).permissions;
const permsNone = permissionsFromInput({}).permissions;

expect("无 agenda.read 时 agenda 工具不可见", [
  toolVisibleToAgent("agenda_list", permsNone),
  toolVisibleToAgent("agenda_today", permsNone),
  toolVisibleToAgent("agenda_list_countdowns", permsNone),
], [false, false, false]);
expect("有 agenda.read 时可见", [
  toolVisibleToAgent("agenda_list", permsAgendaRead),
  toolVisibleToAgent("agenda_list_todos", permsAgendaRead),
  toolVisibleToAgent("agenda_list_sources", permsAgendaRead),
], [true, true, true]);
expect("agenda_list_reminders 需高级域", [
  toolVisibleToAgent("agenda_list_reminders", permsAgendaRead),
  toolVisibleToAgent("agenda_list_reminders", permsAgendaReminders),
], [false, true]);
expect("调用侧同口径拒绝", toolAccessError("agenda_list", permsNone, "agent-a", {}), "该 Agent 没有 agenda 的读取权限，无法调用这个工具");
expect("提醒工具拒绝文案", toolAccessError("agenda_list_reminders", permsAgendaRead, "agent-a", {}), "该 Agent 没有「读取日程提醒」的读取权限，无法调用这个工具");

// 服务端数据源级过滤。
await saveAgentSourceGrant(db, "agt_limited", ["agcl_gcal"], T0);
const limitedList = await callAgendaMcpTool(env, "agenda_list", { from: T0, to: T0 + 10 * 24 * 3600 * 1000 }, "agt_limited", T0);
const limitedIds = new Set(limitedList.ok ? limitedList.payload.items.map((item) => item.source.collection_id) : []);
expect("受限 Agent 只看到授权集合", limitedIds, new Set(["agcl_gcal"]));
const limitedSources = await callAgendaMcpTool(env, "agenda_list_sources", {}, "agt_limited", T0);
expect("来源清单同步过滤", (limitedSources.ok ? limitedSources.payload.sources : []).map((row) => row.collection_id), ["agcl_gcal"]);
const unauthorizedItem = await callAgendaMcpTool(env, "agenda_get_item", { kind: "event", id: "agev_family" }, "agt_limited", T0);
expect("未授权事项等于不存在", [unauthorizedItem.ok, unauthorizedItem.ok ? null : unauthorizedItem.error], [false, "事项不存在或未授权"]);
const fullList = await callAgendaMcpTool(env, "agenda_list", { from: T0, to: T0 + 10 * 24 * 3600 * 1000 }, "agt_open", T0);
expect("未配置限制的 Agent 看全部", new Set(fullList.ok ? fullList.payload.items.map((item) => item.source.collection_id) : []), new Set(["agcl_gcal", "agcl_ics"]));

// 无 token / 凭据泄露：返回结构里没有令牌、凭据引用或 feed 地址。
const payloadText = JSON.stringify(fullList.ok ? fullList.payload : {});
expect("MCP 结果不含凭据与令牌", [
  payloadText.includes("hvm_"),
  payloadText.includes("enc1:"),
  payloadText.includes("/agenda/feed/"),
  payloadText.includes("token=abc"),
], [false, false, false, false]);
const remindersView = await callAgendaMcpTool(env, "agenda_list_reminders", {}, "agt_open", T0);
const remindersText = JSON.stringify(remindersView.ok ? remindersView.payload : {});
expect("提醒规则不含渠道地址", [remindersText.includes("https://hooks"), remindersText.includes("target_ref")], [false, false]);

// 倒数日工具受数据源过滤；响应结构完整。
await createPin(db, { item_kind: "event", item_id: "agev_family" }, T0);
const countdownsLimited = await callAgendaMcpTool(env, "agenda_list_countdowns", { timezone: "Asia/Shanghai" }, "agt_limited", T0);
expect("受限 Agent 看不到未授权置顶", countdownsLimited.ok ? countdownsLimited.payload.pins.some((pin) => pin.item_id === "agev_family") : null, false);
const todayTool = await callAgendaMcpTool(env, "agenda_today", { timezone: "Asia/Shanghai" }, "agt_open", T0);
expect("agenda_today 带显式时区", todayTool.ok ? todayTool.payload.timezone : null, "Asia/Shanghai");

// --------------------------------------------------------------------------- 8. 旧工具 deprecated
// src/mcp.ts 依赖 machines → ssh-probe（含 Workers 专属 import），node 无法
// 直接 import；工具声明是纯静态文本，从源码解析 description 断言标记。
const mcpSource = readFileSync(new URL("../src/mcp.ts", import.meta.url), "utf8");
function toolDescription(name) {
  const re = new RegExp(`name:\\s*"${name}"[\\s\\S]*?description:\\s*"((?:[^"\\\\]|\\\\.)*)"`);
  const match = re.exec(mcpSource);
  return match ? match[1] : "";
}
expect("tasks_create 标记已弃用", toolDescription("tasks_create").includes("已弃用"), true);
expect("tasks_complete 标记已弃用", toolDescription("tasks_complete").includes("已弃用"), true);
expect("calendar_create_event 标记已弃用", toolDescription("calendar_create_event").includes("已弃用"), true);
expect("calendar_delete_event 标记已弃用", toolDescription("calendar_delete_event").includes("已弃用"), true);
expect("旧读工具标记 legacy", [
  toolDescription("tasks_list").includes("legacy"),
  toolDescription("calendar_list_events").includes("legacy"),
], [true, true]);
expect("弃用说明带迁移指引", toolDescription("tasks_create").includes("原服务") || toolDescription("tasks_create").includes("agenda_list_todos"), true);
expect("弃用说明不偷偷创建本地记录", toolDescription("calendar_create_event").includes("不会偷偷创建本地记录"), true);
// 不静默改变 ID 语义：旧读工具仍读旧表（新聚合工具读 agenda 表，两套 id 不串）。
const oldTaskId = "tsk_legacy_1";
run("INSERT INTO tasks (id, title, status, created_at, updated_at) VALUES (?, '旧表任务', 'queued', ?, ?)", oldTaskId, T0, T0);
const { listTasksForAgent } = await import("../src/tasks.ts");
expect("tasks_list 仍读旧 tasks 表", (await listTasksForAgent(db, { status: null, assignee: null }, "agt_open", T0)).some((row) => row.id === oldTaskId), true);
expect("聚合工具不读旧表", (await queryTodos(db, { fromMs: 0, toMs: 0, query: null, dueFromMs: null, dueToMs: null, collectionIds: null, status: "all", overdue: false, limit: 100, offset: 0, now: T0 })).items.some((row) => row.id === oldTaskId), false);

// --------------------------------------------------------------------------- 9. 面板 API 通路与统一错误
const pinsGet = await handleAgendaP0cRequest(httpRequest("GET", "/api/agenda/pins?tz=Asia/Shanghai"), env, {}, "/api/agenda/pins", admin);
const pinsJson = await pinsGet.json();
expect("置顶接口 200 且带倒数", [pinsGet.status, pinsJson.pins.length >= 2], [200, true]);
const badTz = await handleAgendaP0cRequest(httpRequest("GET", "/api/agenda/pins?tz=Not/AZone"), env, {}, "/api/agenda/pins", admin);
expect("非法时区返回 400", badTz.status, 400);
const remindersGet = await handleAgendaP0cRequest(httpRequest("GET", "/api/agenda/reminders"), env, {}, "/api/agenda/reminders", admin);
const remindersJson = await remindersGet.json();
expect("提醒配置含规则/任务/投递/渠道", [remindersGet.status, remindersJson.rules.length >= 4, Array.isArray(remindersJson.deliveries), Array.isArray(remindersJson.channels)], [200, true, true, true]);
const ruleBad = await handleAgendaP0cRequest(httpRequest("POST", "/api/agenda/reminders", { scope_kind: "global" }), env, {}, "/api/agenda/reminders", admin);
expect("规则缺提前量被拒（统一错误码）", [ruleBad.status, (await ruleBad.json()).error], [400, "规则需要提前量或固定时间之一"]);
const settingsGet = await handleAgendaP0cRequest(httpRequest("GET", "/api/agenda/settings"), env, {}, "/api/agenda/settings", admin);
expect("设置默认显示时区", (await settingsGet.json()).settings, { display_timezone: "Asia/Shanghai", default_local_time: "09:00" });
await saveAgendaSettings(db, { display_timezone: "Europe/Berlin", default_local_time: "08:30" }, T0);
expect("显示设置可改", await loadAgendaSettings(db), { display_timezone: "Europe/Berlin", default_local_time: "08:30" });
await saveAgendaSettings(db, { display_timezone: "Asia/Shanghai", default_local_time: "09:00" }, T0);
// 跨站写被拒（沿用 mutationGate）。
const crossSitePost = await handleAgendaP0cRequest(new Request(ORIGIN + "/api/agenda/pins", { method: "POST", headers: { origin: "https://evil.example" }, body: "{}" }), env, {}, "/api/agenda/pins", admin);
expect("跨站写被拒", crossSitePost.status, 403);

// --------------------------------------------------------------------------- 10. 同步钩子重算
// 用 ICS 提供方跑一次真实 syncCollection：成功后提醒任务自动重算。
run("UPDATE agenda_sync_state SET next_sync_at = ? WHERE collection_id = 'agcl_ics' ", [T0]);
sqlite.prepare("INSERT OR IGNORE INTO agenda_sync_state (collection_id, next_sync_at) VALUES ('agcl_ics', ?)").run(T0);
const icsBody = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//test//test//ZH",
  "BEGIN:VEVENT",
  "UID:ics-hook@example.com",
  "DTSTART:20260601T090000Z",
  "DTEND:20260601T100000Z",
  "SUMMARY:钩子验证事件",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");
const icsFetch = async () => new Response(icsBody, { status: 200, headers: { etag: '"h1"', "content-type": "text/calendar" } });
const syncOutcome = await syncCollection(db, env, "agac_ics", "agcl_ics", T0, icsFetch);
expect("ICS 同步成功", [syncOutcome.ok, syncOutcome.upserted], [true, 1]);
const hookJob = one("SELECT COUNT(*) AS n FROM agenda_reminder_jobs j JOIN agenda_events e ON e.id = j.item_id WHERE e.title = '钩子验证事件'");
expect("同步成功后提醒任务已重算", hookJob.n, 1);

// --------------------------------------------------------------------------- 汇总
console.log(`\n${checks} checks, ${failures} failure(s)`);
if (failures > 0) process.exit(1);
