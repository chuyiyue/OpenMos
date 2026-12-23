// Panel REST for the extras board: apps （应用页签）, skills and apis
// (Skills / API 页签）. The caller in index.ts has already checked the
// admin session; writes pass the same cross-site mutation gate as the
// registry routes.

import { repoCutoverOn, repoDelete, repoGetEntity, repoListEntities, repoWrite, repoWriteGate } from "./repo-storage";
import { isCrossSite, json, methodNotAllowed, mutationGate, readJsonBody, readJsonLimited, wrap } from "./http";
import type { Env, WaitCtx } from "./env";
import {
  createApi,
  createApp,
  createSkill,
  deleteApi,
  deleteApp,
  deleteSkill,
  ExtraError,
  listApis,
  listApps,
  listSkills,
  updateApi,
  updateApp,
  updateSkill,
} from "./extras";
import { logOp, panelActor } from "./oplog";

const MAX_BODY_BYTES = 64 * 1024;

// ---------------------------------------------------------------------------
// 切读（线 C）：skill 域 cutover 打开时，Skills 页签的集合/新增/编辑/删除走
// 仓库（skills/<safeId>.md），D1 的 skills 旧表不再读写。apps 与 apis 不在本轮
// 四域里，保持 D1。
//
// 仓库文件字段：id/name/description/status/version/used_by/group_id/created_at/
// updated_at，正文=content。skills 表的 source 列不在仓库里，读路径按 null
// 补齐（skillSummary 会原样带出 source）；写路径不接受它，也不伪造。
// 分组（scope=mcp 的 groups）本轮没切读，所以 group_id 只做非空校验，不做存在
// 性检查——与 D1 路的区别记在 REPORT 里。

function skillNum(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

// 仓库行 → SkillRow 形状：source 补 null，其余列原样。
function skillRepoRow(row: Record<string, any>, now: number): Record<string, any> {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    description: typeof row.description === "string" ? row.description : "",
    source: null,
    content: typeof row.content === "string" ? row.content : "",
    status: typeof row.status === "string" && row.status ? row.status : "enabled",
    version: typeof row.version === "string" ? row.version : row.version == null ? "" : String(row.version),
    used_by: typeof row.used_by === "string" ? row.used_by : "",
    group_id: typeof row.group_id === "string" && row.group_id ? row.group_id : null,
    created_at: skillNum(row.created_at, now),
    updated_at: skillNum(row.updated_at, now),
  };
}

function skillWriteRow(row: Record<string, any>): Record<string, any> {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    description: typeof row.description === "string" ? row.description : "",
    status: typeof row.status === "string" && row.status ? row.status : "enabled",
    version: typeof row.version === "string" ? row.version : row.version == null ? "" : String(row.version),
    used_by: typeof row.used_by === "string" ? row.used_by : "",
    group_id: typeof row.group_id === "string" && row.group_id ? row.group_id : null,
    created_at: skillNum(row.created_at, Date.now()),
    updated_at: skillNum(row.updated_at, Date.now()),
    content: typeof row.content === "string" ? row.content : "",
  };
}

async function skillRepoRows(env: Env): Promise<Record<string, any>[]> {
  const now = Date.now();
  return ((await repoListEntities(env, "skill")) ?? []).map((row) => skillRepoRow(row, now));
}

// 入参清洗与 extras.ts 的 readName / readOptionalText / readStatus 同口径、
// 同文案（那几个函数不导出）。
function readSkillName(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new ExtraError(400, "请填写名称");
  const name = value.trim();
  if (name.length > 64) throw new ExtraError(400, "名称太长");
  return name;
}

function readSkillText(input: Record<string, unknown>, key: string, max: number, label: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(input, key)) return undefined;
  const value = input[key];
  if (value == null) return "";
  if (typeof value !== "string") throw new ExtraError(400, label + "格式不正确");
  const text = value.trim();
  if (text.length > max) throw new ExtraError(400, label + "太长");
  return text;
}

function readSkillStatus(input: Record<string, unknown>): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(input, "status")) return undefined;
  const value = input.status;
  if (value !== "enabled" && value !== "disabled") throw new ExtraError(400, "状态不正确");
  return value;
}

function readSkillGroupId(input: Record<string, unknown>): string | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(input, "group_id")) return undefined;
  const value = input.group_id;
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new ExtraError(400, "分组不正确");
  return value.trim() || null;
}

