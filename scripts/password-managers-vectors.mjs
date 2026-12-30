#!/usr/bin/env node
// 密码管理器真实连接（1Password / Bitwarden）验收向量。
// 使用真实 src/password-managers.ts + node:sqlite 内存 D1 + mock fetch。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "cloudflare:sockets") return {
      shortCircuit: true, url: "data:text/javascript,export function connect(){ throw Error('unexpected network') }"
    };
    if (specifier.endsWith("ssh-probe") || specifier.endsWith("ssh-probe.ts")) return {
      shortCircuit: true,
      url: "data:text/javascript,export class SshProbeError extends Error {} export async function sshProbe(){ throw new Error('ssh probe unavailable in vectors') }",
    };
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

const {
  normalizePmBaseUrl,
  parseBitwardenAccessToken,
  bitwardenIdentityUrl,
  createPasswordManager,
  updatePasswordManager,
  listPasswordManagers,
  listPasswordManagersForMcp,
  revealPasswordManagerDetail,
  checkPasswordManager,
  disconnectPasswordManager,
  deletePasswordManager,
  PasswordManagerError,
} = await import("../src/password-managers.ts");
const { TOOL_PERMISSIONS, toolVisibleToAgent, toolAccessError } = await import("../src/tool-permissions.ts");

let checks = 0;
function ok(name, actual, expected = true) {
  assert.deepEqual(actual, expected, name);
  checks++;
  console.log(`ok   ${name}`);
}

async function rejectsWith(name, fn, status, snippet) {
  let caught = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof PasswordManagerError, `${name}: expected PasswordManagerError, got ${caught}`);
  assert.equal(caught.status, status, `${name}: status`);
  if (snippet) assert.ok(caught.message.includes(snippet), `${name}: "${caught.message}" should include "${snippet}"`);
  checks++;
  console.log(`ok   ${name}`);
}

// 1. 内存 SQLite + 真实迁移
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(readFileSync(new URL("../migrations/0100_password_managers.sql", import.meta.url), "utf8"));

const db = {
  prepare(sql) {
    const bindArgs = [];
    const stmt = {
      bind(...args) {
        return {
          async all() {
            const results = sqlite.prepare(sql).all(...args);
            return { results, success: true };
          },
          async first() {
            return sqlite.prepare(sql).get(...args) ?? null;
          },
          async run() {
            const res = sqlite.prepare(sql).run(...args);
            return { success: true, meta: { changes: res.changes } };
          },
        };
      },
      async all() {
        const results = sqlite.prepare(sql).all(...bindArgs);
        return { results, success: true };
      },
      async first() {
        return sqlite.prepare(sql).get(...bindArgs) ?? null;
      },
      async run() {
        const res = sqlite.prepare(sql).run(...bindArgs);
        return { success: true, meta: { changes: res.changes } };
      },
    };
    return stmt;
  },
};

const key = { state: "on", raw: crypto.getRandomValues(new Uint8Array(32)) };
const now = Date.now();

// 2. MCP 工具权限登记
ok("MCP 登记 password_manager_list 域门", TOOL_PERMISSIONS.password_manager_list, { domain: "vault", op: "read" });
ok("有 vault.read 可见", toolVisibleToAgent("password_manager_list", { vault: { read: true, write: false } }), true);
ok("无 vault.read 不可见", toolVisibleToAgent("password_manager_list", { vault: { read: false, write: false } }), false);
ok("有 vault.read 放行", toolAccessError("password_manager_list", { vault: { read: true, write: false } }, "Tester", {}), null);

// 3. 出站 URL 安全校验
const badUrls = [
  "http://connect.example.com",
  "https://localhost",
  "https://127.0.0.1",
  "https://169.254.169.254",
  "https://metadata.google.internal",
  "https://[::1]",
  "https://user:pass@connect.example.com",
  "https://connect.example.com:8443",
  "https://connect.example.com?foo=1",
  "https://connect.example.com#bar",
  "https://intranet.local",
  "https://service.internal",
  "https://2130706433",
];
for (const bad of badUrls) {
  let failed = false;
  try { normalizePmBaseUrl(bad); } catch (e) { failed = e instanceof PasswordManagerError; }
  ok(`拒绝不安全地址 ${bad}`, failed, true);
}
ok("规范化去除尾斜杠", normalizePmBaseUrl("https://connect.example.com///"), "https://connect.example.com");

// 4. Bitwarden Access Token 解析
const bwToken = "0.11111111-2222-3333-4444-555555555555.secretPart:encKeyMustNotBeSent";
ok("解析 Bitwarden Secrets Manager 令牌", parseBitwardenAccessToken(bwToken), {
  clientId: "11111111-2222-3333-4444-555555555555",
  clientSecret: "secretPart",
});
ok("Bitwarden US identity 地址", bitwardenIdentityUrl("https://api.bitwarden.com"), "https://identity.bitwarden.com/connect/token");
ok("Bitwarden EU identity 地址", bitwardenIdentityUrl("https://api.bitwarden.eu"), "https://identity.bitwarden.eu/connect/token");
ok("Bitwarden 自托管 identity 地址", bitwardenIdentityUrl("https://vw.example.com"), "https://vw.example.com/identity/connect/token");

