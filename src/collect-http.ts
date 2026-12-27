import { auditReveal } from "./oplog";
// 文件收集：管理员创建收集任务生成链接/二维码，他人免登录上传文档图片
// 等不可执行文件（单文件 ≤15 MB，管理员可调低不可调高），文件落 R2
// 存储空间（category=collect），上传成功通知管理员（通知中心）。
//
// 管理面（会话门之后）：
//   GET    /api/storage/collections              任务列表（含已收集数/容量、链接回看）
//   POST   /api/storage/collections              创建 {title, description, days|null=永久,
//                                                password?, max_file_mb?, max_total_mb?, max_files?}
//   PATCH  /api/storage/collections/:id          改标题/说明/启停/有效期/密码/限额
//   POST   /api/storage/collections/:id/rotate   轮换链接（旧链立即失效，文件保留）
//   DELETE /api/storage/collections/:id?delete_files=1
//                                                删任务（默认保留文件，明确勾选才连删）
// 公开面（令牌即凭据，会话门之前）：
//   GET    /api/collect/:token                   收集页元信息
//   POST   /api/collect/:token/verify            {password} 验密码发短期会话
//   POST   /api/collect/:token/upload?name=&uploader=&note=  原始字节上传
//
// 防滥用：令牌 32 字节高熵、查验只认 sha256；密码 PBKDF2 哈希 + 每
// IP 每任务每小时 10 次尝试上限；上传每 IP 每小时 30 个、每分钟 5 个
// （并发近似上限）、每任务每天 200 个；大小/总量/文件数服务端硬校验；
// 类型白名单扩展名 + MIME + 魔数三重校验，可执行魔数（MZ/ELF/Mach-O/
// shebang）一律拒绝；文件名清洗防路径穿越；收集者无任何列/下载接口。

import type { Env } from "./env";
import { hashPassword, sha256Hex, verifyPassword } from "./auth";
import { clientAddress, json, methodNotAllowed, mutationGate, readJsonBody, readLimitedBytes } from "./http";
import { logOp, panelActor } from "./oplog";
import { notify } from "./notify";
import { cleanName, randomId, randomToken, storeBytes } from "./storage-http";
import { openSecret, sealSecret } from "./vault";

export const COLLECT_MAX_FILE_BYTES = 15 * 1024 * 1024;
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const PASSWORD_ATTEMPTS_PER_HOUR = 10;
const UPLOADS_PER_IP_HOUR = 30;
const UPLOADS_PER_IP_MINUTE = 5;
const UPLOADS_PER_TASK_DAY = 200;

interface CollectRow {
  id: string;
  title: string;
  description: string;
  token_hash: string;
  token_enc: string | null;
  password_hash: string | null;
  enabled: number;
  expires_at: number | null;
  max_file_bytes: number;
  max_total_bytes: number | null;
  max_files: number | null;
  burn_after_upload?: number;
  burned_at?: number | null;
  burn_batch_hash?: string | null;
  created_at: number;
  updated_at: number;
  file_count?: number;
  total_bytes?: number;
}

function rowsOf<T>(result: { results?: T[] } | T[]): T[] {
  return Array.isArray(result) ? result : result.results || [];
}

function fmtSize(bytes: number): string {
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
  return (bytes / 1048576).toFixed(1) + " MB";
}

async function sealToken(env: Env, token: string): Promise<string | null> {
  try {
    return await sealSecret(env, token);
  } catch {
    return null;
  }
}

async function taskUrl(request: Request, env: Env, row: CollectRow): Promise<string | null> {
  if (row.burned_at) return null;
  if (!row.token_enc) return null;
  try {
    const token = await openSecret(env, row.token_enc);
    if (!token) return null;
    return new URL(request.url).origin + "/c/" + token;
  } catch {
    return null;
  }
}

async function publicTask(request: Request, env: Env, row: CollectRow, includeUrl = false) {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    enabled: row.enabled !== 0,
    has_password: Boolean(row.password_hash),
    expires_at: row.expires_at,
    max_file_bytes: row.max_file_bytes,
    max_total_bytes: row.max_total_bytes,
    max_files: row.max_files,
    burn_after_upload: row.burn_after_upload === 1,
    burned_at: row.burned_at ?? null,
    file_count: Number(row.file_count || 0),
    total_bytes: Number(row.total_bytes || 0),
    created_at: row.created_at,
    updated_at: row.updated_at,
    url: includeUrl ? await taskUrl(request, env, row) : null,
  };
}

