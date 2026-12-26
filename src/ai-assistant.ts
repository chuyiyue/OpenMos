// 面板 AI 助手：对话 + 工具白名单操作面板。
// 安全口径（服务端强制，不靠提示词）：
//   - 工具只有下面白名单这些；删除/轮换/权限类操作根本不在表里，
//     模型点名也只会被拒，无法借道内部 API/MCP 的其它能力；
//   - 只读工具直接执行；写工具只生成确认卡，管理员点确认才执行，
//     确认时按白名单重新校验参数，卡片一次性、10 分钟过期；
//   - 审计走 user_ops，只记工具名与参数键名，内容与密钥不入日志；
//   - 限速：每分钟最多 10 条用户消息；每日 token 上限在 ai-config 层。
// 工具协议：模型只输出 JSON {reply, tool}，Workers AI 与自定义
// OpenAI 兼容来源同一套，不依赖各家 function-calling 差异。

import {
  listAiUsage,
  loadAiConfig,
  probeAiConfig,
  runChat,
  saveAiConfig,
  validateAiConfigInput,
  type ChatMessage,
} from "./ai-config";
import type { Env } from "./env";
import { isCrossSite, json, readJsonLimited } from "./http";
import { createMemory, listMemories, searchMemories } from "./memory";
import { logOp, panelActor } from "./oplog";
import { prepare } from "./registry";
import { isCronIntervalOption, readSystemSettings, setCronIntervalHours } from "./settings";

const CHAT_TIMEOUT_MS = 60000;
const MAX_TOOL_ROUNDS = 3;
const MAX_USER_CHARS = 4000;
const RATE_LIMIT_PER_MINUTE = 10;
const ACTION_TTL_MS = 10 * 60 * 1000;
const HISTORY_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

interface ToolDef {
  name: string;
  write: boolean;
  describe: string;
  validate(args: Record<string, unknown>): Record<string, unknown> | null;
  summary(args: Record<string, unknown>): string;
  run(env: Env, args: Record<string, unknown>, actor: string): Promise<unknown>;
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text && text.length <= max ? text : null;
}

async function countRows(env: Env, sql: string): Promise<number> {
  try {
    const row = await prepare(env.DB, sql).first<{ n: number }>();
    return row ? Number(row.n) || 0 : 0;
  } catch {
    return 0;
  }
}

export const AI_TOOLS: ToolDef[] = [
  {
    name: "panel_overview",
    write: false,
    describe: "面板概览计数（记忆/MCP/待办）",
    validate: () => ({}),
    summary: () => "查看面板概览",
    run: async (env) => ({
      memories: await countRows(env, "SELECT COUNT(*) AS n FROM memories WHERE deleted_at IS NULL AND invalidated = 0"),
      mcp_servers: await countRows(env, "SELECT COUNT(*) AS n FROM mcp_servers"),
      open_todos: await countRows(env, "SELECT COUNT(*) AS n FROM agenda_todos WHERE completed_at IS NULL"),
    }),
  },
  {
    name: "memory_search",
    write: false,
    describe: "按关键词搜记忆，args: {query}",
    validate: (args) => {
      const query = cleanText(args.query, 200);
      return query ? { query } : null;
    },
    summary: (args) => `搜索记忆「${String(args.query)}」`,
    run: async (env, args) => {
      const rows = await searchMemories(env.DB, String(args.query), null, { limit: 10 });
      return rows.map((row) => ({ title: row.title, snippet: (row.ai_summary || row.content).slice(0, 200) }));
    },
  },
  {
    name: "memory_recent",
    write: false,
    describe: "最近记忆列表",
    validate: () => ({}),
    summary: () => "查看最近记忆",
    run: async (env) => {
      const rows = await listMemories(env.DB, { limit: 10 });
      return rows.map((row) => ({ title: row.title, updated_at: row.updated_at }));
    },
  },
  {
    name: "mcp_list",
    write: false,
    describe: "MCP 服务列表（名称/状态）",
    validate: () => ({}),
    summary: () => "查看 MCP 列表",
    run: async (env) => {
      try {
        const result = await prepare(env.DB, "SELECT name, ai_status FROM mcp_servers ORDER BY updated_at DESC LIMIT 30").all<{
          name: string;
          ai_status: string;
        }>();
        return Array.isArray(result) ? result : result.results ?? [];
      } catch {
        return [];
      }
    },
  },
  {
    name: "settings_read",
    write: false,
    describe: "当前功能设置",
    validate: () => ({}),
    summary: () => "查看功能设置",
    run: async (env) => {
      const settings = await readSystemSettings(env.DB);
      return {
        cron_interval_hours: settings.cron_interval_hours,
        sidebar_pin_limit: settings.sidebar_pin_limit,
        tokens_ci_user: settings.tokens_ci_user,
      };
    },
  },
  {
    name: "memory_create",
    write: true,
    describe: "新建一条记忆，args: {title, content}",
    validate: (args) => {
      const title = cleanText(args.title, 200);
      const content = cleanText(args.content, 4000);
      return title && content ? { title, content } : null;
    },
    summary: (args) => `新建记忆「${String(args.title)}」`,
    run: async (env, args, actor) => {
      const row = await createMemory(
        env.DB,
        { title: args.title, content: args.content, scope: "global", tags: [] },
        { actor, source: "panel", auditReads: false },
        Date.now(),
        { ai: { env } },
      );
      return { id: row.id, title: row.title };
    },
  },
  {
    name: "cron_interval_set",
    write: true,
    describe: "设定时任务频率（小时，0/1/3/6/12/24），args: {hours}",
    validate: (args) => (isCronIntervalOption(args.hours) ? { hours: Number(args.hours) } : null),
    summary: (args) => `把定时任务频率改为 ${String(args.hours)} 小时`,
    run: async (env, args) => ({ cron_interval_hours: await setCronIntervalHours(env.DB, args.hours) }),
  },
];

