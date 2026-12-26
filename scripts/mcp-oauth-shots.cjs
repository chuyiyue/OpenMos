#!/usr/bin/env node
// OAuth 授权页截图：浅/暗 × 桌面 1280 / 移动 390，另加一张选中
// 「绑定到已有 Agent」的桌面浅色。先起握手脚本的 --serve 模式：
//
//   node --experimental-transform-types scripts/mcp-oauth-handshake.mjs --serve &
//   node scripts/mcp-oauth-shots.cjs
//
// Playwright 从 PLAYWRIGHT_PATH 或盒上既有安装加载；产物进 shots-add-d/。

const { existsSync, mkdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const candidates = [
  process.env.PLAYWRIGHT_PATH,
  "/data/workspace/share-base/node_modules/playwright",
  "/data/workspace/repo-routing/web/node_modules/playwright",
  "playwright",
].filter(Boolean);
let chromium = null;
for (const candidate of candidates) {
  try {
    chromium = require(candidate).chromium;
    break;
  } catch {
    // 试下一个。
  }
}
if (!chromium) {
  console.error("playwright not found; set PLAYWRIGHT_PATH");
  process.exit(1);
}

const info = JSON.parse(readFileSync("/tmp/mcp-oauth-serve.json", "utf8"));
const shotsDir = join(__dirname, "..", "shots-add-d");
mkdirSync(shotsDir, { recursive: true });
const [cookieName, cookieValue] = info.cookie.split("=");

(async () => {
  const browser = await chromium.launch({
    executablePath: existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined,
    args: ["--no-sandbox"],
  });
  const failures = [];
  async function shot(name, width, height, theme, pickExisting) {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    await context.addCookies([{ name: cookieName, value: cookieValue, url: info.base }]);
    await context.addInitScript((value) => {
      try { localStorage.setItem("openmos-theme", value); } catch {}
    }, theme);
    const page = await context.newPage();
    const errors = [];
    page.on("console", (message) => {
      if (message.type() === "error") errors.push(message.text().slice(0, 200));
    });
    page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
    await page.goto(info.authorizeUrl, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    if (pickExisting) {
      await page.click('[data-option="existing"] .oauth-option-head');
      await page.waitForTimeout(200);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    if (overflow > 0) failures.push(`${name}: horizontal overflow ${overflow}px`);
    if (errors.length > 0) failures.push(`${name}: console errors ${JSON.stringify(errors)}`);
    await page.screenshot({ path: join(shotsDir, name + ".png"), fullPage: true });
    console.log("shot " + name + ".png overflow=" + overflow);
    await context.close();
  }
  await shot("oauth-authorize-1280-light", 1280, 900, "light", false);
  await shot("oauth-authorize-1280-dark", 1280, 900, "dark", false);
  await shot("oauth-authorize-390-light", 390, 844, "light", false);
  await shot("oauth-authorize-390-dark", 390, 844, "dark", false);
  await shot("oauth-authorize-1280-light-existing", 1280, 900, "light", true);
  await browser.close();
  if (failures.length > 0) {
    console.error(failures.join("\n"));
    process.exit(1);
  }
  console.log("shots passed");
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
