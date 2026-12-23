import { repoCutoverOn, repoDelete, repoGetEntity, repoListEntities, repoWrite, repoWriteGate } from "./repo-storage";
// Panel REST for the memory board. Routes sit behind the admin session gate
// (the caller in index.ts has already authenticated); mutations additionally
// pass the cross-site check here, same as calendar-http.

import { isCrossSite, json, readJsonBody, readJsonLimited } from "./http";
import type { Env, WaitCtx } from "./env";
import {
  MemError,
  createMemory,
  createMemoryGroup,
  deleteMemory,
  deleteMemoryGroup,
  listMemories,
  listMemoryGroups,
  memoryGroupPublic,
  memoryPublic,
  parseTags,
  renameMemoryGroup,
  searchMemories,
  updateMemory,
} from "./memory";
import { ingestMemories, mergeSimilarTags, normalizeAiTags, suggestTags, tagOneMemory, tagUntaggedMemories } from "./memory-ai";
import { embedMemoryNow } from "./memory-vector";
import {
  approveProposal,
  listProposalViews,
  rejectProposal,
} from "./memory-proposals";
import { logOp, panelActor } from "./oplog";

const MAX_BODY_BYTES = 256 * 1024;
const CHANNEL = { actor: "user", source: "panel", auditReads: false };

export async function handleMemoryRequest(request: Request, env: Env, ctx: WaitCtx, path: string): Promise<Response | null> {
  if (request.method.toUpperCase() !== "GET" && isCrossSite(request)) {
    return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  }
  try {
    if (path.startsWith("/api/memory") && request.method.toUpperCase() !== "GET") { const gate = await repoWriteGate(env); if (gate) return gate; }
    if (path === "/api/memory") return await memories(request, env, ctx);
    // 具体路径必须排在 /api/memory/:id 通配之前，否则 ingest、groups、
    // tag-untagged、proposals 会被当成记忆 id 吃掉。
    if (path === "/api/memory/ingest") return await ingest(request, env, ctx);
    if (path === "/api/memory/tag-untagged") return await tagUntagged(request, env);
    if (path === "/api/memory/proposals") return await proposalsList(request, env);
    const proposalAct = /^\/api\/memory\/proposals\/([A-Za-z0-9_-]+)\/(approve|reject)$/.exec(path);
    if (proposalAct && proposalAct[1] && proposalAct[2]) return await proposalActOne(request, env, proposalAct[1], proposalAct[2]);
    // 存量近义合并。单数写法是本模块的路由约定，双数别名对角兼容旧写法。
    if (path === "/api/memory/tags/merge" || path === "/api/memories/tags/merge") return await mergeTags(request, env);
    if (path === "/api/memory/groups") return await groups(request, env);
    const groupOne = /^\/api\/memory\/groups\/([A-Za-z0-9_-]+)$/.exec(path);
    if (groupOne && groupOne[1]) return await groupOneHandler(request, env, groupOne[1]);
    const tag = /^\/api\/memory\/([A-Za-z0-9_-]+)\/tag$/.exec(path);
    if (tag && tag[1]) return await tagOne(request, env, tag[1]);
    const one = /^\/api\/memory\/([A-Za-z0-9_-]+)$/.exec(path);
    if (one && one[1]) return await memoryOne(request, env, ctx, one[1]);
    return null;
  } catch (error) {
    if (error instanceof MemError) return json({ ok: false, error: error.message }, error.status);
    throw error;
  }
}

// ---------------------------------------------------------------------------
// 切读（线 C）：memory 域 cutover 打开时，面板的读路径改成仓库行，写路径改
// 成 repoWrite/repoDelete，D1 旧表不再读写（旧行已经删空，写回去就是复活）。
// 切读关着时 repoListEntities 返回 null，所有分支原样走下面的 D1 老路，响应
// 形状一个字节都不变。
//
// 仓库行比 D1 缺不少列（ai_state、pinned_at、weight、access_count…），memoryPublic
// 对这些列有默认值，所以仓库行直接喂给同一个 shaping 函数就得到同构响应。
// 缺的列在写路径上也不会被伪造：只写进仓库文件的那组字段，见 repoMemoryRow。