interface TaskInput {
  title?: string;
  description?: string;
  enabled?: boolean;
  expiresAt?: number | null;
  password?: string | null;
  maxFileBytes?: number;
  maxTotalBytes?: number | null;
  maxFiles?: number | null;
  burnAfterUpload?: boolean;
}

function parseTaskInput(body: Record<string, unknown>, partial: boolean): TaskInput | string {
  const out: TaskInput = {};
  if (body.title !== undefined || !partial) {
    const title = String(body.title || "").trim().slice(0, 80);
    if (!title) return "请填写收集标题";
    out.title = title;
  }
  if (body.description !== undefined) out.description = String(body.description || "").trim().slice(0, 500);
  else if (!partial) out.description = "";
  if (typeof body.enabled === "boolean") out.enabled = body.enabled;
  if (body.days !== undefined) {
    if (body.days === null) out.expiresAt = null;
    else {
      const days = Number(body.days);
      if (!Number.isFinite(days) || days <= 0 || days > 3650) return "有效期天数不正确";
      out.expiresAt = Date.now() + Math.round(days * 86400000);
    }
  } else if (!partial) {
    out.expiresAt = Date.now() + 7 * 86400000;
  }
  if (body.password !== undefined) {
    if (body.password === null || body.password === "") out.password = null;
    else {
      const password = String(body.password);
      if (password.length < 4 || password.length > 128) return "访问密码至少 4 位";
      out.password = password;
    }
  }
  if (body.max_file_mb !== undefined) {
    const mb = Number(body.max_file_mb);
    if (!Number.isFinite(mb) || mb <= 0) return "单文件上限不正确";
    if (mb > 15) return "单文件上限不能超过 15 MB";
    out.maxFileBytes = Math.max(1024, Math.floor(mb * 1024 * 1024));
  } else if (!partial) out.maxFileBytes = COLLECT_MAX_FILE_BYTES;
  if (body.max_total_mb !== undefined) {
    if (body.max_total_mb === null || body.max_total_mb === "") out.maxTotalBytes = null;
    else {
      const mb = Number(body.max_total_mb);
      if (!Number.isFinite(mb) || mb <= 0 || mb > 10240) return "总容量上限不正确";
      out.maxTotalBytes = Math.floor(mb * 1024 * 1024);
    }
  }
  if (body.max_files !== undefined) {
    if (body.max_files === null || body.max_files === "") out.maxFiles = null;
    else {
      const count = Number(body.max_files);
      if (!Number.isInteger(count) || count <= 0 || count > 10000) return "文件数上限不正确";
      out.maxFiles = count;
    }
  }
  if (typeof body.burn_after_upload === "boolean") out.burnAfterUpload = body.burn_after_upload;
  return out;
}

async function findTask(env: Env, id: string): Promise<CollectRow | null> {
  const row = await env.DB.prepare(
    "SELECT * FROM collect_tasks WHERE id = ?",
  ).bind(id).first<CollectRow>();
  return row ?? null;
}

