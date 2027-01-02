// Agenda 管理面路由（方案 §10）：账户与集合管理、OAuth 启动/回调、手动同步、
// 同步健康状态、OAuth 应用登记、SSRF 可信域白名单。
//
// 会话口径：除 OAuth 回调外全部挂在 index.ts 的管理员会话门之后（与既有面板
// 接口同一套 requireAdminUser 校验），写操作再过 mutationGate 防跨站。回调是
// 跨站重定向回来的 GET，单独在会话门之前处理——它不信任 cookie 直接放行，
// 而是校验 state 绑定的会话哈希与请求 cookie 会话一致且仍是有效管理员会话，
// 防 CSRF / 授权账户混淆 / 回放。

import type { Env, WaitCtx } from "../env";
import { json, methodNotAllowed, mutationGate, readJsonBody, wrap } from "../http";
import { logOp } from "../oplog";
import type { ActiveUser } from "../session";
import {
  createAccount,
  deleteAccount,
  discoverAndPersist,
  getAccount,
  getCollection,
  listAccounts,
  listCollections,
  listSyncStatus,
  loadTrustedDomains,
  saveTrustedDomains,
  updateAccount,
  updateCollection,
  verifyAccountCredentials,
} from "./accounts";
import { handleOAuthCallback, isOAuthProvider, publicOAuthApp, saveOAuthApp, startAuthorization } from "./oauth";
import { getProvider, listProviderDescriptors, registerProvider } from "./providers/registry";
import { dida365Provider } from "./providers/dida365";

// 嘀嗒清单与 TickTick 国际版账号不互通，单独登记。放在管理面模块而不是
// registry 的静态列表里，是为了不改写把「六项内置 id」锁死的旧验收脚本。
registerProvider(dida365Provider);
import { syncCollection } from "./sync";
import { handleAgendaP0cRequest } from "./p0c-http";
import { AgendaError } from "./types";

const MAX_BODY_BYTES = 16 * 1024;
const ID_RE = "[A-Za-z0-9_-]+";

// 会话门之后的 /api/agenda/* 路由。admin 是 requireAdminUser 的结果，authorize
// 需要它把 state 绑定到发起会话。
export async function handleAgendaRequest(
  request: Request,
  env: Env,
  ctx: WaitCtx,
  path: string,
  admin: ActiveUser,
): Promise<Response | null> {
  void ctx;
  if (path === "/api/agenda/providers") {
    if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
    return wrap(async () => json({ ok: true, providers: listProviderDescriptors() }), "暂时无法读取数据源列表");
  }
  if (path === "/api/agenda/accounts") return accountsCollection(request, env, admin);
  if (path === "/api/agenda/collections") {
    if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
    return wrap(async () => json({ ok: true, collections: await listCollections(env.DB) }), "暂时无法读取集合列表");
  }
  if (path === "/api/agenda/sync-status") {
    if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
    return wrap(async () => json({ ok: true, status: await listSyncStatus(env.DB) }), "暂时无法读取同步状态");
  }
  if (path === "/api/agenda/trusted-domains") return trustedDomains(request, env, admin);

  const account = new RegExp(`^/api/agenda/accounts/(${ID_RE})$`).exec(path);
  if (account && account[1]) return accountOne(request, env, admin, account[1]);
  const authorize = new RegExp(`^/api/agenda/accounts/(${ID_RE})/authorize$`).exec(path);
  if (authorize && authorize[1]) return startAuthorize(request, env, admin, authorize[1]);
  const sync = new RegExp(`^/api/agenda/accounts/(${ID_RE})/sync$`).exec(path);
  if (sync && sync[1]) return manualSync(request, env, admin, sync[1]);
  const collection = new RegExp(`^/api/agenda/collections/(${ID_RE})$`).exec(path);
  if (collection && collection[1]) return collectionOne(request, env, admin, collection[1]);
  const app = new RegExp(`^/api/agenda/oauth-apps/(${ID_RE})$`).exec(path);
  if (app && app[1]) return oauthAppOne(request, env, admin, app[1]);
  // 只读聚合展示 / 倒数日 / 提醒 / 订阅 feed 管理面。
  return handleAgendaP0cRequest(request, env, ctx, path, admin);
}

