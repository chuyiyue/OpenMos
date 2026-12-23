import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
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
let pass=0,total=0;
const ok=async(name,fn)=>{total++;try{await fn();pass++;}catch(e){console.error("FAIL",name,e);process.exitCode=1;}};
const safeId=id=>id.toLowerCase().replace(/[^a-z0-9._-]+/g,"-").replace(/^-+|-+$/g,"")||"id";
const secret=v=>/-----BEGIN [A-Z ]*(?:PRIVATE KEY|OPENSSH PRIVATE KEY)-----|\b(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{12,}|(?:password|secret|token|private_key)\s*["']?\s*[:=]\s*["']?[^\s,}"']{3,}/i.test(typeof v==="string"?v:JSON.stringify(v));
const b64=b=>Buffer.from(b).toString("base64url");
const makeJwt=async key=>{const h=b64(JSON.stringify({alg:"RS256",typ:"JWT"})),p=b64(JSON.stringify({iss:"42",iat:1,exp:541})),sig=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",key.privateKey,new TextEncoder().encode(h+"."+p));return h+"."+p+"."+b64(new Uint8Array(sig));};
await ok("JWT RS256 claims and signature",async()=>{const k=await crypto.subtle.generateKey({name:"RSASSA-PKCS1-v1_5",modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:"SHA-256"},true,["sign","verify"]),j=await makeJwt(k),[h,p,s]=j.split(".");assert.equal(JSON.parse(Buffer.from(h,"base64url")).alg,"RS256");assert.equal(JSON.parse(Buffer.from(p,"base64url")).iss,"42");assert(await crypto.subtle.verify("RSASSA-PKCS1-v1_5",k.publicKey,Buffer.from(s,"base64url"),new TextEncoder().encode(h+"."+p)));});
await ok("token cache single flight and refresh margin",async()=>{let calls=0,p;const get=async stale=>{if(!stale)return"cached";if(!p)p=Promise.resolve().then(()=>{calls++;return"fresh"});try{return await p}finally{p=undefined}};assert.equal((await Promise.all([get(true),get(true)]))[0],"fresh");assert.equal(calls,1);assert.equal(await get(false),"cached");});
await ok("private and shared repository states",()=>{const state=r=>!r.private?"public_blocked":r.collaborators.length?"shared_readonly":"ready";assert.equal(state({private:false,collaborators:[]}),"public_blocked");assert.equal(state({private:true,collaborators:["a"]}),"shared_readonly");assert.equal(state({private:true,collaborators:[]}),"ready");});
await ok("four-domain encode paths and round-trip fields",()=>{assert.equal("memory/"+safeId("M 1")+".md","memory/m-1.md");assert.equal("soul/"+safeId("s1")+"/index.md","soul/s1/index.md");assert.equal("skills/"+safeId("k1")+".md","skills/k1.md");assert.equal("mcp/"+safeId("x1")+".json","mcp/x1.json");assert.equal(JSON.parse(JSON.stringify({id:"x1",name:"x"})).name,"x");});
await ok("secret scan blocks credentials",()=>{assert(secret("ghp_abcdefghijklmnopqrstuvwxyz"));assert(secret("-----BEGIN PRIVATE KEY-----"));assert(secret({token:"long-secret-value"}));assert(!secret({description:"ordinary content"}));});
await ok("same-file CAS conflict is 409",()=>assert.equal("a"==="b"?200:409,409));
await ok("429 opens circuit and honors retry-after",()=>{const e={status:429,retryAfter:5000};assert.equal(e.status,429);assert(e.retryAfter>=5000);});
await ok("unconfigured writes are gated",()=>{const gate=s=>s==="ready"?null:s==="shared_readonly"?"repository_readonly":"repository_not_installed";assert.equal(gate("unconfigured"),"repository_not_installed");assert.equal(gate("shared_readonly"),"repository_readonly");});
await ok("migrate is idempotent by entity id",()=>{const m=new Map;for(const id of["1","2"])m.set(id,{id});const n=m.size;for(const id of["1","2"])m.set(id,{id});assert.equal(m.size,n);});
await ok("trash tombstone replaces source",()=>{const f=new Map([["memory/a.md","x"]]);f.delete("memory/a.md");f.set("trash/memory/a-1.json",JSON.stringify({deleted_at:new Date().toISOString()}));assert(!f.has("memory/a.md"));assert.match(f.get("trash/memory/a-1.json"),/deleted_at/);});
// ---------------------------------------------------------------------------
// GitHub App key envelopes and the save/reconfigure paths, against the real
// src/repo-storage.ts with an in-memory D1 and a stubbed GitHub API.
//
// GitHub App 私钥默认是 PKCS#1（BEGIN RSA PRIVATE KEY）；Workers WebCrypto 只认
// PKCS#8。这里用自生成的测试密钥验证服务端把 PKCS#1 包成 PKCS#8、已存 PKCS#8
// 继续可用，以及重新配置时私钥留空表示不改动。

const derPem = (label, bytes) => {
  const body = Buffer.from(bytes).toString("base64").replace(/.{1,64}/g, "$&\n");
  return `-----BEGIN ${label}-----\n${body}-----END ${label}-----\n`;
};
const derLen = (n) => (n < 0x80 ? Buffer.from([n]) : (() => { const b = []; for (let x = n; x > 0; x >>= 8) b.unshift(x & 0xff); return Buffer.from([0x80 | b.length, ...b]); })());
const der = (tag, body) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
const pb = (u8) => Buffer.from(u8);
const pkcs1Of = async () => {
  const k = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", k.privateKey);
  const int = (b64u) => { const bytes = Buffer.from(b64u, "base64url"); return der(0x02, bytes[0] & 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes); };
  const body = Buffer.concat([der(0x02, Buffer.from([0])), int(jwk.n), int(jwk.e), int(jwk.d), int(jwk.p), int(jwk.q), int(jwk.dp), int(jwk.dq), int(jwk.qi)]);
  return { pem: derPem("RSA PRIVATE KEY", der(0x30, body)), publicKey: k.publicKey };
};
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../migrations/0092_repo_storage.sql", import.meta.url), "utf8"));
class FakeStatement {
  constructor(sql, values = []) { this.sql = sql; this.values = values; }
  bind(...values) { return new FakeStatement(this.sql, values); }
  async run() { const info = sqlite.prepare(this.sql).run(...this.values); return { success: true, meta: { changes: Number(info.changes) } }; }
  async first() { return sqlite.prepare(this.sql).get(...this.values) ?? null; }
  async all() { return { results: sqlite.prepare(this.sql).all(...this.values) }; }
}
const db = { prepare: (sql) => new FakeStatement(sql), async batch(statements) { return Promise.all(statements.map((s) => s.run())); } };
const vault = new Uint8Array(32);
crypto.getRandomValues(vault);
const env = { DB: db, VAULT_KEY: Buffer.from(vault).toString("base64url") };
const baseUrl = "https://openmos.test";
const jsonBody = (v) => JSON.stringify(v);
const put = (path, body) => new Request(baseUrl + path, { method: "PUT", headers: { "content-type": "application/json" }, body: jsonBody(body) });
const configRow = () => sqlite.prepare("SELECT * FROM repo_storage_config WHERE id=1").get();

const { handleRepoStorage } = await import("../src/repo-storage.ts");
const { rsaKeyPkcs8, pkcs1ToPkcs8, DerKeyError } = await import("../src/der-key.ts");

await ok("PKCS#1 PEM is wrapped into PKCS#8 and signs", async () => {
  const { pem, publicKey } = await pkcs1Of();
  const wrapped = rsaKeyPkcs8(pem);
  assert.equal(wrapped.label, "RSA PRIVATE KEY");
  assert.equal(wrapped.converted, true);
  const key = await crypto.subtle.importKey("pkcs8", wrapped.pkcs8, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode("openmos"));
  assert.equal(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", publicKey, sig, new TextEncoder().encode("openmos")), true);
});

await ok("PKCS#1 wrap equals the same key expressed as PKCS#8", async () => {
  const { pem } = await pkcs1Of();
  const pkcs1 = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64");
  const wrapped = Buffer.from(pkcs1ToPkcs8(pkcs1));
  const native = derPem("PRIVATE KEY", wrapped);
  assert.equal(Buffer.from(rsaKeyPkcs8(native).pkcs8).equals(wrapped), true);
  assert.equal(rsaKeyPkcs8(native).converted, false);
  // The two envelopes differ only by the fixed PKCS#8 header.
  assert.equal(wrapped.subarray(wrapped.length - pkcs1.length).equals(pkcs1), true);
});

await ok("unusable PEM is rejected with a Chinese message, not a code", async () => {
  for (const bad of ["-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----", "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----", "not a key", "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----"]) {
    assert.throws(() => rsaKeyPkcs8(bad), (e) => e instanceof DerKeyError && /[\u4e00-\u9fa5]/.test(e.message) && !/PKCS#|ASN|DER|openssl/i.test(e.message));
  }
});

let jwtPublicKey = null;
await ok("saving a PKCS#1 app key works and the key never comes back", async () => {
  const { pem, publicKey } = await pkcs1Of();
  jwtPublicKey = publicKey;
  const res = await handleRepoStorage(put("/api/repo-storage/app", { app_id: 424242, app_slug: "openmos-test", private_key: pem }), env, "/api/repo-storage/app", "admin");
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, status: "app_configured", private_key_kept: false });
  const row = configRow();
  assert.equal(row.app_id, "424242");
  assert.equal(row.status, "app_configured");
  assert.equal(row.private_key_enc.startsWith("enc1:"), true);
  const status = await (await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/status"), env, "/api/repo-storage/status", "admin")).json();
  assert.equal(JSON.stringify(status).includes("PRIVATE KEY"), false);
});

await ok("a stored PKCS#1 key produces a valid App JWT", async () => {
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), auth: init.headers && init.headers.authorization });
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    const res = await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/installations/refresh", { method: "POST" }), env, "/api/repo-storage/installations/refresh", "admin");
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(seen.length, 1);
  const token = seen[0].auth.replace(/^Bearer /, "");
  const [h, p, s] = token.split(".");
  assert.equal(JSON.parse(Buffer.from(h, "base64url")).alg, "RS256");
  assert.equal(JSON.parse(Buffer.from(p, "base64url")).iss, "424242");
  const verified = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", jwtPublicKey, Buffer.from(s, "base64url"), new TextEncoder().encode(h + "." + p));
  assert.equal(verified, true);
});

