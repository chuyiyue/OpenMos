import { repoCutoverOn, repoDelete, repoGetEntity, repoListEntities, repoWrite, repoWriteGate } from "./repo-storage";
import type { Tag } from "./registry";
// Admin REST for the registry. The caller has already checked the session.

import { handleCloudMailAdmin } from "./cloudmail/admin";
import { isCrossSite, json, methodNotAllowed, mutationGate } from "./http";
import { getSidebarPinLimit, getSidebarWidgets } from "./settings";
import { overviewStatsFor } from "./overview-http";
import type { Env, WaitCtx } from "./env";
import {
  clearAgentAvatar,
  createAgent,
  createGroup,
  createServer,
  deleteGroup,
  deleteServer,
  deleteAgent,
  listAgents,
  listAudit,
  listGroups,
  listServers,
  listSidebarAgents,
  readPublicServer,
  getAgentAvatar,
  revealAgentToken,
  refreshServerSnapshot,
  renameGroup,
  reorderGroups,
  setAgentAvatar,
  rotateAgentToken,
  saveManualSnapshot,
  slugFromTitle,
  updateAgent,
  updateServer,
} from "./registry";
import { logOp, panelActor } from "./oplog";

const MAX_BODY_BYTES = 256 * 1024;

const GROUP_SCOPE_LABELS: Record<string, string> = { agent: "Agent", mcp: "MCP", skills: "Skills", api: "API", machines: "云主机" };

