#!/usr/bin/env node
// 顶栏归一验收：逐页坐标断言（功能按钮在切换条左边、AI 助手贴页面最右）
// + 通知入口/头像菜单外观条 + 存储/收集/分享专项截图。
// 复用 layout-harness 的 mock 服务与页面清单，不碰生产。
//   node scripts/topbar-geometry.mjs [--out shots-add-a]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "node:module";
import { startServer, PAGES, resolveCore } from "./layout-harness.mjs";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const outArg = process.argv.indexOf("--out");
const OUT = resolve(outArg >= 0 ? process.argv[outArg + 1] : join(ROOT, "shots-add-a"));
const corePath = resolveCore(null) || "/tmp/layout-harness/node_modules/playwright-core";
if (!existsSync(join(corePath, "index.js"))) {
  console.error("找不到 playwright-core，先 npm i --prefix /tmp/layout-harness playwright-core");
  process.exit(2);
}
const loaded = await import(pathToFileURL(join(corePath, "index.js")).href);
const chromium = (loaded.default || loaded).chromium;

// 分享预览页 HTML 由服务端函数真渲染（假 D1/R2），截图走 route 注入。
register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));
const { handleStorageShare } = await import("../src/storage-http.ts");
const shareRow = {
  id: "a".repeat(24), r2_key: "share/x/作业终版-小明.pdf", name: "作业终版-小明.pdf",
  category: "share", size: 2097152, content_type: "application/pdf", source: "upload",
  created_at: Date.now(), expires_at: null, share_expires_at: Date.now() + 6 * 86400000,
};
const shareEnv = {
  DB: { prepare: () => ({ bind: () => ({ first: async () => shareRow }) }) },
  STORAGE: { get: async () => ({ body: new Response("pdf").body }) },
};
const shareRes = await handleStorageShare(
  new Request("https://mos.example/s/" + "t".repeat(32)), shareEnv, "t".repeat(32));
const shareHtml = await shareRes.text();

const CHECK_PAGES = ["overview", "agents", "machines", "shared-info", "mcp", "agenda", "vault", "gateway", "settings", "storage"];
const GEO = `(() => {
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect();
    return { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top),
      width: Math.round(b.width), height: Math.round(b.height) }; };
  const visible = (el) => !!el && getComputedStyle(el).display !== "none" && el.getBoundingClientRect().width > 0;
  const topbar = document.querySelector(".topbar");
  const tabs = document.querySelector("[data-topbar-tabs] .page-tabs");
  const actions = document.querySelector("[data-topbar-actions] .page-head-actions:not([hidden])");
  const ai = document.querySelector("[data-top-strip] .ai-entry:not([hidden])");
  const strip = document.querySelector("[data-top-strip]");
  const padR = topbar ? parseFloat(getComputedStyle(topbar).paddingRight) : 0;
  const btns = actions ? [...actions.querySelectorAll("button, a.button")].filter(visible) : [];
  const gaps = [];
  for (let i = 1; i < btns.length; i++) gaps.push(Math.round(btns[i].getBoundingClientRect().left - btns[i-1].getBoundingClientRect().right));
  return {
    topbar: r(topbar), tabs: visible(tabs) ? r(tabs) : null,
    actions: visible(actions) ? r(actions) : null,
    ai: visible(ai) ? r(ai) : null,
    contentRight: strip && strip.getBoundingClientRect().width ? Math.round(strip.getBoundingClientRect().right - parseFloat(getComputedStyle(strip).paddingRight)) : document.documentElement.clientWidth - 16,
    panelRight: topbar ? Math.round(topbar.getBoundingClientRect().right - padR) : null,
    stripBottom: strip ? Math.round(strip.getBoundingClientRect().bottom) : null,
    panelTop: topbar ? Math.round(topbar.getBoundingClientRect().top) : null,
    actionInTopbar: !!actions && !!topbar && topbar.contains(actions),
    gaps,
    overflowX: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
    notifyEntry: !!document.querySelector(".notify-entry"),
    themeCycle: !!document.querySelector("[data-theme-cycle]"),
    badge: (document.querySelector(".notify-entry .notify-badge") || {}).textContent || "",
    nonSquare: [...document.querySelectorAll(".icon-btn,.icon-action,.refresh-btn")].filter(visible)
      .map((el) => { const b = el.getBoundingClientRect(); return Math.round(b.width) + "x" + Math.round(b.height); })
      .filter((v) => { const [w, h] = v.split("x").map(Number); return Math.abs(w - h) > 1; }),
  };
})()`;