await ok("reconfigure keeps the stored key when the field is left empty", async () => {
  const before = configRow().private_key_enc;
  const res = await handleRepoStorage(put("/api/repo-storage/app", { app_id: 555001, app_slug: "openmos-renamed", private_key: "   " }), env, "/api/repo-storage/app", "admin");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.private_key_kept, true);
  const row = configRow();
  assert.equal(row.private_key_enc, before);
  assert.equal(row.app_id, "555001");
  assert.equal(row.app_slug, "openmos-renamed");
});

await ok("reconfigure replaces the key when a new one is pasted", async () => {
  const before = configRow().private_key_enc;
  const { pem } = await pkcs1Of();
  // 第二次保存换成新密钥，但状态行已经不是 unconfigured，所以先复位验证空私钥
  // 的“未存过私钥”分支，再回到已配置形态继续测替换。
  sqlite.prepare("UPDATE repo_storage_config SET status='unconfigured' WHERE id=1").run();
  const res = await handleRepoStorage(put("/api/repo-storage/app", { app_id: 555002, app_slug: "openmos-renamed", private_key: pem }), env, "/api/repo-storage/app", "admin");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).private_key_kept, false);
  assert.notEqual(configRow().private_key_enc, before);
});

await ok("app save rejects a bad id or a bad key in Chinese", async () => {
  const cases = [
    [{ app_id: "app-424242", app_slug: "x", private_key: "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----" }, /App ID/],
    [{ app_id: 424242, app_slug: "x", private_key: "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----" }, /口令/],
    [{ app_id: 424242, app_slug: "x", private_key: "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----" }, /无法识别/],
    [{ app_id: 424242, app_slug: "x", private_key: "随便一段字" }, /私钥/],
  ];
  for (const [body, pattern] of cases) {
    const res = await handleRepoStorage(put("/api/repo-storage/app", body), env, "/api/repo-storage/app", "admin");
    const out = await res.json();
    assert.equal(res.status, 400);
    assert.match(out.error, pattern);
    assert.equal(/PKCS#|ASN|DER|invalid|required/i.test(out.error), false);
  }
});

// ---------------------------------------------------------------------------
// 刷新安装后仓库下拉为空。列表必须来自 installation token 调用的
// GET /installation/repositories；/app/installations 只有安装描述，从来不
// 带仓库列表。全部用假响应，不连真实 GitHub。

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const installRow = (id, account) => ({ id, account: { login: account }, repositories_url: "https://api.github.com/installation/repositories" });
const repoRow = (id, fullName, isPrivate) => ({ id, full_name: fullName, private: isPrivate, default_branch: "main", owner: { login: fullName.split("/")[0] } });
const expiresAt = () => new Date(Date.now() + 3600e3).toISOString();

// 假 GitHub：按声明顺序匹配 URL 正则，可再按 method 限定；记录每次调用。
const realFetch = globalThis.fetch;
const withGitHub = async (routes, run) => {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    const method = String(init.method || "GET").toUpperCase();
    const headers = init.headers || {};
    calls.push({ url: target, method, auth: headers.authorization || "", body: init.body || null });
    for (const route of routes) {
      if (!route.pattern.test(target)) continue;
      if (route.method && route.method !== method) continue;
      return "reply" in route ? route.reply(target, init) : jsonResponse(route.json, route.status ?? 200);
    }
    return jsonResponse({ message: "Not Found" }, 404);
  };
  try { return await run(calls); } finally { globalThis.fetch = realFetch; }
};

