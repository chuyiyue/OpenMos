// POST /mcp is a stateless JSON-RPC registry. Every method (initialize
// included) requires a bearer first: either a legacy Agent token or an
// OAuth access token bound to an Agent (src/mcp-oauth.ts). Unauthenticated
// requests get a 401 WWW-Authenticate challenge carrying resource_metadata
// so MCP clients can discover the authorization server. Search and list
// never return endpoint or config; mcp_get does, and only after the fetch
// audit row is written.

import { boundedJson, CloudMailError } from "./cloudmail/transport";
import { callCloudMail, cloudMailTools, isCloudMailToolName } from "./cloudmail/service";
import { listPasswordManagersForMcp } from "./password-managers";
import { json } from "./http";
import {
  authenticateOAuthAccess,
  corsPreflight,
  isOAuthAccessToken,
  wwwAuthenticateChallenge,
} from "./mcp-oauth";
import type { McpAuthResult } from "./mcp-oauth";
import { repoCutoverOn, repoDelete, repoListEntities, repoWrite, repoWriteGate } from "./repo-storage";
import type { Env, WaitCtx } from "./env";
import {
  authenticateAgent,
  createServer,
  deleteServer,
  fetchConfigForAgent,
  listAgents,
  prepare,
  readPublicServer,
  recordToolDenied,
  resolveAgent,
  resolveServer,
  revealAgentToken,
  rotateAgentToken,
  searchServers,
  updateAgent,
  updateServerPartial,
} from "./registry";
import { toolPermissionOf, toolAccessError, toolVisibleToAgent } from "./tool-permissions";
import { sharedTool, InfoError } from "./shared-info";
import { listBasicOps, logOp } from "./oplog";
import type { SkillRow } from "./extras";

import {
  createMachine,
  deleteMachine,
  getMachine,
  getMachineAccessForAgent,
  getMachineByName,
  getMachineForAgent,
  listMachines,
  MachineError,
  MACHINE_KIND_LABELS,
  machinePublic,
  probeMachineById,
  reportMachine,
  updateMachine,
  vaultKeyOf,
} from "./machines";

import {
  apiSummary,
  createApi,
  createSkill,
  deleteApi,
  deleteSkill,
  ExtraError,
  getApi,
  getApiByName,
  getApiForAgent,
  getSkill,
  getSkillByName,
  getSkillForAgent,
  listApis,
  listSkills,
  skillSummary,
  updateApi,
  updateSkill,
} from "./extras";
import {
  VaultError,
  createEntry,
  createGateway,
  deleteEntry,
  deleteGateway,
  entryPublic,
  gatewayPublic,
  listEntries,
  listGateways,
  revealSecret,
  updateEntry,
  updateGateway,
} from "./vault";
import type { GatewayRow, VaultEntryRow } from "./vault";
import { codeFromAuth, listAuth, VaultAuthError } from "./vault-auth";
import { callAgendaMcpTool } from "./agenda/mcp-tools";
import { TOOLS } from "./mcp-tools";
import {
  autoRegenerateSkills,
  FALLBACK_INSTRUCTIONS,
  generateInstructionsForAgent,
  getStaleStatusForSkill,
} from "./auto-skill";

// 仓库切读/写入抛出的错误统一用它承接：带 HTTP 状态，但落到工具结果里
// （isError），与既有 ExtraError 的报错形态一致。
class ToolError extends Error {
  status: number;
  constructor(message: string, status = 500) {
    super(message);
    // ES2022 的类字段把 status 改写进实例、也会把原型链重置成 Error，
    // 这里显式接回 ToolError.prototype，保证 instanceof 判定可靠。
    Object.setPrototypeOf(this, ToolError.prototype);
    this.name = "ToolError";
    this.status = status;
  }
}

const MAX_BODY_BYTES = 544 * 1024;

// TOOLS 由 ./mcp-tools 单一事实来源导出，供 tools/list 与 auto-skill 生成器共用。

// 权限分类（域、操作、advanced 开关）在 src/tool-permissions.ts，单一事实
// 来源；这里不再维护副本。

// Read by the system-info endpoint so the settings page can report the
// size of the public tool surface without duplicating the list.
export const MCP_TOOL_COUNT = TOOLS.length;


export async function handleMcp(request: Request, env: Env, ctx: WaitCtx): Promise<Response> {
  const response = await handleMcpInner(request, env, ctx);
  // Bearer-only endpoint (no cookies): permissive CORS lets browser MCP
  // clients read the 401 challenge and call tools. It grants nothing by
  // itself; every request still needs a valid token.
  try {
    response.headers.set("access-control-allow-origin", "*");
    response.headers.set("access-control-expose-headers", "www-authenticate, mcp-session-id");
  } catch {
    // Header mutation is best-effort; the response itself stands.
  }
  return response;
}

// One auth gate for every /mcp method: legacy Agent bearer and OAuth
// access token resolve to the same Agent identity and live permissions.
async function authenticateMcp(
  request: Request,
  env: Env,
): Promise<{ ok: true; auth: Extract<McpAuthResult, { ok: true }> } | { ok: false; hadToken: boolean; error: string }> {
  const presented = bearerToken(request);
  if (!presented) return { ok: false, hadToken: false, error: "缺少 Bearer 令牌" };
  if (isOAuthAccessToken(presented.token)) {
    // OAuth tokens are header-only (bearer_methods_supported: ["header"]);
    // a query-string copy must not authenticate.
    if (presented.viaQuery) return { ok: false, hadToken: true, error: "令牌无效或已过期" };
    const auth = await authenticateOAuthAccess(env.DB, request, presented.token, Date.now());
    if (!auth.ok) return { ok: false, hadToken: true, error: auth.error };
    return { ok: true, auth };
  }
  const auth = await authenticateAgent(env.DB, presented.token, Date.now());
  if (!auth.ok) return { ok: false, hadToken: true, error: auth.error };
  return { ok: true, auth };
}

function unauthorized(request: Request, id: unknown, hadToken: boolean, error: string): Response {
  return rpcError(id, -32001, error, 401, {
    "www-authenticate": wwwAuthenticateChallenge(request, hadToken),
  });
}

