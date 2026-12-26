// 存储空间（R2）：备份包、Agent 产物、配置文件附件与临时分享链接。
//   GET    /api/storage                    用量 + 文件列表（顺带清理已过期文件）
//   GET    /api/storage/usage              侧栏用量条（轻量）
//   POST   /api/storage/upload?name=&category=   原始字节上传（单文件 ≤64MB）
//   POST   /api/storage/backup             生成备份包 ZIP 并落 R2
//   GET    /api/storage/files/:id/download 管理员下载
//   DELETE /api/storage/files/:id          删除（R2 + 元数据）
//   POST   /api/storage/files/:id/share    生成临时分享链接 {days}
//   DELETE /api/storage/files/:id/share    撤销分享
//   GET    /s/:token                       公开分享下载（会话门之前，令牌即凭据）
//
// 元数据在 D1 storage_files，字节在 R2 桶 openmos-storage（绑定 STORAGE）。
// 配额按 R2 免费档 10GB 展示与拦截；用量以 D1 元数据合计为准（单用户、
// 写入都经这里，不做桶级对账扫描）。分享令牌只存 sha256，过期即失效。

import type { Env } from "./env";
import { sha256Hex } from "./auth";
import { buildBackupPackage } from "./backup-export";
import { backupFileName } from "./backup-webdav";
import { zipStore } from "./backup-zip";
import { json, methodNotAllowed, mutationGate, readJsonBody } from "./http";
import { logOp, panelActor } from "./oplog";

export const STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const CATEGORIES = new Set(["backup", "artifact", "attachment", "share", "collect"]);

interface StorageRow {
  id: string;
  r2_key: string;
  name: string;
  category: string;
  size: number;
  content_type: string;
  source: string;
  created_at: number;
  expires_at: number | null;
  share_expires_at: number | null;
  collect_id?: string | null;
  collect_title?: string | null;
  uploader_name?: string | null;
  uploader_note?: string | null;
}

function publicFile(row: StorageRow, now: number) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    size: row.size,
    content_type: row.content_type,
    source: row.source,
    created_at: row.created_at,
    expires_at: row.expires_at,
    shared: Boolean(row.share_expires_at && row.share_expires_at > now),
    share_expires_at: row.share_expires_at,
    collect_id: row.collect_id ?? null,
    collect_title: row.collect_title ?? null,
    uploader_name: row.uploader_name ?? null,
    uploader_note: row.uploader_note ?? null,
  };
}

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function usedBytes(env: Env): Promise<number> {
  const row = await env.DB.prepare(
    "SELECT COALESCE(SUM(size), 0) AS total FROM storage_files",
  ).first<{ total: number }>();
  return Number(row?.total || 0);
}

// 已过期文件在列表时顺带清理（有界 20 个，不做定时全桶扫描）。
async function purgeExpired(env: Env, now: number): Promise<void> {
  if (!env.STORAGE) return;
  const rows = await env.DB.prepare(
    "SELECT id, r2_key FROM storage_files WHERE expires_at IS NOT NULL AND expires_at <= ? LIMIT 20",
  ).bind(now).all<{ id: string; r2_key: string }>();
  const list = Array.isArray(rows) ? rows : rows.results || [];
  for (const row of list) {
    await env.STORAGE.delete(row.r2_key).catch(() => undefined);
    await env.DB.prepare("DELETE FROM storage_files WHERE id = ?").bind(row.id).run().catch(() => undefined);
  }
}

async function listFiles(env: Env, now: number): Promise<StorageRow[]> {
  const rows = await env.DB.prepare(
    "SELECT f.id, f.r2_key, f.name, f.category, f.size, f.content_type, f.source, f.created_at, f.expires_at, f.share_expires_at, f.collect_id, f.uploader_name, f.uploader_note, t.title AS collect_title FROM storage_files f LEFT JOIN collect_tasks t ON t.id = f.collect_id ORDER BY f.created_at DESC LIMIT 500",
  ).all<StorageRow>();
  return Array.isArray(rows) ? rows : rows.results || [];
}

function noBucket(): Response {
  return json({ ok: false, error: "存储桶尚未绑定" }, 503);
}

