#!/usr/bin/env node
// 文件收集 + 通知中心向量：假 R2 + 假 D1（node:sqlite 全迁移）+ 假 OnPush。
// 验创建/密码/上传白名单与魔数/超限/轮换旧链失效/过期停用/删除保留文件、
// 通知落底/已读/开关、OnPush 链接校验/渠道勾选/测试/上传外发。
//   node scripts/collect-vectors.mjs
import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

const { handleCollectAdmin, handleCollectPublic, validateCollectFile } = await import("../src/collect-http.ts");
const { handleNotifyInbound, handleNotifyRequest } = await import("../src/notify-http.ts");
const { handleStorageRequest } = await import("../src/storage-http.ts");

let passed = 0, failed = 0;
function check(name, cond, detail = "") {
  if (cond) { passed++; console.log(`ok ${name}`); }
  else { failed++; console.error(`FAIL ${name} ${detail}`); }
}

const sqlite = new DatabaseSync(":memory:");
const migrationDir = new URL("../migrations/", import.meta.url).pathname;
for (const file of readdirSync(migrationDir).filter((n) => n.endsWith(".sql")).sort()) {
  sqlite.exec(readFileSync(migrationDir + file, "utf8"));
}
function statement(sql, values = []) {
  return {
    bind: (...bound) => statement(sql, bound),
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    run: async () => { const meta = sqlite.prepare(sql).run(...values); return { success: true, meta }; },
  };
}
const db = { prepare: (sql) => statement(sql), batch: async () => [] };
const bucket = new Map();
const STORAGE = {
  put: async (key, value) => { bucket.set(key, new Uint8Array(value)); },
  get: async (key) => bucket.has(key)
    ? { body: new Response(bucket.get(key)).body, size: bucket.get(key).byteLength } : null,
  delete: async (key) => { bucket.delete(key); },
};
const env = { DB: db, STORAGE, VAULT_KEY: Buffer.alloc(32, 7).toString("base64url") };
const req = (method, path, body, headers = {}) => new Request("https://mos.example" + path, { method, body, headers });
const jsonReq = (method, path, value, headers = {}) =>
  req(method, path, JSON.stringify(value), { "content-type": "application/json", ...headers });

// 假 OnPush MCP
const onpushCalls = [];
const fakeOnPush = async (url, init) => {
  const payload = JSON.parse(init.body);
  onpushCalls.push({ url: String(url), auth: init.headers.authorization, tool: payload.params.name, args: payload.params.arguments });
  if (init.headers.authorization !== "Bearer test-mcp-key") {
    return new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 });
  }
  const data = payload.params.name === "list_channels"
    ? [{ id: "ch-cmcc", name: "CMCC", type: "cmcc", status: "active" },
       { id: "ch-qq", name: "QQ", type: "qq", status: "inactive" }]
    : { ok: true };
  return new Response(JSON.stringify({
    jsonrpc: "2.0", id: 1,
    result: { content: [{ type: "text", text: JSON.stringify(data) }] },
  }), { status: 200, headers: { "content-type": "application/json" } });
};

// 单文件上限不能超过 15 MB
let res = await handleCollectAdmin(jsonReq("POST", "/api/storage/collections",
  { title: "太大了", max_file_mb: 16 }), env, "/api/storage/collections");
check("单文件上限超 15MB 拒绝", res.status === 400, String(res.status));

// 创建带密码收集
res = await handleCollectAdmin(jsonReq("POST", "/api/storage/collections",
  { title: "交作业", description: "传 PDF", days: 7, password: "pass1234", max_file_mb: 15 }),
  env, "/api/storage/collections");
let data = await res.json();
check("创建收集", res.status === 200 && data.ok && /\/c\/[A-Za-z0-9_-]+$/.test(data.collection.url), JSON.stringify(data));
const taskId = data.collection.id;
const token = data.collection.url.split("/c/")[1];

// 公开元信息
res = await handleCollectPublic(req("GET", `/api/collect/${token}`), env, `/api/collect/${token}`);
data = await res.json();
check("公开元信息需密码", data.ok && data.collection.needs_password && data.collection.max_file_bytes === 15 * 1024 * 1024, JSON.stringify(data));