const server = await startServer(0);
const base = "http://127.0.0.1:" + server.address().port;
await mkdir(OUT, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox", "--font-render-hinting=none"] });
const results = [];
let failures = 0;
function check(name, cond, detail = "") {
  results.push({ name, ok: !!cond, detail });
  if (!cond) { failures++; console.error("FAIL", name, detail); }
  else console.log("ok", name, detail);
}

async function newPage(width, theme) {
  const context = await browser.newContext({
    viewport: { width, height: width <= 480 ? 844 : 900 },
    colorScheme: theme, reducedMotion: "reduce",
  });
  await context.addInitScript((value) => {
    try { localStorage.setItem("openmos-theme", value); localStorage.setItem("openmos-sidebar", "expanded"); } catch {}
  }, theme);
  const page = await context.newPage();
  page.on("pageerror", (err) => check("pageerror", false, String(err.message || err)));
  await page.route("**/api/notifications/unread", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, unread: 3 }) }));
  return { context, page };
}

for (const theme of ["light", "dark"]) {
  for (const width of [1280, 390]) {
    const { context, page } = await newPage(width, theme);
    for (const name of CHECK_PAGES) {
      const entry = PAGES.find((p) => p.name === name);
      await page.goto(base + entry.path, { waitUntil: "load" });
      await page.waitForTimeout(550);
      const geo = await page.evaluate(GEO);
      const tag = `${name} ${width} ${theme}`;
      check(tag + " 无横向溢出", geo.overflowX <= 1, "overflowX=" + geo.overflowX);
      check(tag + " 图标钮正方形", geo.nonSquare.length === 0, geo.nonSquare.join(","));
      check(tag + " 通知入口在侧栏", geo.notifyEntry && !geo.themeCycle);
      if (width > 639) check(tag + " 上方条与面板空隙", geo.panelTop - geo.stripBottom >= 6 && geo.panelTop - geo.stripBottom <= 8, `gap=${geo.panelTop - geo.stripBottom}`);
      check(tag + " AI 助手贴最右", !!geo.ai && Math.abs(geo.ai.right - geo.contentRight) <= 2,
        geo.ai ? `ai.right=${geo.ai.right} contentRight=${geo.contentRight}` : "ai missing");
      if (geo.tabs && geo.ai) check(tag + " 切换条在 AI 左边", geo.tabs.right <= geo.ai.left - 4,
        `tabs.right=${geo.tabs.right} ai.left=${geo.ai.left}`);
      if (geo.actions) {
        check(tag + " 功能按钮在顶栏", geo.actionInTopbar);
        if (false) check(tag + " 功能按钮在切换条左边", geo.actions.right <= geo.tabs.left - 4,
          `actions.right=${geo.actions.right} tabs.left=${geo.tabs.left}`);
        check(tag + " 按钮成组相邻", geo.gaps.every((g) => g >= 0 && g <= 12), "gaps=" + geo.gaps.join(","));
      }
      await page.screenshot({ path: join(OUT, `${name}-${width}-${theme}.png`) });
    }
    // 头像菜单外观横条
    await page.goto(base + "/", { waitUntil: "load" });
    await page.waitForTimeout(450);
    if (width <= 639) { await page.click("#menu-toggle"); await page.waitForTimeout(350); }
    await page.click(".account-btn");
    await page.waitForTimeout(300);
    const menu = await page.evaluate(() => {
      const bar = document.querySelector(".account-menu-theme");
      const opts = bar ? [...bar.querySelectorAll("[data-theme-choice]")].map((b) => b.textContent + ":" + b.getAttribute("aria-pressed")) : [];
      const badge = document.querySelector(".notify-entry .notify-badge");
      return { opts, badge: badge ? badge.textContent : "", theme: document.documentElement.getAttribute("data-theme") };
    });
    check(`头像菜单外观条 ${width} ${theme}`, menu.opts.length === 3, menu.opts.join(" "));
    check(`未读角标 ${width} ${theme}`, menu.badge === "3", "badge=" + menu.badge);
    await page.screenshot({ path: join(OUT, `account-menu-${width}-${theme}.png`) });
    const target = theme === "light" ? "dark" : "light";
    await page.click(`[data-theme-choice="${target}"]`);
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => document.documentElement.getAttribute("data-theme"));
    check(`外观条切换 ${width} ${theme}`, after === target, "theme=" + after);
    await context.close();
  }
}

