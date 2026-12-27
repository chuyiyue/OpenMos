// MCP OAuth 授权服务器（标准流程，Roye 2026-12-27 新令重建）。
//
// 旧 oauth_* 表与非标准实现已于 0095 删除；这里是按现行标准重写的：
//   - RFC 9728 Protected Resource Metadata（/.well-known/oauth-protected-resource）
//   - RFC 8414 Authorization Server Metadata（/.well-known/oauth-authorization-server）
//   - RFC 7591 动态客户端注册（POST /oauth/register）
//   - RFC 6749 authorization_code + RFC 7636 PKCE S256（强制，不收 plain）
//   - RFC 8707 resource 指示（绑定到 <origin>/mcp）
//   - RFC 9207 iss 响应参数、RFC 7009 吊销、刷新令牌轮换 + 重放整族吊销
//   - MCP Authorization 规范的 401 WWW-Authenticate resource_metadata 挑战
//
// 授权落点是 Agent：管理员在授权页二选一——新建一个 Agent 连接（可命名，
// 默认权限全关，与面板新建一致），或绑定已有 Agent 并沿用其现有权限。
// OAuth 访问令牌在 /mcp 上与既有 Agent Bearer 令牌并存，权限每次调用都
// 读 Agent 当前设置，停用/删除 Agent 立即断开 OAuth 连接。
//
// 安全口径：redirect_uri 与注册值精确匹配才重定向（不匹配只回错误页，
// 绝不跳）；授权码一次性、5 分钟、只存哈希；令牌/客户端密钥只存哈希；
// 审计脱敏（不记码/令牌/密钥/state/verifier，IP 只存哈希）；注册、授权、
// 换令牌、吊销都有限速。scope 只有一个 mcp：客户端请求其它 scope 时
// 授予仍只有 mcp 并在响应里明示，不放大权限。

import { bytesToBase64Url, secretsEqual, sha256Hex } from "./auth";
import { consumeRateLimitWindow, rateLimitRetryAfterSeconds } from "./accounts";
import type { D1Database, Env } from "./env";
import { clientAddress, rejectsSensitiveWrite, json, readLimitedBytes } from "./http";
import { isValidCodeChallenge, isValidCodeVerifier, pkceChallengeFor } from "./oauth-util";
import { logOp } from "./oplog";
import { parsePermissions } from "./permissions";
import type { AgentPermissions } from "./permissions";
import { createAgent, listAgents, prepare } from "./registry";
import { requireAdminUser } from "./session";
import type { ActiveUser } from "./session";
import { newIdHex, rowsOf } from "./util";

export const MCP_OAUTH_SCOPE = "mcp";
const CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TTL_SECONDS = 60 * 60;
const REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const ACCESS_PREFIX = "hvm_oat_";
const REFRESH_PREFIX = "hvm_ort_";
const CODE_PREFIX = "hvm_oac_";

const TOKEN_AUTH_METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;

interface ClientRow {
  client_id: string;
  client_secret_hash: string | null;
  client_name: string;
  redirect_uris_json: string;
  grant_types_json: string;
  response_types_json: string;
  token_endpoint_auth_method: string;
  scope: string;
  created_at: number;
  last_used_at: number | null;
}

function originOf(request: Request): string {
  return new URL(request.url).origin;
}

export function mcpResource(request: Request): string {
  return originOf(request) + "/mcp";
}

// RFC 6750 + MCP 规范：未授权挑战必须带 resource_metadata，让客户端
// 能发现授权服务器。invalid_token 时附 error。
export function wwwAuthenticateChallenge(request: Request, invalidToken = false): string {
  const metadata = originOf(request) + "/.well-known/oauth-protected-resource";
  let value = `Bearer resource_metadata="${metadata}", scope="${MCP_OAUTH_SCOPE}"`;
  if (invalidToken) value += `, error="invalid_token", error_description="The access token is invalid or expired"`;
  return value;
}

export function isOAuthAccessToken(token: string): boolean {
  return token.startsWith(ACCESS_PREFIX);
}

function randomSecret(prefix: string): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return prefix + bytesToBase64Url(bytes);
}

function hasControl(value: string): boolean {
  return /[\u0000-\u001f\u007f]/.test(value);
}

function sanitizeName(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

async function ipHash(request: Request): Promise<string | null> {
  const ip = clientAddress(request);
  return ip ? sha256Hex(ip) : null;
}

// 固定窗口限速（复用 rate_limits 表）。key 只含哈希，不落明文 IP。
async function rateLimited(
  db: D1Database,
  request: Request,
  bucket: string,
  extra: string,
  limit: number,
  windowMs: number,
  now: number,
): Promise<boolean> {
  const ip = clientAddress(request) ?? "unknown";
  const key = `oauth:${bucket}:${await sha256Hex(ip + "|" + extra)}`;
  try {
    const count = await consumeRateLimitWindow(db, key, now, windowMs);
    return count > limit;
  } catch {
    // 限速表不可用时不放行无限制流量之外的业务：注册/换令牌本身还要
    // 过数据库，表缺失时后续查询同样失败，这里不额外拦截。
    return false;
  }
}

function tooManyRequests(windowMs: number, now: number): Response {
  return oauthError("temporarily_unavailable", "请求过于频繁，请稍后再试", 429, {
    "retry-after": String(rateLimitRetryAfterSeconds(now, windowMs)),
  });
}

async function audit(
  db: D1Database,
  request: Request,
  event: string,
  clientId: string | null,
  agentId: string | null,
  detail = "",
): Promise<void> {
  try {
    await prepare(
      db,
      "INSERT INTO mcp_oauth_audit (id, event, client_id, agent_id, detail, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [newIdHex("oau_"), event, clientId, agentId, detail.slice(0, 200), await ipHash(request), Date.now()],
    ).run();
  } catch {
    // 审计旁路写入：失败不连累授权本身（与 logOp 同口径）。
  }
}

function oauthError(error: string, description: string, status = 400, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("access-control-allow-origin", "*");
  return json({ error, error_description: description }, status, headers);
}

function corsJson(body: unknown, status = 200, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("access-control-allow-origin", "*");
  return json(body, status, headers);
}

// ---- 元数据（RFC 9728 / RFC 8414） -----------------------------------------

export function protectedResourceMetadata(request: Request): Record<string, unknown> {
  const origin = originOf(request);
  return {
    resource: origin + "/mcp",
    authorization_servers: [origin],
    scopes_supported: [MCP_OAUTH_SCOPE],
    bearer_methods_supported: ["header"],
    resource_name: "OpenMos MCP",
  };
}

export function authorizationServerMetadata(request: Request): Record<string, unknown> {
  const origin = originOf(request);
  return {
    issuer: origin,
    authorization_endpoint: origin + "/oauth/authorize",
    token_endpoint: origin + "/oauth/token",
    registration_endpoint: origin + "/oauth/register",
    revocation_endpoint: origin + "/oauth/revoke",
    scopes_supported: [MCP_OAUTH_SCOPE],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: [...TOKEN_AUTH_METHODS],
    revocation_endpoint_auth_methods_supported: [...TOKEN_AUTH_METHODS],
    authorization_response_iss_parameter_supported: true,
  };
}

function metadataResponse(request: Request, body: Record<string, unknown>): Response {
  if (request.method.toUpperCase() === "OPTIONS") return corsPreflight("GET, HEAD, OPTIONS");
  if (request.method.toUpperCase() !== "GET" && request.method.toUpperCase() !== "HEAD") {
    return oauthError("invalid_request", "方法不允许", 405, { allow: "GET, HEAD, OPTIONS" });
  }
  const response = corsJson(body, 200, { "cache-control": "public, max-age=3600" });
  if (request.method.toUpperCase() === "HEAD") {
    return new Response(null, { status: 200, headers: response.headers });
  }
  return response;
}

export function corsPreflight(methods: string): Response {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": methods,
      "access-control-allow-headers": "authorization, content-type, mcp-protocol-version, mcp-session-id",
      "access-control-expose-headers": "www-authenticate, mcp-session-id",
      "access-control-max-age": "86400",
      "cache-control": "no-store",
    },
  });
}