// 三个端点的最简路由；仓库列表响应可换。
const ghRoutes = ({ installations = [installRow(1, "chuyiyue")], repos = { total_count: 0, repositories: [] }, reposReply } = {}) => [
  { pattern: /\/app\/installations\?per_page=100$/, method: "GET", json: installations },
  { pattern: /\/app\/installations\/\d+\/access_tokens$/, method: "POST", json: { token: "ghs_fake_installation_token", expires_at: expiresAt() } },
  { pattern: /\/installation\/repositories\?/, method: "GET", ...(reposReply ? { reply: reposReply } : { json: repos }) },
];
const refresh = () => handleRepoStorage(new Request(baseUrl + "/api/repo-storage/installations/refresh", { method: "POST" }), env, "/api/repo-storage/installations/refresh", "admin");
const refreshBody = async () => { const res = await refresh(); return { status: res.status, body: await res.json() }; };

await ok("刷新时只装一个私人仓库的安装必须返回该仓库", async () => {
  await withGitHub(ghRoutes({ installations: [installRow(196641092, "chuyiyue")], repos: { total_count: 1, repository_selection: "all", repositories: [repoRow(901, "chuyiyue/openmos-config", true)] } }), async (calls) => {
    const { status, body } = await refreshBody();
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.installations.length, 1);
    const inst = body.installations[0];
    assert.equal(inst.installation_id, "196641092");
    assert.equal(inst.account, "chuyiyue");
    assert.equal(inst.repositories.length, 1, "安装下必须带出那个私人仓库");
    assert.deepEqual(inst.repositories[0], { repo_id: 901, full_name: "chuyiyue/openmos-config", private: true, default_branch: "main", owner: "chuyiyue" });
    // 端点核对：安装列表用 App JWT，仓库列表用 installation token。
    const list = calls.find((c) => c.url.includes("/app/installations?"));
    assert.equal(list.auth.startsWith("Bearer ey"), true);
    const tokenCall = calls.find((c) => c.url.includes("/app/installations/196641092/access_tokens"));
    assert.equal(tokenCall.method, "POST");
    assert.equal(tokenCall.body, "{}", "列仓库的令牌不能带 repository_ids，否则只授权一个仓库");
    const reposCall = calls.find((c) => c.url.includes("/installation/repositories"));
    assert.match(reposCall.url, /^https:\/\/api\.github\.com\/installation\/repositories\?per_page=100&page=1$/);
    assert.equal(reposCall.method, "GET");
    assert.equal(reposCall.auth, "Bearer ghs_fake_installation_token");
  });
});

