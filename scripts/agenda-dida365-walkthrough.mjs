#!/usr/bin/env node
// 嘀嗒清单本地走查：wrangler dev --local（隔离 persist-to，不连远程 D1）+
// playwright-core + 机器缓存 chromium。桌面 1440×900 / 移动 390×844，
// 浅色与深色各一张数据源页（授权按钮 + 清单能力）和一张选中「嘀嗒清单」的对话框。
// 截图存 acceptance-shots-dida365/。无真实嘀嗒清单账户，集合与能力由本地种子写入。

import { spawn } from "node:child_process";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("/data/work-rin-loop1/node_modules/playwright-core");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const OUT = fileURLToPath(new URL("../acceptance-shots-dida365", import.meta.url)) + "/";
const WRANGLER = "/data/home/.npm/_npx/56c34504603dd588/node_modules/wrangler/bin/wrangler.js";
const EXECUTABLE = "/data/home/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome";
const PERSIST = "/tmp/openmos-dida365-state";
const CONFIG = fileURLToPath(new URL("../wrangler.dida365.local.jsonc", import.meta.url));
const SQL_FILE = "/tmp/openmos-dida365-seed.sql";
const PASSWORD = "dida365-walkthrough-pass";

mkdirSync(OUT, { recursive: true });

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function hashPassword(password) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, 100000, 32, "sha256");
  return `pbkdf2-sha256$100000$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

function runWrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WRANGLER, ...args], {
      cwd: ROOT,
      env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
    });
    let log = "";
    child.stdout.on("data", (chunk) => { log += chunk; });
    child.stderr.on("data", (chunk) => { log += chunk; });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve(log);
      else reject(new Error(`wrangler ${args[0]} ${args[1] || ""} exited ${code}\n${log.slice(-4000)}`));
    });
  });
}

const results = [];
function check(label, ok) {
  results.push([label, !!ok]);
  console.log((ok ? "ok   " : "FAIL ") + label);
}

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
console.log(`walkthrough port ${port} (8787 left untouched)`);

writeFileSync(CONFIG, `{
  "name": "hivemos",
  "main": "src/index.ts",
  "compatibility_date": "2026-10-30",
  "workers_dev": false,
  "assets": {
    "directory": "./public",
    "binding": "ASSETS",
    "html_handling": "auto-trailing-slash",
    "not_found_handling": "404-page",
    "run_worker_first": ["/*"]
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "hivemos",
      "database_id": "local-dida365-walkthrough",
      "migrations_dir": "migrations"
    }
  ]
}
`);

rmSync(PERSIST, { recursive: true, force: true });
const persistArgs = ["--config", CONFIG, "--persist-to", PERSIST, "--local"];

let dev = null;
function stopDev() {
  if (!dev || dev.killed) return;
  try { process.kill(-dev.pid, "SIGTERM"); } catch { try { dev.kill("SIGTERM"); } catch { /* already gone */ } }
}

try {
  console.log("apply local migrations");
  await runWrangler(["d1", "migrations", "apply", "hivemos", ...persistArgs, "--force"]);
  const now = Date.now();
  const passwordHash = hashPassword(PASSWORD);
  const capability = JSON.stringify({
    provider: "dida365",
    incremental: false,
    mode: "full-snapshot",
    webhook: false,
    completedCapPerProject: 200,
  }).replaceAll("'", "''");
  writeFileSync(SQL_FILE, `
