#!/usr/bin/env node
// 系统信息与 /api/version 的部署身份。
//
// BUILD_ID（git 短哈希）仍是部署提交和缓存键。日期版本是另一路：
// scripts/deploy.sh 注入 APP_VERSION，空则显示 dev，不拿 BUILD_COMMIT 冒充版本号。
// deployedAt 没有注入时返回 null，字段仍在。
//
//   node --experimental-transform-types scripts/system-version-vectors.mjs

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
globalThis.crypto ||= webcrypto;
// src/ 里的相对导入省略 .ts 后缀（Workers 打包器补全），Node 需要这个解析器。
register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:sockets") {
    // Workers-only builtin. src/mcp.ts 只是为了 MCP_TOOL_COUNT 才被
    // system-http.ts 看到，而它会间接带到 ssh-probe.ts 的这个导入；Node 里
    // 换成空壳，不影响本向量要断言的部署提交字段。
    return { url: "data:text/javascript,export function connect(){throw new Error('sockets not available')}", shortCircuit: true };
  }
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

let pass = 0;
const ok = async (name, fn) => {
  try {
    await fn();
    pass++;
  } catch (error) {
    console.error("FAIL", name, error);
    process.exitCode = 1;
  }
};

// 空 D1：系统信息里的计数全部走容错查询（拿不到就记 0），所以一个永远
// 答“没有这一行”的桩就够跑通整条链路。
const emptyDb = {
  prepare: () => ({
    bind: () => emptyDb.prepare(),
    first: async () => null,
    all: async () => ({ results: [] }),
    run: async () => ({ success: true, meta: { changes: 0 } }),
  }),
};

const { handleSystemRequest } = await import("../src/system-http.ts");
const { handleVersionRequest } = await import("../src/version-http.ts");
const { BUILD_COMMIT } = await import("../src/version.ts");
const worker = (await import("../src/index.ts")).default;

const get = (path) => new Request("https://openmos.test" + path, { headers: { accept: "application/json" } });

const systemBody = async (env) => {
  const res = await handleSystemRequest(get("/api/system/info"), env, {}, "/api/system/info");
  assert.equal(res.status, 200);
  return res.json();
};
const versionBody = async (env) => {
  const res = handleVersionRequest(get("/api/version"), env, "/api/version");
  assert.equal(res.status, 200);
  return res.json();
};
const systemBuildCommit = async (env) => (await systemBody(env)).build_commit;
const versionBuild = async (env) => (await versionBody(env)).build;

await ok("BUILD_ID drives the deployed commit, not the source constant", async () => {
  const env = { DB: emptyDb, BUILD_ID: "ecc3a89" };
  assert.equal(await systemBuildCommit(env), "ecc3a89");
  assert.notEqual(await systemBuildCommit(env), BUILD_COMMIT);
});

await ok("system panel and /api/version agree on the deployed commit", async () => {
  for (const build of ["ecc3a89", "0a1b2c3", "deadbeef"]) {
    const env = { DB: emptyDb, BUILD_ID: build };
    assert.equal(await systemBuildCommit(env), await versionBuild(env));
  }
});

await ok("surrounding whitespace in BUILD_ID is trimmed", async () => {
  assert.equal(await systemBuildCommit({ DB: emptyDb, BUILD_ID: "  ecc3a89  " }), "ecc3a89");
});

await ok("no BUILD_ID falls back to the source constant", async () => {
  assert.equal(await systemBuildCommit({ DB: emptyDb }), BUILD_COMMIT);
  assert.equal(await systemBuildCommit({ DB: emptyDb, BUILD_ID: "   " }), BUILD_COMMIT);
});

await ok("the fallback constant is a short sha, not a version tag", () => {
  assert.match(BUILD_COMMIT, /^[0-9a-f]{7,40}$/);
});