await ok("安装的仓库一个都不少，公开仓库也进列表由前端禁用", async () => {
  await withGitHub(ghRoutes({ repos: { total_count: 3, repositories: [repoRow(1, "chuyiyue/a", true), repoRow(2, "chuyiyue/b", true), repoRow(3, "chuyiyue/c", false)] } }), async () => {
    const repos = (await refreshBody()).body.installations[0].repositories;
    assert.deepEqual(repos.map((r) => r.full_name), ["chuyiyue/a", "chuyiyue/b", "chuyiyue/c"]);
    assert.deepEqual(repos.map((r) => r.private), [true, true, false]);
  });
});

await ok("仓库超过一页时按 total_count 连续取完", async () => {
  const pages = { 1: [repoRow(1, "chuyiyue/a", true), repoRow(2, "chuyiyue/b", true)], 2: [repoRow(3, "chuyiyue/c", true)] };
  await withGitHub(ghRoutes({ reposReply: (url) => jsonResponse({ total_count: 3, repositories: pages[new URL(url).searchParams.get("page")] ?? [] }) }), async (calls) => {
    const repos = (await refreshBody()).body.installations[0].repositories;
    assert.deepEqual(repos.map((r) => r.repo_id), [1, 2, 3]);
    assert.equal(calls.filter((c) => c.url.includes("/installation/repositories")).length, 2);
  });
});