INSERT INTO users (id, username, password_hash, role, created_at)
VALUES ('usr_dida_walk', 'admin', '${passwordHash}', 'admin', ${now});
INSERT INTO agenda_accounts (id, provider, label, remote_account_id, credential_ref, enabled, auth_status, created_at, updated_at)
VALUES ('agac_dida_walk', 'dida365', '走查嘀嗒清单', 'roye@dida.example', NULL, 1, 'ok', ${now}, ${now});
INSERT INTO agenda_collections (id, account_id, remote_id, kind, name, color, timezone, enabled, visible, reminder_enabled, last_success_at, created_at, updated_at)
VALUES ('agcl_dida_walk', 'agac_dida_walk', 'proj-work', 'todo', '工作', '#4186ff', 'Asia/Shanghai', 1, 1, 1, ${now}, ${now}, ${now});
INSERT INTO agenda_sync_state (collection_id, generation, failure_count, last_success_at, next_sync_at, capability)
VALUES ('agcl_dida_walk', 1, 0, ${now}, ${now}, '${capability}');
`);
  await runWrangler(["d1", "execute", "hivemos", ...persistArgs, "--file", SQL_FILE]);

  let devLog = "";
  dev = spawn(process.execPath, [WRANGLER, "dev", "--local", "--ip", "127.0.0.1", "--port", String(port), ...persistArgs], {
    cwd: ROOT,
    detached: true,
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
  dev.stdout.on("data", (chunk) => { devLog += chunk; });
  dev.stderr.on("data", (chunk) => { devLog += chunk; });

  let up = false;
  for (let i = 0; i < 90 && !up; i += 1) {
    try {
      const response = await fetch(base + "/login");
      up = response.status === 200;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (dev.exitCode != null) break;
  }
  if (!up) throw new Error("wrangler dev 未能启动:\n" + devLog.slice(-4000));
  console.log("worker up");

  async function login(page) {
    await page.goto(base + "/login", { waitUntil: "domcontentloaded" });
    await page.fill("#username", "admin");
    await page.fill("#password", PASSWORD);
    await page.click("#login-submit");
    await page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 20000 });
  }

  async function openSources(page) {
    await page.goto(base + "/agenda.html#sources", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-tab="sources"]', { timeout: 20000 });
    await page.click('[data-tab="sources"]');
    await page.waitForSelector("text=走查嘀嗒清单", { timeout: 20000 });
  }

  async function run(theme, viewport, mobile) {
    const name = `${viewport.name}-${theme}`;
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: theme,
    });
    await context.addInitScript((value) => {
      localStorage.setItem("openmos-theme", value);
    }, theme);
    const page = await context.newPage();
    const consoleErrors = [];
    page.on("pageerror", (error) => consoleErrors.push(String(error)));
    await login(page);
    await openSources(page);
    const applied = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    check(`${name}: data-theme`, applied === theme);
    const body = await page.textContent("body");
    check(`${name}: 账户卡片含嘀嗒清单与授权`, body.includes("走查嘀嗒清单") && body.includes("嘀嗒清单") && body.includes("授权"));
    check(`${name}: 清单卡片写出全量快照能力`, body.includes("工作") && body.includes("全量快照（官方 API 无增量游标）") && body.includes("无 webhook"));
    const authorize = await page.$$eval("button", (nodes) => nodes.some((node) => node.textContent.trim() === "授权"));
    check(`${name}: 授权按钮可见`, authorize);
    await page.screenshot({ path: OUT + `${name}-01-sources.png`, fullPage: true });

    await page.click('[data-action="add-account"]');
    await page.waitForSelector('select[name="provider"]', { timeout: 10000 });
    await page.selectOption('select[name="provider"]', "dida365");
    await page.waitForSelector("text=developer.dida365.com/manage", { timeout: 10000 });
    const dialogText = await page.textContent("dialog");
    check(`${name}: 对话框可选嘀嗒清单且提示登记地址`, dialogText.includes("嘀嗒清单") && dialogText.includes("TickTick（滴答清单）") && dialogText.includes("/api/agenda/oauth/dida365/callback"));
    const hidden = await page.$eval('[data-kind-fields="dida365"]', (node) => node.hidden);
    check(`${name}: 嘀嗒清单说明未折叠隐藏`, hidden === false);
    await page.screenshot({ path: OUT + `${name}-02-dialog.png`, fullPage: true });
    check(`${name}: 页面无异常`, consoleErrors.length === 0);
    if (consoleErrors.length) console.error(consoleErrors.join("\n"));
    await context.close();
  }

  const browser = await chromium.launch({ executablePath: EXECUTABLE, headless: true });
  try {
    const desktop = { name: "desktop", width: 1440, height: 900 };
    const mobile = { name: "mobile", width: 390, height: 844 };
    await run("light", desktop, false);
    await run("dark", desktop, false);
    await run("light", mobile, true);
    await run("dark", mobile, true);
  } finally {
    await browser.close();
  }
} finally {
  stopDev();
  rmSync(CONFIG, { force: true });
  rmSync(SQL_FILE, { force: true });
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length} checks, ${failed.length} failure(s)`);
if (failed.length) process.exit(1);
console.log("agenda-dida365 walkthrough passed");