function numOf(value: unknown): number | null {
  const number = typeof value === "number" ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

// 仓库行是 frontmatter 字段 + 正文，「活着」的口径对齐 listMemories 的默认
// 视图（未删除、未失效、未过期）。repoListEntities 也会滤一遍，这里再滤一
// 次是为了详情/搜索这些不走列表的入口拿到同一份口径。
function memoryAlive(row: Record<string, any>, now: number): boolean {
  if (row.deleted_at != null) return false;
  if (Number(row.invalidated ?? 0) !== 0) return false;
  // 仓库文件的 frontmatter 里没写 expires_at 的行读回来是 null；Number(null) 是 0，
  // 直接 numOf 会把它当成「1970 年就过期了」，刚写进去的记忆立刻变成已删除。
  const expires = row.expires_at == null || row.expires_at === "" ? null : numOf(row.expires_at);
  return expires == null || expires > now;
}

// 面板列表读序：置顶组在前，组内 weight 降序、updated_at 降序。仓库行没有
// pinned_at，就是全未置顶，等价于只看后两个键。
function memoryReadOrder(a: Record<string, any>, b: Record<string, any>): number {
  const pinnedA = a.pinned_at != null ? 0 : 1;
  const pinnedB = b.pinned_at != null ? 0 : 1;
  if (pinnedA !== pinnedB) return pinnedA - pinnedB;
  const weightA = numOf(a.weight) ?? 0;
  const weightB = numOf(b.weight) ?? 0;
  if (weightB !== weightA) return weightB - weightA;
  const updatedA = numOf(a.updated_at) ?? 0;
  const updatedB = numOf(b.updated_at) ?? 0;
  if (updatedB !== updatedA) return updatedB - updatedA;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// 搜索口径与 searchMemoriesLike 一致：标题、正文、标签 JSON 子串（LIKE 的
// % _ 一律当空白），比较不分大小写（D1 的 LIKE 默认如此）。
function memoryMatches(row: Record<string, any>, needle: string): boolean {
  const like = needle.replace(/[%_]/g, " ");
  const haystack = [row.title ?? "", row.content ?? "", row.tags_json ?? ""].join("\n").toLowerCase();
  return haystack.includes(like.toLowerCase());
}

async function repoMemoryRows(env: Env): Promise<Record<string, any>[]> {
  const rows = await repoListEntities(env, "memory");
  const now = Date.now();
  return (rows ?? []).filter((row) => memoryAlive(row, now));
}

function pageRows<T>(rows: T[], options: { limit?: number | null; offset?: number | null }, cap = 500): T[] {
  const limit = typeof options.limit === "number" && options.limit > 0 ? Math.min(Math.floor(options.limit), cap) : cap;
  const offset = typeof options.offset === "number" && options.offset > 0 ? Math.floor(options.offset) : 0;
  return rows.slice(offset, offset + limit);
}

// 读一个记忆（详情与写路径共用）：cutover 开 → 仓库行或 null；关 → undefined。
async function memoryLookup(env: Env, id: string): Promise<Record<string, any> | null | undefined> {
  const row = await repoGetEntity(env, "memory", id);
  if (row === undefined || row === null) return row;
  if (!memoryAlive(row, Date.now())) return null;
  return row;
}

// 写仓库的行：只放 encodeEntity(memory) 认识的字段。缺省值补成与 D1 新建行
// 一致的值（version 1、invalidated 0、deleted_at null），其余字段原样带上。
function repoMemoryRow(row: Record<string, any>, content?: string): Record<string, any> {
  return {
    id: row.id,
    title: row.title ?? "",
    scope: row.scope ?? "全局",
    source: row.source ?? "panel",
    tags_json: typeof row.tags_json === "string" ? row.tags_json : JSON.stringify(row.tags ?? []),
    version: Math.max(1, Math.floor(numOf(row.version) ?? 1)),
    created_at: numOf(row.created_at) ?? Date.now(),
    updated_at: numOf(row.updated_at) ?? Date.now(),
    group_id: row.group_id ?? null,
    kind: row.kind ?? null,
    agent_name: row.agent_name ?? null,
    // 「没有过期时间」在仓库文件里就是 null；numOf(null) 会变成 0，写出一个
    // 1970 年就到期的行，读回来当已删除。这里必须保住 null。
    expires_at: row.expires_at == null || row.expires_at === "" ? null : numOf(row.expires_at),
    supersedes_id: row.supersedes_id ?? null,
    invalidated: Number(row.invalidated ?? 0) === 1 ? 1 : 0,
    content: content ?? (typeof row.content === "string" ? row.content : ""),
  };
}

// 标签总量上限（MAX_MEMORY_TAGS）在仓库模式下按仓库现有记忆统计，口径同
// memory.ts 的 listMemoryTagStats：归一 key 去重、累计条数。只读不改
// memory.ts，所以这里自己算一遍。
function memoryTagStats(rows: Array<Record<string, any>>): Array<{ key: string; name: string; count: number }> {
  const byKey = new Map<string, { key: string; name: string; count: number }>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const tag of parseTags(typeof row.tags_json === "string" ? row.tags_json : "[]")) {
      const key = tag.trim().replace(/\s+/g, " ").toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const found = byKey.get(key);
      if (found) found.count += 1;
      else byKey.set(key, { key, name: tag.trim().replace(/\s+/g, " "), count: 1 });
    }
  }
  return [...byKey.values()];
}

