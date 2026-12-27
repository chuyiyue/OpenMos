// npm i --prefix /tmp/layout-harness playwright-core
// node scripts/notif-panel-acceptance.mjs
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(resolve(process.env.PLAYWRIGHT_CORE ||
  "/tmp/layout-harness/node_modules/playwright-core", "index.mjs"));
const root = fileURLToPath(new URL("../", import.meta.url));
const out = resolve(root, "acceptance-notif-panel");
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || "/usr/bin/chromium", args: ["--no-sandbox"] });
try {
  for (const width of [1280, 390]) {
    for (const theme of ["light", "dark"]) await verify(width, theme);
  }
} finally {
  await browser.close();
}

async function verify(width, theme) {
  const page = await browser.newPage({ viewport: { width, height: 844 }, colorScheme: theme });
  page.setDefaultTimeout(4500);
  await page.addInitScript(t => localStorage.setItem("openmos-theme", t), theme);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const calls = [];
  let reply, finishRefresh;
  const event = { key: "collect.upload", label: "收到新文件", source: "文件收集", enabled: true };
  const data = { ok: true, events: [event], unread: 1, notifications: [
    { id: "1", title: "收到一份新文件", source: "文件收集", body: "项目周报.pdf", link: "/storage", created_at: 1798358400000 },
    { id: "2", title: "备份已完成", source: "存储空间", read_at: 1, created_at: 1798351200000 },
  ] };
  const channels = [{ id: "mail", name: "工作邮箱", type: "邮件", status: "active" }];
  // Intercept the whole origin, including static assets. No request leaves Chromium.
  await page.route("**/*", async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    if (url.origin !== "http://localhost") return route.abort();
    if (!path.startsWith("/api/")) {
      const file = ["/notifications", "/storage"].includes(path) ? path + ".html" : path;
      return route.fulfill({ path: root + "public" + file }).catch(() => route.fulfill({ status: 404 }));
    }
    const key = req.method() + " " + path;
    const body = req.headers()["content-type"]?.includes("application/json") ? req.postDataJSON() : null;
    calls.push({ key, body });
    let json = { ok: true };
    if (path === "/api/notifications") json = data;
    if (path === "/api/notifications/unread") json.unread = data.unread;
    if (path === "/api/notifications/prefs") Object.assign(event, body);
    if (path === "/api/notifications/read-all") {
      data.unread = 0;
      data.notifications[0].read_at = 1;
    }
    if (key === "PUT /api/notifications/onpush") {
      json.onpush = data.onpush = { ...body, channel_ids: [] };
      json.channels = channels;
    }
    if (key === "DELETE /api/notifications/onpush") data.onpush = null;
    if (path.endsWith("/onpush/channels")) {
      if (body) data.onpush.channel_ids = body.channel_ids;
      else await new Promise(resolve => { finishRefresh = resolve; });
      Object.assign(json, { channels, channel_ids: data.onpush.channel_ids });
    }
    if (path.endsWith("/inbound/rotate")) {
      json.inbound = data.inbound = { configured: true, url: "https://example.test/receive", secret: "demo", enabled: true };
    }
    if (path.endsWith("/inbound")) json.inbound = Object.assign(data.inbound, body);
    if (path === "/api/ai/chat") json = await new Promise(resolve => { reply = resolve; });
    await route.fulfill({ json });
  });
  const loc = selector => page.locator(selector);
  const click = action => loc('[data-action="' + action + '"]').click();
  const shot = async (name, target = page) => {
    await page.waitForTimeout(300);
    await target.screenshot({ path: out + "/" + width + "-" + theme + "-" + name + ".png" });
  };
  async function layout(title) {
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await loc(".topbar-title").innerText(), title);
    assert(await loc(".topbar-title").evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
      el.scrollHeight <= el.clientHeight + 1 && document.documentElement.scrollWidth <= innerWidth));
    assert.equal(await loc("html").getAttribute("data-theme"), theme);
  }
  await page.goto("http://localhost/notifications");
  await loc(".topbar .page-head-actions [data-action=notify-settings]").waitFor();
  await loc(".notify-dot").waitFor();
  assert.equal(await loc(".notify-section, [data-notify-pref], [data-field=onpushKey], [data-action=inbound-rotate]").count(), 0);
  await layout("通知中心");
  await loc(".ai-fab img").waitFor();
  assert.equal(await loc(".ai-fab img").getAttribute("src"), "/logo-old.png");
  assert.equal(await loc(".sidebar .mark img").first().getAttribute("src"), "/logo.svg");
  await shot("list");
  await shot("fab", loc(".ai-fab"));
  await click("notify-settings");
  const panel = loc('dialog.side-panel[aria-label="通知设置"]');
  await panel.waitFor();
  assert.deepEqual(await panel.locator(".notify-section h3").allTextContents(), ["事件开关", "OnPush", "接收推送i"]);
  await shot("settings");
  const pref = loc("[data-pref-field=enabled]");
  await pref.uncheck();
  await loc("[data-pref-field=enabled]:not([checked])").waitFor();
  assert.deepEqual(calls.find(c => c.key === "PUT /api/notifications/prefs").body, { event_type: event.key, enabled: false });
  await loc("[data-field=onpushKey]").click();
  await loc("[data-field=onpushKey]").fill("demo");
  await click("onpush-link");
  await loc("[data-notify-channel]").waitFor();
  assert.deepEqual(calls.find(c => c.key === "PUT /api/notifications/onpush").body, { api_key: "demo", base_url: "https://push.outtw.com" });
  const refresh = page.waitForRequest(r => r.url().endsWith("/onpush/channels"));
  await click("onpush-channels-refresh");
  await refresh;
  const base = loc("[data-field=onpushBase]");
  await base.fill("https://example.test");
  await base.evaluate(el => el.setSelectionRange(9, 12));
  finishRefresh();
  await panel.getByText(/已拉取 1/).waitFor();
  assert(await base.evaluate(el => el === document.activeElement && el.selectionStart === 9 &&
    el.selectionEnd === 12 && el.value === "https://example.test"));
  await loc("[data-notify-channel]").check();
  await panel.getByText(/已选 1/).waitFor();
  assert.deepEqual(calls.find(c => c.key === "PUT /api/notifications/onpush/channels").body, { channel_ids: ["mail"] });
  await click("onpush-test");
  await panel.getByText(/测试通知已发送/).waitFor();
  assert(calls.some(c => c.key === "POST /api/notifications/onpush/test"));
  await click("inbound-rotate");
  await loc("[data-inbound-enabled]").uncheck();
  await loc("[data-inbound-enabled]:not([checked])").waitFor();
  await click("inbound-rotate");
  const rotation = page.waitForResponse(r => r.url().endsWith("/inbound/rotate"));
  await page.getByRole("button", { name: "轮换", exact: true }).click();
  await rotation;
  assert.equal(calls.filter(c => c.key.endsWith("/inbound/rotate")).length, 2);
  await click("onpush-unlink");
  await page.getByRole("button", { name: "断开", exact: true }).click();
  await loc("[data-action=onpush-test]").waitFor({ state: "detached" });
  assert(calls.some(c => c.key === "DELETE /api/notifications/onpush"));
  await page.keyboard.press("Escape");
  await panel.waitFor({ state: "detached" });
  await click("notify-read-all");
  await loc(".notify-dot").waitFor({ state: "detached" });
  await loc(".ai-fab").click();
  for (const ok of [true, false]) {
    reply = null;
    await loc("[data-ai-input]").fill("整理今天的通知");
    await loc("[data-ai-send]").click();
    await loc(".ai-thinking").waitFor();
    const animations = () => loc(".ai-thinking span").evaluateAll(nodes => nodes.map(n => getComputedStyle(n).animationName));
    assert.deepEqual(await animations(), Array(3).fill("ai-breathe"));
    if (ok) await shot("thinking");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.deepEqual(await animations(), Array(3).fill("none"));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    reply({ ok, reply: "已整理" });
    await loc(".ai-thinking").waitFor({ state: "detached" });
  }
  await page.goto("http://localhost/storage");
  const category = loc(".topbar .page-head-actions button#storage-category");
  await category.waitFor();
  await layout("存储空间");
  assert.equal(await loc("select#storage-category").count(), 0);
  if (width === 1280) {
    const actions = await loc(".topbar-actions").boundingBox();
    const tabs = await loc(".topbar-tabs").boundingBox();
    assert(actions.x + actions.width <= tabs.x && Math.abs(actions.y - tabs.y) < 6);
    assert(tabs.x + tabs.width > width - 60);
    assert(await loc(".topbar-tabs .page-tabs").evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }
  await category.click();
  const menu = loc(".pop-menu");
  const rect = await category.boundingBox();
  assert((await menu.boundingBox()).y >= rect.y + rect.height);
  assert(await menu.locator('[aria-checked=true]').evaluate(el => el.textContent === "附件✓" &&
    el.lastElementChild.getBoundingClientRect().right >= el.getBoundingClientRect().right - 16));
  await shot("storage");
  await menu.getByText("产物").click();
  const upload = page.waitForRequest(req => req.url().includes("/api/storage/upload?"));
  await loc("#storage-file").setInputFiles({ name: "demo.txt", mimeType: "text/plain", buffer: Buffer.from("demo") });
  assert.equal(new URL((await upload).url()).searchParams.get("category"), "artifact");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS", width, theme);
}
