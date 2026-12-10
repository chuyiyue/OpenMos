#!/usr/bin/env node
// Agenda P0-A 验收断言：真实 src/agenda 代码 + node:sqlite 内存 D1，
// 按顺序应用迁移 0006（旧镜像表）与 0079（agenda 模型）。
//
// 覆盖（方案 §14 P0-A 验收项）：
//   1. 现有订阅迁移：旧 mirror 日历 → agenda 账户/集合/同步状态；幂等重复
//      迁移不产生重复行；凭据只存 enc1: 密文，不含明文 URL；不写旧表。
//   2. 重复同步无重复：同一订阅同步两次（含 304 未变更路径与再拉全量路径）
//      事件行数不变、唯一键成立；例外行回填 recurrence_of 且不重复。
//   3. 失败保留缓存：5xx/网络错误/401/403/429 失败后缓存原样保留，
//      failure_count 递增、next_sync_at 退避、租约释放；401 标记 reauth、
//      403 标记 forbidden；429 按 Retry-After 重试后成功。
//   4. 完整快照 generation：快照成功才标记缺失删除；快照变短后旧事件被
//      墓碑；失败后不墓碑。
//   5. 并发租约：同集合并发同步只有一方拿租约，另一方让位。
//   6. SSRF：内网/环回/元数据/非 https/奇怪 IP 编码全部拒绝；合法 https
//      地址与安全重定向放行，重定向到内网拒绝。
//
// 全过以 0 退出；任一断言失败以 1 退出。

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

// P1 起 schema 追加 0083（capability 列）；回归脚本按最新迁移跑。
for (const name of ["0006_calendar.sql", "0079_agenda.sql", "0083_agenda_p1.sql"]) {
  sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
}

// --------------------------------------------------------------------------- 环境
// VAULT_KEY：32 字节随机密钥的 base64url 形态（真实部署放 Workers Secrets）。
const keyBytes = new Uint8Array(32);
globalThis.crypto.getRandomValues(keyBytes);
const VAULT_KEY = Buffer.from(keyBytes).toString("base64url");
const env = { DB: db, VAULT_KEY };

const {
  migrateLegacyAgenda,
} = await import("../src/agenda/migrate.ts");
const { syncCollection, sweepDueAgendaSyncs } = await import("../src/agenda/sync.ts");
const { assertSafeHttpsUrl, agendaFetchSafe } = await import("../src/agenda/http.ts");
const { getProvider, listProviderDescriptors } = await import("../src/agenda/providers/registry.ts");
const { normalizedEventOf } = await import("../src/agenda/providers/ics.ts");
const { sealCredential, revealCredential } = await import("../src/agenda/credentials.ts");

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

async function expectThrow(label, fn, predicate) {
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

// --------------------------------------------------------------------------- 夹具
const ICS_BODY = [
  "BEGIN:VCALENDAR",
  "VERSION:2.0",
  "PRODID:-//Test//Cal//CN",
  "X-WR-CALNAME:测试日历",
  "BEGIN:VEVENT",
  "UID:evt-a@example.com",
  "DTSTART:20260601T090000Z",
  "DTEND:20260601T100000Z",
  "SUMMARY:例会",
  "LOCATION:会议室",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-b@example.com",
  "DTSTART:20260701T120000Z",
  "DTEND:20260701T130000Z",
  "SUMMARY:月度总结",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-r@example.com",
  "DTSTART:20260801T090000Z",
  "DTEND:20260801T100000Z",
  "RRULE:FREQ=DAILY;COUNT=5",
  "SUMMARY:每日站会",
  "END:VEVENT",
  "BEGIN:VEVENT",
  "UID:evt-r@example.com",
  "RECURRENCE-ID:20260802T090000Z",
  "DTSTART:20260802T110000Z",
  "DTEND:20260802T120000Z",
  "SUMMARY:每日站会（改期）",
  "END:VEVENT",
  "END:VCALENDAR",
  "",
].join("\r\n");

const responseOf = (body, headers = {}) =>
  new Response(body, { status: 200, headers: { etag: '"v1"', "content-type": "text/calendar", ...headers } });

const SOURCE_URL = "https://calendar.example.com/feed.ics?token=abc123";

function seedLegacyMirror(name, url) {
  const now = 1760000000000;
  sqlite
    .prepare(
      "INSERT INTO calendars (id, name, color, kind, source_url, timezone, ctag, is_default, created_by, created_at, updated_at) VALUES (?, ?, '#CC785C', 'mirror', ?, 'Asia/Shanghai', 1, 0, 'seed', ?, ?)",
    )
    .run(name, name, url, now, now);
  return one("SELECT * FROM calendars WHERE id = ?", name);
}

function agendaRowsOfCalendar(calId) {
  return {
    account: one("SELECT * FROM agenda_accounts WHERE remote_account_id = ?", "legacy-mirror:" + calId),
    collection: one(
      "SELECT * FROM agenda_collections WHERE remote_id = ?",
      "legacy:" + calId,
    ),
    state: null,
  };
}

const T0 = 1780000000000; // 固定基准时刻，测试不依赖真实时钟（除退避抖动外）
// 例外的 RECURRENCE-ID：20260802T090000Z 对应的毫秒。
const REC_MS = Date.UTC(2026, 7, 2, 9, 0, 0);

async function collectionFixture(cal) {
  const fixture = agendaRowsOfCalendar(cal.id);
  fixture.state = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fixture.collection.id);
  return fixture;
}

