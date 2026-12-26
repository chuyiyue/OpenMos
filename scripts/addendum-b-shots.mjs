#!/usr/bin/env node
// Addendum B 弹窗截图：添加 MCP / Skill / API(CloudMail 预设) / 权限面板
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startServer, resolveCore } from "./layout-harness.mjs";

const corePath = resolveCore("/tmp/layout-harness/node_modules/playwright-core");
const loaded = await import(pathToFileURL(join(corePath, "index.js")).href);
const chromium = (loaded.default || loaded).chromium;
const server = await startServer(0);
const base = "http://127.0.0.1:" + server.address().port;
await mkdir("shots-add-b", { recursive: true });
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox", "--font-render-hinting=none"] });

const SCENES = [
  { name: "add-mcp", path: "/mcp-skills", act: async (page) => {
      await page.click('[data-head-actions="mcp"] [data-action="add"]');
      await page.fill('[data-field="title"]', "邮件工具");
  } },
  { name: "add-skill", path: "/mcp-skills/skills", act: async (page) => {
      await page.click('[data-head-actions="skills"] [data-action="local-add"]');
  } },
  { name: "add-api-cloudmail", path: "/mcp-skills/api", act: async (page) => {
      await page.click('[data-head-actions="api"] [data-action="local-add"]');
      await page.selectOption('[data-field="auth"]', "CloudMail");
  } },
  { name: "mcp-manage-settings", path: "/mcp-skills", act: async (page) => {
      await page.evaluate(() => document.querySelector("[data-manage]").click());
      await page.waitForTimeout(300);
      await page.click('[data-mtab="settings"]');
  } },
  { name: "perm", path: "/agents", act: async (page) => {
      await page.evaluate(() => document.querySelector("[data-manage]").click());
      await page.waitForTimeout(300);
      await page.click('[data-mtab="perms"]');
  } },
];

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 390]) {
    const context = await browser.newContext({
      viewport: { width, height: width <= 480 ? 844 : 900 },
      colorScheme: theme, reducedMotion: "reduce",
    });
    await context.addInitScript((value) => {
      try { localStorage.setItem("openmos-theme", value); localStorage.setItem("openmos-sidebar", "expanded"); } catch {}
    }, theme);
    for (const scene of SCENES) {
      const page = await context.newPage();
      page.on("pageerror", (err) => console.log("PAGEERROR", scene.name, err.message));
      await page.goto(base + scene.path, { waitUntil: "load" });
      await page.waitForTimeout(600);
      await scene.act(page);
      await page.waitForTimeout(400);
      const file = `shots-add-b/${scene.name}-${width}-${theme}.png`;
      await page.screenshot({ path: file });
      console.log(file);
      await page.close();
    }
    await context.close();
  }
}
await browser.close();
server.close();
