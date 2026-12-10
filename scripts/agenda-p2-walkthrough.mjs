#!/usr/bin/env node
// P2 本地走查：本地 Worker（wrangler dev --local，本地 D1 已应用 0001–0083）+
// playwright-core + 机器缓存 chromium。桌面与移动端各走一遍数据源设置的
// TickTick 新入口：对话框选项、OAuth 型账户卡片「授权」按钮、创建账户提示；
// 截图存 acceptance-shots-agenda-p2/。
// 真实 TickTick 账户 E2E 不在本走查范围（无真实凭据）。

import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("/data/work-rin-loop1/node_modules/playwright-core");

const BASE = "http://127.0.0.1:8787";
import { fileURLToPath } from "node:url";
const OUT = fileURLToPath(new URL("../acceptance-shots-agenda-p2", import.meta.url)) + "/";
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
  await page.fill("#password", "p2-walkthrough-pass");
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

  await page.click('[data-action="add-account"]');
  await page.waitForSelector('select[name="provider"]', { timeout: 10000 });
  const options = await page.$$eval('select[name="provider"] option', (nodes) => nodes.map((n) => n.value));
  check(`${name}: 类型下拉含既有五类 + ticktick`, ["ics", "google", "microsoft", "caldav", "todoist", "ticktick"].every((v) => options.includes(v)));
  const dialogText = await page.textContent("dialog");
  check(`${name}: 对话框含 TickTick 选项文案`, dialogText.includes("TickTick（滴答清单）"));

  // 选中 TickTick：OAuth 型数据源无额外凭据字段。
  await page.selectOption('select[name="provider"]', "ticktick");
  await page.waitForTimeout(200);
  check(`${name}: TickTick 无额外凭据输入框`, !(await page.isVisible('[data-kind-fields="caldav"]')) && !(await page.isVisible('[data-kind-fields="todoist"]')));
  await page.screenshot({ path: OUT + `${name}-01-add-dialog-ticktick.png`, fullPage: true });

  // 创建 TickTick 账户：应提示去账户卡片点「授权」。
  await page.click('[name="label"]');
  await page.fill('[name="label"]', "走查 TickTick");
  await page.click('dialog button[type="submit"]');
  await page.waitForTimeout(2500);
  const body1 = await page.textContent("body");
  check(`${name}: 创建后提示授权`, body1.includes("授权"));
  await page.waitForTimeout(1000);
  const body2 = await page.textContent("body");
  check(`${name}: 账户卡片出现且含授权按钮`, body2.includes("走查 TickTick") && (await page.$$eval("button", (nodes) => nodes.some((n) => n.textContent.trim() === "授权"))));
  check(`${name}: 账户卡片含 TickTick 标签`, body2.includes("TickTick"));
  await page.screenshot({ path: OUT + `${name}-02-ticktick-account.png`, fullPage: true });
  await page.close();
}

const browser = await chromium.launch({ executablePath: EXECUTABLE, headless: true });
try {
  await run(await browser.newContext({ viewport: { width: 1440, height: 900 } }), "desktop", { width: 1440, height: 900 });
  await run(await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), "mobile", { width: 390, height: 844 });
} finally {
  await browser.close();
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length} checks, ${failed.length} failure(s)`);
if (failed.length) process.exit(1);
console.log("agenda-p2 walkthrough passed");