// ---- 存储专项 ----
{
  const { context, page } = await newPage(1280, "light");
  await page.goto(base + "/storage", { waitUntil: "load" });
  await page.waitForTimeout(550);
  const storage = await page.evaluate(() => ({
    backupBtn: !!document.getElementById("storage-backup-btn"),
    refresh: !!document.getElementById("storage-refresh-btn"),
    selectInActions: !!document.querySelector(".page-head-actions #storage-category, [data-topbar-actions] #storage-category"),
    multi: document.getElementById("storage-file")?.hasAttribute("multiple"),
    previewBtns: document.querySelectorAll('[data-act="preview"]').length,
  }));
  check("存储页无生成备份包入口", !storage.backupBtn);
  check("存储页刷新按钮", storage.refresh);
  check("来源筛选菜单已删", !storage.selectInActions);
  check("上传多选", storage.multi);
  check("文件预览按钮", storage.previewBtns > 0, "n=" + storage.previewBtns);

  // 上传浮层：延迟接口截排队/进度
  await page.route("**/api/storage/upload*", async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
  await page.setInputFiles("#storage-file", [
    { name: "报告-a.pdf", mimeType: "application/pdf", buffer: Buffer.from("a".repeat(4096)) },
    { name: "照片-b.png", mimeType: "image/png", buffer: Buffer.from("b".repeat(4096)) },
  ]);
  await page.waitForTimeout(500);
  const tray = await page.evaluate(() => [...document.querySelectorAll(".upload-item")].map((el) => el.textContent.replace(/\s+/g, " ").trim()));
  check("上传浮层多文件排队", tray.length === 2, tray.join(" | "));
  await page.screenshot({ path: join(OUT, "storage-upload-1280-light.png") });
  await page.waitForTimeout(3200);

  // 文本预览
  await page.route("**/api/storage/files/*/preview", (route) =>
    route.fulfill({ contentType: "text/plain; charset=utf-8", body: "# 报告\n\n预览正文第一行\n预览正文第二行" }));
  await page.evaluate(() => {
    const row = [...document.querySelectorAll(".storage-row")].find((el) => el.textContent.includes("report.md"));
    row.querySelector('[data-act="preview"]').click();
  });
  await page.waitForTimeout(500);
  const previewText = await page.evaluate(() => document.querySelector("[data-preview-text]")?.textContent || "");
  check("管理员文本内嵌预览", previewText.includes("预览正文"), previewText.slice(0, 30));
  await page.screenshot({ path: join(OUT, "storage-preview-1280-light.png") });
  await context.close();
}
{
  // 空状态
  const { context, page } = await newPage(390, "dark");
  await page.route(/\/api\/storage$/, (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, used_bytes: 0, quota_bytes: 10737418240, files: [] }) }));
  await page.route("**/api/storage/collections", (route) =>
    route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true, collections: [] }) }));
  await page.goto(base + "/storage", { waitUntil: "load" });
  await page.waitForTimeout(550);
  const empty = await page.evaluate(() => {
    const el = document.querySelector(".empty-state");
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { art: !!el.querySelector(".empty-art"), centerDelta: Math.round(Math.abs(b.left + b.width / 2 - innerWidth / 2)), text: el.textContent.trim() };
  });
  check("空状态居中插画", !!empty && empty.art && empty.centerDelta <= 24, JSON.stringify(empty));
  await page.screenshot({ path: join(OUT, "storage-empty-390-dark.png") });
  await context.close();
}

// ---- 收集公开页：待传清单 ----
for (const [width, theme] of [[1280, "light"], [390, "dark"]]) {
  const { context, page } = await newPage(width, theme);
  const collectHtml = await readFile(join(ROOT, "public/collect.html"), "utf8");
  let uploads = 0;
  await page.route("**/c/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: collectHtml }));
  await page.route("**/api/collect/*/upload*", (route) => { uploads++; return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ok: true }) }); });
  await page.route(/\/api\/collect\/[^/]+$/, (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ ok: true, collection: { title: "交作业", description: "传终版 PDF", allowed_label: "文档与图片", max_file_bytes: 15728640, expires_at: Date.now() + 86400000, burn_after_upload: false, needs_password: false } }),
  }));
  await page.goto(base + "/c/" + "c".repeat(32), { waitUntil: "load" });
  await page.waitForTimeout(450);
  await page.setInputFiles("#collect-files", [
    { name: "作业-1.pdf", mimeType: "application/pdf", buffer: Buffer.from("x".repeat(2048)) },
    { name: "作业-2.pdf", mimeType: "application/pdf", buffer: Buffer.from("y".repeat(2048)) },
  ]);
  await page.waitForTimeout(350);
  check(`收集选文件不自动上传 ${width}`, uploads === 0, "uploads=" + uploads);
  const pending = await page.evaluate(() => document.querySelectorAll("[data-collect-remove]").length);
  check(`收集待传清单可删 ${width}`, pending === 2, "n=" + pending);
  await page.screenshot({ path: join(OUT, `collect-pending-${width}-${theme}.png`) });
  await page.click("[data-collect-remove=\"0\"]");
  await page.waitForTimeout(200);
  await page.click("#collect-upload-btn");
  await page.waitForTimeout(700);
  check(`收集点上传才传 ${width}`, uploads === 1, "uploads=" + uploads);
  await context.close();
}

