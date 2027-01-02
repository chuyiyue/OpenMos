// node --experimental-transform-types scripts/shared-docs-vectors.mjs
import assert from "node:assert/strict";
import { worker, env, ctx, COOKIE, db } from "./local-worker-fixture.mjs";

const origin = "https://panel.example";
const get = async (path, headers = { cookie: COOKIE }) => {
  const response = await worker.fetch(new Request(origin + path, { headers }), env, ctx);
  return { status: response.status, body: await response.json() };
};

// 未登录与未配置
assert.equal((await get("/api/shared-docs", {})).status, 401);
const unconfigured = await get("/api/shared-docs");
assert.equal(unconfigured.status, 503);
assert.equal(unconfigured.body.code, "unconfigured");

// 配置保险库条目（测试密钥，非真实值）
env.VAULT_KEY = Buffer.alloc(32, 7).toString("base64url");
const { sealSecret } = await import("../src/vault.ts");
const sealed = await sealSecret(env, "ink_test_only");
db.raw.prepare(
  "INSERT INTO vault_entries (id, name, url, username, password_enc, note, created_at, updated_at) VALUES (?, ?, ?, '', ?, '', 1, 1)",
).run("sec_ink_test", "InkStone API 密钥", "https://ink.oonn.me/mcp", sealed);

const realFetch = globalThis.fetch;
let calls = [];
let mode = "ok";
globalThis.fetch = async (url, init) => {
  const request = JSON.parse(init.body);
  calls.push({ url: String(url), auth: init.headers.authorization, tool: request.params.name, args: request.params.arguments });
  if (mode === "429") return new Response("slow down", { status: 429 });
  const data =
    request.params.name === "list_notes"
      ? { notes: [{ id: "n1", title: "文档一", excerpt: "摘要", tags: ["运维"], starred: true, updated_at: "2027-01-02T00:00:00Z" }], next_cursor: "c2" }
      : request.params.name === "search_notes"
        ? { results: [{ id: "n2", title: "文档二", snippet: "片段", updatedAt: 1794000000000 }] }
        : { id: "n1", title: "文档一", text: "# 标题\n\n正文", url: "https://ink.oonn.me/n/n1" };
  const payload = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: { data } } });
  return new Response("event: message\ndata: " + payload + "\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
};
try {
  const list = await get("/api/shared-docs");
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].title, "文档一");
  assert.deepEqual(list.body.items[0].tags, ["运维"]);
  assert.equal(list.body.next_cursor, "c2");
  assert.ok(!JSON.stringify(list.body).includes("ink_test_only"));

  const search = await get("/api/shared-docs?q=" + encodeURIComponent("文档"));
  assert.equal(search.body.items[0].id, "n2");
  assert.equal(calls.at(-1).tool, "search_notes");

  const doc = await get("/api/shared-docs/n1");
  assert.equal(doc.body.doc.body, "# 标题\n\n正文");
  assert.equal(calls.at(-1).tool, "fetch");
  assert.equal(calls[0].url, "https://ink.oonn.me/mcp");
  assert.equal(calls[0].auth, "Bearer ink_test_only");

  mode = "429";
  const limited = await get("/api/shared-docs");
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "rate_limited");
} finally {
  globalThis.fetch = realFetch;
}
console.log("shared-docs vectors ok");
