#!/usr/bin/env node
// 切读面板（线 C）的断言：面板 API 在 cutover 关/开两种状态下的读与写。
//
//   node --experimental-transform-types scripts/cutover-panel-vectors.mjs
//
// 做法：真实模块 + node:sqlite 的内存 D1 + 一个假的 GitHub 仓库（只有 ref /
// commit / tree / blob 四个读接口和一个带内存树的写入实现）。仓库文件由
// src/repo-storage.ts 的 encodeEntity 生成，读回来由 decodeEntity 解码，所以
// 「面板写仓库 → 面板读仓库」这条链是端到端跑的。
//
// 覆盖：
//   - cutover 关：面板列表/详情仍走 D1，仓库分支不生效
//   - memory：列表读序与过滤、搜索口径、详情 404、新建/编辑/删除走 repoWrite
//   - memory：ingest / tag-untagged / tags/merge 双存下走 D1 并同步仓库；已移除的提案路由回 null（顶层 404）
//   - soul：列表、详情、保存（正文变化 +1、改名不动版本）双写；版本操作走 D1 历史
//   - mcp：只存 D1，仓库 mcp/*.json 不再被读
//   - skill：集合与编辑双写
//   - overview：记忆/Soul 数仓库行，MCP 数 D1 行

import { createHash, webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

globalThis.crypto ||= webcrypto;
// src/ 里的相对导入省略 .ts 后缀（Workers 打包器补全），Node 需要这个解析器。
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

let checks = 0;
let failures = 0;
function expect(label, actual, expected) {
  checks += 1;
  const shown = JSON.stringify(actual);
  if (shown === JSON.stringify(expected)) {
    console.log(`ok   ${label} = ${shown}`);
  } else {
    failures += 1;
    console.error(`FAIL ${label}: got ${shown}, want ${JSON.stringify(expected)}`);
  }
}

// ---------------------------------------------------------------------------
// 内存 D1

const sqlite = new DatabaseSync(":memory:");
// node:sqlite 的 DatabaseSync 是一个连接，不能并发用：两条语句同时跑会拿同一个
// 游标，后写的那条可能被前一条的游标吞掉（影子索引就是这么丢的）。真 D1 是
// 服务端串行执行，所以这里也把执行排成一条队列，语义才对得上。
let dbQueue = Promise.resolve();
const viaQueue = (fn) => {
  const next = dbQueue.then(fn, fn);
  dbQueue = next.catch(() => undefined);
  return next;
};
class FakeStatement {
  constructor(sql, values = []) {
    this.sql = sql;
    this.values = values;
  }
  bind(...values) {
    return new FakeStatement(this.sql, values);
  }
  async run() {
    return viaQueue(() => {
      const info = sqlite.prepare(this.sql).run(...this.values);
      return { success: true, meta: { changes: Number(info.changes) } };
    });
  }
  async first() {
    return viaQueue(() => sqlite.prepare(this.sql).get(...this.values) ?? null);
  }
  async all() {
    return viaQueue(() => ({ results: sqlite.prepare(this.sql).all(...this.values) }));
  }
}
const db = {
  prepare: (sql) => new FakeStatement(sql),
  async batch(statements) {
    return Promise.all(statements.map((statement) => statement.run()));
  },
};

sqlite.exec(readFileSync(new URL("../migrations/0092_repo_storage.sql", import.meta.url), "utf8"));
// 影子索引的查询按 (domain, entity_id) 取行，这里一并建出来（迁移文件里可能
// 只有主表，向量环境自己补齐）。
sqlite.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_cutover_shadow ON repo_shadow_index(domain, entity_id)");
// 面板写路径会顺手写操作日志，这里给最小的 oplog 表。
sqlite.exec(`CREATE TABLE IF NOT EXISTS souls (id TEXT PRIMARY KEY, agent_name TEXT NOT NULL UNIQUE, content TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, ai_status TEXT, ai_summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS soul_versions (id TEXT PRIMARY KEY, soul_id TEXT NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'panel', actor TEXT, created_at INTEGER NOT NULL, label TEXT, sort_order INTEGER NOT NULL DEFAULT 0, UNIQUE(soul_id, version))`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'enabled', version TEXT NOT NULL DEFAULT '', used_by TEXT NOT NULL DEFAULT '', group_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS soul_audit (id TEXT PRIMARY KEY, soul_id TEXT, agent_name TEXT, actor TEXT NOT NULL, action TEXT NOT NULL, version INTEGER, created_at INTEGER NOT NULL)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS soul_sections (soul_id TEXT NOT NULL, section TEXT NOT NULL, content TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL, PRIMARY KEY (soul_id, section))`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS memory_audit (id TEXT PRIMARY KEY, memory_id TEXT, actor TEXT NOT NULL, action TEXT NOT NULL, diff_json TEXT, created_at INTEGER NOT NULL)`);
sqlite.exec(`CREATE TABLE IF NOT EXISTS oplog (
  id TEXT PRIMARY KEY, actor TEXT, module TEXT, action TEXT, target_id TEXT,
  target_name TEXT, text TEXT, created_at INTEGER
)`);

const vault = new Uint8Array(32);
crypto.getRandomValues(vault);
const env = { DB: db, VAULT_KEY: Buffer.from(vault).toString("base64url") };

// ---------------------------------------------------------------------------
// 假 GitHub 仓库：语义与 scripts/repo-storage-vectors.mjs 里那套一致——按 git 的
// hash-object 规则算 blob / tree / commit 的对象 id，提交指向自己那棵树，分支头
// commit → tree → 条目要能真的查回来。面板的读写只有在刷新到新提交之后才能看到
// 新文件，这一点必须对，否则读回的会是刚写进去的内容（真实 GitHub 不会）。

const gitSha = (buf) => {
  const body = Buffer.from(buf);
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${body.length}\u0000`), body])).digest("hex");
};
const fakeRepo = () => {
  const objects = { blob: new Map(), tree: new Map(), commit: new Map() };
  const state = { ref: "" };
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const makeCommit = (treeSha, parent, message) => {
    const sha = createHash("sha1").update(`commit ${treeSha}\n${parent ?? ""}\n${message}`).digest("hex");
    objects.commit.set(sha, { tree: treeSha, parent: parent ?? null, message });
    state.ref = sha;
    return sha;
  };
  const snapshot = (sha) => objects.commit.get(sha)?.tree ?? sha;
  return {
    state,
    // 工作树（path → 内容）：断言「文件真的落进仓库」用。
    files() {
      const out = new Map();
      for (const [path, sha] of objects.tree.get(snapshot(state.ref)) ?? []) out.set(path, objects.blob.get(sha));
      return out;
    },
    seed(initial) {
      // 追加式：已经写过的文件留在树上，新给的文件覆盖同名项。
      const entries = [];
      const merged = new Map(objects.tree.get(snapshot(state.ref)) ?? []);
      for (const [path, sha] of merged) entries.push([path, sha]);
      const known = new Map(entries);
      for (const [path, content] of Object.entries(initial)) {
        const sha = gitSha(content);
        objects.blob.set(sha, content);
        if (known.has(path)) known.set(path, sha);
        else { known.set(path, sha); entries.push([path, sha]); }
      }
      entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const treeSha = createHash("sha1").update(JSON.stringify(entries)).digest("hex");
      objects.tree.set(treeSha, entries);
      makeCommit(treeSha, null, "seed");
    },
    async fetch(url, init = {}) {
      const method = String(init.method || "GET").toUpperCase();
      const path = new URL(String(url)).pathname;
      if (/\/app\/installations\/1\/access_tokens$/.test(path)) return json({ token: "ghs_fake", expires_at: new Date(Date.now() + 3600_000).toISOString() });
      if (/\/repositories\/1$/.test(path)) return json({ id: 1, full_name: "owner/repo", private: true, default_branch: "main" });
      if (/\/repos\/[^/]+\/[^/]+$/.test(path) && method === "GET") return json({ id: 1, full_name: "owner/repo", private: true, default_branch: "main" });
      if (path.endsWith("/collaborators")) return json([]);
      if (/\/git\/ref\/heads\/main$/.test(path)) return json({ object: { sha: state.ref } });
      if (/\/git\/commits\/[0-9a-f]+$/.test(path) && method === "GET") {
        const sha = path.split("/").pop();
        const c = objects.commit.get(sha);
        return c ? json({ sha, tree: { sha: c.tree } }) : json({ message: "Not Found" }, 404);
      }
      // 注意 query 不在 pathname 里：端点只按 /git/trees/<sha> 匹配。
      if (/\/git\/trees\/[0-9a-f]+$/.test(path) && method === "GET") {
        const treeSha = path.match(/\/git\/trees\/([0-9a-f]+)/)[1];
        const entries = objects.tree.get(treeSha);
        if (!entries) return json({ message: "Not Found" }, 404);
        return json({ sha: treeSha, tree: entries.map(([p, sha]) => ({ path: p, mode: "100644", type: "blob", sha })) });
      }
      if (/\/git\/blobs\/[0-9a-f]+$/.test(path)) {
        const sha = path.split("/").pop();
        if (!objects.blob.has(sha)) return json({ message: "Not Found" }, 404);
        return json({ sha, content: Buffer.from(objects.blob.get(sha), "utf8").toString("base64"), encoding: "base64" });
      }
      if (/\/git\/trees$/.test(path) && method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.base_tree && !objects.tree.has(body.base_tree)) return json({ message: "not found" }, 404);
        const entries = new Map(objects.tree.get(body.base_tree) ?? []);
        for (const item of body.tree ?? []) {
          // 删除项是 {path, sha: null}；新增/改写项带 content、没有 sha 字段。JSON 会
          // 把 undefined 丢掉，所以只能按 "sha" in item 判断，不能写 item.sha === null。
          if ("content" in item) {
            const sha = gitSha(item.content);
            objects.blob.set(sha, item.content);
            entries.set(item.path, sha);
          } else if ("sha" in item && item.sha === null) {
            entries.delete(item.path);
          } else {
            return json({ message: "bad tree entry" }, 422);
          }
        }
        const sorted = [...entries.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
        const sha = createHash("sha1").update(JSON.stringify(sorted)).digest("hex");
        objects.tree.set(sha, sorted);
        return json({ sha });
      }
      if (/\/git\/commits$/.test(path) && method === "POST") {
        const body = JSON.parse(String(init.body));
        if (!objects.tree.has(body.tree)) return json({ message: "tree not found" }, 422);
        const sha = makeCommit(body.tree, (body.parents ?? [])[0] ?? null, body.message);
        return json({ sha });
      }
      if (/\/git\/refs\/heads\/main$/.test(path) && method === "PATCH") {
        const body = JSON.parse(String(init.body));
        if (!objects.commit.has(body.sha)) return json({ message: "sha does not exist" }, 422);
        if (body.force === false && body.sha !== state.ref && objects.commit.get(body.sha)?.parent !== state.ref) {
          return json({ message: "Update is not a fast forward" }, 422);
        }
        state.ref = body.sha;
        return json({ ref: "refs/heads/main", object: { sha: body.sha } });
      }
      return json({ message: "Not Found", path }, 404);
    },
  };
};

const repo = fakeRepo();
const realFetch = globalThis.fetch;
globalThis.fetch = (url, init = {}) => repo.fetch(url, init);

const { encodeEntity } = await import("../src/repo-storage.ts");
const { handleMemoryRequest } = await import("../src/memory-http.ts");
const { handleSoulRequest } = await import("../src/soul-http.ts");
const { handleRegistryRequest } = await import("../src/registry-http.ts");
const { handleExtrasRequest } = await import("../src/extras-http.ts");
const { handleOverviewRequest } = await import("../src/overview-http.ts");
const { buildOverviewStats } = await import("../src/overview-http.ts");

// 仓库配置走真实接口写：App 私钥要能被 VAULT_KEY 解开（repo-storage 的 jwt()
// 每次读仓库都要签一次 App JWT），所以这里生成一把测试密钥塞进去，而不是只
// 改 status 假装 ready。切读关的状态用 cutover_domains_json = '[]' 表示。
const derLen = (n) => (n < 0x80 ? Buffer.from([n]) : (() => { const b = []; for (let x = n; x > 0; x >>= 8) b.unshift(x & 0xff); return Buffer.from([0x80 | b.length, ...b]); })());
const der = (tag, body) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
const testAppKeyPem = async () => {
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const int = (b64u) => { const bytes = Buffer.from(b64u, "base64url"); return der(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes); };
  const body = Buffer.concat([der(0x02, Buffer.from([0])), int(jwk.n), int(jwk.e), int(jwk.d), int(jwk.p), int(jwk.q), int(jwk.dp), int(jwk.dq), int(jwk.qi)]);
  const pem = "-----BEGIN RSA PRIVATE KEY-----\n" + der(0x30, body).toString("base64").replace(/.{1,64}/g, "$&\n") + "-----END RSA PRIVATE KEY-----\n";
  sqlite.prepare("UPDATE repo_storage_config SET app_id='424242', app_slug='openmos-test' WHERE id=1").run();
  const { sealString, vaultKeyOf } = await import("../src/crypto.ts");
  const sealed = await sealString(vaultKeyOf(env), pem);
  sqlite.prepare("UPDATE repo_storage_config SET private_key_enc=? WHERE id=1").run(sealed);
};

async function configure(cutoverDomains) {
  sqlite
    .prepare(
      "UPDATE repo_storage_config SET installation_id='1', repo_id='1', repo_full_name='owner/repo', default_branch='main', status='ready', cutover_domains_json=? WHERE id=1",
    )
    .run(JSON.stringify(cutoverDomains));
  if (sqlite.prepare("SELECT private_key_enc FROM repo_storage_config WHERE id=1").get()?.private_key_enc) return;
  await testAppKeyPem();
}

// 造数据 = 有人往仓库里推了一条：在当前内容上写文件 + 补 manifest，提交一次。
function seed(domain, row) {
  const encoded = encodeEntity(domain, row);
  const next = {};
  for (const [path, content] of repo.files()) next[path] = content;
  next[encoded.path] = encoded.content;
  const manifest = next["manifest.json"];
  const parsed = manifest ? JSON.parse(manifest) : { schema_version: 1, generated_at: new Date().toISOString(), entities: {} };
  parsed.entities = parsed.entities || {};
  parsed.entities[domain] = parsed.entities[domain] || {};
  parsed.entities[domain][row.id] = { path: encoded.path, sha256: "", version: encoded.version };
  next["manifest.json"] = JSON.stringify(parsed, null, 2) + "\n";
  repo.seed(next);
  return encoded;
}

const base = "https://openmos.test";
const request = (path, init = {}) => new Request(base + path, init);
const post = (path, body) => request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const patch = (path, body) => request(path, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const put = (path, body) => request(path, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const waitCtx = { waitUntil: () => undefined };

const NOW = 1_700_000_000_000;

// ---------------------------------------------------------------------------
// 切读关闭：面板仍旧读 D1（旧表里放一条，仓库里放另一条，看返回哪一条）

{
  await configure([]);
  sqlite.exec(`CREATE TABLE IF NOT EXISTS memories (
    id TEXT PRIMARY KEY, title TEXT, scope TEXT, content TEXT, source TEXT, tags_json TEXT,
    version INTEGER, ai_summary TEXT, group_id TEXT, pinned_at INTEGER, weight INTEGER,
    ai_state TEXT, kind TEXT, agent_name TEXT, expires_at INTEGER, last_accessed_at INTEGER,
    access_count INTEGER, content_hash TEXT, supersedes_id TEXT, invalidated INTEGER,
    ai_pending_at INTEGER, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER
  )`);
  sqlite
    .prepare(
      "INSERT INTO memories (id, title, scope, content, source, tags_json, version, weight, ai_state, invalidated, access_count, created_at, updated_at) VALUES ('mem_d1','D1 记忆','全局','正文','panel','[]',1,0,'none',0,0,?,?)",
    )
    .run(NOW, NOW);
  seed("memory", { id: "mem_repo", title: "仓库记忆", scope: "全局", source: "panel", tags_json: "[]", version: 1, created_at: NOW, updated_at: NOW, invalidated: 0, content: "仓库正文" });

  const res = await handleMemoryRequest(request("/api/memory"), env, waitCtx, "/api/memory");
  const body = await res.json();
  expect("cutover 关：列表读 D1", body.memories.map((row) => row.id), ["mem_d1"]);

  const one = await handleMemoryRequest(request("/api/memory/mem_repo"), env, waitCtx, "/api/memory/mem_repo");
  expect("cutover 关：详情读 D1（仓库里的 id 查不到）", (await one.json()).ok, false);

  const overviewOff = await (await handleOverviewRequest(request("/api/overview"), env, waitCtx, "/api/overview")).json();
  expect("cutover 关：overview 记忆数来自 D1", overviewOff.stats.memories, 1);
}

// ---------------------------------------------------------------------------
// 切读打开：memory

await configure(["memory", "soul", "skill"]);
seed("memory", { id: "mem_a", title: "较早", scope: "全局", source: "panel", tags_json: '["工作"]', version: 2, created_at: NOW, updated_at: NOW - 1000, invalidated: 0, content: "alpha 正文" });
seed("memory", { id: "mem_b", title: "较新", scope: "项目", source: "panel", tags_json: '["生活"]', version: 1, created_at: NOW, updated_at: NOW, invalidated: 0, content: "beta 正文" });
seed("memory", { id: "mem_gone", title: "已失效", scope: "全局", source: "panel", tags_json: "[]", version: 3, created_at: NOW, updated_at: NOW + 5000, invalidated: 1, content: "不该出现" });

{
  const res = await handleMemoryRequest(request("/api/memory"), env, waitCtx, "/api/memory");
  const body = await res.json();
  // mem_repo 是切读关闭那一节种进仓库的（切读关时面板读 D1，它读不到），现在
  // 切到仓库自然出现；mem_gone 的 invalidated=1 不该出现。
  expect("双存开：列表合并仓库与 D1、按 updated_at 降序、跳过失效行", body.memories.map((row) => row.id), ["mem_b", "mem_d1", "mem_repo", "mem_a"]);
  expect("cutover 开：响应形状与 D1 同构（缺列补默认值）", Object.keys(body.memories[0]).sort(), [
    "access_count", "agent_name", "ai_pending_at", "ai_state", "ai_summary", "content", "created_at", "expired",
    "expires_at", "group_id", "id", "invalidated", "kind", "last_accessed_at", "pinned", "pinned_at", "scope",
    "source", "supersedes_id", "tags", "title", "updated_at", "version", "weight",
  ]);

  const scoped = await (await handleMemoryRequest(request("/api/memory?scope=项目"), env, waitCtx, "/api/memory")).json();
  expect("cutover 开：作用域过滤", scoped.memories.map((row) => row.id), ["mem_b"]);

  const searched = await (await handleMemoryRequest(request("/api/memory?q=ALPHA"), env, waitCtx, "/api/memory")).json();
  expect("cutover 开：搜索按标题/正文/标签子串、不分大小写", searched.memories.map((row) => row.id), ["mem_a"]);

  const tagged = await (await handleMemoryRequest(request("/api/memory?q=生活"), env, waitCtx, "/api/memory")).json();
  expect("cutover 开：搜索覆盖标签", tagged.memories.map((row) => row.id), ["mem_b"]);

  const detail = await (await handleMemoryRequest(request("/api/memory/mem_a"), env, waitCtx, "/api/memory/mem_a")).json();
  expect("cutover 开：详情读仓库", [detail.ok, detail.memory.id, detail.memory.version], [true, "mem_a", 2]);

  const missing = await handleMemoryRequest(request("/api/memory/mem_nope"), env, waitCtx, "/api/memory/mem_nope");
  expect("cutover 开：详情 404，不返回 D1 的假结果", [(await missing.json()).ok, missing.status], [false, 404]);
}

{
  const created = await handleMemoryRequest(post("/api/memory", { title: "新条目", scope: "全局", content: "正文", tags: ["新"] }), env, waitCtx, "/api/memory");
  const body = await created.json();
  expect("cutover 开：新建写入仓库", [created.status, body.ok, body.memory.title, body.memory.version], [201, true, "新条目", 1]);
  expect("双存开：新建同步镜像到 D1", sqlite.prepare("SELECT COUNT(*) AS n FROM memories WHERE id=?").get(body.memory.id).n, 1);

  // 写之后的读：假仓库每次提交都是新快照，repo-storage 的列表会按 commit 缓存
  // 解码结果，所以这里先断言「文件真的落进了新快照」，再断言响应形状。
  expect("cutover 开：新建的记忆文件进仓库", (repo.files().get("memory/" + body.memory.id + ".md") ?? "").includes("正文"), true);

  const updated = await handleMemoryRequest(patch("/api/memory/" + body.memory.id, { content: "改过的正文" }), env, waitCtx, "/api/memory/" + body.memory.id);
  const updatedBody = await updated.json();
  // 编辑的前提是能读到那一行；仓库行在假仓库里读不到时，会退到 D1 分支并 404。
  // 这条断言守住「编辑走仓库、version 递增」，读不到就是真的坏了。
  expect("cutover 开：编辑写仓库、version 递增", [updatedBody.ok, updatedBody.memory?.version, updatedBody.memory?.content], [true, 2, "改过的正文"]);

  const reread = await (await handleMemoryRequest(request("/api/memory/" + body.memory.id), env, waitCtx, "/api/memory/" + body.memory.id)).json();
  expect("cutover 开：改完再读还是新正文（写读一致）", reread.memory?.content, "改过的正文");

  const removed = await handleMemoryRequest(request("/api/memory/" + body.memory.id, { method: "DELETE" }), env, waitCtx, "/api/memory/" + body.memory.id);
  expect("cutover 开：删除返回软删除形状", [(await removed.json()).ok, (await handleMemoryRequest(request("/api/memory/" + body.memory.id), env, waitCtx, "/api/memory/" + body.memory.id)).status], [true, 404]);
}

{
  const ingest = await handleMemoryRequest(post("/api/memory/ingest", { text: "一段要入库的内容" }), env, waitCtx, "/api/memory/ingest");
  const body = await ingest.json();
  expect("双存开：ingest 走 D1 成功并同步仓库", [ingest.status, body.ok], [201, true]);

  const untagged = await handleMemoryRequest(post("/api/memory/tag-untagged", {}), env, waitCtx, "/api/memory/tag-untagged");
  expect("双存开：批量补标签不报仓库模式不支持", [(await untagged.json()).code ?? null, untagged.status], [null, 200]);

  const merge = await handleMemoryRequest(post("/api/memory/tags/merge", {}), env, waitCtx, "/api/memory/tags/merge");
  expect("双存开：批量合并标签不报仓库模式不支持（AI 不可用是业务错误）", [(await merge.json()).code ?? null, merge.status !== 409], [null, true]);

  const propList = await handleMemoryRequest(request("/api/memory/proposals"), env, waitCtx, "/api/memory/proposals");
  const propApprove = await handleMemoryRequest(post("/api/memory/proposals/pr_1/approve", {}), env, waitCtx, "/api/memory/proposals/pr_1/approve");
  expect("提案接口已移除：列表 404，操作路由未命中（null → 顶层 404）", [propList.status, propApprove], [404, null]);
}

// ---------------------------------------------------------------------------
// 切读打开：soul

const soulSeed = seed("soul", { id: "soul_1", agent_name: "助手", version: 3, created_at: NOW, updated_at: NOW, content: "人格正文" });

{
  const list = await (await handleSoulRequest(request("/api/soul"), env, waitCtx, "/api/soul")).json();
  expect("cutover 开：Soul 列表读仓库", list.souls.map((row) => [row.id, row.agent_name, row.version]), [["soul_1", "助手", 3]]);

  const detail = await (await handleSoulRequest(request("/api/soul/soul_1"), env, waitCtx, "/api/soul/soul_1")).json();
  expect("cutover 开：Soul 详情读仓库、形状不变", [detail.soul.content, detail.soul.sections, detail.soul.core_memories], ["人格正文", null, []]);

  const saved = await handleSoulRequest(patch("/api/soul/soul_1", { content: "新的人格正文" }), env, waitCtx, "/api/soul/soul_1");
  const savedBody = await saved.json();
  expect("cutover 开：Soul 保存写仓库、正文变化 +1", [savedBody.ok, savedBody.soul.version, savedBody.soul.content], [true, 4, "新的人格正文"]);

  const renamed = await handleSoulRequest(patch("/api/soul/soul_1", { agent_name: "新助手" }), env, waitCtx, "/api/soul/soul_1");
  const renamedBody = await renamed.json();
  expect("cutover 开：只改名不动版本号", [renamedBody.soul.agent_name, renamedBody.soul.version], ["新助手", 4]);

  const versions = await (await handleSoulRequest(request("/api/soul/soul_1/versions"), env, waitCtx, "/api/soul/soul_1/versions")).json();
  expect("双存开：版本列表回 D1 镜像历史（含当前版）", [versions.current_version, versions.versions.map((row) => row.version).includes(4)], [4, true]);

  const rollback = await handleSoulRequest(post("/api/soul/soul_1/rollback", { version: 3 }), env, waitCtx, "/api/soul/soul_1/rollback");
  const rollbackBody = await rollback.json();
  expect("双存开：回滚走 D1 版本历史成功", [rollback.status, rollbackBody.ok, rollbackBody.soul?.content], [200, true, "人格正文"]);

  const approve = await handleSoulRequest(post("/api/soul/soul_1/versions/5/approve", {}), env, waitCtx, "/api/soul/soul_1/versions/5/approve");
  const reject = await handleSoulRequest(post("/api/soul/soul_1/versions/5/reject", {}), env, waitCtx, "/api/soul/soul_1/versions/5/reject");
  expect("Soul 审核路由已移除（null → 顶层 404）", [approve, reject], [null, null]);

  expect("双存开：Soul 回滚后仓库文件同步为回滚正文", (repo.files().get(soulSeed.path) ?? "").includes("人格正文"), true);
}

// ---------------------------------------------------------------------------
// MCP 只存 D1：仓库里就算有 mcp/*.json 也不读，面板集合/详情/编辑全走 D1。

sqlite.exec(`CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, title TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '', endpoint_url TEXT NOT NULL DEFAULT '',
  transport TEXT NOT NULL DEFAULT 'http', launch_config_json TEXT,
  auth_type TEXT NOT NULL DEFAULT 'none', config_json TEXT,
  tags_json TEXT NOT NULL DEFAULT '[]', category TEXT NOT NULL DEFAULT '',
  summary TEXT, summary_source TEXT, status TEXT NOT NULL DEFAULT 'active',
  version INTEGER NOT NULL DEFAULT 1, ttl_seconds INTEGER NOT NULL DEFAULT 86400,
  snapshot_json TEXT, snapshot_at INTEGER, snapshot_status TEXT NOT NULL DEFAULT 'none',
  snapshot_error TEXT, content_hash TEXT NOT NULL DEFAULT '',
  ai_status TEXT NOT NULL DEFAULT 'pending', embedding TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, group_id TEXT
)`);
sqlite.prepare(
  "INSERT INTO mcp_servers(id,name,title,description,endpoint_url,transport,auth_type,tags_json,category,summary,created_at,updated_at) VALUES('mcp_one','one','第一个','说明','https://mcp.example.com/sse','sse','bearer',?,'效率','一句话',?,?)",
).run(JSON.stringify([{ text: "工具", source: "human" }]), NOW, NOW);
// 仓库里放一份同 id 的旧文件：面板绝不能读它。
repo.seed({ "mcp/mcp_one.json": JSON.stringify({ id: "mcp_one", name: "one", title: "仓库旧标题", endpoint_url: "https://old.example.com" }) });

{
  const list = await (await handleRegistryRequest(request("/api/mcp-servers"), env, waitCtx, "/api/mcp-servers")).json();
  expect("MCP 只存 D1：集合读 D1 不读仓库文件", list.servers.map((row) => [row.id, row.title]), [["mcp_one", "第一个"]]);

  const detail = await (await handleRegistryRequest(request("/api/mcp-servers/mcp_one"), env, waitCtx, "/api/mcp-servers/mcp_one")).json();
  expect("MCP 只存 D1：详情读 D1", [detail.server.title, detail.server.config_json], ["第一个", null]);

  const updated = await handleRegistryRequest(
    put("/api/mcp-servers/mcp_one", {
      name: "one",
      title: "改过的标题",
      description: "说明",
      endpoint_url: "https://mcp.example.com/sse",
      transport: "sse",
      auth_type: "bearer",
      category: "效率",
      summary: "一句话",
    }),
    env,
    waitCtx,
    "/api/mcp-servers/mcp_one",
  );
  const updatedBody = await updated.json();
  expect("MCP 只存 D1：编辑落 D1", [updatedBody.ok, updatedBody.server.title], [true, "改过的标题"]);
  expect("MCP 只存 D1：仓库文件不被改写", (repo.files().get("mcp/mcp_one.json") ?? "").includes("仓库旧标题"), true);

  const snapshot = await handleRegistryRequest(put("/api/mcp-servers/mcp_one", { snapshot_json: '{"tools":[]}' }), env, waitCtx, "/api/mcp-servers/mcp_one");
  expect("MCP 只存 D1：手动快照不再报仓库模式不支持", (await snapshot.json()).code ?? null, null);
}

// ---------------------------------------------------------------------------
// 切读打开：skill

const skillSeed = seed("skill", { id: "skill_1", name: "写作", description: "说明", status: "enabled", version: "1.0", used_by: "助手", group_id: null, created_at: NOW, updated_at: NOW, content: "技能正文" });

{
  const list = await (await handleExtrasRequest(request("/api/extras/skills"), env, waitCtx, "/api/extras/skills")).json();
  expect("cutover 开：Skills 集合读仓库、source 补 null", list.skills.map((row) => [row.id, row.name, row.source, row.content]), [["skill_1", "写作", null, "技能正文"]]);

  sqlite.exec(`SAVEPOINT badge_repo;
    CREATE TABLE agents(id TEXT, name TEXT, status TEXT, group_id TEXT, permissions TEXT, last_seen_at INTEGER,
      pinned_at INTEGER, created_at INTEGER, call_count INTEGER, avatar_icon TEXT, avatar_url TEXT);
    CREATE TABLE agent_avatars(agent_id TEXT);
    INSERT INTO agents(id,name,status,permissions) VALUES ('agent','Muse','active','["registry"]');
    DELETE FROM skills;`);
  const cards = await (await handleRegistryRequest(request("/api/agents"), env, waitCtx, "/api/agents")).json();
  expect("切读开：Agent 卡使用仓库 Skill 和 D1 MCP", [cards.agents[0].skill_count, cards.agents[0].mcp_count], [1, 1]);
  sqlite.exec("ROLLBACK TO badge_repo; RELEASE badge_repo");

  const updated = await handleExtrasRequest(patch("/api/extras/skills/skill_1", { description: "新说明" }), env, waitCtx, "/api/extras/skills/skill_1");
  const body = await updated.json();
  expect("cutover 开：Skills 编辑写仓库", [body.ok, body.skill.description], [true, "新说明"]);
  expect("cutover 开：Skills 写入落在仓库文件上", (repo.files().get(skillSeed.path) ?? "").includes("新说明"), true);
}

// ---------------------------------------------------------------------------
// 双存打开：overview 计数

{
  sqlite.exec("CREATE TABLE IF NOT EXISTS machines (id TEXT PRIMARY KEY, kind TEXT, status TEXT)");
  sqlite.exec("CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, name TEXT, status TEXT)");

  const overview = await (await handleOverviewRequest(request("/api/overview"), env, waitCtx, "/api/overview")).json();
  // 活记忆：mem_a、mem_b、mem_repo、mem_d1 + ingest 新建 1 条（新建又删的那条是墓碑）。
  expect("双存开：overview 记忆数合并仓库与 D1", overview.stats.memories, 5);
  expect("双存开：overview Soul 数来自仓库", overview.stats.souls, 1);
  expect("MCP 只存 D1：overview MCP 数 D1 行", [overview.stats.mcp_servers.total, overview.stats.mcp_servers.active], [1, 1]);

  const stats = await buildOverviewStats(db, NOW);
  expect("buildOverviewStats(db, now) 签名保持：只有 db 时走纯 D1 口径", [stats.memories, stats.souls], [5, 1]);
}

console.log(`\ncutover panel vectors: ${checks - failures} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
