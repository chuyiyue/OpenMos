// Account profile, password, and session routes. The gate already requires an admin.

import { hashPassword, requestIsSecure, sessionCookieHeader, verifyPassword } from "./auth";
import {
  accountPasswordLimited,
  clearAccountPasswordFailures,
  deleteOtherUserSessions,
  deleteUserSessionById,
  deleteUserSessions,
  deleteUserTotpTickets,
  findUserRecordById,
  getGithubBinding,
  getProfileUsername,
  listUserSessions,
  loginRetryAfterSeconds,
  setProfileUsername,
  updatePasswordHash,
} from "./accounts";
import type { UserRecord } from "./accounts";
import { autoRegenerateSkills } from "./auto-skill";
import { AVATAR_BODY_MAX, deleteAvatarData, getAvatarData, parseAvatarDataUrl, setAvatarData } from "./avatar";
import { logOp } from "./oplog";
import type { Env } from "./env";
import { json, methodNotAllowed, passwordCheckResponse, readJsonLimited, readLimitedBytes, rejectsSensitiveWrite } from "./http";
import { requireAdminUser } from "./session";

const JSON_BODY_BYTES = 8 * 1024;
const SESSION_ID_RE = /^[0-9a-f]{64}$/;

// The profile username doubles as the GitHub handle behind the sidebar
// avatar, so it must follow GitHub's username syntax. It is a display
// nickname only; it never takes part in login.
const GITHUB_USERNAME_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,37}[a-zA-Z0-9])?$/;

type PasswordCheck = "ok" | "bad" | "limited" | "missing";

export async function handleAccountRequest(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path === "/api/account/profile") return profile(request, env);
  if (path === "/api/account/avatar") return avatar(request, env);
  if (path === "/api/account/password") return password(request, env);
  if (path === "/api/account/sessions") return sessions(request, env);
  if (path === "/api/account/sessions/revoke-others") return revokeOtherSessions(request, env);
  const one = /^\/api\/account\/sessions\/([^/]+)$/.exec(path);
  if (one?.[1]) return revokeSession(request, env, one[1]);
  return null;
}

async function profile(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") return readProfile(request, env);
  if (method === "POST") return updateProfile(request, env);
  return methodNotAllowed("GET, POST");
}

async function avatar(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "POST") return uploadAvatar(request, env);
  if (method === "DELETE") return deleteAvatar(request, env);
  return methodNotAllowed("POST, DELETE");
}

async function uploadAvatar(request: Request, env: Env): Promise<Response> {
  const user = await requireSensitiveUser(request, env);
  if (user instanceof Response) return user;
  const parsed = await readAvatarBody(request);
  if ("response" in parsed) return parsed.response;
  await setAvatarData(env.DB, parsed.image);
  await logOp(env.DB, {
    actor: user.username,
    module: "设置",
    action: "修改",
    targetId: user.id,
    targetName: user.username,
    text: "更新了自定义头像",
  });
  return json({ ok: true, avatar_data: parsed.image });
}

async function deleteAvatar(request: Request, env: Env): Promise<Response> {
  const user = await requireSensitiveUser(request, env);
  if (user instanceof Response) return user;
  await deleteAvatarData(env.DB);
  await logOp(env.DB, {
    actor: user.username,
    module: "设置",
    action: "修改",
    targetId: user.id,
    targetName: user.username,
    text: "移除了自定义头像",
  });
  return json({ ok: true });
}

async function readAvatarBody(
  request: Request,
): Promise<{ image: string } | { response: Response }> {
  const bytes = await readLimitedBytes(request, AVATAR_BODY_MAX);
  if (bytes === null) return { response: json({ ok: false, error: "图片过大，请控制在 400KB 以内" }, 400) };
  if (bytes.byteLength === 0) return { response: json({ ok: false, error: "请求体为空" }, 400) };
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return { response: json({ ok: false, error: "JSON 无法解析" }, 400) };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { response: json({ ok: false, error: "请求体无效" }, 400) };
  }
  const image = (value as Record<string, unknown>).image;
  if (typeof image !== "string" || image.length === 0) {
    return { response: json({ ok: false, error: "请上传图片" }, 400) };
  }
  const parsed = parseAvatarDataUrl(image);
  if (!parsed.ok) return { response: json({ ok: false, error: parsed.error }, 400) };
  return { image: parsed.dataUrl };
}

async function password(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  return changePassword(request, env);
}

async function sessions(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return listSessions(request, env);
}

async function readProfile(request: Request, env: Env): Promise<Response> {
  const user = await requireAdminUser(request, env);
  if (user instanceof Response) return user;
  const profileUsername = await getProfileUsername(env.DB);
  const record = await findUserRecordById(env.DB, user.id);
  const binding = await getGithubBinding(env.DB, user.id);
  const avatarData = await getAvatarData(env.DB);
  return json({
    ok: true,
    username: user.username,
    profile_username: profileUsername,
    avatar_data: avatarData,
    github_avatar_url: binding?.github_avatar_url ?? null,
    role: user.role === "admin" ? "admin" : "member",
    disabled: (record?.disabled_at ?? user.disabled_at) != null,
    created_at: record?.created_at ?? null,
  });
}

async function updateProfile(request: Request, env: Env): Promise<Response> {
  const user = await requireSensitiveUser(request, env);
  if (user instanceof Response) return user;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = readProfileUsername(body.value);
  if ("error" in parsed) return json({ ok: false, error: parsed.error }, 400);
  await setProfileUsername(env.DB, parsed.username);
  await autoRegenerateSkills(env, { actor: user.username, reason: "规则层已更新", now: Date.now() });
  await logOp(env.DB, {
    actor: user.username,
    module: "设置",
    action: "修改",
    targetId: user.id,
    targetName: user.username,
    text: `把显示名称改为「${parsed.username}」`,
  });
  return json({ ok: true, profile_username: parsed.username });
}

