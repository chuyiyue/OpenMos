#!/usr/bin/env node
// AI 助手与统一 AI 配置断言：真实模块 + node:sqlite 内存 D1 + 假 AI/fetch。
//   node scripts/ai-assistant-vectors.mjs
// 覆盖：配置校验（私网/HTTP 拒）、密钥 enc1 落库且全量读回、保存当场
// 校验、工具白名单、写确认卡（未确认不执行/确认执行/不可重放/拒绝）、
// 只读工具直执行、停用总开关、旧 AI 用途回归（记忆打标/拆分/嵌入）。

import { register } from "node:module";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}
`),
);

const aiConfig = await import("../src/ai-config.ts");
const assistant = await import("../src/ai-assistant.ts");
const memoryAi = await import("../src/memory-ai.ts");
const memoryVector = await import("../src/memory-vector.ts");

let checks = 0;
let failures = 0;
function assert(label, condition, detail = "") {
  checks += 1;
  if (condition) console.log(`ok   ${label}${detail ? " " + detail : ""}`);
  else {
    failures += 1;
    console.error(`FAIL ${label}${detail ? " " + detail : ""}`);
  }
}

function makeD1(raw) {
  const wrap = (sql, params = []) => ({
    bind: (...next) => wrap(sql, next),
    first: async () => {
      const row = raw.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    all: async () => ({ results: raw.prepare(sql).all(...params) }),
    run: async () => {
      const result = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return {
    prepare: (sql) => wrap(sql),
    batch: async (statements) => {
      for (const statement of statements) await statement.run();
      return [];
    },
  };
}

const raw = new DatabaseSync(":memory:");
const migrationDir = new URL("../migrations/", import.meta.url);
for (const file of readdirSync(migrationDir).filter((name) => name.endsWith(".sql")).sort()) {
  try {
    raw.exec(readFileSync(new URL(file, migrationDir), "utf8"));
  } catch (error) {
    console.log(`skip migration ${file}: ${error.message}`);
  }
}
const db = makeD1(raw);
const VAULT_KEY = Buffer.alloc(32, 7).toString("base64url");

// 假 Workers AI：按消息内容分发（嵌入 / 打标 / 拆分 / 助手工具）。
let assistantScript = [];
const fakeAi = {
  run: async (_model, input) => {
    if (Array.isArray(input.text)) {
      return { data: input.text.map(() => new Array(1024).fill(0.01)) };
    }
    const joined = (input.messages || []).map((m) => m.content).join("\n");
    if (joined.includes("AI 助手") || joined.includes("工具 ")) {
      const next = assistantScript.shift();
      return { response: next ?? '{"reply":"好的","tool":null}', usage: { prompt_tokens: 10, completion_tokens: 5 } };
    }
    if (joined.includes("拆")) {
      return { response: '{"points":[{"content":"第一件事","tags":["日常"]}]}' };
    }
    return { response: '{"tags":["测试","日常"]}' };
  },
};
const env = { DB: db, AI: fakeAi, VAULT_KEY, ASSETS: { fetch: async () => new Response("") } };

function req(path, method, body) {
  return new Request("https://panel.example" + path, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// ---- 配置校验 ----
assert("私网地址拒", aiConfig.normalizeAiBaseUrl("https://192.168.1.1/v1") === null);
assert("回环拒", aiConfig.normalizeAiBaseUrl("https://localhost/v1") === null);
assert("HTTP 拒", aiConfig.normalizeAiBaseUrl("http://api.example.com/v1") === null);
assert("公网 HTTPS 收", aiConfig.normalizeAiBaseUrl("https://api.example.com/v1/") === "https://api.example.com/v1");
assert(
  "自定义缺密钥拒",
  "error" in aiConfig.validateAiConfigInput({
    enabled: true, source: "custom", model: "m", base_url: "https://api.example.com/v1",
    api_key: "", temperature: 0.7, max_tokens: 2048, daily_token_limit: 0,
  }),
);
assert(
  "温度越界拒",
  "error" in aiConfig.validateAiConfigInput({
    enabled: true, source: "workers", model: "m", temperature: 3, max_tokens: 2048, daily_token_limit: 0,
  }),
);

// 缺省配置 = 升级前行为
const fallback = await aiConfig.loadAiConfig(env);
assert("缺省启用 Workers AI", fallback.enabled && fallback.source === "workers" && fallback.model.length > 0);

// ---- 保存当场校验 + enc1 落库 ----
let fetchOk = true;
globalThis.fetch = async (url, init) => {
  assert("自定义出站带 Bearer", String(init.headers.authorization).startsWith("Bearer sk-"));
  if (!fetchOk) return new Response("no", { status: 401 });
  return Response.json({
    choices: [{ message: { content: "PONG" } }],
    usage: { prompt_tokens: 3, completion_tokens: 1 },
  });
};
const badSave = await assistant.handleAiRequest(req("/api/ai/config", "PUT", {
  enabled: true, source: "custom", model: "gpt-x", base_url: "https://api.example.com/v1",
  api_key: "sk-test-123", temperature: 0.7, max_tokens: 2048, daily_token_limit: 100000,
}), env, "/api/ai/config");
assert("校验通过保存", badSave.status === 200);
const stored = raw.prepare("SELECT api_key_enc FROM ai_config WHERE id = 1").get();
assert("密钥 enc1 落库", stored.api_key_enc.startsWith("enc1:") && !stored.api_key_enc.includes("sk-test"));
const loaded = await aiConfig.loadAiConfig(env);
assert("密钥全量读回", loaded.apiKey === "sk-test-123" && loaded.source === "custom");

fetchOk = false;
const failedSave = await assistant.handleAiRequest(req("/api/ai/config", "PUT", {
  enabled: true, source: "custom", model: "gpt-y", base_url: "https://api.example.com/v1",
  api_key: "sk-bad", temperature: 0.7, max_tokens: 2048, daily_token_limit: 100000,
}), env, "/api/ai/config");
assert("校验失败不保存", failedSave.status === 400 && (await aiConfig.loadAiConfig(env)).model === "gpt-x");
fetchOk = true;

// 切回 Workers AI 供后续助手/回归测试
const backSave = await assistant.handleAiRequest(req("/api/ai/config", "PUT", {
  enabled: true, source: "workers", model: "@cf/test/model",
  temperature: 0.7, max_tokens: 2048, daily_token_limit: 100000,
}), env, "/api/ai/config");
assert("切回 Workers AI", backSave.status === 200);

// ---- 工具白名单 ----
assert("删除工具不在白名单", assistant.findAiTool("memory_delete") === null);
assert("轮换工具不在白名单", assistant.findAiTool("rotate_key") === null);
assert("写工具参数校验", assistant.findAiTool("memory_create").validate({ title: "x" }) === null);
assert("cron 参数校验", assistant.findAiTool("cron_interval_set").validate({ hours: 5 }) === null);

// ---- 写确认卡 ----
assistantScript = ['{"reply":"我来记","tool":{"name":"memory_create","args":{"title":"助手记忆","content":"正文内容"}}}'];
const chat1 = await (await assistant.handleAiRequest(
  req("/api/ai/chat", "POST", { message: "记一条记忆" }), env, "/api/ai/chat",
)).json();
assert("写操作回确认卡", Boolean(chat1.pending_action));
assert(
  "未确认不执行",
  raw.prepare("SELECT COUNT(*) AS n FROM memories WHERE title = '助手记忆'").get().n === 0,
);
const confirmPath = "/api/ai/actions/" + chat1.pending_action.id + "/confirm";
const confirmed = await assistant.handleAiRequest(req(confirmPath, "POST", {}), env, confirmPath);
assert("确认后执行", confirmed.status === 200 &&
  raw.prepare("SELECT COUNT(*) AS n FROM memories WHERE title = '助手记忆'").get().n === 1);
const replay = await assistant.handleAiRequest(req(confirmPath, "POST", {}), env, confirmPath);
assert("确认卡不可重放", replay.status === 404);

// 拒绝路径
assistantScript = ['{"reply":"","tool":{"name":"cron_interval_set","args":{"hours":3}}}'];
const chat2 = await (await assistant.handleAiRequest(
  req("/api/ai/chat", "POST", { message: "改频率" }), env, "/api/ai/chat",
)).json();
const rejectPath = "/api/ai/actions/" + chat2.pending_action.id + "/reject";
await assistant.handleAiRequest(req(rejectPath, "POST", {}), env, rejectPath);
assert(
  "拒绝不执行",
  !raw.prepare("SELECT value FROM schema_meta WHERE key = 'cron_interval_hours'").get(),
);

// ---- 只读工具直执行 ----
assistantScript = [
  '{"reply":"","tool":{"name":"panel_overview","args":{}}}',
  '{"reply":"面板正常","tool":null}',
];
const chat3 = await (await assistant.handleAiRequest(
  req("/api/ai/chat", "POST", { message: "面板怎么样" }), env, "/api/ai/chat",
)).json();
assert("只读工具直执行并回复", chat3.reply === "面板正常" && !chat3.pending_action);

// 模型点名表外工具被拒
assistantScript = ['{"reply":"删不了","tool":{"name":"memory_delete","args":{"id":"x"}}}'];
const chat4 = await (await assistant.handleAiRequest(
  req("/api/ai/chat", "POST", { message: "删记忆" }), env, "/api/ai/chat",
)).json();
assert("表外工具被拒", !chat4.pending_action && chat4.reply === "删不了");

// ---- 用量记录 ----
const usage = await aiConfig.listAiUsage(env, 1, Date.now());
assert("助手用量已记", usage.some((row) => row.purpose === "assistant" && row.calls >= 1));

// ---- 旧 AI 用途回归 ----
const tags = await memoryAi.suggestTags(env, "标题", "内容", []);
assert("记忆打标回归", Array.isArray(tags) && tags.length > 0);
const points = await memoryAi.splitAndTag(env, "拆一下这件事", []);
assert("记忆拆分回归", Array.isArray(points) && points.length === 1);
const vectors = await memoryVector.embedTexts(env, ["hello"]);
assert("嵌入回归", Array.isArray(vectors) && vectors[0].length === 1024);

// ---- 总开关停用 ----
await aiConfig.saveAiConfig(env, {
  enabled: false, assistantVisible: false, assistantPrompt: "自定义提示词", source: "workers", model: "@cf/test/model", baseUrl: "", apiKey: "",
  temperature: 0.7, maxTokens: 2048, dailyTokenLimit: 0,
}, Date.now());
const savedOff = await aiConfig.loadAiConfig(env);
assert("悬浮球开关落库读回", savedOff.assistantVisible === false);
assert("自定义提示词落库读回", savedOff.assistantPrompt === "自定义提示词");
const stateOff = await (await assistant.handleAiRequest(req("/api/ai/assistant-state", "GET"), env, "/api/ai/assistant-state")).json();
assert("assistant-state 回显隐藏", stateOff.ok && stateOff.visible === false);
assert("默认提示词写清板块", assistant.defaultAssistantPrompt().includes("云计算资源 /machines") && assistant.defaultAssistantPrompt().includes("通知中心 /notifications"));
assert("新只读工具在白名单", ["todos_open", "notifications_recent", "agents_list"].every((name) => assistant.findAiTool(name) && !assistant.findAiTool(name).write));
assert(
  "停用后聊天层返回 null",
  (await aiConfig.runChat(env, { purpose: "assistant", messages: [{ role: "user", content: "hi" }], maxTokens: 64, timeoutMs: 5000 })) === null,
);
assert("停用后嵌入停", (await memoryVector.embedTexts(env, ["hello"])) === null);
assert("停用后打标降级 null", (await memoryAi.suggestTags(env, "t", "c", [])) === null);

// ---- 历史清理 ----
await assistant.cleanupAiHistory(env, Date.now() + 91 * 24 * 60 * 60 * 1000);
assert(
  "90 天历史清理",
  raw.prepare("SELECT COUNT(*) AS n FROM ai_conversations").get().n === 0,
);

console.log(`\n${checks - failures}/${checks} passed`);
process.exit(failures ? 1 : 0);
