import { readBoundedText } from "./http";
// Agenda 公共 OAuth 模块（方案 §10、§12）：Google / Microsoft 授权码 + PKCE
// 流程的启动、回调、令牌存储与刷新。适配器不重复实现授权逻辑。
//
// 安全口径：
//   - state 一次性：只存 SHA-256 哈希，回调时原子标记 used_at，重放直接拒绝；
//     state 绑定发起授权的管理员会话与账户，回调同时校验请求 cookie 的会话
//     哈希与 state 记录一致，防 CSRF 与授权账户混淆。
//   - PKCE S256：verifier 只以 enc1: 信封落库，授权 URL 只带 challenge。
//   - client_id/secret 由管理员事后通过 /api/agenda/oauth-apps/:provider 配置，
//     代码里没有任何真实凭据；secret 只存 enc1: 密文。
//   - 刷新并发互斥：agenda_oauth_tokens 的 refresh_lease_until/token 充当
//     fencing 锁，只有持锁方写新 token；没抢到锁的并发方等锁释放后直接
//     读新 token。刷新成功整体轮换（新 refresh_token 覆盖旧的，缺省保留旧值）。
//   - 出站全部走 agendaFetchRaw（重试上限 / 429 Retry-After / 401 刷新钩子）。

import { findSessionUser } from "../accounts";
import { bytesToBase64Url, randomToken, SESSION_COOKIE, sha256Hex } from "../auth";
import type { D1Database, Env } from "../env";
import { readCookie } from "../http";
import { pkceChallengeFor } from "../oauth-util";
import { prepare } from "../registry";
import { sealCredential, revealCredential } from "./credentials";
import { agendaFetchRaw, assertSafeHttpsUrl } from "./http";
import { AgendaError, type AgendaAccountRow } from "./types";

export const OAUTH_PROVIDERS = ["google", "microsoft", "ticktick", "dida365"] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDERS)[number];

export function isOAuthProvider(id: string): id is OAuthProviderId {
  return (OAUTH_PROVIDERS as readonly string[]).includes(id);
}

export function oauthCallbackPath(provider: string): string {
  return `/api/agenda/oauth/${provider}/callback`;
}

// 账户 credential_ref 的安全引用形态：令牌不放账户行，只放引用。
export const OAUTH_TOKEN_REF = "ref:agenda_oauth_tokens";

const STATE_TTL_MS = 10 * 60 * 1000;
const REFRESH_LEASE_MS = 30 * 1000;
// 没抢到刷新锁时等待另一方完成的轮询上限（有界，避免拖死请求）。
const REFRESH_WAIT_POLLS = 5;
const REFRESH_WAIT_POLL_MS = 200;
// access token 在此阈值内视为已过期，提前触发刷新。
const TOKEN_EXPIRY_MARGIN_MS = 60 * 1000;

interface OAuthAppRow {
  provider: string;
  client_id: string;
  client_secret_ref: string | null;
  extra_json: string | null;
  created_at: number;
  updated_at: number;
}

interface OAuthStateRow {
  state_hash: string;
  account_id: string;
  session_id: string;
  provider: string;
  verifier_ref: string;
  expires_at: number;
  used_at: number | null;
  created_at: number;
}

interface OAuthTokenRow {
  account_id: string;
  token_ref: string;
  refresh_lease_until: number | null;
  refresh_lease_token: number | null;
  updated_at: number;
}

export interface TokenBundle {
  access_token: string;
  refresh_token: string | null;
  expires_at: number;
  scope: string | null;
  token_type: string;
}

interface ProviderSpec {
  authorizeUrl: (tenant: string) => string;
  tokenUrl: (tenant: string) => string;
  userinfoUrl: string;
  scope: string;
  extraAuthParams: Record<string, string>;
  // 官方文档未写 PKCE 的服务（如 TickTick）关闭 code_challenge，缺省按
  // RFC 7636 带 S256 PKCE。
  pkce?: boolean;
  // 令牌端点的客户端鉴权方式：form（缺省，client_id/secret 走表单字段）或
  // basic（官方文档要求 client_id/secret 走 Basic Auth 头，如 TickTick / 嘀嗒清单）。
  clientAuth?: "form" | "basic";
  // 换码时把 scope 放进表单。TickTick 的 P2 路径不带，避免改变既有请求形态；
  // 嘀嗒清单文档把 scope 列为令牌端点参数。
  tokenIncludesScope?: boolean;
  // 官方没有单一 userinfo URL 时，用这个函数拿身份对象，再交给 remoteAccountOf。
  // 缺省仍是 GET userinfoUrl。
  loadIdentity?: (accessToken: string, fetchImpl: typeof fetch) => Promise<Record<string, unknown>>;
  // 从 userinfo 响应里取稳定账户标识与展示名。
  remoteAccountOf: (body: Record<string, unknown>) => { id: string; name: string | null };
}