async function changePassword(request: Request, env: Env): Promise<Response> {
  const user = await requireSensitiveUser(request, env);
  if (user instanceof Response) return user;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const parsed = readPasswordChange(body.value);
  if ("error" in parsed) return json({ ok: false, error: parsed.error }, 400);
  const check = await checkCurrentPassword(env, user.id, parsed.currentPassword);
  if (check.status !== "ok") return passwordCheckResponse(check.status);
  if (parsed.password === parsed.currentPassword) {
    return json({ ok: false, error: "新密码不能与当前密码相同" }, 400);
  }
  await updatePasswordHash(env.DB, user.id, await hashPassword(parsed.password));
  await deleteUserSessions(env.DB, user.id);
  await deleteUserTotpTickets(env.DB, user.id);
  await logOp(env.DB, {
    actor: user.username,
    module: "账号",
    action: "改密码",
    targetId: user.id,
    targetName: user.username,
    text: "修改了登录密码",
  });
  const headers = new Headers();
  headers.set("set-cookie", sessionCookieHeader("", requestIsSecure(request), 0));
  return json({ ok: true }, 200, headers);
}

async function listSessions(request: Request, env: Env): Promise<Response> {
  const user = await requireAdminUser(request, env);
  if (user instanceof Response) return user;
  const rows = await listUserSessions(env.DB, user.id, Date.now());
  return json({
    ok: true,
    sessions: rows.map((row) => ({
      id: row.id,
      created_at: row.created_at,
      expires_at: row.expires_at,
      user_agent: row.user_agent,
      ip: row.ip ?? null,
      current: row.id === user.session_id,
    })),
  });
}

async function revokeOtherSessions(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const user = await requireSensitiveUser(request, env);
  if (user instanceof Response) return user;
  const bytes = await readLimitedBytes(request, JSON_BODY_BYTES);
  if (bytes === null) return json({ ok: false, error: "请求体过大" }, 413);
  await deleteOtherUserSessions(env.DB, user.id, user.session_id);
  return json({ ok: true });
}

async function revokeSession(request: Request, env: Env, rawId: string): Promise<Response> {
  if (request.method.toUpperCase() !== "DELETE") return methodNotAllowed("DELETE");
  const user = await requireSensitiveUser(request, env);
  if (user instanceof Response) return user;
  const id = decodePart(rawId)?.toLowerCase() ?? "";
  if (!SESSION_ID_RE.test(id)) return json({ ok: false, error: "会话编号无效" }, 400);
  const removed = await deleteUserSessionById(env.DB, user.id, id);
  if (!removed) return json({ ok: false, error: "会话不存在" }, 404);
  if (id !== user.session_id) return json({ ok: true });
  const headers = new Headers();
  headers.set("set-cookie", sessionCookieHeader("", requestIsSecure(request), 0));
  return json({ ok: true }, 200, headers);
}

async function requireSensitiveUser(request: Request, env: Env) {
  const user = await requireAdminUser(request, env);
  if (user instanceof Response) return user;
  if (rejectsSensitiveWrite(request)) return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  return user;
}

export async function checkCurrentPassword(
  env: Env,
  userId: string,
  password: string,
): Promise<{ status: "ok"; user: UserRecord } | { status: Exclude<PasswordCheck, "ok"> }> {
  const now = Date.now();
  if (await accountPasswordLimited(env.DB, userId, now)) return { status: "limited" };
  const record = await findUserRecordById(env.DB, userId);
  if (!record) return { status: "missing" };
  if (!(await verifyPassword(password, record.password_hash))) {
    return { status: "bad" };
  }
  await clearAccountPasswordFailures(env.DB, userId, now);
  return { status: "ok", user: record };
}
async function readJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const body = await readJsonLimited(request, JSON_BODY_BYTES);
  if (!body.ok) return { ok: false, response: json({ ok: false, error: body.error }, body.status) };
  return body;
}

function readCurrentPassword(record: Record<string, unknown>): string | { error: string } {
  const raw = typeof record.currentPassword === "string" ? record.currentPassword : record.current_password;
  if (typeof raw !== "string" || raw.length === 0) return { error: "请填写当前密码" };
  if (raw.length > 256) return { error: "当前密码需要 1 到 256 个字符" };
  return raw;
}

function readPasswordChange(value: unknown): { currentPassword: string; password: string } | { error: string } {
  if (!value || typeof value !== "object") return { error: "请求体无效" };
  const record = value as Record<string, unknown>;
  const currentPassword = readCurrentPassword(record);
  if (typeof currentPassword !== "string") return currentPassword;
  // The settings page sends newPassword. password stays accepted.
  const next = readNewPassword(record);
  if (typeof next !== "string") return next;
  return { currentPassword, password: next };
}

function readNewPassword(record: Record<string, unknown>): string | { error: string } {
  const raw = "newPassword" in record ? record.newPassword : record.password;
  if (typeof raw !== "string" || raw.length === 0) return { error: "请填写新密码" };
  if (raw.length < 8 || raw.length > 256) return { error: "新密码需要 8 到 256 个字符" };
  return raw;
}

function readProfileUsername(value: unknown): { username: string } | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "请求体无效" };
  const raw = (value as Record<string, unknown>).username;
  if (typeof raw !== "string") return { error: "请填写昵称" };
  const username = raw.trim();
  if (username === "") return { username: "" };
  if (!GITHUB_USERNAME_RE.test(username)) {
    return { error: "昵称需为 1 到 39 位字母、数字或连字符，且不能以连字符开头或结尾" };
  }
  return { username };
}

function decodePart(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

