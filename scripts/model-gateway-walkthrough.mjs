#!/usr/bin/env node
// 模型网关改版的本地走查与截图。
//
//   node scripts/model-gateway-walkthrough.mjs <label>
//
// label = "before" | "after"，只决定产物目录（acceptance-shots-model-gateway/<label>）。
// 两个标签跑的是同一个服务（当前工作树），before 由调用方先把工作树切到
// origin/main 起 dev server；脚本本身只负责点页面、核对文案、截图。
//
// 覆盖：保险库 → 模型网关页签（卡片不带密钥、模型用量区块）、网关管理弹窗
// （不再展示密钥）、设置页「模型网关密钥」分区（全量明文 + 一键复制反馈）。
// 桌面 1440×900、移动 390×844，各跑浅色与暗色。
//
// playwright-core 与 /usr/bin/chromium 都是机器既有，零 npm install。
// tokens.ci 的用量数字属于第三方账号，截图前用 page.route 把
// /api/vault/gateway-usage 换成固定样例，避免把真实用量写进仓库。

import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("/tmp/pw/node_modules/playwright-core");

const BASE = process.env.WALK_BASE || "http://localhost:4399";
const LABEL = process.argv[2] === "before" ? "before" : "after";
const OUT = fileURLToPath(new URL("../acceptance-shots-model-gateway/" + LABEL + "/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const EXECUTABLE = "/usr/bin/chromium";

// 用量样例：结构与 tokens.ci 一致，数字是固定假值。
const USAGE_SAMPLE = {
  ok: true,
  username: "chuyiyue",
  period: "month",
  stats: {
    data: {
      updatedAt: "2026-12-22T09:30:00.000Z",
      dateRange: { start: "2026-11-23", end: "2026-12-22" },
      stats: {
        totalTokens: 512000000,
        totalCost: 148.5,
        inputTokens: 15200000,
        outputTokens: 3400000,
        cacheReadTokens: 486000000,
        cacheWriteTokens: 0,
        reasoningTokens: 7300000,
        activeDays: 30,
      },
    },
    stale: false,
  },
  daily: {
    data: {
      updatedAt: "2026-12-22T09:30:00.000Z",
      dateRange: { start: "2026-11-23", end: "2026-12-22" },
      rows: [
        { label: "2026-12-22", tokens: 24100000, cost: 6.12 },
        { label: "2026-12-21", tokens: 18600000, cost: 4.75 },
        { label: "2026-12-20", tokens: 9200000, cost: 2.31 },
      ],
    },
    stale: false,
  },
  models: {
    data: {
      updatedAt: "2026-12-22T09:30:00.000Z",
      dateRange: { start: "2026-11-23", end: "2026-12-22" },
      rows: [
        { label: "样例模型 A", tokens: 320000000, cost: 96.2 },
        { label: "样例模型 B", tokens: 152000000, cost: 42.8 },
        { label: "样例模型 C", tokens: 40000000, cost: 9.5 },
      ],
    },
    stale: false,
  },
};

// 样例网关：before 分支由界面自己渲染真实数据，after 也一样；这里只需要
// 保证库里有数据（调用方建好），脚本不做写操作。

const results = [];
function check(label, ok, detail) {
  results.push([label, !!ok]);
  console.log((ok ? "ok   " : "FAIL ") + label + (detail ? "  [" + detail + "]" : ""));
}

async function login(page) {
  await page.goto(BASE + "/login.html", { waitUntil: "domcontentloaded" });
  await page.fill("#username", "admin");
  await page.fill("#password", "gw-walk-pass");
  await page.click("#login-submit");
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20000 });
}

async function setTheme(page, theme) {
  await page.evaluate((value) => {
    localStorage.setItem("openmos-theme", value);
    document.documentElement.setAttribute("data-theme", value);
  }, theme);
}

async function shot(page, name) {
  await page.waitForTimeout(450);
  await page.screenshot({ path: OUT + name + ".png", fullPage: false });
  console.log("     shot " + name + ".png");
}

async function openGatewayTab(page) {
  await page.goto(BASE + "/vault.html#gateway", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tab="gateway"]', { timeout: 20000 });
  await page.waitForTimeout(500);
  const cards = await page.locator("article.record").count();
  return cards;
}

