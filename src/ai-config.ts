import { readBoundedText } from "./agenda/http";
// 统一 AI 配置与聊天调用层。全项目聊天类 AI 用途（记忆拆分/打标/摘要、
// 标签合并、MCP 打标、面板助手）都走这里同一份配置：
//   - 来源 workers：现有 env.AI 绑定，模型缺省 AI_MODEL 变量/内置默认；
//   - 来源 custom：OpenAI 兼容地址 + 密钥（enc1 密封落库）+ 模型。
// 记忆向量嵌入不在此列：Vectorize 索引是 1024 维 bge-m3，换嵌入模型
// 会让存量向量失效，仍固定 Workers AI，只受总开关管（见 memory-vector）。
// 出站纪律：自定义地址只许 HTTPS、拒私网/回环主机名、单次超时、
// 失败不重试（调用方各自的降级/下一轮 cron 才是重试）。

import { DEFAULT_AI_MODEL, readChatResponse } from "./ai-model";
import { decryptString, sealString, vaultKeyOf } from "./crypto";
import type { D1Database, Env } from "./env";

// 本地 prepare，避免与 registry 互相 import 成环。
function prepare(db: D1Database, sql: string, values: Array<string | number | null> = []) {
  const statement = db.prepare(sql);
  return values.length > 0 ? statement.bind(...values) : statement;
}

export type AiSource = "workers" | "custom";

export interface AiConfig {
  enabled: boolean;
  assistantVisible: boolean;
  assistantVisibleDesktop: boolean;
  assistantVisibleMobile: boolean;
  assistantPrompt: string;
  source: AiSource;
  model: string;
  baseUrl: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  dailyTokenLimit: number;
}

export const AI_TEMPERATURE_MIN = 0;
export const AI_TEMPERATURE_MAX = 2;
export const AI_MAX_TOKENS_MIN = 64;
export const AI_MAX_TOKENS_MAX = 32768;
export const AI_DAILY_LIMIT_MAX = 100000000;

interface AiConfigRow {
  enabled: number;
  assistant_visible?: number;
  assistant_visible_desktop?: number;
  assistant_visible_mobile?: number;
  assistant_prompt?: string;
  source: string;
  model: string;
  base_url: string;
  api_key_enc: string;
  temperature: number;
  max_tokens: number;
  daily_token_limit: number;
}

export function defaultAiConfig(env: Env): AiConfig {
  return {
    enabled: true,
    assistantVisible: true,
    assistantVisibleDesktop: true,
    assistantVisibleMobile: true,
    assistantPrompt: "",
    source: "workers",
    model: env.AI_MODEL?.trim() || DEFAULT_AI_MODEL,
    baseUrl: "",
    apiKey: "",
    temperature: 0.7,
    maxTokens: 2048,
    dailyTokenLimit: 200000,
  };
}