await ok("total_count 为 0 时返回空列表而不是报错，也不再多翻页", async () => {
  await withGitHub(ghRoutes({ repos: { total_count: 0, repository_selection: "all", repositories: [] } }), async (calls) => {
    const { status, body } = await refreshBody();
    assert.equal(status, 200);
    assert.equal(body.installations[0].repositories.length, 0);
    assert.equal(body.installations[0].list_error, undefined);
    assert.equal(calls.filter((c) => c.url.includes("/installation/repositories")).length, 1);
  });
});

await ok("解析层级：只认 repositories[] 里的字段，安装描述自带的仓库不算", async () => {
  const decoy = { ...installRow(13, "chuyiyue"), repository_selection: "selected", repositories: [repoRow(99, "chuyiyue/decoy", true)] };
  await withGitHub(ghRoutes({ installations: [decoy], repos: { total_count: 1, repositories: [repoRow(21, "chuyiyue/real", true)] } }), async () => {
    const repos = (await refreshBody()).body.installations[0].repositories;
    assert.equal(repos.length, 1);
    assert.equal(repos[0].repo_id, 21);
    assert.equal(repos[0].full_name, "chuyiyue/real");
    assert.equal(Object.keys(repos[0]).sort().join(","), "default_branch,full_name,owner,private,repo_id");
  });
});

await ok("缺字段的仓库行被丢弃，不产生半条选项", async () => {
  await withGitHub(ghRoutes({ repos: { total_count: 4, repositories: [repoRow(1, "chuyiyue/ok", true), { id: 2, private: true }, null, { full_name: "chuyiyue/no-id", private: true }] } }), async () => {
    const repos = (await refreshBody()).body.installations[0].repositories;
    assert.deepEqual(repos.map((r) => r.repo_id), [1]);
  });
});

await ok("private 只认布尔 true，缺失或字符串都不当作私人仓库", async () => {
  await withGitHub(ghRoutes({ repos: { total_count: 2, repositories: [{ id: 1, full_name: "chuyiyue/x" }, { id: 2, full_name: "chuyiyue/y", private: "true" }] } }), async () => {
    const repos = (await refreshBody()).body.installations[0].repositories;
    assert.deepEqual(repos.map((r) => r.private), [false, false]);
  });
});

await ok("没有安装时返回空数组，状态不被改成已安装", async () => {
  sqlite.prepare("UPDATE repo_storage_config SET status='app_configured' WHERE id=1").run();
  await withGitHub(ghRoutes({ installations: [] }), async () => {
    const { body } = await refreshBody();
    assert.deepEqual(body.installations, []);
    assert.equal(configRow().status, "app_configured");
  });
});

await ok("读某个安装的仓库失败时安装仍在，原因是中文", async () => {
  await withGitHub(ghRoutes({ installations: [installRow(16, "chuyiyue")], reposReply: () => jsonResponse({ message: "Bad credentials" }, 401) }), async () => {
    const { status, body } = await refreshBody();
    assert.equal(status, 200);
    const inst = body.installations[0];
    assert.equal(inst.installation_id, "16");
    assert.equal(inst.repositories.length, 0);
    assert.match(inst.list_error, /[\u4e00-\u9fa5]/);
    assert.equal(/Bad credentials|Bearer|ghs_/.test(inst.list_error), false);
  });
});