const MAX_MEMORY_TAGS_PANEL = 30;

function assertRepoTagCapacity(
  stats: Array<{ key: string; count: number }>,
  proposed: string[],
  previous: string[] = [],
): void {
  const library = new Map(stats.map((stat) => [stat.key, stat.count]));
  const previousKeys = new Set(previous.map((tag) => tag.trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean));
  const proposedKeys = new Set(proposed.map((tag) => tag.trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean));
  let additions = 0;
  for (const key of proposedKeys) {
    if (library.has(key) || previousKeys.has(key)) continue;
    additions++;
  }
  if (additions === 0) return;
  let freed = 0;
  for (const key of previousKeys) {
    if (proposedKeys.has(key)) continue;
    if (library.has(key) && (library.get(key) ?? 0) <= 1) freed++;
  }
  if (stats.length - freed + additions > MAX_MEMORY_TAGS_PANEL) {
    throw new MemError("标签总数已达上限 " + MAX_MEMORY_TAGS_PANEL + "，请选用已有标签或先合并标签", 400);
  }
}

// 入参清洗：口径与 memory.ts 的 createMemory/updateMemory 一致（标题必填、
// 作用域缺省「全局」、正文上限、标签去重）。仓库模式下 group_id 不作存在性
// 校验——memory_groups 本轮没切读，D1 分组表与仓库行没有对应关系。
function repoMemoryTitle(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new MemError("请填写标题");
  const title = value.trim();
  if (title.length > 200) throw new MemError("标题过长");
  return title;
}

function repoMemoryScope(value: unknown): string {
  if (value == null) return "全局";
  if (typeof value !== "string") throw new MemError("作用域格式不正确");
  const scope = value.trim();
  if (!scope) return "全局";
  if (scope.length > 40) throw new MemError("作用域过长");
  return scope;
}

function repoMemoryContent(value: unknown): string {
  if (value == null) return "";
  if (typeof value !== "string") throw new MemError("内容格式不正确");
  if (value.length > 200 * 1024) throw new MemError("内容过长");
  return value;
}

function repoMemoryTags(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new MemError("标签格式不正确");
  const tags: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new MemError("标签格式不正确");
    const tag = item.trim();
    if (tag && !tags.includes(tag)) tags.push(tag);
    if (tags.length >= 32) break;
  }
  return tags;
}

