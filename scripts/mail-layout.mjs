import { startServer, resolveCore } from "./layout-harness.mjs";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const { chromium } = createRequire(import.meta.url)(resolveCore());
const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", args: ["--no-sandbox"] });
const server = await startServer();
const base = "http://127.0.0.1:" + server.address().port;
const now = Date.now();

const sources = [
  { label: "工作邮箱", id: "cm_11111111-1111-4111-8111-111111111111", kind: "cloudmail", status: "ok", last_sync: now - 120000, failures: 0, cooldown: 0 },
  { label: "项目协作", id: "cm_22222222-2222-4222-8222-222222222222", kind: "cloudmail", status: "ok", last_sync: now - 240000, failures: 0, cooldown: 0 },
  { label: "微软主号", id: "agac_ms", oauth_id: "agac_ms", kind: "outlook", status: "reauth", mail_scope_missing: true, last_sync: null, failures: 0, cooldown: 0 },
];
const messages = ["本周设计评审", "资料清单已更新", "春季活动排期", "周五会议纪要", "新版使用指南", "项目周报", "阅读计划"].map((subject, i) => ({
  id: i + 1, source_id: sources[i % 2].id, subject,
  address: i % 2 ? "studio@example.test" : "team@example.test",
  sender: ["林晓", "开放实验室", "设计小组"][i % 3], sender_address: "sender@example.test",
  received: now - 60000 * (3 + i * 17), is_read: i > 1, attachments: i % 2 ? 0 : 1,
  snippet: ["本次评审将讨论移动端的布局和配色方案", "项目目录中已补充最新版本的设计稿", "请核对下周的场地和时间安排"][i % 3],
}));
const agendaAccounts = [
  { id: "agac_ms", provider: "microsoft", label: "微软主号", enabled: 1, auth_status: "ok", mail_scope_status: "needs_reauth", collection_count: 2 },
  { id: "agac_gg", provider: "google", label: "Google 日历", enabled: 1, auth_status: "ok", collection_count: 1 },
];
const agendaSources = [
  { collection_id: "col_1", account_id: "agac_ms", account_label: "微软主号", collection_name: "工作日历", kind: "event", color: "#4F6D8A", status: "ok", visible: 1, enabled: 1, reminder_enabled: 1, last_synced_at: now - 300000 },
  { collection_id: "col_2", account_id: "agac_ms", account_label: "微软主号", collection_name: "待办清单", kind: "todo", color: "#CC785C", status: "ok", visible: 1, enabled: 1, reminder_enabled: 1, last_synced_at: now - 300000 },
];
const cloudmailData = {
  ok: true,
  connections: [
    { id: "11111111-1111-4111-8111-111111111111", name: "EdgeMail", base: "https://edge.example.test/api", email: "user@example.test", enabled: 1, version: 1, max_rate: 30, max_concurrent: 2, excludedAccounts: [], created_at: now - 86400000, last_activity_at: now - 600000 },
    { id: "22222222-2222-4222-8222-222222222222", name: "WarpMail", base: "https://warp.example.test/api", email: "ops@example.test", enabled: 1, version: 1, max_rate: 30, max_concurrent: 2, excludedAccounts: [8], created_at: now - 86400000, last_activity_at: now - 900000 },
  ],
  grants: [],
  grantsByClass: [],
  agents: [{ id: "a1", name: "助手一号" }],
  permissionClasses: [
    { key: "read_account", name: "只读账号邮箱", hint: "读取指定邮箱与正文", operations: ["identity", "list_accounts", "list_email"], body: true, admin: false },
    { key: "read_all", name: "只读全站邮件", hint: "读取全站邮件与正文", operations: ["list_all_email"], body: true, admin: true },
  ],
};

