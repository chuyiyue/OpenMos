#!/usr/bin/env node
// P1 本地走查：本地 Worker（wrangler dev，本地 D1 已应用 0001–0083）+
// playwright-core + 机器缓存 chromium。桌面与移动端各走一遍数据源设置的
// CalDAV / Todoist 新入口：对话框字段切换、凭据型账户创建与验证失败路径、
// 截图存 acceptance-shots-agenda-p1/。
// 真实 CalDAV / Todoist 账户 E2E 不在本走查范围（无真实凭据）。

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("/data/work-rin-loop1/node_modules/playwright-core");

const BASE = "http://127.0.0.1:8787";
import { fileURLToPath } from "node:url";
const OUT = fileURLToPath(new URL("../acceptance-shots-agenda-p1", import.meta.url)) + "/";
mkdirSync(OUT, { recursive: true });

const EXECUTABLE = "/data/home/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";
const results = [];
function check(label, ok) {
  results.push([label, !!ok]);
  console.log((ok ? "ok   " : "FAIL ") + label);
}

async function login(page) {
  await page.goto(BASE + "/login", { waitUntil: "domcontentloaded" });
  await page.fill("#username", "admin");
  await page.fill("#password", "p1-walkthrough-pass");
  await page.click("#login-submit");
  await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 15000 });
}

async function openSources(page) {
  await page.goto(BASE + "/agenda.html", { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-tab="sources"]', { timeout: 15000 });
  await page.click('[data-tab="sources"]');
  await page.waitForSelector('[data-action="add-account"]', { timeout: 15000 });
  await page.waitForTimeout(600);
}

async function run(context, name, viewport) {
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  await login(page);
  await openSources(page);
  check(`${name}: 数据源设置页打开`, (await page.textContent("body")).includes("账户"));

  // 添加数据源对话框：类型选项与条件字段。
  await page.click('[data-action="add-account"]');
  await page.waitForSelector('select[name="provider"]', { timeout: 10000 });
  check(`${name}: 对话框含 CalDAV / Todoist 入口文案`, (await page.textContent("dialog")).includes("CalDAV / iCloud 日历") && (await page.textContent("dialog")).includes("Todoist"));
  const options = await page.$$eval('select[name="provider"] option', (nodes) => nodes.map((n) => n.value));
  check(`${name}: 类型下拉含 ics/google/microsoft/caldav/todoist`, ["ics", "google", "microsoft", "caldav", "todoist"].every((v) => options.includes(v)));
  await page.selectOption('select[name="provider"]', "caldav");
  check(`${name}: CalDAV 字段切换显示`, await page.isVisible('[data-kind-fields="caldav"] [name="server_url"]') && await page.isVisible('[data-kind-fields="caldav"] [name="password"]'));
  check(`${name}: ICS 字段隐藏`, !(await page.isVisible('[data-kind-fields="ics"] [name="source_url"]')));
  await page.screenshot({ path: OUT + `${name}-02-add-dialog-caldav.png`, fullPage: true });
  await page.selectOption('select[name="provider"]', "todoist");
  check(`${name}: Todoist 字段切换显示`, await page.isVisible('[data-kind-fields="todoist"] [name="api_token"]'));
  await page.screenshot({ path: OUT + `${name}-03-add-dialog-todoist.png`, fullPage: true });

  // 创建 CalDAV 账户（本地走查用不存在的主机名，验证走失败路径）。
  await page.selectOption('select[name="provider"]', "caldav");
  await page.click('[name="label"]');
  await page.fill('[name="label"]', "走查 CalDAV");
  // 输入框带 autofill 硬化（readonly 到聚焦才解锁）：先点再填。
  await page.click('[data-kind-fields="caldav"] [name="server_url"]');
  await page.fill('[data-kind-fields="caldav"] [name="server_url"]', "https://dav.walkthrough.invalid/");
  await page.click('[data-kind-fields="caldav"] [name="username"]');
  await page.fill('[data-kind-fields="caldav"] [name="username"]', "walkthrough");
  await page.click('[data-kind-fields="caldav"] [name="password"]');
  await page.fill('[data-kind-fields="caldav"] [name="password"]', "walkthrough-app-pass");
  await page.click('dialog button[type="submit"]');
  await page.waitForTimeout(6000); // 出站层带上限重试后失败
  const body = await page.textContent("body");
  check(`${name}: CalDAV 账户创建并出现验证结果提示`, body.includes("凭据验证") || body.includes("验证"));
  await page.screenshot({ path: OUT + `${name}-04-caldav-account.png`, fullPage: true });

  // 账户卡片的「验证」按钮（凭据型数据源）。
  check(`${name}: 账户卡片有验证按钮`, (await page.$$eval("button", (nodes) => nodes.some((n) => n.textContent.trim() === "验证"))));

  if (name === "desktop") {
    await page.screenshot({ path: OUT + "desktop-01-sources.png", fullPage: true });
  }
  await page.close();
}

const browser = await chromium.launch({ executablePath: EXECUTABLE, headless: true });
try {
  const desktop = await browser.newContext({ viewport: { width: 1750, height: 1000 } });
  await run(desktop, "desktop", { width: 1750, height: 1000 });
  await desktop.close();
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1" });
  await run(mobile, "mobile", { width: 390, height: 844 });
  await mobile.close();
} finally {
  await browser.close();
}

const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length} checks, ${failed} failures`);
if (failed > 0) process.exit(1);
