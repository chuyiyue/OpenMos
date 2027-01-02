// node --experimental-transform-types scripts/shared-info-vectors.mjs
import assert from "node:assert/strict";
import { worker, env, ctx, COOKIE, db } from "./local-worker-fixture.mjs";

const { generateSkillForScope } = await import("../src/auto-skill.ts");
const { sharedSection } = await import("../src/shared-info-store.ts");
const { parsePermissions } = await import("../src/permissions.ts");
const origin = "https://panel.example";
const base = "/api/shared-info";
const request = (path, method, body, headers) => worker.fetch(new Request(origin + path, {
  method, headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body),
}), env, ctx);
async function panel(method, suffix, body, status = 200) {
  const response = await request(base + suffix, method, body, { cookie: COOKIE });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
}
async function rpc(method, params = {}, token = "second") {
  const res = await request("/mcp", "POST", { jsonrpc: "2.0", id: 1, method, params },
    { authorization: "Bearer hvm_agt_handshake_" + token });
  return res.json();
}
const call = (name, args, token) => rpc("tools/call", { name: "shared_info_" + name, arguments: args }, token);
const instructions = async () => (await rpc("initialize")).result.instructions;
const skill = () => db.raw.prepare(`SELECT fingerprint, content FROM skill_generations g
  JOIN skills s ON g.skill_id=s.id WHERE scope='global'`).get();

assert.equal((await request(base, "GET")).status, 401);
assert.equal((await request(base, "POST", {}, { cookie: COOKIE, origin: "https://other.example" })).status, 403);
assert.equal(parsePermissions(["memory"]).shared_info.write, false);
assert.equal(parsePermissions({ memory: { write: 1 } }).shared_info.write, false);
assert.equal(parsePermissions({ memory: { write: true }, shared_info: { write: false } }).shared_info.write, false);
db.raw.prepare("UPDATE agents SET permissions=? WHERE id='agt_existing'").run(JSON.stringify({ memory: { write: true } }));
const visible = async token => (await rpc("tools/list", {}, token)).result.tools.map(t => t.name)
  .filter(name => name.startsWith("shared_info_")).sort();
assert.deepEqual(await visible("second"), ["shared_info_get", "shared_info_list"]);
assert.deepEqual(await visible("legacy"), ["shared_info_delete", "shared_info_get", "shared_info_list", "shared_info_upsert"]);
assert.equal((await call("upsert", { title: "x", body: "y" })).error.code, -32003);

await generateSkillForScope(env, "global", "admin", Date.now());
const initial = skill();
await panel("POST", "", { title: "空", body: " " }, 400);
const { item: pin } = await panel("POST", "", {
  title: "值班安排", body: "周一值班。周二轮换", pinned: true, category: "运维", tags: ["#夜间", "夜间"], updated_by: "fake",
});
assert.equal(pin.updated_by, "admin");
assert.deepEqual(pin.tags, ["夜间"]);
assert.notEqual(initial.fingerprint, skill().fingerprint);
assert.match(skill().content, /共享信息[\s\S]*周二轮换/);
assert.match(await instructions(), /周二轮换/);
const { item: other } = (await call("upsert", { title: "发布", body: "发版时间。摘要以外", tags: ["Beta"] }, "legacy")).result.structuredContent;
assert.equal(other.updated_by, "已有 Agent");
assert.equal((await call("get", { id: other.id })).result.structuredContent.item.body, other.body);
assert.deepEqual((await call("list", { query: "beta" })).result.structuredContent.items.map(r => r.id), [other.id]);
for (const query of ["q=安排", "query=轮换", "q=夜间", "tag=夜间&category=运维"]) {
  assert.deepEqual((await panel("GET", "?" + query)).items.map(r => r.id), [pin.id]);
}
assert.equal((await panel("GET", "?tag=夜")).items.length, 0);
assert.deepEqual((await panel("GET", "")).items.map(r => r.id), [pin.id, other.id]);
const before = skill();
for (const content of [before.content, await instructions()]) {
  assert.ok(content.includes("发布 [Beta]：发版时间。") && !content.includes("摘要以外"));
}
await call("upsert", { id: other.id, body: "发版时间。隐藏内容变化" }, "legacy");
assert.notEqual(skill().fingerprint, before.fingerprint);
await panel("PATCH", "/" + pin.id, { pinned: false, body: "交接完成" });
assert.equal((await panel("GET", "/" + pin.id)).item.pinned, false);
assert.equal((await panel("GET", "")).items[0].id, pin.id);
assert.match(await instructions(), /交接完成/);
assert.doesNotMatch(await instructions(), /周二轮换/);
assert.equal((await call("delete", { id: pin.id })).error.code, -32003);
assert.equal((await call("delete", { id: pin.id }, "legacy")).result.structuredContent.deleted, true);
await panel("GET", "/" + pin.id, undefined, 404);
await panel("DELETE", "/" + other.id);
assert.doesNotMatch(skill().content, /交接完成|发版时间/);
assert.doesNotMatch(await instructions(), /交接完成|发版时间/);
const many = Array.from({ length: 60 }, (_, i) => ({ ...pin, title: "条目" + i, pinned: i < 2, body: "🚀".repeat(900) }));
const text = sharedSection(many);
assert.ok(text.length <= 2000 && text.isWellFormed());
assert.match(text, /置顶 · 条目0[\s\S]+置顶 · 条目1/);
assert.equal(Number(text.match(/另有 (\d+) 条，见 shared_info_list/)[1]) + text.match(/条目\d+/g).length, many.length);
console.log("shared-info vectors passed");
