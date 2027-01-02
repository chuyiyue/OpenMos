// 存储空间（R2）：Agent 产物、配置文件附件与临时分享链接。备份归备份与恢复。
//   GET    /api/storage                    用量 + 文件列表（顺带清理已过期文件）
//   GET    /api/storage/usage              侧栏用量条（轻量）
//   POST   /api/storage/upload?name=&category=   原始字节上传（单文件 ≤64MB）
//   GET    /api/storage/files/:id/download 管理员下载
//   DELETE /api/storage/files/:id          删除（R2 + 元数据）
//   POST   /api/storage/files/:id/share    生成临时分享链接 {days}
//   DELETE /api/storage/files/:id/share    撤销分享
//   GET    /s/:token                       公开分享预览页（会话门之前，令牌即凭据）
//   GET    /s/:token?download=1            公开分享下载
//   GET    /api/storage/files/:id/preview  管理员内嵌预览（图片/PDF/文本）
//
// 元数据在 D1 storage_files，字节在 R2 桶 openmos-storage（绑定 STORAGE）。
// 配额按 R2 免费档 10GB 展示与拦截；用量以 D1 元数据合计为准（单用户、
// 写入都经这里，不做桶级对账扫描）。分享令牌只存 sha256，过期即失效。

import type { Env } from "./env";
import { sha256Hex } from "./auth";
import { json, methodNotAllowed, mutationGate, readJsonBody, readLimitedBytes } from "./http";
import { logOp, panelActor } from "./oplog";

export const STORAGE_QUOTA_BYTES = 10 * 1024 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
const CATEGORIES = new Set(["artifact", "attachment", "collect"]);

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
    try { await env.STORAGE.delete(row.r2_key); } catch { continue; }
    await env.DB.prepare("DELETE FROM storage_files WHERE id = ?").bind(row.id).run().catch(() => undefined);
  }
}

async function listFiles(env: Env, now: number): Promise<StorageRow[]> {
  const rows = await env.DB.prepare(
    "SELECT f.id, f.r2_key, f.name, f.category, f.size, f.content_type, f.source, f.created_at, f.expires_at, f.share_expires_at, f.collect_id, f.uploader_name, f.uploader_note, t.title AS collect_title FROM storage_files f LEFT JOIN collect_tasks t ON t.id = f.collect_id WHERE f.category <> 'backup' ORDER BY f.created_at DESC LIMIT 500",
  ).all<StorageRow>();
  return Array.isArray(rows) ? rows : rows.results || [];
}

function noBucket(): Response {
  return json({ ok: false, error: "存储桶尚未绑定" }, 503);
}