// 读配置：无行/表未迁移时回缺省（升级前行为）。密钥解不开时按空处理，
// 自定义来源随即不可用，调用方降级，不抛错连累业务。
export async function loadAiConfig(env: Env): Promise<AiConfig> {
  const fallback = defaultAiConfig(env);
  let row: AiConfigRow | null = null;
  try {
    row = await prepare(
      env.DB,
      "SELECT enabled, assistant_visible, assistant_visible_desktop, assistant_visible_mobile, assistant_prompt, source, model, base_url, api_key_enc, temperature, max_tokens, daily_token_limit FROM ai_config WHERE id = 1",
    ).first<AiConfigRow>();
  } catch {
    try {
      row = await prepare(
        env.DB,
        "SELECT enabled, assistant_visible, assistant_prompt, source, model, base_url, api_key_enc, temperature, max_tokens, daily_token_limit FROM ai_config WHERE id = 1",
      ).first<AiConfigRow>();
    } catch {
    // 0106 未迁移的库没有新列：退回旧列读，开关/提示词走缺省，
    // 不让整份配置因加列未迁移而回落缺省。
    try {
      row = await prepare(
        env.DB,
        "SELECT enabled, source, model, base_url, api_key_enc, temperature, max_tokens, daily_token_limit FROM ai_config WHERE id = 1",
      ).first<AiConfigRow>();
    } catch {
      return fallback;
    }
    }
  }
  if (!row) return fallback;
  const source: AiSource = row.source === "custom" ? "custom" : "workers";
  let apiKey = "";
  if (row.api_key_enc) {
    const key = vaultKeyOf(env);
    if (key.state === "on") apiKey = (await decryptString(key.raw, row.api_key_enc)) ?? "";
  }
  return {
    enabled: row.enabled !== 0,
    assistantVisible: row.assistant_visible === undefined ? true : row.assistant_visible !== 0,
    assistantVisibleDesktop: row.assistant_visible_desktop === undefined ? (row.assistant_visible === undefined ? true : row.assistant_visible !== 0) : row.assistant_visible_desktop !== 0,
    assistantVisibleMobile: row.assistant_visible_mobile === undefined ? (row.assistant_visible === undefined ? true : row.assistant_visible !== 0) : row.assistant_visible_mobile !== 0,
    assistantPrompt: typeof row.assistant_prompt === "string" ? row.assistant_prompt : "",
    source,
    model: row.model?.trim() || fallback.model,
    baseUrl: normalizeAiBaseUrl(row.base_url) ?? "",
    apiKey,
    temperature: clampNumber(row.temperature, AI_TEMPERATURE_MIN, AI_TEMPERATURE_MAX, 0.7),
    maxTokens: clampInt(row.max_tokens, AI_MAX_TOKENS_MIN, AI_MAX_TOKENS_MAX, 2048),
    dailyTokenLimit: clampInt(row.daily_token_limit, 0, AI_DAILY_LIMIT_MAX, 200000),
  };
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

// 自定义地址校验：只许 https，拒私网/回环/链路本地主机名与 IP 字面量。
// 返回规范化后的 base（去尾斜杠）；不合法返回 null。
export function normalizeAiBaseUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (isPrivateHost(host)) return null;
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

export function isPrivateHost(host: string): boolean {
  if (host.includes(":")) {
    // IPv6 字面量：回环/链路本地/唯一本地一律拒。
    return !/^[23][0-9a-f]{3}:/i.test(host) || /^(2001:(0:|db8:|:)|2002:)/i.test(host);
  }
  const parts = host.split(".");
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part))) return false;
  const [a, b] = parts.map(Number) as [number, number, number, number];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export interface AiConfigInput {
  enabled: boolean;
  assistantVisible: boolean;
  assistantVisibleDesktop: boolean;
  assistantVisibleMobile: boolean;
  assistantPrompt: string;
  source: AiSource;
  model: string;
  baseUrl: string;
  apiKey: string;
  temperature: number;
  maxTokens: number;
  dailyTokenLimit: number;
}

// 保存前严格校验（HTTP 层用）：不合法给人话错误，不静默钳制。
export function validateAiConfigInput(value: unknown): AiConfigInput | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { error: "请求格式不正确" };
  const record = value as Record<string, unknown>;
  if (typeof record.enabled !== "boolean") return { error: "启用状态不正确" };
  const assistantVisible = record.assistant_visible === undefined ? true : record.assistant_visible;
  if (typeof assistantVisible !== "boolean") return { error: "AI 助手入口开关不正确" };
  const assistantVisibleDesktop = record.assistant_visible_desktop === undefined ? assistantVisible : record.assistant_visible_desktop;
  const assistantVisibleMobile = record.assistant_visible_mobile === undefined ? assistantVisible : record.assistant_visible_mobile;
  if (typeof assistantVisibleDesktop !== "boolean" || typeof assistantVisibleMobile !== "boolean") return { error: "AI 助手入口开关不正确" };
  const assistantPrompt = record.assistant_prompt === undefined ? "" : record.assistant_prompt;
  if (typeof assistantPrompt !== "string" || assistantPrompt.length > 20000) return { error: "提示词太长" };
  if (record.source !== "workers" && record.source !== "custom") return { error: "来源不正确" };
  const model = typeof record.model === "string" ? record.model.trim() : "";
  if (!model || model.length > 200) return { error: "模型不能为空" };
  const temperature = Number(record.temperature);
  if (!Number.isFinite(temperature) || temperature < AI_TEMPERATURE_MIN || temperature > AI_TEMPERATURE_MAX) {
    return { error: "温度需要 0 到 2 之间" };
  }
  const maxTokens = Number(record.max_tokens);
  if (!Number.isInteger(maxTokens) || maxTokens < AI_MAX_TOKENS_MIN || maxTokens > AI_MAX_TOKENS_MAX) {
    return { error: `输出上限需要 ${AI_MAX_TOKENS_MIN} 到 ${AI_MAX_TOKENS_MAX} 之间的整数` };
  }
  const dailyTokenLimit = Number(record.daily_token_limit);
  if (!Number.isInteger(dailyTokenLimit) || dailyTokenLimit < 0 || dailyTokenLimit > AI_DAILY_LIMIT_MAX) {
    return { error: "每日上限不正确" };
  }
  let baseUrl = "";
  let apiKey = "";
  if (record.source === "custom") {
    const normalized = normalizeAiBaseUrl(record.base_url);
    if (!normalized) return { error: "地址需要公网 HTTPS" };
    baseUrl = normalized;
    apiKey = typeof record.api_key === "string" ? record.api_key.trim() : "";
    if (!apiKey || apiKey.length > 500) return { error: "密钥不能为空" };
  }
  return {
    enabled: record.enabled,
    assistantVisible: assistantVisibleDesktop || assistantVisibleMobile,
    assistantVisibleDesktop,
    assistantVisibleMobile,
    assistantPrompt: assistantPrompt.trim(),
    source: record.source,
    model,
    baseUrl,
    apiKey,
    temperature,
    maxTokens,
    dailyTokenLimit,
  };
}

