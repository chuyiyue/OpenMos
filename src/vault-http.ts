// Panel routes run after the administrator session check in index.ts.
import { handleGatewayUsage } from "./gateway-usage";
import { isCrossSite, json, readJsonBody } from "./http";
import { handleVaultAuth } from "./vault-auth-http";
import type { Env, WaitCtx } from "./env";
import {
  VaultError,
  createEntry,
  createGateway,
  createGroup,
  deleteEntry,
  deleteGateway,
  deleteGroup,
  entryPublic,
  gatewayPublic,
  groupPublic,
  listEntries,
  listGateways,
  listGroups,
  reorderGroups,
  updateGroup,
  revealSecret,
  updateEntry,
  updateGateway,
  vaultKey,
} from "./vault";
import { listTotpCodes, listTotpEntries, totpPublic } from "./vault-totp";
import { logOp, panelActor } from "./oplog";

const MAX_BODY_BYTES = 64 * 1024;

export async function handleVaultRequest(request: Request, env: Env, ctx: WaitCtx, path: string): Promise<Response | null> {
  void ctx;
  if (request.method.toUpperCase() !== "GET" && isCrossSite(request)) {
    return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  }
  try {
    if (path === "/api/vault/entries") return await entries(request, env);
    const entryOne = /^\/api\/vault\/entries\/([A-Za-z0-9_-]+)$/.exec(path);
    if (entryOne && entryOne[1]) return await entryOneHandler(request, env, entryOne[1]);
    if (path === "/api/vault/gateway-usage") return await handleGatewayUsage(request, env);
    if (path === "/api/vault/gateways") return await gateways(request, env);
    const gatewayOne = /^\/api\/vault\/gateways\/([A-Za-z0-9_-]+)$/.exec(path);
    if (gatewayOne && gatewayOne[1]) return await gatewayOneHandler(request, env, gatewayOne[1]);
    if (path === "/api/vault/groups") return await groups(request, env);
    if (path === "/api/vault/groups/reorder") return await groupReorder(request, env);
    const groupOne = /^\/api\/vault\/groups\/([A-Za-z0-9_-]+)$/.exec(path);
    if (groupOne && groupOne[1]) return await groupOneHandler(request, env, groupOne[1]);
    if (path === "/api/vault/reveal") return await reveal(request, env);
    if (path.startsWith("/api/vault/auth/")) return await handleVaultAuth(request, env, path);
    if (request.method === "GET" && path === "/api/vault/totp") {
      return json({ ok: true, entries: (await listTotpEntries(env.DB)).map(totpPublic),
        vaultKeySet: vaultKey(env).state === "on" });
    }
    if (request.method === "GET" && path === "/api/vault/totp/codes") return await totpCodes(request, env);
    if (path === "/api/vault/totp" || path.startsWith("/api/vault/totp/")) return legacyReadOnly();
    return null;
  } catch (error) {
    // VaultError may carry machine-readable detail (duplicate id/issuer on a
    // 409, key-state code on a 503); merge it into the error body.
    if (error instanceof VaultError) {
      return json({ ok: false, error: error.message, ...(error.detail ?? {}) }, error.status);
    }
    throw error;
  }
}

// 导入接口的请求体上限放宽到 512 KB（与解析层一致），其余接口仍是 64 KB。
async function entries(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return json({ ok: true, entries: (await listEntries(env.DB)).map(entryPublic) });
  }
  if (method === "POST") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const created = await createEntry(env.DB, env, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "保险库",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了保险库条目「${created.name}」`,
    });
    return json({ ok: true, entry: entryPublic(created) }, 201);
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET, POST" });
}

async function entryOneHandler(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH" || method === "PUT") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const updated = await updateEntry(env.DB, env, id, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "保险库",
      action: "修改",
      targetId: id,
      targetName: updated.name,
      text: `修改了保险库条目「${updated.name}」`,
    });
    return json({ ok: true, entry: entryPublic(updated) });
  }
  if (method === "DELETE") {
    const deleted = await deleteEntry(env.DB, id);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "保险库",
      action: "删除",
      targetId: id,
      targetName: deleted.name,
      text: `删除了保险库条目「${deleted.name}」`,
    });
    return json({ ok: true, entry: entryPublic(deleted) });
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "PATCH, DELETE" });
}

async function gateways(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return json({ ok: true, gateways: (await listGateways(env.DB)).map(gatewayPublic) });
  }
  if (method === "POST") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const created = await createGateway(env.DB, env, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "保险库",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了模型网关「${created.name}」`,
    });
    return json({ ok: true, gateway: gatewayPublic(created) }, 201);
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET, POST" });
}

async function gatewayOneHandler(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH" || method === "PUT") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const updated = await updateGateway(env.DB, env, id, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "保险库",
      action: "修改",
      targetId: id,
      targetName: updated.name,
      text: `修改了模型网关「${updated.name}」`,
    });
    return json({ ok: true, gateway: gatewayPublic(updated) });
  }
  if (method === "DELETE") {
    const deleted = await deleteGateway(env.DB, id);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "保险库",
      action: "删除",
      targetId: id,
      targetName: deleted.name,
      text: `删除了模型网关「${deleted.name}」`,
    });
    return json({ ok: true, gateway: gatewayPublic(deleted) });
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "PATCH, DELETE" });
}

async function groups(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return json({ ok: true, groups: (await listGroups(env.DB)).map(groupPublic) });
  }
  if (method === "POST") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const created = await createGroup(env.DB, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了保险库分组「${created.name}」`,
    });
    return json({ ok: true, group: groupPublic(created) }, 201);
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET, POST" });
}

async function groupReorder(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  await reorderGroups(env.DB, body["ids"]);
  await logOp(env.DB, {
    actor: await panelActor(request, env),
    module: "分组",
    action: "修改",
    text: "调整了保险库分组顺序",
  });
  return json({ ok: true });
}

async function groupOneHandler(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH" || method === "PUT") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const updated = await updateGroup(env.DB, id, body);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "修改",
      targetId: id,
      targetName: updated.name,
      text: `把保险库分组改名为「${updated.name}」`,
    });
    return json({ ok: true, group: groupPublic(updated) });
  }
  if (method === "DELETE") {
    const deleted = await deleteGroup(env.DB, id);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "删除",
      targetId: id,
      targetName: deleted.name,
      text: `删除了保险库分组「${deleted.name}」`,
    });
    return json({ ok: true, group: groupPublic(deleted) });
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "PATCH, DELETE" });
}

async function reveal(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  if (body.kind === "totp") return legacyReadOnly();
  const result = await revealSecret(env.DB, env, body, Date.now(), {
    panel: await panelActor(request, env),
    // 面板路径没有 Agent 归属。
    agent: null,
  });
  return json({ ok: true, reveal: result });
}

// ---- 验证码（TOTP） ---------------------------------------------------------

function legacyReadOnly() {
  return json({ ok: false, error: "验证码已切换到 Auth，遗留条目只能查看当前码" }, 410);
}

async function totpCodes(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET" });
  }
  const now = Date.now();
  const id = new URL(request.url).searchParams.get("id");
  const entries = await listTotpCodes(env.DB, env, now, id);
  // json() 已经带 cache-control: no-store：验证码不能被任何缓存留住。
  return json({ ok: true, serverNow: now, entries: entries.map(({ id, code, remaining }) => ({ id, code, remaining })) });
}