export async function storeBytes(
  env: Env,
  input: { name: string; category: string; contentType: string; source: string; bytes: Uint8Array; expiresAt: number | null;
    reservation?: { tokenHash: string; sessionHash: string }; collectId?: string | null; uploaderName?: string | null; uploaderNote?: string | null },
): Promise<StorageRow> {
  if (!env.STORAGE) throw new Error("no bucket");
  const used = await usedBytes(env);
  if (used + input.bytes.byteLength > STORAGE_QUOTA_BYTES) {
    throw Object.assign(new Error("存储空间已满（10 GB）"), { status: 413 });
  }
  const id = randomId();
  const now = Date.now();
  const key = `${input.category}/${id}/${input.name}`;
  const row: StorageRow = {
    id, r2_key: key, name: input.name, category: input.category,
    size: input.bytes.byteLength, content_type: input.contentType,
    source: input.source, created_at: now, expires_at: input.expiresAt,
    share_expires_at: null,
    collect_id: input.collectId ?? null,
    uploader_name: input.uploaderName ?? null,
    uploader_note: input.uploaderNote ?? null,
  };
  const guard = input.reservation;
  const reserved = await env.DB.prepare(
    `INSERT INTO storage_files (id, r2_key, name, category, size, content_type, source, created_at, expires_at, collect_id, uploader_name, uploader_note)
     SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COALESCE(SUM(size),0) FROM storage_files) + ? <= ?
     ${guard ? `AND EXISTS (
       SELECT 1 FROM collect_tasks t WHERE t.id = ? AND t.token_hash = ? AND enabled = 1
       AND (expires_at IS NULL OR expires_at > ?) AND max_file_bytes >= ?
       AND (password_hash IS NULL OR EXISTS (SELECT 1 FROM collect_sessions s WHERE s.collect_id = t.id AND s.token_hash = ? AND s.expires_at > ?))
       AND (max_files IS NULL OR (SELECT COUNT(*) FROM storage_files WHERE collect_id = t.id) < max_files)
       AND (max_total_bytes IS NULL OR (SELECT COALESCE(SUM(size),0) FROM storage_files WHERE collect_id = t.id) + ? <= max_total_bytes)
     )` : ""} RETURNING id`,
  ).bind(row.id, key, row.name, row.category, row.size, row.content_type, row.source, now, row.expires_at,
    row.collect_id ?? null, row.uploader_name ?? null, row.uploader_note ?? null, row.size, STORAGE_QUOTA_BYTES,
    ...(guard ? [row.collect_id ?? null, guard.tokenHash, now, row.size, guard.sessionHash, now, row.size] : [])).first();
  if (!reserved) throw Object.assign(new Error("上传权限已变化或配额不足"), { status: 409 });
  try {
    await env.STORAGE.put(key, input.bytes, { httpMetadata: { contentType: input.contentType } });
  } catch (error) {
    await env.DB.prepare("DELETE FROM storage_files WHERE id = ?").bind(id).run();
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

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function fmtSize(bytes: number): string {
  if (!bytes) return "0 KB";
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1048576).toFixed(1) + " MB";
  return (bytes / 1073741824).toFixed(2) + " GB";
}

function fileExt(name: string): string {
  const base = name.split(/[\\/]/).pop() || "";
  const dot = base.lastIndexOf(".");
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : "";
}

function baseMime(contentType: string): string {
  return (contentType || "").split(";")[0]!.trim().toLowerCase();
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  bmp: "image/bmp",
  ico: "image/x-icon",
};

const MEDIA_MIME_BY_EXT: Record<string, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
};

const TEXT_EXTS = new Set([
  "txt", "md", "markdown", "log", "csv", "tsv", "json", "xml", "yml", "yaml",
  "ini", "conf", "cfg", "toml", "sql", "css", "js", "mjs", "cjs", "ts",
  "tsx", "jsx", "sh", "py", "rb", "go", "rs", "html", "htm",
]);

const TEXT_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
  "application/javascript",
  "application/sql",
]);

function previewContentType(row: { name: string; content_type: string }): { mime: string; isPdf: boolean } | null {
  const type = baseMime(row.content_type);
  const ext = fileExt(row.name);
  if (type === "application/pdf" || ext === "pdf") return { mime: "application/pdf", isPdf: true };
  if (type === XLSX_MIME || ext === "xlsx") return { mime: XLSX_MIME, isPdf: false };
  if (type.startsWith("image/")) return { mime: type, isPdf: false };
  if (IMAGE_MIME_BY_EXT[ext]) return { mime: IMAGE_MIME_BY_EXT[ext]!, isPdf: false };
  if (type.startsWith("text/") || TEXT_MIMES.has(type) || TEXT_EXTS.has(ext)) {
    return { mime: "text/plain; charset=utf-8", isPdf: false };
  }
  if (type.startsWith("audio/") || type.startsWith("video/")) return { mime: type, isPdf: false };
  if (MEDIA_MIME_BY_EXT[ext]) return { mime: MEDIA_MIME_BY_EXT[ext]!, isPdf: false };
  return null;
}