export async function handleCollectAdmin(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path !== "/api/storage/collections" && !path.startsWith("/api/storage/collections/")) return null;
  const method = request.method.toUpperCase();
  if (!env.STORAGE) return json({ ok: false, error: "存储桶尚未绑定" }, 503);

  if (path === "/api/storage/collections") {
    if (method === "GET") {
      const rows = rowsOf(await env.DB.prepare(
        "SELECT t.*, COUNT(f.id) AS file_count, COALESCE(SUM(f.size), 0) AS total_bytes " +
        "FROM collect_tasks t LEFT JOIN storage_files f ON f.collect_id = t.id " +
        "GROUP BY t.id ORDER BY t.created_at DESC LIMIT 200",
      ).all<CollectRow>());
      const tasks = [];
      for (const row of rows) tasks.push(await publicTask(request, env, row));
      return json({ ok: true, collections: tasks });
    }
    if (method !== "POST") return methodNotAllowed("GET, POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 8192).catch(() => null);
    if (!body || !body.ok) return json({ ok: false, error: "请求格式不正确" }, 400);
    const input = parseTaskInput(body.value, false);
    if (typeof input === "string") return json({ ok: false, error: input }, 400);
    const id = randomId();
    const token = randomToken();
    const now = Date.now();
    const row: CollectRow = {
      id,
      title: input.title || "文件收集",
      description: input.description || "",
      token_hash: await sha256Hex(token),
      token_enc: await sealToken(env, token),
      password_hash: input.password ? await hashPassword(input.password) : null,
      enabled: 1,
      expires_at: input.expiresAt ?? null,
      max_file_bytes: Math.min(input.maxFileBytes || COLLECT_MAX_FILE_BYTES, COLLECT_MAX_FILE_BYTES),
      max_total_bytes: input.maxTotalBytes ?? null,
      max_files: input.maxFiles ?? null,
      burn_after_upload: input.burnAfterUpload ? 1 : 0,
      burned_at: null,
      burn_batch_hash: null,
      created_at: now,
      updated_at: now,
      file_count: 0,
      total_bytes: 0,
    };
    await env.DB.prepare(
      "INSERT INTO collect_tasks (id, title, description, token_hash, token_enc, password_hash, enabled, expires_at, max_file_bytes, max_total_bytes, max_files, burn_after_upload, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(row.id, row.title, row.description, row.token_hash, row.token_enc, row.password_hash,
      row.enabled, row.expires_at, row.max_file_bytes, row.max_total_bytes, row.max_files,
      row.burn_after_upload || 0, row.created_at, row.updated_at).run();
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "存储空间", action: "创建收集",
      targetId: id, targetName: row.title, text: `创建文件收集「${row.title}」`,
    });
    const task = await publicTask(request, env, row, true);
    task.url = new URL(request.url).origin + "/c/" + token;
    return json({ ok: true, collection: task });
  }

  const match = /^\/api\/storage\/collections\/([a-f0-9]{24})(\/rotate|\/reveal)?$/.exec(path);
  if (!match) return json({ ok: false, error: "未找到" }, 404);
  const id = match[1];
  const row = await findTask(env, id);
  if (!row) return json({ ok: false, error: "收集任务不存在" }, 404);

  if (match[2] === "/reveal") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    await auditReveal(env.DB, { actor: await panelActor(request, env), module: "存储空间", action: "查看", targetId: id, text: "查看收集链接" });
    return json({ ok: true, url: await taskUrl(request, env, row) });
  }
  if (match[2] === "/rotate") {
    if (method !== "POST") return methodNotAllowed("POST");
    const gate = await mutationGate(request);
    if (gate) return gate;
    const token = randomToken();
    await env.DB.prepare(
      "UPDATE collect_tasks SET token_hash = ?, token_enc = ?, burned_at = NULL, burn_batch_hash = NULL, updated_at = ? WHERE id = ?",
    ).bind(await sha256Hex(token), await sealToken(env, token), Date.now(), id).run();
    await env.DB.prepare("DELETE FROM collect_sessions WHERE collect_id = ?").bind(id).run().catch(() => undefined);
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "存储空间", action: "轮换收集链接",
      targetId: id, targetName: row.title, text: `轮换文件收集「${row.title}」链接（旧链接已失效）`,
    });
    return json({ ok: true, url: new URL(request.url).origin + "/c/" + token });
  }

  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, 8192).catch(() => null);
    if (!body || !body.ok) return json({ ok: false, error: "请求格式不正确" }, 400);
    const input = parseTaskInput(body.value, true);
    if (typeof input === "string") return json({ ok: false, error: input }, 400);
    const next: CollectRow = { ...row, updated_at: Date.now() };
    if (input.title !== undefined) next.title = input.title;
    if (input.description !== undefined) next.description = input.description;
    if (input.enabled !== undefined) next.enabled = input.enabled ? 1 : 0;
    if (input.expiresAt !== undefined) next.expires_at = input.expiresAt;
    if (input.password !== undefined) {
      next.password_hash = input.password ? await hashPassword(input.password) : null;
    }
    if (input.maxFileBytes !== undefined) next.max_file_bytes = Math.min(input.maxFileBytes, COLLECT_MAX_FILE_BYTES);
    if (input.maxTotalBytes !== undefined) next.max_total_bytes = input.maxTotalBytes;
    if (input.maxFiles !== undefined) next.max_files = input.maxFiles;
    if (input.burnAfterUpload !== undefined) next.burn_after_upload = input.burnAfterUpload ? 1 : 0;
    await env.DB.prepare(
      "UPDATE collect_tasks SET title = ?, description = ?, password_hash = ?, enabled = ?, expires_at = ?, max_file_bytes = ?, max_total_bytes = ?, max_files = ?, burn_after_upload = ?, updated_at = ? WHERE id = ?",
    ).bind(next.title, next.description, next.password_hash, next.enabled, next.expires_at,
      next.max_file_bytes, next.max_total_bytes, next.max_files, next.burn_after_upload || 0,
      next.updated_at, id).run();
    if (input.password !== undefined) {
      await env.DB.prepare("DELETE FROM collect_sessions WHERE collect_id = ?").bind(id).run().catch(() => undefined);
    }
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "存储空间", action: "修改收集",
      targetId: id, targetName: next.title, text: `修改文件收集「${next.title}」`,
    });
    const stats = await env.DB.prepare(
      "SELECT COUNT(*) AS file_count, COALESCE(SUM(size), 0) AS total_bytes FROM storage_files WHERE collect_id = ?",
    ).bind(id).first<{ file_count: number; total_bytes: number }>();
    next.file_count = Number(stats?.file_count || 0);
    next.total_bytes = Number(stats?.total_bytes || 0);
    return json({ ok: true, collection: await publicTask(request, env, next) });
  }

  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const deleteFiles = new URL(request.url).searchParams.get("delete_files") === "1";
    await env.DB.prepare("UPDATE collect_tasks SET enabled = 0 WHERE id = ?").bind(id).run();
    let deleted = 0;
    if (deleteFiles) {
      for (;;) {
        const files = rowsOf(await env.DB.prepare(
          "SELECT id, r2_key FROM storage_files WHERE collect_id = ? LIMIT 50",
        ).bind(id).all<{ id: string; r2_key: string }>());
        if (!files.length) break;
        let failed = false;
        for (const file of files) {
          try {
            await env.STORAGE.delete(file.r2_key);
            await env.DB.prepare("DELETE FROM storage_files WHERE id = ?").bind(file.id).run();
            deleted++;
          } catch { failed = true; }
        }
        if (failed) {
          const left = await env.DB.prepare("SELECT COUNT(*) AS n FROM storage_files WHERE collect_id = ?").bind(id).first<{ n: number }>();
          return json({ ok: false, error: "部分文件未删除，请重试", deleted_files: deleted, remaining: left?.n }, 503);
        }
      }
    } else {
      await env.DB.prepare("UPDATE storage_files SET collect_id = NULL WHERE collect_id = ?").bind(id).run();
    }
    await env.DB.prepare("DELETE FROM collect_sessions WHERE collect_id = ?").bind(id).run().catch(() => undefined);
    await env.DB.prepare("DELETE FROM collect_tasks WHERE id = ?").bind(id).run();
    await logOp(env.DB, {
      actor: await panelActor(request, env), module: "存储空间", action: "删除收集",
      targetId: id, targetName: row.title,
      text: `删除文件收集「${row.title}」${deleteFiles ? `并删除已收集的 ${deleted} 个文件` : "（已收集文件保留）"}`,
    });
    return json({ ok: true, deleted_files: deleted, remaining: 0 });
  }

  return methodNotAllowed("PATCH, DELETE");
}

