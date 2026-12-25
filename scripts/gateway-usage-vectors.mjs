#!/usr/bin/env node
// 模型用量（tokens.ci）与网关密钥口的向量。
//
//   node scripts/gateway-usage-vectors.mjs
//
// 覆盖 src/gateway-usage.ts 与 src/vault.ts 网关公开视图的纯行为：
//   · 三节解析：stats 八个字段、daily 按 date、models 按 model
//   · 周期映射：all 打基础路径，week/month 打 /stats?period=…，daily 跟 period
//   · 缓存：同一 URL 60 秒内只出站一次；并发请求共用同一个 pending
//   · 失败降级：拿到过数据后失败 → stale=true 且保留上次数据；从没拿到 → data=null
//   · 出站纪律：4 秒超时 AbortSignal、redirect:error、响应上限、非 200 不解析
//   · 账号名：系统设置 tokens_ci_user；非法值回退 chuyiyue
//   · 周期参数校验：非法 period 400
//   · 网关公开视图只带 has_key，不带任何密钥片段
//
// 出站用全局 fetch 的桩，不触网。

import { register } from "node:module";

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

const usage = await import("../src/gateway-usage.ts");

let pass = 0;
let fail = 0;
function eq(label, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log("ok   " + label + " = " + a);
  } else {
    fail++;
    console.error("FAIL " + label + "\n  got      " + a + "\n  expected " + e);
  }
}

// ---- fetch 桩 -------------------------------------------------------------

const calls = [];
let responder = () => new Response("{}", { status: 500 });

globalThis.fetch = async (url, init) => {
  calls.push({ url: String(url), init });
  return responder(String(url), init);
};

// 每个块都从空缓存起：模块级缓存跨请求复用，这里显式清掉，
// 免得上一块的成功数据让本块的「从未成功过」路径失真。
function reset() {
  calls.length = 0;
  usage.resetUsageCache();
  responder = () => new Response("{}", { status: 500 });
}

const STATS = {
  dateRange: { start: "2026-01-01", end: "2026-12-23" },
  updatedAt: "2026-12-23T01:00:00.000Z",
  stats: {
    totalTokens: 1234567,
    totalCost: 12.3456,
    inputTokens: 800000,
    outputTokens: 200000,
    cacheReadTokens: 100000,
    cacheWriteTokens: 50000,
    reasoningTokens: 84767,
    activeDays: 200,
  },
};
const DAILY = {
  dateRange: { start: "2026-11-24", end: "2026-12-23" },
  updatedAt: "2026-12-23T01:00:00.000Z",
  daily: [
    { date: "2026-12-22", tokens: 4200, cost: 0.42 },
    { date: "2026-12-21", tokens: 3100, cost: 0.31 },
  ],
};
const MODELS = {
  updatedAt: "2026-12-23T01:00:00.000Z",
  models: [
    { model: "mistral-large", tokens: 900000, cost: 9.5 },
    { model: "codestral", tokens: 334567, cost: 2.8456 },
  ],
};

function okJson(payload) {
  return () => new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

// 把缓存条目的过期时间推到过去：模块自己 60 秒才过期，向量里等不起。
function expireCache() {
  usage.expireUsageCacheForTests();
}

function routePlans(plans) {
  responder = (url) => {
    for (const [fragment, plan] of plans) {
      if (url.includes(fragment)) return plan(url);
    }
    return new Response("{}", { status: 404 });
  };
}

function fakeDb(meta = {}) {
  return {
    prepare(sql) {
      return {
        bind(key) {
          return {
            async first() {
              return Object.prototype.hasOwnProperty.call(meta, key) ? { value: meta[key] } : null;
            },
            async run() { return {}; },
          };
        },
      };
    },
  };
}

function get(path, meta = {}) {
  return usage.handleGatewayUsage(new Request("https://panel.test" + path), { DB: fakeDb(meta) });
}

// ---- 1. 解析与周期映射 -----------------------------------------------------

{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["", okJson(STATS)],
  ]);
  const res = await get("/api/vault/gateway-usage?period=all", {});
  const body = await res.json();
  eq("all 状态", res.status, 200);
  eq("all ok", body.ok, true);
  eq("all 账号", body.username, "chuyiyue");
  eq("all 周期回显", body.period, "all");
  eq("stats 八个字段齐全", Object.keys(body.stats.data.stats).sort(), [
    "activeDays",
    "cacheReadTokens",
    "cacheWriteTokens",
    "inputTokens",
    "outputTokens",
    "reasoningTokens",
    "totalCost",
    "totalTokens",
  ]);
  eq("stats 总 Token", body.stats.data.stats.totalTokens, 1234567);
  eq("stats 费用", body.stats.data.stats.totalCost, 12.3456);
  eq("stats dateRange", body.stats.data.dateRange, { start: "2026-01-01", end: "2026-12-23" });
  eq("stats updatedAt", body.stats.data.updatedAt, "2026-12-23T01:00:00.000Z");
  eq("daily 行按 date 取标签", body.daily.data.rows[0], { label: "2026-12-22", tokens: 4200, cost: 0.42 });
  eq("models 行按 model 取标签", body.models.data.rows[0], { label: "mistral-large", tokens: 900000, cost: 9.5 });
  eq("all 打基础用户路径", calls.some((c) => c.url === "https://tokens.ci/api/v1/users/chuyiyue"), true);
  eq("all 不出现 /stats", calls.some((c) => c.url.includes("/stats")), false);
  eq("出站带 accept json", calls[0].init.headers.accept, "application/json");
  // workerd 不认 "error"（要 fetch_redirect_error 兼容标志），项目统一用
  // "manual" 并在解析前显式拒绝 3xx。
  eq("出站不跟随重定向", calls[0].init.redirect, "manual");
  eq("出站带超时信号", calls[0].init.signal instanceof AbortSignal, true);
}