async function findGroup(env: Env, id: string): Promise<{ scope: string; name: string } | null> {
  for (const scope of ["agent", "mcp", "skills", "api", "machines"]) {
    try {
      const groups = await listGroups(env.DB, scope);
      const found = groups.find((group) => group.id === id);
      if (found) return { scope: found.scope, name: found.name };
    } catch {
      // A scope that fails to read just is not where this group lives.
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 切读（线 C）：mcp 域 cutover 打开时，面板的 MCP 集合与详情读仓库里
// 的 mcp/<safeId>.json，写路径走 repoWrite/repoDelete。
//
// 仓库文件只存公开字段（id/name/title/description/endpoint_url/transport/
// tags_json/category/summary/group_id/auth_type），密钥、启动配置、工具快照
// 这些 D1 列不在仓库里，也不进仓库（encodeEntity 的 mcp 白名单就把它们挡在
// 外面）。所以在仓库模式下：
//   - 详情里 launch_config_json / config_json / snapshot / snapshot_at /
//     snapshot_status 一律给 null 与 "none"，ai_status 给 "none"，不伪造；
//   - 手动填工具快照（PUT {snapshot_json}）与探活刷新（refresh-snapshot）
//     没有仓库列可写，返回明确错误；
//   - D1↔仓库之间的差异留成 REPORT 里的遗留项，不在本轮偷偷补列。
// 切读关着时 repoListEntities 返回 null，下面每一条都原样走 D1 老路。

const MCP_REPO_UNSUPPORTED = "仓库模式下 MCP 的快照与密钥类字段暂不支持，请先在设置里把 MCP 切回 D1";

function mcpCutoverError(message: string): Response {
  return json({ ok: false, error: message, code: "repository_mode_unsupported" }, 409);
}

function mcpNum(value: unknown, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? Math.floor(number) : fallback;
}

// 仓库行 → 与 D1 ServerRow 同形状的行，喂给下面的 publicServer() 得到同构
// 响应：没进仓库的列补 null / "none"，不猜。
function mcpServerRow(row: Record<string, any>, now: number): Record<string, any> {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    title: String(row.title ?? ""),
    description: typeof row.description === "string" ? row.description : "",
    endpoint_url: String(row.endpoint_url ?? ""),
    transport: String(row.transport ?? "http"),
    launch_config_json: null,
    auth_type: String(row.auth_type ?? "none"),
    config_json: null,
    tags_json: typeof row.tags_json === "string" ? row.tags_json : "[]",
    category: typeof row.category === "string" ? row.category : "",
    group_id: typeof row.group_id === "string" && row.group_id ? row.group_id : null,
    summary: typeof row.summary === "string" && row.summary ? row.summary : null,
    summary_source: typeof row.summary === "string" && row.summary ? "human" : null,
    status: typeof row.status === "string" && row.status ? row.status : "active",
    version: Math.max(1, mcpNum(row.version, 1)),
    ttl_seconds: 86400,
    snapshot_json: null,
    snapshot_at: null,
    snapshot_status: "none",
    snapshot_error: null,
    content_hash: "",
    ai_status: "none",
    created_at: mcpNum(row.created_at, now),
    updated_at: mcpNum(row.updated_at, now),
  };
}

// 写仓库的行：只放 encodeEntity(mcp) 的白名单字段，其余一律不带。
function mcpServerFile(row: Record<string, any>): Record<string, any> {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    title: String(row.title ?? ""),
    description: typeof row.description === "string" ? row.description : "",
    endpoint_url: String(row.endpoint_url ?? ""),
    transport: String(row.transport ?? "http"),
    tags_json: typeof row.tags_json === "string" ? row.tags_json : "[]",
    category: typeof row.category === "string" ? row.category : "",
    summary: typeof row.summary === "string" && row.summary ? row.summary : null,
    group_id: typeof row.group_id === "string" && row.group_id ? row.group_id : null,
    auth_type: String(row.auth_type ?? "none"),
  };
}

function asNum(value: unknown): number | null {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function tagsOf(raw: unknown): Tag[] {
  if (typeof raw !== "string" || !raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const tags: Tag[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const text = (item as { text?: unknown }).text;
    const source = (item as { source?: unknown }).source;
    if (typeof text !== "string") continue;
    const trimmed = text.trim();
    if (!trimmed || (source !== "human" && source !== "ai")) continue;
    tags.push({ text: trimmed.slice(0, 32), source });
  }
  return tags;
}

// registry.ts 的 toPublic() 不导出（本轮只改 http 层），这里按它的同一份口径
// 给面板装配公开形状：缺的列给 null / "none"，不猜。
function publicServer(row: Record<string, any>): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    description: row.description ?? "",
    endpoint_url: row.endpoint_url,
    transport: row.transport,
    launch_config_json: row.launch_config_json,
    auth_type: row.auth_type,
    config_json: row.config_json,
    tags: tagsOf(row.tags_json),
    category: row.category ?? "",
    group_id: row.group_id ?? null,
    summary: row.summary,
    summary_source: row.summary_source,
    status: row.status,
    version: asNum(row.version) ?? 1,
    ttl_seconds: asNum(row.ttl_seconds) ?? 86400,
    snapshot: row.snapshot_json ? { tools: [] } : null,
    snapshot_at: asNum(row.snapshot_at),
    snapshot_status: row.snapshot_status || "none",
    snapshot_error: row.snapshot_error ?? null,
    ai_status: row.ai_status || "pending",
    created_at: asNum(row.created_at) ?? 0,
    updated_at: asNum(row.updated_at) ?? 0,
  };
}

async function mcpServerRows(env: Env): Promise<Record<string, any>[]> {
  const now = Date.now();
  return ((await repoListEntities(env, "mcp")) ?? []).map((row) => mcpServerRow(row, now));
}

// 入参校验沿用 D1 路的字段与文案（readServerInput 在 registry.ts 里不导出），
// 校验顺序按面板表单从上到下，保证同一个错误给同一个提示。
const MCP_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function mcpJsonField(value: unknown, label: string): string | null {
  if (value == null || value === "") return null;
  if (typeof value !== "string") throw new Error(label + "不是合法的 JSON");
  const text = value.trim();
  if (!text) return null;
  if (text.length > 16000) throw new Error(label + "过长");
  try {
    JSON.parse(text);
  } catch {
    throw new Error(label + "不是合法的 JSON");
  }
  return text;
}

function mcpHumanTags(value: unknown): string {
  const raw = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : typeof value === "string"
      ? value.split(/[,，]/)
      : [];
  const tags = raw.map((tag) => tag.trim().replace(/\s+/g, " ")).filter(Boolean).slice(0, 20);
  return JSON.stringify(tags.map((text) => ({ text: text.slice(0, 32), source: "human" })));
}

interface RepoMcpInput {
  name: string;
  title: string;
  description: string;
  endpoint_url: string;
  transport: string;
  auth_type: string;
  tags_json: string;
  category: string;
  group_id: string | null;
  summary: string | null;
}

function readRepoMcpInput(value: unknown, existing: Record<string, any> | null): RepoMcpInput {
  if (!value || typeof value !== "object") throw new Error("请求格式不正确");
  const body = value as Record<string, unknown>;
  let name = typeof body.name === "string" ? body.name.trim() : "";
  if (name && !MCP_NAME_RE.test(name)) throw new Error("名称只能使用小写字母、数字、下划线和连字符");
  let title = typeof body.title === "string" ? body.title.trim() : "";
  if (!title && existing) title = String(existing.title ?? "");
  if (!title && name) title = name;
  if (!title) throw new Error("请填写备注名");
  if (!name) name = existing ? String(existing.name ?? "") : slugFromTitle(title);
  if (title.length > 120) throw new Error("标题过长");
  const description = typeof body.description === "string" ? body.description.trim() : "";
  if (description.length > 4000) throw new Error("说明过长");
  const transport = typeof body.transport === "string" ? body.transport : "";
  if (transport !== "http" && transport !== "sse" && transport !== "stdio") throw new Error("传输方式不正确");
  const endpoint = typeof body.endpoint_url === "string" ? body.endpoint_url.trim() : "";
  if (!endpoint) throw new Error("请填写端点");
  if (endpoint.length > 2000) throw new Error("端点过长");
  if (transport !== "stdio") {
    let url: URL;
    try {
      url = new URL(endpoint);
    } catch {
      throw new Error("http 和 sse 的端点需要以 http:// 或 https:// 开头");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("http 和 sse 的端点需要以 http:// 或 https:// 开头");
    }
  }
  // 启动配置与运行配置是 D1 列（可能带密钥），仓库不存。入参有值就照旧校验
  // 格式，但落盘时丢弃——返回体里 transport/auth 之外的配置一律为 null。
  mcpJsonField(body.launch_config_json ?? "", "启动配置");
  mcpJsonField(body.config_json ?? "", "配置");
  const auth = typeof body.auth_type === "string" ? body.auth_type : "";
  if (auth !== "none" && auth !== "bearer" && auth !== "oauth") throw new Error("鉴权方式不正确");
  const status = body.status == null || body.status === "" ? "active" : body.status;
  if (status !== "active" && status !== "disabled") throw new Error("状态不正确");
  const category = typeof body.category === "string" ? body.category.trim() : "";
  if (category.length > 40) throw new Error("分类过长");
  if (/[\u0000-\u001f\u007f]/.test(title) || /[\u0000-\u001f\u007f]/.test(endpoint) || /[\u0000-\u001f\u007f]/.test(category)) {
    throw new Error("文本里不能包含控制字符");
  }
  const groupId = typeof body.group_id === "string" ? body.group_id.trim() : "";
  if (groupId.length > 64) throw new Error("分组不正确");
  const summaryText = typeof body.summary === "string" ? body.summary.trim() : "";
  if (summaryText.length > 200) throw new Error("简介过长");
  let summary: string | null = null;
  if (summaryText) {
    const stripped = summaryText.replace(/[。．.]+$/u, "");
    summary = stripped || null;
  } else if (existing && existing.summary_source === "ai" && existing.summary) {
    summary = String(existing.summary);
  }
  if (body.ttl_seconds != null && body.ttl_seconds !== "") {
    const ttl = Number(body.ttl_seconds);
    if (!Number.isInteger(ttl) || ttl < 60 || ttl > 2592000) throw new Error("存活时间需要在 60 到 2592000 秒之间");
  }
  const tagsJson = body.tags === undefined && body.tags_text === undefined
    ? (existing ? String(existing.tags_json ?? "[]") : "[]")
    : mcpHumanTags(body.tags ?? body.tags_text);
  return {
    name,
    title,
    description,
    endpoint_url: endpoint,
    transport,
    auth_type: auth,
    tags_json: tagsJson,
    category,
    group_id: groupId || null,
    summary,
  };
}

async function repoCreateMcpServer(
  env: Env,
  body: unknown,
  actor: string,
  now: number,
): Promise<{ ok: true; server: Record<string, any> } | { ok: false; status: number; error: string }> {
  let input: RepoMcpInput;
  try {
    input = readRepoMcpInput(body, null);
  } catch (error) {
    return { ok: false, status: 400, error: (error as Error).message };
  }
  const rows = await mcpServerRows(env);
  const rawName = body && typeof body === "object" ? (body as Record<string, unknown>).name : null;
  if (!(typeof rawName === "string" && rawName.trim())) {
    const base = input.name;
    for (let n = 2; rows.some((row) => row.name === input.name); n++) {
      input.name = (base.slice(0, 60) + "-" + n).slice(0, 64);
    }
  } else if (rows.some((row) => row.name === input.name)) return { ok: false, status: 409, error: "名称已存在" };
  const row = mcpServerFile({
    ...input,
    id: "mcp_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12),
    status: (body as Record<string, unknown>).status ?? "active",
    version: 1,
    created_at: now,
    updated_at: now,
  });
  await repoWrite(env, "mcp", row, actor);
  return { ok: true, server: publicServer(mcpServerRow(row, now)) };
}

async function repoUpdateMcpServer(
  env: Env,
  current: Record<string, any>,
  body: unknown,
  actor: string,
  now: number,
): Promise<{ ok: true; server: Record<string, any> } | { ok: false; status: number; error: string }> {
  let input: RepoMcpInput;
  try {
    input = readRepoMcpInput(body, current);
  } catch (error) {
    return { ok: false, status: 400, error: (error as Error).message };
  }
  const rows = await mcpServerRows(env);
  if (rows.some((row) => row.id !== current.id && row.name === input.name)) {
    return { ok: false, status: 409, error: "名称已存在" };
  }
  const status = (body as Record<string, unknown>).status;
  // 版本号：D1 路在 updateServer 里每次改动 +1，但仓库文件按契约只存公开字段
  // （id/name/title/description/endpoint_url/transport/tags_json/category/
  // summary/group_id/auth_type），没有 version，encodeEntity 也不带它。所以仓库
  // 模式下的版本恒为 1——这里不做"假装 +1"却写不进去的事。
  const row = mcpServerFile({
    ...current,
    ...input,
    status: typeof status === "string" && status ? status : current.status,
    created_at: mcpNum(current.created_at, now),
    updated_at: now,
  });
  await repoWrite(env, "mcp", row, actor);
  return { ok: true, server: publicServer(mcpServerRow(row, now)) };
}

export async function handleRegistryRequest(request: Request, env: Env, ctx: WaitCtx, path: string): Promise<Response | null> {
  if (request.method.toUpperCase() !== "GET" && path.startsWith("/api/mcp-servers")) { const gate = await repoWriteGate(env); if (gate) return gate; }
  if (path === "/api/cloudmail" || path.startsWith("/api/cloudmail/")) return handleCloudMailAdmin(request, env, path);
  if (path === "/api/mcp-servers") return mcpCollection(request, env, ctx);
  const refresh = /^\/api\/mcp-servers\/([A-Za-z0-9_-]+)\/refresh-snapshot$/.exec(path);
  if (refresh && refresh[1]) return refreshOne(request, env, ctx, refresh[1]);
  const server = /^\/api\/mcp-servers\/([A-Za-z0-9_-]+)$/.exec(path);
  if (server && server[1]) return mcpOne(request, env, ctx, server[1]);
  if (path === "/api/mcp-audit") return audit(request, env);
  if (path === "/api/groups") return groupCollection(request, env);
  if (path === "/api/groups/reorder") return groupReorder(request, env);
  const group = /^\/api\/groups\/([A-Za-z0-9_-]+)$/.exec(path);
  if (group && group[1]) return groupOne(request, env, group[1]);
  if (path === "/api/sidebar/agents") return sidebarAgents(request, env);
  if (path === "/api/sidebar/widgets") return sidebarWidgets(request, env);
  if (path === "/api/agents") return agentCollection(request, env);
  const reveal = /^\/api\/agents\/([A-Za-z0-9_-]+)\/reveal-token$/.exec(path);
  if (reveal && reveal[1]) return agentRevealToken(request, env, reveal[1]);
  const rotate = /^\/api\/agents\/([A-Za-z0-9_-]+)\/rotate$/.exec(path);
  if (rotate && rotate[1]) return agentRotate(request, env, rotate[1]);
  const avatar = /^\/api\/agents\/([A-Za-z0-9_-]+)\/avatar$/.exec(path);
  if (avatar && avatar[1]) return agentAvatar(request, env, avatar[1]);
  const agent = /^\/api\/agents\/([A-Za-z0-9_-]+)$/.exec(path);
  if (agent && agent[1]) return agentOne(request, env, agent[1]);
  return null;
}

async function mcpCollection(request: Request, env: Env, ctx: WaitCtx): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const repoRows = await repoListEntities(env, "mcp");
    if (repoRows !== null) {
      // 读序与 listServers 一致：updated_at 降序。
      const servers = (await mcpServerRows(env)).sort((a, b) => b.updated_at - a.updated_at);
      return json({ ok: true, servers: servers.map(publicServer) });
    }
    try {
      return json({ ok: true, servers: await listServers(env.DB) });
    } catch {
      return dbError();
    }
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    if (await repoCutoverOn(env, "mcp")) {
      const actor = await panelActor(request, env);
      const created = await repoCreateMcpServer(env, body.value, actor, Date.now());
      if (created.ok) {
        const name = created.server.title || created.server.name;
        await logOp(env.DB, {
          actor,
          module: "MCP",
          action: "添加",
          targetId: created.server.id,
          targetName: name,
          text: `添加了 MCP「${name}」`,
        });
      }
      return serverResponse(created, true);
    }
    const created = await createServer(env, ctx, body.value);
    if (created.ok) {
      const name = created.server.title || created.server.name;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "MCP",
        action: "添加",
        targetId: created.server.id,
        targetName: name,
        text: `添加了 MCP「${name}」`,
      });
    }
    return serverResponse(created, true);
  }
  return methodNotAllowed("GET, POST");
}