function isPdfSignature(chunk: Uint8Array): boolean {
  return chunk.byteLength >= 5 &&
    chunk[0] === 0x25 && chunk[1] === 0x50 && chunk[2] === 0x44 && chunk[3] === 0x46 && chunk[4] === 0x2d;
}

// 管理员与公开分享共用内嵌预览响应：按 MIME+扩展名判断，PDF 先验魔数
// 防伪造 HTML 执行；文本/HTML/XML 一律按 text/plain + sandbox 返回。
async function inlinePreviewResponse(
  body: ReadableStream<Uint8Array>,
  row: { name: string; content_type: string; size: number },
): Promise<Response> {
  const info = previewContentType(row);
  if (!info) return downloadResponse(body, row);
  let outBody: ReadableStream<Uint8Array> = body;
  if (info.isPdf) {
    const reader = body.getReader();
    const firstChunks: Uint8Array[] = [];
    let headLen = 0;
    while (headLen < 5) {
      const step = await reader.read();
      if (step.done) break;
      if (step.value && step.value.byteLength) {
        firstChunks.push(step.value);
        headLen += step.value.byteLength;
      }
    }
    const head = new Uint8Array(Math.min(headLen, 5));
    let off = 0;
    for (const chunk of firstChunks) {
      const take = Math.min(chunk.byteLength, 5 - off);
      if (take > 0) {
        head.set(chunk.subarray(0, take), off);
        off += take;
      }
      if (off >= 5) break;
    }
    outBody = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of firstChunks) controller.enqueue(chunk);
      },
      async pull(controller) {
        const next = await reader.read();
        if (next.done) controller.close();
        else if (next.value) controller.enqueue(next.value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    if (!isPdfSignature(head)) return downloadResponse(outBody, row);
  }
  const headers: Record<string, string> = {
    "content-type": info.mime,
    "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`,
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": info.isPdf
      ? "default-src 'none'; base-uri 'none'; frame-ancestors 'self'"
      : "sandbox",
  };
  if (row.size > 0) headers["content-length"] = String(row.size);
  return new Response(outBody, { headers });
}

function fileKind(row: { name: string; content_type: string }): { label: string; ext: string } {
  const ext = fileExt(row.name);
  const type = baseMime(row.content_type);
  if (type.startsWith("image/") || IMAGE_MIME_BY_EXT[ext]) return { label: "图片", ext: (ext || "img").toUpperCase() };
  if (type === "application/pdf" || ext === "pdf") return { label: "PDF 文档", ext: "PDF" };
  if (type === XLSX_MIME || ext === "xlsx") return { label: "表格", ext: "XLSX" };
  if (ext === "csv" || ext === "tsv") return { label: "表格", ext: ext.toUpperCase() };
  if (ext === "md" || ext === "markdown" || type === "text/markdown") return { label: "文档", ext: "MD" };
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return { label: "压缩包", ext: ext.toUpperCase() };
  if (["mp3", "wav", "m4a", "flac", "ogg", "aac"].includes(ext) || type.startsWith("audio/")) return { label: "音频", ext: (ext || "音频").toUpperCase() };
  if (["mp4", "mov", "webm", "mkv", "ogv"].includes(ext) || type.startsWith("video/")) return { label: "视频", ext: (ext || "视频").toUpperCase() };
  if (type.startsWith("text/") || TEXT_MIMES.has(type) || TEXT_EXTS.has(ext)) return { label: "文本", ext: (ext || "txt").toUpperCase().slice(0, 5) };
  return { label: "文件", ext: (ext || "file").toUpperCase().slice(0, 5) };
}