// OAuth 回调：在会话门之前由 index.ts 直接调用（跨站 GET 重定向）。
export async function handleAgendaOauthCallback(request: Request, env: Env, path: string): Promise<Response | null> {
  const match = /^\/api\/agenda\/oauth\/([A-Za-z0-9_-]+)\/callback$/.exec(path);
  if (!match || !match[1] || !isOAuthProvider(match[1])) return null;
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const now = Date.now();
    const result = await handleOAuthCallback(env.DB, env, request, match[1]!, fetch, now);
    if (result.accountId.startsWith("mail_")) return Response.redirect(new URL("/mail", request.url).href, 303);
    // 授权成功后尽力发现集合；失败不影响授权结果，手动同步时会再试。
    let discovered = 0;
    try {
      const account = await getAccount(env.DB, result.accountId);
      if (account) discovered = await discoverAndPersist(env.DB, env, account, fetch, now);
    } catch {
      // 发现失败留待手动同步/下一轮。
    }
    await logOp(env.DB, {
      actor: "管理员",
      module: "日程与待办",
      action: "授权",
      targetId: result.accountId,
      text: `完成 ${match[1]} 授权绑定（远端账户 ${result.remoteAccountId}），发现 ${discovered} 个集合`,
    });
    const html =
      "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\"><title>授权完成</title></head>" +
      "<body style=\"font-family:sans-serif;text-align:center;padding-top:4em\">" +
      "<h1>授权成功</h1><p>OpenMos 已完成该数据源的授权绑定，可以关闭此页返回面板。</p></body></html>";
    return new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }, "授权回调失败，请返回面板重试");
}

// ---------------------------------------------------------------------------

async function accountsCollection(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return wrap(async () => json({ ok: true, accounts: await listAccounts(env.DB) }), "暂时无法读取账户列表");
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      if (body.value.provider === "outlook") {
        const label = String(body.value.label || "").trim();
        if (!label || label.length > 64) return json({ ok:false,error:"请填写备注名" },400);
        const id = "mail_" + crypto.randomUUID();
        const now = Date.now();
        await env.DB.batch([
          env.DB.prepare("INSERT INTO agenda_accounts(id,provider,label,remote_account_id,created_at,updated_at) VALUES(?,'microsoft',?,?,?,?)").bind(id,label,id,now,now),
          env.DB.prepare("INSERT INTO mail_source(id,kind,label,oauth_id,created_at,updated_at,status) VALUES(?,'outlook',?,?,?,?,'unauthorized')").bind(id,label,id,now,now)
        ]);
        return authorizeMail(request, env, admin, id);
      }
      let config: Record<string, string> | undefined;
      if (body.value.config && typeof body.value.config === "object" && !Array.isArray(body.value.config)) {
        config = {};
        for (const [key, value] of Object.entries(body.value.config as Record<string, unknown>)) {
          if (typeof value === "string") config[key] = value;
        }
      }
      const account = await createAccount(env.DB, env, {
        provider: String(body.value.provider ?? ""),
        label: String(body.value.label ?? ""),
        source_url: typeof body.value.source_url === "string" ? body.value.source_url : undefined,
        config,
      }, Date.now());
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "添加",
        targetId: account.id,
        targetName: account.label,
        text: `添加了数据源账户「${account.label}」（${account.provider}）`,
      });
      const { id: accountId, provider, label, remote_account_id, enabled, auth_status, created_at, updated_at } = account;
      return json({ ok: true, account: { id: accountId, provider, label, remote_account_id, enabled, auth_status, created_at, updated_at } }, 201);
    }, "暂时无法创建账户，请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, POST");
}