// --------------------------------------------------------------------------- 1. 迁移
const legacyCal = seedLegacyMirror("cal_mirror_seed", SOURCE_URL);

const report1 = await migrateLegacyAgenda(env, T0);
expect("迁移首轮：1 个旧镜像", report1.migrated, 1);

const fx = await collectionFixture(legacyCal);
expect("账户已建（ics 提供方）", fx.account.provider, "ics");
expect("集合是日历且启用", [fx.collection.kind, fx.collection.enabled], ["calendar", 1]);
expect("同步状态已建且到期", [fx.state != null, fx.state.next_sync_at], [true, T0]);
expect("凭据是 enc1: 信封", fx.account.credential_ref.startsWith("enc1:"), true);
expect("密文不含明文地址", fx.account.credential_ref.includes("token=abc123"), false);
expect("明文可解回原地址", await revealCredential(env, fx.account.credential_ref), SOURCE_URL);

// 幂等：重复迁移不产生重复行，也不动旧表。
const beforeCounts = {
  accounts: one("SELECT COUNT(*) AS n FROM agenda_accounts").n,
  collections: one("SELECT COUNT(*) AS n FROM agenda_collections").n,
  meta: one("SELECT COUNT(*) AS n FROM agenda_meta").n,
  legacyRow: one("SELECT * FROM calendars WHERE id = 'cal_mirror_seed'"),
};
const report2 = await migrateLegacyAgenda(env, T0 + 1000);
expect("迁移重跑：无新增、全部跳过", report2, { migrated: 0, skipped: 1, pending: 0 });
expect("重跑后账户数不变", one("SELECT COUNT(*) AS n FROM agenda_accounts").n, beforeCounts.accounts);
expect("重跑后集合数不变", one("SELECT COUNT(*) AS n FROM agenda_collections").n, beforeCounts.collections);
expect("重跑后标记数不变", one("SELECT COUNT(*) AS n FROM agenda_meta").n, beforeCounts.meta);
expect("旧表行未被改动", one("SELECT * FROM calendars WHERE id = 'cal_mirror_seed'"), beforeCounts.legacyRow);

// VAULT_KEY 缺失：不迁移、不写标记（pending 留待密钥配好）。
const envNoKey = { DB: db };
seedLegacyMirror("cal_mirror_nokey", "https://calendar.example.com/nokey.ics");
const report3 = await migrateLegacyAgenda(envNoKey, T0);
expect("缺 VAULT_KEY：留待不迁移", report3.pending >= 1, true);
expect("缺 VAULT_KEY：不落明文凭据", one("SELECT COUNT(*) AS n FROM agenda_accounts WHERE credential_ref LIKE '%nokey.ics%'").n, 0);

// --------------------------------------------------------------------------- 2. 同步无重复
let fetchCalls = 0;
const fetchOk = async () => {
  fetchCalls += 1;
  return responseOf(ICS_BODY);
};