// 分享预览页：左上项目名 + logo，中间文件类型插画/内嵌预览/文件名/大小，
// 底部复制链接与下载文件两按钮。与收集公开页同一设计语言。
function sharePreviewPage(row: StorageRow): Response {
  const kind = fileKind(row);
  const canPreview = previewContentType(row) !== null;
  const expires = row.share_expires_at
    ? new Date(row.share_expires_at).toISOString().slice(0, 10)
    : "";
  const metaJson = JSON.stringify({
    name: row.name,
    size: row.size,
    content_type: row.content_type,
  }).replace(/</g, "\\u003c");
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
<meta name="robots" content="noindex, nofollow" />
<title>${escapeHtml(row.name)} · OpenMos</title>
<script src="/theme-boot.js"></script>
<link rel="stylesheet" href="/style.css" />
<link rel="icon" href="/logo.svg" type="image/svg+xml" />
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F5F5F7" />
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0D0D0D" />
</head>
<body class="collect-body">
<main class="share-page">
  <header class="public-brand">
    <span class="mark" aria-hidden="true"><img src="/logo.svg" alt="" /></span>
    <span class="brand-name">OpenMos</span>
  </header>
  <section class="share-card${canPreview ? " has-preview" : ""}">
    <svg class="share-art" viewBox="0 0 96 112" aria-hidden="true" fill="none">
      <path d="M22 6h38l20 20v80a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4V10a4 4 0 0 1 4-4Z" fill="var(--bg-sunken)"/>
      <path d="M60 6v16a4 4 0 0 0 4 4h16L60 6Z" fill="var(--surface-hover)"/>
      <rect x="28" y="66" width="40" height="18" rx="5" fill="var(--accent-button)"/>
    </svg>
    <span class="share-ext">${escapeHtml(kind.ext)}</span>
    <h1 class="share-name">${escapeHtml(row.name)}</h1>
    <p class="subtle share-meta">${escapeHtml(kind.label)} · ${fmtSize(row.size)}${expires ? " · 有效期至 " + expires : ""}</p>
    ${canPreview ? '<div class="share-preview-box" id="share-preview-box"></div>' : ""}
    <div class="share-actions">
      <button type="button" class="button secondary" id="share-copy">复制链接</button>
      <a class="button" href="?download=1">下载文件</a>
    </div>
  </section>
</main>
${canPreview ? '<script src="/file-preview.js"></script>' : ""}
<script>
document.getElementById("share-copy").addEventListener("click", function () {
  var btn = this;
  var done = function () { btn.textContent = "已复制"; setTimeout(function () { btn.textContent = "复制链接"; }, 1600); };
  if (navigator.clipboard) navigator.clipboard.writeText(location.href.split("?")[0]).then(done, done);
  else done();
});
${canPreview ? `if (window.OpenMosPreview) {
  window.OpenMosPreview.renderInline(document.getElementById("share-preview-box"), ${metaJson}, "?preview=1", "?download=1");
}` : ""}
</script>
</body>
</html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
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
  const params = new URL(request.url).searchParams;
  const download = params.get("download") === "1";
  const preview = params.get("preview") === "1";
  if (!download && !preview) return sharePreviewPage(row);
  const object = await env.STORAGE.get(row.r2_key);
  if (!object) return json({ ok: false, error: "链接不存在或已过期" }, 404);
  if (preview) return inlinePreviewResponse(object.body, row);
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
    const bytes = await readLimitedBytes(request, MAX_UPLOAD_BYTES);
    if (!bytes) return json({ ok: false, error: "单文件不能超过 64 MB" }, 413);
    if (!bytes.byteLength) return json({ ok: false, error: "文件为空" }, 400);
    const expiresAt = null;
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

  const fileMatch = /^\/api\/storage\/files\/([a-f0-9]{24})(\/download|\/preview|\/share)?$/.exec(path);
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
    if (suffix === "/preview") {
      if (method !== "GET" && method !== "HEAD") return methodNotAllowed("GET");
      const object = await env.STORAGE.get(row.r2_key);
      if (!object) return json({ ok: false, error: "文件不存在" }, 404);
      return inlinePreviewResponse(object.body, row);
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
      try { await env.STORAGE.delete(row.r2_key); } catch { return json({ ok: false, error: "文件删除失败" }, 502); }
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