function newSkillId(): string {
  return "skill_" + crypto.randomUUID().replace(/-/g, "");
}

async function repoCreateSkill(env: Env, input: Record<string, unknown>, actor: string, now: number): Promise<Record<string, any>> {
  const row = skillWriteRow({
    id: newSkillId(),
    name: readSkillName(input.name),
    description: readSkillText(input, "description", 300, "说明") ?? "",
    status: readSkillStatus(input) ?? "enabled",
    version: readSkillText(input, "version", 32, "版本") ?? "",
    used_by: readSkillText(input, "used_by", 120, "引用") ?? "",
    group_id: readSkillGroupId(input) ?? null,
    created_at: now,
    updated_at: now,
    content: readSkillText(input, "content", 20000, "正文") ?? "",
  });
  // source 是 D1 的列，仓库不存：入参给了就照旧校验格式，不落盘。
  readSkillText(input, "source", 64, "来源");
  await repoWrite(env, "skill", row, actor);
  return skillRepoRow(row, now);
}

async function repoUpdateSkill(
  env: Env,
  current: Record<string, any>,
  input: Record<string, unknown>,
  actor: string,
  now: number,
): Promise<Record<string, any>> {
  const next: Record<string, any> = { ...current };
  if (Object.prototype.hasOwnProperty.call(input, "name")) next.name = readSkillName(input.name);
  const description = readSkillText(input, "description", 300, "说明");
  if (description !== undefined) next.description = description;
  const content = readSkillText(input, "content", 20000, "正文");
  if (content !== undefined) next.content = content;
  const version = readSkillText(input, "version", 32, "版本");
  if (version !== undefined) next.version = version;
  const usedBy = readSkillText(input, "used_by", 120, "引用");
  if (usedBy !== undefined) next.used_by = usedBy;
  const status = readSkillStatus(input);
  if (status !== undefined) next.status = status;
  const groupId = readSkillGroupId(input);
  if (groupId !== undefined) next.group_id = groupId;
  readSkillText(input, "source", 64, "来源");
  const row = skillWriteRow({ ...next, created_at: current.created_at, updated_at: now });
  await repoWrite(env, "skill", row, actor);
  return skillRepoRow(row, now);
}

export async function handleExtrasRequest(request: Request, env: Env, ctx: WaitCtx, path: string): Promise<Response | null> {
  void ctx;
  // Skills 写接口与其他三个域共用同一个仓库闸：切读开着但仓库没 ready 时
  // 写请求被挡住，不让它落进 D1 旧表。
  if (path.startsWith("/api/extras/skills") && request.method.toUpperCase() !== "GET") {
    const gate = await repoWriteGate(env);
    if (gate) return gate;
  }
  if (path === "/api/extras/apps") return appsCollection(request, env);
  if (path === "/api/extras/skills") return skillsCollection(request, env);
  if (path === "/api/extras/apis") return apisCollection(request, env);
  const app = /^\/api\/extras\/apps\/([A-Za-z0-9_-]+)$/.exec(path);
  if (app && app[1]) return appOne(request, env, app[1]);
  const skill = /^\/api\/extras\/skills\/([A-Za-z0-9_-]+)$/.exec(path);
  if (skill && skill[1]) return skillOne(request, env, skill[1]);
  const apiRow = /^\/api\/extras\/apis\/([A-Za-z0-9_-]+)$/.exec(path);
  if (apiRow && apiRow[1]) return apiOne(request, env, apiRow[1]);
  return null;
}

function groupFilter(request: Request): string | null {
  const value = new URL(request.url).searchParams.get("group_id");
  return value ? value : null;
}

// ---------------------------------------------------------------------------
// Apps

async function appsCollection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return wrap(async () => json({ ok: true, apps: await listApps(env.DB) }), "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const created = await createApp(env.DB, body.value, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "应用",
        action: "添加",
        targetId: created.id,
        targetName: created.name,
        text: `添加了应用「${created.name}」`,
      });
      return json({ ok: true, app: created }, 201);
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, POST");
}

