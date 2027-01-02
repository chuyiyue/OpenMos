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

// 公开分享 ?preview=1 内嵌预览（沿用同一令牌鉴权）
res = await handleStorageShare(req("GET", "/s/" + token + "?preview=1"), env, token);
check("分享公开内嵌预览", res.status === 200 && (res.headers.get("content-type") || "").startsWith("text/plain") && (res.headers.get("content-disposition") || "").startsWith("inline") && res.headers.get("content-security-policy") === "sandbox" && (await res.text()) === "# 报告");
check("分享页挂载预览容器", previewHtml.includes("share-preview-box") && previewHtml.includes("/file-preview.js"));

// XLSX 内嵌预览放行（MIME 与 sandbox）
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=sheet.xlsx&category=artifact", new Uint8Array([0x50, 0x4b, 0x03, 0x04]), { "content-type": "application/octet-stream" }), env, "/api/storage/upload");
const xlsxId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${xlsxId}/preview`), env, `/api/storage/files/${xlsxId}/preview`);
check("XLSX 内嵌预览", res.status === 200 && res.headers.get("content-type") === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" && (res.headers.get("content-disposition") || "").startsWith("inline") && res.headers.get("content-security-policy") === "sandbox" && res.headers.get("x-content-type-options") === "nosniff");

// 真实 PDF 内嵌预览（魔数通过 + frame-ancestors 'self'）
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=doc.pdf&category=artifact", "%PDF-1.4\n%ok", { "content-type": "application/pdf; charset=binary" }), env, "/api/storage/upload");
const pdfId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${pdfId}/preview`), env, `/api/storage/files/${pdfId}/preview`);
check("真实 PDF 内嵌预览", res.status === 200 && res.headers.get("content-type") === "application/pdf" && (res.headers.get("content-disposition") || "").startsWith("inline") && (res.headers.get("content-security-policy") || "").includes("frame-ancestors 'self'"));

// 伪造 PDF（HTML 内容改名 .pdf）必须回落附件下载
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=fake.pdf&category=attachment", "<script>alert(1)</script>", { "content-type": "application/pdf" }), env, "/api/storage/upload");
const fakePdfId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${fakePdfId}/preview`), env, `/api/storage/files/${fakePdfId}/preview`);
check("伪造 PDF 回落下载", res.status === 200 && (res.headers.get("content-disposition") || "").startsWith("attachment"));

// 图片 MIME 缺失/octet-stream 仍按扩展名内嵌预览
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=pic.png&category=attachment", new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { "content-type": "application/octet-stream" }), env, "/api/storage/upload");
const pngId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${pngId}/preview`), env, `/api/storage/files/${pngId}/preview`);
check("无 MIME 图片按扩展名预览", res.status === 200 && res.headers.get("content-type") === "image/png" && (res.headers.get("content-disposition") || "").startsWith("inline") && res.headers.get("content-security-policy") === "sandbox");

// HTML 强制降为纯文本预览（防 XSS）
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=page.html&category=attachment", "<script>alert(1)</script>", { "content-type": "text/html" }), env, "/api/storage/upload");
const htmlId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${htmlId}/preview`), env, `/api/storage/files/${htmlId}/preview`);
check("HTML 强制纯文本预览", res.status === 200 && (res.headers.get("content-type") || "").startsWith("text/plain") && res.headers.get("content-security-policy") === "sandbox");

// 无扩展名文件名为 pdf 不应误判为 PDF
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=pdf&category=attachment", "plain", { "content-type": "application/octet-stream" }), env, "/api/storage/upload");
const noExtId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${noExtId}/preview`), env, `/api/storage/files/${noExtId}/preview`);
check("无扩展名文件不误判类型", res.status === 200 && (res.headers.get("content-disposition") || "").startsWith("attachment"));

// 旧版 xls / zip 不支持在线预览，回落下载
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=legacy.xls&category=attachment", "old", { "content-type": "application/vnd.ms-excel" }), env, "/api/storage/upload");
const xlsId = (await res.json()).file.id;
res = await handleStorageRequest(req("GET", `/api/storage/files/${xlsId}/preview`), env, `/api/storage/files/${xlsId}/preview`);
check("旧版 xls 回落下载", res.status === 200 && (res.headers.get("content-disposition") || "").startsWith("attachment"));

sqlite.prepare("UPDATE storage_files SET share_expires_at = ? WHERE id = ?").run(Date.now() - 1, id);
res = await handleStorageShare(req("GET", "/s/" + token), env, token);
check("分享过期 404", res.status === 404);
res = await handleStorageShare(req("GET", "/s/" + token + "?preview=1"), env, token);
check("分享过期预览 404", res.status === 404);

// 备份不进存储空间：端点已删，备份/分享分类上传被拒
res = await handleStorageRequest(req("POST", "/api/storage/backup", "{}"), env, "/api/storage/backup");
check("存储无备份端点", res === null || res.status === 404);
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=b.zip&category=backup", "x"), env, "/api/storage/upload");
check("备份分类上传被拒", res.status === 400);
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=s.txt&category=share", "x"), env, "/api/storage/upload");
check("分享分类上传被拒", res.status === 400);

// 过期文件清理
res = await handleStorageRequest(req("POST", "/api/storage/upload?name=tmp.txt&category=attachment", "tmp"), env, "/api/storage/upload");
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