// 嘀嗒清单官方文档没有 /user。稳定身份用清单成员里 self=true 的 username
// （GET /project/{id}/members）。先取项目列表，最多再查 3 个清单；列表里没有
// inbox 时再用文档允许的项目标识 "inbox" 试一次。请求数有上限。
async function loadDida365Identity(accessToken: string, fetchImpl: typeof fetch): Promise<Record<string, unknown>> {
  const headers = { authorization: "Bearer " + accessToken, accept: "application/json" };
  const base = "https://api.dida365.com/open/v1";
  const projectsResponse = await agendaFetchRaw(assertSafeHttpsUrl(base + "/project"), { headers }, { fetchImpl });
  if (!projectsResponse.ok) {
    throw new AgendaError(502, "server", "无法获取远端账户信息：HTTP " + projectsResponse.status);
  }
  const projects = (JSON.parse(await readBoundedText(projectsResponse))) as unknown;
  const ids: string[] = [];
  if (Array.isArray(projects)) {
    for (const project of projects) {
      if (!project || typeof project !== "object") continue;
      const id = (project as { id?: unknown }).id;
      if (typeof id === "string" && id && !ids.includes(id)) ids.push(id);
    }
  }
  const candidates = ids.slice(0, 3);
  if (!candidates.includes("inbox")) candidates.push("inbox");
  for (const id of candidates) {
    const membersResponse = await agendaFetchRaw(
      assertSafeHttpsUrl(base + "/project/" + encodeURIComponent(id) + "/members"),
      { headers },
      { fetchImpl },
    );
    if (!membersResponse.ok) continue;
    const members = (JSON.parse(await readBoundedText(membersResponse))) as unknown;
    if (!Array.isArray(members)) continue;
    for (const member of members) {
      if (!member || typeof member !== "object") continue;
      const row = member as { self?: unknown; username?: unknown; displayName?: unknown };
      if (row.self === true && typeof row.username === "string" && row.username) {
        return {
          id: row.username,
          name: typeof row.displayName === "string" && row.displayName ? row.displayName : null,
        };
      }
    }
  }
  throw new AgendaError(502, "auth", "远端账户信息缺少稳定标识");
}

export function hasMailReadScope(scope: string | null | undefined): boolean {
  return /(^|[ /])Mail\.Read( |$)/i.test(scope || "");
}

export async function readAccountTokenScope(db: D1Database, env: Env, accountId: string): Promise<string | null> {
  const bundle = await readTokenBundle(env, await readTokenRow(db, accountId));
  return bundle?.scope ?? null;
}

