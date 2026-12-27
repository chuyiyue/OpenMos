import { auditReveal } from "./oplog";
// 密码管理器真实连接管理面 REST（/api/password-managers/*）。
// 路由在管理员会话门之后（index.ts 已校验），写操作校验跨站请求。
// 审计一律脱敏：只记录连接名、服务商、主机名与状态，绝不记录凭据原文或令牌。

import type { Env } from "./env";
import { rejectsSensitiveWrite, json, methodNotAllowed, readJsonBody } from "./http";
import { vaultKeyOf } from "./machines";
import { logOp, panelActor } from "./oplog";
import {
  PasswordManagerError,
  checkPasswordManager,
  createPasswordManager,
  deletePasswordManager,
  disconnectPasswordManager,
  listPasswordManagers,
  revealPasswordManagerDetail,
  updatePasswordManager,
} from "./password-managers";

const PREFIX = "/api/password-managers";
const MAX_BODY_BYTES = 32 * 1024;

export async function handlePasswordManagersRequest(
  request: Request,
  env: Env,
  path: string,
): Promise<Response | null> {
  if (path !== PREFIX && !path.startsWith(PREFIX + "/")) return null;
  const method = request.method.toUpperCase();
  if (method !== "GET" && rejectsSensitiveWrite(request)) {
    return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  }
  const key = vaultKeyOf(env);
  try {
    if (path === PREFIX) {
      if (method === "GET") {
        const items = await listPasswordManagers(env.DB);
        return json({ ok: true, connections: items, vault_ready: key.state === "on" });
      }
      if (method === "POST") {
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!body.ok) return body.response;
        const created = await createPasswordManager(env.DB, key, body.value, Date.now());
        await logOp(env.DB, {
          actor: await panelActor(request, env),
          module: "保险库",
          action: "连接",
          targetId: created.id,
          targetName: created.name,
          text: `连接了密码管理器「${created.name}」（${created.provider} · ${created.host}）`,
        });
        return json({ ok: true, connection: created }, 201);
      }
      return methodNotAllowed("GET, POST");
    }

    const detailMatch = /^\/api\/password-managers\/(pm_[A-Za-z0-9]+)\/detail$/.exec(path);
    if (detailMatch && detailMatch[1]) {
      if (method !== "GET") return methodNotAllowed("GET");
      const detail = await revealPasswordManagerDetail(env.DB, key, detailMatch[1]);
      await auditReveal(env.DB, {
        actor: await panelActor(request, env),
        module: "保险库",
        action: "查看",
        targetId: detail.id,
        targetName: detail.name,
        text: `查看了密码管理器「${detail.name}」的完整连接凭据`,
      });
      return json({ ok: true, connection: detail });
    }

    const checkMatch = /^\/api\/password-managers\/(pm_[A-Za-z0-9]+)\/check$/.exec(path);
    if (checkMatch && checkMatch[1]) {
      if (method !== "POST") return methodNotAllowed("POST");
      const result = await checkPasswordManager(env.DB, key, checkMatch[1], Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "保险库",
        action: "测试",
        targetId: result.item.id,
        targetName: result.item.name,
        text: `校验了密码管理器「${result.item.name}」（${result.ok ? "成功" : "失败"}）`,
      });
      return json(
        result.ok
          ? { ok: true, connection: result.item }
          : { ok: false, error: result.error || "连接校验失败", connection: result.item },
        result.ok ? 200 : 502,
      );
    }

    const disconnectMatch = /^\/api\/password-managers\/(pm_[A-Za-z0-9]+)\/disconnect$/.exec(path);
    if (disconnectMatch && disconnectMatch[1]) {
      if (method !== "POST") return methodNotAllowed("POST");
      const item = await disconnectPasswordManager(env.DB, disconnectMatch[1], Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "保险库",
        action: "断开",
        targetId: item.id,
        targetName: item.name,
        text: `断开了密码管理器「${item.name}」`,
      });
      return json({ ok: true, connection: item });
    }

    const oneMatch = /^\/api\/password-managers\/(pm_[A-Za-z0-9]+)$/.exec(path);
    if (oneMatch && oneMatch[1]) {
      const id = oneMatch[1];
      if (method === "PATCH" || method === "PUT") {
        const body = await readJsonBody(request, MAX_BODY_BYTES);
        if (!body.ok) return body.response;
        const updated = await updatePasswordManager(env.DB, key, id, body.value, Date.now());
        await logOp(env.DB, {
          actor: await panelActor(request, env),
          module: "保险库",
          action: "修改",
          targetId: updated.id,
          targetName: updated.name,
          text: `更新了密码管理器「${updated.name}」（${updated.provider} · ${updated.host}）`,
        });
        return json({ ok: true, connection: updated });
      }
      if (method === "DELETE") {
        const deleted = await deletePasswordManager(env.DB, id);
        await logOp(env.DB, {
          actor: await panelActor(request, env),
          module: "保险库",
          action: "删除",
          targetId: deleted.id,
          targetName: deleted.name,
          text: `删除了密码管理器「${deleted.name}」`,
        });
        return json({ ok: true });
      }
      return methodNotAllowed("PATCH, DELETE");
    }

    return json({ ok: false, error: "未找到" }, 404);
  } catch (error) {
    if (error instanceof PasswordManagerError) {
      return json({ ok: false, error: error.message }, error.status);
    }
    return json({ ok: false, error: "暂时无法操作密码管理器连接" }, 503);
  }
}