// ---- redirect_uri 校验 ------------------------------------------------------
// https 任意主机；http 只许回环（RFC 8252）；原生应用的私有 scheme
// （如 vscode://、cursor://）放行，危险 scheme 拒绝。带 fragment、
// 带 userinfo 的一律拒绝。精确匹配在授权时另行校验，这里只管形状。
const BLOCKED_SCHEMES = new Set(["javascript", "data", "file", "blob", "vbscript", "about", "ws", "wss", "ftp"]);

export function isValidRedirectUri(value: string): boolean {
  if (!value || value.length > 2048 || hasControl(value) || value.includes(" ")) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash) return false;
  if (url.username || url.password) return false;
  const scheme = url.protocol.slice(0, -1).toLowerCase();
  if (BLOCKED_SCHEMES.has(scheme)) return false;
  if (scheme === "https") return url.hostname.length > 0;
  if (scheme === "http") {
    const host = url.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  }
  // 私有 scheme：必须有主机或路径落点，且 scheme 形状合法。
  if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) return false;
  return url.hostname.length > 0 || url.pathname.length > 1;
}

// RFC 8707 resource：只认本站 origin 与 origin/mcp，规范化为后者。
export function normalizeResource(value: string, origin: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (trimmed === origin || trimmed === origin + "/mcp") return origin + "/mcp";
  return null;
}

function validScopeTokens(value: string): boolean {
  if (!value) return true;
  return value.split(" ").every((token) => token.length > 0 && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(token));
}

async function getClient(db: D1Database, clientId: string): Promise<ClientRow | null> {
  return prepare(db, "SELECT * FROM mcp_oauth_clients WHERE client_id = ?", [clientId]).first<ClientRow>();
}

function clientRedirectUris(client: ClientRow): string[] {
  try {
    const parsed = JSON.parse(client.redirect_uris_json) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

// ---- 动态注册（RFC 7591） --------------------------------------------------

// 机会式清理，防动态注册与令牌表无限长：过期授权码、过期一周以上的
// 令牌、注册满 30 天从未用过的客户端。失败静默，不连累本次请求。
async function pruneOAuthTables(db: D1Database, now: number): Promise<void> {
  try {
    await db.batch([
      prepare(db, "DELETE FROM mcp_oauth_codes WHERE expires_at <= ?", [now]),
      prepare(db, "DELETE FROM mcp_oauth_tokens WHERE expires_at <= ?", [now - 7 * 24 * 60 * 60 * 1000]),
      prepare(
        db,
        "DELETE FROM mcp_oauth_clients WHERE last_used_at IS NULL AND created_at <= ?",
        [now - 30 * 24 * 60 * 60 * 1000],
      ),
    ]);
  } catch {
    // 清理是旁路维护，失败等下一次。
  }
}

async function handleRegister(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() === "OPTIONS") return corsPreflight("POST, OPTIONS");
  if (request.method.toUpperCase() !== "POST") {
    return oauthError("invalid_request", "方法不允许", 405, { allow: "POST, OPTIONS" });
  }
  const now = Date.now();
  if (await rateLimited(env.DB, request, "register", "", 30, 60 * 60 * 1000, now)) {
    return tooManyRequests(60 * 60 * 1000, now);
  }
  const bytes = await readLimitedBytes(request, MAX_BODY_BYTES);
  if (bytes === null) return oauthError("invalid_client_metadata", "请求体过大");
  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
    body = parsed as Record<string, unknown>;
  } catch {
    return oauthError("invalid_client_metadata", "请求体不是 JSON 对象");
  }

  const redirectUris = body.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > 10 ||
      !redirectUris.every((uri) => typeof uri === "string" && isValidRedirectUri(uri))) {
    return oauthError("invalid_redirect_uri", "redirect_uris 须为 1 至 10 个合法回调地址（https、回环 http 或应用 scheme，无 fragment）");
  }
  const uniqueRedirects = [...new Set(redirectUris as string[])];

  const grantTypes = body.grant_types === undefined ? ["authorization_code", "refresh_token"] : body.grant_types;
  if (!Array.isArray(grantTypes) || grantTypes.length === 0 ||
      !grantTypes.every((grant) => grant === "authorization_code" || grant === "refresh_token") ||
      !grantTypes.includes("authorization_code")) {
    return oauthError("invalid_client_metadata", "grant_types 只支持 authorization_code 与 refresh_token，且须含前者");
  }
  const responseTypes = body.response_types === undefined ? ["code"] : body.response_types;
  if (!Array.isArray(responseTypes) || !responseTypes.every((type) => type === "code") ||
      !responseTypes.includes("code")) {
    return oauthError("invalid_client_metadata", "response_types 只支持 code");
  }
  const authMethod = body.token_endpoint_auth_method === undefined ? "none" : body.token_endpoint_auth_method;
  if (typeof authMethod !== "string" || !(TOKEN_AUTH_METHODS as readonly string[]).includes(authMethod)) {
    return oauthError("invalid_client_metadata", "token_endpoint_auth_method 只支持 none、client_secret_post、client_secret_basic");
  }
  if (body.scope !== undefined && (typeof body.scope !== "string" || !validScopeTokens(body.scope))) {
    return oauthError("invalid_client_metadata", "scope 格式不正确");
  }
  const clientName = sanitizeName(body.client_name, 128);

  const clientId = "mcp_client_" + bytesToBase64Url(crypto.getRandomValues(new Uint8Array(18)));
  const confidential = authMethod !== "none";
  const clientSecret = confidential ? randomSecret("mcp_secret_") : null;
  try {
    await prepare(
      env.DB,
      "INSERT INTO mcp_oauth_clients (client_id, client_secret_hash, client_name, redirect_uris_json, grant_types_json, response_types_json, token_endpoint_auth_method, scope, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
      [
        clientId,
        clientSecret ? await sha256Hex(clientSecret) : null,
        clientName,
        JSON.stringify(uniqueRedirects),
        JSON.stringify(grantTypes),
        JSON.stringify(responseTypes),
        authMethod,
        MCP_OAUTH_SCOPE,
        now,
      ],
    ).run();
  } catch {
    return oauthError("temporarily_unavailable", "注册失败，请稍后再试", 503);
  }
  await pruneOAuthTables(env.DB, now);
  await audit(env.DB, request, "client_register", clientId, null, clientName);
  const responseBody: Record<string, unknown> = {
    client_id: clientId,
    client_id_issued_at: Math.floor(now / 1000),
    client_name: clientName,
    redirect_uris: uniqueRedirects,
    grant_types: grantTypes,
    response_types: responseTypes,
    token_endpoint_auth_method: authMethod,
    scope: MCP_OAUTH_SCOPE,
  };
  if (clientSecret) {
    responseBody.client_secret = clientSecret;
    responseBody.client_secret_expires_at = 0;
  }
  return corsJson(responseBody, 201);
}