const SPECS: Record<OAuthProviderId, ProviderSpec> = {
  google: {
    authorizeUrl: () => "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: () => "https://oauth2.googleapis.com/token",
    userinfoUrl: "https://openidconnect.googleapis.com/v1/userinfo",
    // 最小只读 scope（方案 §12）：日历与任务只读 + openid 身份；一期无 Gmail 适配器，不申请未使用的 Gmail scope。
    scope:
      "openid email profile https://www.googleapis.com/auth/calendar.readonly https://www.googleapis.com/auth/tasks.readonly",
    extraAuthParams: { access_type: "offline", prompt: "consent", include_granted_scopes: "true" },
    remoteAccountOf: (body) => ({
      id: typeof body.sub === "string" && body.sub ? body.sub : "",
      name: typeof body.email === "string" ? body.email : null,
    }),
  },
  microsoft: {
    authorizeUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: (tenant) => `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    userinfoUrl: "https://graph.microsoft.com/v1.0/me?$select=id,displayName,userPrincipalName",
    // 日程/待办与邮件共用同一连接，一次授权合并请求只读权限。
    scope: "User.Read Calendars.Read Tasks.Read Mail.Read offline_access",
    extraAuthParams: { response_mode: "query" },
    remoteAccountOf: (body) => ({
      id: typeof body.id === "string" && body.id ? body.id : "",
      name:
        typeof body.userPrincipalName === "string"
          ? body.userPrincipalName
          : typeof body.displayName === "string"
            ? body.displayName
            : null,
    }),
  },
  // TickTick 官方 Open API（developer.ticktick.com/api#/openapi，P2 核验）：
  // 授权页 / 令牌端点在 ticktick.com，数据 API 在 api.ticktick.com/open/v1；
  // scope 只有 tasks:read / tasks:write，只读接入只申请 tasks:read；文档未写
  // PKCE、令牌端点要求 client_id/secret 走 Basic Auth 头。
  ticktick: {
    authorizeUrl: () => "https://ticktick.com/oauth/authorize",
    tokenUrl: () => "https://ticktick.com/oauth/token",
    userinfoUrl: "https://api.ticktick.com/open/v1/user",
    scope: "tasks:read",
    extraAuthParams: {},
    pkce: false,
    clientAuth: "basic",
    remoteAccountOf: (body) => {
      const id =
        typeof body.id === "string" && body.id
          ? body.id
          : typeof body.userId === "string" && body.userId
            ? body.userId
            : typeof body.username === "string" && body.username
              ? body.username
              : "";
      const name =
        typeof body.username === "string" && body.username
          ? body.username
          : typeof body.email === "string"
            ? body.email
            : null;
      return { id, name };
    },
  },
  // 嘀嗒清单官方 Open API（developer.dida365.com/docs#/openapi，2026-12-14 核验）。
  // 与 TickTick 国际版协议同族、账号不互通。授权页/令牌在 dida365.com，
  // 数据在 api.dida365.com/open/v1。scope 只有 tasks:read / tasks:write，
  // 只读只申请 tasks:read。文档未写 PKCE。令牌端点要求 Basic Auth，
  // 且把 scope 列为表单参数。grant_type 文档只写 authorization_code。
  // 文档没有 GET /user，身份从清单成员里 self=true 的 username 取。
  dida365: {
    authorizeUrl: () => "https://dida365.com/oauth/authorize",
    tokenUrl: () => "https://dida365.com/oauth/token",
    userinfoUrl: "https://api.dida365.com/open/v1/project",
    scope: "tasks:read",
    extraAuthParams: {},
    pkce: false,
    clientAuth: "basic",
    tokenIncludesScope: true,
    loadIdentity: loadDida365Identity,
    remoteAccountOf: (body) => ({
      id: typeof body.id === "string" && body.id ? body.id : "",
      name: typeof body.name === "string" && body.name ? body.name : null,
    }),
  },
};

export function specOf(provider: string): ProviderSpec {
  if (!isOAuthProvider(provider)) throw new AgendaError(400, "unknown_provider", "未知数据源：" + provider);
  return SPECS[provider];
}

function tenantOf(app: OAuthAppRow): string {
  try {
    const extra = app.extra_json ? (JSON.parse(app.extra_json) as { tenant?: unknown }) : null;
    if (extra && typeof extra.tenant === "string" && /^[A-Za-z0-9._-]{1,64}$/.test(extra.tenant)) return extra.tenant;
  } catch {
    // 落回 common。
  }
  return "common";
}

export async function loadOAuthApp(db: D1Database, provider: string): Promise<OAuthAppRow | null> {
  return prepare(db, "SELECT * FROM agenda_oauth_apps WHERE provider = ?", [provider]).first<OAuthAppRow>();
}

function changesOf(result: unknown): number {
  const meta = (result as { meta?: { changes?: unknown } } | null)?.meta;
  const changes = meta && typeof meta === "object" ? meta.changes : undefined;
  return typeof changes === "number" ? changes : 0;
}

function newCodeVerifier(): string {
  // 32 字节 → base64url 43 字符，落在 RFC 7636 允许区间内。
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export interface AuthorizationStart {
  authorizeUrl: string;
  state: string;
  expiresAt: number;
}

// 启动授权：生成一次性 state + PKCE 对，落库（哈希 + 密封 verifier），返回跳转 URL。
export async function startAuthorization(
  db: D1Database,
  env: Env,
  account: AgendaAccountRow,
  sessionId: string,
  origin: string,
  now: number,
): Promise<AuthorizationStart> {
  const spec = specOf(account.provider);
  const app = await loadOAuthApp(db, account.provider);
  if (!app || !app.client_id) {
    throw new AgendaError(400, "no_credential", "尚未配置该数据源的 OAuth 应用（client_id），请先在数据源设置里登记");
  }
  const state = randomToken();
  const verifier = newCodeVerifier();
  const verifierRef = await sealCredential(env, verifier);
  if (verifierRef == null) {
    throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法密封 PKCE verifier，请先配置密钥");
  }
  const challenge = await pkceChallengeFor(verifier);
  const expiresAt = now + STATE_TTL_MS;
  await prepare(
    db,
    `INSERT INTO agenda_oauth_states (state_hash, account_id, session_id, provider, verifier_ref, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
    [await sha256Hex(state), account.id, sessionId, account.provider, verifierRef, expiresAt, now],
  ).run();
  // 顺手清理过期 state，表不膨胀。
  await prepare(db, "DELETE FROM agenda_oauth_states WHERE expires_at < ?", [now]).run();

  const redirectUri = origin + oauthCallbackPath(account.provider);
  const params = new URLSearchParams({
    client_id: app.client_id,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: spec.scope,
    state,
    ...spec.extraAuthParams,
  });
  // 未文档化 PKCE 的服务（ticktick、dida365）不带 code_challenge。
  if (spec.pkce !== false) {
    params.set("code_challenge", challenge);
    params.set("code_challenge_method", "S256");
  }
  return { authorizeUrl: spec.authorizeUrl(tenantOf(app)) + "?" + params.toString(), state, expiresAt };
}

async function postTokenRequest(
  url: string,
  form: Record<string, string>,
  fetchImpl: typeof fetch,
  clientAuth: "form" | "basic" = "form",
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  const body = { ...form };
  // basic：client_id/secret 改走 Basic Auth 头（官方文档口径，如 TickTick）。
  if (clientAuth === "basic" && body.client_id) {
    headers.authorization = "Basic " + btoa(body.client_id + ":" + (body.client_secret ?? ""));
    delete body.client_id;
    delete body.client_secret;
  }
  const response = await agendaFetchRaw(assertSafeHttpsUrl(url), {
    method: "POST",
    headers,
    body: new URLSearchParams(body).toString(),
    redirect: "error",
  }, { fetchImpl, retry: false });
  if (!response.ok) {
    let detail = "";
    try {
      const body = (JSON.parse(await readBoundedText(response))) as { error?: unknown; error_description?: unknown };
      detail = String(body.error ?? "") + " " + String(body.error_description ?? "");
    } catch {
      // 非 JSON 错误体忽略。
    }
    if (response.status === 400 || response.status === 401) {
      throw new AgendaError(401, "auth", "令牌交换失败：" + (detail.trim() || "HTTP " + response.status));
    }
    throw new AgendaError(502, "server", "令牌端点返回 HTTP " + response.status);
  }
  return (JSON.parse(await readBoundedText(response))) as Record<string, unknown>;
}

async function readTokenBundle(env: Env, row: OAuthTokenRow | null): Promise<TokenBundle | null> {
  if (!row) return null;
  const plain = await revealCredential(env, row.token_ref);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as Partial<TokenBundle>;
    if (typeof parsed.access_token !== "string" || !parsed.access_token) return null;
    return {
      access_token: parsed.access_token,
      refresh_token: typeof parsed.refresh_token === "string" ? parsed.refresh_token : null,
      expires_at: typeof parsed.expires_at === "number" ? parsed.expires_at : 0,
      scope: typeof parsed.scope === "string" ? parsed.scope : null,
      token_type: typeof parsed.token_type === "string" ? parsed.token_type : "Bearer",
    };
  } catch {
    return null;
  }
}