// ---- 公开面 ---------------------------------------------------------------

type TaskState = { row: CollectRow } | { error: string; status: number };

const BURN_BATCH_WINDOW_MS = 30 * 60 * 1000;

async function taskByToken(env: Env, token: string, batchHash?: string | null): Promise<TaskState> {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) return { error: "收集链接不存在", status: 404 };
  const row = await env.DB.prepare("SELECT * FROM collect_tasks WHERE token_hash = ?")
    .bind(await sha256Hex(token)).first<CollectRow>();
  if (!row) return { error: "收集链接不存在或已轮换", status: 404 };
  if (row.burned_at) {
    // 即焚后链接已销毁；只有触发销毁的那一批上传（多文件同批）在
    // 30 分钟窗口内还能把同批剩余文件传完，其余访问一律失效。
    const sameBatch = Boolean(batchHash && row.burn_batch_hash && batchHash === row.burn_batch_hash &&
      Date.now() - row.burned_at <= BURN_BATCH_WINDOW_MS);
    if (!sameBatch) return { error: "这个收集链接已销毁", status: 410 };
  }
  if (row.enabled === 0) return { error: "这个收集已停用", status: 410 };
  if (row.expires_at && row.expires_at <= Date.now()) return { error: "这个收集已过期", status: 410 };
  return { row };
}

async function ipHash(request: Request): Promise<string> {
  return (await sha256Hex(clientAddress(request) || "unknown")).slice(0, 32);
}

async function attemptCount(env: Env, collectId: string, ip: string | null, kind: string, since: number): Promise<number> {
  const sql = ip
    ? "SELECT COUNT(*) AS total FROM collect_attempts WHERE collect_id = ? AND ip_hash = ? AND kind = ? AND at >= ?"
    : "SELECT COUNT(*) AS total FROM collect_attempts WHERE collect_id = ? AND kind = ? AND at >= ?";
  const stmt = ip
    ? env.DB.prepare(sql).bind(collectId, ip, kind, since)
    : env.DB.prepare(sql).bind(collectId, kind, since);
  const row = await stmt.first<{ total: number }>();
  return Number(row?.total || 0);
}

