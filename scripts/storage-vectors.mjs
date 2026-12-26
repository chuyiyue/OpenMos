#!/usr/bin/env node
// 存储空间向量：假 R2（内存 Map）+ 假 D1（node:sqlite 全迁移），
// 验上传/列表/用量/下载/分享（过期失效）/撤销/删除/备份包落桶/过期清理。
//   node scripts/storage-vectors.mjs
import { readdirSync, readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

const { handleStorageRequest, handleStorageShare } = await import("../src/storage-http.ts");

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
const bucket = new Map();
const STORAGE = {
  put: async (key, value) => { bucket.set(key, new Uint8Array(value)); },
  get: async (key) => bucket.has(key)
    ? { body: new Response(bucket.get(key)).body, size: bucket.get(key).byteLength } : null,
  delete: async (key) => { bucket.delete(key); },
};
const env = { DB: db, STORAGE };
const req = (method, path, body, headers = {}) => new Request("https://mos.example" + path, {
  method, body, headers,
});

// 上传产物
let res = await handleStorageRequest(req("POST", "/api/storage/upload?name=report.md&category=artifact", "# 报告", { "content-type": "text/markdown" }), env, "/api/storage/upload");
let data = await res.json();
check("上传产物", res.status === 200 && data.ok && data.file.category === "artifact", JSON.stringify(data));
const id = data.file.id;

// 列表 + 用量
res = await handleStorageRequest(req("GET", "/api/storage"), env, "/api/storage");
data = await res.json();
check("列表与用量", data.ok && data.files.length === 1 && data.used_bytes === 8 && data.quota_bytes === 10737418240, JSON.stringify(data));

// 下载
res = await handleStorageRequest(req("GET", `/api/storage/files/${id}/download`), env, `/api/storage/files/${id}/download`);
check("下载内容", res.status === 200 && (await res.text()) === "# 报告");

// 分享 + 公开下载 + 撤销后 404
res = await handleStorageRequest(req("POST", `/api/storage/files/${id}/share`, JSON.stringify({ days: 7 }), { "content-type": "application/json" }), env, `/api/storage/files/${id}/share`);
data = await res.json();
check("生成分享链接", data.ok && /\/s\/[A-Za-z0-9_-]+$/.test(data.url), JSON.stringify(data));
const token = data.url.split("/s/")[1];
res = await handleStorageShare(req("GET", "/s/" + token), env, token);
const previewHtml = await res.text();
check("分享预览页", res.status === 200 && previewHtml.includes("OpenMos") && previewHtml.includes("report.md") && previewHtml.includes("复制链接") && previewHtml.includes("下载文件") && previewHtml.includes("?download=1"));
res = await handleStorageShare(req("GET", "/s/" + token + "?download=1"), env, token);
check("分享公开下载", res.status === 200 && (await res.text()) === "# 报告");
// 管理员内嵌预览：文本 inline + sandbox，其余类型回落下载
res = await handleStorageRequest(req("GET", `/api/storage/files/${id}/preview`), env, `/api/storage/files/${id}/preview`);
check("文本内嵌预览", res.status === 200 && (res.headers.get("content-type") || "").startsWith("text/plain") && res.headers.get("content-security-policy") === "sandbox" && (await res.text()) === "# 报告");
sqlite.prepare("UPDATE storage_files SET share_expires_at = ? WHERE id = ?").run(Date.now() - 1, id);
res = await handleStorageShare(req("GET", "/s/" + token), env, token);
check("分享过期 404", res.status === 404);

// 备份包落 R2
res = await handleStorageRequest(req("POST", "/api/storage/backup", "{}"), env, "/api/storage/backup");
data = await res.json();
check("备份包落桶", data.ok && data.file.category === "backup" && data.file.name.endsWith(".zip"), JSON.stringify(data));
const backupId = data.file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${backupId}/download`), env, `/api/storage/files/${backupId}/download`);
const zip = new Uint8Array(await res.arrayBuffer());
check("备份包是 ZIP", zip[0] === 0x50 && zip[1] === 0x4b);

// 过期文件清理
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=tmp.txt&category=share&days=1", "tmp"), env, "/api/storage/upload");
data = await res.json();
sqlite.prepare("UPDATE storage_files SET expires_at = ? WHERE id = ?").run(Date.now() - 1, data.file.id);
res = await handleStorageRequest(req("GET", "/api/storage"), env, "/api/storage");
data = await res.json();
check("过期文件被清理", !data.files.some((f) => f.name === "tmp.txt"));

// 删除
res = await handleStorageRequest(req("DELETE", `/api/storage/files/${id}`), env, `/api/storage/files/${id}`);
check("删除文件", (await res.json()).ok === true && ![...bucket.keys()].some((k) => k.includes(id)));

// 无桶降级
res = await handleStorageRequest(req("GET", "/api/storage"), { DB: db }, "/api/storage");
check("无桶 503", res.status === 503);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