{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["/stats", okJson(STATS)],
  ]);
  const res = await get("/api/vault/gateway-usage?period=week", {});
  eq("week 状态", res.status, 200);
  eq("week 打 /stats?period=week", calls.some((c) => c.url.endsWith("/stats?period=week")), true);
  eq("week 的 daily 也跟 period", calls.some((c) => c.url.includes("/daily?period=week")), true);
}

{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["/stats", okJson(STATS)],
  ]);
  await get("/api/vault/gateway-usage?period=month", {});
  eq("month 打 /stats?period=month", calls.some((c) => c.url.endsWith("/stats?period=month")), true);
}

// ---- 2. 周期校验 -----------------------------------------------------------

{
  reset();
  const res = await get("/api/vault/gateway-usage?period=year", {});
  const body = await res.json();
  eq("非法 period 状态", res.status, 400);
  eq("非法 period 不编数据", body.ok, false);
  eq("非法 period 零出站", calls.length, 0);
}

{
  reset();
  const res = await usage.handleGatewayUsage(
    new Request("https://panel.test/api/vault/gateway-usage", { method: "POST" }),
    {},
  );
  eq("非 GET 状态", res.status, 405);
}

// ---- 3. 缓存 ---------------------------------------------------------------

{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["", okJson(STATS)],
  ]);
  const first = await get("/api/vault/gateway-usage?period=all", {});
  await first.json();
  const afterFirst = calls.length;
  eq("首轮三节各出站一次", afterFirst, 3);
  const second = await get("/api/vault/gateway-usage?period=all", {});
  await second.json();
  eq("60 秒内二次请求零出站", calls.length, afterFirst);

  // 并发：两个请求同时进来，同一条 URL 只应该有一个 pending 出站。
  reset();
  const [a, b] = await Promise.all([
    get("/api/vault/gateway-usage?period=week", {}),
    get("/api/vault/gateway-usage?period=week", {}),
  ]);
  await Promise.all([a.json(), b.json()]);
  eq("并发同期只出一轮（3 节各一次）", calls.length, 3);
}

// ---- 4. 失败降级 -----------------------------------------------------------

// 先成功一次把 month 灌进缓存，再让出站全失败：必须给上次数据 + stale。
{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["", okJson(STATS)],
  ]);
  await (await get("/api/vault/gateway-usage?period=month", {})).json();
  // 让缓存立即过期（正常是 60 秒后），才能走到「刷新失败但手上有旧数据」。
  expireCache();
  calls.length = 0;
  responder = () => new Response("upstream down", { status: 502 });
  const res = await get("/api/vault/gateway-usage?period=month", {});
  const body = await res.json();
  eq("失败时仍返回 ok", body.ok, true);
  eq("失败时保留上次 stats", body.stats.data.stats.totalTokens, 1234567);
  eq("保留数据标 stale", body.stats.stale, true);
}

{
  reset();
  responder = () => new Response("nope", { status: 503 });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("从未成功过时 stats 为空", body.stats.data, null);
  eq("从未成功过时不标 stale", body.stats.stale, false);
  eq("空态不编造用户名以外的数据", body.username, "chuyiyue");
}