async function handleMcpInner(request: Request, env: Env, ctx: WaitCtx): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return corsPreflight("POST, GET, DELETE, OPTIONS");
  if (method !== "POST") {
    // No SSE stream on this stateless endpoint: authenticated GET/DELETE
    // answer 405, unauthenticated ones still get the discovery challenge.
    const gate = await authenticateMcp(request, env);
    if (!gate.ok) return unauthorized(request, null, gate.hadToken, gate.error);
    return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "只接受 POST" } }, 405, { allow: "POST, OPTIONS" });
  }
  const body = await readBody(request);
  if (!body.ok) return rpcError(null, body.code, body.message, body.status);
  const message = body.value;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return rpcError(null, -32600, "请求格式不正确");
  }
  const record = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  if (record.jsonrpc != null && record.jsonrpc !== "2.0") return rpcError(idOf(record), -32600, "请求格式不正确");
  if (typeof record.method !== "string" || !record.method) return rpcError(idOf(record), -32600, "请求格式不正确");
  const hasId = Object.prototype.hasOwnProperty.call(record, "id") && record.id !== undefined;
  const id = hasId ? record.id : null;
  if (id !== null && typeof id !== "string" && typeof id !== "number") return rpcError(null, -32600, "请求格式不正确");
  // Auth before dispatch, initialize and notifications included: an MCP
  // client discovers OAuth from this 401, so nothing answers 200 first.
  const gate = await authenticateMcp(request, env);
  if (!gate.ok) return unauthorized(request, id, gate.hadToken, gate.error);
  if (!hasId) {
    return new Response(null, { status: 202, headers: { "cache-control": "no-store" } });
  }
  try {
    if (record.method === "initialize") return await initialize(env, id, record.params, gate.auth);
    if (record.method === "notifications/initialized") return rpcResult(id, {});
    if (record.method === "ping") return rpcResult(id, {});
    if (record.method === "tools/list") return await listTools(env, id, gate.auth);
    // 这里必须 await：try 里 return 一个 Promise 只是把它交出去，不 await，
    // 之后 reject 的仓库读取错误会绕过下面的 catch 直接抛给调用方。
    if (record.method === "tools/call") return await callTool(request, env, ctx, id, record.params, gate.auth);
    return rpcError(id, -32601, "方法不存在");
  } catch (error) {
    // 仓库切读开但未 ready 时 repoListEntities / repoWrite 会抛：转成工具
    // 错误（isError）返回，绝不用空列表冒充「没有数据」。
    if (error instanceof ToolError) return toolResult(id, error.message, true);
    return rpcError(id, -32603, "服务器错误", 500);
  }
}

async function initialize(
  env: Env,
  id: unknown,
  params: unknown,
  auth: Extract<McpAuthResult, { ok: true }>,
): Promise<Response> {
  let protocol = "2024-11-05";
  if (params && typeof params === "object" && typeof (params as { protocolVersion?: unknown }).protocolVersion === "string") {
    const requested = (params as { protocolVersion: string }).protocolVersion.trim();
    if (requested) protocol = requested;
  }
  let instructions = FALLBACK_INSTRUCTIONS;
  try {
    instructions = await generateInstructionsForAgent(env, auth);
  } catch {
    instructions = FALLBACK_INSTRUCTIONS;
  }
  return rpcResult(id, {
    protocolVersion: protocol,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: "OpenMos", version: "0.1.0" },
    instructions,
  });
}

// tools/list 只返回当前身份有效权限覆盖的工具：域的开关键或 advanced
// 开关没给，工具直接不出现（纯高级域工具如 agents_list、vault_2fa_list
// 只看 advanced）。鉴权已在 handleMcpInner 统一完成（旧 Agent 令牌与
// OAuth 访问令牌同路），未授权请求到不了这里。
async function listTools(
  env: Env,
  id: unknown,
  auth: Extract<McpAuthResult, { ok: true }>,
): Promise<Response> {
  const tools = TOOLS.filter((tool) => toolVisibleToAgent(tool.name, auth.permissions));
  return rpcResult(id, { tools: [...tools, ...await cloudMailTools(env.DB, auth)] });
}