export function findAiTool(name: unknown): ToolDef | null {
  if (typeof name !== "string") return null;
  return AI_TOOLS.find((tool) => tool.name === name) ?? null;
}

// 模型输出解析：容忍代码围栏与前后杂字，取第一个 JSON 对象。
export function parseAssistantReply(text: string): { reply: string; tool: { name: string; args: Record<string, unknown> } | null } {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
      const reply = typeof parsed.reply === "string" ? parsed.reply : "";
      const tool = parsed.tool;
      if (tool && typeof tool === "object" && !Array.isArray(tool)) {
        const record = tool as Record<string, unknown>;
        const args =
          record.args && typeof record.args === "object" && !Array.isArray(record.args)
            ? (record.args as Record<string, unknown>)
            : {};
        if (typeof record.name === "string" && record.name) {
          return { reply, tool: { name: record.name, args } };
        }
      }
      if (reply) return { reply, tool: null };
    } catch {
      // 落到纯文本回复。
    }
  }
  return { reply: text.trim(), tool: null };
}

function systemPrompt(): string {
  const lines = AI_TOOLS.map((tool) => `- ${tool.name}${tool.write ? "（写，需用户确认）" : "（只读）"}：${tool.describe}`);
  return [
    "你是 OpenMos 面板的 AI 助手，用中文简短回答。",
    "你只能通过下列工具操作面板，表外操作（删除、轮换密钥、改权限等）一律拒绝并说明不支持：",
    ...lines,
    '每次只输出一个 JSON 对象，不要其他文字：{"reply":"给用户的话","tool":{"name":"工具名","args":{}} 或 null}',
    "需要查数据时先调只读工具；收到工具结果后再组织最终回复（tool 为 null）。",
    "写操作直接给出 tool，系统会让用户确认，不要声称已执行。",
  ].join("\n");
}

function newId(prefix: string): string {
  return prefix + "_" + crypto.randomUUID().replaceAll("-", "").slice(0, 20);
}

async function auditTool(env: Env, actor: string, tool: ToolDef, args: Record<string, unknown>, action: string): Promise<void> {
  await logOp(env.DB, {
    actor,
    module: "设置",
    action,
    targetId: tool.name,
    targetName: "AI 助手",
    text: `AI 助手${action} ${tool.name}（参数：${Object.keys(args).join(",") || "无"}）`,
  });
}