async function recordAttempt(env: Env, collectId: string, ip: string, kind: string): Promise<void> {
  const now = Date.now();
  const inserted = await env.DB.prepare(
    "INSERT INTO collect_attempts (collect_id, ip_hash, kind, at) VALUES (?, ?, ?, ?)",
  ).bind(collectId, ip, kind, now).run();
  if (!inserted.success) throw new Error("收集限速记录失败");
  // 机会式清理两天前台账，有界不全表扫（at 索引）。
  await env.DB.prepare("DELETE FROM collect_attempts WHERE at < ?").bind(now - 2 * 86400000).run().catch(() => undefined);
}

export const COLLECT_ALLOWED_LABEL =
  "文档（PDF、Word、Excel、PPT、TXT、Markdown、CSV）、图片（PNG、JPG、GIF、WebP 等）、压缩包（ZIP、RAR、7z 等）、音视频";

interface TypeRule {
  mimes: string[];
  magic?: (bytes: Uint8Array) => boolean;
}

function startsWith(bytes: Uint8Array, signature: number[], offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  return signature.every((value, index) => bytes[offset + index] === value);
}
function ascii(bytes: Uint8Array, text: string, offset = 0): boolean {
  return startsWith(bytes, [...text].map((ch) => ch.charCodeAt(0)), offset);
}
const zipMagic = (b: Uint8Array) => startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]);
const oleMagic = (b: Uint8Array) => startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ftypMagic = (b: Uint8Array) => ascii(b, "ftyp", 4);
const textMagic = (b: Uint8Array) => {
  const head = b.subarray(0, Math.min(b.byteLength, 8192));
  return !head.includes(0);
};