async function readTokenRow(db: D1Database, accountId: string): Promise<OAuthTokenRow | null> {
  return prepare(db, "SELECT * FROM agenda_oauth_tokens WHERE account_id = ?", [accountId]).first<OAuthTokenRow>();
}

export interface CallbackResult {
  accountId: string;
  remoteAccountId: string;
  remoteAccountName: string | null;
  collectionsDiscovered: number;
}

// 回调：校验一次性 state 与会话绑定 → 原子消费 state → PKCE 换码 → 密封存令牌
// → 拉远端账户身份 → 更新账户。任一步失败都不写账户凭据。
export async function handleOAuthCallback(
  db: D1Database,
  env: Env,
  request: Request,
  provider: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<CallbackResult> {
  const spec = specOf(provider);
  const url = new URL(request.url);
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    throw new AgendaError(400, "auth", "授权被拒绝或失败：" + errorParam);
  }
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) throw new AgendaError(400, "auth", "回调缺少 code 或 state");

  const stateRow = await prepare(db, "SELECT * FROM agenda_oauth_states WHERE state_hash = ?", [await sha256Hex(state)]).first<OAuthStateRow>();
  if (!stateRow || stateRow.provider !== provider) {
    throw new AgendaError(400, "auth", "state 无效或已被使用");
  }
  if (stateRow.used_at != null || stateRow.expires_at < now) {
    throw new AgendaError(400, "auth", "state 已使用或已过期，请重新发起授权");
  }
  // 会话绑定：回调请求的 cookie 会话必须就是发起授权的会话，且仍是有效管理员。
  const cookieToken = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
  if (!cookieToken || (await sha256Hex(cookieToken)) !== stateRow.session_id) {
    throw new AgendaError(403, "auth", "发起授权的会话与当前会话不一致，拒绝完成授权");
  }
  const user = await findSessionUser(db, stateRow.session_id);
  if (!user || user.disabled_at != null || user.expires_at <= now || user.role !== "admin") {
    throw new AgendaError(403, "auth", "发起授权的会话已失效，拒绝完成授权");
  }

  const account = await prepare(db, "SELECT * FROM agenda_accounts WHERE id = ?", [stateRow.account_id]).first<AgendaAccountRow>();
  if (!account || account.provider !== provider) {
    throw new AgendaError(400, "auth", "state 绑定的账户不存在或数据源不匹配");
  }

  // 原子消费 state：并发回放只有一方 changes==1。
  const consumed = await prepare(
    db,
    "UPDATE agenda_oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL AND expires_at >= ?",
    [now, stateRow.state_hash, now],
  ).run();
  if (changesOf(consumed) !== 1) {
    throw new AgendaError(400, "auth", "state 已被并发使用，拒绝重放");
  }

  const app = await loadOAuthApp(db, provider);
  if (!app) throw new AgendaError(400, "no_credential", "OAuth 应用配置已被删除");
  const verifier = await revealCredential(env, stateRow.verifier_ref);
  if (!verifier) throw new AgendaError(401, "auth", "PKCE verifier 不可解，请重新发起授权");

  const origin = url.origin;
  const form: Record<string, string> = {
    grant_type: "authorization_code",
    code,
    redirect_uri: origin + oauthCallbackPath(provider),
    client_id: app.client_id,
  };
  if (spec.tokenIncludesScope) form.scope = spec.scope;
  if (spec.pkce !== false) form.code_verifier = verifier;
  const secret = await revealCredential(env, app.client_secret_ref);
  if (secret) form.client_secret = secret;

  const tokenBody = await postTokenRequest(spec.tokenUrl(tenantOf(app)), form, fetchImpl, spec.clientAuth ?? "form");
  const accessToken = tokenBody.access_token;
  if (typeof accessToken !== "string" || !accessToken) {
    throw new AgendaError(502, "auth", "令牌端点未返回 access_token");
  }
  const expiresIn = typeof tokenBody.expires_in === "number" ? tokenBody.expires_in : 3600;
  const bundle: TokenBundle = {
    access_token: accessToken,
    refresh_token: typeof tokenBody.refresh_token === "string" ? tokenBody.refresh_token : null,
    expires_at: now + expiresIn * 1000,
    scope: typeof tokenBody.scope === "string" ? tokenBody.scope : null,
    token_type: typeof tokenBody.token_type === "string" ? tokenBody.token_type : "Bearer",
  };


  // 拉远端账户身份，作为账户的稳定 remote_account_id。
  // 有 loadIdentity 的服务（嘀嗒清单官方没有 /user）走自己的有界请求；
  // 其余服务保持一次 GET userinfoUrl。
  let userinfo: Record<string, unknown>;
  if (spec.loadIdentity) {
    userinfo = await spec.loadIdentity(accessToken, fetchImpl);
  } else {
    const userinfoResponse = await agendaFetchRaw(assertSafeHttpsUrl(spec.userinfoUrl), {
      headers: { authorization: "Bearer " + accessToken, accept: "application/json" },
    }, { fetchImpl });
    if (!userinfoResponse.ok) throw new AgendaError(502, "server", "无法获取远端账户信息：HTTP " + userinfoResponse.status);
    userinfo = (JSON.parse(await readBoundedText(userinfoResponse))) as Record<string, unknown>;
  }
  const remote = spec.remoteAccountOf(userinfo);
  if (!remote.id) throw new AgendaError(502, "auth", "远端账户信息缺少稳定标识");

  const mailGranted = provider === "microsoft" && hasMailReadScope(bundle.scope) && !!bundle.refresh_token;
  const conflict = await prepare(
    db,
    "SELECT id FROM agenda_accounts WHERE provider = ? AND remote_account_id = ? AND id != ?",
    [provider, remote.id, account.id],
  ).first<{ id: string }>();
  if (conflict) {
    throw new AgendaError(409, "auth", "该远端账户已绑定到其他接入账户");
  }
  const sealed = await sealCredential(env, JSON.stringify(bundle));
  if (sealed == null) throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法密封令牌");
  const mailStatements = [];
  if (provider === "microsoft") {
    const hasMailTable = !!(await prepare(db, "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='mail_source'").first());
    if (hasMailTable && mailGranted) {
      mailStatements.push(
        prepare(
          db,
          `INSERT INTO mail_source(id,kind,label,oauth_id,status,cooldown,failures,last_sync,lease_token,lease_until,created_at,updated_at)
           VALUES(?,'outlook',?,?,'ready',0,0,NULL,0,0,?,?)
           ON CONFLICT(oauth_id) DO UPDATE SET label=excluded.label,status='ready',cooldown=0,failures=0,
           last_sync=NULL,lease_token=mail_source.lease_token+1,lease_until=0,updated_at=excluded.updated_at`,
          [account.id, account.label, account.id, now, now],
        ),
        prepare(
          db,
          `INSERT INTO mail_account(source_id,account_id,address,display_name)
           SELECT id,?,?,? FROM mail_source WHERE oauth_id=?
           ON CONFLICT(source_id,account_id) DO UPDATE SET address=excluded.address,display_name=excluded.display_name`,
          [remote.id, remote.name || "", account.label, account.id],
        ),
      );
    } else if (hasMailTable) {
      mailStatements.push(
        prepare(
          db,
          `UPDATE mail_source SET status='reauth',cooldown=0,lease_token=lease_token+1,lease_until=0,updated_at=?
           WHERE oauth_id=?`,
          [now, account.id],
        ),
      );
    }
  }
  await db.batch([prepare(
    db,
    `INSERT INTO agenda_oauth_tokens (account_id, token_ref, refresh_lease_until, refresh_lease_token, updated_at)
     VALUES (?, ?, NULL, NULL, ?)
     ON CONFLICT(account_id) DO UPDATE SET token_ref = excluded.token_ref, refresh_lease_until = NULL, refresh_lease_token = COALESCE(refresh_lease_token, 0) + 1, updated_at = excluded.updated_at`,
    [account.id, sealed, now],
  ), prepare(
    db,
    `UPDATE agenda_accounts SET remote_account_id = ?, credential_ref = ?, auth_status = 'ok', enabled = 1, updated_at = ?
     WHERE id = ?`,
    [remote.id, OAUTH_TOKEN_REF, now, account.id],
  ),
  ...mailStatements,
  prepare(db, "DELETE FROM agenda_oauth_states WHERE state_hash = ?", [stateRow.state_hash]),
  ]);

  return {
    accountId: account.id,
    remoteAccountId: remote.id,
    remoteAccountName: remote.name,
    collectionsDiscovered: 0, // 由调用方跑 discover 落集合
  };
}