async function appOne(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const updated = await updateApp(env.DB, id, body.value, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "应用",
        action: "修改",
        targetId: id,
        targetName: updated.name,
        text: `修改了应用「${updated.name}」`,
      });
      return json({ ok: true, app: updated });
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    return wrap(async () => {
      const before = (await listApps(env.DB)).find((row) => row.id === id);
      await deleteApp(env.DB, id);
      const name = before?.name ?? id;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "应用",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了应用「${name}」`,
      });
      return json({ ok: true });
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("PATCH, DELETE");
}

// ---------------------------------------------------------------------------
// Skills

async function skillsCollection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const groupId = groupFilter(request);
    const repoRows = await repoListEntities(env, "skill");
    if (repoRows !== null) {
      // 读序与 listSkills 一致：created_at 升序；group_id 过滤同口径。
      const skills = (await skillRepoRows(env))
        .filter((row) => (groupId ? row.group_id === groupId : true))
        .sort((a, b) => (a.created_at !== b.created_at ? a.created_at - b.created_at : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return json({ ok: true, skills });
    }
    return wrap(async () => json({ ok: true, skills: await listSkills(env.DB, groupId) }), "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    if (await repoCutoverOn(env, "skill")) {
      const actor = await panelActor(request, env);
      const created = await repoCreateSkill(env, body.value as Record<string, unknown>, actor, Date.now());
      await logOp(env.DB, {
        actor,
        module: "Skills",
        action: "添加",
        targetId: created.id,
        targetName: created.name,
        text: `添加了Skills「${created.name}」`,
      });
      return json({ ok: true, skill: created }, 201);
    }
    return wrap(async () => {
      const created = await createSkill(env.DB, body.value, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Skills",
        action: "添加",
        targetId: created.id,
        targetName: created.name,
        text: `添加了Skills「${created.name}」`,
      });
      return json({ ok: true, skill: created }, 201);
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, POST");
}

async function skillOne(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    const repoRow = await repoGetEntity(env, "skill", id);
    if (repoRow !== undefined) {
      if (!repoRow) throw new ExtraError(404, "技能不存在");
      const actor = await panelActor(request, env);
      const updated = await repoUpdateSkill(env, skillRepoRow(repoRow, Date.now()), body.value as Record<string, unknown>, actor, Date.now());
      await logOp(env.DB, {
        actor,
        module: "Skills",
        action: "修改",
        targetId: id,
        targetName: updated.name,
        text: `修改了Skills「${updated.name}」`,
      });
      return json({ ok: true, skill: updated });
    }
    return wrap(async () => {
      const updated = await updateSkill(env.DB, id, body.value, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Skills",
        action: "修改",
        targetId: id,
        targetName: updated.name,
        text: `修改了Skills「${updated.name}」`,
      });
      return json({ ok: true, skill: updated });
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const repoRow = await repoGetEntity(env, "skill", id);
    if (repoRow !== undefined) {
      if (!repoRow) throw new ExtraError(404, "技能不存在");
      const actor = await panelActor(request, env);
      await repoDelete(env, "skill", id, actor);
      const name = String(repoRow.name ?? id);
      await logOp(env.DB, {
        actor,
        module: "Skills",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了Skills「${name}」`,
      });
      return json({ ok: true });
    }
    return wrap(async () => {
      const before = (await listSkills(env.DB, null)).find((row) => row.id === id);
      await deleteSkill(env.DB, id);
      const name = before?.name ?? id;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "Skills",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了Skills「${name}」`,
      });
      return json({ ok: true });
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("PATCH, DELETE");
}

// ---------------------------------------------------------------------------
// APIs

async function apisCollection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const groupId = groupFilter(request);
    return wrap(async () => json({ ok: true, apis: await listApis(env.DB, groupId) }), "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const created = await createApi(env.DB, body.value, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "API",
        action: "添加",
        targetId: created.id,
        targetName: created.name,
        text: `添加了API「${created.name}」`,
      });
      return json({ ok: true, api: created }, 201);
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, POST");
}

async function apiOne(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const updated = await updateApi(env.DB, id, body.value, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "API",
        action: "修改",
        targetId: id,
        targetName: updated.name,
        text: `修改了API「${updated.name}」`,
      });
      return json({ ok: true, api: updated });
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    return wrap(async () => {
      const before = (await listApis(env.DB, null)).find((row) => row.id === id);
      await deleteApi(env.DB, id);
      const name = before?.name ?? id;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "API",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了API「${name}」`,
      });
      return json({ ok: true });
    }, "暂时无法读写这些条目。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("PATCH, DELETE");
}
