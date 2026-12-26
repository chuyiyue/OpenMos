#!/usr/bin/env node
// node --experimental-transform-types scripts/system-services-vectors.mjs
import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "cloudflare:sockets") return { url: "data:text/javascript,export function connect(){throw Error()}", shortCircuit: true };
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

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
    run: async () => { sqlite.prepare(sql).run(...values); return { success: true }; },
  };
}
const db = { prepare: (sql) => statement(sql), batch: async () => [] };
const { buildServices } = await import("../src/system-http.ts");
const services = await buildServices(db, Date.now());
check("全迁移后服务查询均可执行", services.length === 9 && services.every(s => s.summary !== "读取失败"));
const degraded = await buildServices({ prepare(sql) {
  if (sql.includes("FROM agenda_oauth_apps") || sql.includes("FROM backup_targets")) throw Error("offline");
  return statement(sql);
} }, Date.now());
check("服务查询失败仅影响对应服务", degraded.filter(s => s.summary === "读取失败" && s.status === "warn")
  .map(s => s.key).join() === "agenda,backup" && degraded.length === services.length);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