// ---- 5. 脏数据与出站上限 ---------------------------------------------------

{
  reset();
  responder = okJson({ stats: { totalTokens: "many" } });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("脏 stats 当失败处理", body.stats.data, null);
}

{
  reset();
  responder = okJson({ stats: null });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("stats 缺失当失败处理", body.stats.data, null);
}

{
  reset();
  responder = () => new Response(JSON.stringify({ daily: [{ date: "2026-12-22", tokens: -1, cost: 0 }] }), {
    status: 200,
  });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("负数当失败处理", body.daily.data, null);
}

{
  reset();
  // 声明长度超过 256 KB：读取层在解析前就拒绝，不把大响应读进内存。
  responder = () => new Response("{}", {
    status: 200,
    headers: { "content-length": String(300 * 1024) },
  });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("超大响应被拒绝", body.stats.data, null);
}

{
  reset();
  // 3xx 一律当失败：不解析跳转页，也不把别处的 JSON 当用量。
  responder = () => new Response('{"stats":{"totalTokens":1}}', {
    status: 302,
    headers: { location: "https://evil.example.test/usage" },
  });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("3xx 当失败处理", body.stats.data, null);
  eq("3xx 不跟随到别的主机", calls.every((c) => c.url.startsWith("https://tokens.ci/")), true);
}

{
  reset();
  responder = () => {
    const res = new Response('{"stats":{"totalTokens":1}}', { status: 200 });
    Object.defineProperty(res, "type", { value: "opaqueredirect" });
    return res;
  };
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("不透明重定向当失败处理", body.stats.data, null);
}

{
  reset();
  responder = okJson({ updatedAt: "not-a-date", stats: {
    totalTokens: 1, totalCost: 0, inputTokens: 0, outputTokens: 0,
    cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, activeDays: 1,
  } });
  const res = await get("/api/vault/gateway-usage?period=week", {});
  const body = await res.json();
  eq("非法 updatedAt 置空", body.stats.data.updatedAt, null);
}

// ---- 6. 账号名配置 ---------------------------------------------------------

{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["", okJson(STATS)],
  ]);
  const res = await get("/api/vault/gateway-usage?period=all", { tokens_ci_user: "someone-else" });
  const body = await res.json();
  eq("系统设置账号生效", body.username, "someone-else");
  eq("出站路径用配置的账号", calls.some((c) => c.url.includes("/users/someone-else")), true);
}

{
  reset();
  routePlans([
    ["/daily", okJson(DAILY)],
    ["/models", okJson(MODELS)],
    ["", okJson(STATS)],
  ]);
  const res = await get("/api/vault/gateway-usage?period=all", { tokens_ci_user: "../evil path" });
  const body = await res.json();
  eq("非法账号名回退默认", body.username, "chuyiyue");
  eq("非法账号名不进 URL", calls.every((c) => !c.url.includes("evil")), true);
}

// ---- 7. 网关公开视图不含密钥 ----------------------------------------------

{
  const { gatewayPublic, cleanGatewayKind } = await import("../src/vault.ts");
  const view = gatewayPublic({
    id: "gw_1",
    name: "Workers AI",
    base_url: "https://gw.example.test",
    key_enc: "enc1:abcdef",
    status: "active",
    group_id: null,
    created_at: 1,
    updated_at: 2,
  });
  eq("公开视图键集合", Object.keys(view).sort(), [
    "account",
    "base_url",
    "created_at",
    "group_id",
    "has_key",
    "id",
    "kind",
    "name",
    "status",
    "updated_at",
  ]);
  // 存量行没有 kind（0096 之前）一律算渠道；只有显式 cli 才是 CLI。
  eq("存量行默认渠道", view.kind, "api");
  eq("存量行账号为空", view.account, "");
  eq("cli 行保留", gatewayPublic({ ...view, kind: "cli", account: "a@b.c", key_enc: "x" }).kind, "cli");
  eq("非法 kind 回退渠道", cleanGatewayKind("bogus", "api"), "api");
  eq("非法 kind 更新时保留原值", cleanGatewayKind("bogus", "cli"), "cli");
  eq("公开视图只有 has_key", view.has_key, true);
  eq("公开视图不含密文", JSON.stringify(view).includes("enc1:"), false);
  eq("公开视图不含尾号字段", Object.keys(view).some((k) => k.includes("tail")), false);
}

console.log("\ngateway usage vectors: " + pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