// 读取当前可用 access token：临近过期且有 refresh_token 时先刷新。
export async function currentAccessToken(
  db: D1Database,
  env: Env,
  accountId: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<string | null> {
  let bundle = await readTokenBundle(env, await readTokenRow(db, accountId));
  if (!bundle) return null;
  if (bundle.expires_at - now > TOKEN_EXPIRY_MARGIN_MS) return bundle.access_token;
  if (bundle.refresh_token) {
    const refreshed = await refreshAccessToken(db, env, accountId, fetchImpl, now);
    if (refreshed) bundle = await readTokenBundle(env, await readTokenRow(db, accountId));
  }
  return bundle?.access_token ?? null;
}

// 刷新并发互斥 + 轮换：抢 refresh 租约的一方执行刷新，其余方等待后读新 token。
export async function refreshAccessToken(
  db: D1Database,
  env: Env,
  accountId: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<boolean> {
  const row = await readTokenRow(db, accountId);
  const bundle = await readTokenBundle(env, row);
  if (!row || !bundle?.refresh_token) return false;

  // 原子抢锁：租约空闲或已过期时才能拿到，token 单调递增。
  const lease = await prepare(
    db,
    `UPDATE agenda_oauth_tokens
     SET refresh_lease_until = ?, refresh_lease_token = COALESCE(refresh_lease_token, 0) + 1, updated_at = ?
     WHERE account_id = ? AND (refresh_lease_until IS NULL OR refresh_lease_until < ?)`,
    [now + REFRESH_LEASE_MS, now, accountId, now],
  ).run();
  if (changesOf(lease) !== 1) {
    // 并发方：等持锁方完成（有界轮询），完成后直接读新 token。
    const startUpdated = row.updated_at;
    for (let i = 0; i < REFRESH_WAIT_POLLS; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, REFRESH_WAIT_POLL_MS));
      const latest = await readTokenRow(db, accountId);
      if (!latest) return false;
      if ((latest.refresh_lease_until == null || latest.refresh_lease_until < now) && latest.updated_at !== startUpdated) {
        return (await readTokenBundle(env, latest)) != null;
      }
    }
    return false;
  }
  const held = await readTokenRow(db, accountId);
  const leaseToken = held?.refresh_lease_token ?? 0;

  const app = await prepare(db, "SELECT * FROM agenda_oauth_apps WHERE provider = ?", [
    (await prepare(db, "SELECT provider FROM agenda_accounts WHERE id = ?", [accountId]).first<{ provider: string }>())?.provider ?? "",
  ]).first<OAuthAppRow>();
  if (!app) {
    await clearRefreshLease(db, accountId, leaseToken);
    return false;
  }
  const spec = specOf(app.provider);
  const form: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: bundle.refresh_token,
    client_id: app.client_id,
  };
  const secret = await revealCredential(env, app.client_secret_ref);
  if (secret) form.client_secret = secret;

  try {
    const tokenBody = await postTokenRequest(spec.tokenUrl(tenantOf(app)), form, fetchImpl, spec.clientAuth ?? "form");
    const accessToken = tokenBody.access_token;
    if (typeof accessToken !== "string" || !accessToken) throw new AgendaError(502, "auth", "刷新未返回 access_token");
    const expiresIn = typeof tokenBody.expires_in === "number" ? tokenBody.expires_in : 3600;
    const rotated: TokenBundle = {
      access_token: accessToken,
      // 轮换：返回了新 refresh_token 就覆盖，否则保留旧值。
      refresh_token: typeof tokenBody.refresh_token === "string" ? tokenBody.refresh_token : bundle.refresh_token,
      expires_at: now + expiresIn * 1000,
      scope: typeof tokenBody.scope === "string" ? tokenBody.scope : bundle.scope,
      token_type: typeof tokenBody.token_type === "string" ? tokenBody.token_type : bundle.token_type,
    };
    const sealed = await sealCredential(env, JSON.stringify(rotated));
    if (sealed == null) throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法密封令牌");
    // 持锁 fencing 写：锁被别人接管时落空，不覆盖新 token。
    const written = await prepare(
      db,
      `UPDATE agenda_oauth_tokens SET token_ref = ?, refresh_lease_until = NULL, refresh_lease_token = COALESCE(refresh_lease_token, 0) + 1, updated_at = ?
       WHERE account_id = ? AND refresh_lease_token = ?`,
      [sealed, now, accountId, leaseToken],
    ).run();
    if (changesOf(written) !== 1) return false;
    await prepare(db, "UPDATE agenda_accounts SET auth_status = 'ok', updated_at = ? WHERE id = ?", [now, accountId]).run();
    return true;
  } catch (error) {
    await clearRefreshLease(db, accountId, leaseToken);
    if (error instanceof AgendaError && error.code === "auth") {
      // invalid_grant 等：提示重新授权。
      await prepare(db, "UPDATE agenda_accounts SET auth_status = 'reauth', updated_at = ? WHERE id = ?", [now, accountId]).run();
      return false;
    }
    throw error;
  }
}