// ---- 授权端点 ---------------------------------------------------------------

interface AuthorizeParams {
  client: ClientRow;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  resource: string;
  prompt: string | null;
  requestedScope: string;
}

type AuthorizeValidation =
  | { ok: true; params: AuthorizeParams }
  | { ok: false; stage: "page"; status: number; message: string }
  | { ok: false; stage: "redirect"; redirectUri: string; state: string | null; error: string; description: string };

// 校验顺序是安全边界：client 与 redirect_uri 先验，未通过只回错误页、
// 绝不重定向到未验证地址；其余参数错误才带 error/state/iss 跳回
// 已验证的 redirect_uri（RFC 6749 4.1.2.1）。
async function validateAuthorize(
  db: D1Database,
  request: Request,
  query: URLSearchParams,
): Promise<AuthorizeValidation> {
  const clientId = query.get("client_id") ?? "";
  if (!clientId) return { ok: false, stage: "page", status: 400, message: "缺少 client_id" };
  const client = await getClient(db, clientId);
  if (!client) return { ok: false, stage: "page", status: 400, message: "客户端未注册" };

  const registered = clientRedirectUris(client);
  const requestedRedirect = query.get("redirect_uri");
  let redirectUri: string;
  if (requestedRedirect === null) {
    return { ok: false, stage: "page", status: 400, message: "缺少 redirect_uri" };
  } else if (!registered.includes(requestedRedirect)) {
    return { ok: false, stage: "page", status: 400, message: "redirect_uri 与注册值不匹配" };
  } else {
    redirectUri = requestedRedirect;
  }

  const rawState = query.get("state");
  const state = rawState && rawState.length <= 1024 && !hasControl(rawState) ? rawState : null;
  const fail = (error: string, description: string): AuthorizeValidation => ({
    ok: false, stage: "redirect", redirectUri, state, error, description,
  });

  if (query.get("response_type") !== "code") {
    return fail("unsupported_response_type", "只支持 response_type=code");
  }
  const challenge = query.get("code_challenge") ?? "";
  const method = query.get("code_challenge_method") ?? "";
  if (!challenge || method !== "S256" || !isValidCodeChallenge(challenge)) {
    return fail("invalid_request", "必须使用 PKCE S256（code_challenge + code_challenge_method=S256）");
  }
  const scope = query.get("scope") ?? "";
  if (!validScopeTokens(scope)) return fail("invalid_scope", "scope 格式不正确");
  // 授予的 scope 恒为 mcp（唯一 scope）；请求了别的 scope 不放大，
  // 令牌响应里明示实际授予值。
  const resourceParam = query.get("resource");
  const resource = resourceParam === null
    ? mcpResource(request)
    : normalizeResource(resourceParam, originOf(request));
  if (!resource) return fail("invalid_target", "resource 不是本站 MCP 端点");

  return {
    ok: true,
    params: {
      client,
      redirectUri,
      state,
      codeChallenge: challenge,
      resource,
      prompt: query.get("prompt"),
      requestedScope: scope,
    },
  };
}