export async function handleAiRequest(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path !== "/api/ai" && !path.startsWith("/api/ai/")) return null;
  const method = request.method.toUpperCase();
  if (method !== "GET" && isCrossSite(request)) return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  try {
    if (path === "/api/ai/config" && method === "GET") return await readConfig(env);
    if (path === "/api/ai/config" && method === "PUT") return await writeConfig(request, env);
    if (path === "/api/ai/usage" && method === "GET") {
      return json({ ok: true, usage: await listAiUsage(env, 14, Date.now()) });
    }
    if (path === "/api/ai/chat" && method === "POST") return await chat(request, env);
    if (path === "/api/ai/conversations" && method === "GET") return await listConversations(env);
    if (path === "/api/ai/conversations" && method === "DELETE") return await clearConversations(request, env);
    const convMatch = /^\/api\/ai\/conversations\/([A-Za-z0-9_-]+)$/.exec(path);
    if (convMatch && method === "GET") return await readConversation(env, convMatch[1] as string);
    if (convMatch && method === "DELETE") return await deleteConversation(request, env, convMatch[1] as string);
    const actionMatch = /^\/api\/ai\/actions\/([A-Za-z0-9_-]+)\/(confirm|reject)$/.exec(path);
    if (actionMatch && method === "POST") {
      return await resolveAction(request, env, actionMatch[1] as string, actionMatch[2] === "confirm");
    }
    return json({ ok: false, error: "未找到" }, 404);
  } catch {
    return json({ ok: false, error: "服务器错误" }, 500);
  }
}

async function readConfig(env: Env): Promise<Response> {
  const config = await loadAiConfig(env);
  // 管理员会话门之后：密钥全量返回供复制，不打码（与面板其它密钥口径一致）。
  return json({
    ok: true,
    config: {
      enabled: config.enabled,
      source: config.source,
      model: config.model,
      base_url: config.baseUrl,
      api_key: config.apiKey,
      temperature: config.temperature,
      max_tokens: config.maxTokens,
      daily_token_limit: config.dailyTokenLimit,
      workers_ai_available: Boolean(env.AI && typeof env.AI.run === "function"),
    },
  });
}

async function writeConfig(request: Request, env: Env): Promise<Response> {
  const body = await readJsonLimited(request, 8 * 1024);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const input = validateAiConfigInput(body.value);
  if ("error" in input) return json({ ok: false, error: input.error }, 400);
  // 保存当场校验：启用时先试调用，通不过不落库，旧配置保持不变。
  if (!(await probeAiConfig(env, input))) {
    return json({ ok: false, error: "校验失败：模型无响应，未保存" }, 400);
  }
  const saved = await saveAiConfig(env, input, Date.now());
  if (saved) return json({ ok: false, error: saved.error }, 400);
  const actor = await panelActor(request, env);
  await logOp(env.DB, {
    actor,
    module: "设置",
    action: "修改",
    targetId: "ai-config",
    targetName: "AI 功能",
    text: `修改 AI 配置（${input.enabled ? "启用" : "停用"}，来源 ${input.source === "custom" ? "自定义" : "Workers AI"}，模型 ${input.model}）`,
  });
  return readConfig(env);
}

async function ensureConversation(env: Env, id: string | null, firstMessage: string, now: number): Promise<string> {
  if (id) {
    const row = await prepare(env.DB, "SELECT id FROM ai_conversations WHERE id = ?", [id]).first<{ id: string }>();
    if (row) return id;
  }
  const conversationId = newId("aic");
  await prepare(env.DB, "INSERT INTO ai_conversations (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", [
    conversationId,
    firstMessage.slice(0, 40),
    now,
    now,
  ]).run();
  return conversationId;
}

async function appendMessage(env: Env, conversationId: string, role: string, content: string, now: number): Promise<void> {
  await prepare(env.DB, "INSERT INTO ai_messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)", [
    newId("aim"),
    conversationId,
    role,
    content,
    now,
  ]).run();
  await prepare(env.DB, "UPDATE ai_conversations SET updated_at = ? WHERE id = ?", [now, conversationId]).run();
}