// 落库：密钥 enc1 密封；VAULT_KEY 未配时拒绝存自定义密钥（不落明文）。
export async function saveAiConfig(env: Env, input: AiConfigInput, now: number): Promise<{ error: string } | null> {
  let apiKeyEnc = "";
  if (input.source === "custom") {
    const sealed = await sealString(vaultKeyOf(env), input.apiKey);
    if (!sealed) return { error: "未配置 VAULT_KEY，无法密封密钥" };
    apiKeyEnc = sealed;
  }
  await prepare(
    env.DB,
    "INSERT INTO ai_config (id, enabled, assistant_visible, assistant_visible_desktop, assistant_visible_mobile, assistant_prompt, source, model, base_url, api_key_enc, temperature, max_tokens, daily_token_limit, updated_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, assistant_visible = excluded.assistant_visible, assistant_visible_desktop = excluded.assistant_visible_desktop, assistant_visible_mobile = excluded.assistant_visible_mobile, assistant_prompt = excluded.assistant_prompt, source = excluded.source, model = excluded.model, base_url = excluded.base_url, api_key_enc = excluded.api_key_enc, temperature = excluded.temperature, max_tokens = excluded.max_tokens, daily_token_limit = excluded.daily_token_limit, updated_at = excluded.updated_at",
    [
      input.enabled ? 1 : 0,
      input.assistantVisible === false ? 0 : 1,
      input.assistantVisibleDesktop === false ? 0 : 1,
      input.assistantVisibleMobile === false ? 0 : 1,
      input.assistantPrompt ?? "",
      input.source,
      input.model,
      input.baseUrl,
      apiKeyEnc,
      input.temperature,
      input.maxTokens,
      input.dailyTokenLimit,
      now,
    ],
  ).run();
  return null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  text: string;
  promptTokens: number;
  completionTokens: number;
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

function readUsage(output: unknown): { prompt: number; completion: number } | null {
  if (!output || typeof output !== "object") return null;
  const usage = (output as { usage?: unknown }).usage;
  if (!usage || typeof usage !== "object") return null;
  const record = usage as Record<string, unknown>;
  const prompt = Number(record.prompt_tokens ?? record.input_tokens);
  const completion = Number(record.completion_tokens ?? record.output_tokens);
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return null;
  return {
    prompt: Number.isFinite(prompt) ? Math.max(0, Math.floor(prompt)) : 0,
    completion: Number.isFinite(completion) ? Math.max(0, Math.floor(completion)) : 0,
  };
}

export function aiDayKey(now: number): string {
  // 用量按新加坡自然日切（与面板其它时间口径一致）。
  return new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export async function recordAiUsage(
  env: Env,
  purpose: string,
  promptTokens: number,
  completionTokens: number,
  now: number,
): Promise<void> {
  try {
    await prepare(
      env.DB,
      "INSERT INTO ai_usage (day, purpose, calls, prompt_tokens, completion_tokens) VALUES (?, ?, 1, ?, ?) ON CONFLICT(day, purpose) DO UPDATE SET calls = calls + 1, prompt_tokens = prompt_tokens + excluded.prompt_tokens, completion_tokens = completion_tokens + excluded.completion_tokens",
      [aiDayKey(now), purpose, promptTokens, completionTokens],
    ).run();
  } catch {
    // 用量是旁路记录，表未迁移等失败不连累调用本身。
  }
}

export async function todayAiTokens(env: Env, now: number): Promise<number> {
  try {
    const row = await prepare(
      env.DB,
      "SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS total FROM ai_usage WHERE day = ?",
      [aiDayKey(now)],
    ).first<{ total: number }>();
    return row ? Number(row.total) || 0 : 0;
  } catch {
    return 0;
  }
}

export interface AiUsageRow {
  day: string;
  purpose: string;
  calls: number;
  prompt_tokens: number;
  completion_tokens: number;
}

export async function listAiUsage(env: Env, days: number, now: number): Promise<AiUsageRow[]> {
  const since = aiDayKey(now - (days - 1) * 24 * 60 * 60 * 1000);
  try {
    const result = await prepare(
      env.DB,
      "SELECT day, purpose, calls, prompt_tokens, completion_tokens FROM ai_usage WHERE day >= ? ORDER BY day DESC, purpose ASC",
      [since],
    ).all<AiUsageRow>();
    return Array.isArray(result) ? result : result.results ?? [];
  } catch {
    return [];
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("failed"));
      },
    );
  });
}