async function mcpOne(request: Request, env: Env, ctx: WaitCtx, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const repoRow = await repoGetEntity(env, "mcp", id);
    if (repoRow !== undefined) {
      if (!repoRow) return json({ ok: false, error: "未找到" }, 404);
      return json({ ok: true, server: publicServer(mcpServerRow(repoRow, Date.now())) });
    }
    try {
      const server = await readPublicServer(env.DB, id);
      if (!server) return json({ ok: false, error: "未找到" }, 404);
      return json({ ok: true, server });
    } catch {
      return dbError();
    }
  }
  if (method === "PUT") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const repoRow = await repoGetEntity(env, "mcp", id);
    if (repoRow !== undefined) {
      if (!repoRow) return json({ ok: false, error: "未找到" }, 404);
      // 手动填工具快照写的是 snapshot_json 一列，仓库文件没有这一列。
      if (isManualSnapshot(body.value)) return mcpCutoverError(MCP_REPO_UNSUPPORTED);
      const actor = await panelActor(request, env);
      const updated = await repoUpdateMcpServer(env, mcpServerRow(repoRow, Date.now()), body.value, actor, Date.now());
      if (updated.ok) {
        const name = String(updated.server.title || updated.server.name);
        await logOp(env.DB, {
          actor,
          module: "MCP",
          action: "修改",
          targetId: id,
          targetName: name,
          text: `修改了 MCP「${name}」`,
        });
      }
      return serverResponse(updated, false);
    }
    if (isManualSnapshot(body.value)) {
      const raw = (body.value as { snapshot_json?: unknown }).snapshot_json;
      const saved = await saveManualSnapshot(env, ctx, id, raw);
      if (saved.ok) {
        const name = saved.server.title || saved.server.name;
        await logOp(env.DB, {
          actor: await panelActor(request, env),
          module: "MCP",
          action: "修改",
          targetId: id,
          targetName: name,
          text: `保存了 MCP「${name}」的快照`,
        });
      }
      return serverResponse(saved, false);
    }
    const updated = await updateServer(env, ctx, id, body.value);
    if (updated.ok) {
      const name = updated.server.title || updated.server.name;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "MCP",
        action: "修改",
        targetId: id,
        targetName: name,
        text: `修改了 MCP「${name}」`,
      });
    }
    return serverResponse(updated, false);
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const repoRow = await repoGetEntity(env, "mcp", id);
    if (repoRow !== undefined) {
      if (!repoRow) return json({ ok: false, error: "未找到" }, 404);
      const actor = await panelActor(request, env);
      await repoDelete(env, "mcp", id, actor);
      const name = String(repoRow.title || repoRow.name || id);
      await logOp(env.DB, {
        actor,
        module: "MCP",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了 MCP「${name}」`,
      });
      return json({ ok: true });
    }
    const before = await readPublicServer(env.DB, id).catch(() => null);
    const removed = await deleteServer(env.DB, id);
    if (!removed.ok) return json({ ok: false, error: removed.error }, removed.status);
    const name = before ? before.title || before.name : id;
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "MCP",
      action: "删除",
      targetId: id,
      targetName: name,
      text: `删除了 MCP「${name}」`,
    });
    return json({ ok: true });
  }
  return methodNotAllowed("GET, PUT, DELETE");
}

async function refreshOne(request: Request, env: Env, ctx: WaitCtx, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const gate = await mutationGate(request);
  if (gate) return gate;
  if (await repoCutoverOn(env, "mcp")) return mcpCutoverError(MCP_REPO_UNSUPPORTED);
  const refreshed = await refreshServerSnapshot(env, ctx, id, null);
  if (refreshed.ok) {
    const name = refreshed.server.title || refreshed.server.name;
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "MCP",
      action: "同步",
      targetId: id,
      targetName: name,
      text: `刷新了 MCP「${name}」的快照`,
    });
  }
  return serverResponse(refreshed, false);
}

async function audit(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  try {
    return json({ ok: true, audit: await listAudit(env.DB) });
  } catch {
    return dbError();
  }
}

async function sidebarAgents(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  try {
    const limit = await getSidebarPinLimit(env.DB);
    return json({ ok: true, limit, agents: await listSidebarAgents(env.DB, limit) });
  } catch {
    return dbError();
  }
}

// 近 7 天调用大卡片：近 7 天（新加坡时间，含今天）按天聚合系统真实
// 调用记录。数据源与总览「最近动态」同口径的四张审计表：MCP 取用、
// 记忆、Soul、云主机。只在配置里放了大卡片时才聚合；表不存在或查
// 失败时给全零的 7 天，前端如实空态，不造数据。
const PULSE_TABLES = ["mcp_fetch_audit", "memory_audit", "soul_audit", "machines_audit"] as const;
const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;

async function pulseActivity(env: Env, now: number) {
  const dayMs = 24 * 60 * 60 * 1000;
  const sgtNow = now + SGT_OFFSET_MS;
  const todayStartSgt = Math.floor(sgtNow / dayMs) * dayMs;
  const startSgt = todayStartSgt - 6 * dayMs;
  const startUtc = startSgt - SGT_OFFSET_MS;
  const days: Array<{ date: string; weekday: number; total: number }> = [];
  for (let d = 0; d < 7; d++) {
    const daySgt = startSgt + d * dayMs;
    const date = new Date(daySgt);
    days.push({ date: date.toISOString().slice(0, 10), weekday: date.getUTCDay(), total: 0 });
  }
  await Promise.all(
    PULSE_TABLES.map(async (table) => {
      try {
        const result = await env.DB.prepare(
          `SELECT CAST((created_at + ${SGT_OFFSET_MS} - ${startSgt}) / 86400000 AS INTEGER) AS bucket, COUNT(*) AS n FROM ${table} WHERE created_at >= ? GROUP BY bucket`,
        )
          .bind(startUtc)
          .all<{ bucket: number; n: number }>();
        const rows = Array.isArray(result) ? result : result.results ?? [];
        for (const row of rows) {
          const bucket = Number(row.bucket);
          const n = Number(row.n) || 0;
          if (!Number.isInteger(bucket) || bucket < 0 || bucket >= 7 || n <= 0) continue;
          days[bucket].total += n;
        }
      } catch {
        // 单表读不到就跳过，其余表照常聚合。
      }
    }),
  );
  let total = 0;
  let max = 0;
  for (const day of days) {
    total += day.total;
    if (day.total > max) max = day.total;
  }
  return { days, total, max };
}

// 侧边栏小部件：配置（最多两页，一页 4 小或 1 大）+ 当前数值。数值
// 口径与总览统计一致（overviewStatsFor，含仓库切读）；调用次数是全部
// Agent 的 call_count 合计。Token 用量不在这里：前端按需走
// gateway-usage。大卡片近 7 天调用只在配置包含 pulse 时聚合。
async function sidebarWidgets(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  try {
    const now = Date.now();
    const [widgets, stats, calls] = await Promise.all([
      getSidebarWidgets(env.DB),
      overviewStatsFor(env, env.DB, now),
      env.DB.prepare("SELECT COALESCE(SUM(call_count), 0) AS n FROM agents").first<{ n: number }>(),
    ]);
    const hasPulse = widgets.pages.some((page) => page.includes("pulse"));
    const pulse = hasPulse ? await pulseActivity(env, now) : null;
    return json({
      ok: true,
      widgets,
      values: {
        mcp: stats.mcp_servers.total,
        calls: calls?.n ?? 0,
        agents: stats.agents.total,
        memories: stats.memories,
        souls: stats.souls,
        machines: stats.machines.total,
        vault: stats.vault_entries,
        todos: stats.tasks.open,
        events7d: stats.calendars.events_next_7d,
      },
      pulse,
    });
  } catch {
    return dbError();
  }
}

async function agentCollection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    try {
      return json({ ok: true, agents: await listAgents(env.DB) });
    } catch {
      return dbError();
    }
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const created = await createAgent(env, body.value);
    if (!created.ok) return json({ ok: false, error: created.error }, created.status);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Agent",
      action: "添加",
      targetId: created.agent.id,
      targetName: created.agent.name,
      text: `添加了 Agent「${created.agent.name}」`,
    });
    return json({ ok: true, agent: created.agent }, 201);
  }
  return methodNotAllowed("GET, POST");
}

async function agentOne(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const updated = await updateAgent(env.DB, id, body.value);
    if (!updated.ok) return json({ ok: false, error: updated.error }, updated.status);
    const value = (body.value ?? {}) as Record<string, unknown>;
    const name = updated.agent.name;
    let action = "修改";
    let text = `修改了 Agent「${name}」`;
    if ("pinned" in value) {
      action = value.pinned ? "固定" : "取消固定";
      text = value.pinned ? `把 Agent「${name}」固定到侧边栏` : `取消了 Agent「${name}」的固定`;
    } else if ("status" in value) {
      action = value.status === "active" ? "启用" : "停用";
      text = `${action}了 Agent「${name}」`;
    } else if ("permissions" in value) {
      text = `修改了 Agent「${name}」的权限`;
    } else if ("vault_guide_enabled" in value) {
      text = value.vault_guide_enabled ? `开启了 Agent「${name}」的指引技能` : `关闭了 Agent「${name}」的指引技能`;
    } else if ("avatar_icon" in value || "avatar_url" in value) {
      text = `更换了 Agent「${name}」的头像`;
    } else if ("name" in value) {
      text = `把 Agent 改名为「${name}」`;
    }
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Agent",
      action,
      targetId: id,
      targetName: name,
      text,
    });
    return json({ ok: true, agent: updated.agent });
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const listed = await listAgents(env.DB).catch(() => null);
    const before = listed?.find((agent) => agent.id === id);
    if (!before) return json({ ok: false, error: "未找到" }, 404);
    const name = before.name;
    // The system log is written BEFORE the row disappears, so the deleted
    // agent's name stays on record (target_name + text both carry it).
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Agent",
      action: "删除",
      targetId: id,
      targetName: name,
      text: `删除了 Agent「${name}」`,
    });
    const deleted = await deleteAgent(env.DB, id);
    if (!deleted.ok) return json({ ok: false, error: deleted.error }, deleted.status);
    return json({ ok: true });
  }
  return methodNotAllowed("PATCH, DELETE");
}

// Uploaded avatars are capped well above what the 128x128 picker export
// produces, so a full-size photo can never land in D1 by accident.
const MAX_AVATAR_BYTES = 200 * 1024;

function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  return null;
}

async function agentAvatar(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    try {
      const image = await getAgentAvatar(env.DB, id);
      if (!image) return json({ ok: false, error: "未找到" }, 404);
      return new Response(image.data, {
        status: 200,
        headers: {
          "content-type": image.content_type,
          "content-length": String(image.data.byteLength),
          "cache-control": "private, no-cache",
        },
      });
    } catch {
      return dbError();
    }
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const declared = Number(request.headers.get("content-length") || "0");
    if (Number.isFinite(declared) && declared > MAX_AVATAR_BYTES) {
      return json({ ok: false, error: "图片超过 200 KB 上限" }, 413);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await request.arrayBuffer());
    } catch {
      return json({ ok: false, error: "请求格式不正确" }, 400);
    }
    if (bytes.length === 0) return json({ ok: false, error: "图片为空" }, 400);
    if (bytes.length > MAX_AVATAR_BYTES) return json({ ok: false, error: "图片超过 200 KB 上限" }, 413);
    const type = sniffImageType(bytes);
    if (!type) return json({ ok: false, error: "只支持 PNG、JPEG、WebP 或 GIF 图片" }, 400);
    const saved = await setAgentAvatar(env.DB, id, type, bytes);
    if (!saved.ok) return json({ ok: false, error: saved.error }, saved.status);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Agent",
      action: "修改",
      targetId: id,
      targetName: saved.agent.name,
      text: `更换了 Agent「${saved.agent.name}」的头像`,
    });
    return json({ ok: true, agent: saved.agent });
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const cleared = await clearAgentAvatar(env.DB, id);
    if (!cleared.ok) return json({ ok: false, error: cleared.error }, cleared.status);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "Agent",
      action: "修改",
      targetId: id,
      targetName: cleared.agent.name,
      text: `把 Agent「${cleared.agent.name}」的头像恢复默认`,
    });
    return json({ ok: true, agent: cleared.agent });
  }
  return methodNotAllowed("GET, POST, DELETE");
}
async function agentRevealToken(request: Request, env: Env, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const gate = await mutationGate(request);
  if (gate) return gate;
  const revealed = await revealAgentToken(env, id);
  if (!revealed.ok) return json({ ok: false, error: revealed.error }, revealed.status);
  const listed = await listAgents(env.DB).catch(() => null);
  const name = listed?.find((agent) => agent.id === id)?.name ?? id;
  await logOp(env.DB, {
    actor: await panelActor(request, env),
    module: "Agent",
    action: "查看",
    targetId: id,
    targetName: name,
    text: `复制了 Agent「${name}」的密钥`,
  });
  return json({ ok: true, token: revealed.token });
}

async function agentRotate(request: Request, env: Env, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const gate = await mutationGate(request);
  if (gate) return gate;
  const rotated = await rotateAgentToken(env, id);
  if (!rotated.ok) return json({ ok: false, error: rotated.error }, rotated.status);
  await logOp(env.DB, {
    actor: await panelActor(request, env),
    module: "Agent",
    action: "轮换密钥",
    targetId: id,
    targetName: rotated.agent.name,
    text: `轮换了 Agent「${rotated.agent.name}」的密钥`,
  });
  return json({ ok: true, agent: rotated.agent, token: rotated.token });
}

function readScope(request: Request, value: unknown): string | null {
  const fromQuery = new URL(request.url).searchParams.get("scope");
  if (fromQuery === "agent" || fromQuery === "mcp" || fromQuery === "machines") return fromQuery;
  if (value && typeof value === "object") {
    const scope = (value as { scope?: unknown }).scope;
    if (scope === "agent" || scope === "mcp" || scope === "skills" || scope === "api" || scope === "machines") return scope;
  }
  return null;
}

async function groupCollection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const scope = readScope(request, null);
    if (!scope) return json({ ok: false, error: "scope 不正确" }, 400);
    try {
      return json({ ok: true, groups: await listGroups(env.DB, scope) });
    } catch {
      return dbError();
    }
  }
  if (method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const scope = readScope(request, body.value);
    if (!scope) return json({ ok: false, error: "scope 不正确" }, 400);
    const created = await createGroup(env.DB, scope, body.value);
    if (!created.ok) return json({ ok: false, error: created.error }, created.status);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "添加",
      targetId: created.group.id,
      targetName: created.group.name,
      text: `添加了${GROUP_SCOPE_LABELS[created.group.scope] ?? created.group.scope}分组「${created.group.name}」`,
    });
    return json({ ok: true, group: created.group }, 201);
  }
  return methodNotAllowed("GET, POST");
}

async function groupReorder(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const gate = await mutationGate(request);
  if (gate) return gate;
  const body = await readJson(request);
  if (!body.ok) return body.response;
  const scope = readScope(request, body.value);
  if (!scope) return json({ ok: false, error: "scope 不正确" }, 400);
  const reordered = await reorderGroups(env.DB, scope, body.value);
  if (!reordered.ok) return json({ ok: false, error: reordered.error }, reordered.status);
  await logOp(env.DB, {
    actor: await panelActor(request, env),
    module: "分组",
    action: "修改",
    text: `调整了${GROUP_SCOPE_LABELS[scope] ?? scope}分组顺序`,
  });
  return json({ ok: true });
}

async function groupOne(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJson(request);
    if (!body.ok) return body.response;
    const renamed = await renameGroup(env.DB, id, body.value);
    if (!renamed.ok) return json({ ok: false, error: renamed.error }, renamed.status);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "修改",
      targetId: id,
      targetName: renamed.group.name,
      text: `把${GROUP_SCOPE_LABELS[renamed.group.scope] ?? renamed.group.scope}分组改名为「${renamed.group.name}」`,
    });
    return json({ ok: true, group: renamed.group });
  }
  if (method === "DELETE") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const before = await findGroup(env, id);
    const removed = await deleteGroup(env.DB, id);
    if (!removed.ok) return json({ ok: false, error: removed.error }, removed.status);
    const name = before?.name ?? id;
    const scopeLabel = before ? GROUP_SCOPE_LABELS[before.scope] ?? before.scope : "";
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "删除",
      targetId: id,
      targetName: name,
      text: `删除了${scopeLabel}分组「${name}」`,
    });
    return json({ ok: true });
  }
  return methodNotAllowed("PATCH, DELETE");
}

function isManualSnapshot(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as { name?: unknown; snapshot_json?: unknown };
  return !("name" in record) && typeof record.snapshot_json === "string";
}

function serverResponse(
  result: { ok: true; server: unknown; probe_error?: string } | { ok: false; status: number; error: string; server?: unknown },
  created: boolean,
): Response {
  if (!result.ok) return json({ ok: false, error: result.error, server: result.server }, result.status);
  return json({ ok: true, server: result.server, probe_error: result.probe_error }, created ? 201 : 200);
}

function dbError(): Response {
  return json({ ok: false, error: "暂时无法读写注册表。请确认已经创建 D1 并应用迁移" }, 503);
}
async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0 || length > MAX_BODY_BYTES) {
      return { ok: false, response: json({ ok: false, error: "请求格式不正确" }, 400) };
    }
  }
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, response: json({ ok: false, error: "请求格式不正确" }, 400) };
  }
  if (text.length > MAX_BODY_BYTES) return { ok: false, response: json({ ok: false, error: "请求格式不正确" }, 400) };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: json({ ok: false, error: "请求格式不正确" }, 400) };
  }
}