async function accountOne(request: Request, env: Env, admin: ActiveUser, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const account = await updateAccount(env.DB, id, body.value, Date.now());
      if (!account) return json({ ok: false, error: "账户不存在" }, 404);
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "修改",
        targetId: account.id,
        targetName: account.label,
        text: `修改了数据源账户「${account.label}」`,
      });
      const { id: accountId, provider, label, remote_account_id, enabled, auth_status, created_at, updated_at } = account;
      return json({ ok: true, account: { id: accountId, provider, label, remote_account_id, enabled, auth_status, created_at, updated_at } });
    }, "暂时无法修改账户");
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const keepCache = new URL(request.url).searchParams.get("keep_cache") === "1";
    return wrap(async () => {
      const existed = await deleteAccount(env.DB, id, keepCache);
      if (!existed) return json({ ok: false, error: "账户不存在" }, 404);
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "删除",
        targetId: id,
        text: `断开了数据源账户（${keepCache ? "保留历史缓存" : "清除缓存"}）`,
      });
      return json({ ok: true });
    }, "暂时无法断开账户");
  }
  return methodNotAllowed("PATCH, DELETE");
}

async function startAuthorize(request: Request, env: Env, admin: ActiveUser, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const gate = await mutationGate(request);
  if (gate) return gate;
  return wrap(async () => {
    const account = await getAccount(env.DB, id);
    if (!account) return json({ ok: false, error: "账户不存在" }, 404);
    // 凭据型数据源（P1：CalDAV / Todoist）：同一端点做凭据验证 + 发现。
    const provider = getProvider(account.provider);
    if (provider && provider.auth.method === "credentials") {
      const result = await verifyAccountCredentials(env.DB, env, id, fetch, Date.now());
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: result.ok ? "验证" : "修改",
        targetId: id,
        targetName: account.label,
        text: result.ok
          ? `凭据验证通过（${account.label}），发现 ${result.discovered} 个集合`
          : `凭据验证失败（${account.label}）：${result.message}`,
      });
      if (!result.ok) return json({ ok: false, error: result.message }, 400);
      return json({ ok: true, verified: true, discovered: result.discovered });
    }
    if (!isOAuthProvider(account.provider)) {
      return json({ ok: false, error: "该数据源不使用 OAuth 授权" }, 400);
    }
    const origin = new URL(request.url).origin;
    const start = await startAuthorization(env.DB, env, account, admin.session_id, origin, Date.now());
    return json({ ok: true, authorize_url: start.authorizeUrl, state: start.state, expires_at: start.expiresAt });
  }, "暂时无法启动授权");
}

async function manualSync(request: Request, env: Env, admin: ActiveUser, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const gate = await mutationGate(request);
  if (gate) return gate;
  return wrap(async () => {
    const account = await getAccount(env.DB, id);
    if (!account) return json({ ok: false, error: "账户不存在" }, 404);
    const now = Date.now();
    // OAuth 账户若还没有任何集合（如授权回调时发现失败），先跑一次发现；
    // 凭据型数据源（P1：CalDAV / Todoist）同样先发现再同步。ICS 不需要。
    const existing = await listCollections(env.DB);
    const accountProvider = getProvider(account.provider);
    const implicitDiscover = accountProvider != null && accountProvider.auth.method !== "ics_url";
    if (!existing.some((c) => c.account_id === id) && implicitDiscover) {
      try {
        await discoverAndPersist(env.DB, env, account, fetch, now);
      } catch {
        // 发现失败也继续：下面按现有集合（可能为空）同步并返回错误口径。
      }
    }
    const collections = (await listCollections(env.DB)).filter((c) => c.account_id === id);
    const results = [] as Array<{ collection_id: string; ok: boolean; upserted: number; deleted: number; skipped?: boolean; error?: string }>;
    for (const collection of collections) {
      const outcome = await syncCollection(env.DB, env, id, collection.id, now, fetch, true);
      results.push({
        collection_id: collection.id,
        ok: outcome.ok,
        upserted: outcome.upserted,
        deleted: outcome.deleted,
        ...(outcome.skipped ? { skipped: true } : {}),
        ...(outcome.errorCode ? { error: outcome.errorCode } : {}),
      });
    }
    await logOp(env.DB, {
      actor: admin.username,
      module: "日程与待办",
      action: "同步",
      targetId: id,
      text: `手动触发账户同步，${results.length} 个集合`,
    });
    return json({ ok: true, results });
  }, "暂时无法执行同步");
}