// 5. 1Password 服务账号 ops_ 提示
await rejectsWith(
  "拒绝 ops_ 服务账号令牌并给人话提示",
  () => createPasswordManager(db, key, { provider: "1password", name: "1P", base_url: "https://connect.example.com", credential: "ops_abc123" }, now),
  400,
  "Connect Server",
);

// 6. 1Password 真实连接（成功 + enc1 + 列表无密钥 + 详情全量）
const opSecret = "op-connect-secret-value-xyz";
const opFetcher = async (url, init) => {
  assert.equal(url, "https://connect.example.com/v1/vaults");
  assert.equal(init.headers.authorization || init.headers.Authorization, `Bearer ${opSecret}`);
  return new Response(JSON.stringify([{ id: "v1", name: "Main" }, { id: "v2", name: "Dev" }]), { status: 200, headers: { "content-type": "application/json" } });
};
const opCreated = await createPasswordManager(db, key, {
  provider: "1password", name: "1Password 主库", base_url: "https://connect.example.com/", credential: opSecret, note: "测试",
}, now, opFetcher);
ok("1Password 创建后已连接", opCreated.status, "connected");
ok("1Password 详情含库数量", opCreated.detail.vault_count, 2);
ok("列表返回无凭据明文", JSON.stringify(await listPasswordManagers(db)).includes(opSecret), false);
ok("DB 存储为 enc1 密文", sqlite.prepare("SELECT credential_enc FROM password_managers WHERE id=?").get(opCreated.id).credential_enc.startsWith("enc1:"), true);
const opDetail = await revealPasswordManagerDetail(db, key, opCreated.id);
ok("详情接口全量返回未打码凭据", opDetail.credential, opSecret);
const mcpList = await listPasswordManagersForMcp(db);
ok("MCP 列表无密钥", JSON.stringify(mcpList).includes(opSecret), false);
const mcpOp = mcpList.find((item) => item.id === opCreated.id);
ok("MCP 列表含 has_credential", mcpOp?.has_credential, true);
ok("MCP 列表含 host", mcpOp?.host, "connect.example.com");
ok("MCP 列表含 note", mcpOp?.note, "测试");
ok("MCP 列表含 created_at", typeof mcpOp?.created_at, "number");
ok("MCP 列表含 updated_at", typeof mcpOp?.updated_at, "number");

// 7. 跨源重定向中止（防止凭据外泄）
const redirFetcher = async () => new Response(null, { status: 302, headers: { location: "https://evil.example.com/steal" } });
await rejectsWith(
  "跨源重定向被中止",
  () => createPasswordManager(db, key, { provider: "1password", name: "Redir", base_url: "https://connect.example.com", credential: opSecret }, now, redirFetcher),
  502,
  "跨源重定向",
);

const orgId = crypto.randomUUID();
const jwt = "x." + Buffer.from(JSON.stringify({organization:orgId})).toString("base64url") + ".x";
for (const [prefix, scope, path] of [["user.","api","sync"],["organization.","api.organization","public/collections"],["","api.secrets","organizations/"+orgId+"/projects"]]) {
  const pair = {provider:"bitwarden",name:"Test",base_url:"https://vw.example.com", client_id:prefix+orgId,client_secret:crypto.randomUUID()};
  const mock = async (url, init) => {
    if (init.method === "POST") {
      const params = new URLSearchParams(init.body);
      assert(url.endsWith("/identity/connect/token") && params.get("scope") === scope &&
        params.get("client_id") === pair.client_id && params.get("client_secret") === pair.client_secret);
      return Response.json({access_token:jwt});
    }
    assert(url === pair.base_url + "/api/" + path && init.headers.authorization === "Bearer " + jwt);
    return Response.json({[prefix==="user."?"ciphers":"data"]:[{name:pair.client_secret}]});
  };
  const entry = await createPasswordManager(db,key,pair,now,mock);
  ok(scope+" count",entry.detail.item_count,1);
  const stored = sqlite.prepare("SELECT credential_enc FROM password_managers WHERE id=?").get(entry.id).credential_enc;
  ok(scope+" separate seals",stored.split("|").filter(x=>x.startsWith("enc1:")).length,2);
  const revealed = await revealPasswordManagerDetail(db,key,entry.id);
  ok(scope+" detail",revealed.client_id===pair.client_id && revealed.client_secret===pair.client_secret);
  ok(scope+" list",![pair.client_id,pair.client_secret,jwt].some(v=>JSON.stringify(entry).includes(v)));
  ok(scope+" recheck",(await checkPasswordManager(db,key,entry.id,now,mock)).ok);
  if(prefix==="user.") {
    for(const [status,label] of [[400,"凭据无效"],[401,"认证失败"],[403,"权限不足"],[404,"接口不存在"],[503,"暂不可用"],[302,"跨源"],[200,"16 MiB"]]) {
      await rejectsWith("BW "+status,()=>createPasswordManager(db,key,pair,now,async(url,init)=>
        init.method==="POST" && status!==400 ? mock(url,init) :
        new Response(status===200?"x".repeat(16*1024*1024+1):"",{status,headers:{location:"https://other.example.com/"}})),502,label);
    }
    await rejectsWith("BW timeout",()=>createPasswordManager(db,key,pair,now,async(url,init)=>
      new Promise((_,reject)=>init.signal.addEventListener("abort",()=>reject(Error())))),504,"超时");
  }
  await deletePasswordManager(db,entry.id);
}