async function callTool(
  request: Request,
  env: Env,
  ctx: WaitCtx,
  id: unknown,
  params: unknown,
  auth: Extract<McpAuthResult, { ok: true }>,
): Promise<Response> {
  if (!params || typeof params !== "object") return rpcError(id, -32602, "参数不正确");
  const name = (params as { name?: unknown }).name;
  const args = (params as { arguments?: unknown }).arguments;
  if (typeof name !== "string") return rpcError(id, -32602, "参数不正确");
  const record = args == null ? {} : args;
  if (typeof record !== "object" || Array.isArray(record)) return rpcError(id, -32602, "参数不正确");
  // Skill 双存：D1 保证独立可用，仓库只同步非机密内容。仓库未
  // 就绪或同步失败时写路径降级为只写 D1，不再整组报错（repoWriteGate 已
  // 改为放行，降级在 repo-storage 内部完成）。MCP 只存 D1，不进仓库。
  const repoWriteTool = /^(skills_(create|update|delete))$/.test(name);
  if (repoWriteTool) {
    const gate = await repoWriteGate(env);
    if (gate) {
      const body:any = await gate.json();
      return rpcError(id, -32009, body.code || "repository_not_installed", 409);
    }
  }
  const dynamic = toolPermissionOf(name) ? null :
    await callCloudMail(env, auth, name, record as Record<string, unknown>);
  if (dynamic) return dynamic.error ? toolResult(id, dynamic.error, true) : toolResult(id, dynamic.result);
  const fields = record as { query?: unknown; tag?: unknown; server_id?: unknown; name?: unknown };
  // 每次调用都按 (域, 操作, advanced) 复查，不靠 tools/list 的过滤结果。
  // 被拒也要在调用记录里留痕（沿用 mcp_fetch_audit，不新建表）。
  const denial = toolAccessError(name, auth.permissions, auth.agentName, record as Record<string, unknown>, auth.agentId);
  if (denial !== null) {
    if (toolPermissionOf(name)) await recordToolDenied(env.DB, auth.agentId, name, Date.now());
    return rpcError(id, -32003, denial, 403);
  }
  if (name === "logs_list") {
    const { limit = 30 } = record as { limit?: unknown };
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 100) {
      return rpcError(id, -32602, "条数须为 1 至 100 的整数");
    }
    return toolResult(id, { entries: await listBasicOps(env.DB, limit) });
  }
  if (name === "mcp_search" || name === "mcp_list") {
    const query = readString(fields.query) ?? "";
    const tag = readString(fields.tag);
    if (tag == null) return rpcError(id, -32602, "参数不正确");
    if (name === "mcp_search" && readString(fields.query) == null) return rpcError(id, -32602, "参数不正确");
    const servers = await searchServers(env.DB, name === "mcp_search" ? query : "", tag, name === "mcp_search");
    return toolResult(id, { servers });
  }
  if (name === "mcp_get") {
    const serverId = readString(fields.server_id);
    const serverName = readString(fields.name);
    if (serverId == null || serverName == null) return rpcError(id, -32602, "参数不正确");
    if (!serverId.trim() && !serverName.trim()) return toolResult(id, "请提供 server_id 或 name", true);
    const fetched = await fetchConfigForAgent(env.DB, auth.agentId, serverId.trim(), serverName.trim(), Date.now());
    if (!fetched.ok) return toolResult(id, fetched.error, true);
    return toolResult(id, fetched.config);
  }
  if (name === "mcp_create") {
    const created = await createServer(env, ctx, record);
    if (!created.ok) return toolResult(id, created.error, true);
    const label = created.server.title || created.server.name;
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "MCP",
      action: "添加",
      targetId: created.server.id,
      targetName: label,
      text: `添加了 MCP「${label}」`,
    });
    const payload: Record<string, unknown> = { server: created.server };
    if (created.probe_error) payload.probe_error = created.probe_error;
    return toolResult(id, payload);
  }
  if (name === "mcp_update" || name === "mcp_delete") {
    const serverId = readString(fields.server_id);
    const serverName = readString(fields.name);
    if (serverId == null || serverName == null) return rpcError(id, -32602, "参数不正确");
    if (!serverId.trim() && !serverName.trim()) return toolResult(id, "请提供 server_id 或 name", true);
    const row = await resolveServer(env.DB, serverId.trim(), serverName.trim());
    if (!row) return toolResult(id, "未找到条目", true);
    if (name === "mcp_delete") {
      const before = await readPublicServer(env.DB, row.id);
      const removed = await deleteServer(env.DB, row.id);
      if (!removed.ok) return toolResult(id, removed.error, true);
      const label = before ? before.title || before.name : row.name;
      await logOp(env.DB, {
        actor: auth.agentName,
        module: "MCP",
        action: "删除",
        targetId: row.id,
        targetName: label,
        text: `删除了 MCP「${label}」`,
      });
      return toolResult(id, { server: before, deleted: true });
    }
    const { server_id: _omit, ...fieldsToPatch } = record as Record<string, unknown>;
    const patchBody: Record<string, unknown> = { ...fieldsToPatch };
    // 只用 name 定位时 name 是定位键而非新名（改名走 server_id + 新 name）。
    if (!serverId.trim()) delete patchBody.name;
    const updated = await updateServerPartial(env, ctx, row.id, patchBody);
    if (!updated.ok) return toolResult(id, updated.error, true);
    const label = updated.server.title || updated.server.name;
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "MCP",
      action: "修改",
      targetId: row.id,
      targetName: label,
      text: `修改了 MCP「${label}」`,
    });
    const payload: Record<string, unknown> = { server: updated.server };
    if (updated.probe_error) payload.probe_error = updated.probe_error;
    return toolResult(id, payload);
  }
  if (name.startsWith("shared_info_")) {
    try {
      return toolResult(id, await sharedTool(env, name, record as Record<string, unknown>, auth.agentName));
    } catch (error) {
      if (error instanceof InfoError) return toolResult(id, error.message, true);
      throw error;
    }
  }
  if (name.startsWith("machines_")) {
    try {
      return await callMachinesTool(env, id, name, record as Record<string, unknown>, auth);
    } catch (error) {
      if (error instanceof MachineError) return toolResult(id, error.message, true);
      throw error;
    }
  }
  if (name.startsWith("vault_2fa_")) {
    try {
      return await callVaultTotpTool(env, id, name, record as Record<string, unknown>, auth.agentName);
    } catch (error) {
      if (error instanceof VaultAuthError) return toolResult(id, error.message, true);
      throw error;
    }
  }
  if (name.startsWith("apis_")) {
    try {
      return await callApisTool(env, id, name, record as Record<string, unknown>, auth);
    } catch (error) {
      if (error instanceof ExtraError) return toolResult(id, error.message, true);
      throw error;
    }
  }
  if (name.startsWith("agents_")) {
    return await callAgentsTool(env, request, id, name, record as Record<string, unknown>, auth);
  }
  if (name === "password_manager_list") {
    const connections = await listPasswordManagersForMcp(env.DB);
    return toolResult(id, { connections });
  }
  if (name.startsWith("vault_")) {
    try {
      return await callVaultTool(env, id, name, record as Record<string, unknown>, auth.agentName);
    } catch (error) {
      if (error instanceof VaultError) return toolResult(id, error.message, true);
      throw error;
    }
  }
  if (name.startsWith("skills_")) {
    try {
      return await callSkillsTool(env, id, name, record as Record<string, unknown>, auth);
    } catch (error) {
      if (error instanceof ExtraError) return toolResult(id, error.message, true);
      throw error;
    }
  }
  if (name.startsWith("agenda_")) {
    const result = await callAgendaMcpTool(env, name, record as Record<string, unknown>, auth.agentId, Date.now());
    if (!result.ok) return toolResult(id, result.error, true);
    return toolResult(id, result.payload);
  }
  return toolResult(id, "未知工具", true);
}

function argString(args: Record<string, unknown>, key: string): string | undefined {
  const value = args[key];
  return typeof value === "string" ? value : undefined;
}

type RepoDomain = "skill";

// 切读开时列表抛错就是工具错误；工具结果比 RPC 错误更贴切（调用方看的是
// content[0].text，isError 为 true）。先问 repoCutoverOn 再读：切读关时列表
// 返回 null，D1 路径一行都不动。
async function repoRowsOrNull(env: Env, domain: RepoDomain): Promise<any[] | null> {
  if (!(await repoCutoverOn(env, domain))) return null;
  try {
    return await repoListEntities(env, domain);
  } catch (error: any) {
    throw new ToolError(error?.message || "仓库读取失败，请稍后重试", error?.status || 500);
  }
}