function repoMemoryWeight(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new MemError("权重格式不正确");
  const weight = Math.floor(value);
  if (weight < 0 || weight > 100) throw new MemError("权重需在 0 到 100 之间");
  return weight;
}

function repoMemoryPinned(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new MemError("置顶格式不正确");
  return value;
}

function repoMemoryGroupId(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new MemError("分组格式不正确");
  const groupId = value.trim();
  return groupId ? groupId : null;
}

async function repoCreateMemory(env: Env, input: Record<string, unknown>, actor: string, now: number): Promise<Record<string, any>> {
  const title = repoMemoryTitle(input.title);
  const scope = repoMemoryScope(input.scope);
  const content = repoMemoryContent(input.content);
  const tags = repoMemoryTags(input.tags) ?? [];
  const groupId = repoMemoryGroupId(input.group_id) ?? null;
  const rows = await repoMemoryRows(env);
  // 精确去重与同名冲突的顺序与 createMemory 一致：先比标题+正文，再比标题+作用域。
  const duplicate = rows.find((row) => row.title === title && row.scope === scope && row.content === content);
  if (duplicate) return duplicate;
  if (rows.some((row) => row.title === title && row.scope === scope)) {
    throw new MemError("同一作用域下已存在同名记忆，请改标题或用编辑", 409);
  }
  assertRepoTagCapacity(memoryTagStats(rows), tags);
  const row = repoMemoryRow({
    id: "mem" + crypto.randomUUID().replace(/-/g, "").slice(0, 24),
    title,
    scope,
    source: CHANNEL.source,
    tags_json: JSON.stringify(tags),
    version: 1,
    created_at: now,
    updated_at: now,
    group_id: groupId,
    kind: typeof input.kind === "string" ? input.kind : null,
    agent_name: typeof input.agent_name === "string" ? input.agent_name : null,
    expires_at: input.expires_at,
    supersedes_id: typeof input.supersedes_id === "string" ? input.supersedes_id : null,
    invalidated: 0,
    content,
  });
  await repoWrite(env, "memory", row, actor);
  return row;
}

async function repoUpdateMemory(
  env: Env,
  current: Record<string, any>,
  input: Record<string, unknown>,
  actor: string,
  now: number,
): Promise<Record<string, any>> {
  const rows = await repoMemoryRows(env);
  const title = input.title === undefined ? String(current.title ?? "") : repoMemoryTitle(input.title);
  const scope = input.scope === undefined ? String(current.scope ?? "全局") : repoMemoryScope(input.scope);
  const content = input.content === undefined ? String(current.content ?? "") : repoMemoryContent(input.content);
  const previousTags = parseTags(typeof current.tags_json === "string" ? current.tags_json : "[]");
  const tags = repoMemoryTags(input.tags) ?? previousTags;
  if (title !== current.title || scope !== current.scope) {
    const clash = rows.find((row) => row.id !== current.id && row.title === title && row.scope === scope);
    if (clash) throw new MemError("同一作用域下已存在同名记忆，请改标题或用编辑", 409);
  }
  assertRepoTagCapacity(memoryTagStats(rows), tags, previousTags);
  const groupId = repoMemoryGroupId(input.group_id);
  // 权重与置顶仍按 D1 的口径校验（格式错就 400），但仓库文件没有这两列，
  // 校验通过后不落盘——与列表/详情里读到的「0 / 未置顶」保持一致。
  repoMemoryWeight(input.weight);
  repoMemoryPinned(input.pinned);
  const row = repoMemoryRow(
    {
      ...current,
      title,
      scope,
      tags_json: JSON.stringify(tags),
      group_id: groupId !== undefined ? groupId : current.group_id,
      version: Math.max(1, Math.floor(numOf(current.version) ?? 1)) + 1,
      updated_at: now,
      deleted_at: null,
    },
    content,
  );
  await repoWrite(env, "memory", row, actor);
  return row;
}