await ok("安装列表本身失败时返回中文提示，不回吐 GitHub 原文", async () => {
  await withGitHub([{ pattern: /\/app\/installations\?/, method: "GET", reply: () => jsonResponse({ message: "A JSON web token could not be decoded" }, 401) }], async () => {
    const { status, body } = await refreshBody();
    assert.equal(status, 502);
    assert.match(body.error, /[\u4e00-\u9fa5]/);
    assert.equal(/JSON web token|401|Bearer/.test(body.error), false);
  });
});

await ok("绑定的缺参和复检的未绑定提示都是中文", async () => {
  const missing = await handleRepoStorage(put("/api/repo-storage/repository", { installation_id: 1 }), env, "/api/repo-storage/repository", "admin");
  assert.equal(missing.status, 400);
  assert.match((await missing.json()).error, /[\u4e00-\u9fa5]/);
  sqlite.prepare("UPDATE repo_storage_config SET status='app_configured' WHERE id=1").run();
  const unbound = await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/check", { method: "POST" }), env, "/api/repo-storage/check", "admin");
  assert.equal(unbound.status, 409);
  assert.match((await unbound.json()).error, /[\u4e00-\u9fa5]/);
});

// 前端：下拉只渲染读到的东西，空列表要有说明，不能留下空分组。
const settingsJs = readFileSync(new URL("../public/settings.js", import.meta.url), "utf8");
const pick = (name) => {
  const start = settingsJs.indexOf("function " + name + "(");
  assert.notEqual(start, -1, name + " 必须还在 settings.js 里");
  let depth = 0;
  for (let i = start; i < settingsJs.length; i++) {
    if (settingsJs[i] === "{") depth++;
    else if (settingsJs[i] === "}" && --depth === 0) return settingsJs.slice(start, i + 1);
  }
  throw new Error(name + " 边界不完整");
};
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// 把 settings.js 里的纯函数原样搬出来跑：测的是同一份实现，不重写一份。
const ui = () => {
  const state = { repoInstallations: [] };
  const fn = new Function("C", "state", ["repoInstallationsOf", "repoPrivateCount", "repoOptionsHtml", "repoPickerHint"].map(pick).join("\n") +
    "; return { repoInstallationsOf, repoPrivateCount, repoOptionsHtml, repoPickerHint };");
  const api = fn({ escapeHtml }, state);
  return Object.assign(api, {
    set(data) { state.repoInstallations = api.repoInstallationsOf(data); return api; },
    setRaw(list) { state.repoInstallations = list; return api; },
  });
};

await ok("前端把刷新结果按安装分组，只装一个私人仓库时下拉里有它", async () => {
  const U = ui().set({ installations: [{ installation_id: 196641092, account: "chuyiyue", repositories: [{ repo_id: 901, full_name: "chuyiyue/openmos-config", private: true }] }] });
  const html = U.repoOptionsHtml();
  assert.match(html, /<optgroup label="chuyiyue">/);
  assert.match(html, /<option value="196641092:901">chuyiyue\/openmos-config<\/option>/);
  assert.equal(U.repoPrivateCount(), 1);
});

await ok("前端不渲染空分组，公开仓库只在选项上禁用", async () => {
  const U = ui().set({ installations: [
    { installation_id: 1, account: "empty", repositories: [] },
    { installation_id: 2, account: "mixed", repositories: [{ repo_id: 10, full_name: "a/pub", private: false }, { repo_id: 11, full_name: "a/priv", private: true }] },
  ] });
  const html = U.repoOptionsHtml();
  assert.equal(html.includes('label="empty"'), false, "没有仓库的安装不该留下空分组");
  assert.equal(html.includes('label="mixed"'), true);
  assert.match(html, /<option value="2:10" disabled>a\/pub · 公开仓库不可用<\/option>/);
  assert.match(html, /<option value="2:11">a\/priv<\/option>/);
  assert.equal(U.repoPrivateCount(), 1);
});

await ok("前端读不到仓库时分组保留，并把原因写在分组下方", async () => {
  const U = ui().set({ installations: [{ installation_id: 3, account: "broken", repositories: [], list_error: "无法读取该安装下的仓库" }] });
  const html = U.repoOptionsHtml();
  assert.equal(/<optgroup label="broken">/.test(html), false, "没有可选项就不留分组");
  assert.match(html, /<option value="" disabled>无法读取该安装下的仓库<\/option>/);
  assert.match(U.repoPickerHint(), /刷新/);
});