function repoDigits(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return fallback;
}

function repoWriteError(error: any): Error {
  return new ToolError(error?.message || "仓库写入失败", error?.status || 500);
}
function skillRowFromRepo(row: Record<string, any>): SkillRow {
  return {
    id: String(row.id),
    name: typeof row.name === "string" ? row.name : "",
    description: typeof row.description === "string" ? row.description : "",
    source: typeof row.source === "string" ? row.source : "",
    trigger: typeof row.trigger === "string" ? row.trigger : "",
    content: typeof row.content === "string" ? row.content : "",
    status: typeof row.status === "string" && row.status ? row.status : "enabled",
    version: typeof row.version === "string" ? row.version : row.version == null ? "" : String(row.version),
    used_by: typeof row.used_by === "string" ? row.used_by : "",
    group_id: typeof row.group_id === "string" && row.group_id ? row.group_id : null,
    created_at: repoDigits(row.created_at, 0),
    updated_at: repoDigits(row.updated_at, 0),
  };
}

// 定位口径同 skills_get / 写路径：先 id 后 name；name 撞名时取 created_at
// 最早的一条（同 D1 的 ORDER BY created_at ASC LIMIT 1）。
function resolveRepoSKill(rows: SkillRow[], skillId: string, skillName: string): SkillRow | null {
  if (skillId) {
    const byId = rows.find((row) => row.id === skillId);
    if (byId) return byId;
  }
  if (skillName) {
    const byName = rows
      .filter((row) => row.name === skillName)
      .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
    if (byName.length) return byName[0];
  }
  return null;
}

function repoSkillText(value: unknown, max: number, label: string): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new ExtraError(400, label + "格式不正确");
  const text = value.trim();
  if (text.length > max) throw new ExtraError(400, label + "太长");
  return text;
}

function repoSkillStatus(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (value !== "enabled" && value !== "disabled") throw new ExtraError(400, "状态不正确");
  return value;
}

async function createRepoSkill(
  env: Env,
  input: Record<string, unknown>,
  actor: string,
  now: number,
): Promise<SkillRow> {
  const name = repoSkillText(input.name, 64, "名称");
  if (!name) throw new ExtraError(400, "请填写名称");
  const row = {
    id: "skill_" + crypto.randomUUID().replace(/-/g, ""),
    name,
    description: repoSkillText(input.description, 300, "说明"),
    source: repoSkillText(input.source, 64, "来源"),
    trigger: repoSkillText(input.trigger, 300, "触发条件"),
    content: repoSkillText(input.content, 20000, "正文"),
    status: repoSkillStatus(input.status) ?? "enabled",
    version: repoSkillText(input.version, 32, "版本"),
    used_by: repoSkillText(input.used_by, 120, "引用"),
    group_id: typeof input.group_id === "string" && input.group_id.trim() ? input.group_id.trim() : null,
    created_at: now,
    updated_at: now,
  };
  try {
    await repoWrite(env, "skill", row, actor);
  } catch (error: any) {
    throw repoWriteError(error);
  }
  return skillRowFromRepo(row);
}

async function writeRepoSKill(
  env: Env,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  repoSkills: SkillRow[],
  skillId: string,
  skillName: string,
  actor: string,
  now: number,
): Promise<Response> {
  const row = resolveRepoSKill(repoSkills, skillId, skillName);
  if (!row) return toolResult(id, "技能不存在", true);
  if (name === "skills_delete") {
    try {
      await repoDelete(env, "skill", row.id, actor);
    } catch (error: any) {
      throw repoWriteError(error);
    }
    await logOp(env.DB, {
      actor,
      module: "Skills",
      action: "删除",
      targetId: row.id,
      targetName: row.name,
      text: `删除了Skills「${row.name}」`,
    });
    return toolResult(id, { skill: row, deleted: true });
  }
  const next: Record<string, unknown> = {
    id: row.id,
    name: Object.prototype.hasOwnProperty.call(args, "name") ? repoSkillText(args.name, 64, "名称") : row.name,
    description: Object.prototype.hasOwnProperty.call(args, "description") ? repoSkillText(args.description, 300, "说明") : row.description,
    source: Object.prototype.hasOwnProperty.call(args, "source") ? repoSkillText(args.source, 64, "来源") : row.source,
    trigger: Object.prototype.hasOwnProperty.call(args, "trigger") ? repoSkillText(args.trigger, 300, "触发条件") : row.trigger,
    content: Object.prototype.hasOwnProperty.call(args, "content") ? repoSkillText(args.content, 20000, "正文") : row.content,
    status: repoSkillStatus(args.status) ?? row.status,
    version: Object.prototype.hasOwnProperty.call(args, "version") ? repoSkillText(args.version, 32, "版本") : row.version,
    used_by: Object.prototype.hasOwnProperty.call(args, "used_by") ? repoSkillText(args.used_by, 120, "引用") : row.used_by,
    group_id:
      Object.prototype.hasOwnProperty.call(args, "group_id") && typeof args.group_id === "string" && args.group_id.trim()
        ? args.group_id.trim()
        : row.group_id,
    created_at: row.created_at,
    updated_at: now,
  };
  if (!next.name) throw new ExtraError(400, "请填写名称");
  try {
    await repoWrite(env, "skill", next, actor);
  } catch (error: any) {
    throw repoWriteError(error);
  }
  const updated = skillRowFromRepo(next);
  await logOp(env.DB, {
    actor,
    module: "Skills",
    action: "修改",
    targetId: updated.id,
    targetName: updated.name,
    text: `修改了Skills「${updated.name}」`,
  });
  return toolResult(id, { skill: updated });
}

async function callVaultTotpTool(
  env: Env,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  agentName: string,
): Promise<Response> {
  if (name === "vault_2fa_list") {
    return toolResult(id, await listAuth(env, args));
  }
  if (name === "vault_2fa_get_code") {
    return toolResult(id, await codeFromAuth(env, args, agentName));
  }
  return toolResult(id, "未知工具", true);
}