async function clearRefreshLease(db: D1Database, accountId: string, leaseToken: number): Promise<void> {
  await prepare(
    db,
    "UPDATE agenda_oauth_tokens SET refresh_lease_until = NULL WHERE account_id = ? AND refresh_lease_token = ?",
    [accountId, leaseToken],
  ).run();
}

// 适配器统一出站入口：自动带 Bearer，401 时走一次刷新并用新 token 重试
//（agendaFetchRaw 重试复用同一个 init，这里用可变 Headers 让重试带上新令牌）。
export async function oauthFetch(
  db: D1Database,
  env: Env,
  account: AgendaAccountRow,
  rawUrl: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  now: number,
): Promise<Response> {
  const token = await currentAccessToken(db, env, account.id, fetchImpl, now);
  if (!token) throw new AgendaError(401, "auth", "授权已失效，请重新授权");
  const headers = new Headers(init.headers);
  headers.set("authorization", "Bearer " + token);
  return agendaFetchRaw(assertSafeHttpsUrl(rawUrl), { ...init, headers, redirect: "error" }, {
    fetchImpl,
    onUnauthorized: async () => {
      const ok = await refreshAccessToken(db, env, account.id, fetchImpl, now);
      if (!ok) return false;
      const fresh = await currentAccessToken(db, env, account.id, fetchImpl, now);
      if (!fresh) return false;
      headers.set("authorization", "Bearer " + fresh);
      return true;
    },
  });
}