export async function storeBytes(
  env: Env,
  input: { name: string; category: string; contentType: string; source: string; bytes: Uint8Array; expiresAt: number | null;
    collectId?: string | null; uploaderName?: string | null; uploaderNote?: string | null },
): Promise<StorageRow> {
  if (!env.STORAGE) throw new Error("no bucket");
  const used = await usedBytes(env);
  if (used + input.bytes.byteLength > STORAGE_QUOTA_BYTES) {
    throw Object.assign(new Error("存储空间已满（10 GB）"), { status: 413 });
  }
  const id = randomId();
  const now = Date.now();
  const key = `${input.category}/${id}/${input.name}`;
  await env.STORAGE.put(key, input.bytes, { httpMetadata: { contentType: input.contentType } });
  const row: StorageRow = {
    id, r2_key: key, name: input.name, category: input.category,
    size: input.bytes.byteLength, content_type: input.contentType,
    source: input.source, created_at: now, expires_at: input.expiresAt,
    share_expires_at: null,
    collect_id: input.collectId ?? null,
    uploader_name: input.uploaderName ?? null,
    uploader_note: input.uploaderNote ?? null,
  };
  try {
    await env.DB.prepare(
      "INSERT INTO storage_files (id, r2_key, name, category, size, content_type, source, created_at, expires_at, collect_id, uploader_name, uploader_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(row.id, row.r2_key, row.name, row.category, row.size, row.content_type, row.source, row.created_at, row.expires_at, row.collect_id ?? null, row.uploader_name ?? null, row.uploader_note ?? null).run();
  } catch (error) {
    await env.STORAGE.delete(key).catch(() => undefined);
    throw error;
  }
  return row;
}

export function cleanName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() || "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 180);
  return cleaned || "file";
}