// 7b. 大库同步 >1 MiB 成功
{
  const pair={provider:"bitwarden",name:"Big",base_url:"https://vw.example.com",client_id:"user."+orgId,client_secret:crypto.randomUUID()};
  const big=await createPasswordManager(db,key,pair,now,async(url,init)=>init.method==="POST"?Response.json({access_token:jwt}):Response.json({ciphers:[{name:"x".repeat(2*1024*1024)}]}));
  ok("大库同步",big.detail.item_count,1);
  await deletePasswordManager(db,big.id);
}

// 8. Bitwarden Secrets Manager 校验（不发送 :<key>）
let bwBodySent = "";
const bwFetcher = async (url, init) => {
  if (init.method === "GET") return Response.json({data:[]});
  assert.equal(url, "https://identity.bitwarden.com/connect/token");
  bwBodySent = String(init.body || "");
  return new Response(JSON.stringify({ access_token: jwt, expires_in: 3600 }), { status: 200 });
};
const bwCreated = await createPasswordManager(db, key, {
  provider: "bitwarden", name: "Bitwarden SM", base_url: "https://api.bitwarden.com", credential: bwToken,
}, now, bwFetcher);
ok("Bitwarden Secrets Manager 已连接", bwCreated.status, "connected");
ok("请求体不含 encryptionKey 段", bwBodySent.includes("encKeyMustNotBeSent"), false);

if (process.env.BW_OFFICIAL_NEGATIVE === "1") {
  const fake = { provider: "bitwarden", name: "Negative", base_url: "https://api.bitwarden.com",
    client_id: "organization." + crypto.randomUUID(), client_secret: crypto.randomUUID() };
  await rejectsWith("官方身份端点拒绝随机凭据", () => createPasswordManager(db, key, fake, now), 502, "凭据无效");
}

const legacy = await createPasswordManager(db,key,{provider:"bitwarden",name:"Legacy",
  base_url:"https://vw.example.com",credential:crypto.randomUUID()},now,
  async url=>{assert(url.endsWith("/api/accounts/profile")); return Response.json({});});
ok("旧 Bearer 连接兼容",legacy.detail.mode,"bearer");
await deletePasswordManager(db,legacy.id);

// 9. 401 失败不落库
const fail401 = async () => new Response("nope", { status: 401 });
const countBefore = sqlite.prepare("SELECT COUNT(*) AS n FROM password_managers").get().n;
await rejectsWith(
  "401 失败给人话错误",
  () => createPasswordManager(db, key, { provider: "1password", name: "Bad", base_url: "https://connect.example.com", credential: "bad-tok" }, now, fail401),
  502,
  "认证失败",
);
ok("校验失败未写入新行", sqlite.prepare("SELECT COUNT(*) AS n FROM password_managers").get().n, countBefore);

// 10. 断开 -> 重连 -> 失败记录 -> 更新 -> 删除
const disc = await disconnectPasswordManager(db, opCreated.id, now + 10);
ok("断开状态为 disconnected", disc.status, "disconnected");
ok("断开 enabled 为 false", disc.enabled, false);
const recheckOk = await checkPasswordManager(db, key, opCreated.id, now + 20, opFetcher);
ok("重连校验通过", recheckOk.ok, true);
ok("重连恢复 connected", recheckOk.item.status, "connected");
const recheckFail = await checkPasswordManager(db, key, opCreated.id, now + 30, fail401);
ok("重连失败记录 error", recheckFail.item.status, "error");
ok("重连失败记录人话错误", recheckFail.item.last_error.includes("认证失败"), true);
const updated = await updatePasswordManager(db, key, opCreated.id, { name: "1P 改名" }, now + 40, opFetcher);
ok("改名不强制重连", updated.name, "1P 改名");
await deletePasswordManager(db, opCreated.id);
await deletePasswordManager(db, bwCreated.id);
ok("删除后列表为空", (await listPasswordManagers(db)).length, 0);

console.log(`\n${checks} checks, 0 failure(s)\npassword-managers vectors passed`);