async function memories(request: Request, env: Env, ctx: WaitCtx): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const url = new URL(request.url);
    const scope = url.searchParams.get("scope");
    const query = (url.searchParams.get("q") || "").trim();
    if ((await repoListEntities(env, "memory")) !== null) {
      // 切读：作用域与关键词先筛，再按面板读序排，最后切 500 条（与 D1 路的
      // limit 500 对齐）。仓库模式没有 FTS，搜索退化为子串匹配，口径即
      // searchMemoriesLike 的回退分支。
      const matched = (await repoMemoryRows(env))
        .filter((row) => (scope ? row.scope === scope : true))
        .filter((row) => (query ? memoryMatches(row, query) : true))
        .sort(memoryReadOrder);
      return json({ ok: true, memories: pageRows(matched, { limit: 500 }).map((row) => memoryPublic(row as any)) });
    }
    // 面板搜索与 MCP memory_search 共用 searchMemories（FTS 相关度排序，
    // 不可用或零命中时自动回退 LIKE）；无关键词时仍走全量列表读序。
    const rows = query
      ? await searchMemories(env.DB, query, scope || null, { limit: 500 })
      : await listMemories(env.DB, { scope: scope || null });
    return json({ ok: true, memories: rows.map(memoryPublic) });
  }
  if (method === "POST") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    if (await repoCutoverOn(env, "memory")) {
      const actor = await panelActor(request, env);
      const created = await repoCreateMemory(env, body, actor, Date.now());
      await logOp(env.DB, {
        actor,
        module: "记忆",
        action: "添加",
        targetId: created.id,
        targetName: created.title,
        text: `添加了记忆「${created.title}」`,
      });
      return json({ ok: true, memory: memoryPublic(created as any) }, 201);
    }
    const created = await createMemory(env.DB, body, CHANNEL, Date.now(), { ai: { env, ctx } });
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "记忆",
      action: "添加",
      targetId: created.id,
      targetName: created.title,
      text: `添加了记忆「${created.title}」`,
    });
    return json({ ok: true, memory: memoryPublic(created) }, 201);
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET, POST" });
}

async function ingest(request: Request, env: Env, ctx: WaitCtx): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  // 智能录入（ingest）依赖 D1 记忆行做 AI 拆分与后台补全队列（memory-jobs 扫
  // memories）。切读后这条批处理没有等价实现，所以明确报错而不是对着空表
  // 假装保存成功——用户在面板"保存"时丢的是一整段新内容，静默成功最糟。
  if (await repoCutoverOn(env, "memory")) {
    return json(
      {
        ok: false,
        error: "仓库模式下智能录入暂不支持，请改用普通添加记忆",
        code: "repository_mode_unsupported",
      },
      409,
    );
  }
  const result = await ingestMemories(env, body, CHANNEL, Date.now(), ctx);
  await logOp(env.DB, {
    actor: await panelActor(request, env),
    module: "记忆",
    action: "添加",
    targetId: null,
    targetName: null,
    text: result.pending
      ? "通过智能录入添加了 1 条记忆（AI 拆分与打标待后台补全）"
      : result.split
        ? `通过智能录入添加了记忆，AI 拆成 ${result.memories.length} 条`
        : "通过智能录入添加了 1 条记忆（AI 不可用，整段保存）",
  });
  // 写入路径顺手补当前一条向量，失败不影响返回（回填由 cron 兜底）。
  for (const memory of result.memories) {
    ctx.waitUntil(embedMemoryNow(env, memory.id).catch(() => undefined));
  }
  return json(
    {
      ok: true,
      split: result.split,
      pending: result.pending,
      count: result.memories.length,
      memories: result.memories.map(memoryPublic),
    },
    201,
  );
}