function redirectWithParams(redirectUri: string, params: Record<string, string | null>): Response {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) url.searchParams.set(key, value);
  }
  return new Response(null, {
    status: 302,
    headers: { location: url.toString(), "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

function authorizeErrorRedirect(request: Request, failure: Extract<AuthorizeValidation, { stage: "redirect" }>): Response {
  return redirectWithParams(failure.redirectUri, {
    error: failure.error,
    error_description: failure.description,
    state: failure.state,
    iss: originOf(request),
  });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// 授权页 CSP：只许本站样式/字体/图片与带 nonce 的内联样式脚本；
// form-action 精确放行已验证的回调 origin/scheme，否则浏览器会拦下
// 授权完成后的 302 跳回客户端。
function consentHeaders(nonce: string, redirectUri: string): Headers {
  let formAction = "'self'";
  try {
    const target = new URL(redirectUri);
    formAction += " " + (target.protocol === "http:" || target.protocol === "https:" ? target.origin : target.protocol);
  } catch {
    // redirectUri 已验证，这里只是防御。
  }
  return new Headers({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "content-security-policy":
      `default-src 'none'; style-src 'self' 'nonce-${nonce}'; script-src 'self' 'nonce-${nonce}'; ` +
      `img-src 'self'; font-src 'self'; form-action ${formAction}; base-uri 'none'; frame-ancestors 'none'`,
  });
}

function pageShell(title: string, nonce: string, body: string, extraStyle = "", extraScript = ""): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex, nofollow" />
    <title>${escapeHtml(title)} · OpenMos</title>
    <script src="/theme-boot.js"></script>
    <link rel="stylesheet" href="/style.css" />
    <link rel="icon" href="/logo.svg" type="image/svg+xml" />
    <style nonce="${nonce}">
      .oauth-card { width: min(520px, 100%); }
      .oauth-sub { margin: 0; color: var(--text-2); font-size: var(--fs-sm); line-height: 1.6; }
      .oauth-client { margin-top: 18px; padding: 14px 16px; background: var(--surface); border: 1px solid var(--panel-border); border-radius: var(--r-lg, 14px); display: grid; gap: 6px; }
      .oauth-client-name { font-weight: 600; overflow-wrap: anywhere; }
      .oauth-client-meta { color: var(--text-2); font-size: var(--fs-xs); line-height: 1.6; overflow-wrap: anywhere; }
      .oauth-client-meta code { font-size: inherit; }
      .oauth-choice { display: grid; gap: 10px; margin-top: 18px; }
      .oauth-option { border: 1px solid var(--panel-border); border-radius: var(--r-lg, 14px); padding: 14px 16px; display: grid; gap: 10px; cursor: pointer; }
      .oauth-option.is-selected { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
      .oauth-option.is-disabled { opacity: .55; cursor: not-allowed; }
      .oauth-option-head { display: flex; align-items: center; gap: 8px; font-weight: 600; }
      .oauth-option-note { color: var(--text-2); font-size: var(--fs-xs); line-height: 1.6; }
      .oauth-option input[type="text"], .oauth-option select { width: 100%; }
      .oauth-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 20px; }
      .oauth-actions button { width: 100%; }
      ${extraStyle}
    </style>
  </head>
  <body class="auth-body">
    <main class="auth-card oauth-card">
      <span class="brand">
        <span class="mark" aria-hidden="true"><img src="/logo.svg" alt="" /></span>
        <span class="brand-name">OpenMos</span>
      </span>
      ${body}
    </main>
    ${extraScript ? `<script nonce="${nonce}">${extraScript}</script>` : ""}
  </body>
</html>`;
}

function errorPage(status: number, message: string): Response {
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const body = `
      <h1 class="auth-title">无法授权</h1>
      <p class="callout danger" role="alert">${escapeHtml(message)}</p>
      <p class="oauth-sub">请回到客户端重试，或检查客户端的 MCP 连接配置</p>`;
  const headers = consentHeaders(nonce, "/");
  return new Response(pageShell("无法授权", nonce, body), { status, headers });
}

async function consentKey(admin: ActiveUser, params: AuthorizeParams, nonce: string): Promise<string> {
  return "consent:" + await sha256Hex(JSON.stringify([admin.session_id, params.client.client_id,
    params.redirectUri, params.codeChallenge, params.state, params.resource, params.requestedScope, params.prompt, MCP_OAUTH_SCOPE, "code", "S256", nonce]));
}

interface ConsentView {
  error?: string;
  mode?: "new" | "existing";
  newName?: string;
  agentId?: string;
}

async function renderConsent(
  request: Request,
  env: Env,
  admin: ActiveUser,
  params: AuthorizeParams,
  view: ConsentView = {},
): Promise<Response> {
  const agents = (await listAgents(env.DB)).filter((agent) => agent.status === "active");
  const mode = view.mode ?? "new";
  const clientName = sanitizeName(params.client.client_name, 128) || "未命名客户端";
  const suggestedName = view.newName ?? (sanitizeName(params.client.client_name, 64) || "MCP 客户端");
  const nonce = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16)));
  const csrf = randomSecret("consent_");
  await prepare(env.DB, "INSERT INTO rate_limits (token_hash, window_start, count) VALUES (?, ?, 1)",
    [await consentKey(admin, params, csrf), Date.now()]).run();
  const hidden: Array<[string, string]> = [
    ["client_id", params.client.client_id],
    ["redirect_uri", params.redirectUri],
    ["response_type", "code"],
    ["code_challenge", params.codeChallenge],
    ["code_challenge_method", "S256"],
    ["scope", params.requestedScope],
    ["resource", params.resource],
    ["csrf", csrf],
  ];
  if (params.prompt !== null) hidden.push(["prompt", params.prompt]);
  if (params.state !== null) hidden.push(["state", params.state]);
  const hiddenHtml = hidden
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}" />`)
    .join("\n        ");
  const agentOptions = agents
    .map((agent) => {
      const selected = view.agentId === agent.id ? " selected" : "";
      return `<option value="${escapeHtml(agent.id)}"${selected}>${escapeHtml(agent.name)}</option>`;
    })
    .join("\n              ");
  const existingDisabled = agents.length === 0;
  const body = `
      <h1 class="auth-title">授权连接</h1>
      <p class="oauth-sub">以下客户端请求连接 OpenMos MCP，授权后它将以所选 Agent 的身份与权限访问</p>
      ${view.error ? `<p class="callout danger" role="alert">${escapeHtml(view.error)}</p>` : ""}
      <div class="oauth-client">
        <span class="oauth-client-name">未验证客户端 ${escapeHtml(clientName)}</span><p>回调目标 ${escapeHtml(new URL(params.redirectUri).host || params.redirectUri)}</p>
        <span class="oauth-client-meta">回调地址 <code>${escapeHtml(params.redirectUri)}</code></span>
        <span class="oauth-client-meta">请求权限 访问 MCP（scope: ${MCP_OAUTH_SCOPE}）</span>
      </div>
      <form method="post" action="/oauth/authorize/decision">
        ${hiddenHtml}
        <div class="oauth-choice" role="radiogroup" aria-label="连接方式">
          <label class="oauth-option${mode === "new" ? " is-selected" : ""}" data-option="new">
            <span class="oauth-option-head">
              <input type="radio" name="mode" value="new"${mode === "new" ? " checked" : ""} />
              创建新的 Agent 连接
            </span>
            <input type="text" name="new_agent_name" value="${escapeHtml(suggestedName)}" maxlength="64" aria-label="新 Agent 名字" autocomplete="off" />
            <span class="oauth-option-note">新 Agent 默认不开放写入与敏感域，授权后到 Agents 页按需开启</span>
          </label>
          <label class="oauth-option${mode === "existing" ? " is-selected" : ""}${existingDisabled ? " is-disabled" : ""}" data-option="existing">
            <span class="oauth-option-head">
              <input type="radio" name="mode" value="existing"${mode === "existing" ? " checked" : ""}${existingDisabled ? " disabled" : ""} />
              绑定到已有 Agent
            </span>
            ${existingDisabled
              ? `<span class="oauth-option-note">暂无可用的 Agent</span>`
              : `<select name="agent_id" aria-label="已有 Agent">
              ${agentOptions}
            </select>
            <span class="oauth-option-note">沿用该 Agent 的现有权限，之后在面板调整会立即生效</span>`}
          </label>
        </div>
        <div class="oauth-actions">
          <button type="submit" name="decision" value="deny" class="secondary">拒绝</button>
          <button type="submit" name="decision" value="approve">授权</button>
        </div>
      </form>`;
  const script = `
    (function () {
      var options = document.querySelectorAll("[data-option]");
      function sync() {
        options.forEach(function (option) {
          var radio = option.querySelector('input[type="radio"]');
          var selected = radio && radio.checked;
          option.classList.toggle("is-selected", !!selected);
          option.querySelectorAll('input[type="text"], select').forEach(function (field) {
            field.disabled = !selected;
          });
        });
      }
      options.forEach(function (option) {
        option.addEventListener("change", sync);
        option.addEventListener("click", function () {
          var radio = option.querySelector('input[type="radio"]');
          if (radio && !radio.disabled && !radio.checked) { radio.checked = true; sync(); }
        });
      });
      sync();
    })();`;
  void request;
  return new Response(pageShell("授权连接", nonce, body, "", script), {
    status: view.error ? 409 : 200,
    headers: consentHeaders(nonce, params.redirectUri),
  });
}

async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return oauthError("invalid_request", "方法不允许", 405, { allow: "GET" });
  }
  const now = Date.now();
  if (await rateLimited(env.DB, request, "authorize", "", 120, 10 * 60 * 1000, now)) {
    return tooManyRequests(10 * 60 * 1000, now);
  }
  const url = new URL(request.url);
  const validation = await validateAuthorize(env.DB, request, url.searchParams);
  if (!validation.ok) {
    if (validation.stage === "page") return errorPage(validation.status, validation.message);
    return authorizeErrorRedirect(request, validation);
  }
  const { params } = validation;
  // 顶层导航来自客户端站点，跨站检查必须放行；会话 cookie SameSite=Lax
  // 在顶层 GET 携带，未登录则先去登录页再回来（next 只含本站路径）。
  const admin = await requireAdminUser(request, env, { crossSite: false });
  if (admin instanceof Response) {
    if (params.prompt === "none") {
      return redirectWithParams(params.redirectUri, {
        error: "login_required",
        error_description: "管理员未登录",
        state: params.state,
        iss: originOf(request),
      });
    }
    const next = url.pathname + url.search;
    return new Response(null, {
      status: 302,
      headers: {
        location: "/login?next=" + encodeURIComponent(next),
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
      },
    });
  }
  if (params.prompt === "none") {
    // 授权必须管理员当场二选一（新建/绑定），没有静默授权；客户端
    // 明说不要 UI 时按标准回 interaction_required，不硬塞页面。
    return redirectWithParams(params.redirectUri, {
      error: "interaction_required",
      error_description: "授权需要管理员确认",
      state: params.state,
      iss: originOf(request),
    });
  }
  return renderConsent(request, env, admin, params);
}