const TYPE_RULES: Record<string, TypeRule> = {
  pdf: { mimes: ["application/pdf"], magic: (b) => ascii(b, "%PDF") },
  doc: { mimes: ["application/msword"], magic: oleMagic },
  xls: { mimes: ["application/vnd.ms-excel"], magic: oleMagic },
  ppt: { mimes: ["application/vnd.ms-powerpoint"], magic: oleMagic },
  docx: { mimes: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip"], magic: zipMagic },
  xlsx: { mimes: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/zip"], magic: zipMagic },
  pptx: { mimes: ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "application/zip"], magic: zipMagic },
  odt: { mimes: ["application/vnd.oasis.opendocument.text", "application/zip"], magic: zipMagic },
  ods: { mimes: ["application/vnd.oasis.opendocument.spreadsheet", "application/zip"], magic: zipMagic },
  odp: { mimes: ["application/vnd.oasis.opendocument.presentation", "application/zip"], magic: zipMagic },
  epub: { mimes: ["application/epub+zip", "application/zip"], magic: zipMagic },
  rtf: { mimes: ["application/rtf", "text/rtf"], magic: (b) => ascii(b, "{\\rtf") },
  txt: { mimes: ["text/plain"], magic: textMagic },
  md: { mimes: ["text/markdown", "text/plain", "text/x-markdown"], magic: textMagic },
  csv: { mimes: ["text/csv", "text/plain", "application/vnd.ms-excel"], magic: textMagic },
  tsv: { mimes: ["text/tab-separated-values", "text/plain"], magic: textMagic },
  png: { mimes: ["image/png"], magic: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  jpg: { mimes: ["image/jpeg"], magic: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  jpeg: { mimes: ["image/jpeg"], magic: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  gif: { mimes: ["image/gif"], magic: (b) => ascii(b, "GIF8") },
  webp: { mimes: ["image/webp"], magic: (b) => ascii(b, "RIFF") && ascii(b, "WEBP", 8) },
  bmp: { mimes: ["image/bmp", "image/x-ms-bmp"], magic: (b) => ascii(b, "BM") },
  ico: { mimes: ["image/x-icon", "image/vnd.microsoft.icon"], magic: (b) => startsWith(b, [0, 0, 1, 0]) },
  avif: { mimes: ["image/avif"], magic: ftypMagic },
  heic: { mimes: ["image/heic", "image/heif"], magic: ftypMagic },
  heif: { mimes: ["image/heif", "image/heic"], magic: ftypMagic },
  zip: { mimes: ["application/zip", "application/x-zip-compressed"], magic: zipMagic },
  rar: { mimes: ["application/vnd.rar", "application/x-rar-compressed"], magic: (b) => ascii(b, "Rar!") },
  "7z": { mimes: ["application/x-7z-compressed"], magic: (b) => startsWith(b, [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) },
  tar: { mimes: ["application/x-tar"], magic: (b) => b.byteLength <= 512 || ascii(b, "ustar", 257) },
  gz: { mimes: ["application/gzip", "application/x-gzip"], magic: (b) => startsWith(b, [0x1f, 0x8b]) },
  bz2: { mimes: ["application/x-bzip2"], magic: (b) => ascii(b, "BZh") },
  xz: { mimes: ["application/x-xz"], magic: (b) => startsWith(b, [0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]) },
  zst: { mimes: ["application/zstd"], magic: (b) => startsWith(b, [0x28, 0xb5, 0x2f, 0xfd]) },
  mp3: { mimes: ["audio/mpeg"], magic: (b) => ascii(b, "ID3") || startsWith(b, [0xff, 0xfb]) || startsWith(b, [0xff, 0xf3]) || startsWith(b, [0xff, 0xf2]) },
  wav: { mimes: ["audio/wav", "audio/x-wav", "audio/wave"], magic: (b) => ascii(b, "RIFF") && ascii(b, "WAVE", 8) },
  ogg: { mimes: ["audio/ogg", "video/ogg", "application/ogg"], magic: (b) => ascii(b, "OggS") },
  m4a: { mimes: ["audio/mp4", "audio/x-m4a"], magic: ftypMagic },
  flac: { mimes: ["audio/flac", "audio/x-flac"], magic: (b) => ascii(b, "fLaC") },
  mp4: { mimes: ["video/mp4"], magic: ftypMagic },
  mov: { mimes: ["video/quicktime"], magic: ftypMagic },
  webm: { mimes: ["video/webm"], magic: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) },
  mkv: { mimes: ["video/x-matroska"], magic: (b) => startsWith(b, [0x1a, 0x45, 0xdf, 0xa3]) },
  avi: { mimes: ["video/x-msvideo", "video/avi"], magic: (b) => ascii(b, "RIFF") && ascii(b, "AVI ", 8) },
};

const DANGEROUS_SEGMENTS = new Set([
  "exe", "dll", "com", "scr", "bat", "cmd", "sh", "bash", "ps1", "vbs", "jse",
  "wsf", "hta", "js", "mjs", "html", "htm", "svg", "php", "py", "rb", "pl",
  "jar", "apk", "ipa", "dmg", "pkg", "msi", "deb", "rpm", "lnk", "url", "reg",
  "msc", "cpl", "inf", "gadget", "application", "xhtml", "xml", "swf",
]);

export function validateCollectFile(
  name: string,
  contentType: string,
  bytes: Uint8Array,
): { ok: true; contentType: string } | { ok: false; error: string } {
  const segments = name.toLowerCase().split(".");
  const ext = segments.length > 1 ? segments[segments.length - 1] : "";
  // 可执行魔数一律拒绝，改扩展名也绕不过。
  if (startsWith(bytes, [0x4d, 0x5a]) || startsWith(bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
      startsWith(bytes, [0xfe, 0xed, 0xfa, 0xce]) || startsWith(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
      startsWith(bytes, [0xcf, 0xfa, 0xed, 0xfe]) || ascii(bytes, "#!")) {
    return { ok: false, error: "不能上传可执行文件，请上传文档、图片或压缩包" };
  }
  if (!ext || DANGEROUS_SEGMENTS.has(ext) || !TYPE_RULES[ext]) {
    return { ok: false, error: `不支持这种文件类型，只能上传${COLLECT_ALLOWED_LABEL}` };
  }
  // 双扩展名藏可执行后缀（报告.exe.pdf）同样拒绝。
  if (segments.slice(1, -1).some((segment) => DANGEROUS_SEGMENTS.has(segment))) {
    return { ok: false, error: "文件名包含可执行后缀，不能上传" };
  }
  const rule = TYPE_RULES[ext];
  const mime = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (mime && mime !== "application/octet-stream" && !rule.mimes.includes(mime)) {
    return { ok: false, error: "文件类型与扩展名对不上，不能上传" };
  }
  if (rule.magic && !rule.magic(bytes)) {
    return { ok: false, error: "文件内容与扩展名对不上，不能上传" };
  }
  return { ok: true, contentType: rule.mimes[0] };
}

export async function handleCollectPublic(
  request: Request,
  env: Env,
  path: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Response | null> {
  const match = /^\/api\/collect\/([A-Za-z0-9_-]{20,})(\/verify|\/upload)?$/.exec(path);
  if (!match) return null;
  const method = request.method.toUpperCase();
  const token = match[1];
  const suffix = match[2] || "";
  const batchRaw = suffix === "/upload"
    ? new URL(request.url).searchParams.get("batch") || "" : "";
  const batchHash = /^[A-Za-z0-9_-]{8,64}$/.test(batchRaw) ? await sha256Hex(batchRaw) : null;
  const state = await taskByToken(env, token, batchHash).catch(() => ({ error: "收集链接不存在", status: 404 } as TaskState));
  if ("error" in state) return json({ ok: false, error: state.error }, state.status);
  const task = state.row;

  if (!suffix) {
    if (method !== "GET") return methodNotAllowed("GET");
    return json({
      ok: true,
      collection: {
        title: task.title,
        description: task.description,
        needs_password: Boolean(task.password_hash),
        expires_at: task.expires_at,
        max_file_bytes: Math.min(task.max_file_bytes, COLLECT_MAX_FILE_BYTES),
        burn_after_upload: task.burn_after_upload === 1,
        allowed_label: COLLECT_ALLOWED_LABEL,
      },
    });
  }

  if (suffix === "/verify") {
    if (method !== "POST") return methodNotAllowed("POST");
    if (!task.password_hash) return json({ ok: true, session: null });
    const ip = await ipHash(request);
    const since = Date.now() - 3600000;
    await recordAttempt(env, task.id, ip, "password");
    if (await attemptCount(env, task.id, ip, "password", since) > PASSWORD_ATTEMPTS_PER_HOUR) {
      return json({ ok: false, error: "密码尝试太多次，请一小时后再试" }, 429);
    }
    const body = await readJsonBody(request, 4096).catch(() => null);
    const password = body && body.ok ? String(body.value.password || "") : "";
    if (!password || !(await verifyPassword(password, task.password_hash))) {
      return json({ ok: false, error: "访问密码不正确" }, 401);
    }
    const session = randomToken();
    const expiresAt = Date.now() + SESSION_TTL_MS;
    await env.DB.prepare(
      "INSERT INTO collect_sessions (token_hash, collect_id, expires_at) VALUES (?, ?, ?)",
    ).bind(await sha256Hex(session), task.id, expiresAt).run();
    await env.DB.prepare("DELETE FROM collect_sessions WHERE expires_at <= ?").bind(Date.now()).run().catch(() => undefined);
    return json({ ok: true, session, expires_at: expiresAt });
  }

  // upload
  if (method !== "POST") return methodNotAllowed("POST");
  if (!env.STORAGE) return json({ ok: false, error: "存储空间暂时不可用" }, 503);
  if (task.password_hash) {
    const session = request.headers.get("x-collect-session") || "";
    const row = session
      ? await env.DB.prepare(
          "SELECT collect_id, expires_at FROM collect_sessions WHERE token_hash = ?",
        ).bind(await sha256Hex(session)).first<{ collect_id: string; expires_at: number }>()
      : null;
    if (!row || row.collect_id !== task.id || row.expires_at <= Date.now()) {
      return json({ ok: false, error: "请先输入访问密码", needs_password: true }, 401);
    }
  }
  const ip = await ipHash(request);
  const now = Date.now();
  await recordAttempt(env, task.id, ip, "upload");
  if (await attemptCount(env, task.id, ip, "upload", now - 60000) > UPLOADS_PER_IP_MINUTE ||
      await attemptCount(env, task.id, ip, "upload", now - 3600000) > UPLOADS_PER_IP_HOUR ||
      await attemptCount(env, task.id, null, "upload", now - 86400000) > UPLOADS_PER_TASK_DAY) {
    return json({ ok: false, error: "上传太频繁，请稍后再试" }, 429);
  }
  const url = new URL(request.url);
  const name = cleanName(url.searchParams.get("name") || "file").replace(/^\.+/, "") || "file";
  const uploader = String(url.searchParams.get("uploader") || "").trim().slice(0, 40) || null;
  const note = String(url.searchParams.get("note") || "").trim().slice(0, 200) || null;
  const limit = Math.min(task.max_file_bytes, COLLECT_MAX_FILE_BYTES);
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > limit) {
    return json({ ok: false, error: `单文件不能超过 ${fmtSize(limit)}` }, 413);
  }
  const bytes = await readLimitedBytes(request, limit);
  if (bytes === null) return json({ ok: false, error: `单文件不能超过 ${fmtSize(limit)}` }, 413);
  if (!bytes.byteLength) return json({ ok: false, error: "文件为空" }, 400);
  const verdict = validateCollectFile(name, request.headers.get("content-type") || "", bytes);
  if (!verdict.ok) return json({ ok: false, error: verdict.error }, 415);
  const stats = await env.DB.prepare(
    "SELECT COUNT(*) AS file_count, COALESCE(SUM(size), 0) AS total_bytes FROM storage_files WHERE collect_id = ?",
  ).bind(task.id).first<{ file_count: number; total_bytes: number }>();
  if (task.max_files && Number(stats?.file_count || 0) >= task.max_files) {
    return json({ ok: false, error: "这个收集的文件数已达上限" }, 409);
  }
  if (task.max_total_bytes && Number(stats?.total_bytes || 0) + bytes.byteLength > task.max_total_bytes) {
    return json({ ok: false, error: "这个收集的总容量已达上限" }, 413);
  }
  let stored;
  try {
    stored = await storeBytes(env, {
      name, category: "collect", contentType: verdict.contentType,
      source: "collect", bytes, expiresAt: null,
      collectId: task.id, reservation: {
        tokenHash: task.token_hash, sessionHash: await sha256Hex(request.headers.get("x-collect-session") || ""),
      }, uploaderName: uploader, uploaderNote: note,
    });
  } catch (error) {
    const status = (error as { status?: number }).status || 500;
    return json({ ok: false, error: error instanceof Error ? error.message : "上传失败" }, status);
  }
  // 上传后即焚：首个成功文件落盘后原子认领销毁（同批后续文件凭
  // batch 哈希在窗口内继续）；并发另一批抢先认领时本文件回滚删除。
  let burned = Boolean(task.burned_at);
  if (task.burn_after_upload === 1 || burned) {
    const now = Date.now();
    let claimed = false;
    let accepted = false;
    let failed = false;
    try {
      if (!burned) {
        claimed = Boolean(await env.DB.prepare(
          `UPDATE collect_tasks SET burned_at = ?, burn_batch_hash = ?, token_enc = NULL, updated_at = ?
           WHERE id = ? AND token_hash = ? AND burned_at IS NULL AND burn_after_upload = 1
             AND enabled = 1 AND (expires_at IS NULL OR expires_at > ?) RETURNING id`,
        ).bind(now, batchHash, now, task.id, task.token_hash, now).first());
      }
      // 无批号时只有实际更新行的请求成功。续传在落盘后复核原链接和窗口。
      accepted = claimed || Boolean(batchHash && await env.DB.prepare(
        `SELECT id FROM collect_tasks WHERE id = ? AND token_hash = ? AND burn_batch_hash = ?
           AND burned_at >= ? AND enabled = 1 AND (expires_at IS NULL OR expires_at > ?)`,
      ).bind(task.id, task.token_hash, batchHash, now - BURN_BATCH_WINDOW_MS, now).first());
    } catch {
      failed = true;
    }
    if (!accepted) {
      try { await env.STORAGE.delete(stored.r2_key); } catch { return json({ ok: false, error: "文件回滚失败" }, 503); }
      await env.DB.prepare("DELETE FROM storage_files WHERE id = ?").bind(stored.id).run().catch(() => undefined);
      if (failed) return json({ ok: false, error: "无法确认收集状态" }, 503);
      return json({ ok: false, error: "这个收集链接已失效" }, 410);
    }
    burned = true;
    if (claimed) {
      await logOp(env.DB, {
        actor: uploader || "访客", module: "存储空间", action: "收集即焚",
        targetId: task.id, targetName: task.title,
        text: `文件收集「${task.title}」首次上传完成，链接已销毁（文件保留）`,
      });
    }
  }
  await logOp(env.DB, {
    actor: uploader || "访客", module: "存储空间", action: "收集上传",
    targetId: stored.id, targetName: name,
    text: `文件收集「${task.title}」收到 ${name}（${fmtSize(bytes.byteLength)}${uploader ? "，来自 " + uploader : ""}）`,
  });
  await notify(env, {
    type: "collect.upload",
    title: `文件收集「${task.title}」收到新文件`,
    body: `${name} · ${fmtSize(bytes.byteLength)}${uploader ? " · 上传者 " + uploader : ""}${note ? " · 备注：" + note : ""}${burned ? " · 链接已销毁" : ""}`,
    link: "/storage#collect-" + task.id,
  }, fetchImpl).catch(() => undefined);
  return json({ ok: true, file: { name, size: bytes.byteLength }, burned, burn_after_upload: task.burn_after_upload === 1 });
}
