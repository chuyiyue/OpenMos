#!/usr/bin/env node
// 模型用量区的展示格式。只跑 public/vault.js 里的格式化函数，不连后端。
//
//   node scripts/usage-format-vectors.mjs
//
// 费用两位小数；Token 按百万、一位小数；不到 5 万的正数显示 <0.1M；
// 活跃天数仍是整数。悬停标题带精确值。

import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../public/vault.js", import.meta.url), "utf8");
const start = src.indexOf("// usage-format:start");
const end = src.indexOf("// usage-format:end");
if (start < 0 || end < start) {
  console.error("FAIL 找不到用量格式化片段");
  process.exit(1);
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const sandbox = { Intl, C: { escapeHtml } };
vm.createContext(sandbox);
vm.runInContext(src.slice(start, end), sandbox);

let pass = 0;
let fail = 0;
function eq(label, actual, expected) {
  if (Object.is(actual, expected)) {
    pass++;
    console.log("ok   " + label);
  } else {
    fail++;
    console.error("FAIL " + label + "\n  got      " + JSON.stringify(actual) + "\n  expected " + JSON.stringify(expected));
  }
}
function has(label, actual, needle) {
  if (typeof actual === "string" && actual.includes(needle)) {
    pass++;
    console.log("ok   " + label);
  } else {
    fail++;
    console.error("FAIL " + label + "\n  missing  " + JSON.stringify(needle) + "\n  in       " + JSON.stringify(actual));
  }
}
function lacks(label, actual, needle) {
  if (typeof actual === "string" && !actual.includes(needle)) {
    pass++;
    console.log("ok   " + label);
  } else {
    fail++;
    console.error("FAIL " + label + "\n  unexpected " + JSON.stringify(needle));
  }
}

const { formatUsageTokens, usageFigure, renderUsageFigures, renderUsageRow } = sandbox;

eq("总 Token 34.78 亿", formatUsageTokens(3477974969), "3,478.0M");
eq("输入 8851 万", formatUsageTokens(88513233), "88.5M");
eq("正好 100 万", formatUsageTokens(1000000), "1.0M");
eq("99.9999 万收成 1.0M", formatUsageTokens(999999), "1.0M");
eq("105 万", formatUsageTokens(1050000), "1.1M");
eq("15 万收成 0.2M", formatUsageTokens(150000), "0.2M");
eq("5 万是 0.1M", formatUsageTokens(50000), "0.1M");
eq("零是 0.0M", formatUsageTokens(0), "0.0M");
eq("1 个 Token 不显示 0.0M", formatUsageTokens(1), "<0.1M");
eq("49999 不显示 0.0M", formatUsageTokens(49999), "<0.1M");
eq("费用四位收成两位", usageFigure("totalCost", 1023.1344).text, "$1,023.13");
eq("费用不足一分进位", usageFigure("totalCost", 1.005).text, "$1.01");
eq("费用 1.004 仍是 $1.00", usageFigure("totalCost", 1.004).text, "$1.00");
eq("费用零", usageFigure("totalCost", 0).text, "$0.00");
eq("费用悬停保留原小数", usageFigure("totalCost", 1023.1344).title, "$1,023.1344");
eq("Token 悬停是完整计数", usageFigure("totalTokens", 3477974969).title, "3,477,974,969 Token");
eq("活跃天数保持整数", usageFigure("activeDays", 37).text, "37");
eq("活跃天数没有悬停标题", usageFigure("activeDays", 37).title, "");

const html = renderUsageFigures({
  totalTokens: 3477974969,
  totalCost: 1023.1344,
  activeDays: 37,
  inputTokens: 88513233,
  outputTokens: 412880441,
  cacheReadTokens: 2890412210,
  cacheWriteTokens: 86420155,
  reasoningTokens: 49999,
});
has("汇总里有 3,478.0M", html, "3,478.0M");
has("汇总里有 $1,023.13", html, "$1,023.13");
has("汇总悬停总 Token", html, 'title="3,477,974,969 Token"');
has("汇总悬停费用", html, 'title="$1,023.1344"');
has("输入 88.5M", html, "88.5M");
has("输出 412.9M", html, "412.9M");
has("缓存读取 2,890.4M", html, "2,890.4M");
has("缓存写入 86.4M", html, "86.4M");
has("推理过小显示转义后的 &lt;0.1M", html, "&lt;0.1M");
has("推理悬停精确值", html, 'title="49,999 Token"');
has("活跃天数 37", html, ">37<");
lacks("活跃天数不加 title", html, 'title="37"');
lacks("活跃天数不走 M", html, "37.0M");

const row = renderUsageRow({ label: "2026-12-25", tokens: 24000, cost: 0.0842 });
has("每日行小用量", row, "&lt;0.1M Token · $0.08");
has("每日行悬停", row, 'title="24,000 Token · $0.0842"');
const big = renderUsageRow({ label: "claude-opus-4", tokens: 2100500000, cost: 640.5 });
has("模型行", big, "2,100.5M Token · $640.50");
has("模型行悬停", big, 'title="2,100,500,000 Token · $640.50"');

has("汇总仍走格式化函数", src, "renderUsageFigures(stats.data.stats)");
has("明细行仍走格式化函数", src, "renderUsageRow(row)");

const sharedSrc = readFileSync(new URL("../public/usage-format.js", import.meta.url), "utf8");
const sharedStart = sharedSrc.indexOf("// usage-format:start");
const sharedEnd = sharedSrc.indexOf("// usage-format:end");
if (sharedStart < 0 || sharedEnd < sharedStart) {
  console.error("FAIL 共享格式文件缺少标记");
  process.exit(1);
}
eq("共享格式片段与保险库副本一致", sharedSrc.slice(sharedStart, sharedEnd), src.slice(start, end));

const usageJs = readFileSync(new URL("../public/usage.js", import.meta.url), "utf8");
has("用量页引用共享格式", usageJs, "window.OpenMosUsageFormat");
has("用量页走共享汇总", usageJs, "F.renderUsageFigures");
has("用量页走共享明细", usageJs, "F.renderUsageRow");
lacks("用量页不另写 Token 格式", usageJs, "function formatUsageTokens");

const gatewayHtml = readFileSync(new URL("../public/gateway.html", import.meta.url), "utf8");
has("网关页加载共享格式", gatewayHtml, 'src="/usage-format.js"');
has("网关页加载用量脚本", gatewayHtml, 'src="/usage.js"');
has("网关页加载渠道脚本", gatewayHtml, 'src="/gateway.js"');

const gatewayJs = readFileSync(new URL("../public/gateway.js", import.meta.url), "utf8");
has("默认标签是用量统计", gatewayJs, "用量统计");
has("渠道是另一个标签", gatewayJs, "渠道");
lacks("用量统计后面不加句号", gatewayJs, "用量统计。");
lacks("网关页不再链到独立用量页", gatewayJs, 'href="/usage.html"');

const usageHtml = readFileSync(new URL("../public/usage.html", import.meta.url), "utf8");
has("旧用量页标题仍是用量统计", usageHtml, "用量统计");
lacks("标题末尾不加句号", usageHtml, "用量统计。");
has("旧用量页跳到网关默认视图", usageHtml, 'location.replace("/gateway.html")');
lacks("旧用量页不再挂第二套脚本", usageHtml, 'src="/usage.js"');

if (fail) {
  console.error("\n" + fail + " failed, " + pass + " passed");
  process.exit(1);
}
console.log("\n" + pass + " passed");