async function handleAuthorizeDecision(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return oauthError("invalid_request", "方法不允许", 405, { allow: "POST" });
  }
  if (rejectsSensitiveWrite(request)) return errorPage(403, "跨站请求被拒绝");
  const now = Date.now();
  if (await rateLimited(env.DB, request, "decision", "", 60, 10 * 60 * 1000, now)) {
    return tooManyRequests(10 * 60 * 1000, now);
  }
  const bytes = await readLimitedBytes(request, MAX_BODY_BYTES);
  if (bytes === null) return errorPage(413, "请求体过大");
  const form = new URLSearchParams(new TextDecoder().decode(bytes));

  // 管理员会话 + CSRF 双重校验；授权参数全部重新验证，不信隐藏字段。
  const admin = await requireAdminUser(request, env);
  if (admin instanceof Response) return errorPage(401, "管理员未登录，请重新打开授权链接");
  const validation = await validateAuthorize(env.DB, request, form);
  if (!validation.ok) {
    if (validation.stage === "page") return errorPage(validation.status, validation.message);
    return authorizeErrorRedirect(request, validation);
  }
  const { params } = validation;
  const csrf = form.get("csrf") ?? "";
  const consumedConsent = await prepare(env.DB, "DELETE FROM rate_limits WHERE token_hash = ? AND window_start > ?",
    [await consentKey(admin, params, csrf), Date.now() - 600000]).run();
  if (consumedConsent.meta.changes !== 1) {
    await audit(env.DB, request, "authorize_csrf_rejected", params.client.client_id, null);
    return errorPage(403, "授权表单已失效，请重新打开授权链接");
  }

  if (form.get("decision") !== "approve") {
    await audit(env.DB, request, "authorize_denied", params.client.client_id, null);
    return redirectWithParams(params.redirectUri, {
      error: "access_denied",
      error_description: "管理员拒绝了授权",
      state: params.state,
      iss: originOf(request),
    });
  }

  const mode = form.get("mode") === "existing" ? "existing" : "new";
  let agentId: string;
  let agentName: string;
  if (mode === "existing") {
    const wanted = form.get("agent_id") ?? "";
    const agent = (await listAgents(env.DB)).find((item) => item.id === wanted && item.status === "active");
    if (!agent) {
      return renderConsent(request, env, admin, params, {
        error: "所选 Agent 不存在或已停用，请重新选择",
        mode: "existing",
      });
    }
    agentId = agent.id;
    agentName = agent.name;
  } else {
    const name = sanitizeName(form.get("new_agent_name"), 64);
    if (!name) {
      return renderConsent(request, env, admin, params, { error: "请填写新 Agent 名字", mode: "new", newName: "" });
    }
    const created = await createAgent(env, { name }, true);
    if (!created.ok) {
      return renderConsent(request, env, admin, params, {
        error: created.error,
        mode: "new",
        newName: name,
      });
    }
    agentId = created.agent.id;
    agentName = created.agent.name;
  }

  const code = randomSecret(CODE_PREFIX);
  try {
    await prepare(
      env.DB,
      "INSERT INTO mcp_oauth_codes (code_hash, client_id, agent_id, redirect_uri, code_challenge, scope, resource, expires_at, used_at, attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?)",
      [
        await sha256Hex(code),
        params.client.client_id,
        agentId,
        params.redirectUri,
        params.codeChallenge,
        MCP_OAUTH_SCOPE,
        params.resource,
        now + CODE_TTL_MS,
        now,
      ],
    ).run();
    await prepare(env.DB, "UPDATE mcp_oauth_clients SET last_used_at = ? WHERE client_id = ?", [
      now,
      params.client.client_id,
    ]).run();
  } catch {
    return errorPage(503, "授权失败，请稍后再试");
  }
  const clientName = sanitizeName(params.client.client_name, 128) || "未命名客户端";
  await audit(env.DB, request, "authorize_grant", params.client.client_id, agentId, mode);
  await logOp(env.DB, {
    actor: admin.username,
    module: "MCP",
    action: "OAuth 授权",
    targetId: agentId,
    targetName: agentName,
    text: mode === "new"
      ? `为客户端「${clientName}」新建 Agent「${agentName}」并授权 MCP 连接`
      : `将客户端「${clientName}」绑定到 Agent「${agentName}」并授权 MCP 连接`,
  });
  return redirectWithParams(params.redirectUri, {
    code,
    state: params.state,
    iss: originOf(request),
  });
}