async function runViewport(browser, viewport, size) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: 1,
    locale: "zh-CN",
  });
  await context.route("**/api/vault/gateway-usage**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(USAGE_SAMPLE) }),
  );
  const page = await context.newPage();
  const consoleErrors = [];
  const badResponses = [];
  page.on("pageerror", (error) => consoleErrors.push(String(error.message || error)));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400) badResponses.push(response.status() + " " + new URL(response.url()).pathname);
  });

  await login(page);

  for (const theme of ["light", "dark"]) {
    await setTheme(page, theme);
    const tag = size + "-" + theme;

    // ---- 模型网关页签 ----
    const cards = await openGatewayTab(page);
    check(tag + "：网关卡片有数据", cards > 0, "cards=" + cards);
    const cardText = await page.locator(".page").innerText();
    check(tag + "：卡片不出现密钥明文", !cardText.includes("sk-live-"), "");
    check(tag + "：卡片不出现密钥后四位", !/sk-[A-Za-z0-9]*(7890|4321)/.test(cardText), "");
    check(tag + "：卡片显示端点", cardText.includes("gateway.ai.cloudflare.com"), "");
    check(tag + "：模型用量区块在", cardText.includes("模型用量"), "");
    await shot(page, tag + "-gateway");

    // ---- 网关管理弹窗：不再展示密钥 ----
    await page.locator("article.record .record-info").first().click();
    await page.waitForSelector("dialog[open]", { timeout: 10000 });
    await page.waitForTimeout(400);
    const dialogText = await page.locator("dialog[open]").innerText();
    check(tag + "：弹窗无「当前密钥」', ", !dialogText.includes("当前密钥"), "");
    check(tag + "：弹窗不出现密钥明文", !dialogText.includes("sk-live-"), "");
    check(tag + "：弹窗指向设置页", dialogText.includes("模型网关密钥"), "");
    await shot(page, tag + "-gateway-dialog");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // ---- 设置页：模型网关密钥 ----
    await page.goto(BASE + "/settings.html#gateway-panel", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#gateway-panel", { timeout: 20000 });
    await page.waitForTimeout(1200);
    const panel = page.locator("#gateway-panel");
    const panelText = await panel.innerText();
    check(tag + "：设置分区标题", panelText.includes("模型网关密钥"), "");
    check(tag + "：设置分区全量明文", panelText.includes("sk-live-abcdefghijklmnop-1234567890"), "");
    check(tag + "：设置分区不含后四位截断", !panelText.includes("••••"), "");
    await shot(page, tag + "-settings-keys");

    // ---- 一键复制反馈 ----
    const copyButtons = page.locator("#gateway-panel .copy-btn");
    const copyCount = await copyButtons.count();
    check(tag + "：每个网关都有复制按钮", copyCount >= 1, "buttons=" + copyCount);
    if (copyCount >= 1) {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await copyButtons.first().click();
      await page.waitForTimeout(250);
      const after = await copyButtons.first().innerText();
      check(tag + "：复制有可见反馈", after.includes("已复制"), "label=" + after);
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
      check(tag + "：复制的是完整密钥", clip === "sk-live-abcdefghijklmnop-1234567890", "clip=" + clip.slice(0, 12) + "…");
      await shot(page, tag + "-settings-copied");
      await page.waitForTimeout(1600);
    }
  }

  // 登录页自身的既有行为：/api/auth/me 未登录 401，probeUnconfigured 用空
  // 体探测 /api/auth/login 拿 400。它们不是本改版引入，也不影响页面。
  const known = ["/api/auth/me", "/api/auth/login", "/api/auth/totp/verify"];
  const unexpectedResponses = badResponses.filter(
    (entry) => !known.some((path) => entry.endsWith(" " + path)),
  );
  const unexpectedConsole = consoleErrors.filter(
    (line) => !/status of (400|401)/.test(line),
  );
  check(size + "：页面无脚本异常", unexpectedConsole.length === 0, unexpectedConsole.slice(0, 3).join(" | "));
  check(size + "：无预期外的失败响应", unexpectedResponses.length === 0, unexpectedResponses.slice(0, 4).join(" | "));
  console.log("     observed 4xx from page itself: " + badResponses.join(", "));
  await context.close();
}

const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

await runViewport(browser, { width: 1440, height: 900 }, "desktop");
await runViewport(browser, { width: 390, height: 844 }, "mobile");

await browser.close();

const failed = results.filter((row) => !row[1]);
console.log("\n" + LABEL + " walkthrough: " + results.length + " checks, " + failed.length + " failure(s)");
console.log("shots in " + OUT);
process.exit(failed.length ? 1 : 0);