const savedCloudMailPayloads = [];
function installMocks(page) {
  return Promise.all([
    page.route("**/api/mail**", r => r.fulfill({ json: { ok: true, sources, accounts: [], messages } })),
    page.route("**/api/cloudmail**", r => {
      const req = r.request();
      const pathname = new URL(req.url()).pathname;
      if (req.method() === "POST" && pathname.endsWith("/addresses")) {
        return r.fulfill({ json: { ok: true, data: [{ accountId: 7, email: "team@example.test" }, { accountId: 8, email: "archive@example.test" }] } });
      }
      if (req.method() === "POST" && pathname.endsWith("/credential")) {
        return r.fulfill({ json: { ok: true, value: "fixture-secret" } });
      }
      if (req.method() === "PUT" || (req.method() === "POST" && pathname === "/api/cloudmail")) {
        savedCloudMailPayloads.push(JSON.parse(req.postData() || "{}"));
        return r.fulfill({ json: { ok: true, id: "11111111-1111-4111-8111-111111111111", version: 2 } });
      }
      return r.fulfill({ json: cloudmailData });
    }),
    page.route("**/api/agents**", r => r.fulfill({ json: { ok: true, agents: [{ id: "a1", name: "助手一号", status: "active" }] } })),
    page.route("**/api/agenda/sources**", r => r.fulfill({ json: { ok: true, sources: agendaSources } })),
    page.route("**/api/agenda/accounts**", r => r.fulfill({ json: { ok: true, accounts: agendaAccounts } })),
    page.route("**/api/agenda/settings**", r => r.fulfill({ json: { ok: true, settings: { display_timezone: "Asia/Shanghai", default_local_time: "09:00" } } })),
    page.route("**/api/agenda/pins**", r => r.fulfill({ json: { ok: true, pins: [] } })),
    page.route("**/api/agenda/events**", r => r.fulfill({ json: { ok: true, items: (Number(new URL(r.request().url()).searchParams.get("from")) < now
      ? ["设计评审会", "产品例会"] : ["春季活动排期", "新版本演示", "项目进度沟通", "设计交付"]).map((title, i) => {
        const start = Number(new URL(r.request().url()).searchParams.get("from")) + (10 + i * 5) * 3600000;
        return { id: "ev" + start, kind: "event", title, start, end: start + 3600000, status: "confirmed", source: { account_label: "微软主号", collection_name: "工作日历" } };
      }) } })),
    page.route("**/api/agenda/todos**", r => r.fulfill({ json: { ok: true, items: [{ id: "td1", kind: "todo", title: "整理会议纪要", status: "needs_action", due_at: now - 86400000, source: { account_label: "微软主号", collection_name: "待办清单" } }] } })),
    page.route("**/api/agenda/feeds**", r => r.fulfill({ json: { ok: true, feeds: [] } })),
    page.route("**/api/agenda/reminders**", r => r.fulfill({ json: { ok: true, rules: [], jobs: [], channels: [] } })),
    page.route("**/api/agenda/oauth-apps/**", r => r.fulfill({ json: { ok: true, app: null } })),
    page.route("**/api/registry/**", r => r.fulfill({ json: { ok: true, items: [], groups: [], mcp: [], skills: [], api: [] } })),
    page.route("**/api/repo-storage/status**", r => r.fulfill({ json: { ok: true, status: { status: "unconfigured" } } })),
    page.route("**/api/settings/**", r => r.fulfill({ json: { ok: true, settings: {} } })),
    page.route("**/api/system/**", r => r.fulfill({ json: { ok: true, services: [], counts: {} } })),
    page.route("**/api/vault/**", r => r.fulfill({ json: { ok: true, configured: false } })),
    page.route("**/api/storage/usage**", r => r.fulfill({ json: { ok: true, used_bytes: 1024 * 1024, quota_bytes: 10 * 1024 * 1024 * 1024 } })),
    page.route("**/api/notifications/unread**", r => r.fulfill({ json: { ok: true, unread: 0 } })),
    page.route("**/api/sidebar/**", r => r.fulfill({ json: { ok: true, agents: [], widgets: { rows: 1, pages: [[null, null]] }, values: {} } })),
    page.route("**/api/version**", r => r.fulfill({ json: { ok: true, build: "dev" } })),
  ]);
}

async function checkTitles(page, title, sidebarVisible) {
  assert.equal(await page.title(), title + " · OpenMos");
  assert.equal((await page.locator(".topbar-title").textContent()).trim(), title);
  for (const [key, name] of [["mail", "邮件与日程"], ["mcp-skills", "工具与技能"]]) {
    const label = page.locator(`[data-nav-key="${key}"] .nav-label`);
    assert.equal(await label.textContent(), name);
    if (sidebarVisible) {
      assert(await label.isVisible());
      assert(await label.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth;
      }), name);
    }
  }
}