// 无会话上传拒绝
const pdf = new TextEncoder().encode("%PDF-1.4 fake pdf body");
res = await handleCollectPublic(req("POST", `/api/collect/${token}/upload?name=a.pdf`, pdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${token}/upload`);
check("无密码会话上传 401", res.status === 401, String(res.status));

// 密码错误 / 正确
res = await handleCollectPublic(jsonReq("POST", `/api/collect/${token}/verify`, { password: "wrong" }),
  env, `/api/collect/${token}/verify`);
check("密码错误 401", res.status === 401, String(res.status));
res = await handleCollectPublic(jsonReq("POST", `/api/collect/${token}/verify`, { password: "pass1234" }),
  env, `/api/collect/${token}/verify`);
data = await res.json();
check("密码正确发会话", data.ok && data.session, JSON.stringify(data));
const session = data.session;
const upHeaders = { "content-type": "application/pdf", "x-collect-session": session };

// 可执行与脚本类型拒绝（含改名绕过）
const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 1, 2, 3]);
for (const [name, bytes, mime, label] of [
  ["evil.exe", exe, "application/octet-stream", "exe 拒绝"],
  ["evil.pdf", exe, "application/pdf", "exe 改名 pdf 拒绝"],
  ["x.svg", new TextEncoder().encode("<svg onload=alert(1)>"), "image/svg+xml", "svg 拒绝"],
  ["x.html", new TextEncoder().encode("<script>alert(1)</script>"), "text/html", "html 拒绝"],
  ["x.js", new TextEncoder().encode("alert(1)"), "text/javascript", "js 拒绝"],
  ["报告.exe.pdf", pdf, "application/pdf", "双扩展名拒绝"],
  ["fake.png", pdf, "image/png", "魔数对不上拒绝"],
]) {
  res = await handleCollectPublic(req("POST",
    `/api/collect/${token}/upload?name=${encodeURIComponent(name)}`, bytes,
    { "cf-connecting-ip": "192.0.2." + (name.length + bytes.length), "content-type": mime, "x-collect-session": session }),
    env, `/api/collect/${token}/upload`);
  check(label, res.status === 415, `${name} -> ${res.status}`);
}
check("validateCollectFile 直验 txt", validateCollectFile("a.txt", "text/plain", new TextEncoder().encode("hi")).ok);

// 正常上传 + 通知落底
res = await handleCollectPublic(req("POST",
  `/api/collect/${token}/upload?name=${encodeURIComponent("作业.pdf")}&uploader=${encodeURIComponent("小明")}&note=第一版`,
  pdf, upHeaders), env, `/api/collect/${token}/upload`, fakeOnPush);
data = await res.json();
check("免登录上传成功", res.status === 200 && data.ok, JSON.stringify(data));
res = await handleNotifyRequest(req("GET", "/api/notifications"), env, "/api/notifications", fakeOnPush);
data = await res.json();
check("上传成功站内通知", data.ok && data.unread === 1 && data.notifications[0].event_type === "collect.upload" &&
  data.notifications[0].body.includes("作业.pdf"), JSON.stringify(data.notifications));
const noticeId = data.notifications[0].id;

// 存储列表带收集来源
res = await handleStorageRequest(req("GET", "/api/storage"), env, "/api/storage");
data = await res.json();
const collected = data.files.find((f) => f.category === "collect");
check("存储列表收集来源", Boolean(collected) && collected.collect_title === "交作业" &&
  collected.uploader_name === "小明", JSON.stringify(collected));

// 已读 / 全部已读
res = await handleNotifyRequest(jsonReq("POST", "/api/notifications/read", { id: noticeId }),
  env, "/api/notifications/read", fakeOnPush);
data = await res.json();
check("单条已读", data.ok && data.unread === 0, JSON.stringify(data));

// OnPush 链接：错密钥拒绝、正确保存并拉渠道、勾选、测试发送
res = await handleNotifyRequest(jsonReq("PUT", "/api/notifications/onpush",
  { base_url: "https://push.example.com", api_key: "wrong" }), env, "/api/notifications/onpush", fakeOnPush);
check("OnPush 错密钥拒绝保存", res.status === 502, String(res.status));
res = await handleNotifyRequest(jsonReq("PUT", "/api/notifications/onpush",
  { base_url: "https://push.example.com/", api_key: "test-mcp-key" }), env, "/api/notifications/onpush", fakeOnPush);
data = await res.json();
check("OnPush 链接校验并拉渠道", data.ok && data.channels.length === 2 && !data.onpush.api_key);
res = await handleNotifyRequest(req("GET", "/api/notifications"), env, "/api/notifications", fakeOnPush);
check("列表不回显 OnPush 密钥", !("api_key" in (await res.json()).onpush));
res = await handleNotifyRequest(jsonReq("PUT", "/api/notifications/onpush/channels",
  { channel_ids: ["ch-cmcc"] }), env, "/api/notifications/onpush/channels", fakeOnPush);
check("勾选渠道", (await res.json()).ok);
res = await handleNotifyRequest(jsonReq("POST", "/api/notifications/onpush/test", {}),
  env, "/api/notifications/onpush/test", fakeOnPush);
check("测试发送", (await res.json()).ok &&
  onpushCalls.some((c) => c.tool === "send_push" && c.args.channelIds.includes("ch-cmcc")));

// 再上传一次应经 OnPush 外发
const before = onpushCalls.filter((c) => c.tool === "send_push").length;
res = await handleCollectPublic(req("POST", `/api/collect/${token}/upload?name=b.pdf`, pdf, upHeaders),
  env, `/api/collect/${token}/upload`, fakeOnPush);
check("第二次上传成功", res.status === 200, String(res.status));
const sends = onpushCalls.filter((c) => c.tool === "send_push");
check("上传经 OnPush 外发", sends.length === before + 1 && sends[sends.length - 1].args.title.includes("交作业"),
  JSON.stringify(sends[sends.length - 1]));

// 关掉事件开关后不再通知
res = await handleNotifyRequest(jsonReq("PUT", "/api/notifications/prefs",
  { event_type: "collect.upload", enabled: false }), env, "/api/notifications/prefs", fakeOnPush);
check("关事件开关", (await res.json()).ok);
res = await handleNotifyRequest(req("GET", "/api/notifications/unread"), env, "/api/notifications/unread", fakeOnPush);
const unreadBefore = (await res.json()).unread;
await handleCollectPublic(req("POST", `/api/collect/${token}/upload?name=c.pdf`, pdf, upHeaders),
  env, `/api/collect/${token}/upload`, fakeOnPush);
res = await handleNotifyRequest(req("GET", "/api/notifications/unread"), env, "/api/notifications/unread", fakeOnPush);
check("开关关闭后不再通知", (await res.json()).unread === unreadBefore);
await handleNotifyRequest(jsonReq("PUT", "/api/notifications/prefs",
  { event_type: "collect.upload", enabled: true }), env, "/api/notifications/prefs", fakeOnPush);
res = await handleNotifyRequest(jsonReq("POST", "/api/notifications/read-all", {}),
  env, "/api/notifications/read-all", fakeOnPush);
check("全部已读", (await res.json()).unread === 0);

// 轮换：旧链失效、新链可用、文件保留
res = await handleCollectAdmin(jsonReq("POST", `/api/storage/collections/${taskId}/rotate`, {}),
  env, `/api/storage/collections/${taskId}/rotate`);
data = await res.json();
const token2 = data.url.split("/c/")[1];
check("轮换生成新链", data.ok && token2 && token2 !== token, JSON.stringify(data));
res = await handleCollectPublic(req("GET", `/api/collect/${token}`), env, `/api/collect/${token}`);
check("轮换后旧链失效", res.status === 404, String(res.status));
res = await handleCollectPublic(req("GET", `/api/collect/${token2}`), env, `/api/collect/${token2}`);
check("新链可用", res.status === 200, String(res.status));
res = await handleCollectAdmin(req("GET", "/api/storage/collections"), env, "/api/storage/collections");
data = await res.json();
check("轮换后文件保留", data.collections[0].file_count === 3 && data.collections[0].url === null,
  JSON.stringify(data.collections[0]));

const revealPath = "/api/storage/collections/" + taskId + "/reveal";
res = await handleCollectAdmin(jsonReq("POST", revealPath, {}), env, revealPath);
check("单条审计后查看新链接", (await res.json()).url.endsWith(token2));
check("无效上传计入台账", sqlite.prepare("SELECT COUNT(*) AS n FROM collect_attempts WHERE kind='upload' AND collect_id=?").get(taskId).n > 3);
// 超限：小上限任务
res = await handleCollectAdmin(jsonReq("POST", "/api/storage/collections",
  { title: "小文件", days: null, max_file_mb: 0.01, max_files: 1 }), env, "/api/storage/collections");
data = await res.json();
const smallToken = data.collection.url.split("/c/")[1];
check("永久有效期", data.ok && data.collection.expires_at === null, JSON.stringify(data.collection));
const bigPdf = new Uint8Array(20000); bigPdf.set(new TextEncoder().encode("%PDF-1.4"));
res = await handleCollectPublic(req("POST", `/api/collect/${smallToken}/upload?name=big.pdf`, bigPdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${smallToken}/upload`);
check("超单文件上限 413", res.status === 413, String(res.status));
res = await handleCollectPublic(req("POST", `/api/collect/${smallToken}/upload?name=a.pdf`, pdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${smallToken}/upload`);
check("小文件上传成功", res.status === 200, String(res.status));
res = await handleCollectPublic(req("POST", `/api/collect/${smallToken}/upload?name=b.pdf`, pdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${smallToken}/upload`);
check("超文件数上限 409", res.status === 409, String(res.status));

// 过期 / 停用明确拒绝
sqlite.prepare("UPDATE collect_tasks SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, taskId);
res = await handleCollectPublic(req("GET", `/api/collect/${token2}`), env, `/api/collect/${token2}`);
data = await res.json();
check("过期明确提示", res.status === 410 && data.error.includes("过期"), JSON.stringify(data));
sqlite.prepare("UPDATE collect_tasks SET expires_at = NULL, enabled = 0 WHERE id = ?").run(taskId);
res = await handleCollectPublic(req("GET", `/api/collect/${token2}`), env, `/api/collect/${token2}`);
check("停用明确提示", res.status === 410, String(res.status));
sqlite.prepare("UPDATE collect_tasks SET enabled = 1 WHERE id = ?").run(taskId);

// 密码尝试限流（独立 IP）
for (let i = 0; i < 10; i++) {
  await handleCollectPublic(jsonReq("POST", `/api/collect/${token2}/verify`, { password: "nope" },
    { "cf-connecting-ip": "203.0.113.9" }), env, `/api/collect/${token2}/verify`);
}
res = await handleCollectPublic(jsonReq("POST", `/api/collect/${token2}/verify`, { password: "pass1234" },
  { "cf-connecting-ip": "203.0.113.9" }), env, `/api/collect/${token2}/verify`);
check("密码尝试限流 429", res.status === 429, String(res.status));

// 删除任务默认保留文件；勾选连删
res = await handleCollectAdmin(req("DELETE", `/api/storage/collections/${taskId}`),
  env, `/api/storage/collections/${taskId}`);
check("删任务保留文件", (await res.json()).ok);
res = await handleStorageRequest(req("GET", "/api/storage"), env, "/api/storage");
data = await res.json();
check("保留文件仍在列表", data.files.filter((f) => f.category === "collect").length === 4,
  JSON.stringify(data.files.map((f) => f.name)));
const smallId = sqlite.prepare("SELECT id FROM collect_tasks WHERE title = '小文件'").get().id;
res = await handleCollectAdmin(req("DELETE", `/api/storage/collections/${smallId}?delete_files=1`),
  env, `/api/storage/collections/${smallId}`);
data = await res.json();
check("勾选连删文件", data.ok && data.deleted_files === 1, JSON.stringify(data));

// 断开 OnPush
res = await handleNotifyRequest(req("DELETE", "/api/notifications/onpush"), env, "/api/notifications/onpush", fakeOnPush);
check("断开 OnPush", (await res.json()).ok);
res = await handleNotifyRequest(req("GET", "/api/notifications"), env, "/api/notifications", fakeOnPush);
check("断开后无链接状态", (await res.json()).onpush === null);

// 上传后即焚：同批多文件算一次，首传后链接销毁、文件保留，轮换复活
res = await handleCollectAdmin(jsonReq("POST", "/api/storage/collections",
  { title: "即焚收集", days: 7, burn_after_upload: true }), env, "/api/storage/collections");
data = await res.json();
check("创建即焚收集", data.ok && data.collection.burn_after_upload === true && !data.collection.burned_at,
  JSON.stringify(data.collection));
const burnId = data.collection.id;
const burnToken = data.collection.url.split("/c/")[1];
res = await handleCollectPublic(req("GET", `/api/collect/${burnToken}`), env, `/api/collect/${burnToken}`);
data = await res.json();
check("即焚公开元信息标注", data.ok && data.collection.burn_after_upload === true, JSON.stringify(data));
res = await handleCollectPublic(req("POST", `/api/collect/${burnToken}/upload?name=one.pdf&batch=batch-aaa1`, pdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${burnToken}/upload`);
data = await res.json();
check("即焚首传成功并销毁", res.status === 200 && data.ok && data.burned === true, JSON.stringify(data));
res = await handleCollectPublic(req("POST", `/api/collect/${burnToken}/upload?name=two.pdf&batch=batch-aaa1`, pdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${burnToken}/upload`);
check("同批第二文件仍可传", res.status === 200, String(res.status));
res = await handleCollectPublic(req("GET", `/api/collect/${burnToken}`), env, `/api/collect/${burnToken}`);
data = await res.json();
check("销毁后访问失效", res.status === 410 && data.error.includes("已销毁"), JSON.stringify(data));
res = await handleCollectPublic(req("POST", `/api/collect/${burnToken}/upload?name=three.pdf&batch=batch-bbb2`, pdf,
  { "content-type": "application/pdf" }), env, `/api/collect/${burnToken}/upload`);
check("销毁后新批上传拒绝", res.status === 410, String(res.status));
res = await handleCollectAdmin(req("GET", "/api/storage/collections"), env, "/api/storage/collections");
data = await res.json();
const burnTask = data.collections.find((c) => c.id === burnId);
check("管理列表标明已焚毁且文件保留", Boolean(burnTask) && burnTask.burned_at > 0 &&
  burnTask.url === null && burnTask.file_count === 2, JSON.stringify(burnTask));
sqlite.prepare("UPDATE collect_tasks SET burned_at = ? WHERE id = ?").run(Date.now() - 1801000, burnId);
check("同批超过半小时失效", (await uploadBurn(burnToken, "batch-aaa1")).status === 410);
res = await handleCollectAdmin(jsonReq("POST", `/api/storage/collections/${burnId}/rotate`, {}),
  env, `/api/storage/collections/${burnId}/rotate`);
data = await res.json();
const burnToken2 = data.url.split("/c/")[1];
res = await handleCollectPublic(req("GET", `/api/collect/${burnToken2}`), env, `/api/collect/${burnToken2}`);
check("轮换后即焚链接复活", res.status === 200, String(res.status));
function uploadBurn(token, batch = "") {
  const path = `/api/collect/${token}/upload`;
  return handleCollectPublic(req("POST", path + "?name=test.pdf&batch=" + batch, pdf,
    { "content-type": "application/pdf" }), env, path);
};
const beforeRace = bucket.size;
const race = await Promise.all([uploadBurn(burnToken2), uploadBurn(burnToken2)]);
check("无批号并发只保留首个文件", race.map(r => r.status).sort().join() === "200,410"
  && bucket.size === beforeRace + 1
  && sqlite.prepare("SELECT COUNT(*) n FROM storage_files WHERE collect_id = ?").get(burnId).n === 3);
check("即焚清除链接密文", sqlite.prepare("SELECT token_enc FROM collect_tasks WHERE id = ?").get(burnId).token_enc === null);
// 编辑可关即焚
res = await handleCollectAdmin(jsonReq("PATCH", `/api/storage/collections/${burnId}`,
  { burn_after_upload: false }), env, `/api/storage/collections/${burnId}`);
data = await res.json();
check("编辑关闭即焚", data.ok && data.collection.burn_after_upload === false, JSON.stringify(data.collection));

// OnPush 入站 webhook：生成密钥、错密钥拒绝、正确入通知中心、不回环外发、开关与轮换
res = await handleNotifyInbound(jsonReq("POST", "/api/notifications/inbound",
  { title: "太早了" }), env, "/api/notifications/inbound");
check("未开启入站拒绝", res.status === 503, String(res.status));
res = await handleNotifyRequest(jsonReq("POST", "/api/notifications/inbound/rotate", {}),
  env, "/api/notifications/inbound/rotate", fakeOnPush);
data = await res.json();
check("生成入站密钥全量回显", data.ok && data.inbound.configured && data.inbound.secret.length >= 32 &&
  data.inbound.url.endsWith("/api/notifications/inbound"), "inbound state");
const inboundSecret = data.inbound.secret;
res = await handleNotifyInbound(jsonReq("POST", "/api/notifications/inbound",
  { title: "错密钥" }, { authorization: "Bearer wrong-secret" }), env, "/api/notifications/inbound");
check("入站错密钥 401", res.status === 401, String(res.status));
const sendsBeforeInbound = onpushCalls.filter((c) => c.tool === "send_push").length;
res = await handleNotifyInbound(jsonReq("POST", "/api/notifications/inbound",
  { title: "外部推送标题", text: "外部推送正文", url: "https://example.com/x" },
  { authorization: "Bearer " + inboundSecret }), env, "/api/notifications/inbound");
data = await res.json();
check("入站推送成功", res.status === 200 && data.ok && data.id, JSON.stringify(data));
res = await handleNotifyRequest(req("GET", "/api/notifications"), env, "/api/notifications", fakeOnPush);
data = await res.json();
check("入站进通知中心展示", data.notifications.some((n) => n.event_type === "onpush.inbound" &&
  n.title === "外部推送标题" && n.source === "OnPush"), JSON.stringify(data.notifications[0]));
check("入站不回环外发", onpushCalls.filter((c) => c.tool === "send_push").length === sendsBeforeInbound);
check("列表不回显入站密钥", data.inbound.configured && !("secret" in data.inbound));
res = await handleNotifyRequest(req("GET", "/api/notifications/settings"), env, "/api/notifications/settings", fakeOnPush);
check("设置隐藏入站密钥", !(await res.json()).inbound.secret);
res = await handleNotifyRequest(jsonReq("POST", "/api/notifications/inbound/reveal", {}), env, "/api/notifications/inbound/reveal", fakeOnPush);
check("单条查看入站密钥", (await res.json()).secret === inboundSecret && res.headers.get("cache-control") === "no-store");
res = await handleNotifyRequest(jsonReq("PUT", "/api/notifications/inbound", { enabled: false }),
  env, "/api/notifications/inbound", fakeOnPush);
check("关闭入站接收", (await res.json()).ok);
res = await handleNotifyInbound(jsonReq("POST", "/api/notifications/inbound",
  { title: "关了" }, { authorization: "Bearer " + inboundSecret }), env, "/api/notifications/inbound");
check("关闭后入站拒绝", res.status === 403, String(res.status));
await handleNotifyRequest(jsonReq("PUT", "/api/notifications/inbound", { enabled: true }),
  env, "/api/notifications/inbound", fakeOnPush);
res = await handleNotifyRequest(jsonReq("POST", "/api/notifications/inbound/rotate", {}),
  env, "/api/notifications/inbound/rotate", fakeOnPush);
data = await res.json();
check("轮换入站密钥", data.ok && data.inbound.secret && data.inbound.secret !== inboundSecret);
res = await handleNotifyInbound(jsonReq("POST", "/api/notifications/inbound",
  { title: "旧密钥" }, { authorization: "Bearer " + inboundSecret }), env, "/api/notifications/inbound");
check("轮换后旧密钥失效", res.status === 401, String(res.status));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