async function proposalsList(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET" });
  }
  // 提案行本身留在 D1（memory_proposals 不在四域仓库里），但列表会给每条提
  // 案回填关联记忆的标题。切读后 D1 的 memories 是空表，回填全是「（记忆已
  // 不存在）」，所以切读开时用仓库行补标题，形状不变。
  const repoRows = await repoListEntities(env, "memory");
  const url = new URL(request.url);
  const status = (url.searchParams.get("status") || "pending").trim() || "pending";
  const proposals = await listProposalViews(env.DB, status);
  if (repoRows === null) return json({ ok: true, proposals });
  const titles = new Map<string, string>(repoRows.map((row) => [String(row.id), String(row.title ?? "")]));
  return json({
    ok: true,
    proposals: proposals.map((proposal: any) => ({
      ...proposal,
      memories: (Array.isArray(proposal.memories) ? proposal.memories : []).map((item: any) => {
        const title = titles.get(String(item.id));
        return { id: item.id, title: title ?? item.title ?? "（记忆已不存在）" };
      }),
    })),
  });
}

// 提案的落地动作（失效/合并/摘要/改标签）全部实现在 memory.ts 与
// memory-ai.ts 里，读写的是 D1 记忆行。切读后那两张表没有行，批准只会对着
// 空表操作——所以批准返回明确错误；拒绝只改 memory_proposals 的状态，与记忆
// 表无关，仓库模式下照旧可用。
const PROPOSAL_REPO_ERROR = "仓库模式下记忆整理提案暂不支持落地，请先切回 D1 或手工处理";

async function proposalActOne(request: Request, env: Env, id: string, action: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  const actor = await panelActor(request, env);
  const now = Date.now();
  if (action === "approve") {
    if (await repoCutoverOn(env, "memory")) {
      return json({ ok: false, error: PROPOSAL_REPO_ERROR, code: "repository_mode_unsupported" }, 409);
    }
    const result = await approveProposal(env, id, actor, now);
    await logOp(env.DB, {
      actor,
      module: "记忆",
      action: "批准提案",
      targetId: id,
      targetName: null,
      text: `批准了记忆整理提案（${result.proposal.type}），动作：${result.action}`,
    });
    return json({ ok: true, proposal: result.proposal, action: result.action, updated: result.updated });
  }
  const rejected = await rejectProposal(env.DB, id, actor, now);
  await logOp(env.DB, {
    actor,
    module: "记忆",
    action: "拒绝提案",
    targetId: id,
    targetName: null,
    text: `拒绝了记忆整理提案（${rejected.type}）`,
  });
  return json({ ok: true, proposal: rejected });
}

async function tagUntagged(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  // 补打标扫的是 D1 记忆行（tagUntaggedMemories 自己 SELECT memories），切读
  // 后没有行可扫。等价实现要么读仓库再逐条 ensure 标签（会改 memory.ts 的落
  // 库路径，超出本线文件范围），要么明确报错：这里选后者，不返回「扫描 0 条」
  // 的假成功。
  if (await repoCutoverOn(env, "memory")) {
    return json(
      { ok: false, error: "仓库模式下批量补标签暂不支持，请在单条记忆上打标", code: "repository_mode_unsupported" },
      409,
    );
  }
  const result = await tagUntaggedMemories(env, body.limit, CHANNEL, Date.now());
  if (result.tagged > 0) {
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "记忆",
      action: "打标",
      targetId: null,
      targetName: null,
      text: `AI 补全标签：给 ${result.tagged} 条记忆打上了标签`,
    });
  }
  return json({ ok: true, ...result });
}

async function mergeTags(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  // 近义合并的落地（applyTagPlan → rewriteMemoryTags）是 D1 批量 UPDATE，
  // 切读后无处可改，明确报错而不是回一个空映射。
  if (await repoCutoverOn(env, "memory")) {
    return json(
      { ok: false, error: "仓库模式下批量合并标签暂不支持，请逐条编辑记忆的标签", code: "repository_mode_unsupported" },
      409,
    );
  }
  const result = await mergeSimilarTags(env, CHANNEL, Date.now());
  const merged = Object.keys(result.mapping).length;
  if (merged > 0) {
    // 完整映射进系统日志，方便事后核对哪几个标签被并到了哪里。
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "记忆",
      action: "合并标签",
      targetId: null,
      targetName: null,
      text: `合并近义标签：并掉 ${merged} 个标签，更新 ${result.updated} 条记忆。映射：${JSON.stringify(result.mapping)}`,
    });
  }
  return json({ ok: true, mapping: result.mapping, updated: result.updated });
}

