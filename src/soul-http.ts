import { repoCutoverOn, repoDelete, repoGetEntity, repoListEntities, repoWrite, repoWriteGate } from "./repo-storage";
// Panel REST for the Soul tab. The caller in index.ts has already checked
// the admin session; mutations additionally pass the cross-site gate, same
// as the registry and calendar boards.

import { isCrossSite, json, methodNotAllowed, readJsonBody, readJsonLimited, wrap } from "./http";
import type { Env, WaitCtx } from "./env";
import {
  SoulError,
  approveSoulVersion,
  createSoul,
  deleteSoul,
  deleteSoulVersion,
  getSoulById,
  listSouls,
  listVersions,
  moveSoulVersion,
  rejectSoulVersion,
  rollbackSoul,
  soulDetail,
  soulFullView,
  soulSummary,
  soulVersionPublic,
  updateSoul,
  updateSoulVersion,
} from "./soul";
import { logOp, panelActor } from "./oplog";
import { newIdHex } from "./util";

const MAX_BODY_BYTES = 512 * 1024; // Persona documents can be long.
const ACTOR = "user";

export async function handleSoulRequest(request: Request, env: Env, ctx: WaitCtx, path: string): Promise<Response | null> {
  void ctx;
  if (request.method.toUpperCase() !== "GET" && isCrossSite(request)) {
    return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  }
  if (path.startsWith("/api/soul") && request.method.toUpperCase() !== "GET") { const gate = await repoWriteGate(env); if (gate) return gate; }
  if (path === "/api/soul") return collection(request, env);
  const versionMove = /^\/api\/soul\/([A-Za-z0-9_-]+)\/versions\/(\d+)\/move$/.exec(path);
  if (versionMove && versionMove[1] && versionMove[2]) return versionMoveRoute(request, env, versionMove[1], versionMove[2]);
  const versionApprove = /^\/api\/soul\/([A-Za-z0-9_-]+)\/versions\/(\d+)\/approve$/.exec(path);
  if (versionApprove && versionApprove[1] && versionApprove[2]) return versionApproveRoute(request, env, versionApprove[1], versionApprove[2]);
  const versionReject = /^\/api\/soul\/([A-Za-z0-9_-]+)\/versions\/(\d+)\/reject$/.exec(path);
  if (versionReject && versionReject[1] && versionReject[2]) return versionRejectRoute(request, env, versionReject[1], versionReject[2]);
  const versionOne = /^\/api\/soul\/([A-Za-z0-9_-]+)\/versions\/(\d+)$/.exec(path);
  if (versionOne && versionOne[1] && versionOne[2]) return versionOneRoute(request, env, versionOne[1], versionOne[2]);
  const versions = /^\/api\/soul\/([A-Za-z0-9_-]+)\/versions$/.exec(path);
  if (versions && versions[1]) return versionsRoute(request, env, versions[1]);
  const rollback = /^\/api\/soul\/([A-Za-z0-9_-]+)\/rollback$/.exec(path);
  if (rollback && rollback[1]) return rollbackRoute(request, env, rollback[1]);
  const one = /^\/api\/soul\/([A-Za-z0-9_-]+)$/.exec(path);
  if (one && one[1]) return oneRoute(request, env, one[1]);
  return null;
}


// ---------------------------------------------------------------------------
// 切读（线 C）：soul 域 cutover 打开时，面板的 Soul 列表/详情/新建/保存/删除
// 走仓库（soul/<safeId>/index.md），D1 的 souls 旧表不再读写。
//
// 版本历史（soul_versions：草稿批准、回滚、版本改名/删除/排序）的数据不在仓
// 库里，仓库文件只保留「当前版」。所以：
//   - 列表读接口返回与仓库当前版一致的最小结果（本文档即 v{version}），
//     形状与 D1 的版本列表同构，前端不用改；
//   - 写类版本操作无法等价实现，返回明确错误，不假装成功。
// 切读关着时 repoListEntities 返回 null，下面每一条都原样走 D1 老路。

const SOUL_VERSION_UNSUPPORTED = "仓库模式下 Soul 版本历史暂不支持，请先在设置里把 Soul 切回 D1";

function soulCutoverError(message: string): Response {
  return json({ ok: false, error: message, code: "repository_mode_unsupported" }, 409);
}