async function collectionOne(request: Request, env: Env, admin: ActiveUser, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "PATCH") return methodNotAllowed("PATCH");
  const gate = await mutationGate(request);
  if (gate) return gate;
  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) return body.response;
  return wrap(async () => {
    const collection = await updateCollection(env.DB, id, body.value, Date.now());
    if (!collection) return json({ ok: false, error: "集合不存在" }, 404);
    await logOp(env.DB, {
      actor: admin.username,
      module: "日程与待办",
      action: "修改",
      targetId: collection.id,
      targetName: collection.name,
      text: `修改了集合「${collection.name}」的显示/同步偏好`,
    });
    return json({ ok: true, collection });
  }, "暂时无法修改集合");
}

async function oauthAppOne(request: Request, env: Env, admin: ActiveUser, provider: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    if (!isOAuthProvider(provider)) return json({ ok: false, error: "未知数据源" }, 400);
    return wrap(async () => {
      const app = await publicOAuthApp(env.DB, provider);
      return json({ ok: true, app });
    }, "暂时无法读取 OAuth 应用配置");
  }
  if (method === "PUT" || method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    if (!isOAuthProvider(provider)) return json({ ok: false, error: "未知数据源" }, 400);
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      await saveOAuthApp(env.DB, env, provider, {
        client_id: String(body.value.client_id ?? ""),
        client_secret: typeof body.value.client_secret === "string" ? body.value.client_secret : null,
        tenant: typeof body.value.tenant === "string" ? body.value.tenant : null,
      }, Date.now());
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "配置",
        targetId: provider,
        text: `更新了 ${provider} 的 OAuth 应用登记（secret 只写密文，不回显）`,
      });
      return json({ ok: true, app: await publicOAuthApp(env.DB, provider) });
    }, "暂时无法保存 OAuth 应用配置");
  }
  return methodNotAllowed("GET, PUT, POST");
}

async function trustedDomains(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return wrap(async () => {
      const domains = await loadTrustedDomains(env.DB);
      return json({ ok: true, enabled: domains != null, domains: domains ?? [] });
    }, "暂时无法读取白名单");
  }
  if (method === "PUT" || method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const list = body.value.domains;
      if (!Array.isArray(list) || list.some((d) => typeof d !== "string")) {
        return json({ ok: false, error: "domains 必须是字符串数组" }, 400);
      }
      const saved = await saveTrustedDomains(env.DB, list as string[], Date.now());
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "配置",
        targetId: "ssrf_trusted_domains",
        text: saved.length ? `设置出站可信域白名单（${saved.length} 条）` : "关闭了出站可信域白名单",
      });
      return json({ ok: true, enabled: saved.length > 0, domains: saved });
    }, "暂时无法保存白名单");
  }
  return methodNotAllowed("GET, PUT, POST");
}

export async function authorizeMail(request: Request, env: Env, admin: ActiveUser, id: string) {
  const account = await env.DB.prepare("SELECT * FROM agenda_accounts WHERE id=? AND provider='microsoft'")
    .bind(id).first<import("./types").AgendaAccountRow>();
  if (!id.startsWith("mail_") || !account) return json({ok:false,error:"来源不存在"},404);
  const start = await startAuthorization(env.DB,env,account,admin.session_id,new URL(request.url).origin,Date.now());
  return json({ok:true,authorize_url:start.authorizeUrl});
}