async function chat(request: Request, env: Env): Promise<Response> {
  const body = await readJsonLimited(request, 16 * 1024);
  if (!body.ok) return json({ ok: false, error: body.error }, body.status);
  const record = (body.value ?? {}) as Record<string, unknown>;
  const message = cleanText(record.message, MAX_USER_CHARS);
  if (!message) return json({ ok: false, error: "消息不能为空" }, 400);
  const config = await loadAiConfig(env);
  if (!config.enabled) return json({ ok: false, error: "AI 功能未启用" }, 400);

  const now = Date.now();
  const recent = await countRowsAt(env, now - 60 * 1000);
  if (recent >= RATE_LIMIT_PER_MINUTE) return json({ ok: false, error: "太频繁，稍后再试" }, 429);

  const conversationId = await ensureConversation(
    env,
    typeof record.conversation_id === "string" ? record.conversation_id : null,
    message,
    now,
  );
  await appendMessage(env, conversationId, "user", message, now);
  const actor = await panelActor(request, env);

  const history = await recentMessages(env, conversationId, 20);
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt() }, ...history];

  let reply = "";
  let pendingAction: { id: string; tool: string; summary: string } | null = null;
  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const result = await runChat(env, {
      purpose: "assistant",
      messages,
      maxTokens: config.maxTokens,
      timeoutMs: CHAT_TIMEOUT_MS,
    });
    if (!result) {
      reply = "模型无响应，稍后再试";
      break;
    }
    const parsed = parseAssistantReply(result.text);
    if (!parsed.tool) {
      reply = parsed.reply || "（无回复）";
      break;
    }
    const tool = findAiTool(parsed.tool.name);
    const args = tool ? tool.validate(parsed.tool.args) : null;
    if (!tool || !args) {
      reply = parsed.reply || "这个操作不支持";
      break;
    }
    if (tool.write) {
      const actionId = newId("aia");
      const summary = tool.summary(args);
      await prepare(
        env.DB,
        "INSERT INTO ai_pending_actions (id, conversation_id, tool, args_json, summary, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)",
        [actionId, conversationId, tool.name, JSON.stringify(args), summary, now, now + ACTION_TTL_MS],
      ).run();
      await auditTool(env, actor, tool, args, "请求确认");
      pendingAction = { id: actionId, tool: tool.name, summary };
      reply = parsed.reply || `需要你确认：${summary}`;
      break;
    }
    let toolResult: unknown;
    try {
      toolResult = await tool.run(env, args, actor);
    } catch {
      toolResult = { error: "工具执行失败" };
    }
    await auditTool(env, actor, tool, args, "执行");
    messages.push({ role: "assistant", content: result.text.slice(0, 2000) });
    messages.push({
      role: "user",
      content: `工具 ${tool.name} 结果：${JSON.stringify(toolResult).slice(0, 4000)}\n据此回复用户，tool 为 null。`,
    });
    if (round === MAX_TOOL_ROUNDS) reply = parsed.reply || "已查到，见上方结果";
  }

  await appendMessage(env, conversationId, "assistant", reply, Date.now());
  return json({ ok: true, conversation_id: conversationId, reply, pending_action: pendingAction });
}

async function countRowsAt(env: Env, since: number): Promise<number> {
  try {
    const row = await prepare(env.DB, "SELECT COUNT(*) AS n FROM ai_messages WHERE role = 'user' AND created_at >= ?", [
      since,
    ]).first<{ n: number }>();
    return row ? Number(row.n) || 0 : 0;
  } catch {
    return 0;
  }
}

async function recentMessages(env: Env, conversationId: string, limit: number): Promise<ChatMessage[]> {
  const result = await prepare(
    env.DB,
    "SELECT role, content FROM ai_messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT ?",
    [conversationId, limit],
  ).all<{ role: string; content: string }>();
  const rows = Array.isArray(result) ? result : result.results ?? [];
  return rows
    .reverse()
    .filter((row) => row.role === "user" || row.role === "assistant")
    .map((row) => ({ role: row.role as "user" | "assistant", content: row.content }));
}

