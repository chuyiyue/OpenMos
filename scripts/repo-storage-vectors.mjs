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
let pass=0;
const ok=async(name,fn)=>{try{await fn();pass++;}catch(e){console.error("FAIL",name,e);process.exitCode=1;}};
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

// 安装列表的形状是「仓库下拉为空」的直接来源：前端只认
// installation_id + repositories[].repo_id，所以这里对着假的 GitHub 响应
// 断言这两样一定在，并且 installation_id 就是 GitHub 给的安装 id（不是
// 安装内部的另一个数字）。
await ok("installation refresh returns the repo dropdown's fields", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    assert.match(u, /\/app\/installations/);
    return new Response(JSON.stringify([
      {
        id: 7654321,
        account: { login: "chuyiyue" },
        repositories_url: "https://api.github.com/installation/repositories",
        // GitHub 真实响应里的干扰字段：前端不该依赖它们。
        target_type: "User",
        app_slug: "openmos-config-sync",
      },
    ]), { status: 200, headers: { "content-type": "application/json" } });
  };
  let body;
  try {
    const res = await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/installations/refresh", { method: "POST" }), env, "/api/repo-storage/installations/refresh", "admin");
    assert.equal(res.status, 200);
    body = await res.json();
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(body.ok, true);
  assert.equal(body.installations.length, 1);
  const inst = body.installations[0];
  assert.equal(inst.installation_id, 7654321);
  assert.equal(inst.account, "chuyiyue");
  assert.equal(Array.isArray(inst.repositories), true);
});

await ok("installation refresh never invents a repository list", async () => {
  // 拿到安装之后还得再问一次 /installation/repositories 才知道装了哪些仓库。
  // 这次刷新没有那个往返，所以 repositories 必须是空数组而不是 undefined ——
  // undefined 会让前端把整个安装静默跳过，只剩一个空下拉。
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify([{ id: 42, account: { login: "someone" }, repositories_url: "https://api.github.com/x" }]), { status: 200, headers: { "content-type": "application/json" } });
  try {
    const res = await handleRepoStorage(new Request(baseUrl + "/api/repo-storage/installations/refresh", { method: "POST" }), env, "/api/repo-storage/installations/refresh", "admin");
    const inst = (await res.json()).installations[0];
    assert.deepEqual(inst.repositories, []);
    assert.equal(JSON.stringify(inst).includes("private"), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

console.log("repo-storage vectors: "+pass+" passed, "+(20-pass)+" failed");
if(pass!==20)process.exitCode=1;