async function callMachinesTool(
  env: Env,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  auth: { agentId: string; agentName: string },
): Promise<Response> {
  const agentId = auth.agentId;
  const now = Date.now();
  if (name === "machines_list") {
    const kind = argString(args, "kind");
    if (kind !== undefined && kind !== "") {
      if (kind !== "server" && kind !== "cloud" && kind !== "worker") return toolResult(id, "类型不正确", true);
      const rows = await listMachines(env.DB, kind);
      return toolResult(id, { machines: rows.map(machinePublic) });
    }
    const rows = await listMachines(env.DB, null);
    return toolResult(id, { machines: rows.map(machinePublic) });
  }
  if (name === "machines_get") {
    const machineId = argString(args, "machine_id") ?? "";
    const machineName = argString(args, "name") ?? "";
    if (!machineId.trim() && !machineName.trim()) return toolResult(id, "请提供 machine_id 或 name", true);
    const row = await getMachineForAgent(env.DB, machineId.trim(), machineName.trim(), agentId, now);
    if (!row) return toolResult(id, "机器不存在", true);
    return toolResult(id, { machine: machinePublic(row) });
  }
  if (name === "machines_report") {
    const updated = await reportMachine(env.DB, args, agentId, now);
    return toolResult(id, { machine: machinePublic(updated) });
  }
  if (name === "machines_get_access") {
    const machineId = argString(args, "machine_id") ?? "";
    const machineName = argString(args, "name") ?? "";
    if (!machineId.trim() && !machineName.trim()) return toolResult(id, "请提供 machine_id 或 name", true);
    const access = await getMachineAccessForAgent(env.DB, machineId.trim(), machineName.trim(), agentId, vaultKeyOf(env), now);
    if (!access) return toolResult(id, "机器不存在", true);
    return toolResult(id, access);
  }
  if (name === "machines_create") {
    // 与面板同一条创建路径：createMachine 自带 machines_audit 的 create
    // 行（actor 记调用 Agent 名、source "mcp"，与 machines_report 的审计
    // 归属口径一致）；服务器建成后同步探活一次，也与面板一致（面板的
    // test-before-save 实际就是这条「建成即探活」——createMachine 本身
    // 不预检，探活失败不回滚）。代理订阅/节点不在 machines 表里，属另一
    // 个模块，本工具组只管 server / cloud / worker 三类条目。
    const created = await createMachine(env.DB, args, auth.agentName, "mcp", now, vaultKeyOf(env));
    let fresh = created;
    if (created.kind === "server") {
      await probeMachineById(env.DB, created.id, vaultKeyOf(env), auth.agentName, now).catch(() => undefined);
      fresh = (await getMachine(env.DB, created.id)) ?? created;
    }
    const kindLabel = MACHINE_KIND_LABELS[created.kind] ?? created.kind;
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "云主机",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了${kindLabel}「${created.name}」`,
    });
    return toolResult(id, { machine: machinePublic(fresh) });
  }
  if (name === "machines_update" || name === "machines_delete") {
    const machineId = argString(args, "machine_id") ?? "";
    const machineName = argString(args, "name") ?? "";
    if (!machineId.trim() && !machineName.trim()) return toolResult(id, "请提供 machine_id 或 name", true);
    let row = machineId.trim() ? await getMachine(env.DB, machineId.trim()) : null;
    if (!row && machineName.trim()) row = await getMachineByName(env.DB, machineName.trim());
    if (!row) return toolResult(id, "机器不存在", true);
    if (name === "machines_delete") {
      await deleteMachine(env.DB, row.id, auth.agentName, "mcp", now);
      await logOp(env.DB, {
        actor: auth.agentName,
        module: "云主机",
        action: "删除",
        targetId: row.id,
        targetName: row.name,
        text: `删除了「${row.name}」`,
      });
      return toolResult(id, { machine: machinePublic(row), deleted: true });
    }
    const { machine_id: _omit, ...patch } = args;
    const patchBody: Record<string, unknown> = { ...patch };
    // 只用 name 定位时 name 是定位键而非新名（改名走 machine_id + 新 name）。
    if (!machineId.trim()) delete patchBody.name;
    const updated = await updateMachine(env.DB, row.id, patchBody, auth.agentName, "mcp", now, vaultKeyOf(env));
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "云主机",
      action: "修改",
      targetId: row.id,
      targetName: updated.name,
      text: `修改了「${updated.name}」`,
    });
    return toolResult(id, { machine: machinePublic(updated) });
  }
  return toolResult(id, "未知工具", true);
}

async function callSkillsTool(
  env: Env,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  auth: { agentId: string; agentName: string },
): Promise<Response> {
  const now = Date.now();
  // 切读开时 Skills 整组走仓库：列表 / 读取按仓库行拼装，写入落仓库。
  // cutover 关时 repoSkills 为 null，下面的 D1 老路一字不改。
  const repoRows = await repoRowsOrNull(env, "skill");
  const repoSkills = repoRows ? repoRows.map(skillRowFromRepo) : null;
  if (name === "skills_list") {
    const rows = repoSkills ?? (await listSkills(env.DB, null));
    // 与 D1 一致：按 created_at 升序、同刻按创建先后（仓库行没有 rowid，
    // 按 id 兜底稳定排序）。
    const ordered = [...rows].sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
    return toolResult(id, { skills: ordered.map(skillSummary) });
  }
  if (name === "skills_get") {
    const skillId = argString(args, "skill_id") ?? "";
    const skillName = argString(args, "name") ?? "";
    if (!skillId.trim() && !skillName.trim()) return toolResult(id, "请提供 skill_id 或 name", true);
    if (repoSkills) {
      const row = resolveRepoSKill(repoSkills, skillId.trim(), skillName.trim());
      if (!row) return toolResult(id, "技能不存在", true);
      // 与 getSkillForAgent 同一条获取审计：读成功先落 mcp_fetch_audit。
      await prepare(env.DB, "INSERT INTO mcp_fetch_audit (id, agent_id, server_id, created_at) VALUES (?, ?, ?, ?)", [
        crypto.randomUUID(),
        auth.agentId,
        row.id,
        now,
      ]).run();
      const staleInfo = row.source === "auto" ? await getStaleStatusForSkill(env, row.id) : null;
      if (staleInfo && staleInfo.stale) {
        return toolResult(id, {
          skill: row,
          stale: true,
          stale_reason: staleInfo.stale_reason,
          stale_reasons: staleInfo.stale_reasons,
          stale_hint: "这份自动生成的对接 Skill 已过期，请提醒管理员在面板 Agent 概览或系统设置「对接 Skill」重新生成。",
        });
      }
      return toolResult(id, { skill: row });
    }
    const row = await getSkillForAgent(env.DB, skillId.trim(), skillName.trim(), auth.agentId, now);
    if (!row) return toolResult(id, "技能不存在", true);
    const staleInfo = row.source === "auto" ? await getStaleStatusForSkill(env, row.id) : null;
    if (staleInfo && staleInfo.stale) {
      return toolResult(id, {
        skill: row,
        stale: true,
        stale_reason: staleInfo.stale_reason,
        stale_reasons: staleInfo.stale_reasons,
        stale_hint: "这份自动生成的对接 Skill 已过期，请提醒管理员在面板 Agent 概览或系统设置「对接 Skill」重新生成。",
      });
    }
    return toolResult(id, { skill: row });
  }
  if (name === "skills_create") {
    if (repoSkills) {
      const created = await createRepoSkill(env, args, auth.agentName, now);
      await logOp(env.DB, {
        actor: auth.agentName,
        module: "Skills",
        action: "添加",
        targetId: created.id,
        targetName: created.name,
        text: `添加了Skills「${created.name}」`,
      });
      if (created.source !== "auto") await autoRegenerateSkills(env, { actor: auth.agentName, reason: "Skill 索引已变化", now });
      return toolResult(id, { skill: created });
    }
    const created = await createSkill(env.DB, args, now);
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "Skills",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了Skills「${created.name}」`,
    });
    if (created.source !== "auto") await autoRegenerateSkills(env, { actor: auth.agentName, reason: "Skill 索引已变化", now });
    return toolResult(id, { skill: created });
  }
  if (name === "skills_update" || name === "skills_delete") {
    const skillId = argString(args, "skill_id") ?? "";
    const skillName = argString(args, "name") ?? "";
    if (!skillId.trim() && !skillName.trim()) return toolResult(id, "请提供 skill_id 或 name", true);
    if (repoSkills) {
      const res = await writeRepoSKill(env, id, name, args, repoSkills, skillId.trim(), skillName.trim(), auth.agentName, now);
      const target = resolveRepoSKill(repoSkills, skillId.trim(), skillName.trim());
      if (target && target.source !== "auto") await autoRegenerateSkills(env, { actor: auth.agentName, reason: "Skill 索引已变化", now });
      return res;
    }
    // 定位口径与 skills_get 一致（先 id 后 name），但写路径不记获取审计。
    let row = skillId.trim() ? await getSkill(env.DB, skillId.trim()) : null;
    if (!row && skillName.trim()) row = await getSkillByName(env.DB, skillName.trim());
    if (!row) return toolResult(id, "技能不存在", true);
    if (name === "skills_delete") {
      await deleteSkill(env.DB, row.id);
      await logOp(env.DB, {
        actor: auth.agentName,
        module: "Skills",
        action: "删除",
        targetId: row.id,
        targetName: row.name,
        text: `删除了Skills「${row.name}」`,
      });
      if (row.source !== "auto") await autoRegenerateSkills(env, { actor: auth.agentName, reason: "Skill 索引已变化", now });
      return toolResult(id, { skill: row, deleted: true });
    }
    const { skill_id: _omit, ...patch } = args;
    const patchBody: Record<string, unknown> = { ...patch };
    // 只用 name 定位时 name 是定位键而非新名（改名走 skill_id + 新 name）。
    if (!skillId.trim()) delete patchBody.name;
    const updated = await updateSkill(env.DB, row.id, patchBody, now);
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "Skills",
      action: "修改",
      targetId: row.id,
      targetName: updated.name,
      text: `修改了Skills「${updated.name}」`,
    });
    if (updated.source !== "auto") await autoRegenerateSkills(env, { actor: auth.agentName, reason: "Skill 索引已变化", now });
    return toolResult(id, { skill: updated });
  }
  return toolResult(id, "未知工具", true);
}

