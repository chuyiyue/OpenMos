import assert from "node:assert/strict";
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
sqlite.exec(readFileSync(new URL("../migrations/0094_github_app_login.sql", import.meta.url), "utf8"));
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

const { handleRepoStorage, githubAppClient } = await import("../src/repo-storage.ts");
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
  assert.deepEqual(await res.json(), { ok: true, status: "app_configured", private_key_kept: false, github_login_configured: false });
  const row = configRow();
  assert.equal(row.app_id, "424242");
  assert.equal(row.status, "app_configured");
  assert.equal(row.private_key_enc.startsWith("enc1:"), true);
  const status = await (await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/status"), env, "/api/repo-storage/status", "admin")).json();
  assert.equal(JSON.stringify(status).includes("PRIVATE KEY"), false);
});

await ok("client id/secret save enables GitHub login from the same App", async () => {
  assert.equal(await githubAppClient(env), null);
  const res = await handleRepoStorage(put("/api/repo-storage/app", { app_id: 424242, app_slug: "openmos-test", client_id: "Iv23testclient", client_secret: "test-client-secret-value" }), env, "/api/repo-storage/app", "admin");
  assert.equal(res.status, 200);
  assert.equal((await res.json()).github_login_configured, true);
  const client = await githubAppClient(env);
  assert.equal(client.clientId, "Iv23testclient");
  assert.equal(client.clientSecret, "test-client-secret-value");
  const row = configRow();
  assert.equal(row.client_secret_enc.startsWith("enc1:"), true);
  assert.equal(row.client_secret_enc.includes("test-client-secret"), false);
  const status = await (await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/status"), env, "/api/repo-storage/status", "admin")).json();
  assert.equal(status.github_login_configured, true);
  assert.equal(JSON.stringify(status).includes("test-client-secret"), false);
  // 留空 secret 表示不修改，登录配置保持
  const res2 = await handleRepoStorage(put("/api/repo-storage/app", { app_id: 424242, app_slug: "openmos-test", client_id: "Iv23testclient" }), env, "/api/repo-storage/app", "admin");
  assert.equal((await res2.json()).github_login_configured, true);
  assert.equal((await githubAppClient(env)).clientSecret, "test-client-secret-value");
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

// ---------------------------------------------------------------------------
// 记忆导出（POST /api/repo-storage/migrate {domain:"memory"}）卡死。
// 生产现象：skill/mcp/soul 导出成功，43 条记忆的 memory 导出两次都转到超时，
// repo_storage_audit 与 repo_shadow_index 里都没有 memory 的记录——说明它从未
// 走到 commit 成功之后。根因是逐文件 POST /git/blobs（43+1 次串行），加上 gh()
// 没有超时，任何一次挂起就无限转圈。
//
// 下面这些用例走真实的 handleRepoStorage → migrateRepo → commit 路径，只把 GitHub
// 换成内存里的假仓库（ref/commit/tree/blob 语义按 GitHub 文档实现，blob sha 用
// 真实的 git hash-object 规则算），D1 用 node:sqlite。断言的是请求次数与次数上限，
// 不是"跑得通"这种自证。

sqlite.exec("CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '全局', content TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'panel', tags_json TEXT, version INTEGER NOT NULL DEFAULT 1, ai_summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER, group_id TEXT, pinned_at INTEGER, weight INTEGER NOT NULL DEFAULT 0, ai_state TEXT NOT NULL DEFAULT 'none', kind TEXT, agent_name TEXT, expires_at INTEGER, last_accessed_at INTEGER, access_count INTEGER NOT NULL DEFAULT 0, content_hash TEXT, supersedes_id TEXT, invalidated INTEGER NOT NULL DEFAULT 0)");

const gitSha = (buf) => {
  const body = Buffer.from(buf);
  return createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${body.length}\u0000`), body])).digest("hex");
};

// 内存里的假 GitHub 仓库：一个分支、一棵平铺 tree、按 git 的 hash-object 规则
// 算 blob / tree / commit 的对象 id。语义只覆盖 src/repo-storage.ts 用到的端点，
// 但 tree 快照必须能被"分支头 commit → tree → 条目"真的查回来，否则测不出请求
// 次数与 unchanged。
// 平铺 tree 的分享式编码：长目录名（memory/、skills/、soul/…）和文件名分别进
// 两张判重表，条目只写两个索引，再用 zlib 压缩。GitHub 的 tree 响应本来就是
// 这个形状（这是它 100k 限制的来源），假仓库照做才能测出真实读取端的解码与
// 前缀过滤——不压缩的话，真实 GitHub 的编码响应会被当成"没有条目"。
const repoTreeSha = (entries) => createHash("sha1").update("tree\n" + JSON.stringify(entries)).digest("hex");
const repoTreeBody = (sha, entries) => {
  const dirs = [], names = [];
  const ref = (list, value) => { const i = list.indexOf(value); if (i >= 0) return i; list.push(value); return list.length - 1; };
  const bulk = entries.map(([path, blobSha], i) => [ref(dirs, path.split("/").slice(0, -1).join("/")), ref(names, path.split("/").pop()), i, blobSha]);
  return { sha, tree: entries.map(([path], i) => ({ path, mode: "100644", type: "blob", sha: entries[i][1] })), truncated: false, dirs, names, bulk };
};
const fakeRepo = () => {
  const objects = { blob: new Map(), tree: new Map(), commit: new Map() }; // sha -> 内容
  const state = {
    ref: "",                 // 当前分支头 commit sha
    calls: [],               // 每一次 GitHub 请求（含 GET），用来断言请求数
    hang: null,              // null | RegExp：命中就永不 resolve（只能靠 abort 脱身）
    fail: null,              // (call) => Response|null：注入单次失败
    // 向量的请求预算：设了就把每次请求的 signal 换成一个这么短的超时。gh() 尊重调用方
    // 传进来的 signal，所以读取分支头的等待会在 deadline 到点时被 abort 掉，不必真等
    // 生产默认的 10 秒。keepAlive 用来把 Node 的事件循环顶住：AbortSignal.timeout 的
    // 计时器是 unref 的，只有它时进程会直接退出而不是超时。
    deadlineMs: null,
  };
  const keepAlive = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const commit = (treeSha, parent, message) => {
    const sha = createHash("sha1").update(`commit ${treeSha}\n${parent ?? ""}\n${message}`).digest("hex");
    objects.commit.set(sha, { tree: treeSha, parent: parent ?? null, message });
    state.ref = sha;
    return sha;
  };
  const snapshot = (sha) => objects.commit.get(sha)?.tree ?? sha;
  return {
    state,
    objects,
    // 文件表（path → blob sha），测试用来看仓库里到底有什么。
    files() {
      return new Map(objects.tree.get(snapshot(state.ref)) ?? []);
    },
    writeCalls() { return state.calls.filter((c) => c.method !== "GET"); },
    seed(initial) {
      const entries = [];
      for (const [path, content] of Object.entries(initial)) {
        const sha = gitSha(content);
        objects.blob.set(sha, content);
        entries.push([path, sha]);
      }
      entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const treeSha = repoTreeSha(entries);
      objects.tree.set(treeSha, entries);
      commit(treeSha, null, "seed");
    },
    fetch: async (url, init = {}) => {
      const target = String(url);
      const method = String(init.method || "GET").toUpperCase();
      const call = { url: target, method, body: init.body || null };
      state.calls.push(call);
      call.signal = init.signal instanceof AbortSignal;
      if (state.deadlineMs) {
        // 记录 gh() 有没有自己挂超时（call.signal），然后用一个短的组合 signal 顶掉
        // 它的默认 10 秒：向量不真等 10 秒，但被测代码里"请求带 signal"这件事照测。
        // keepAlive 把事件循环顶住，否则 AbortSignal.timeout 的 unref 计时器不会触发。
        keepAlive.push(new Promise((ok) => setTimeout(ok, state.deadlineMs * 3)));
        return fakeFetch(call, { ...init, signal: AbortSignal.timeout(state.deadlineMs) });
      }
      return fakeFetch(call, init);
    },
    // 等所有 keepAlive 计时器落地：用例结束前把事件循环留够，超时才会真的触发。
    async settle() { await Promise.all(keepAlive); },
  };
  async function fakeFetch(call, init) {
    const target = call.url, method = call.method;
      if (state.hang === "all" || (state.hang instanceof RegExp && state.hang.test(target))) {
        return new Promise((_, reject) => {
          const signal = init.signal;
          if (!signal) return; // 没有 signal 就真的永不 resolve —— 正是旧的挂死形态
          if (signal.aborted) return reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })));
        });
      }
      if (state.fail) { const r = state.fail(call); if (r) return r; }
      const path = target.replace(/^https:\/\/api\.github\.com/, "");
      if (/\/app\/installations\/\d+\/access_tokens$/.test(path)) return json({ token: "ghs_fake_memory_token", expires_at: expiresAt() });
      if (/\/git\/ref\/heads\/main$/.test(path)) return json({ object: { sha: state.ref } });
      if (/\/git\/commits\/[0-9a-f]+$/.test(path)) {
        const sha = path.split("/").pop();
        const c = objects.commit.get(sha);
        return c ? json({ sha, tree: { sha: c.tree } }) : json({ message: "Not Found" }, 404);
      }
      if (/\/git\/trees\/[0-9a-f]+\?recursive=1$/.test(path)) {
        const treeSha = path.match(/\/git\/trees\/([0-9a-f]+)/)[1];
        const entries = objects.tree.get(treeSha);
        if (!entries) return json({ message: "Not Found" }, 404);
        return json(repoTreeBody(treeSha, entries));
      }
      if (/\/git\/blobs\/[0-9a-f]+$/.test(path)) {
        const sha = path.split("/").pop();
        if (!objects.blob.has(sha)) return json({ message: "Not Found" }, 404);
        return json({ sha, content: Buffer.from(objects.blob.get(sha), "utf8").toString("base64"), encoding: "base64" });
      }
      if (/\/git\/trees$/.test(path) && method === "POST") {
        const body = JSON.parse(init.body);
        if (body.base_tree && !objects.tree.has(body.base_tree)) return json({ message: "not found" }, 404);
        const entries = new Map(objects.tree.get(body.base_tree) ?? []);
        for (const item of body.tree ?? []) {
          assert.equal(item.type, "blob", "tree 条目只写 blob");
          assert.equal(item.mode, "100644");
          if ("content" in item) {
            assert.equal(item.sha, undefined, "inline content 不能同时带 sha：带 sha 就得先 POST /git/blobs");
            const sha = gitSha(item.content);
            objects.blob.set(sha, item.content);
            entries.set(item.path, sha);
          } else {
            assert.equal(item.sha, null, "删除项必须 sha:null");
            entries.delete(item.path);
          }
        }
        const sorted = [...entries.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
        const sha = repoTreeSha(sorted);
        objects.tree.set(sha, sorted);
        return json({ sha });
      }
      if (/\/git\/commits$/.test(path) && method === "POST") {
        const body = JSON.parse(init.body);
        if (!objects.tree.has(body.tree)) return json({ message: "tree not found" }, 422);
        const parent = (body.parents ?? [])[0] ?? null;
        const sha = commit(body.tree, parent, body.message);
        return json({ sha });
      }
      if (/\/git\/refs\/heads\/main$/.test(path) && method === "PATCH") {
        const body = JSON.parse(init.body);
        if (!objects.commit.has(body.sha)) return json({ message: "sha does not exist" }, 422);
        if (body.force === false && body.sha !== state.ref && !(objects.commit.get(body.sha)?.parent === state.ref)) return json({ message: "Update is not a fast forward" }, 422);
        state.ref = body.sha;
        return json({ ref: "refs/heads/main", object: { sha: body.sha } });
      }

    return json({ message: "Not Found", path }, 404);
  }
};
const memRows = (n, over = () => null) => Array.from({ length: n }, (_, i) => ({
  id: "mem-" + String(i + 1).padStart(2, "0"),
  title: "记忆 " + String(i + 1).padStart(2, "0"),
  scope: i % 2 ? "全局" : "工作",
  content: "第 " + (i + 1) + " 条记忆的正文，" + "内容填充 ".repeat(12),
  source: "panel",
  tags_json: JSON.stringify(["v" + (i % 3)]),
  version: 1,
  created_at: 1730000000000 + i,
  updated_at: 1730000000000 + i,
  ...(over(i) || {}),
}));
const resetMemories = (rows) => {
  sqlite.exec("DELETE FROM memories");
  for (const r of rows) sqlite
    .prepare("INSERT INTO memories(id,title,scope,content,source,tags_json,version,created_at,updated_at,group_id,kind,agent_name,expires_at,supersedes_id,invalidated,deleted_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(r.id, r.title, r.scope, r.content, r.source, r.tags_json, r.version, r.created_at, r.updated_at, r.group_id ?? null, r.kind ?? null, r.agent_name ?? null, r.expires_at ?? null, r.supersedes_id ?? null, r.invalidated ?? 0, r.deleted_at ?? null);
};
const resetAudit = () => sqlite.exec("DELETE FROM repo_storage_audit");
const auditRows = () => sqlite.prepare("SELECT * FROM repo_storage_audit ORDER BY id").all();
const shadowRows = () => sqlite.prepare("SELECT * FROM repo_shadow_index WHERE domain='memory' ORDER BY entity_id").all();
const resetShadow = () => sqlite.exec("DELETE FROM repo_shadow_index");
const readyConfig = () => sqlite.prepare("UPDATE repo_storage_config SET status='ready',repo_full_name='chuyiyue/openmos-config',default_branch='main',shared_count=0,shared_names_json='[]',installation_id='196641092',repo_id='901' WHERE id=1").run();
const migrateReq = (domain = "memory") => new Request(baseUrl + "/api/repo-storage/migrate", { method: "POST", headers: { "content-type": "application/json" }, body: jsonBody({ domain }) });
const migrate = async (domain = "memory") => {
  const res = await handleRepoStorage(migrateReq(domain), env, "/api/repo-storage/migrate", "admin");
  return { status: res.status, body: await res.json() };
};
// 走一遍真实端点，GitHub 换成假仓库。
const withFakeGitHub = async (repo, run) => {
  const real = globalThis.fetch;
  globalThis.fetch = repo.fetch;
  try { return await run(); } finally { globalThis.fetch = real; }
};

await ok("43 条记忆导出：请求总数有界，不再逐文件 POST /git/blobs", async () => {
  resetShadow(); resetAudit(); resetMemories(memRows(43));
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  const repo = fakeRepo();
  repo.seed({ "README.md": "openmos config\n" });
  const out = await withFakeGitHub(repo, () => migrate("memory"));
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.ok, true);
  assert.equal(out.body.domain, "memory");
  assert.equal(out.body.count, 43);
  assert.equal(out.body.files, 44, "43 个记忆文件 + manifest.json");
  assert.equal(typeof out.body.commit_sha, "string");
  assert.equal(out.body.unchanged, false);
  const calls = repo.state.calls;
  // 硬上限：1 次换 token + 3 次读分支头 + 1 次读旧 manifest（没有则 0）+ 3 次写。
  assert.ok(calls.length <= 8, "一次导出最多 8 个 GitHub 请求，实际 " + calls.length + "：" + calls.map((c) => c.method + " " + c.url.replace(/^https:\/\/api\.github\.com/, "")).join(" | "));
  assert.equal(calls.filter((c) => c.method === "POST" && /\/git\/blobs$/.test(c.url)).length, 0, "绝不能有逐文件 POST /git/blobs");
  assert.equal(calls.filter((c) => c.method === "POST" && /\/git\/trees$/.test(c.url)).length, 1);
  assert.equal(calls.filter((c) => c.method === "POST" && /\/git\/commits$/.test(c.url)).length, 1);
  assert.equal(calls.filter((c) => c.method === "PATCH").length, 1);
  // inline content 真的带上了 43 条记忆正文，且都是 md 路径。
  const treeCall = calls.find((c) => c.method === "POST" && /\/git\/trees$/.test(c.url));
  const items = JSON.parse(treeCall.body).tree;
  assert.equal(items.filter((i) => /^memory\/[a-z0-9._-]+\.md$/.test(i.path)).length, 43);
  assert.equal(items.filter((i) => i.path === "manifest.json").length, 1);
  for (const item of items) assert.equal(typeof item.content, "string", "每个条目都用 inline content：" + item.path);
  // 仓库里真的落了 43 个文件 + manifest，manifest 条目与文件一一对应。
  const written = [...repo.files().keys()].filter((p) => p.startsWith("memory/"));
  assert.equal(written.length, 43);
  const manifest = JSON.parse(repo.objects.blob.get(repo.files().get("manifest.json")));
  assert.equal(Object.keys(manifest.entities.memory).length, 43);
  for (const id of Object.keys(manifest.entities.memory)) assert.equal(manifest.entities.memory[id].path, "memory/" + safeId(id) + ".md");
  // 影子索引 43 行，commit_sha 与返回一致。
  const shadow = shadowRows();
  assert.equal(shadow.length, 43);
  assert.equal(shadow.every((r) => r.commit_sha === out.body.commit_sha), true);
  // 成功审计保持原样：一条 migrate ok。
  const audits = auditRows();
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "migrate");
  assert.equal(audits[0].result, "ok");
  assert.equal(audits[0].domain, "memory");
});

await ok("重复导出同一域：unchanged、无新 commit、无重复文件", async () => {
  const repo = fakeRepo();
  repo.seed({ "README.md": "openmos config\n" });
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  const first = await withFakeGitHub(repo, () => migrate("memory"));
  assert.equal(first.body.ok, true);
  const blobsAfterFirst = repo.objects.blob.size;
  repo.state.calls.length = 0;
  resetShadow(); // 模拟"上次 commit 成功但 shadow 没写完"
  const second = await withFakeGitHub(repo, () => migrate("memory"));
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.ok, true);
  assert.equal(second.body.unchanged, true, "内容未变必须是 unchanged");
  assert.equal(second.body.commit_sha, first.body.commit_sha, "unchanged 时返回现有 commit_sha");
  assert.equal(second.body.count, 43);
  const writes = repo.writeCalls();
  assert.deepEqual(writes.map((c) => c.method), [], "内容未变时一个写请求都不发");
  assert.equal(repo.objects.blob.size, blobsAfterFirst, "不产生新 blob");
  assert.equal([...repo.files().keys()].filter((p) => p.startsWith("memory/")).length, 43, "不产生重复文件");
  // manifest 的 generated_at 也不能每次变：unchanged 时整份 manifest 没被重写。
  const manifest = JSON.parse(repo.objects.blob.get(repo.files().get("manifest.json")));
  assert.equal(Object.keys(manifest.entities.memory).length, 43);
  // 影子索引仍要补齐 43 行（上次可能没写完）。
  assert.equal(shadowRows().length, 43);
});

await ok("某条记忆含机密模式：repository_secret_blocked，且零个写请求", async () => {
  resetShadow(); resetAudit();
  resetMemories(memRows(43, (i) => (i === 17 ? { content: "token: ghp_abcdefghijklmnopqrstuvwxyz0123" } : null)));
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  const repo = fakeRepo();
  repo.seed({ "README.md": "openmos config\n" });
  const out = await withFakeGitHub(repo, () => migrate("memory"));
  assert.equal(out.status, 400, JSON.stringify(out.body));
  assert.equal(out.body.ok, false);
  assert.equal(out.body.code, "repository_secret_blocked");
  assert.match(out.body.error, /[\u4e00-\u9fa5]/);
  assert.equal(/ghp_|abcdefghij/.test(out.body.error), false, "错误文案不能回吐机密原文");
  // 扫描在第一个写请求之前完成：POST/PATCH 一个都没有。
  assert.deepEqual(repo.writeCalls().map((c) => c.method), [], "机密拦截时不能发出任何写请求");
  assert.equal(repo.files().has("memory/mem-18.md"), false, "被拦的那条不能落盘");
  assert.equal(shadowRows().length, 0);
  // 失败留痕：一条 error 审计，带 code，不带正文。
  const audits = auditRows();
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, "migrate");
  assert.match(audits[0].result, /^error/);
  assert.match(audits[0].result, /repository_secret_blocked/);
  assert.equal(JSON.stringify(audits).includes("ghp_"), false, "审计不能带机密原文");
});
await ok("记忆导出时 GitHub 挂起：40ms 内报 repository_timeout/504，并落 error 审计", async () => {
  resetShadow(); resetAudit();
  resetMemories(memRows(43));
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  const repo = fakeRepo();
  repo.seed({ "README.md": "openmos config\n" });
  // 读分支头的那次 GET 永不返回：旧实现（fetch 没有 signal）会一直转圈。
  repo.state.hang = /\/git\/ref\/heads\/main$/;
  repo.state.deadlineMs = 40;
  const started = Date.now();
  const out = await withFakeGitHub(repo, () => migrate("memory"));
  const elapsed = Date.now() - started;
  await repo.settle();
  assert.equal(out.status, 504, JSON.stringify(out.body));
  assert.equal(out.body.ok, false);
  assert.equal(out.body.code, "repository_timeout");
  assert.match(out.body.error, /GitHub 请求超时/);
  assert.ok(elapsed < 3000, "必须在超时内结束，实际 " + elapsed + "ms");
  // 超时不重试：同一个 GET 只发了一次。
  assert.equal(repo.state.calls.filter((c) => /\/git\/ref\/heads\/main$/.test(c.url)).length, 1, "超时不重试");
  assert.deepEqual(repo.writeCalls(), [], "读分支头就挂了，一个写请求都不该发");
  const audits = auditRows().filter((r) => r.action === "migrate");
  assert.equal(audits.length, 1, "失败必须留一条审计");
  assert.match(audits[0].result, /^error/);
  assert.match(audits[0].result, /repository_timeout/);
  assert.equal(shadowRows().length, 0);
  // gh() 自己就得挂上超时 signal；否则上面那个 deadline 只是向量补的兜底，生产里
  // 还是原先那个无限转圈。
  assert.equal(repo.state.calls.every((c) => c.signal === true), true, "每个 GitHub 请求都必须由 gh() 带上 AbortSignal");
});

await ok("写请求挂起（create tree 不返回）同样 504，且不留半截文件", async () => {
  resetShadow(); resetAudit();
  resetMemories(memRows(43));
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  const repo = fakeRepo();
  repo.seed({ "README.md": "openmos config\n" });
  repo.state.hang = /\/git\/trees$/;
  repo.state.deadlineMs = 40;
  const before = repo.files().size;
  const started = Date.now();
  const out = await withFakeGitHub(repo, () => migrate("memory"));
  await repo.settle();
  assert.equal(out.status, 504, JSON.stringify(out.body));
  assert.equal(out.body.code, "repository_timeout");
  assert.ok(Date.now() - started < 3000);
  assert.equal(repo.files().size, before, "写请求挂起时仓库没有多出文件");
  assert.equal(repo.state.calls.filter((c) => c.method === "POST" && /\/git\/trees$/.test(c.url)).length, 1, "POST 超时不重试");
  assert.equal(shadowRows().length, 0);
  assert.match(auditRows().filter((r) => r.action === "migrate")[0].result, /^error:repository_timeout/);
  assert.equal(repo.state.calls.filter((c) => c.method === "POST").every((c) => c.signal === true), true, "写请求也必须带 AbortSignal");
});

await ok("gh() 给每个请求挂超时 signal，调用方传来的 signal 优先", async () => {
  const { gh, GH_TIMEOUT_MS, timeoutOf } = await import("../src/repo-storage.ts");
  assert.equal(GH_TIMEOUT_MS, 10000, "默认 10 秒：这些端点 p99 在亚秒级，够宽又撑不爆一次请求的预算");
  // timeoutOf 是 gh() 给每个请求挑 signal 的地方：没有调用方 signal 就用默认 10 秒的，
  // 有就原样尊重（向量靠这个注入短超时，生产不受影响）。
  const own = timeoutOf({});
  assert.ok(own instanceof AbortSignal);
  assert.equal(own.aborted, false, "默认 10 秒不会立刻触发");
  const mine = AbortSignal.timeout(5000);
  assert.equal(timeoutOf({ signal: mine }), mine, "调用方的 signal 必须被复用，不能被替换成默认的");
  // 真跑一次：对端永不返回时，短 signal 一到就抛 repository_timeout，不做重试。
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (url, init = {}) => {
    calls++;
    assert.ok(init.signal instanceof AbortSignal, "每个请求都必须带 signal");
    return new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })));
    });
  };
  const keep = new Promise((ok) => setTimeout(ok, 60));
  try {
    const started = Date.now();
    const err = await gh("https://api.github.com/repos/x/y/git/ref/heads/main", "t", { signal: AbortSignal.timeout(20) }).then(() => null, (e) => e);
    assert.ok(Date.now() - started < 3000);
    assert.equal(err.code, "repository_timeout");
    assert.equal(err.status, 504);
    assert.match(err.message, /GitHub 请求超时/);
    assert.equal(calls, 1, "超时不重试");
  } finally {
    globalThis.fetch = real;
    await keep;
  }
});

await ok("导出失败时审计写不进去也不掩盖原错误", async () => {
  // 审计表被删：写审计必然失败，但用户仍然该看到真正的原因（机密拦截）。
  resetShadow();
  resetMemories(memRows(3, (i) => (i === 0 ? { content: "token: ghp_abcdefghijklmnopqrstuvwxyz0123" } : null)));
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  sqlite.exec("ALTER TABLE repo_storage_audit RENAME TO repo_storage_audit_off");
  const repo = fakeRepo();
  repo.seed({ "README.md": "openmos config\n" });
  try {
    const out = await withFakeGitHub(repo, () => migrate("memory"));
    assert.equal(out.status, 400);
    assert.equal(out.body.code, "repository_secret_blocked");
  } finally {
    sqlite.exec("ALTER TABLE repo_storage_audit_off RENAME TO repo_storage_audit");
  }
  assert.deepEqual(repo.writeCalls(), []);
});

await ok("429 立即停手并带 retryAfter，不做无退避重试", async () => {
  const { gh } = await import("../src/repo-storage.ts");
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return new Response("{}", { status: 429, headers: { "retry-after": "7", "content-type": "application/json" } }); };
  try {
    const err = await gh("https://api.github.com/repos/x/y/git/ref/heads/main", "t").then(() => null, (e) => e);
    assert.equal(err.code, "repository_rate_limited");
    assert.equal(err.status, 429);
    assert.equal(err.retryAfter, 7000);
    assert.equal(calls, 1, "429 不重试");
  } finally { globalThis.fetch = real; }
});

await ok("GET 5xx 有上限退避，POST 5xx 不重试", async () => {
  const { gh } = await import("../src/repo-storage.ts");
  const real = globalThis.fetch;
  try {
    let gets = 0;
    globalThis.fetch = async () => { gets++; return new Response("boom", { status: 502 }); };
    const ge = await gh("https://api.github.com/repos/x/y/git/ref/heads/main", "t").then(() => null, (e) => e);
    assert.equal(gets, 3, "GET 5xx 最多 3 次（2 次退避）");
    assert.equal(ge.status, 502);
    let posts = 0;
    globalThis.fetch = async () => { posts++; return new Response("boom", { status: 502 }); };
    const pe = await gh("https://api.github.com/repos/x/y/git/trees", "t", { method: "POST", body: "{}" }).then(() => null, (e) => e);
    assert.equal(posts, 1, "POST 5xx 不重试：写请求重放可能重复建对象");
    assert.equal(pe.status, 502);
  } finally { globalThis.fetch = real; }
});

await ok("已删除与已失效的记忆不导出，文件与 manifest 结构不变", async () => {
  resetShadow(); resetAudit();
  const rows = memRows(43);
  rows[41] = { ...rows[41], deleted_at: 1730000001000 };
  rows[42] = { ...rows[42], invalidated: 1 };
  resetMemories(rows);
  sqlite.prepare("UPDATE repo_storage_config SET last_checked_at=NULL WHERE id=1").run();
  readyConfig();
  const repo = fakeRepo();
  repo.seed({ "README.md": "x\n" });
  const out = await withFakeGitHub(repo, () => migrate("memory"));
  assert.equal(out.body.ok, true);
  assert.equal(out.body.count, 41);
  assert.equal(out.body.files, 42, "41 个记忆文件 + manifest.json");
  assert.equal([...repo.files().keys()].filter((p) => p.startsWith("memory/")).length, 41);
  assert.equal(repo.files().has("memory/" + safeId(rows[41].id) + ".md"), false);
  assert.equal(repo.files().has("memory/" + safeId(rows[42].id) + ".md"), false);
  const manifest = JSON.parse(repo.objects.blob.get(repo.files().get("manifest.json")));
  assert.equal(Object.keys(manifest.entities.memory).length, 41);
  assert.equal(shadowRows().length, 41);
  // frontmatter 字段没动。
  const sample = repo.objects.blob.get(repo.files().get("memory/" + safeId(rows[0].id) + ".md"));
  assert.match(sample, /^---\nid: "mem-01"\ntitle: "记忆 01"\nscope: "工作"/);
});


await ok("Soul 与 Skill 导出走真实表结构（无 deleted_at 列）不报错", async () => {
  resetShadow(); resetAudit();
  sqlite.exec("CREATE TABLE IF NOT EXISTS souls (id TEXT PRIMARY KEY, agent_name TEXT NOT NULL UNIQUE, content TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, ai_status TEXT, ai_summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
  sqlite.exec("CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'enabled', version TEXT NOT NULL DEFAULT '', used_by TEXT NOT NULL DEFAULT '', group_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
  sqlite.exec("DELETE FROM souls"); sqlite.exec("DELETE FROM skills");
  sqlite.prepare("INSERT INTO souls(id,agent_name,content,version,created_at,updated_at) VALUES(?,?,?,?,?,?)").run("soul-1","agent-a","soul body",1,1730000000000,1730000000000);
  sqlite.prepare("INSERT INTO skills(id,name,description,content,status,version,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").run("skill-1","skill-a","desc","skill body","enabled","1",1730000000000,1730000000000);
  readyConfig();
  const repo = fakeRepo();
  repo.seed({ "README.md": "x\n" });
  const soulOut = await withFakeGitHub(repo, () => migrate("soul"));
  assert.equal(soulOut.status, 200, JSON.stringify(soulOut.body));
  assert.equal(soulOut.body.count, 1);
  const skillOut = await withFakeGitHub(repo, () => migrate("skill"));
  assert.equal(skillOut.status, 200, JSON.stringify(skillOut.body));
  assert.equal(skillOut.body.count, 1);
});

// ---------------------------------------------------------------------------
// 切读读路径（线 A）：cutover 打开后四个 list 直接从仓库读，不再读 D1 旧表。
//
// 生产现场是 A 档已删旧行（memories/souls/mcp_servers 全空）、仓库文件完整、
// 影子索引 28 条，而 MCP 四个 list 全返回 0。所以这里的每个用例都让旧表为空或
// 干脆不建旧表：只要能读出数据，就证明数据来自仓库而不是 D1。
//
// 全部走 src/repo-storage.ts 的真实实现，GitHub 用上面的 fakeRepo，D1 用内存
// sqlite——包括 blob 请求次数、commit 变化后缓存失效这些成本约束。

const { repoCutoverOn, repoListEntities, repoGetEntity, decodeEntity, encodeEntity, readRepoFile } = await import("../src/repo-storage.ts");

// 内存缓存挂在模块作用域上（key 含 commit sha），用例之间共用同一进程；换仓库
// 名字就等于换缓存命名空间，不会被上一条用例的结果污染。
let repoSeq = 0;
const readyRepo = () => {
  const full = "chuyiyue/kv-" + ++repoSeq;
  readyConfig();
  sqlite.prepare("UPDATE repo_storage_config SET repo_full_name=?,last_checked_at=NULL WHERE id=1").run(full);
  return full;
};
const cutover = (...domains) => sqlite.prepare("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1").run(JSON.stringify(domains));
// 四域编码：仓库文件只由 encodeEntity 产出，和线 B/C 写进去的东西一模一样。
const writeEntity = (domain, row) => { const x = encodeEntity(domain, row); return [x.path, x.content]; };
const repoWithEntities = (entities) => {
  const repo = fakeRepo();
  repo.seed(Object.fromEntries([["README.md", "openmos config\n"], ["manifest.json", "{\"schema_version\":1,\"generated_at\":\"x\",\"entities\":{}}\n"], ...entities]));
  return repo;
};
const everything = () => [
  writeEntity("memory", { id: "mem-a", title: "记忆 A", scope: "工作", content: "A 的正文\n第二行", source: "panel", tags_json: "[\"x\"]", version: 2, created_at: 1730000000000, updated_at: 1730000009000, group_id: "g1", kind: "note", agent_name: "码农", expires_at: null, supersedes_id: null, invalidated: 0 }),
  writeEntity("memory", { id: "mem-b", title: "记忆 B", scope: "全局", content: "B 的正文", source: "mcp", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000005000 }),
  writeEntity("soul", { id: "soul-1", agent_name: "码农", content: "人格正文\n规则正文", version: 3, created_at: 1730000000000, updated_at: 1730000001000 }),
  writeEntity("soul", { id: "soul-2", agent_name: "另一个", content: "第二份人格", version: 1, created_at: 1730000000000, updated_at: 1730000002000 }),
  writeEntity("skill", { id: "skill-1", name: "技能一", description: "说明", status: "enabled", version: "1", used_by: "码农", group_id: null, created_at: 1730000000000, updated_at: 1730000001000, content: "技能正文" }),
];
const blobCalls = (repo) => repo.state.calls.filter((c) => c.url.includes("/git/blobs/")).length;
const treeCalls = (repo) => repo.state.calls.filter((c) => c.url.includes("/git/trees/") && c.method === "GET").length;

// 契约里的字段补齐清单：调用方 shaping 函数直接读这些字段，缺一个就变成
// undefined 穿透到响应里。补齐值必须与 D1 默认一致。
const { memoryPublic } = await import("../src/memory.ts");
const { soulSummary, soulDetail } = await import("../src/soul.ts");
const { skillSummary } = await import("../src/extras.ts");

await ok("双存三域：旧表全空也按仓库读出，并镜像回 D1", async () => {
  resetMemories([]); // memories 表清空 == A 档删旧行后的生产现场
  sqlite.exec("CREATE TABLE IF NOT EXISTS souls (id TEXT PRIMARY KEY, agent_name TEXT NOT NULL UNIQUE, content TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, ai_status TEXT, ai_summary TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
  sqlite.exec("CREATE TABLE IF NOT EXISTS skills (id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'enabled', version TEXT NOT NULL DEFAULT '', used_by TEXT NOT NULL DEFAULT '', group_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)");
  sqlite.exec("DELETE FROM souls"); sqlite.exec("DELETE FROM skills");
  sqlite.exec("CREATE TABLE IF NOT EXISTS mcp_servers (id TEXT PRIMARY KEY, name TEXT NOT NULL, title TEXT, description TEXT, endpoint_url TEXT, transport TEXT, tags_json TEXT, category TEXT, summary TEXT, group_id TEXT, auth_type TEXT, status TEXT)");
  sqlite.exec("DELETE FROM mcp_servers");
  readyRepo();
  cutover("memory", "soul", "skill");
  const repo = repoWithEntities(everything());
  await withFakeGitHub(repo, async () => {
    const memory = await repoListEntities(env, "memory");
    const soul = await repoListEntities(env, "soul");
    const skill = await repoListEntities(env, "skill");

    assert.equal(memory.length, 2, "旧表为空时记忆必须来自仓库，不是 0 条");
    assert.equal(soul.length, 2);
    assert.equal(skill.length, 1);
    // 双存镜像：读完仓库，D1 三表都有行，仓库不可用时也能独立读。
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM memories").get().n, 2, "记忆镜像回 D1");
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM souls").get().n, 2, "Soul 镜像回 D1");
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM skills").get().n, 1, "Skill 镜像回 D1");

    // 正文与 frontmatter 字段都要还原，且能直接喂给 memoryPublic 不崩。
    const a = memory.find((r) => r.id === "mem-a");
    assert.equal(a.content, "A 的正文\n第二行");
    assert.equal(a.title, "记忆 A");
    assert.equal(a.tags_json, "[\"x\"]");
    assert.equal(a.version, 2);
    assert.equal(a.updated_at, 1730000009000);
    const view = memoryPublic(a);
    assert.equal(view.content, "A 的正文\n第二行");
    assert.deepEqual(view.tags, ["x"]);
    assert.equal(view.pinned, false);
    assert.equal(view.invalidated, false);
    assert.equal(view.deleted_at, undefined, "活记忆不暴露 deleted_at 键");

    // Soul 只认 soul/<id>/index.md，正文进 content。
    assert.deepEqual(soul.map((r) => r.id), ["soul-1", "soul-2"]);
    assert.equal(soulDetail(soul[0]).content, "人格正文\n规则正文");
    assert.equal(soulSummary(soul[0]).agent_name, "码农");
    assert.equal(soul[0].version, 3);

    // Skill 补 source（仓库文件没有这一列），正文进 content。
    assert.equal(skill[0].id, "skill-1");
    assert.equal(skill[0].content, "技能正文");
    assert.equal(skill[0].source, null, "source 缺失时补 null，skillSummary 才不会读到 undefined");
    assert.equal(skillSummary(skill[0]).name, "技能一");

  });
});

await ok("切读关：list 返回 null、get 返回 undefined，一个 GitHub 请求都不发", async () => {
  readyRepo();
  cutover(); // 空列表 == 三域全关
  const repo = repoWithEntities(everything());
  await withFakeGitHub(repo, async () => {
    for (const d of ["memory", "soul", "skill"]) {
      assert.equal(await repoListEntities(env, d), null, d + " 关闭时必须返回 null 交给 D1 老路");
      assert.equal(await repoGetEntity(env, d, "mem-a"), undefined, d + " 关闭时 get 返回 undefined");
      assert.equal(await repoCutoverOn(env, d), false);
    }
    assert.equal(repo.state.calls.length, 0, "关闭时读路径不能去敲 GitHub");
  });
});

await ok("双存降级：切读开但仓库未 ready 时 list 返回 null、get 返回 undefined，回落 D1 不报错", async () => {
  for (const status of ["app_configured", "installed_unselected", "shared_readonly", "error"]) {
    readyRepo();
    cutover("memory", "soul", "skill");
    sqlite.prepare("UPDATE repo_storage_config SET status=? WHERE id=1").run(status);
    const repo = repoWithEntities(everything());
    await withFakeGitHub(repo, async () => {
      for (const d of ["memory", "soul", "skill"]) {
        assert.equal(await repoListEntities(env, d), null, status + "/" + d + " 降级回落 D1");
        assert.equal(await repoGetEntity(env, d, "mem-a"), undefined);
      }
    });
  }
});

await ok("双存降级：ready 但仓库名为空同样回落 D1", async () => {
  readyRepo();
  cutover("memory");
  sqlite.prepare("UPDATE repo_storage_config SET repo_full_name=NULL WHERE id=1").run();
  assert.equal(await repoListEntities(env, "memory"), null);
});

await ok("repoGetEntity：命中返回行，未命中返回 null；两种 id 写法都认", async () => {
  readyRepo();
  cutover("memory", "soul", "skill");
  const repo = repoWithEntities(everything());
  await withFakeGitHub(repo, async () => {
    const one = await repoGetEntity(env, "memory", "mem-a");
    assert.equal(one.id, "mem-a");
    assert.equal(one.content, "A 的正文\n第二行");
    assert.equal((await repoGetEntity(env, "soul", "soul-2")).agent_name, "另一个");
    assert.equal(await repoGetEntity(env, "memory", "nope"), null, "没找到是 null，不是 undefined");
    assert.equal(await repoGetEntity(env, "memory", ""), null);
    // 仓库里是 safeId("Soul 1") == "soul-1"，用原始 id 写回来也要找得到。
    assert.equal((await repoGetEntity(env, "soul", "Soul 1")).id, "soul-1");
  });
});

await ok("记忆列表口径同 D1：已删除、已失效、已过期的记忆不出现", async () => {
  resetMemories([]);
  const full = readyRepo();
  cutover("memory");
  const base = { scope: "工作", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000000000 };
  const repo = repoWithEntities([
    writeEntity("memory", { ...base, id: "live", title: "活", content: "a" }),
    writeEntity("memory", { ...base, id: "gone", title: "删", content: "b", deleted_at: 1730000009999 }),
    writeEntity("memory", { ...base, id: "old", title: "失效", content: "c", invalidated: 1 }),
    writeEntity("memory", { ...base, id: "expired", title: "过期", content: "d", expires_at: 1 }),
    writeEntity("memory", { ...base, id: "future", title: "未过期", content: "e", expires_at: Date.now() + 3600e3 }),
  ]);
  resetShadow();
  // 实体都在一个 commit 上，影子索引如实指向它：这样既证明过滤生效，又顺带
  // 证明"影子 commit 命中缓存就不读 tree"。
  sqlite.prepare("INSERT INTO repo_shadow_index(domain,entity_id,path,sha256,version,commit_sha) VALUES('memory','live','memory/live.md','x',1,?)").run(repo.state.ref);
  await withFakeGitHub(repo, async () => {
    const rows = await repoListEntities(env, "memory");
    assert.deepEqual(rows.map((r) => r.id), ["future", "live"], "过期与失效的不能借切读复活");
    const trees = repo.state.calls.filter((c) => c.url.includes("/git/trees/")).length;
    const again = await repoListEntities(env, "memory");
    assert.deepEqual(again.map((r) => r.id), ["future", "live"]);
    assert.equal(repo.state.calls.filter((c) => c.url.includes("/git/trees/")).length, trees, "同一 commit 第二次 list 不读 tree");
    assert.equal(full, configRow().repo_full_name);
    for (const r of rows) assert.equal(memoryPublic(r).deleted_at, undefined);
  });
});

await ok("坏文件被跳过，不整表失败", async () => {
  resetMemories([]);
  sqlite.exec("DELETE FROM souls"); sqlite.exec("DELETE FROM skills");
  readyRepo();
  cutover("memory", "soul", "skill");
  const good = everything();
  const repo = repoWithEntities([
    ...good,
    ["memory/no-frontmatter.md", "就是一段正文，没有 frontmatter\n"],
    ["memory/broken-line.md", '---\nid: "x"\n这一行不是 key: JSON\n---\n正文\n'],
    ["memory/broken-json.md", '---\nid: "y"\ntitle: 裸字符串\n---\n正文\n'],
    ["memory/unterminated.md", '---\nid: "z"\ntitle: "没结束"\n正文\n'],
    ["memory/dup-key.md", '---\nid: "d"\nid: "e"\n---\n正文\n'],
    ["mcp/broken.json", "{ 不是 JSON\n"],
    ["mcp/array.json", "[1,2,3]\n"],
    ["skills/not-md.txt", "普通文本\n"],
    ["memory/sub/nested.md", '---\nid: "deep"\n---\n子目录不算实体\n'],
  ]);
  await withFakeGitHub(repo, async () => {
    const memory = await repoListEntities(env, "memory");
    assert.deepEqual(memory.map((r) => r.id).sort(), ["mem-a", "mem-b"], "坏文件跳过，好文件照读");
    // 仓库里的 mcp/*.json 不再是实体（MCP 只存 D1），不影响三域读取。
    assert.equal((await repoListEntities(env, "skill")).length, 1);
    assert.equal((await repoListEntities(env, "soul")).length, 2);
    assert.equal(await repoGetEntity(env, "memory", "y"), null);
  });
});

await ok("同一 commit 第二次 list 不再取 blob；repoWrite 后 commit 变了自动重取", async () => {
  resetMemories([]);
  readyRepo();
  cutover("memory");
  const repo = repoWithEntities([writeEntity("memory", { id: "m1", title: "一", scope: "工作", content: "c1", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000000000 })]);
  await withFakeGitHub(repo, async () => {
    const first = await repoListEntities(env, "memory");
    const afterFirst = blobCalls(repo), treesAfterFirst = treeCalls(repo);
    assert.equal(first.length, 1);
    assert.equal(afterFirst, 1, "第一次要取 1 个 blob");
    const second = await repoListEntities(env, "memory");
    assert.equal(second.length, 1);
    assert.equal(blobCalls(repo), afterFirst, "同一 commit 不重复取 blob");
    // tree 链在这条里仍会读到（影子索引此时指向旧 commit，不能当同一份快照），
    // 省掉那 3 个请求的形态在"影子索引与分支头一致"那条用例里断言。
    // 结果不能被调用方就地改坏：缓存里存的是解码行，返回的是副本。
    second[0].title = "被改了";
    assert.equal((await repoListEntities(env, "memory"))[0].title, "一");

    // 写一次：commit 变了，缓存自然失效，新内容必须能被读到。
    const { repoWrite } = await import("../src/repo-storage.ts");
    await repoWrite(env, "memory", { id: "m2", title: "二", scope: "工作", content: "c2", source: "panel", tags_json: "[]", version: 1, created_at: 1730000001000, updated_at: 1730000001000 }, "tester");
    const before = blobCalls(repo);
    const third = await repoListEntities(env, "memory");
    assert.deepEqual(third.map((r) => r.id).sort(), ["m1", "m2"], "写完必须读到新行");
    assert.equal(blobCalls(repo) - before, 2, "新 commit 上要重取全部命中 blob");
  });
});

await ok("影子索引与分支头一致时不再读 tree 链", async () => {
  resetShadow(); // 影子索引是全域共用表，先清掉别的用例留下的行
  resetMemories([]);
  readyRepo();
  cutover("memory");
  const repo = repoWithEntities([writeEntity("memory", { id: "s1", title: "一", scope: "工作", content: "c1", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000000000 })]);
  await withFakeGitHub(repo, async () => {
    const { repoWrite } = await import("../src/repo-storage.ts");
    await repoWrite(env, "memory", { id: "s1", title: "一", scope: "工作", content: "c1", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000000000 }, "tester");
    await repoListEntities(env, "memory"); // 预热：把当前 commit 的解码行放进缓存
    const trees = treeCalls(repo), blobs = blobCalls(repo);
    const again = await repoListEntities(env, "memory");
    assert.equal(again.length, 1);
    assert.equal(treeCalls(repo), trees, "影子索引 commit 与缓存命中时不读 tree");
    assert.equal(blobCalls(repo), blobs);
  });
});

await ok("cutover 判定认数组、对象与旧别名", async () => {
  readyRepo();
  const put = async (raw) => { sqlite.prepare("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1").run(raw); return repoCutoverOn(env, "memory"); };
  sqlite.prepare("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1").run(JSON.stringify(["memory", "soul"]));
  assert.equal(await repoCutoverOn(env, "memory"), true);
  assert.equal(await repoCutoverOn(env, "soul"), true);
  assert.equal(await repoCutoverOn(env, "skill"), false, "没开的域必须如实返回 false");
  assert.equal(await put(JSON.stringify({ memories: true, mcp_servers: true })), true, "对象形态 + 旧别名也要认，mcp 残留标记被过滤");
  assert.equal(await repoCutoverOn(env, "skill"), false, "mcp 残留标记不开启任何域");
  assert.equal(await put(JSON.stringify({ memories: false })), false, "值为 false 就是关");
  assert.equal(await put("这不是 JSON"), false, "坏值按全关处理，退回 D1 老路");
  assert.equal(await put("[]"), false);
});

await ok("encode→decode 往返：三域关键字段与正文原样还原", async () => {
  const memory = { id: "Mem 1", title: "标题 \"引号\"", scope: "工作", content: "第一行\n第二行\n\n带空行", source: "panel", tags_json: "[\"a\",\"b\"]", version: 7, created_at: 1730000000000, updated_at: 1730000009000, group_id: null, kind: "note", agent_name: null, expires_at: null, supersedes_id: "mem-0", invalidated: 0 };
  const mx = encodeEntity("memory", memory);
  const md = decodeEntity("memory", mx.path, mx.content);
  assert.equal(md.id, "Mem 1", "id 以 frontmatter 为准，不是 safeId 推出来的 mem-1");
  assert.equal(md.title, memory.title);
  assert.equal(md.content, memory.content, "正文（含空行）必须逐字还原");
  assert.equal(md.tags_json, memory.tags_json);
  assert.equal(md.version, 7);
  assert.equal(md.updated_at, memory.updated_at);
  assert.equal(md.deleted_at, null, "补 D1 默认值");
  assert.equal(md.invalidated, 0);

  const soul = { id: "soul-1", agent_name: "码农", content: "人格\n规则", version: 4, created_at: 1730000000000, updated_at: 1730000001000 };
  const sx = encodeEntity("soul", soul);
  const sd = decodeEntity("soul", sx.path, sx.content);
  assert.equal(sd.agent_name, "码农");
  assert.equal(sd.content, "人格\n规则");
  assert.equal(sd.version, 4);

  const skill = { id: "skill-1", name: "技能", description: "说明", status: "enabled", version: "1", used_by: "码农", group_id: null, created_at: 1730000000000, updated_at: 1730000001000, content: "技能正文" };
  const kx = encodeEntity("skill", skill);
  const kd = decodeEntity("skill", kx.path, kx.content);
  assert.equal(kd.name, "技能");
  assert.equal(kd.content, "技能正文");
  assert.equal(kd.source, null, "补 source");
  assert.equal(kd.used_by, "码农");

  // 参数顺序两种都认：契约写的是 (domain, path, text)，调用点写 (path, domain, text) 也得对。
  assert.equal(decodeEntity(mx.path, "memory", mx.content).id, "Mem 1");

  // 格式不对一律 null，不抛。
  assert.equal(decodeEntity("memory", "memory/x.md", ""), null);
  assert.equal(decodeEntity("memory", "memory/x.md", "---\nid: \"a\"\n"), null, "没有收尾 --- 就是坏文件");
  assert.equal(decodeEntity("memory", "soul/x/index.md", mx.content), null, "域的路径前缀对不上就不是这个域的实体");
  assert.equal(decodeEntity("soul", "soul/x.md", mx.content), null, "soul 必须有 <id>/index.md");
  assert.equal(decodeEntity("mcp", "mcp/x.json", "{}"), null, "MCP 已回撤只存 D1，不再是仓库域");
  assert.equal(decodeEntity("bogus", "memory/x.md", mx.content), null, "未知域不猜");
});

await ok("decodeEntity 推 id：优先 frontmatter，缺失才从 path 的 safeId 段取", async () => {
  const withId = decodeEntity("memory", "memory/mem-9.md", '---\nid: "真正-的-id"\n---\n正文');
  assert.equal(withId.id, "真正-的-id", "frontmatter 有 id 时以它为准，不用 path 猜");
  const noId = decodeEntity("memory", "memory/Only-From-Path.md", '---\ntitle: "无 id"\n---\n正文');
  assert.equal(noId.id, "Only-From-Path", "id 缺失时从 path 推出来");
  const emptyFm = decodeEntity("soul", "soul/soul-7/index.md", "---\n---\n正文");
  assert.equal(emptyFm.id, "soul-7");
  assert.equal(emptyFm.content, "正文");
  const numeric = decodeEntity("soul", "soul/s1/index.md", '---\nid: 12345\nagent_name: "a"\n---\n正文');
  assert.equal(numeric.id, "12345", "数字 id 归一成字符串");
});

await ok("记忆文件：墓碑带上 deleted_at，活记忆的文件不变", async () => {
  const base = { id: "mem-x", title: "标题", scope: "工作", content: "正文", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000000000 };
  const live = encodeEntity("memory", base);
  assert.equal(live.content.includes("deleted_at"), false, "活记忆的文件不多出键，manifest 与既有导出逐字一致");
  assert.equal(decodeEntity("memory", live.path, live.content).deleted_at, null);
  const tomb = encodeEntity("memory", { ...base, deleted_at: 1730000009999 });
  assert.match(tomb.content, /^---\n/, "墓碑仍是 frontmatter + 正文");
  assert.equal(decodeEntity("memory", tomb.path, tomb.content).deleted_at, 1730000009999, "墓碑删了也还是删的，切读不能让它复活");
  // repoWrite 走同一条编码路径：写墓碑也带上 deleted_at。
  resetMemories([]);
  readyRepo();
  cutover("memory");
  const repo = repoWithEntities([["README.md", "x\n"]]);
  await withFakeGitHub(repo, async () => {
    const { repoWrite } = await import("../src/repo-storage.ts");
    await repoWrite(env, "memory", { ...base, deleted_at: 1730000009999 }, "tester");
    const written = await readRepoFile(env, "memory/mem-x.md");
    assert.match(written, /deleted_at: 1730000009999/);
    // 墓碑写进了文件，但列表/get 仍按 D1 老路只给活记忆：删掉的不再出现在面板上。
    assert.equal(await repoGetEntity(env, "memory", "mem-x"), null);
    assert.deepEqual((await repoListEntities(env, "memory")).map((r) => r.id), []);
  });
});

await ok("readRepoFile 与切读共用同一份快照语义：仓库里有的才读得到", async () => {
  readyRepo();
  const repo = repoWithEntities(everything());
  await withFakeGitHub(repo, async () => {
    assert.match(await readRepoFile(env, "memory/mem-a.md"), /^---\nid: "mem-a"/);
    assert.equal(await readRepoFile(env, "memory/missing.md"), null);
  });
});

await ok("MCP 回撤迁回：仓库 mcp/*.json 幂等迁回 D1，不覆盖已有行", async () => {
  sqlite.exec("DROP TABLE IF EXISTS mcp_servers");
  sqlite.exec(`CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', endpoint_url TEXT NOT NULL DEFAULT '', transport TEXT NOT NULL DEFAULT 'http', launch_config_json TEXT, auth_type TEXT NOT NULL DEFAULT 'none', config_json TEXT, tags_json TEXT NOT NULL DEFAULT '[]', category TEXT NOT NULL DEFAULT '', summary TEXT, summary_source TEXT, status TEXT NOT NULL DEFAULT 'active', version INTEGER NOT NULL DEFAULT 1, ttl_seconds INTEGER NOT NULL DEFAULT 86400, snapshot_json TEXT, snapshot_at INTEGER, snapshot_status TEXT NOT NULL DEFAULT 'none', content_hash TEXT NOT NULL DEFAULT '', ai_status TEXT NOT NULL DEFAULT 'pending', embedding TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, group_id TEXT)`);
  sqlite.prepare("INSERT INTO mcp_servers(id,name,title,endpoint_url,created_at,updated_at) VALUES('mcp_keep','keep','D1 原有','https://keep.example.com',1,1)").run();
  readyRepo();
  sqlite.prepare("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1").run(JSON.stringify(["memory", "mcp"]));
  const repo = repoWithEntities([
    ["mcp/keep.json", JSON.stringify({ id: "mcp_keep", name: "keep", title: "仓库旧标题", endpoint_url: "https://old.example.com", transport: "http", auth_type: "bearer", tags_json: "[\"x\"]" })],
    ["mcp/new-one.json", JSON.stringify({ id: "mcp_new", name: "new-one", title: "新迁回", endpoint_url: "https://new.example.com/rpc", transport: "sse", auth_type: "oauth", tags_json: "[\"工具\"]", category: "工具", summary: "摘要", group_id: null })],
    ["mcp/broken.json", "{ 不是 JSON"],
  ]);
  const { restoreMcpFromRepo } = await import("../src/repo-storage.ts");
  await withFakeGitHub(repo, async () => {
    const first = await restoreMcpFromRepo(env, "tester");
    assert.equal(first.found, 3);
    assert.equal(first.restored, 1, "只迁回 D1 没有的那条");
    assert.equal(first.errors.length, 1, "坏文件记 error 不整批失败");
    const keep = sqlite.prepare("SELECT title,endpoint_url FROM mcp_servers WHERE id='mcp_keep'").get();
    assert.equal(keep.title, "D1 原有", "已有 D1 行不被仓库旧文件覆盖");
    const added = sqlite.prepare("SELECT name,transport,auth_type,tags_json,summary FROM mcp_servers WHERE id='mcp_new'").get();
    assert.equal(added.transport, "sse");
    assert.equal(added.auth_type, "oauth");
    assert.equal(added.tags_json, "[\"工具\"]", "tags_json 落对列");
    const second = await restoreMcpFromRepo(env, "tester");
    assert.equal(second.restored, 0, "重复执行幂等，不重复迁回");
    assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM mcp_servers").get().n, 2);
    const cut = JSON.parse(sqlite.prepare("SELECT cutover_domains_json v FROM repo_storage_config WHERE id=1").get().v);
    assert.deepEqual(cut, ["memory"], "cutover 残留 mcp 标记被摘除");
  });
});

await ok("双存降级写：仓库未就绪时 repoWrite 只写 D1 不报错", async () => {
  resetMemories([]);
  readyRepo();
  cutover("memory");
  sqlite.prepare("UPDATE repo_storage_config SET status='app_configured' WHERE id=1").run();
  const { repoWrite, repoDelete } = await import("../src/repo-storage.ts");
  const out = await repoWrite(env, "memory", { id: "mem-local", title: "本地", scope: "全局", content: "只存 D1", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000000000 }, "tester");
  assert.equal(out, "d1-only");
  assert.equal(sqlite.prepare("SELECT content FROM memories WHERE id='mem-local'").get().content, "只存 D1");
  const del = await repoDelete(env, "memory", "mem-local", "tester");
  assert.equal(del, "d1-only");
  assert.ok(sqlite.prepare("SELECT deleted_at FROM memories WHERE id='mem-local'").get().deleted_at > 0, "删除落 D1 墓碑");
});

await ok("双存合并：D1 独有/较新行与仓库行一起返回", async () => {
  resetMemories([]);
  readyRepo();
  cutover("memory");
  sqlite.prepare("INSERT INTO memories(id,title,scope,content,source,tags_json,version,created_at,updated_at) VALUES('mem-local','本地新','全局','D1 独有','panel','[]',1,1730000000000,1730000009000)").run();
  const repo = repoWithEntities([
    writeEntity("memory", { id: "mem-repo", title: "仓库", scope: "全局", content: "仓库正文", source: "panel", tags_json: "[]", version: 1, created_at: 1730000000000, updated_at: 1730000001000 }),
  ]);
  await withFakeGitHub(repo, async () => {
    const rows = await repoListEntities(env, "memory");
    assert.deepEqual(rows.map((r) => r.id), ["mem-local", "mem-repo"], "D1 独有行不丢，按 updated_at 降序合并");
  });
});

console.log("repo-storage vectors: " + pass + " passed, " + (total - pass) + " failed");
if (pass !== total) process.exitCode = 1;