async function resolveAction(request: Request, env: Env, id: string, confirm: boolean): Promise<Response> {
  const now = Date.now();
  const row = await prepare(
    env.DB,
    "SELECT id, conversation_id, tool, args_json, summary, status, expires_at FROM ai_pending_actions WHERE id = ?",
    [id],
  ).first<{
    id: string;
    conversation_id: string;
    tool: string;
    args_json: string;
    summary: string;
    status: string;
    expires_at: number;
  }>();
  if (!row || row.status !== "pending") return json({ ok: false, error: "确认卡不存在或已处理" }, 404);
  if (row.expires_at < now) {
    await prepare(env.DB, "UPDATE ai_pending_actions SET status = 'expired', resolved_at = ? WHERE id = ?", [now, id]).run();
    return json({ ok: false, error: "确认卡已过期" }, 400);
  }
  const actor = await panelActor(request, env);
  if (!confirm) {
    await prepare(env.DB, "UPDATE ai_pending_actions SET status = 'rejected', resolved_at = ? WHERE id = ?", [now, id]).run();
    const tool = findAiTool(row.tool);
    if (tool) await auditTool(env, actor, tool, {}, "拒绝");
    await appendMessage(env, row.conversation_id, "assistant", `已取消：${row.summary}`, now);
    return json({ ok: true, status: "rejected" });
  }
  const tool = findAiTool(row.tool);
  let rawArgs: Record<string, unknown> = {};
  try {
    rawArgs = JSON.parse(row.args_json) as Record<string, unknown>;
  } catch {
    rawArgs = {};
  }
  const args = tool && tool.write ? tool.validate(rawArgs) : null;
  if (!tool || !args) return json({ ok: false, error: "操作不合法" }, 400);
  // 先占位流转再执行，防重复确认重放。
  await prepare(env.DB, "UPDATE ai_pending_actions SET status = 'confirmed', resolved_at = ? WHERE id = ? AND status = 'pending'", [
    now,
    id,
  ]).run();
  let result: unknown;
  try {
    result = await tool.run(env, args, actor);
  } catch {
    await appendMessage(env, row.conversation_id, "assistant", `执行失败：${row.summary}`, Date.now());
    return json({ ok: false, error: "执行失败" }, 500);
  }
  await auditTool(env, actor, tool, args, "确认执行");
  await appendMessage(env, row.conversation_id, "assistant", `已执行：${row.summary}`, Date.now());
  return json({ ok: true, status: "confirmed", result });
}

async function listConversations(env: Env): Promise<Response> {
  const result = await prepare(
    env.DB,
    "SELECT id, title, created_at, updated_at FROM ai_conversations ORDER BY updated_at DESC LIMIT 50",
  ).all<{ id: string; title: string; created_at: number; updated_at: number }>();
  return json({ ok: true, conversations: Array.isArray(result) ? result : result.results ?? [] });
}

async function readConversation(env: Env, id: string): Promise<Response> {
  const result = await prepare(
    env.DB,
    "SELECT role, content, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY created_at ASC LIMIT 200",
    [id],
  ).all<{ role: string; content: string; created_at: number }>();
  return json({ ok: true, messages: Array.isArray(result) ? result : result.results ?? [] });
}

async function deleteConversation(request: Request, env: Env, id: string): Promise<Response> {
  await prepare(env.DB, "DELETE FROM ai_messages WHERE conversation_id = ?", [id]).run();
  await prepare(env.DB, "DELETE FROM ai_pending_actions WHERE conversation_id = ?", [id]).run();
  await prepare(env.DB, "DELETE FROM ai_conversations WHERE id = ?", [id]).run();
  const actor = await panelActor(request, env);
  await logOp(env.DB, { actor, module: "设置", action: "删除", targetId: id, targetName: "AI 助手", text: "删除一条 AI 对话" });
  return json({ ok: true });
}

async function clearConversations(request: Request, env: Env): Promise<Response> {
  await prepare(env.DB, "DELETE FROM ai_messages").run();
  await prepare(env.DB, "DELETE FROM ai_pending_actions").run();
  await prepare(env.DB, "DELETE FROM ai_conversations").run();
  const actor = await panelActor(request, env);
  await logOp(env.DB, { actor, module: "设置", action: "删除", targetId: "ai-history", targetName: "AI 助手", text: "清空 AI 对话历史" });
  return json({ ok: true });
}

// cron 清理：90 天前对话与过期确认卡。失败静默，下轮再清。
export async function cleanupAiHistory(env: Env, now: number): Promise<void> {
  try {
    const cutoff = now - HISTORY_RETENTION_MS;
    await prepare(env.DB, "DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE updated_at < ?)", [
      cutoff,
    ]).run();
    await prepare(env.DB, "DELETE FROM ai_pending_actions WHERE expires_at < ? OR conversation_id IN (SELECT id FROM ai_conversations WHERE updated_at < ?)", [
      now,
      cutoff,
    ]).run();
    await prepare(env.DB, "DELETE FROM ai_conversations WHERE updated_at < ?", [cutoff]).run();
  } catch {
    // 表未迁移时跳过。
  }
}