try {
  // 验证旧入口已移除
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await installMocks(page);
    await page.route("**/api/repo-storage/status**", r => r.fulfill({ json: { ok: true, status: "ready" } }));
    await page.goto(base + "/mcp-skills/api");
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-cloudmail]").count(), 0, "MCP 页不应再有 CloudMail 管理区");
    assert.equal(await page.locator('[data-nav-key="agenda"]').count(), 0, "侧栏不应再有日程与待办独立入口");
    assert.equal(await page.locator('[data-nav-key="mail"]').count(), 1, "侧栏应保留唯一邮件入口");
    await checkTitles(page, "工具与技能", true);
    await page.screenshot({ path: "shots-mail-polish/1280-light-tools.jpg", quality: 88 });
    await page.goto(base + "/settings/system/sources");
    await page.waitForTimeout(300);
    assert.equal(await page.locator("[data-agenda-config]").count(), 0, "系统设置数据源页不应再有日程与邮件区");
    assert.equal(await page.locator("#sources-auth").count(), 1, "Auth 验证码数据源应保留");
    assert.equal(await page.locator("#sources-tokens").count(), 1, "tokens.ci 数据源应保留");
    await page.close();
  }

  for (const width of [1280, 390]) for (const theme of ["light", "dark"]) {
    const page = await browser.newPage({ viewport: { width, height: width === 390 ? 844 : 900 }, colorScheme: theme });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.addInitScript(t => localStorage.setItem("openmos-theme", t), theme);
    await installMocks(page);
    const noOverflow = async () => {
      const ok = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
      assert(ok, `overflow at ${width}-${theme} ${page.url()}`);
    };

    const noBannedText = async () => {
      const visible = await page.evaluate(() => document.body.innerText || "");
      for (const bad of ["Mail.Read", "一期不含", "登录与调用限制", "默认全部邮箱，取消勾选即排除", "缺少 Mail.Read"]) {
        assert(!visible.includes(bad), `banned annotation "${bad}" found at ${width}-${theme} ${page.url()}`);
      }
    };

    const unexpectedMail = [];
    page.on("request", req => {
      const { pathname } = new URL(req.url());
      if (pathname.startsWith("/api/mail/") && !["/api/mail/sync", "/api/mail/sources"].includes(pathname)) {
        unexpectedMail.push(req.url());
      }
    });
    // 1. 邮件页签（含侧栏单入口）
    await page.goto(base + "/mail");
    await page.locator(".mail-row").first().waitFor({ timeout: 4000 });
    await page.waitForTimeout(350);
    assert.equal(await page.locator('[data-nav-key="agenda"]').count(), 0);
    assert.equal(await page.locator('[data-nav-key="mail"].active').count(), 1);
    await checkTitles(page, "邮件与日程", width === 1280);
    await noOverflow();
    await noBannedText();
    await page.screenshot({ path: `shots-mail-polish/${width}-${theme}-list.jpg`, quality: 88 });
    if (width === 390) {
      await page.locator("#menu-toggle").click();
      await page.waitForTimeout(350);
      await checkTitles(page, "邮件与日程", true);
      await page.screenshot({ path: `shots-mail-polish/390-${theme}-sidebar.jpg`, quality: 88 });
      await page.mouse.click(380, 200);
    }
    const rows = page.locator(".mail-row");
    assert.deepEqual(await rows.locator(".mail-subject").allTextContents(), messages.map(m => m.subject));
    for (const [i, m] of messages.entries()) {
      const row = rows.nth(i);
      assert.equal(await row.locator("strong").textContent(), m.sender);
      assert.equal(await row.locator("small").textContent(), m.snippet);
      assert((await row.locator("time").textContent()).trim());
      assert(await row.locator(".mail-provider svg").isVisible());
      assert(await row.locator(".mail-avatar").isVisible());
      assert.equal(await row.locator('[aria-label="未读"]').count(), Number(!m.is_read));
      assert.equal(await row.locator('use[href$="#icon-clip"]').count(), m.attachments);
    }
    await rows.first().click();
    await rows.nth(1).click();
    await page.mouse.move(0, 0);
    assert.deepEqual(await page.locator(".mail-row[aria-current=true]").allTextContents(), [await rows.nth(1).textContent()]);
    assert.equal(await page.locator(".mail-reader,.mail-body,.mail iframe,.mail pre,.mail a[download]").count(), 0);
    assert(await page.locator(".mail-list").isVisible());
    await noOverflow();
    await noBannedText();
    await page.screenshot({ path: `shots-mail-polish/${width}-${theme}-selected.jpg`, quality: 88 });
    await page.route("**/api/mail?**", r => r.fulfill({ json: { ok: true, sources, accounts: [], messages: [] } }));
    await page.locator("[data-filter=unread]").click();
    await page.getByText("暂无邮件").waitFor({ timeout: 3000 });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(250);
    await noOverflow();
    await page.screenshot({ path: `shots-mail-polish/${width}-${theme}-empty.jpg`, quality: 88 });

    // 2. 日程页签（保留板块高亮和标题）
    await page.locator("[data-mail-tab=agenda]").click();
    await page.locator(".agenda-subtabs").waitFor({ timeout: 4000 });
    await page.waitForTimeout(300);
    assert.equal(await page.locator('[data-nav-key="mail"].active').count(), 1);
    assert.equal((await page.locator(".topbar-title").textContent()).trim(), "邮件与日程");
    await noOverflow();
    await noBannedText();
    await page.screenshot({ path: `shots-mail-polish/${width}-${theme}-agenda.jpg`, quality: 88 });

    // 3. 数据源页签（含 CloudMail 管理区 + 微软共用补齐权限入口）
    await page.locator("[data-mail-tab=sources]").click();
    await page.locator('[data-cloudmail] [data-cm-act="new"]').waitFor({ timeout: 4000 });
    await page.waitForTimeout(350);
    assert.equal(await page.locator('[data-nav-key="mail"].active').count(), 1);
    assert(await page.getByText("EdgeMail").isVisible());
    assert(await page.locator("[data-agenda-config]").getByText("需补齐邮件权限").isVisible());
    assert(await page.locator('[data-account-authorize="agac_ms"][aria-label="重新授权"] svg').isVisible());
    assert(await page.getByText("最后同步 · 2 分钟前").isVisible());
    await noOverflow();
    await noBannedText();
    await page.screenshot({ path: `shots-mail-polish/${width}-${theme}-sources.jpg`, quality: 88 });

    // 4. 在 1280 浅色下验证 CloudMail 添加与编辑（邮箱范围排除 + 授权矩阵保存路径）
    if (width === 1280 && theme === "light") {
      await page.locator('[data-cloudmail] [data-cm-act="new"]').click();
      await page.locator(".cm-form").waitFor({ timeout: 3000 });
      assert(await page.getByText("邮箱范围").isVisible());
      assert(await page.getByText("授权 Agent").isVisible());
      await noBannedText();
      await page.screenshot({ path: "shots-mail-polish/1280-light-cloudmail-dialog.jpg", quality: 88 });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);

      // 打开已有连接编辑弹窗，验证拉取邮箱排除与授权矩阵勾选保存路径
      await page.locator('[data-manage="cloudmail:11111111-1111-4111-8111-111111111111"]').click();
      await page.locator(".cm-form").waitFor({ timeout: 3000 });
      await page.locator('[data-cm-act="fetch-addresses"]').click();
      await page.locator('[data-cm-scope="8"]').waitFor({ timeout: 3000 });
      await page.locator('[data-cm-scope="8"]').uncheck();
      await page.locator('[data-cm-class="read_account"][data-cm-agent="a1"]').check();
      await page.locator('.cm-form').locator('xpath=ancestor::form').locator('button[type="submit"]').click();
      await page.waitForTimeout(200);
      assert.equal(savedCloudMailPayloads.length, 1);
      assert.deepEqual(savedCloudMailPayloads[0].excludedAccounts, [8]);
      assert.deepEqual(savedCloudMailPayloads[0].grants, [{ agent: "a1", operation: "read_account" }]);
    }

    assert.deepEqual(unexpectedMail, []);
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log("layout & screenshots passed");
} finally {
  await browser.close();
  server.close();
}
