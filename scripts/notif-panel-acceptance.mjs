// npm i --prefix /tmp/layout-harness playwright-core
// node scripts/notif-panel-acceptance.mjs
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = await import(resolve(process.env.PLAYWRIGHT_CORE ||
  "/tmp/layout-harness/node_modules/playwright-core", "index.mjs"));
const root = fileURLToPath(new URL("../", import.meta.url));
const sprite = await readFile(root + "public/icons.svg", "utf8");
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
  let slow, unblock, holdShell, releaseShell, showConnection = false;
  const detail = {client_id:"user."+crypto.randomUUID(),client_secret:crypto.randomUUID().repeat(5)};
  let reply, finishRefresh, release, holding = false;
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
    if (holdShell && path === "/shell.js") await new Promise(resolve=>{releaseShell=resolve;});
    if (!path.startsWith("/api/")) {
      const file = path.startsWith("/c/") ? "/collect.html" : path === "/" ? "/index.html" : path === "/vault/password-managers" ? "/password-managers.html" :
        path.includes(".") ? path : "/" + path.split("/")[1] + ".html";
      return route.fulfill({ path: root + "public" + file }).catch(() => route.fulfill({ status: 404 }));
    }
    const key = req.method() + " " + path;
    const body = req.headers()["content-type"]?.includes("application/json") ? req.postDataJSON() : null;
    calls.push({ key, body });
    let json = { ok: true };
    if(path===slow) await new Promise(resolve=>{unblock=resolve;});
    if(path==="/api/storage/collections") json.collections=[{id:"1",title:"周报"}];
    if(path.startsWith("/api/vault-broker/")) json[path.split("/").pop()]=[];
    if(path==="/api/password-managers") json=req.method()==="POST" ? {ok:false,error:"认证失败，客户端凭据无效，请重新配置"} : {ok:true,connections:[]};
    if (holding && /(?:storage$|notifications$|sessions$|gateway-usage$|refresh$|refresh-snapshot$)/.test(path)) await new Promise(resolve => { release = resolve; });
    if (showConnection && path === "/api/password-managers") json.connections=[{id:"pm_demo",provider:"bitwarden",name:"Demo",status:"connected",base_url:"https://api.bitwarden.com",detail:{mode:"personal",item_count:2}}];
    if (path === "/api/password-managers/pm_demo/detail") json.connection={credential:"",...detail};
    if (path === "/api/collect/demo") json.collection = {title:"周报", needs_password:true};
    if (path === "/api/machines") json.machines = [{id:"host",name:"Test",kind:"cloud",connection_id:"1"}];
    if (path === "/api/mcp-servers") json.servers = [{id:"demo", title:"Demo", transport:"http", endpoint_url:"https://example.test"}];
    if (path === "/api/repo-storage/status") json.status = "configured";
    if (path === "/api/misub") Object.assign(json, {active_id:"1", connections:[{id:"1", name:"Demo"}],
      sync:{synced_at:1798351200000}, config:{refresh_enabled:true}, profiles:[{id:"2",name:"Team"}], subscriptions:[{id:"3",name:"Test"}]});
    if (path === "/api/storage") json.files = ["项目周报.pdf", "设计稿.png", "附件.zip", "数据导出.csv"].map((name,i) =>
      ({id:String(i), name, shared: !i, share_expires_at:1798956000000, category: ["share","artifact","attachment","backup"][i], created_at:1798351200000, size:12345}));
    if (path === "/api/vault/groups") json.groups = [{id:"team", name:"团队"}];
    if (path === "/api/vault/entries") json.entries = ["工作邮箱","文档中心","开发环境","项目管理","测试账号"].map((name,i) =>
      ({id:String(i), name, group_id:i < 4 ? "team" : null}));
    if (path === "/api/notifications") json = { ...data, onpush:undefined, inbound:undefined };
    if (path === "/api/notifications/settings") json = {ok:true,onpush:data.onpush,inbound:data.inbound};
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
  // ⑯ 颜色切换只在个人信息菜单横条，顶栏/侧栏无单独入口
  assert.equal(await loc("[data-theme-choice]").count(), 0);
  if (width === 390) await loc("#menu-toggle").click();
  await loc(".account-btn").click();
  const themeBar = loc(".account-menu-theme");
  await themeBar.waitFor();
  assert.deepEqual(await themeBar.locator("[data-theme-choice]").evaluateAll(els => els.map(e => e.getAttribute("aria-label"))), ["浅色", "深色", "跟随系统"]);
  assert.equal(await themeBar.locator('[data-theme-choice="' + theme + '"]').getAttribute("aria-pressed"), "true");
  await shot("account-menu");
  const other = theme === "light" ? "dark" : "light";
  await themeBar.locator('[data-theme-choice="' + other + '"]').click();
  assert.equal(await loc("html").getAttribute("data-theme"), other);
  await themeBar.locator('[data-theme-choice="' + theme + '"]').click();
  assert.equal(await loc("html").getAttribute("data-theme"), theme);
  await loc(".account-btn").click();
  await loc(".account-menu-theme").waitFor({ state: "detached" }).catch(() => {});
  if (width === 390) { await loc("#menu-toggle").click(); await page.waitForTimeout(350); }
  await loc(".ai-fab img").waitFor();
  assert.equal(await loc(".ai-fab img").getAttribute("src"), "/logo-old.png");
  assert.equal(await loc(".sidebar .mark img").first().getAttribute("src"), "/logo.svg");
  await checkRefresh("[data-action=notify-refresh]");
  await shot("list");
  await shot("fab", loc(".ai-fab"));
  await click("notify-settings");
  const panel = loc('dialog.side-panel[aria-label="通知设置"]');
  await panel.waitFor();
  await panel.locator(".notify-section").first().waitFor();
  assert.deepEqual(await panel.locator(".notify-section h3").allTextContents(), ["事件开关", "OnPush", "接收推送i"]);
  await shot("settings");
  await checkEyes();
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
  await loc("[data-inbound-enabled]").waitFor();
  await checkEyes();
  assert(await loc(".copy-row [data-secret-input]").evaluate(n =>
    n.readOnly && n.nextElementSibling.getBoundingClientRect().right <=
    n.closest(".copy-row").querySelector("[data-copy]").getBoundingClientRect().left));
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
  const measure = ()=>page.evaluate(async()=>{
    const samples=[];
    for(let i=0;i<5;i++){
      await new Promise(requestAnimationFrame);
      samples.push([".topbar .page-tabs",".topbar .page-head-actions"].flatMap(sel=>{
        const {x,y,width,height}=document.querySelector(sel).getBoundingClientRect();
        return [x,y,width,height];
      }));
    }
    return samples;
  });
  holdShell = true;
  await page.goto("http://localhost/storage",{waitUntil:"commit"});
  await loc(".topbar #storage-filters").waitFor();
  await page.evaluate(()=>document.fonts.ready);
  const initial = await measure();
  holdShell = false;
  releaseShell();
  await loc(".storage-row").first().waitFor();
  initial.push(...await measure());
  assert(initial.every(row=>row.every((v,i)=>Math.abs(v-initial[0][i])<=1)), JSON.stringify(initial));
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
  async function checkEyes() {
    const results = await loc('input[type=password], [data-secret-input]').evaluateAll(fields => fields.map(field => {
      const eye = field.parentElement.querySelector(".secret-eye");
      const original = field.value;
      for (const step of [0,1,2]) {
        if (step) eye?.click();
        const shown = step === 1;
        if (!eye || eye.getAttribute("aria-pressed") !== String(shown) ||
          eye.getAttribute("aria-label") !== (shown ? "隐藏密码" : "显示密码") ||
          eye.querySelector("use").getAttribute("href") !== "/icons.svg#icon-eye" + (shown ? "-off" : "") ||
          (field.tagName === "INPUT" ? field.type !== (shown ? "text" : "password") :
            field.classList.contains("secret-masked") === shown) || original !== field.value) return false;
      }
      return true;
    }));
    assert(results.length && results.every(Boolean), page.url());
  }
  async function checkRefresh(selector, label = "刷新") {
    const btn = loc(selector);
    assert.equal(await btn.innerText(), "");
    assert.equal(await btn.getAttribute("aria-label"), label);
    assert.equal(await btn.getAttribute("title"), label);
    assert.equal(await btn.locator("use").getAttribute("href"), "/icons.svg#icon-refresh");
    holding = true;
    release = null;
    await btn.click();
    assert(await btn.isDisabled());
    assert.equal(await btn.locator("svg").evaluate(e => getComputedStyle(e).animationName), "refresh-spin");
    if (selector === "#storage-refresh-btn") await shot("refresh", loc(".topbar"));
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await btn.locator("svg").evaluate(e => getComputedStyle(e).animationName), "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    for (let i=0; !release && i<40; i++) await page.waitForTimeout(25);
    assert(release, selector);
    holding = false;
    release();
    await loc(selector + ":enabled").waitFor();
  }
  const go = async path => {
    await page.goto("http://localhost" + path);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(140);
  };
  const top = loc(".topbar-tabs .page-tabs");
  async function tabs(name, target = top) {
    await target.waitFor();
    const ids = await target.locator(".page-tab:visible, .guide-tab:visible").evaluateAll(nodes =>
      nodes.map(n => n.querySelector("use")?.getAttribute("href")?.split("#")[1]));
    assert(ids.length && ids.every(id => id && id !== "icon-layout" && sprite.includes('id="' + id + '"')), name);
    assert.equal(ids.length, new Set(ids).size, name);
    if (width === 1280 && theme === "light" || ["storage","vault"].includes(name)) await shot("tabs-" + name, target);
    const r = await target.boundingBox();
    return [r.x + r.width, r.y + r.height / 2];
  }
  await go("/storage");
  const baseline = await tabs("storage");
  assert(await top.evaluate(n => n.scrollWidth <= n.clientWidth + 1));
  assert.notEqual(...await loc("#collect-open-btn, #storage-upload-btn").evaluateAll(nodes =>
    nodes.map(n => getComputedStyle(n).backgroundColor)));
  await shot("storage-list");
  await checkRefresh("#storage-refresh-btn");
  await loc("#storage-layout").click();
  await loc(".storage-grid").waitFor();
  await page.reload();
  await loc(".storage-grid").waitFor();
  assert.equal(await loc("#storage-layout").getAttribute("aria-pressed"), "true");
  assert(await loc(".storage-grid .storage-row").evaluateAll(rows => rows.length === 4 &&
    rows[0].querySelectorAll("button,a").length === 5 && rows.every(r => r.scrollWidth <= r.clientWidth &&
      r.getBoundingClientRect().right <= innerWidth && getComputedStyle(r).boxShadow === "none")));
  await shot("storage-grid");
  await loc("#storage-layout").click();
  await loc(".storage-list:not(.storage-grid)").waitFor();
  await loc("#collect-open-btn").click();
  await loc("#collect-create-btn").click();
  await loc("#collect-password").waitFor();
  await checkEyes();
  for (const path of ["/agenda", "/vault"]) {
    await go(path);
    const pos = await tabs(path.slice(1));
    assert(pos.every((x,i) => Math.abs(x-baseline[i]) <= 1), JSON.stringify({path,pos,baseline}));
  }
  const cards = loc(".entry-row .session-row");
  await cards.first().waitFor();
  const bounds = await cards.evaluateAll(nodes => nodes.map(n => {
    const {x,y,height} = n.getBoundingClientRect();
    return {x,y,height, fits: n.scrollWidth <= n.clientWidth && getComputedStyle(n).boxShadow === "none"};
  }));
  assert.equal(bounds.filter(b => b.y === bounds[0].y).length, width === 390 ? 1 : 2);
  assert(bounds.every(b => b.fits && b.height === bounds[0].height));
  await shot("vault");
  await click("vault-picker");
  await loc("[data-vault-choice=secret]").click();
  const field = loc('dialog input[name=password]');
  await field.focus();
  await field.fill("demo-2026");
  await shot("eye");
  await loc("dialog .secret-eye").click();
  assert(await field.evaluate(e => e === document.activeElement && !e.readOnly && e.type === "text" && e.value === "demo-2026"));
  await shot("eye-off");
  await loc("dialog .secret-eye").click();
  await checkEyes();
  if (width === 1280 && theme === "light") {
    for (const path of ["/", "/gateway", "/machines", "/memory-soul", "/mcp-skills", "/vault/password-managers", "/settings/personal/sessions", "/settings/system/sources"]) {
      await go(path);
      if (path === "/gateway") await checkRefresh("[data-usage-refresh]");
      if (path === "/mcp-skills") await checkRefresh("[data-action=refresh]", "刷新快照");
      if (path.endsWith("sessions")) await checkRefresh("[data-action=refresh-sessions]", "刷新列表");
      await tabs(path.slice(1).replaceAll("/", "-") || "home");
      if (await loc('input[type=password], [data-secret-input]').count()) await checkEyes();
    }
    await go("/settings/system/storage");
    await checkRefresh("[data-action=repo-refresh-installs]", "刷新仓库列表");
    await click("repo-app-edit");
    await loc('[name=client_secret]').waitFor();
    await checkEyes();
    await go("/machines/proxy");
    for (const [segment, selector] of [["subscriptions","[data-mssub-refresh]"],["profiles","[data-msrefresh]"]]) {
      await loc("[data-misub-seg=" + segment + "]").click();
      await checkRefresh(selector, "让 MiSub 刷新");
    }
    await go("/settings/system/backup");
    await tabs("backup", loc('[aria-label="备份目标"].page-tabs'));
    await checkEyes();
    for (const [path,kind,name] of [["","server","auth"],["/edge","worker","platform"],["/hosts","host","provider"]]) {
      await go("/machines" + path);
      await loc("[data-add=" + kind + "]").click();
      await tabs(name, loc("dialog .page-tabs"));
      if (await loc("dialog [data-secret-input]").count()) await checkEyes();
    }
    await go("/machines/hosts");
    await loc("[data-mkeep]").click();
    await tabs("keepalive", loc("dialog .page-tabs"));
    await go("/mcp-skills");
    await loc(".record-info[data-manage]").first().click();
    await tabs("mcp-manage", loc("dialog .manage-tabs"));
    await go("/agents");
    await page.evaluate(() => {
      HiveCommon.openAgentManage("demo",{agent:{id:"demo",name:"Demo",group_id:null},groups:[]});
    });
    await tabs("agent", loc("dialog .manage-tabs"));
    await loc('[data-agent-act="avatar"]').click();
    await tabs("avatar", loc('dialog [aria-label="头像来源"]'));
    // The guide module is no longer linked by vault.html. Mount its real renderer separately.
    await go("/vault");
    await page.evaluate(() => document.querySelector("#page").insertAdjacentHTML("beforeend", "<div data-guide-root></div>"));
    await page.addScriptTag({url:"/vault-guide.js"});
    await tabs("guide",loc(".guide-subtabs"));
    await go("/c/demo");
    await checkEyes();
    await go("/login");
    await checkEyes();
  }
  await go("/settings/system/backup");
  await loc("#backup-restore-file").waitFor();
  await loc("#backup-restore-file").scrollIntoViewIfNeeded();
  await shot("backup-control");
  await go("/vault/password-managers");
  assert.equal(await loc(".add-button:visible").count(),1);
  assert.equal(await loc("[data-pm-add], [data-guide-add], .pm-quick-slot").count(),0);
  assert.equal(await loc("[data-guide-root] .empty-state").count(),0);
  await shot("connections");
  await click("vault-picker");
  assert.equal(await loc("[data-vault-choice]").count(),5);
  await shot("vault-picker");
  await loc("[data-vault-choice=connection]").click();
  await loc("[data-pm-seg=bitwarden]").click();
  const id = loc('[name=client_id]'), secret = loc('[name=client_secret]');
  assert(await id.isVisible() && await secret.isVisible() && !await loc('[name=credential]').isVisible());
  await loc('[name=base_url]').fill("https://api.bitwarden.com");
  await shot("bitwarden");
  const uuid = crypto.randomUUID(), value = crypto.randomUUID();
  const paste = raw => id.evaluate((node,raw)=>{
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain",raw);
    node.dispatchEvent(new ClipboardEvent("paste",{clipboardData,bubbles:true,cancelable:true}));
  },raw);
  await paste("bad format");
  assert((await loc("[data-split]").textContent()).includes("分开"));
  for (const [prefix,raw] of [["user.","user."+uuid],["organization.","organization."+uuid],
    ["user.","client_id: user."+uuid+"\nclient_secret: "+value],
    ["organization.","organization."+uuid+"\n"+value],["","0."+uuid+"."+value+":discard"]]) {
    await secret.focus();
    await secret.fill("");
    await paste(raw);
    assert(await id.inputValue() === prefix + uuid);
    if(raw.includes(value)) assert(await secret.inputValue() === value);
  }
  assert((await loc("[data-split]").textContent()).includes("已拆分"));
  await shot("bitwarden-split");
  await loc("dialog button[type=submit]").click();
  await loc("[data-reconfigure]").waitFor();
  assert((await loc(".modal-error").textContent()).includes("凭据无效"));
  assert(calls.some(c=>c.key==="POST /api/password-managers" && c.body.client_secret===value && c.body.client_id===uuid && !c.body.credential));
  await shot("bitwarden-error");
  await loc("[data-reconfigure]").click();
  await page.keyboard.press("Escape");
  for (const kind of ["provider","entry","grant"]) {
    await click("vault-picker");
    await loc("[data-vault-choice="+kind+"]").click();
    await loc("dialog[open] .modal-title").filter({hasText:"添加"}).waitFor();
    assert.equal(await loc("dialog select:not(.cs-native):visible").count(),0);
    await page.keyboard.press("Escape");
  }
  const jump = async (path,title,tab,body) => {
    await page.evaluate(path=>{
      window.shown=null;
      window.addEventListener("openmos:page-show",e=>window.shown=e.detail.path,{once:true});
      const a=document.createElement("a"); a.href=path; document.body.append(a); a.click(); a.remove();
    },path);
    await page.waitForFunction(([path,title])=>window.shown===path && location.pathname===path && document.querySelector(".topbar-title").textContent===title,[path,title],{timeout:4000});
    await loc("#page "+body).first().waitFor({state:"attached"});
    await layout(title);
    assert.equal(await loc("select:not(.cs-native):visible").count(),0,path);
    if (tab) {
      const tabsBox = await top.boundingBox();
      assert(Math.abs(tabsBox.x + tabsBox.width - (width - (width === 390 ? 16 : 34))) <= 16, path+" "+JSON.stringify(tabsBox));
      assert(await top.locator(".page-tab:visible").evaluateAll(nodes=>nodes.every(n=>n.querySelector("use") && !n.innerHTML.includes("icon-layout"))),path);
    }
    assert.equal(await top.count(),tab?1:0,path);
    if(tab) assert((await top.textContent()).includes(tab),path);
    assert(await page.evaluate(()=>window.sameDocument && [...document.querySelectorAll(".topbar .page-tabs,.topbar .page-head-actions")].every(n=>document.querySelector("#page").contains(n.__openmosAnchor))),path);
  };
  showConnection = true;
  await go("/vault/password-managers");
  const listText = await loc("#page").textContent();
  assert(!listText.includes(detail.client_id) && !listText.includes(detail.client_secret));
  await loc("[data-pm-detail]").click();
  const values = loc("[data-pm-cred-slot] .pm-secret-full");
  await values.first().waitFor();
  assert(await values.evaluateAll((nodes,expected)=>nodes.length===2 && nodes.every((n,i)=>
    n.textContent===expected[i] && n.dataset.copy===expected[i] && n.scrollWidth<=n.clientWidth+1),Object.values(detail)));
  showConnection = false;
  slow = "/api/machines";
  await go("/machines");
  await page.evaluate(()=>window.sameDocument=true);
  const machinesDone = unblock;
  slow = "/api/storage";
  const storage = ()=>jump("/storage","存储空间","产物","#storage-file");
  const machines = ()=>jump("/machines","云计算资源","服务器","[data-panel=servers]");
  await storage();
  const frames = await measure();
  machinesDone();
  frames.push(...await measure());
  assert.equal(await loc("[data-panel=servers]").count(),0);
  slow="";
  unblock();
  await loc(".storage-row").first().waitFor();
  frames.push(...await measure());
  assert(frames.every(row=>row.every((v,i)=>Math.abs(v-frames[0][i])<=1)),JSON.stringify(frames));
  await shot("storage-after-switch");
  await machines();
  await loc(".topbar [data-tab=hosts]").click();
  await loc("[data-panel=hosts]:visible").waitFor();
  slow = "/api/storage";
  unblock = null;
  await storage();
  for(let i=0;!unblock && i<40;i++) await page.waitForTimeout(25);
  assert(unblock);
  await machines();
  slow = "";
  unblock();
  await page.waitForTimeout(120);
  assert.equal(await loc("#storage-file").count(),0);
  await loc("[data-panel=servers]:visible").waitFor();
  await shot("machines-after-switch");
  for (const row of [
    ["/memory-soul","记忆与 Soul","记忆","[data-panel=memory]"],
    ["/mcp-skills","MCP 与 Skills","MCP","[data-panel=mcp]"],
    ["/agenda","日程与待办聚合","日历",".agenda-filters"],
    ["/vault","保险库","验证码","[data-panel=vault]"],
    ["/vault/password-managers","保险库","密码管理器","[data-guide-root]"],
    ["/gateway","模型网关","用量","[data-panel=usage]"],
    ["/notifications","通知中心","","#notifications-root"],
    ["/settings/system/sources","系统设置","数据源","#backup-panel"],
    ["/","总览","调用","[data-panel=overview]"],
    ["/agents","Agents","",".page-head"],
    ["/settings/personal/account","个人设置","账号","#account-panel"]
  ]) await jump(...row);
  await loc("#account-panel:visible").waitFor();
  await storage();
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS", width, theme);
}