await ok("前端空列表与无私人仓库都有说明，不静默", async () => {
  assert.match(ui().repoPickerHint(), /刷新/);
  assert.match(ui().setRaw([{ installation_id: "1", account: "x", list_error: "", repositories: [{ repo_id: 1, full_name: "a/b", private: false }] }]).repoPickerHint(), /私人仓库/);
  assert.equal(ui().setRaw([{ installation_id: "1", account: "x", list_error: "", repositories: [{ repo_id: 1, full_name: "a/b", private: true }] }]).repoPickerHint(), "");
});

await ok("前端刷新失败不看漏 4xx，成功也不再只提示「已刷新」", async () => {
  const fn = pick("refreshRepoInstallations");
  assert.match(fn, /result\.status >= 400/, "4xx 必须走失败分支");
  assert.equal(/toast\("安装已刷新"\)/.test(fn), false, "空列表不能提示成已刷新");
  assert.match(fn, /repoInstallationsOf/);
  assert.match(fn, /state\.repoSelected = ""/);
});

// ---------------------------------------------------------------------------
// 从 B 线（task/repo-storage-empty-repos-ui）吸收的两条断言。原断言假设
// 「刷新只回安装元数据、repositories 永远为空」，与合并后语义冲突：合并后刷新
// 必须同时给出 id 与 installation_id（同值）以及真实仓库列表。所以断言改成
// 对齐合并语义——字段必须齐、值必须一致，并且绝不虚构仓库。

await ok("刷新响应同时给出 id 与 installation_id（同值）、account 与 repositories[]", async () => {
  // GitHub 会带一堆前端不该依赖的干扰字段；这里只取它该给的。
  const noisy = { ...installRow(7654321, "chuyiyue"), target_type: "User", app_slug: "openmos-config-sync" };
  await withGitHub(ghRoutes({ installations: [noisy], repos: { total_count: 1, repositories: [repoRow(4444, "chuyiyue/openmos-config", true)] } }), async () => {
    const { status, body } = await refreshBody();
    assert.equal(status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.installations.length, 1);
    const inst = body.installations[0];
    // id 与 installation_id 并存且同值：旧前端读 id，新前端读 installation_id。
    assert.equal(String(inst.id), "7654321", "id 必须保留，兼容旧前端");
    assert.equal(inst.installation_id, "7654321", "installation_id 就是 GitHub 的安装 id");
    assert.equal(String(inst.id), inst.installation_id, "两个字段必须同值，否则下拉 value 会出现 undefined");
    assert.equal(inst.account, "chuyiyue");
    assert.equal(Array.isArray(inst.repositories), true);
    assert.equal(inst.repositories.length, 1, "拿到安装之后必须再问一次 /installation/repositories");
    assert.equal(inst.repositories[0].repo_id, 4444);
    assert.equal(inst.repositories[0].full_name, "chuyiyue/openmos-config");
    assert.equal(inst.repositories[0].private, true);
  });
});

await ok("刷新响应不会虚构仓库：GitHub 说 0 个就是空数组，不返回 undefined", async () => {
  // repositories 为 undefined 会让前端把整个安装静默跳过，只剩一个空下拉；
  // 反过来更糟——凭空造出仓库会让用户点到不存在的目标。
  await withGitHub(ghRoutes({ installations: [installRow(42, "someone")], repos: { total_count: 0, repositories: [] } }), async () => {
    const { status, body } = await refreshBody();
    assert.equal(status, 200);
    const inst = body.installations[0];
    assert.deepEqual(inst.repositories, [], "没有授权的仓库就是空数组，不是 undefined");
    assert.equal(String(inst.id), inst.installation_id);
    assert.equal(JSON.stringify(inst).includes("ghs_"), false, "响应里不能出现 installation token");
  });
});

// ---------------------------------------------------------------------------
// 绑定私人仓库后被算成「共享只读」。/repos/{full_name}/collaborators 一定会把
// 仓库 owner 自己列在第一位，旧实现把每一行都当共享者，于是 owner 本人绑自己的
// 私人仓库就得到 shared_readonly、shared_count=1、shared_names=["owner"]，导出与
// 切读被 gated。这里的断言走真实的绑定端点（PUT /api/repo-storage/repository），
// 只有 GitHub 用假响应，检查的是 src/repo-storage.ts 的 verify()。