// ---- 令牌端点 ---------------------------------------------------------------

async function readTokenForm(request: Request): Promise<URLSearchParams | null> {
  const bytes = await readLimitedBytes(request, MAX_BODY_BYTES);
  if (bytes === null) return null;
  const text = new TextDecoder().decode(bytes);
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
      const form = new URLSearchParams();
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") form.set(key, value);
      }
      return form;
    } catch {
      return null;
    }
  }
  return new URLSearchParams(text);
}

interface ClientAuth {
  client: ClientRow;
}

// 客户端鉴权：公开客户端（none）只认 client_id + PKCE；保密客户端验
// 密钥哈希（Basic 或 body）。Basic 尝试失败回 401 + WWW-Authenticate
// （RFC 6749 5.2），其余 invalid_client 回 400。
async function authenticateClient(
  db: D1Database,
  request: Request,
  form: URLSearchParams,
): Promise<{ ok: true; auth: ClientAuth } | { ok: false; response: Response }> {
  let basicId: string | null = null;
  let basicSecret: string | null = null;
  const header = request.headers.get("authorization") ?? "";
  const basicMatch = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header);
  if (basicMatch?.[1]) {
    try {
      const decoded = atob(basicMatch[1]);
      const separator = decoded.indexOf(":");
      if (separator > 0) {
        basicId = decodeURIComponent(decoded.slice(0, separator));
        basicSecret = decodeURIComponent(decoded.slice(separator + 1));
      }
    } catch {
      // 落到 invalid_client。
    }
  }
  const clientId = basicId ?? form.get("client_id") ?? "";
  const fail = (): { ok: false; response: Response } => ({
    ok: false,
    response: basicMatch
      ? oauthError("invalid_client", "客户端鉴权失败", 401, {
          "www-authenticate": 'Basic realm="OpenMos"',
        })
      : oauthError("invalid_client", "客户端鉴权失败", 400),
  });
  if (!clientId) return fail();
  const client = await getClient(db, clientId);
  if (!client) return fail();
  if (client.token_endpoint_auth_method === "none") return { ok: true, auth: { client } };
  const secret = basicSecret ?? form.get("client_secret") ?? "";
  if (!secret || !client.client_secret_hash) return fail();
  if (!(await secretsEqual(await sha256Hex(secret), client.client_secret_hash))) return fail();
  return { ok: true, auth: { client } };
}

async function issueTokens(
  db: D1Database,
  client: ClientRow,
  agentId: string,
  familyId: string,
  resource: string,
  now: number,
  expires = now + REFRESH_TTL_MS,
): Promise<Record<string, unknown>> {
  const accessToken = randomSecret(ACCESS_PREFIX);
  const refreshToken = JSON.parse(client.grant_types_json).includes("refresh_token") ? randomSecret(REFRESH_PREFIX) : undefined;
  await db.batch([
    prepare(
      db,
      "INSERT INTO mcp_oauth_tokens (id, kind, token_hash, client_id, agent_id, family_id, scope, resource, expires_at, revoked_at, rotated_at, created_at, last_used_at) VALUES (?, 'access', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)",
      [newIdHex("oat_"), await sha256Hex(accessToken), client.client_id, agentId, familyId, MCP_OAUTH_SCOPE, resource, now + ACCESS_TTL_SECONDS * 1000, now],
    ),
    ...(refreshToken ? [prepare(
      db,
      "INSERT INTO mcp_oauth_tokens (id, kind, token_hash, client_id, agent_id, family_id, scope, resource, expires_at, revoked_at, rotated_at, created_at, last_used_at) VALUES (?, 'refresh', ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)",
      [newIdHex("ort_"), await sha256Hex(refreshToken), client.client_id, agentId, familyId, MCP_OAUTH_SCOPE, resource, expires, now],
    )] : []),
    prepare(db, "UPDATE mcp_oauth_clients SET last_used_at = ? WHERE client_id = ?", [now, client.client_id]),
  ]);
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: refreshToken,
    scope: MCP_OAUTH_SCOPE,
  };
}

function tokenResponse(body: Record<string, unknown>): Response {
  return corsJson(body, 200, { pragma: "no-cache" });
}

interface CodeRow {
  code_hash: string;
  client_id: string;
  agent_id: string;
  redirect_uri: string;
  code_challenge: string;
  scope: string;
  resource: string;
  expires_at: number;
  used_at: number | null;
  attempts: number;
}

