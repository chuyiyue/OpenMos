// 密码管理器真实连接（1Password / Bitwarden）。
// 凭据统一使用 enc1: (AES-GCM, VAULT_KEY) 密封保存；列表接口不返回密钥，
// 详情接口全量返回明文供管理员直接复制；审计只记脱敏摘要，绝不含凭据原文。
//
// 出站纪律（复用 src/agenda/http.ts）：
//   - 仅允许 HTTPS 默认端口 443，无 userinfo
//   - 拒绝 IPv4/IPv6/十进制/十六进制 IP 字面量、localhost、.local/.internal、云元数据主机
//   - 手动跟随重定向并逐跳校验安全与同源（防凭据随重定向跨源泄露）
//   - 单次超时 30 秒、不重试（retry: false）、响应体流式封顶 16 MiB（大库同步）

import { agendaFetchSafe, assertSafeHttpsUrl, readBoundedBytes } from "./agenda/http";
import { AgendaError } from "./agenda/types";
import { decryptString, sealString, type ContentKey } from "./crypto";
import type { D1Database } from "./env";
import { prepare } from "./registry";
import { rowsOf } from "./util";

export const PM_PROVIDERS = ["1password", "bitwarden"] as const;
export type PmProvider = (typeof PM_PROVIDERS)[number];

export const PM_TIMEOUT_MS = 30_000;
const PM_MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const NAME_MAX = 60;
const URL_MAX = 500;
const CRED_MAX = 4096;
const NOTE_MAX = 300;

export class PasswordManagerError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface PasswordManagerRow {
  id: string;
  provider: string;
  name: string;
  base_url: string;
  credential_enc: string;
  note: string;
  enabled: number | string;
  status: string;
  last_check_at: number | string | null;
  last_check_ok: number | string;
  last_error: string;
  detail_json: string;
  created_at: number | string;
  updated_at: number | string;
}

export interface PublicPasswordManager {
  id: string;
  provider: PmProvider;
  name: string;
  base_url: string;
  host: string;
  note: string;
  enabled: boolean;
  status: "connected" | "disconnected" | "error";
  has_credential: boolean;
  last_check_at: number | null;
  last_check_ok: boolean;
  last_error: string;
  detail: Record<string, unknown>;
  created_at: number;
  updated_at: number;
}

export interface PasswordManagerDetail extends PublicPasswordManager {
  credential: string;
  client_id?: string;
  client_secret?: string;
}

export interface VerifyOutcome {
  ok: true;
  detail: Record<string, unknown>;
}

const COLUMNS =
  "id, provider, name, base_url, credential_enc, note, enabled, status, last_check_at, last_check_ok, last_error, detail_json, created_at, updated_at";

function newPmId(): string {
  return "pm_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
}