export async function deleteAccountOAuthData(db: D1Database, accountId: string): Promise<void> {
  await prepare(db, "DELETE FROM agenda_oauth_tokens WHERE account_id = ?", [accountId]).run();
  await prepare(db, "DELETE FROM agenda_oauth_states WHERE account_id = ?", [accountId]).run();
}

// 供面板只读展示：不含 secret 明文，只提示是否已配置。
export async function publicOAuthApp(db: D1Database, provider: string): Promise<{
  provider: string;
  client_id: string;
  secret_configured: boolean;
  tenant: string | null;
} | null> {
  const app = await loadOAuthApp(db, provider);
  if (!app) return null;
  let tenant: string | null = null;
  try {
    const extra = app.extra_json ? (JSON.parse(app.extra_json) as { tenant?: unknown }) : null;
    if (extra && typeof extra.tenant === "string") tenant = extra.tenant;
  } catch {
    // 忽略坏 JSON。
  }
  return { provider: app.provider, client_id: app.client_id, secret_configured: app.client_secret_ref != null, tenant };
}

export async function saveOAuthApp(
  db: D1Database,
  env: Env,
  provider: string,
  input: { client_id: string; client_secret?: string | null; tenant?: string | null },
  now: number,
): Promise<void> {
  if (!isOAuthProvider(provider)) throw new AgendaError(400, "unknown_provider", "未知数据源：" + provider);
  const clientId = input.client_id.trim();
  if (!clientId || clientId.length > 512) throw new AgendaError(400, "parse", "client_id 无效");
  let secretRef: string | null = null;
  if (input.client_secret != null && input.client_secret !== "") {
    secretRef = await sealCredential(env, input.client_secret);
    if (secretRef == null) throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法密封 client_secret");
  }
  let extraJson: string | null = null;
  if (input.tenant != null && input.tenant !== "") {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(input.tenant)) throw new AgendaError(400, "parse", "tenant 取值无效");
    extraJson = JSON.stringify({ tenant: input.tenant });
  }
  await prepare(
    db,
    `INSERT INTO agenda_oauth_apps (provider, client_id, client_secret_ref, extra_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider) DO UPDATE SET
       client_id = excluded.client_id,
       client_secret_ref = COALESCE(excluded.client_secret_ref, agenda_oauth_apps.client_secret_ref),
       extra_json = COALESCE(excluded.extra_json, agenda_oauth_apps.extra_json),
       updated_at = excluded.updated_at`,
    [provider, clientId, secretRef, extraJson, now, now],
  ).run();
}