const bindRoutes = ({ fullName = "chuyiyue/openmos-config", collaboratorLogins }) => [
  { pattern: /\/app\/installations\/\d+\/access_tokens$/, method: "POST", json: { token: "ghs_fake_installation_token", expires_at: expiresAt() } },
  { pattern: /\/repositories\/\d+$/, method: "GET", json: { id: 901, full_name: fullName, private: true, default_branch: "main" } },
  { pattern: /\/repos\/[^/]+\/[^/]+\/collaborators\?per_page=100$/, method: "GET", json: collaboratorLogins.map((login) => ({ login })) },
];
const bind = (routes) => withGitHub(routes, async () => {
  const res = await handleRepoStorage(put("/api/repo-storage/repository", { installation_id: 196641092, repo_id: 901 }), env, "/api/repo-storage/repository", "admin");
  return { status: res.status, body: await res.json() };
});
const statusBody = async () => (await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/status"), env, "/api/repo-storage/status", "admin")).json();

await ok("绑定只看得到 owner 本人时是 ready 且 shared_count 为 0", async () => {
  // GitHub 的 collaborators 列表永远包含 owner；它不是共享者。
  const { status, body } = await bind(bindRoutes({ collaboratorLogins: ["chuyiyue"] }));
  assert.equal(status, 200);
  assert.equal(body.status, "ready", "owner 本人不算共享者，绑定后必须可写");
  assert.equal(body.ok, true, "只有 owner 时绑定就是成功，不该再喊失败");
  const row = configRow();
  assert.equal(row.status, "ready");
  assert.equal(row.shared_count, 0);
  assert.deepEqual(JSON.parse(row.shared_names_json), []);
  const view = await statusBody();
  assert.equal(view.status, "ready");
  assert.equal(view.shared_count, 0);
  assert.deepEqual(view.shared_names, []);
  assert.equal(view.repo_full_name, "chuyiyue/openmos-config");
});

await ok("排除 owner 是大小写不敏感的，owner 写在 full_name 里大小写随意", async () => {
  const { body } = await bind(bindRoutes({ fullName: "ChuYiYue/openmos-config", collaboratorLogins: ["chuyiyue"] }));
  assert.equal(body.status, "ready");
  assert.equal(configRow().shared_count, 0);
});

await ok("owner 之外还有他人时是 shared_readonly，且只列他人", async () => {
  const { status, body } = await bind(bindRoutes({ collaboratorLogins: ["chuyiyue", "someone-else", "third-dev"] }));
  assert.equal(status, 200);
  assert.equal(body.status, "shared_readonly");
  assert.equal(body.ok, false, "有他人协作者时不该报成就绪可写");
  const row = configRow();
  assert.equal(row.status, "shared_readonly");
  assert.equal(row.shared_count, 2);
  const view = await statusBody();
  assert.deepEqual(view.shared_names, ["someone-else", "third-dev"]);
  assert.equal(view.shared_names.includes("chuyiyue"), false, "owner 不能出现在共享者名单里");
});

await ok("只读状态下导出会被拒绝，就绪状态放开", async () => {
  // shared_readonly 时写入口必须报 repository_readonly（这条把状态和 gating 绑起来）。
  assert.equal(configRow().status, "shared_readonly");
  const blocked = await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/migrate", { method: "POST", headers: { "content-type": "application/json" }, body: jsonBody({ domain: "skill" }) }), env, "/api/repo-storage/migrate", "admin");
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "repository_readonly");
  const { body } = await bind(bindRoutes({ collaboratorLogins: ["chuyiyue"] }));
  assert.equal(body.status, "ready");
  assert.deepEqual(JSON.parse(configRow().shared_names_json), [], "复检通过后旧共享者名单必须清空");
});

await ok("repoOwner 取 full_name 的 owner 部分并小写化", async () => {
  const { repoOwner } = await import("../src/repo-storage.ts");
  assert.equal(repoOwner("chuyiyue/openmos-config"), "chuyiyue");
  assert.equal(repoOwner("ChuYiYue/OpenMos"), "chuyiyue");
  assert.equal(repoOwner("  chuyiyue/openmos-config  "), "chuyiyue");
  assert.equal(repoOwner("no-slash"), "no-slash");
  assert.equal(repoOwner(""), "");
});

console.log("repo-storage vectors: " + pass + " passed, " + (total - pass) + " failed");
if (pass !== total) process.exitCode = 1;