async function agentIsActive(db: D1Database, agentId: string): Promise<boolean> {
  const row = await prepare(db, "SELECT status FROM agents WHERE id = ?", [agentId]).first<{ status: string }>();
  return row?.status === "active";
}

async function exchangeCode(
  request: Request,
  env: Env,
  form: URLSearchParams,
  client: ClientRow,
  now: number,
): Promise<Response> {
  const code = form.get("code") ?? "";
  if (!code) return oauthError("invalid_request", "缺少 code");
  const codeHash = await sha256Hex(code);
  const row = await prepare(env.DB, "SELECT * FROM mcp_oauth_codes WHERE code_hash = ?", [codeHash]).first<CodeRow>();
  const invalidGrant = () => oauthError("invalid_grant", "授权码无效、已过期或已使用");
  if (!row || row.used_at !== null || row.expires_at <= now) return invalidGrant();
  if (row.client_id !== client.client_id) return invalidGrant();
  const redirectUri = form.get("redirect_uri");
  if (redirectUri !== row.redirect_uri) return invalidGrant();
  const resourceParam = form.get("resource");
  if (resourceParam !== null && normalizeResource(resourceParam, originOf(request)) !== row.resource) {
    return oauthError("invalid_target", "resource 与授权时不一致");
  }
  const verifier = form.get("code_verifier") ?? "";
  if (!verifier) return oauthError("invalid_request", "缺少 code_verifier");
  if (!isValidCodeVerifier(verifier) ||
      !(await secretsEqual(await pkceChallengeFor(verifier), row.code_challenge))) {
    // PKCE 失败计数，5 次烧码，防拿着泄露的码反复试探。
    try {
      await prepare(env.DB, `UPDATE mcp_oauth_codes SET attempts = attempts + 1,
        used_at = CASE WHEN attempts >= 4 THEN ? ELSE used_at END
        WHERE code_hash = ? AND used_at IS NULL`, [now, codeHash]).run();
    } catch {
      // 计数失败不改变拒绝结果。
    }
    await audit(env.DB, request, "token_pkce_rejected", client.client_id, row.agent_id);
    return invalidGrant();
  }
  if (!(await agentIsActive(env.DB, row.agent_id))) return invalidGrant();
  // 原子消费：并发兑换同一码只有一个能把 used_at 从空改掉。
  const consumed = await prepare(
    env.DB,
    "UPDATE mcp_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?",
    [now, codeHash, now],
  ).run() as { meta?: { changes?: number } };
  if (consumed?.meta?.changes !== 1) return invalidGrant();
  const body = await issueTokens(env.DB, client, row.agent_id, newIdHex("fam_"), row.resource, now);
  await audit(env.DB, request, "token_issued", client.client_id, row.agent_id, "authorization_code");
  return tokenResponse(body);
}

interface TokenRow {
  id: string;
  kind: string;
  client_id: string;
  agent_id: string;
  family_id: string;
  scope: string;
  resource: string;
  expires_at: number;
  revoked_at: number | null;
  rotated_at: number | null;
}

async function refreshTokens(
  request: Request,
  env: Env,
  form: URLSearchParams,
  client: ClientRow,
  now: number,
): Promise<Response> {
  const presented = form.get("refresh_token") ?? "";
  if (!presented) return oauthError("invalid_request", "缺少 refresh_token");
  const row = await prepare(
    env.DB,
    "SELECT * FROM mcp_oauth_tokens WHERE token_hash = ? AND kind = 'refresh'",
    [await sha256Hex(presented)],
  ).first<TokenRow>();
  const invalidGrant = () => oauthError("invalid_grant", "刷新令牌无效、已过期或已吊销");
  if (!row || row.client_id !== client.client_id) return invalidGrant();
  if (row.rotated_at !== null) {
    // 已轮换的刷新令牌再次出现 = 重放，整族吊销（OAuth Security BCP）。
    await prepare(
      env.DB,
      "UPDATE mcp_oauth_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
      [now, row.family_id],
    ).run();
    await audit(env.DB, request, "refresh_reuse_revoked", client.client_id, row.agent_id);
    return invalidGrant();
  }
  if (row.revoked_at !== null || row.expires_at <= now) return invalidGrant();
  const resourceParam = form.get("resource");
  if (resourceParam !== null && normalizeResource(resourceParam, originOf(request)) !== row.resource) {
    return oauthError("invalid_target", "resource 与授权时不一致");
  }
  const scope = form.get("scope") ?? "";
  if (!validScopeTokens(scope)) return oauthError("invalid_scope", "scope 格式不正确");
  if (!(await agentIsActive(env.DB, row.agent_id))) return invalidGrant();
  // 原子轮换：并发刷新只有一个赢；输家只回 invalid_grant，不误判重放。
  const rotated = await prepare(
    env.DB,
    "UPDATE mcp_oauth_tokens SET rotated_at = ?, revoked_at = ? WHERE id = ? AND rotated_at IS NULL AND revoked_at IS NULL AND expires_at > ?",
    [now, now, row.id, now],
  ).run() as { meta?: { changes?: number } };
  if (rotated?.meta?.changes !== 1) return invalidGrant();
  // 旧访问令牌随轮换一起吊销，客户端只用新签发的。
  await prepare(
    env.DB,
    "UPDATE mcp_oauth_tokens SET revoked_at = ? WHERE family_id = ? AND kind = 'access' AND revoked_at IS NULL",
    [now, row.family_id],
  ).run();
  const body = await issueTokens(env.DB, client, row.agent_id, row.family_id, row.resource, now, row.expires_at);
  await audit(env.DB, request, "token_issued", client.client_id, row.agent_id, "refresh_token");
  return tokenResponse(body);
}

