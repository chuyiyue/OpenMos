#!/usr/bin/env node
// 模型网关改版「改前」截图与基线记录。
//
//   node scripts/model-gateway-before-shots.mjs <base-url>
//
// 跑的是 origin/main 的独立 worktree（/tmp/gw-before-wt）+ 独立本地 D1，
// 只做记录不做断言：基线里本来就有被本改版删除的东西（协议、模型、密钥后
// 四位、网关弹窗里的密钥），这里把它们拍下来，作为「改前」对照。
//
// playwright-core 与 /usr/bin/chromium 都是机器既有，零 npm install。

import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("/tmp/pw/node_modules/playwright-core");

const BASE = process.argv[2] || "http://localhost:4400";
const OUT = fileURLToPath(new URL("../acceptance-shots-model-gateway/before/", import.meta.url));
mkdirSync(OUT, { recursive: true });

const EXECUTABLE = "/usr/bin/chromium";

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
  console.log("shot " + name + ".png");
}

const browser = await chromium.launch({
  executablePath: EXECUTABLE,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

for (const [size, viewport] of [["desktop", { width: 1440, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: "zh-CN" });
  const page = await context.newPage();
  await login(page);

  for (const theme of ["light", "dark"]) {
    await setTheme(page, theme);
    const tag = size + "-" + theme;

    await page.goto(BASE + "/vault.html#gateway", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-tab="gateway"]', { timeout: 20000 });
    await page.waitForTimeout(600);
    const pageText = await page.locator(".page").innerText();
    console.log("     baseline gateway tab mentions 密钥后四位: " + /••••|7890|4321/.test(pageText));
    console.log("     baseline gateway tab has 模型用量 section: " + pageText.includes("模型用量"));
    await shot(page, tag + "-gateway");

    await page.locator("article.record .record-info").first().click();
    await page.waitForSelector("dialog[open]", { timeout: 10000 });
    await page.waitForTimeout(700);
    const dialogText = await page.locator("dialog[open]").innerText();
    console.log("     baseline dialog shows 当前密钥: " + dialogText.includes("当前密钥"));
    console.log("     baseline dialog shows plaintext key: " + dialogText.includes("sk-live-"));
    await shot(page, tag + "-gateway-dialog");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    await page.goto(BASE + "/settings.html", { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".settings-nav", { timeout: 20000 });
    await page.waitForTimeout(900);
    const navText = await page.locator(".settings-nav").innerText();
    console.log("     baseline settings has 模型网关密钥 section: " + navText.includes("模型网关密钥"));
    await shot(page, tag + "-settings");
  }

  await context.close();
}

await browser.close();
console.log("\nbefore shots in " + OUT);