async function tagOne(request: Request, env: Env, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "POST" });
  }
  const current = await memoryLookup(env, id);
  if (current !== undefined && current !== null) {
    // 切读：单条打标的 AI 调用与归一（suggestTags/normalizeAiTags）照旧，
    // 只有落库从 applyAiTags 换成 repoWrite——仓库文件没有 ai_state /
    // ai_pending_at 两列，写回时也不伪造。
    const previousTags = parseTags(typeof current.tags_json === "string" ? current.tags_json : "[]");
    if (previousTags.length > 0) {
      return json({ ok: true, memory: memoryPublic(current as any), skipped: true });
    }
    const existing = memoryTagStats(await repoMemoryRows(env))
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((stat) => stat.name);
    const suggested = await suggestTags(env, String(current.title ?? ""), String(current.content ?? ""), existing);
    const tags = normalizeAiTags(suggested, existing);
    if (!tags.length) throw new MemError("AI 暂不可用，未能打标签", 502);
    const actor = await panelActor(request, env);
    const row = repoMemoryRow(
      {
        ...current,
        tags_json: JSON.stringify(tags),
        version: Math.max(1, Math.floor(numOf(current.version) ?? 1)) + 1,
        updated_at: Date.now(),
      },
      String(current.content ?? ""),
    );
    await repoWrite(env, "memory", row, actor);
    await logOp(env.DB, {
      actor,
      module: "记忆",
      action: "打标",
      targetId: id,
      targetName: row.title,
      text: `给记忆「${row.title}」打上了标签`,
    });
    return json({ ok: true, memory: memoryPublic(row as any), skipped: false });
  }
  const result = await tagOneMemory(env, id, CHANNEL, Date.now());
  if (!result.skipped) {
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "记忆",
      action: "打标",
      targetId: id,
      targetName: result.memory.title,
      text: `给记忆「${result.memory.title}」打上了标签`,
    });
  }
  return json({ ok: true, memory: memoryPublic(result.memory), skipped: result.skipped });
}

async function groups(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const rows = await listMemoryGroups(env.DB);
    // memory_groups 本轮没切读，分组集合仍来自 D1；但 count 是关联 memories
    // 的子查询，切读后 D1 记忆是空表，计数恒为 0。这时改用仓库行按 group_id
    // 统计，关着时原样返回。
    const repoRows = await repoListEntities(env, "memory");
    if (repoRows === null) return json({ ok: true, groups: rows.map(memoryGroupPublic) });
    const live = await repoMemoryRows(env);
    const counts = new Map<string, number>();
    for (const row of live) {
      const groupId = typeof row.group_id === "string" && row.group_id ? row.group_id : null;
      if (!groupId) continue;
      counts.set(groupId, (counts.get(groupId) ?? 0) + 1);
    }
    return json({
      ok: true,
      groups: rows.map((row) => memoryGroupPublic({ ...row, count: counts.get(row.id) ?? 0 })),
    });
  }
  if (method === "POST") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const created = await createMemoryGroup(env.DB, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "添加",
      targetId: created.id,
      targetName: created.name,
      text: `添加了记忆分组「${created.name}」`,
    });
    return json({ ok: true, group: memoryGroupPublic(created) }, 201);
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET, POST" });
}