function downloadResponse(body: ReadableStream | ArrayBuffer, row: { name: string; content_type: string; size: number }): Response {
  const encoded = encodeURIComponent(row.name);
  return new Response(body, {
    headers: {
      "content-type": row.content_type || "application/octet-stream",
      "content-length": String(row.size),
      "content-disposition": `attachment; filename*=UTF-8''${encoded}`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export async function handleStorageShare(request: Request, env: Env, token: string): Promise<Response> {
  if (request.method.toUpperCase() !== "GET" && request.method.toUpperCase() !== "HEAD") {
    return methodNotAllowed("GET");
  }
  if (!env.STORAGE) return json({ ok: false, error: "链接不存在或已过期" }, 404);
  const hash = await sha256Hex(token);
  const row = await env.DB.prepare(
    "SELECT id, r2_key, name, category, size, content_type, source, created_at, expires_at, share_expires_at FROM storage_files WHERE share_hash = ?",
  ).bind(hash).first<StorageRow>();
  const now = Date.now();
  if (!row || !row.share_expires_at || row.share_expires_at <= now || (row.expires_at && row.expires_at <= now)) {
    return json({ ok: false, error: "链接不存在或已过期" }, 404);
  }
  const object = await env.STORAGE.get(row.r2_key);
  if (!object) return json({ ok: false, error: "链接不存在或已过期" }, 404);
  return downloadResponse(object.body, row);
}

export async function handleStorageRequest(request: Request, env: Env, path: string): Promise<Response | null> {
  const method = request.method.toUpperCase();
  if (path === "/api/storage" || path === "/api/storage/usage") {
    if (method !== "GET") return methodNotAllowed("GET");
    if (!env.STORAGE) return noBucket();
    const now = Date.now();
    await purgeExpired(env, now).catch(() => undefined);
    const used = await usedBytes(env);
    if (path === "/api/storage/usage") {
      return json({ ok: true, used_bytes: used, quota_bytes: STORAGE_QUOTA_BYTES });
    }
    const files = await listFiles(env, now);
    return json({
      ok: true, used_bytes: used, quota_bytes: STORAGE_QUOTA_BYTES,
      files: files.map((row) => publicFile(row, now)),
    });
  }

  if (path === "/api/storage/upload") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    if (!env.STORAGE) return noBucket();
    const url = new URL(request.url);
    const name = cleanName(url.searchParams.get("name") || "file");
    const category = url.searchParams.get("category") || "artifact";
    if (!CATEGORIES.has(category) || category === "collect") return json({ ok: false, error: "分类不正确" }, 400);
    const declared = Number(request.headers.get("content-length") || 0);
    if (declared > MAX_UPLOAD_BYTES) return json({ ok: false, error: "单文件不能超过 64 MB" }, 413);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (!bytes.byteLength) return json({ ok: false, error: "文件为空" }, 400);
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return json({ ok: false, error: "单文件不能超过 64 MB" }, 413);
    const days = Number(url.searchParams.get("days") || 0);
    const expiresAt = category === "share" && days > 0
      ? Date.now() + Math.min(days, 365) * 86400000 : null;
    try {
      const row = await storeBytes(env, {
        name, category,
        contentType: request.headers.get("content-type") || "application/octet-stream",
        source: "upload", bytes, expiresAt,
      });
      await logOp(env.DB, { actor: await panelActor(request, env), module: "存储空间", action: "上传", targetId: row.id, targetName: name, text: `存储空间上传 ${category} ${name}` });
      return json({ ok: true, file: publicFile(row, Date.now()) });
    } catch (error) {
      const status = (error as { status?: number }).status || 500;
      return json({ ok: false, error: error instanceof Error ? error.message : "上传失败" }, status);
    }
  }

  if (path === "/api/storage/backup") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    if (!env.STORAGE) return noBucket();
    const now = Date.now();
    const pkg = await buildBackupPackage(env.DB, now);
    const zip = zipStore(pkg.files, new Date(now));
    try {
      const row = await storeBytes(env, {
        name: backupFileName(now), category: "backup",
        contentType: "application/zip", source: "backup", bytes: zip, expiresAt: null,
      });
      await logOp(env.DB, { actor: await panelActor(request, env), module: "存储空间", action: "备份", targetId: row.id, targetName: row.name, text: `备份包落存储空间 ${row.name}` });
      return json({ ok: true, file: publicFile(row, now), files: pkg.files.length });
    } catch (error) {
      const status = (error as { status?: number }).status || 500;
      return json({ ok: false, error: error instanceof Error ? error.message : "备份失败" }, status);
    }
  }

  const fileMatch = /^\/api\/storage\/files\/([a-f0-9]{24})(\/download|\/share)?$/.exec(path);
  if (fileMatch) {
    if (!env.STORAGE) return noBucket();
    const id = fileMatch[1];
    const suffix = fileMatch[2] || "";
    const row = await env.DB.prepare(
      "SELECT id, r2_key, name, category, size, content_type, source, created_at, expires_at, share_expires_at FROM storage_files WHERE id = ?",
    ).bind(id).first<StorageRow>();
    if (!row) return json({ ok: false, error: "文件不存在" }, 404);

    if (suffix === "/download") {
      if (method !== "GET" && method !== "HEAD") return methodNotAllowed("GET");
      const object = await env.STORAGE.get(row.r2_key);
      if (!object) return json({ ok: false, error: "文件不存在" }, 404);
      return downloadResponse(object.body, row);
    }
    if (suffix === "/share" && method === "POST") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, 4096).catch(() => null);
      const daysRaw = body && body.ok ? Number(body.value.days || 7) : 7;
      const days = Math.min(Math.max(Math.floor(daysRaw) || 7, 1), 365);
      const token = randomToken();
      const expires = Date.now() + days * 86400000;
      await env.DB.prepare("UPDATE storage_files SET share_hash = ?, share_expires_at = ? WHERE id = ?")
        .bind(await sha256Hex(token), expires, id).run();
      await logOp(env.DB, { actor: await panelActor(request, env), module: "存储空间", action: "分享", targetId: row.id, targetName: row.name, text: `生成分享链接 ${row.name} ${days} 天` });
      const origin = new URL(request.url).origin;
      return json({ ok: true, url: `${origin}/s/${token}`, share_expires_at: expires });
    }
    if (suffix === "/share" && method === "DELETE") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      await env.DB.prepare("UPDATE storage_files SET share_hash = NULL, share_expires_at = NULL WHERE id = ?").bind(id).run();
      return json({ ok: true });
    }
    if (!suffix && method === "DELETE") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      await env.STORAGE.delete(row.r2_key).catch(() => undefined);
      await env.DB.prepare("DELETE FROM storage_files WHERE id = ?").bind(id).run();
      await logOp(env.DB, { actor: await panelActor(request, env), module: "存储空间", action: "删除", targetId: row.id, targetName: row.name, text: `删除存储文件 ${row.name}` });
      return json({ ok: true });
    }
    return methodNotAllowed(suffix === "/share" ? "POST, DELETE" : suffix ? "GET" : "DELETE");
  }

  if (path === "/api/storage" || path.startsWith("/api/storage/")) {
    return json({ ok: false, error: "未找到" }, 404);
  }
  return null;
}