await ok("injected APP_VERSION is the release identity, commit stays BUILD_ID", async () => {
  const env = {
    DB: emptyDb,
    BUILD_ID: "ecc3a89",
    APP_VERSION: "27.01.01.4",
    DEPLOYED_AT: "2027-01-01T08:00:00+08:00",
  };
  const version = await versionBody(env);
  const system = await systemBody(env);
  assert.equal(version.version, "27.01.01.4");
  assert.equal(version.build, "ecc3a89");
  assert.equal(version.commit, "ecc3a89");
  assert.equal(version.deployedAt, "2027-01-01T08:00:00+08:00");
  assert.equal(version.version.startsWith("v"), false);
  assert.equal(system.version, "27.01.01.4");
  assert.equal(system.build_commit, "ecc3a89");
  assert.equal(system.deployed_at, "2027-01-01T08:00:00+08:00");
});

await ok("blank APP_VERSION is dev and deployedAt is null, not omitted", async () => {
  for (const env of [
    { DB: emptyDb },
    { DB: emptyDb, APP_VERSION: "" },
    { DB: emptyDb, APP_VERSION: "   ", DEPLOYED_AT: "   " },
    { DB: emptyDb, BUILD_ID: "ecc3a89", APP_VERSION: "" },
  ]) {
    const version = await versionBody(env);
    const system = await systemBody(env);
    assert.equal(version.version, "dev");
    assert.equal(system.version, "dev");
    assert.equal(Object.hasOwn(version, "deployedAt"), true);
    assert.equal(version.deployedAt, null);
    assert.equal(Object.hasOwn(system, "deployed_at"), true);
    assert.equal(system.deployed_at, null);
    assert.equal(/^\d{2}\.\d{2}\.\d{2}\.\d+$/.test(version.version), false);
  }
});

await ok("APP_VERSION and DEPLOYED_AT whitespace is trimmed", async () => {
  const version = await versionBody({
    DB: emptyDb,
    APP_VERSION: "  27.01.01.2  ",
    DEPLOYED_AT: "  2027-01-01T08:00:00+08:00  ",
  });
  assert.equal(version.version, "27.01.01.2");
  assert.equal(version.deployedAt, "2027-01-01T08:00:00+08:00");
});

await ok("version payload keeps build and mirrors it as commit", async () => {
  const version = await versionBody({ DB: emptyDb, BUILD_ID: "abc1234", APP_VERSION: "27.01.01.1" });
  assert.equal(version.build, "abc1234");
  assert.equal(version.commit, version.build);
  const dev = await versionBody({ DB: emptyDb });
  assert.equal(dev.build, "dev");
  assert.equal(dev.commit, "dev");
});

await ok("health keeps ok and service and adds the release identity", async () => {
  const deployed = await worker.fetch(new Request("https://openmos.test/api/health"), {
    DB: emptyDb,
    APP_VERSION: "27.01.01.4",
    BUILD_ID: "ecc3a89",
    DEPLOYED_AT: "2027-01-01T08:00:00+08:00",
  });
  assert.equal(deployed.status, 200);
  const body = await deployed.json();
  assert.equal(body.ok, true);
  assert.equal(body.service, "openmos");
  assert.equal(body.version, "27.01.01.4");
  assert.equal(body.commit, "ecc3a89");
  assert.equal(body.deployedAt, "2027-01-01T08:00:00+08:00");

  const local = await worker.fetch(new Request("https://openmos.test/api/health"), { DB: emptyDb });
  const plain = await local.json();
  assert.equal(plain.ok, true);
  assert.equal(plain.service, "openmos");
  assert.equal(plain.version, "dev");
  assert.equal(plain.commit, "dev");
  assert.equal(plain.deployedAt, null);
});

await ok("settings status row shows the date version and the commit", () => {
  const src = readFileSync(new URL("../public/settings.js", import.meta.url), "utf8");
  assert.match(src, /releaseLabel\(sys\.version\)/);
  assert.match(src, /sys\.build_commit/);
  assert.match(src, /return "dev"/);
});

const expected = 11;
console.log("system-version vectors: " + pass + " passed, " + (expected - pass) + " failed");
if (pass !== expected) process.exitCode = 1;