async function groupOneHandler(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH" || method === "PUT") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const updated = await renameMemoryGroup(env.DB, id, body, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "修改",
      targetId: id,
      targetName: updated.name,
      text: `把记忆分组改名为「${updated.name}」`,
    });
    return json({ ok: true, group: memoryGroupPublic(updated) });
  }
  if (method === "DELETE") {
    const before = (await listMemoryGroups(env.DB)).find((group) => group.id === id);
    // deleteMemoryGroup 会顺手把组内记忆的 group_id 置空（D1 UPDATE）。切读后
    // 记忆行在仓库里，那条 UPDATE 打在空表上等于没做，解绑必须走仓库：逐条把
    // 该分组的记忆 group_id 清掉并递增版本，否则记忆会一直挂着一个不存在的分组。
    const repoRows = await repoListEntities(env, "memory");
    const actor = repoRows === null ? null : await panelActor(request, env);
    if (repoRows !== null && actor !== null) {
      const now = Date.now();
      for (const row of repoRows) {
        if (row.group_id !== id) continue;
        await repoWrite(
          env,
          "memory",
          repoMemoryRow(
            {
              ...row,
              group_id: null,
              version: Math.max(1, Math.floor(numOf(row.version) ?? 1)) + 1,
              updated_at: now,
            },
            String(row.content ?? ""),
          ),
          actor,
        );
      }
    }
    await deleteMemoryGroup(env.DB, id, Date.now());
    const name = before?.name ?? id;
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "分组",
      action: "删除",
      targetId: id,
      targetName: name,
      text: `删除了记忆分组「${name}」`,
    });
    return json({ ok: true });
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "PATCH, DELETE" });
}

async function memoryOne(request: Request, env: Env, ctx: WaitCtx, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    // 切读：单条读与列表走同一份仓库行（memoryLookup 只在切读开时返回非
    // undefined）。关着时原样落到下面的 D1 分支——那条 GET 一直是 405，
    // 面板只靠列表拿正文，所以这里不改关闭态的行为。
    const row = await memoryLookup(env, id);
    if (row === undefined) {
      return json({ ok: false, error: "方法不允许" }, 405, { allow: "PATCH, DELETE" });
    }
    if (row === null || !memoryAlive(row, Date.now())) throw new MemError("记忆不存在或已删除", 404);
    return json({ ok: true, memory: memoryPublic(row as any) });
  }
  if (method === "PATCH" || method === "PUT") {
    const parsed = await readJsonBody(request, MAX_BODY_BYTES, "请求体格式不正确");
    if (!parsed.ok) return parsed.response;
    const body = parsed.value;
    const current = await memoryLookup(env, id);
    if (current === undefined) {
      const updated = await updateMemory(env.DB, id, body, CHANNEL, Date.now(), { ai: { env, ctx } });
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "记忆",
        action: "修改",
        targetId: id,
        targetName: updated.title,
        text: `修改了记忆「${updated.title}」`,
      });
      return json({ ok: true, memory: memoryPublic(updated) });
    }
    if (current === null) throw new MemError("记忆不存在或已删除", 404);
    const actor = await panelActor(request, env);
    const updated = await repoUpdateMemory(env, current, body, actor, Date.now());
    await logOp(env.DB, {
      actor,
      module: "记忆",
      action: "修改",
      targetId: id,
      targetName: updated.title,
      text: `修改了记忆「${updated.title}」`,
    });
    return json({ ok: true, memory: memoryPublic(updated as any) });
  }
  if (method === "DELETE") {
    const current = await memoryLookup(env, id);
    if (current === undefined) {
      const deleted = await deleteMemory(env.DB, id, CHANNEL, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "记忆",
        action: "删除",
        targetId: id,
        targetName: deleted.title,
        text: `删除了记忆「${deleted.title}」`,
      });
      return json({ ok: true, memory: memoryPublic(deleted) });
    }
    if (current === null) throw new MemError("记忆不存在或已删除", 404);
    const actor = await panelActor(request, env);
    // D1 的软删除在仓库模式的等价物是 trash/ 墓碑文件（repoDelete 负责写），
    // 响应里的 deleted_at 用这次删除的时间，形状与软删除的返回一致。
    await repoDelete(env, "memory", id, actor);
    await logOp(env.DB, {
      actor,
      module: "记忆",
      action: "删除",
      targetId: id,
      targetName: current.title,
      text: `删除了记忆「${current.title}」`,
    });
    return json({ ok: true, memory: memoryPublic({ ...current, deleted_at: Date.now() } as any) });
  }
  return json({ ok: false, error: "方法不允许" }, 405, { allow: "PATCH, DELETE" });
}