const outcome1 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0, fetchOk);
expect("首轮全量同步成功", outcome1, {
  collectionId: fx.collection.id,
  ok: true,
  upserted: 4,
  deleted: 0,
});
expect("事件落库 4 行（2 普通 + 1 主事件 + 1 例外）", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 4);
expect("例外行回填 recurrence_of", one(
  "SELECT COUNT(*) AS n FROM agenda_events e JOIN agenda_events m ON e.recurrence_of = m.id WHERE e.remote_key = ? AND m.remote_key = 'evt-r@example.com|m'",
  "evt-r@example.com|" + REC_MS,
).n, 1);

const state1 = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fx.collection.id);
expect("游标提交：etag 与 last_success_at 落位", [state1.etag, state1.last_success_at], ['"v1"', T0]);
expect("失败计数清零", state1.failure_count, 0);
expect("租约已释放", state1.lease_until, null);
expect("账户 auth_status 置 ok", one("SELECT auth_status FROM agenda_accounts WHERE id = ?", fx.account.id).auth_status, "ok");

// 第二轮：304 未变更 → 不重复、不提升 generation。
const fetch304 = async () => new Response(null, { status: 304 });
const outcome2 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 60_000, fetch304);
expect("304 未变更成功", [outcome2.ok, outcome2.unchanged], [true, true]);
expect("304 后事件数不变", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 4);

// 第三轮：源变了（etag v2，内容同）→ 全量重拉，幂等 upsert 不产生重复。
const fetchV2 = async () => responseOf(ICS_BODY, { etag: '"v2"' });
const outcome3 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 120_000, fetchV2);
expect("重拉全量成功", outcome3.ok, true);
expect("重拉后事件数仍为 4（重复同步无重复）", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 4);
expect("唯一键约束成立（按 remote_key 计数）", one("SELECT COUNT(*) AS n FROM (SELECT remote_key FROM agenda_events GROUP BY collection_id, remote_key HAVING COUNT(*) > 1)").n, 0);
const state3 = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fx.collection.id);
// v1 快照 generation=1；304 不提升；v2 完整快照再 +1 → 2。
expect("generation 随完整快照提升（304 不提升）", state3.generation, 2);
expect("etag 更新为 v2", state3.etag, '"v2"');

// --------------------------------------------------------------------------- 4. generation 缺失删除
const SHORT_BODY = ICS_BODY.replace(
  /BEGIN:VEVENT\r\nUID:evt-b@example\.com[\s\S]*?END:VEVENT\r\n/,
  "",
); // 只保留 evt-a、主事件与例外
const fetchShort = async () => responseOf(SHORT_BODY, { etag: '"v3"' });
const outcome4 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 180_000, fetchShort);
expect("短快照同步成功且有缺失删除", [outcome4.ok, outcome4.deleted], [true, 1]);
expect("被移除的事件被墓碑", one("SELECT deleted_at IS NOT NULL AS gone FROM agenda_events WHERE remote_key = 'evt-b@example.com|m'").gone, 1);
expect("其余事件仍在", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 3);

// --------------------------------------------------------------------------- 3. 失败保留缓存
const fetch500 = async () => new Response("boom", { status: 500 });
const liveBefore = rows("SELECT id, title, starts_at, updated_at FROM agenda_events ORDER BY id");
const stateBefore = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fx.collection.id);

const outcome5 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 240_000, fetch500);
expect("5xx 同步失败", [outcome5.ok, outcome5.errorCode], [false, "server"]);
expect("失败后缓存原样保留", rows("SELECT id, title, starts_at, updated_at FROM agenda_events ORDER BY id"), liveBefore);
const state5 = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fx.collection.id);
expect("failure_count 递增", state5.failure_count, stateBefore.failure_count + 1);
expect("错误码记录", state5.error_code, "server");
expect("退避推迟 next_sync_at", state5.next_sync_at > T0 + 240_000, true);
expect("租约释放", state5.lease_until, null);
expect("last_success_at 未被失败覆盖", state5.last_success_at, stateBefore.last_success_at);

// 网络错误同样保留缓存。
const fetchDead = async () => {
  throw new Error("connection reset");
};
const outcome6 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 300_000, fetchDead);
expect("网络错误同步失败", [outcome6.ok, outcome6.errorCode], [false, "network"]);
expect("网络错误后缓存仍在", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 3);