async function callApisTool(
  env: Env,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  auth: { agentId: string; agentName: string },
): Promise<Response> {
  const now = Date.now();
  if (name === "apis_list") {
    const rows = await listApis(env.DB, null);
    return toolResult(id, { apis: rows.map(apiSummary) });
  }
  if (name === "apis_get") {
    const apiId = argString(args, "api_id") ?? "";
    const apiName = argString(args, "name") ?? "";
    if (!apiId.trim() && !apiName.trim()) return toolResult(id, "请提供 api_id 或 name", true);
    const row = await getApiForAgent(env.DB, apiId.trim(), apiName.trim(), auth.agentId, now);
    if (!row) return toolResult(id, "API 条目不存在", true);
    return toolResult(id, { api: apiSummary(row) });
  }
  if (name === "apis_create") {
    const created = await createApi(env.DB, args, now);
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "API",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了API「${created.name}」`,
    });
    return toolResult(id, { api: apiSummary(created) });
  }
  if (name === "apis_update" || name === "apis_delete") {
    const apiId = argString(args, "api_id") ?? "";
    const apiName = argString(args, "name") ?? "";
    if (!apiId.trim() && !apiName.trim()) return toolResult(id, "请提供 api_id 或 name", true);
    // 定位口径与 apis_get 一致（先 id 后 name），但写路径不记获取审计。
    let row = apiId.trim() ? await getApi(env.DB, apiId.trim()) : null;
    if (!row && apiName.trim()) row = await getApiByName(env.DB, apiName.trim());
    if (!row) return toolResult(id, "API 条目不存在", true);
    if (name === "apis_delete") {
      await deleteApi(env.DB, row.id);
      await logOp(env.DB, {
        actor: auth.agentName,
        module: "API",
        action: "删除",
        targetId: row.id,
        targetName: row.name,
        text: `删除了API「${row.name}」`,
      });
      return toolResult(id, { api: apiSummary(row), deleted: true });
    }
    const { api_id: _omit, ...patch } = args;
    const patchBody: Record<string, unknown> = { ...patch };
    // 只用 name 定位时 name 是定位键而非新名（改名走 api_id + 新 name）。
    if (!apiId.trim()) delete patchBody.name;
    const updated = await updateApi(env.DB, row.id, patchBody, now);
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "API",
      action: "修改",
      targetId: row.id,
      targetName: updated.name,
      text: `修改了API「${updated.name}」`,
    });
    return toolResult(id, { api: apiSummary(updated) });
  }
  return toolResult(id, "未知工具", true);
}

// agents_* 工具组（高级域 agents_other）：只能操作「其他」Agent。自我门
// 分两层：toolAccessError 先按 agent_id / name 参数预判（403 口径），这里
// 解析出目标后再按 id 复判一次——name 定位命中自己、或 id 与 name 指向
// 不同人时以解析结果为准。OAuth 应用身份没有「自己」这个 Agent 行：
// 按 id / name 定位不到自己，直接走目标逻辑（列表为空过滤无效果）。
const AGENTS_SELF_ERROR = "只能操作其他 Agent，不能用这个工具操作自己";

async function callAgentsTool(
  env: Env,
  request: Request,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  auth: { agentId: string; agentName: string },
): Promise<Response> {
  if (name === "agents_list") {
    const agents = await listAgents(env.DB);
    return toolResult(id, { agents: agents.filter((agent) => agent.id !== auth.agentId) });
  }
  const agentId = argString(args, "agent_id") ?? "";
  const targetName = argString(args, "name") ?? "";
  if (!agentId.trim() && !targetName.trim()) return toolResult(id, "请提供 agent_id 或 name", true);
  const target = await resolveAgent(env.DB, agentId.trim(), targetName.trim());
  if (!target) return toolResult(id, "未找到 Agent", true);
  if (target.id === auth.agentId) return toolResult(id, AGENTS_SELF_ERROR, true);
  if (name === "agents_get") {
    // 令牌与接入地址：revealAgentToken 先写 agents_audit（actor = 调用
    // Agent 名）再解密，审计写不进就 503、不返回令牌（fail-closed）。
    const revealed = await revealAgentToken(env, target.id, auth.agentName);
    if (!revealed.ok) return toolResult(id, revealed.error, true);
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "Agent",
      action: "查看",
      targetId: target.id,
      targetName: target.name,
      text: `复制了 Agent「${target.name}」的密钥`,
    });
    const endpoint = new URL(request.url).origin + "/mcp?token=" + encodeURIComponent(revealed.token);
    return toolResult(id, { agent: target, token: revealed.token, endpoint });
  }
  if (name === "agents_rotate_token") {
    const rotated = await rotateAgentToken(env, target.id, auth.agentName);
    if (!rotated.ok) return toolResult(id, rotated.error, true);
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "Agent",
      action: "轮换密钥",
      targetId: target.id,
      targetName: target.name,
      text: `轮换了 Agent「${target.name}」的密钥`,
    });
    return toolResult(id, { agent: rotated.agent, token: rotated.token });
  }
  if (name === "agents_set_enabled") {
    if (typeof args.enabled !== "boolean") return toolResult(id, "请提供 enabled（true 或 false）", true);
    const status = args.enabled ? "active" : "disabled";
    // 启停走面板同款 updateAgent({status})，不用 disableAgent（它记的是
    // delete 审计、语义是删除相邻路径）；updateAgent 自己写 update 审计。
    const updated = await updateAgent(env.DB, target.id, { status });
    if (!updated.ok) return toolResult(id, updated.error, true);
    const action = args.enabled ? "启用" : "停用";
    await logOp(env.DB, {
      actor: auth.agentName,
      module: "Agent",
      action,
      targetId: target.id,
      targetName: target.name,
      text: `${action}了 Agent「${target.name}」`,
    });
    return toolResult(id, { agent: updated.agent });
  }
  return toolResult(id, "未知工具", true);
}

// vault_* 工具组（vault_2fa_* 除外，那组只认 totp.read、走
// callVaultTotpTool）：保险库条目 / 模型网关的读写，全部复用
// vault.ts 的面板同款函数（createEntry / updateEntry / …自带校验与密封）。
// 明文只从 vault_get_* 出：revealSecret 先写 vault_access_log（actor =
// 调用 Agent 名）与 oplog 再解密，审计写不进就不返回明文（fail-closed）。
// 定位口径与同类工具一致：先 id 后 name，name 只
// 作定位时不能改名。
async function callVaultTool(
  env: Env,
  id: unknown,
  name: string,
  args: Record<string, unknown>,
  agentName: string,
): Promise<Response> {
  const now = Date.now();
  if (name === "vault_list_entries") {
    const rows = await listEntries(env.DB);
    return toolResult(id, { entries: rows.map(entryPublic) });
  }
  if (name === "vault_list_gateways") {
    const rows = await listGateways(env.DB);
    return toolResult(id, { gateways: rows.map(gatewayPublic) });
  }

  const resolveEntry = async (): Promise<VaultEntryRow | null> => {
    const entryId = argString(args, "entry_id") ?? "";
    const entryName = argString(args, "name") ?? "";
    if (!entryId.trim() && !entryName.trim()) return null;
    const rows = await listEntries(env.DB);
    return (
      (entryId.trim() ? rows.find((row) => row.id === entryId.trim()) : undefined) ??
      (entryName.trim() ? rows.find((row) => row.name === entryName.trim()) : undefined) ??
      null
    );
  };
  const resolveGateway = async (): Promise<GatewayRow | null> => {
    const gatewayId = argString(args, "gateway_id") ?? "";
    const gatewayName = argString(args, "name") ?? "";
    if (!gatewayId.trim() && !gatewayName.trim()) return null;
    const rows = await listGateways(env.DB);
    return (
      (gatewayId.trim() ? rows.find((row) => row.id === gatewayId.trim()) : undefined) ??
      (gatewayName.trim() ? rows.find((row) => row.name === gatewayName.trim()) : undefined) ??
      null
    );
  };

  if (name === "vault_get_entry") {
    const row = await resolveEntry();
    if (!row) {
      const given = (argString(args, "entry_id") ?? "") || (argString(args, "name") ?? "");
      return toolResult(id, given.trim() ? "条目不存在" : "请提供 entry_id 或 name", true);
    }
    const revealed = await revealSecret(env.DB, env, { kind: "entry", id: row.id }, now, { panel: agentName, agent: agentName });
    return toolResult(id, { entry: { ...entryPublic(row), password: revealed.value } });
  }

  if (name === "vault_get_gateway") {
    const row = await resolveGateway();
    if (!row) {
      const given = (argString(args, "gateway_id") ?? "") || (argString(args, "name") ?? "");
      return toolResult(id, given.trim() ? "网关不存在" : "请提供 gateway_id 或 name", true);
    }
    const revealed = await revealSecret(env.DB, env, { kind: "gateway", id: row.id }, now, { panel: agentName, agent: agentName });
    return toolResult(id, { gateway: { ...gatewayPublic(row), key: revealed.value } });
  }

  if (name === "vault_create_entry") {
    const created = await createEntry(env.DB, env, args, now);
    await logOp(env.DB, {
      actor: agentName,
      module: "保险库",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了保险库条目「${created.name}」`,
    });
    return toolResult(id, { entry: entryPublic(created) });
  }
  if (name === "vault_create_gateway") {
    const created = await createGateway(env.DB, env, args, now);
    await logOp(env.DB, {
      actor: agentName,
      module: "保险库",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了模型网关「${created.name}」`,
    });
    return toolResult(id, { gateway: gatewayPublic(created) });
  }

  if (name === "vault_update_entry" || name === "vault_delete_entry") {
    const entryId = argString(args, "entry_id") ?? "";
    const row = await resolveEntry();
    if (!row) {
      if (!entryId.trim() && !(argString(args, "name") ?? "").trim()) return toolResult(id, "请提供 entry_id 或 name", true);
      return toolResult(id, "条目不存在", true);
    }
    if (name === "vault_delete_entry") {
      const deleted = await deleteEntry(env.DB, row.id);
      await logOp(env.DB, {
        actor: agentName,
        module: "保险库",
        action: "删除",
        targetId: row.id,
        targetName: deleted.name,
        text: `删除了保险库条目「${deleted.name}」`,
      });
      return toolResult(id, { entry: entryPublic(deleted), deleted: true });
    }
    const { entry_id: _omit, ...patch } = args;
    const patchBody: Record<string, unknown> = { ...patch };
    if (!entryId.trim()) delete patchBody.name;
    const updated = await updateEntry(env.DB, env, row.id, patchBody, now);
    await logOp(env.DB, {
      actor: agentName,
      module: "保险库",
      action: "修改",
      targetId: row.id,
      targetName: updated.name,
      text: `修改了保险库条目「${updated.name}」`,
    });
    return toolResult(id, { entry: entryPublic(updated) });
  }
  if (name === "vault_update_gateway" || name === "vault_delete_gateway") {
    const gatewayId = argString(args, "gateway_id") ?? "";
    const row = await resolveGateway();
    if (!row) {
      if (!gatewayId.trim() && !(argString(args, "name") ?? "").trim()) return toolResult(id, "请提供 gateway_id 或 name", true);
      return toolResult(id, "网关不存在", true);
    }
    if (name === "vault_delete_gateway") {
      const deleted = await deleteGateway(env.DB, row.id);
      await logOp(env.DB, {
        actor: agentName,
        module: "保险库",
        action: "删除",
        targetId: row.id,
        targetName: deleted.name,
        text: `删除了模型网关「${deleted.name}」`,
      });
      return toolResult(id, { gateway: gatewayPublic(deleted), deleted: true });
    }
    const { gateway_id: _omit, ...patch } = args;
    const patchBody: Record<string, unknown> = { ...patch };
    if (!gatewayId.trim()) delete patchBody.name;
    const updated = await updateGateway(env.DB, env, row.id, patchBody, now);
    await logOp(env.DB, {
      actor: agentName,
      module: "保险库",
      action: "修改",
      targetId: row.id,
      targetName: updated.name,
      text: `修改了模型网关「${updated.name}」`,
    });
    return toolResult(id, { gateway: gatewayPublic(updated) });
  }
  return toolResult(id, "未知工具", true);
}

function readString(value: unknown): string | null {
  if (value == null) return "";
  if (typeof value !== "string") return null;
  return value;
}

function bearerToken(request: Request): { token: string; viaQuery: boolean } | null {
  const header = request.headers.get("authorization");
  if (header) {
    const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
    if (match?.[1]) return { token: match[1], viaQuery: false };
  }
  // The panel hands out endpoint URLs with the token in the query string
  // so a bare URL is enough to configure a client. The Authorization
  // header stays the primary channel and wins whenever it carries a
  // usable bearer; the query value goes through the exact same
  // authenticateAgent check as a header token. OAuth access tokens are
  // the exception: header-only, query copies are refused in
  // authenticateMcp.
  const fromQuery = new URL(request.url).searchParams.get("token");
  return fromQuery ? { token: fromQuery, viaQuery: true } : null;
}

function idOf(record: { id?: unknown }): unknown {
  return record.id === undefined ? null : record.id;
}

function rpcResult(id: unknown, result: unknown, status = 200): Response {
  return json({ jsonrpc: "2.0", id, result }, status);
}

function rpcError(
  id: unknown,
  code: number,
  message: string,
  status = 200,
  headers?: HeadersInit,
): Response {
  return json({ jsonrpc: "2.0", id, error: { code, message } }, status, headers);
}

function toolResult(id: unknown, payload: unknown, isError = false): Response {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  const result: Record<string, unknown> = { content: [{ type: "text", text }] };
  if (isError) result.isError = true;
  else if (payload && typeof payload === "object") result.structuredContent = payload;
  return rpcResult(id, result);
}

async function readBody(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; code: number; message: string; status: number }> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0 || length > MAX_BODY_BYTES) {
      return { ok: false, code: -32600, message: "请求格式不正确", status: 400 };
    }
  }
  try {
    let size = 0;
    const value = await boundedJson(request, MAX_BODY_BYTES, (bytes) => { size = bytes; });
    const envelope = value as { method?: unknown; params?: { name?: unknown } } | null;
    if (size > 64 * 1024 && (envelope?.method !== "tools/call" ||
      typeof envelope.params?.name !== "string" || !isCloudMailToolName(envelope.params.name) || toolPermissionOf(envelope.params.name))) {
      return { ok: false, code: -32600, message: "请求格式不正确", status: 400 };
    }
    return { ok: true, value };
  } catch (error) {
    if (error instanceof CloudMailError) return { ok: false, code: -32600, message: "请求格式不正确", status: 400 };
    return { ok: false, code: -32700, message: "解析失败", status: 400 };
  }
}