function soulNum(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

// 仓库行 → 与 SoulRow 同形状的行：soulSummary/soulDetail/soulFullView 只读
// id / agent_name / version / created_at / updated_at / content 六列。
function soulRepoRow(row: Record<string, any>, now: number): Record<string, any> {
  return {
    id: String(row.id),
    agent_name: typeof row.agent_name === "string" ? row.agent_name : "",
    content: typeof row.content === "string" ? row.content : "",
    version: Math.max(0, soulNum(row.version, 1)),
    ai_status: null,
    ai_summary: null,
    created_at: soulNum(row.created_at, now),
    updated_at: soulNum(row.updated_at, now),
  };
}

// 写回仓库的行：只放 encodeEntity(soul) 认识的字段。encodeEntity 会在这里挑
// id / agent_name / version / created_at / updated_at，正文取 content。
function soulWriteRow(row: Record<string, any>): Record<string, any> {
  return {
    id: String(row.id),
    agent_name: String(row.agent_name ?? ""),
    version: Math.max(1, soulNum(row.version, 1)),
    created_at: soulNum(row.created_at, Date.now()),
    updated_at: soulNum(row.updated_at, Date.now()),
    content: typeof row.content === "string" ? row.content : "",
  };
}

// 一个 Soul 在当前状态下应有的最小版本列表：仓库只有当前版，就是版本号等于
// souls.version 的那一行，字段与 soulVersionPublic/D1 的版本行同构。
function soulCurrentVersionView(row: Record<string, any>): Record<string, unknown> {
  return {
    version: soulNum(row.version, 1),
    content: typeof row.content === "string" ? row.content : "",
    source: "panel",
    actor: null,
    created_at: soulNum(row.updated_at, Date.now()),
    label: null,
    sort_order: 0,
    status: "active",
  };
}

function readSoulAgentName(value: unknown): string {
  if (typeof value !== "string") throw new SoulError(400, "请填写 Agent 名");
  const name = value.trim();
  if (!name || name.length > 80) throw new SoulError(400, "Agent 名需要 1 到 80 个字符");
  return name;
}

function readSoulContent(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new SoulError(400, "内容格式不正确");
  if (value.length > 256 * 1024) throw new SoulError(400, "内容过长");
  return value;
}

async function repoCreateSoul(env: Env, body: Record<string, unknown>, now: number): Promise<Record<string, any>> {
  const agentName = readSoulAgentName(body.agent_name);
  const content = readSoulContent(body.content);
  const rows = (await repoListEntities(env, "soul")) ?? [];
  if (rows.some((row) => String(row.agent_name ?? "") === agentName)) {
    throw new SoulError(409, "这个 Agent 已经有 Soul，不能重复新建");
  }
  const row = soulWriteRow({ id: newIdHex("soul_"), agent_name: agentName, content, version: 1, created_at: now, updated_at: now });
  await repoWrite(env, "soul", row, ACTOR);
  return soulRepoRow(row, now);
}

// 重命名不改版本号，改正文一定 +1（与 updateSoul 的口径一致）。仓库文件没有
// 单独的版本历史，所以「新版本」直接成为当前版。
async function repoUpdateSoul(
  env: Env,
  current: Record<string, any>,
  body: Record<string, unknown>,
  actor: string,
  now: number,
): Promise<Record<string, any>> {
  let agentName = String(current.agent_name ?? "");
  if (body.agent_name !== undefined) {
    agentName = readSoulAgentName(body.agent_name);
    if (agentName !== current.agent_name) {
      const rows = (await repoListEntities(env, "soul")) ?? [];
      if (rows.some((row) => row.id !== current.id && String(row.agent_name ?? "") === agentName)) {
        throw new SoulError(409, "这个 Agent 名已经被占用");
      }
    }
  }
  const hasContent = body.content !== undefined;
  const content = hasContent ? readSoulContent(body.content) : String(current.content ?? "");
  const contentChanged = hasContent && content !== current.content;
  const row = soulWriteRow({
    ...current,
    agent_name: agentName,
    content,
    version: soulNum(current.version, 1) + (contentChanged ? 1 : 0),
    updated_at: now,
  });
  await repoWrite(env, "soul", row, actor);
  return soulRepoRow(row, now);
}

async function collection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const repoRows = await repoListEntities(env, "soul");
    if (repoRows !== null) {
      // 列表读序与 listSouls 一致：updated_at 降序，同时间按 id 升序。
      const now = Date.now();
      const souls = repoRows
        .map((row) => soulRepoRow(row, now))
        .sort((a, b) => (b.updated_at !== a.updated_at ? b.updated_at - a.updated_at : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return json({ ok: true, souls: souls.map(soulSummary) });
    }
    return wrap(async () => json({ ok: true, souls: (await listSouls(env.DB)).map(soulSummary) }), "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  if (method === "POST") {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    if (await repoCutoverOn(env, "soul")) {
      const created = await repoCreateSoul(env, body.value as Record<string, unknown>, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "添加",
        targetId: created.id,
        targetName: created.agent_name,
        text: `添加了 Soul（${created.agent_name}）`,
      });
      return json({ ok: true, soul: soulDetail(created as any) }, 201);
    }
    return wrap(async () => {
      const created = await createSoul(env.DB, body.value, ACTOR, "panel", Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "添加",
        targetId: created.id,
        targetName: created.agent_name,
        text: `添加了 Soul（${created.agent_name}）`,
      });
      return json({ ok: true, soul: soulDetail(created) }, 201);
    }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, POST");
}

async function oneRoute(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const repoRow = await repoGetEntity(env, "soul", id);
    if (repoRow !== undefined) {
      if (!repoRow) return json({ ok: false, error: "Soul 不存在" }, 404);
      // 分段与核心记忆都不在仓库里：sections 为 null（未分段），core_memories
      // 为空表，与 D1 路「未分段 / 没置顶记忆」时的形状一致。
      const row = soulRepoRow(repoRow, Date.now());
      return json({
        ok: true,
        soul: { ...soulDetail(row as any), sections: null, core_memories: [] },
      });
    }
    return wrap(async () => {
      const row = await getSoulById(env.DB, id);
      if (!row) return json({ ok: false, error: "Soul 不存在" }, 404);
      return json({ ok: true, soul: await soulFullView(env.DB, row, Date.now()) });
    }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  if (method === "PATCH") {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    const repoRow = await repoGetEntity(env, "soul", id);
    if (repoRow !== undefined) {
      if (!repoRow) return json({ ok: false, error: "Soul 不存在" }, 404);
      const updated = await repoUpdateSoul(env, soulRepoRow(repoRow, Date.now()), body.value as Record<string, unknown>, ACTOR, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "修改",
        targetId: id,
        targetName: updated.agent_name,
        text: `修改了 Soul（${updated.agent_name}）`,
      });
      return json({ ok: true, soul: soulDetail(updated as any) });
    }
    return wrap(async () => {
      const updated = await updateSoul(env.DB, id, body.value, ACTOR, "panel", Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "修改",
        targetId: id,
        targetName: updated.agent_name,
        text: `修改了 Soul（${updated.agent_name}）`,
      });
      return json({ ok: true, soul: soulDetail(updated) });
    }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  if (method === "DELETE") {
    const repoRow = await repoGetEntity(env, "soul", id);
    if (repoRow !== undefined) {
      if (!repoRow) return json({ ok: false, error: "Soul 不存在" }, 404);
      await repoDelete(env, "soul", id, ACTOR);
      const name = String(repoRow.agent_name ?? id);
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了 Soul（${name}）`,
      });
      return json({ ok: true });
    }
    return wrap(async () => {
      const before = await getSoulById(env.DB, id);
      await deleteSoul(env.DB, id, ACTOR, Date.now());
      const name = before?.agent_name ?? id;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了 Soul（${name}）`,
      });
      return json({ ok: true });
    }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, PATCH, DELETE");
}

function pathVersion(raw: string): number {
  if (!/^\d+$/.test(raw)) throw new SoulError(400, "请提供版本号");
  const version = Number(raw);
  if (!Number.isInteger(version) || version < 1) throw new SoulError(400, "请提供版本号");
  return version;
}

async function versionsRoute(request: Request, env: Env, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  const repoRow = await repoGetEntity(env, "soul", id);
  if (repoRow !== undefined) {
    if (!repoRow) return json({ ok: false, error: "Soul 不存在" }, 404);
    // 仓库里只有当前版：回一条与它一致的版本行（version = souls.version），
    // 形状与 D1 的 versions 列表同构，前端照常渲染一条。
    const row = soulRepoRow(repoRow, Date.now());
    return json({ ok: true, current_version: row.version, versions: [soulCurrentVersionView(row)] });
  }
  return wrap(async () => {
    const row = await getSoulById(env.DB, id);
    if (!row) return json({ ok: false, error: "Soul 不存在" }, 404);
    const versions = await listVersions(env.DB, id);
    return json({ ok: true, current_version: row.version, versions: versions.map(soulVersionPublic) });
  }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
}

async function versionOneRoute(request: Request, env: Env, id: string, rawVersion: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    if (await repoCutoverOn(env, "soul")) return soulCutoverError(SOUL_VERSION_UNSUPPORTED);
    return wrap(async () => {
      const version = pathVersion(rawVersion);
      const updated = await updateSoulVersion(env.DB, id, version, body.value, Date.now());
      if (updated.contentChanged) {
        const live = updated.version.version === updated.soul.version;
        await logOp(env.DB, {
          actor: await panelActor(request, env),
          module: "Soul",
          action: "修改",
          targetId: id,
          targetName: updated.soul.agent_name,
          text: live
            ? `修改了 Soul（${updated.soul.agent_name}）的当前版本 v${updated.version.version}`
            : `修改了 Soul（${updated.soul.agent_name}）的历史版本 v${updated.version.version}`,
        });
      }
      return json({ ok: true, version: soulVersionPublic(updated.version), soul: soulDetail(updated.soul) });
    }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  if (method === "DELETE") {
    if (await repoCutoverOn(env, "soul")) return soulCutoverError(SOUL_VERSION_UNSUPPORTED);
    return wrap(async () => {
      const version = pathVersion(rawVersion);
      const removed = await deleteSoulVersion(env.DB, id, version);
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Soul",
        action: "删除",
        targetId: id,
        targetName: removed.agentName,
        text: `删除了 Soul（${removed.agentName}）的历史版本 v${removed.version}`,
      });
      return json({ ok: true });
    }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("PATCH, DELETE");
}

async function versionMoveRoute(request: Request, env: Env, id: string, rawVersion: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) return body.response;
  if (await repoCutoverOn(env, "soul")) return soulCutoverError(SOUL_VERSION_UNSUPPORTED);
  return wrap(async () => {
    const version = pathVersion(rawVersion);
    const moved = await moveSoulVersion(env.DB, id, version, body.value.direction);
    return json({
      ok: true,
      current_version: moved.currentVersion,
      versions: moved.versions.map(soulVersionPublic),
    });
  }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
}

async function versionApproveRoute(request: Request, env: Env, id: string, rawVersion: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  if (await repoCutoverOn(env, "soul")) return soulCutoverError(SOUL_VERSION_UNSUPPORTED);
  return wrap(async () => {
    const version = pathVersion(rawVersion);
    const updated = await approveSoulVersion(env.DB, id, version, ACTOR, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Soul",
      action: "批准",
      targetId: id,
      targetName: updated.agent_name,
      text: `批准了 Soul（${updated.agent_name}）的待批准草稿 v${version}`,
    });
    return json({ ok: true, soul: soulDetail(updated) });
  }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
}

async function versionRejectRoute(request: Request, env: Env, id: string, rawVersion: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  if (await repoCutoverOn(env, "soul")) return soulCutoverError(SOUL_VERSION_UNSUPPORTED);
  return wrap(async () => {
    const version = pathVersion(rawVersion);
    const rejected = await rejectSoulVersion(env.DB, id, version, ACTOR, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Soul",
      action: "拒绝",
      targetId: id,
      targetName: rejected.agentName,
      text: `拒绝了 Soul（${rejected.agentName}）的待批准草稿 v${rejected.version}`,
    });
    return json({ ok: true });
  }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
}

async function rollbackRoute(request: Request, env: Env, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const body = await readJsonBody(request, MAX_BODY_BYTES);
  if (!body.ok) return body.response;
  if (await repoCutoverOn(env, "soul")) return soulCutoverError(SOUL_VERSION_UNSUPPORTED);
  return wrap(async () => {
    const updated = await rollbackSoul(env.DB, id, body.value.version, ACTOR, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Soul",
      action: "回滚",
      targetId: id,
      targetName: updated.agent_name,
      text: `把 Soul（${updated.agent_name}）回滚到旧版本`,
    });
    return json({ ok: true, soul: soulDetail(updated) });
  }, "暂时无法读写 Soul。请确认已经创建 D1 并应用迁移");
}