async function handleToken(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() === "OPTIONS") return corsPreflight("POST, OPTIONS");
  if (request.method.toUpperCase() !== "POST") {
    return oauthError("invalid_request", "方法不允许", 405, { allow: "POST, OPTIONS" });
  }
  const now = Date.now();
  const form = await readTokenForm(request);
  if (!form) return oauthError("invalid_request", "请求体格式不正确");
  if (await rateLimited(env.DB, request, "token", form.get("client_id") ?? "", 120, 10 * 60 * 1000, now)) {
    return tooManyRequests(10 * 60 * 1000, now);
  }
  const clientAuth = await authenticateClient(env.DB, request, form);
  if (!clientAuth.ok) return clientAuth.response;
  const { client } = clientAuth.auth;
  const grantType = form.get("grant_type") ?? "";
  if (["authorization_code", "refresh_token"].includes(grantType) && !JSON.parse(client.grant_types_json).includes(grantType)) return oauthError("unauthorized_client", "未登记此授权方式");
  if (grantType === "authorization_code") return exchangeCode(request, env, form, client, now);
  if (grantType === "refresh_token") return refreshTokens(request, env, form, client, now);
  if (!grantType) return oauthError("invalid_request", "缺少 grant_type");
  return oauthError("unsupported_grant_type", "只支持 authorization_code 与 refresh_token");
}

// RFC 7009：吊销刷新令牌连带整族；未知令牌也回 200，不泄露存在性。
async function handleRevoke(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() === "OPTIONS") return corsPreflight("POST, OPTIONS");
  if (request.method.toUpperCase() !== "POST") {
    return oauthError("invalid_request", "方法不允许", 405, { allow: "POST, OPTIONS" });
  }
  const now = Date.now();
  const form = await readTokenForm(request);
  if (!form) return oauthError("invalid_request", "请求体格式不正确");
  if (await rateLimited(env.DB, request, "revoke", form.get("client_id") ?? "", 120, 10 * 60 * 1000, now)) {
    return tooManyRequests(10 * 60 * 1000, now);
  }
  const presented = form.get("token") ?? "";
  if (!presented) return oauthError("invalid_request", "缺少 token");
  const clientAuth = await authenticateClient(env.DB, request, form);
  if (!clientAuth.ok) return clientAuth.response;
  const { client } = clientAuth.auth;
  const row = await prepare(env.DB, "SELECT * FROM mcp_oauth_tokens WHERE token_hash = ?", [
    await sha256Hex(presented),
  ]).first<TokenRow>();
  if (row && row.client_id === client.client_id) {
    if (row.kind === "refresh") {
      await prepare(
        env.DB,
        "UPDATE mcp_oauth_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL",
        [now, row.family_id],
      ).run();
    } else {
      await prepare(env.DB, "UPDATE mcp_oauth_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL", [
        now,
        row.id,
      ]).run();
    }
    await audit(env.DB, request, "token_revoked", client.client_id, row.agent_id, row.kind);
  }
  return corsJson({}, 200);
}

// ---- /mcp 上的 OAuth 访问令牌校验 -------------------------------------------

export type McpAuthResult =
  | { ok: true; agentId: string; agentName: string; permissions: AgentPermissions }
  | { ok: false; status: number; error: string };

// 与 authenticateAgent 同形状：权限读 Agent 当前设置，停用/删除立即失效；
// resource 必须与本次请求的主机一致（RFC 8707 受众绑定）。
export async function authenticateOAuthAccess(
  db: D1Database,
  request: Request,
  token: string,
  now: number,
): Promise<McpAuthResult> {
  const row = await prepare(
    db,
    `SELECT t.id AS token_id, t.resource AS resource, t.expires_at AS expires_at,
            t.revoked_at AS revoked_at, t.last_used_at AS last_used_at,
            a.id AS agent_id, a.name AS agent_name, a.status AS status,
            a.permissions AS permissions, a.last_seen_at AS last_seen_at
       FROM mcp_oauth_tokens t JOIN agents a ON a.id = t.agent_id
      WHERE t.token_hash = ? AND t.kind = 'access'`,
    [await sha256Hex(token)],
  ).first<{
    token_id: string;
    resource: string;
    expires_at: number;
    revoked_at: number | null;
    last_used_at: number | null;
    agent_id: string;
    agent_name: string;
    status: string;
    permissions: string | null;
    last_seen_at: number | null;
  }>();
  if (!row || row.revoked_at !== null || row.expires_at <= now) {
    return { ok: false, status: 401, error: "令牌无效或已过期" };
  }
  if (row.resource !== mcpResource(request)) {
    return { ok: false, status: 401, error: "令牌受众不匹配" };
  }
  if (row.status !== "active") return { ok: false, status: 401, error: "令牌已停用" };
  if (row.last_used_at === null || now - row.last_used_at >= 60_000) {
    await prepare(db, "UPDATE mcp_oauth_tokens SET last_used_at = ? WHERE id = ?", [now, row.token_id]).run();
  }
  const seen = row.last_seen_at;
  if (seen === null || now - seen >= 60_000) {
    await prepare(db, "UPDATE agents SET last_seen_at = ? WHERE id = ?", [now, row.agent_id]).run();
  }
  await prepare(db, "UPDATE agents SET call_count = call_count + 1 WHERE id = ?", [row.agent_id]).run();
  return {
    ok: true,
    agentId: row.agent_id,
    agentName: row.agent_name,
    permissions: parsePermissions(row.permissions),
  };
}

// ---- 路由入口（index.ts 在会话门之前调用） ----------------------------------

export async function handleOAuthRequest(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  // RFC 9728/8414 的路径插入形式一并放行：客户端可能按资源路径拼
  // /.well-known/oauth-protected-resource/mcp。
  if (path === "/.well-known/oauth-protected-resource" ||
      path === "/.well-known/oauth-protected-resource/mcp") {
    return metadataResponse(request, protectedResourceMetadata(request));
  }
  if (path === "/.well-known/oauth-authorization-server" ||
      path === "/.well-known/oauth-authorization-server/mcp") {
    return metadataResponse(request, authorizationServerMetadata(request));
  }
  if (path === "/oauth/register") return handleRegister(request, env);
  if (path === "/oauth/authorize") return handleAuthorize(request, env);
  if (path === "/oauth/authorize/decision") return handleAuthorizeDecision(request, env);
  if (path === "/oauth/token") return handleToken(request, env);
  if (path === "/oauth/revoke") return handleRevoke(request, env);
  return null;
}

// 供向量与握手脚本核对审计脱敏：只暴露事件与 id 列。
export async function listOAuthAudit(db: D1Database, limit = 50): Promise<Array<Record<string, unknown>>> {
  const listed = await prepare(
    db,
    "SELECT event, client_id, agent_id, detail, created_at FROM mcp_oauth_audit ORDER BY created_at DESC LIMIT ?",
    [limit],
  ).all<Record<string, unknown>>();
  return rowsOf(listed);
}