function asNum(value: number | string | null | undefined): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function parseDetail(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function hostOfUrl(raw: string): string {
  try {
    return new URL(raw).host;
  } catch {
    return "";
  }
}

export function pmPublic(row: PasswordManagerRow): PublicPasswordManager {
  const status = row.status === "connected" || row.status === "error" ? row.status : "disconnected";
  const provider: PmProvider = row.provider === "bitwarden" ? "bitwarden" : "1password";
  return {
    id: row.id,
    provider,
    name: row.name,
    base_url: row.base_url,
    host: hostOfUrl(row.base_url),
    note: row.note || "",
    enabled: asNum(row.enabled) === 1,
    status,
    has_credential: typeof row.credential_enc === "string" && row.credential_enc.startsWith("enc1:"),
    last_check_at: row.last_check_at == null ? null : asNum(row.last_check_at),
    last_check_ok: asNum(row.last_check_ok) === 1,
    last_error: row.last_error || "",
    detail: parseDetail(row.detail_json),
    created_at: asNum(row.created_at),
    updated_at: asNum(row.updated_at),
  };
}

export function isPmProvider(value: unknown): value is PmProvider {
  return value === "1password" || value === "bitwarden";
}

// 地址规范化与 SSRF 前置校验：仅允许 HTTPS 公网域名与默认端口 443，
// 拒绝内网、回环、IP 字面量、云元数据、userinfo、查询串与片段。
export function normalizePmBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new PasswordManagerError("请填写服务地址");
  if (trimmed.length > URL_MAX) throw new PasswordManagerError("服务地址太长了");
  if (/[?#]/.test(trimmed)) throw new PasswordManagerError("服务地址不要包含查询参数或锚点");
  if (!/^https:\/\//i.test(trimmed)) {
    throw new PasswordManagerError("仅支持 HTTPS 公网地址（请以 https:// 开头）");
  }
  let url: URL;
  try {
    url = assertSafeHttpsUrl(trimmed);
  } catch (error) {
    if (error instanceof AgendaError) {
      throw new PasswordManagerError("服务地址不安全或格式不正确：仅允许 HTTPS 公网域名，禁止内网、回环、IP 与元数据地址");
    }
    throw new PasswordManagerError("服务地址格式不正确");
  }
  if (!url.hostname.includes(".")) {
    throw new PasswordManagerError("请填写完整的公网域名");
  }
  const cleanPath = url.pathname.replace(/\/+$/, "");
  return url.origin + (cleanPath === "/" ? "" : cleanPath);
}

// 解析 Bitwarden Secrets Manager Access Token：
// 形状为 0.<client_id>.<client_secret>:<base64_encryption_key>
// 校验时只取 client_id 与 client_secret，绝不传输或记录 :<key> 加密密钥段。
export function parseBitwardenAccessToken(
  token: string,
): { clientId: string; clientSecret: string } | null {
  const match = /^0\.([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.([^:\s]+):([^\s]+)$/.exec(
    token.trim(),
  );
  if (!match || !match[1] || !match[2]) return null;
  return { clientId: match[1], clientSecret: match[2] };
}

export function bitwardenIdentityUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const host = url.hostname.toLowerCase();
  if (host === "api.bitwarden.com") return "https://identity.bitwarden.com/connect/token";
  if (host === "api.bitwarden.eu") return "https://identity.bitwarden.eu/connect/token";
  if (host.startsWith("identity.")) return url.origin + "/connect/token";
  return url.origin + "/identity/connect/token";
}

function humanHttpError(provider: PmProvider, status: number): string {
  const label = provider === "1password" ? "1Password" : "Bitwarden";
  if (status === 401) return `认证失败：${label} 凭据无效或已过期`;
  if (status === 403) return `权限不足：${label} 拒绝了该凭据`;
  if (status === 404) {
    return provider === "1password"
      ? "接口不存在：请确认填写的是 1Password Connect Server 地址"
      : "接口不存在：请确认 Bitwarden / Vaultwarden 服务地址";
  }
  if (status === 429) return `${label} 请求过于频繁，请稍后再试`;
  if (status >= 500) return `${label} 服务暂不可用（HTTP ${status}），请稍后重试`;
  return `${label} 返回异常状态（HTTP ${status}），请检查地址与凭据`;
}

async function safeCheckFetch(
  targetUrl: string,
  allowedOrigin: string,
  init: RequestInit,
  fetcher: typeof fetch,
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PM_TIMEOUT_MS);
  try {
    const { response } = await agendaFetchSafe(
      targetUrl,
      { ...init, signal: controller.signal },
      {
        fetchImpl: fetcher,
        retry: false,
        returnHttpErrors: true,
        validateTarget(hopUrl) {
          // 逐跳同源检查：不允许重定向把 Authorization / 凭据带去其他域名。
          if (hopUrl.origin !== allowedOrigin) {
            throw new PasswordManagerError("连接被拒绝：服务发生跨源重定向，已中止以保护凭据", 502);
          }
        },
      },
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { ok: false, status: response.status, data: null };
    }
    // Keep the abort signal active until the last byte, including on redirects.
    const raw = await readBoundedBytes(response, PM_MAX_RESPONSE_BYTES);
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
      return { ok: true, status: response.status, data: JSON.parse(text) };
    } catch {
      throw new PasswordManagerError("服务未返回有效 JSON，请确认接口地址", 502);
    }
  } catch (error) {
    if (error instanceof PasswordManagerError) throw error;
    if (controller.signal.aborted) {
      throw new PasswordManagerError("连接超时，请检查服务地址与网络后重试", 504);
    }
    if (error instanceof AgendaError) {
      if (error.code === "parse") throw new PasswordManagerError("响应超过 16 MiB，库过大无法同步", 502);
      if (error.code === "ssrf") {
        if (error.message.includes("重定向")) throw new PasswordManagerError("重定向次数过多，请检查地址", 502);
        throw new PasswordManagerError("仅允许 HTTPS 公网地址，禁止内网、回环、IP 与元数据地址", 400);
      }

      if (error.code === "rate_limited") {
        throw new PasswordManagerError("对方请求限流，请稍后再试", 429);
      }
      throw new PasswordManagerError("无法连接目标服务，请检查地址和网络后重试", 502);
    }
    throw new PasswordManagerError("无法连接目标服务，请检查地址和网络后重试", 502);
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyPasswordManagerConnection(
  provider: PmProvider,
  rawBaseUrl: string,
  credential: Credential,
  fetcher: typeof fetch = fetch,
): Promise<VerifyOutcome> {
  const baseUrl = normalizePmBaseUrl(rawBaseUrl);
  const secret = typeof credential === "string" ? credential.trim() : credential.clientSecret;
  if (!secret) throw new PasswordManagerError("请填写凭据 / 访问令牌");
  if (secret.length > CRED_MAX) throw new PasswordManagerError("凭据内容太长了");

  if (provider === "1password") {
    if (secret.startsWith("ops_")) {
      throw new PasswordManagerError(
        "检测到 1Password 服务账号令牌（ops_），它只能配合 op CLI 使用；直连校验请填写 1Password Connect Server 地址与 Connect 令牌",
        400,
      );
    }
    const target = `${baseUrl}/v1/vaults`;
    const origin = new URL(baseUrl).origin;
    const response = await safeCheckFetch(
      target,
      origin,
      {
        method: "GET",
        headers: {
          authorization: `Bearer ${secret}`,
          accept: "application/json",
        },
      },
      fetcher,
    );
    if (!response.ok) {
      throw new PasswordManagerError(humanHttpError("1password", response.status), 502);
    }
    const data = response.data;
    if (!Array.isArray(data)) {
      throw new PasswordManagerError("1Password 返回格式不符合预期（需要库列表），请确认 Connect Server 地址", 502);
    }
    return {
      ok: true,
      detail: { mode: "connect", vault_count: data.length },
    };
  }

  // Bitwarden：自动识别 Secrets Manager Access Token 与 Bearer / API 令牌。
  const sm = typeof credential === "string" ? parseBitwardenAccessToken(secret) : credential;
  if (sm) {
    const personal = sm.clientId.startsWith("user.");
    const org = sm.clientId.startsWith("organization.");
    const tokenUrl = bitwardenIdentityUrl(baseUrl);
    const tokenOrigin = new URL(tokenUrl).origin;
    const body = new URLSearchParams({
      grant_type: "client_credentials",
      scope: personal ? "api" : org ? "api.organization" : "api.secrets",
      ...(personal ? { deviceType: "14", deviceName: "OpenMos", deviceIdentifier: crypto.randomUUID() } : {}),
      client_id: sm.clientId,
      client_secret: sm.clientSecret,
    }).toString();
    const response = await safeCheckFetch(
      tokenUrl,
      tokenOrigin,
      {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body,
      },
      fetcher,
    );
    if (!response.ok) {
      if (response.status === 400 || response.status === 401) {
        throw new PasswordManagerError("认证失败：Bitwarden 客户端凭据无效或已撤销，请重新配置", 502);
      }
      throw new PasswordManagerError(humanHttpError("bitwarden", response.status), 502);
    }
    const data = response.data;
    if (!data || typeof data !== "object" || typeof (data as Record<string, unknown>).access_token !== "string") {
      throw new PasswordManagerError("Bitwarden 认证响应缺少令牌，请检查访问令牌权限", 502);
    }
    const access = (data as { access_token: string }).access_token.trim();
    if (!access) throw new PasswordManagerError("认证令牌为空，请重新配置", 502);
    const api = /^https:\/\/api\.bitwarden\.(com|eu)$/.test(baseUrl) || baseUrl.endsWith("/api")
      ? baseUrl : baseUrl + "/api";
    let path = personal ? "/sync" : "/public/collections";
    if (!org && !personal) {
      // Only a path component, never use token claims to select the origin.
      try {
        const part = access.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
        const id = JSON.parse(atob(part)).organization;
        if (typeof id !== "string" || !UUID.test(id)) throw Error();
        path = "/organizations/" + id + "/projects";
      } catch {
        throw new PasswordManagerError("无法识别机器账号的组织，请检查 Secrets Manager 配置", 502);
      }
    }
    const sync = await safeCheckFetch(api + path, new URL(api).origin, {
      method: "GET", headers: { authorization: "Bearer " + access, accept: "application/json" },
    }, fetcher);
    if (!sync.ok) {
      throw new PasswordManagerError(humanHttpError("bitwarden", sync.status), 502);
    }
    try {
      const result = sync.data as Record<string, unknown>;
      const items = personal ? result.ciphers ?? result.Ciphers : result.data ?? result.Data;
      if (!Array.isArray(items)) throw Error();
      return { ok: true, detail: {
        mode: personal ? "personal" : org ? "organization" : "secrets_manager",
        item_count: items.length, identity_host: hostOfUrl(tokenUrl),
      } };
    } catch {
      throw new PasswordManagerError("同步响应格式不正确，请检查服务地址", 502);
    }
  }

  // Bearer / API 令牌模式（Vaultwarden / Bitwarden 自托管 / 代理接口）。
  const profileUrl = `${baseUrl}/api/accounts/profile`;
  const origin = new URL(baseUrl).origin;
  const response = await safeCheckFetch(
    profileUrl,
    origin,
    {
      method: "GET",
      headers: {
        authorization: `Bearer ${secret}`,
        accept: "application/json",
      },
    },
    fetcher,
  );
  if (!response.ok) {
    throw new PasswordManagerError(humanHttpError("bitwarden", response.status), 502);
  }
  const data = response.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new PasswordManagerError("Bitwarden 返回格式不符合预期，请确认服务地址", 502);
  }
  return {
    ok: true,
    detail: { mode: "bearer" },
  };
}

// ---- 数据读写 ----------------------------------------------------------------

async function getRow(db: D1Database, id: string): Promise<PasswordManagerRow | null> {
  const result = await prepare(db, `SELECT ${COLUMNS} FROM password_managers WHERE id = ?`, [id]).all<PasswordManagerRow>();
  return rowsOf<PasswordManagerRow>(result)[0] ?? null;
}

export async function listPasswordManagers(db: D1Database): Promise<PublicPasswordManager[]> {
  const result = await prepare(db, `SELECT ${COLUMNS} FROM password_managers ORDER BY created_at ASC, id ASC`, []).all<PasswordManagerRow>();
  return rowsOf<PasswordManagerRow>(result).map(pmPublic);
}

// 供 MCP 工具只读查询使用：不含任何凭据或密文字段。
export async function listPasswordManagersForMcp(db: D1Database): Promise<Array<{
  id: string;
  provider: PmProvider;
  name: string;
  base_url: string;
  host: string;
  note: string;
  has_credential: boolean;
  status: string;
  enabled: boolean;
  last_check_at: number | null;
  last_check_ok: boolean;
  last_error: string;
  created_at: number;
  updated_at: number;
}>> {
  const items = await listPasswordManagers(db);
  return items.map((item) => ({
    id: item.id,
    provider: item.provider,
    name: item.name,
    base_url: item.base_url,
    host: item.host,
    note: item.note,
    has_credential: item.has_credential,
    status: item.status,
    enabled: item.enabled,
    last_check_at: item.last_check_at,
    last_check_ok: item.last_check_ok,
    last_error: item.last_error,
    created_at: item.created_at,
    updated_at: item.updated_at,
  }));
}

function readText(body: Record<string, unknown>, key: string, max: number, label: string, required: boolean): string {
  const raw = body[key];
  if (raw === undefined || raw === null) {
    if (required) throw new PasswordManagerError(`请填写${label}`);
    return "";
  }
  if (typeof raw !== "string") throw new PasswordManagerError(`${label}格式不正确`);
  const trimmed = raw.trim();
  if (required && !trimmed) throw new PasswordManagerError(`请填写${label}`);
  if (trimmed.length > max) throw new PasswordManagerError(`${label}太长了`);
  return trimmed;
}

async function requireSeal(key: ContentKey, plaintext: string): Promise<string> {
  if (key.state !== "on") {
    throw new PasswordManagerError("未配置加密密钥 VAULT_KEY，暂时无法保存凭据", 503);
  }
  const sealed = await sealString(key, plaintext);
  if (!sealed) throw new PasswordManagerError("凭据加密失败，请检查 VAULT_KEY 配置", 503);
  return sealed;
}

async function requireDecrypt(key: ContentKey, stored: string): Promise<string> {
  if (key.state !== "on") {
    throw new PasswordManagerError("未配置加密密钥 VAULT_KEY，无法读取凭据", 503);
  }
  const plain = await decryptString(key.raw, stored);
  if (plain === null) {
    throw new PasswordManagerError("无法解密已保存的凭据，请重新填写保存", 500);
  }
  return plain;
}

type Credential = string | { clientId: string; clientSecret: string };
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function readCredential(body: Record<string, unknown>, provider: PmProvider, required: boolean): Credential {
  if (provider === "bitwarden" && (body.client_id !== undefined || body.client_secret !== undefined)) {
    const clientId = readText(body, "client_id", 64, "客户端 ID", true);
    const clientSecret = readText(body, "client_secret", CRED_MAX, "客户端密钥", true);
    if (!UUID.test(clientId.replace(/^(user|organization)\./, ""))) {
      throw new PasswordManagerError("客户端 ID 格式不正确，请复制完整 ID");
    }
    return { clientId, clientSecret };
  }
  return readText(body, "credential", CRED_MAX, "凭据", required);
}

// enc1 uses base64, so | cannot occur in a legacy ciphertext.
async function sealCredential(key: ContentKey, value: Credential): Promise<string> {
  if (typeof value === "string") return requireSeal(key, value);
  return await requireSeal(key, value.clientId) + "|" + await requireSeal(key, value.clientSecret);
}

async function decryptCredential(key: ContentKey, stored: string): Promise<Credential> {
  if (!stored.includes("|")) return requireDecrypt(key, stored);
  const [id, secret] = stored.split("|");
  return { clientId: await requireDecrypt(key, id), clientSecret: await requireDecrypt(key, secret) };
}

export async function createPasswordManager(
  db: D1Database,
  key: ContentKey,
  body: Record<string, unknown>,
  now: number,
  fetcher: typeof fetch = fetch,
): Promise<PublicPasswordManager> {
  if (!isPmProvider(body.provider)) throw new PasswordManagerError("请选择 1Password 或 Bitwarden");
  const provider = body.provider;
  const name = readText(body, "name", NAME_MAX, "名称", true);
  const baseUrl = normalizePmBaseUrl(readText(body, "base_url", URL_MAX, "服务地址", true));
  const credential = readCredential(body, provider, true);
  const note = readText(body, "note", NOTE_MAX, "备注", false);

  // 保存前先当场发起真实请求校验；失败不落库。
  const verified = await verifyPasswordManagerConnection(provider, baseUrl, credential, fetcher);
  const credentialEnc = await sealCredential(key, credential);
  const id = newPmId();
  await prepare(
    db,
    `INSERT INTO password_managers
      (id, provider, name, base_url, credential_enc, note, enabled, status, last_check_at, last_check_ok, last_error, detail_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, 'connected', ?, 1, '', ?, ?, ?)`,
    [id, provider, name, baseUrl, credentialEnc, note, now, JSON.stringify(verified.detail), now, now],
  ).run();
  const created = await getRow(db, id);
  if (!created) throw new PasswordManagerError("保存失败，请重试", 500);
  return pmPublic(created);
}

export async function updatePasswordManager(
  db: D1Database,
  key: ContentKey,
  id: string,
  body: Record<string, unknown>,
  now: number,
  fetcher: typeof fetch = fetch,
): Promise<PublicPasswordManager> {
  const current = await getRow(db, id);
  if (!current) throw new PasswordManagerError("未找到该密码管理器连接", 404);
  const provider: PmProvider = current.provider === "bitwarden" ? "bitwarden" : "1password";
  const name = body.name !== undefined ? readText(body, "name", NAME_MAX, "名称", true) : current.name;
  const note = body.note !== undefined ? readText(body, "note", NOTE_MAX, "备注", false) : current.note;
  const baseUrl =
    body.base_url !== undefined
      ? normalizePmBaseUrl(readText(body, "base_url", URL_MAX, "服务地址", true))
      : current.base_url;
  const rawCred = readCredential(body, provider, false);
  const urlChanged = baseUrl !== current.base_url;
  const credChanged = !!rawCred;
  if (urlChanged && !credChanged) throw new PasswordManagerError("修改服务地址时请重新填写凭据", 400);

  let credentialEnc = current.credential_enc;
  let status = current.status;
  let enabled = asNum(current.enabled);
  let lastCheckAt = current.last_check_at == null ? null : asNum(current.last_check_at);
  let lastCheckOk = asNum(current.last_check_ok);
  let lastError = current.last_error;
  let detailJson = current.detail_json;

  if (urlChanged || credChanged || body.verify === true) {
    const plainCred = credChanged ? rawCred : await decryptCredential(key, current.credential_enc);
    const verified = await verifyPasswordManagerConnection(provider, baseUrl, plainCred, fetcher);
    if (credChanged) credentialEnc = await sealCredential(key, plainCred);
    status = "connected";
    enabled = 1;
    lastCheckAt = now;
    lastCheckOk = 1;
    lastError = "";
    detailJson = JSON.stringify(verified.detail);
  }

  await prepare(
    db,
    `UPDATE password_managers
     SET name=?, base_url=?, credential_enc=?, note=?, enabled=?, status=?, last_check_at=?, last_check_ok=?, last_error=?, detail_json=?, updated_at=?
     WHERE id=?`,
    [name, baseUrl, credentialEnc, note, enabled, status, lastCheckAt, lastCheckOk, lastError, detailJson, now, id],
  ).run();
  const updated = await getRow(db, id);
  if (!updated) throw new PasswordManagerError("保存失败，请重试", 500);
  return pmPublic(updated);
}

export async function revealPasswordManagerDetail(
  db: D1Database,
  key: ContentKey,
  id: string,
): Promise<PasswordManagerDetail> {
  const row = await getRow(db, id);
  if (!row) throw new PasswordManagerError("未找到该密码管理器连接", 404);
  const credential = await decryptCredential(key, row.credential_enc);
  if (typeof credential === "string") return { ...pmPublic(row), credential };
  return { ...pmPublic(row), credential: "", client_id: credential.clientId, client_secret: credential.clientSecret };
}

export async function checkPasswordManager(
  db: D1Database,
  key: ContentKey,
  id: string,
  now: number,
  fetcher: typeof fetch = fetch,
): Promise<{ item: PublicPasswordManager; ok: boolean; error?: string }> {
  const row = await getRow(db, id);
  if (!row) throw new PasswordManagerError("未找到该密码管理器连接", 404);
  const provider: PmProvider = row.provider === "bitwarden" ? "bitwarden" : "1password";
  let credential: Credential;
  try {
    credential = await decryptCredential(key, row.credential_enc);
  } catch (error) {
    const message = error instanceof PasswordManagerError ? error.message : "凭据无法读取，请重新配置";
    await prepare(
      db,
      `UPDATE password_managers SET status='error', last_check_at=?, last_check_ok=0, last_error=?, updated_at=? WHERE id=?`,
      [now, message, now, id],
    ).run();
    const updated = await getRow(db, id);
    return { item: pmPublic(updated!), ok: false, error: message };
  }
  try {
    const verified = await verifyPasswordManagerConnection(provider, row.base_url, credential, fetcher);
    await prepare(
      db,
      `UPDATE password_managers SET enabled=1, status='connected', last_check_at=?, last_check_ok=1, last_error='', detail_json=?, updated_at=? WHERE id=?`,
      [now, JSON.stringify(verified.detail), now, id],
    ).run();
    const updated = await getRow(db, id);
    return { item: pmPublic(updated!), ok: true };
  } catch (error) {
    const message = error instanceof PasswordManagerError ? error.message : "连接校验失败";
    await prepare(
      db,
      `UPDATE password_managers SET status='error', last_check_at=?, last_check_ok=0, last_error=?, updated_at=? WHERE id=?`,
      [now, message, now, id],
    ).run();
    const updated = await getRow(db, id);
    return { item: pmPublic(updated!), ok: false, error: message };
  }
}

export async function disconnectPasswordManager(
  db: D1Database,
  id: string,
  now: number,
): Promise<PublicPasswordManager> {
  const row = await getRow(db, id);
  if (!row) throw new PasswordManagerError("未找到该密码管理器连接", 404);
  await prepare(
    db,
    `UPDATE password_managers SET enabled=0, status='disconnected', last_error='', updated_at=? WHERE id=?`,
    [now, id],
  ).run();
  const updated = await getRow(db, id);
  return pmPublic(updated!);
}

export async function deletePasswordManager(db: D1Database, id: string): Promise<PublicPasswordManager> {
  const row = await getRow(db, id);
  if (!row) throw new PasswordManagerError("未找到该密码管理器连接", 404);
  await prepare(db, `DELETE FROM password_managers WHERE id=?`, [id]).run();
  return pmPublic(row);
}