// 401：提示重新授权，账户标记 reauth。
const fetch401 = async () => new Response("denied", { status: 401 });
const outcome7 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 360_000, fetch401);
expect("401 同步失败", [outcome7.ok, outcome7.errorCode], [false, "auth"]);
expect("账户标记 reauth", one("SELECT auth_status FROM agenda_accounts WHERE id = ?", fx.account.id).auth_status, "reauth");

// 403：权限不足，标记 forbidden。
const fetch403 = async () => new Response("nope", { status: 403 });
const outcome8 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 420_000, fetch403);
expect("403 同步失败", [outcome8.ok, outcome8.errorCode], [false, "forbidden"]);
expect("账户标记 forbidden", one("SELECT auth_status FROM agenda_accounts WHERE id = ?", fx.account.id).auth_status, "forbidden");

// 429：尊重 Retry-After 重试，第二次成功。
let rateCalls = 0;
const fetch429 = async () => {
  rateCalls += 1;
  if (rateCalls === 1) return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
  return responseOf(ICS_BODY, { etag: '"v4"' });
};
const outcome9 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 480_000, fetch429);
expect("429 后重试成功", [outcome9.ok, rateCalls], [true, 2]);

// 429 三连：按 Retry-After 重试耗尽后失败，退避至少 30 分钟。
let rateCalls2 = 0;
const fetch429Always = async () => {
  rateCalls2 += 1;
  return new Response("slow down", { status: 429, headers: { "retry-after": "0" } });
};
const outcome10 = await syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 540_000, fetch429Always);
expect("429 重试带上限（3 次）后失败", [outcome10.ok, outcome10.errorCode, rateCalls2], [false, "rate_limited", 3]);
const state10 = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fx.collection.id);
expect("限流退避 ≥ 30 分钟", state10.next_sync_at >= T0 + 540_000 + 30 * 60 * 1000, true);
expect("限流失败仍保留缓存", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 4);

// --------------------------------------------------------------------------- 5. 并发租约
let slowCalls = 0;
const fetchSlow = async () => {
  slowCalls += 1;
  await new Promise((resolve) => setTimeout(resolve, 50));
  return responseOf(ICS_BODY, { etag: '"v5"' });
};
const [concurrentA, concurrentB] = await Promise.all([
  syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 600_000, fetchSlow),
  syncCollection(db, env, fx.account.id, fx.collection.id, T0 + 600_000, fetchSlow),
]);
const skipped = [concurrentA, concurrentB].filter((o) => o.skipped).length;
expect("并发同步只有一方执行（另一方让位）", [skipped, slowCalls], [1, 1]);
expect("并发后事件数不变", one("SELECT COUNT(*) AS n FROM agenda_events WHERE deleted_at IS NULL").n, 4);

// 扫描入口：把 next_sync_at 拨到到期，验证 sweep 会处理、未到期不重复。
sqlite.prepare("UPDATE agenda_sync_state SET next_sync_at = ? WHERE collection_id = ?").run(T0 + 700_000, fx.collection.id);
const sweep1 = await sweepDueAgendaSyncs(env, T0 + 700_000, fetchOk);
expect("扫描处理了 1 个到期集合", sweep1.synced, 1);
const stateSweep = one("SELECT * FROM agenda_sync_state WHERE collection_id = ?", fx.collection.id);
expect("扫描后 next_sync_at 推后", stateSweep.next_sync_at > T0 + 700_000, true);
const sweep2 = await sweepDueAgendaSyncs(env, T0 + 700_001, fetchOk);
expect("未到期集合不再扫描", sweep2.synced, 0);

