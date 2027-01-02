import type { Env } from "./env";
import { json } from "./http";
import { isPrivateHost } from "./ai-config";
import { listEntries, openSecret } from "./vault";

// 共享文档：只读聚合 InkStone 笔记，不落库、不缓存全文。
// 数据源配置复用保险库既有条目「InkStone API 密钥」：条目网址即 MCP
// 端点，密码即静态密钥。密钥只在 Worker 内解密并用于出站请求，绝不
// 返回前端、不写日志；这是内部消费（同 notify/collect 的 openSecret
// 口径），不走 revealSecret 的明文展示审计，避免每次翻页刷审计行。
// 出站纪律：仅管理员手动打开/搜索/阅读时单次请求，无定时、无重试、
// 无退避循环；12 秒超时，429 立即停并如实回报，响应体设上限。

const ENTRY_NAME = "InkStone API 密钥";
const DEFAULT_ENDPOINT = "https://ink.oonn.me/mcp";
const TIMEOUT_MS = 12_000;
const MAX_BYTES = 2 * 1024 * 1024;
const PAGE_LIMIT = 30;
const SEARCH_LIMIT = 20; // search_notes schema 上限 20，超限整请求被拒

class DocsError extends Error {
  status: number;
  code: string;
  constructor(message: string, status = 502, code = "upstream") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function endpointOf(rawUrl: string): string | null {
  const raw = (rawUrl || "").trim() || DEFAULT_ENDPOINT;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (isPrivateHost(host)) return null;
  url.search = "";
  url.hash = "";
  if (!url.pathname || url.pathname === "/") url.pathname = "/mcp";
  return url.toString();
}

async function credentials(env: Env): Promise<{ endpoint: string; key: string }> {
  const rows = await listEntries(env.DB);
  const row =
    rows.find((entry) => entry.name === ENTRY_NAME) ??
    rows.find((entry) => /inkstone/i.test(entry.name) && endpointOf(entry.url));
  if (!row) {
    throw new DocsError("尚未配置 InkStone 密钥", 503, "unconfigured");
  }
  const endpoint = endpointOf(row.url);
  if (!endpoint) throw new DocsError("InkStone 端点配置不正确", 503, "unconfigured");
  let key = "";
  try {
    key = (await openSecret(env, row.password_enc)).trim();
  } catch {
    key = "";
  }
  if (!key) throw new DocsError("尚未配置 InkStone 密钥", 503, "unconfigured");
  return { endpoint, key };
}

function parseRpc(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  const payloads = trimmed.startsWith("{")
    ? [trimmed]
    : trimmed
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .filter(Boolean);
  for (const payload of payloads) {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (message.error) throw new DocsError("InkStone 返回错误");
    const result = message.result as Record<string, unknown> | undefined;
    if (result && typeof result === "object") return result;
  }
  throw new DocsError("InkStone 返回内容无法识别");
}

function toolData(result: Record<string, unknown>): Record<string, unknown> {
  if (result.isError) throw new DocsError("InkStone 查询失败");
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  if (structured && typeof structured === "object") {
    const data = structured.data;
    return (data && typeof data === "object" ? data : structured) as Record<string, unknown>;
  }
  const content = result.content as Array<Record<string, unknown>> | undefined;
  const text = content?.find((item) => item.type === "text")?.text;
  if (typeof text === "string") {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      const data = parsed.data;
      return (data && typeof data === "object" ? data : parsed) as Record<string, unknown>;
    } catch {
      throw new DocsError("InkStone 返回内容无法识别");
    }
  }
  throw new DocsError("InkStone 返回内容无法识别");
}

async function callTool(env: Env, name: string, args: Record<string, unknown>) {
  const { endpoint, key } = await credentials(env);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: "Bearer " + key,
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
  } catch {
    throw new DocsError("无法连接 InkStone");
  }
  if (response.status === 429) throw new DocsError("InkStone 请求过于频繁，请稍后再试", 429, "rate_limited");
  if (response.status === 401 || response.status === 403) {
    throw new DocsError("InkStone 密钥无效或无权限", 502, "unauthorized");
  }
  if (!response.ok) throw new DocsError("InkStone 返回 HTTP " + response.status);
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_BYTES) throw new DocsError("InkStone 返回内容过大");
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new DocsError("InkStone 返回内容过大");
  return toolData(parseRpc(text));
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function tagsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item : text((item as Record<string, unknown>)?.name, 60)))
    .filter(Boolean)
    .slice(0, 12);
}

function updatedOf(row: Record<string, unknown>): number {
  const raw = row.updated_at ?? row.updatedAt;
  if (typeof raw === "number" && raw > 0) return raw < 1e12 ? raw * 1000 : raw;
  const parsed = typeof raw === "string" ? Date.parse(raw) : NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function docSummary(row: Record<string, unknown>) {
  return {
    id: text(row.id, 100),
    title: text(row.title, 300) || "无标题",
    excerpt: text(row.excerpt ?? row.snippet, 400),
    tags: tagsOf(row.tags),
    starred: row.starred === true,
    updated_at: updatedOf(row),
  };
}

// index.ts authenticates the admin before dispatch.
export async function handleSharedDocs(req: Request, env: Env, path: string) {
  const match = /^\/api\/shared-docs(?:\/([\w-]+))?$/.exec(path);
  if (!match) return null;
  if (req.method !== "GET") return json({ ok: false, error: "不支持此操作" }, 405);
  try {
    const id = match[1];
    if (id) {
      const data = await callTool(env, "fetch", { id });
      return json({
        ok: true,
        doc: {
          id: text(data.id, 100) || id,
          title: text(data.title, 300) || "无标题",
          body: text(data.text, 512 * 1024),
          url: text(data.url, 500),
        },
      });
    }
    const params = new URL(req.url).searchParams;
    const query = (params.get("q") || "").trim().slice(0, 200);
    const cursor = (params.get("cursor") || "").trim().slice(0, 64);
    if (query) {
      const data = await callTool(env, "search_notes", { query, limit: SEARCH_LIMIT, mode: "lexical" });
      const rows = Array.isArray(data.results) ? (data.results as Array<Record<string, unknown>>) : [];
      return json({ ok: true, items: rows.map(docSummary).filter((item) => item.id), next_cursor: null });
    }
    const data = await callTool(env, "list_notes", {
      view: "recent",
      limit: PAGE_LIMIT,
      ...(cursor ? { cursor } : {}),
    });
    const rows = Array.isArray(data.notes) ? (data.notes as Array<Record<string, unknown>>) : [];
    return json({
      ok: true,
      items: rows.map(docSummary).filter((item) => item.id),
      next_cursor: text(data.next_cursor, 64) || null,
    });
  } catch (error) {
    if (error instanceof DocsError) {
      return json({ ok: false, error: error.message, code: error.code }, error.status);
    }
    throw error;
  }
}