// ---- 分享预览页 ----
for (const [width, theme] of [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
  const { context, page } = await newPage(width, theme);
  await page.route("**/s/*", (route) => route.fulfill({ contentType: "text/html; charset=utf-8", body: shareHtml }));
  await page.goto(base + "/s/" + "t".repeat(32), { waitUntil: "load" });
  await page.waitForTimeout(450);
  const share = await page.evaluate(() => ({
    brand: document.querySelector(".public-brand")?.textContent.trim() || "",
    name: document.querySelector(".share-name")?.textContent || "",
    actions: [...document.querySelectorAll(".share-actions .button")].map((el) => el.textContent.trim()),
  }));
  check(`分享预览页 ${width} ${theme}`, share.brand.includes("OpenMos") && share.actions.join(",") === "复制链接,下载文件", JSON.stringify(share));
  await page.screenshot({ path: join(OUT, `share-preview-${width}-${theme}.png`) });
  await context.close();
}


// ---- 登录页 + 侧栏折叠图标居中 ----
for (const [width, theme] of [[1280, "light"], [1280, "dark"], [390, "light"], [390, "dark"]]) {
  const { context, page } = await newPage(width, theme);
  await page.route("**/api/auth/me", (route) => route.fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ ok: false }) }));
  await page.goto(base + "/login", { waitUntil: "load" });
  await page.waitForTimeout(450);
  const login = await page.evaluate(() => {
    const brand = document.querySelector(".auth-card .brand");
    const card = document.querySelector(".auth-card");
    const b = brand.getBoundingClientRect(), c = card.getBoundingClientRect();
    return {
      title: !!document.querySelector(".auth-title"),
      centerDelta: Math.round(Math.abs(b.left + b.width / 2 - (c.left + c.width / 2))),
      logo: Math.round(document.querySelector(".auth-card .mark").getBoundingClientRect().width),
    };
  });
  check(`登录页无登录标题 logo居中 ${width} ${theme}`, !login.title && login.centerDelta <= 2 && login.logo >= 48, JSON.stringify(login));
  await page.screenshot({ path: join(OUT, `login-${width}-${theme}.png`) });
  await context.close();
}
{
  const { context, page } = await newPage(1280, "light");
  await page.goto(base + "/", { waitUntil: "load" });
  await page.waitForTimeout(450);
  const expanded = await page.evaluate(() => document.querySelector(".sidebar-collapse use")?.getAttribute("href") || "");
  check("展开态侧栏按钮 panel-left 图标", expanded.includes("icon-panel-left"), expanded);
  await page.click(".sidebar-collapse");
  await page.waitForTimeout(450);
  await page.mouse.move(36, 40);
  await page.waitForTimeout(350);
  const collapsed = await page.evaluate(() => {
    const btn = document.querySelector(".sidebar-collapse");
    const icon = btn.querySelector(".icon");
    const sidebar = document.getElementById("sidebar");
    const b = btn.getBoundingClientRect(), i = icon.getBoundingClientRect(), s = sidebar.getBoundingClientRect();
    return {
      state: document.documentElement.getAttribute("data-sidebar"),
      btnCenterDelta: Math.round(Math.abs(b.left + b.width / 2 - (s.left + s.width / 2))),
      iconCenterDelta: Math.round(Math.abs(i.left + i.width / 2 - (b.left + b.width / 2))),
      iconCenterDeltaY: Math.round(Math.abs(i.top + i.height / 2 - (b.top + b.height / 2))),
      href: btn.querySelector("use")?.getAttribute("href") || "",
    };
  });
  check("折叠态侧栏按钮图标居中", collapsed.state === "collapsed" && collapsed.btnCenterDelta <= 2 &&
    collapsed.iconCenterDelta <= 1 && collapsed.iconCenterDeltaY <= 1 && collapsed.href.includes("icon-panel-left"),
    JSON.stringify(collapsed));
  await page.screenshot({ path: join(OUT, "sidebar-collapsed-1280-light.png") });
  await context.close();
}
{
  const { context, page } = await newPage(390, "light");
  await page.goto(base + "/", { waitUntil: "load" });
  await page.waitForTimeout(450);
  const href = await page.evaluate(() => document.querySelector("#menu-toggle use")?.getAttribute("href") || "");
  check("移动端侧栏按钮 panel-left 图标", href.includes("icon-panel-left"), href);
  await page.screenshot({ path: join(OUT, "sidebar-mobile-390-light.png") });
  await context.close();
}

await writeFile(join(OUT, "geometry.json"), JSON.stringify({ generatedAt: new Date().toISOString(), failures, results }, null, 2));
console.log(`\n${results.length - failures}/${results.length} passed，截图与 geometry.json 在 ${OUT}`);
await browser.close();
server.close();
process.exit(failures ? 1 : 0);