// --------------------------------------------------------------------------- 6. SSRF
expectThrow("http 被拒", () => assertSafeHttpsUrl("http://example.com/a.ics"), (e) => e.message.includes("https"));
expectThrow("localhost 被拒", () => assertSafeHttpsUrl("https://localhost/a.ics"), () => true);
expectThrow("127.0.0.1 被拒", () => assertSafeHttpsUrl("https://127.0.0.1/a.ics"), () => true);
expectThrow("169.254.169.254 被拒", () => assertSafeHttpsUrl("https://169.254.169.254/latest/meta"), () => true);
expectThrow("192.168 地址被拒", () => assertSafeHttpsUrl("https://192.168.1.10/a.ics"), () => true);
expectThrow("172.16 地址被拒", () => assertSafeHttpsUrl("https://172.16.0.5/a.ics"), () => true);
expectThrow("CGNAT 100.64 被拒", () => assertSafeHttpsUrl("https://100.64.0.1/a.ics"), () => true);
expectThrow("公网 IPv4 字面量也被拒", () => assertSafeHttpsUrl("https://1.1.1.1/a.ics"), () => true);
expectThrow("IPv6 环回被拒", () => assertSafeHttpsUrl("https://[::1]/a.ics"), () => true);
expectThrow("IPv6 映射 IPv4 内网被拒", () => assertSafeHttpsUrl("https://[::ffff:127.0.0.1]/a.ics"), () => true);
expectThrow("metadata.google.internal 被拒", () => assertSafeHttpsUrl("https://metadata.google.internal/compute/v1"), () => true);
expectThrow("十进制 IP 编码被拒", () => assertSafeHttpsUrl("https://2130706433/a.ics"), () => true);
expectThrow("十六进制 IP 编码被拒", () => assertSafeHttpsUrl("https://0x7f.0.0.1/a.ics"), () => true);
expectThrow("userinfo 被拒", () => assertSafeHttpsUrl("https://user:pass@example.com/a.ics"), () => true);
expectThrow("非 443 端口被拒", () => assertSafeHttpsUrl("https://example.com:8443/a.ics"), () => true);
expect("合法 https 地址放行", assertSafeHttpsUrl(SOURCE_URL).host, "calendar.example.com");

// 重定向：安全跳转放行，跳内网拒绝。
const redirectSafe = agendaFetchSafe("https://a.example.com/x.ics", {}, {
  fetchImpl: async (url) => {
    if (url.startsWith("https://a.example.com")) {
      return new Response(null, { status: 302, headers: { location: "https://b.example.com/y.ics" } });
    }
    return responseOf(ICS_BODY);
  },
});
expect("安全重定向跟随", (await redirectSafe).response.status, 200);

const redirectPrivate = agendaFetchSafe("https://a.example.com/x.ics", {}, {
  fetchImpl: async () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/y.ics" } }),
});
expectThrow("重定向到内网被拒", () => redirectPrivate, () => true);

// --------------------------------------------------------------------------- Registry
const descriptors = listProviderDescriptors();
// P0-B 起内置 google / microsoft；P1 起内置 caldav / todoist（断言随注册表扩展更新）。
expect("注册表声明内置适配器", descriptors.map((d) => d.id).sort(), ["caldav", "google", "ics", "microsoft", "ticktick", "todoist"]);
expect("ics 能力声明", descriptors[0].capabilities, { calendar: true, todos: false, incremental: false, webhook: false });
expect("配置表单字段含密文订阅地址", descriptors[0].configFields.map((f) => [f.key, f.secret]), [["source_url", true]]);
expect("getProvider(ics) 返回适配器", getProvider("ics") != null, true);
expect("getProvider(未知) 为空", getProvider("nope"), null);

// 标准化：缺 UID 的事件用内容指纹兜底键。
const noUid = normalizedEventOf({
  uid: "",
  title: "无 UID 事件",
  description: null,
  location: null,
  startsAt: 1780000000000,
  endsAt: 1780003600000,
  tzid: "UTC",
  allDay: false,
  rrule: null,
  exdates: [],
  rdates: [],
  recurrenceId: null,
  status: "confirmed",
});
expect("缺 UID 走指纹键", noUid.remoteKey.startsWith("no-uid:1780000000000:无 UID 事件|"), true);

// 密封往返。
const sealed = await sealCredential(env, "https://secret.example.com/x");
expect("密封信封前缀", sealed.startsWith("enc1:"), true);
expect("解密往返一致", await revealCredential(env, sealed), "https://secret.example.com/x");
expect("非信封引用不解密", await revealCredential(env, "ref:oauth-module/42"), null);

// ---------------------------------------------------------------------------
console.log(`\n${checks} checks, ${failures} failure(s)`);
process.exit(failures === 0 ? 0 : 1);