export interface RunChatOptions {
  purpose: string;
  messages: ChatMessage[];
  maxTokens: number;
  timeoutMs: number;
  temperature?: number;
  // 保存配置当场校验时用候选配置试调用，不读库、不记用量、不受开关/限额管。
  configOverride?: AiConfig;
  skipUsage?: boolean;
}

// 统一聊天调用。未启用/超每日上限/来源不可用/超时/上游报错一律返回
// null，调用方按既有降级走（pending 保留、打标 skipped/failed 等）。
// 每日上限 0 表示不限。失败不重试。
export async function runChat(env: Env, options: RunChatOptions): Promise<ChatResult | null> {
  const config = options.configOverride ?? (await loadAiConfig(env));
  if (!options.configOverride) {
    if (!config.enabled) return null;
    if (config.dailyTokenLimit > 0 && (await todayAiTokens(env, Date.now())) >= config.dailyTokenLimit) return null;
  }
  const temperature = options.temperature ?? config.temperature;
  const maxTokens = Math.max(1, Math.min(options.maxTokens, AI_MAX_TOKENS_MAX));
  try {
    let output: unknown;
    if (config.source === "custom") {
      if (!normalizeAiBaseUrl(config.baseUrl) || !config.apiKey) return null;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs);
      try {
        const response = await fetch(config.baseUrl + "/chat/completions", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + config.apiKey,
          },
          body: JSON.stringify({
            model: config.model,
            messages: options.messages,
            temperature,
            max_tokens: maxTokens,
          }),
          signal: controller.signal,
          redirect: "manual",
        });
        if (!response.ok) return null;
        output = JSON.parse(await readBoundedText(response, 2 * 1024 * 1024));
      } finally {
        clearTimeout(timer);
      }
    } else {
      if (!env.AI || typeof env.AI.run !== "function") return null;
      output = await withTimeout(
        env.AI.run(config.model, {
          messages: options.messages,
          temperature,
          max_tokens: maxTokens,
        }),
        options.timeoutMs,
      );
    }
    const text = readChatResponse(output);
    if (text === null) return null;
    const usage = readUsage(output);
    const promptTokens = usage?.prompt || estimateTokens(options.messages.map((m) => m.content).join("\n"));
    const completionTokens = usage?.completion || estimateTokens(text);
    if (!options.skipUsage) {
      await recordAiUsage(env, options.purpose, promptTokens, completionTokens, Date.now());
    }
    return { text, promptTokens, completionTokens };
  } catch {
    return null;
  }
}

// 保存当场校验：用候选配置发一条最小请求，通了才许落库。
// gemma-4 等推理模型先吐 reasoning 再给正文，max_tokens 给小了正文为空、
// 校验会误报模型无响应（2026-12-27 生产实证），额度与超时按推理模型留足。
export async function probeAiConfig(env: Env, input: AiConfigInput): Promise<boolean> {
  if (!input.enabled) return true;
  const result = await runChat(env, {
    purpose: "probe",
    messages: [{ role: "user", content: "只回复两个字：PONG" }],
    maxTokens: 2048,
    timeoutMs: 60000,
    temperature: 0,
    configOverride: { ...input },
    skipUsage: true,
  });
  return result !== null && result.text.trim().length > 0;
}
