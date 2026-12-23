#!/usr/bin/env node
// 系统信息面板「部署提交」的来源向量。
//
// 现场：部署运行的是 ecc3a89，面板却显示 2beed4a。原因是 src/version.ts 的
// BUILD_COMMIT 是手写常量，不会随部署移动；真正跟着部署走的是
// scripts/deploy.sh 注入的 BUILD_ID（git rev-parse --short HEAD）。
//
// 这里对着真实的 handleSystemRequest 断言：有 BUILD_ID 时面板报 BUILD_ID，
// 与 /api/version 报的是同一个值；没有 BUILD_ID（本地/测试）才回退到常量。
//
//   node --experimental-transform-types scripts/system-version-vectors.mjs

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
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

const get = (path) => new Request("https://openmos.test" + path, { headers: { accept: "application/json" } });

const systemBuildCommit = async (env) => {
  const res = await handleSystemRequest(get("/api/system/info"), env, {}, "/api/system/info");
  assert.equal(res.status, 200);
  return (await res.json()).build_commit;
};
const versionBuild = async (env) => (await handleVersionRequest(get("/api/version"), env, "/api/version").json()).build;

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

console.log("system-version vectors: " + pass + " passed, " + (5 - pass) + " failed");
if (pass !== 5) process.exitCode = 1;
