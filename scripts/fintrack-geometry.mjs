import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveCore, startServer } from "./layout-harness.mjs";

const core = resolveCore(process.env.PLAYWRIGHT_CORE);
assert.ok(core, "Point PLAYWRIGHT_CORE to an existing Playwright installation");
const { default: { chromium } } = await import(pathToFileURL(join(core, "index.js")).href);
const server = await startServer(0);
const base = "http://127.0.0.1:" + server.address().port;
let browser;

async function rect(locator) {
  const box = await locator.boundingBox();
  assert.ok(box, "Expected a visible element");
  return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value)]));
}

async function verify(width) {
  const mobile = width === 390;
  const context = await browser.newContext({ viewport: { width, height: mobile ? 844 : 900 }, reducedMotion: "reduce" });
  let signedIn = false;
  let releaseOverview;
  const overviewReady = new Promise((resolve) => { releaseOverview = resolve; });
  try {
    await context.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) return route.abort();
      if (url.pathname === "/api/auth/me" && !signedIn) {
        return route.fulfill({ status: 401, json: { ok: false } });
      }
      if (url.pathname === "/api/auth/login" && route.request().method() === "POST") {
        if (route.request().postDataJSON().username !== "layout-fixture") {
          return route.fulfill({ status: 400, json: { ok: false } });
        }
        signedIn = true;
        return route.fulfill({ json: { ok: true } });
      }
      if (url.pathname === "/api/overview") await overviewReady;
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(base + "/login");
    await page.locator("#username").fill("layout-fixture");
    await page.locator("#password").fill("local-fixture");
    await page.locator("#login-submit").click();
    await page.waitForURL(base + "/");
    assert.equal(signedIn, true);
    const title = page.locator(".topbar-title");
    const stats = page.locator(".stat-grid .stat");
    await page.locator('.stat-grid[aria-busy="true"]').waitFor();
    const skeleton = await Promise.all([rect(stats.first()), rect(stats.nth(4))]);
    releaseOverview();
    await page.locator('.stat-grid:not([aria-busy])').waitFor();
    const loaded = await Promise.all([rect(stats.first()), rect(stats.nth(4))]);
    assert.deepEqual(loaded, skeleton, "Overview skeleton and cards have the same geometry");
    const adjacent = await rect(stats.nth(1));
    const statsGap = adjacent.x - loaded[0].x - loaded[0].width;
    assert.equal(statsGap, 16);
    const heading = await rect(title);
    assert.ok(heading.y >= 8 && heading.y <= 90);
    assert.equal(heading.x - (await rect(page.locator(".main > .page"))).x, mobile ? 50 : 37);
    assert.equal(await page.locator(".page-breadcrumb").count(), 0, "No breadcrumb nodes anywhere");
    assert.equal(await page.locator(".page-subtitle").count(), 0, "No subtitle nodes anywhere");

    async function openDrawer() {
      if (mobile) await page.locator("#menu-toggle").click();
    }
    await openDrawer();
    assert.equal(await page.locator(".nav-group-toggle, .nav-count").count(), 0, "Sidebar is flat: no groups, no count badges");
    const machines = page.locator('.sidebar-nav [data-nav-key=machines]');
    const machineRow = await rect(machines);
    assert.ok(machineRow.height >= 40 && machineRow.height <= 44);
    const sidebarBox = await rect(page.locator(".sidebar"));
    assert.equal(machineRow.x - sidebarBox.x, 8, "Sidebar button left gap is 8px");
    assert.equal(machineRow.width, mobile ? 232 : 192, "Sidebar button widened, side gaps 8px");
    const switchBox = await rect(page.locator(".sidebar-switch"));
    assert.equal(switchBox.x, machineRow.x, "Sidebar switcher aligns with nav buttons");
    assert.equal(switchBox.width, machineRow.width, "Sidebar switcher same width as nav buttons");
    const switchRadii = await page.locator(".sidebar-switch").evaluate((el) => {
      const pressed = el.querySelector('.segment[aria-pressed="true"]');
      return {
        outer: parseFloat(getComputedStyle(el).borderTopLeftRadius),
        outerHeight: el.getBoundingClientRect().height,
        inner: pressed ? parseFloat(getComputedStyle(pressed).borderTopLeftRadius) : 0,
        innerHeight: pressed ? pressed.getBoundingClientRect().height : 0,
      };
    });
    assert.ok(switchRadii.outer >= switchRadii.outerHeight / 2, "Switcher outer track is a full capsule");
    assert.ok(switchRadii.inner >= switchRadii.innerHeight / 2, "Switcher selected segment is a full capsule");
    const navKeys = await page.locator(".sidebar-nav a[data-nav-key]:visible").evaluateAll((links) => links.map((l) => l.dataset.navKey));
    assert.deepEqual(navKeys.filter((k) => k !== "overview" && k !== "agents"), ["machines", "shared-info", "mcp-skills", "agenda", "vault", "gateway"]);
    if (!mobile) {
      const panel = await rect(page.locator('.main > .topbar'));
      const stripKids = page.locator('.top-strip > *:visible');
      const first = await rect(stripKids.first());
      const last = await rect(stripKids.last());
      assert.equal(first.x, panel.x, 'Top strip left edge aligns with floating panel');
      assert.equal(last.x + last.width, panel.x + panel.width, 'Top strip right edge aligns with floating panel');
    }
    await machines.click();
    await page.waitForURL(base + "/machines");
    await openDrawer();
    await machines.locator("xpath=self::a[@aria-current='page']").waitFor();
    const capsule = await machines.evaluate((link) => {
      const style = getComputedStyle(link);
      return { radius: parseFloat(style.borderTopLeftRadius), background: style.backgroundColor };
    });
    assert.ok(capsule.radius >= machineRow.height / 2);
    assert.notEqual(capsule.background, "rgba(0, 0, 0, 0)");
    if (mobile) await page.keyboard.press("Escape");
    await page.locator('.topbar-tabs .page-tab[data-tab="hosts"]').click();
    assert.equal(await page.locator(".page-breadcrumb").count(), 0, "No breadcrumb on nested tab page");
    assert.equal(await page.locator(".page-subtitle").count(), 0, "No subtitle on nested tab page");
    await page.goBack();

    await page.goto(base + "/agents");
    const cards = page.locator(".card-grid > article.record");
    await cards.first().waitFor();
    const firstCard = await rect(cards.nth(0));
    const secondCard = await rect(cards.nth(1));
    const listGap = firstCard.y === secondCard.y
      ? secondCard.x - firstCard.x - firstCard.width
      : secondCard.y - firstCard.y - firstCard.height;
    assert.equal(listGap, 16);
    // 卡片自适应填满：首行右缘与网格右缘齐平，无右侧留空；
    // 移动单列卡宽随容器（358）。
    const gridBox = await rect(page.locator(".card-grid").first());
    if (mobile) {
      assert.equal(firstCard.width, 358);
      assert.equal(firstCard.x + firstCard.width, gridBox.x + gridBox.width, "Mobile card fills grid width");
    } else {
      assert.ok(firstCard.width >= 400, "Desktop card stretches past the 400px floor to fill the row");
      assert.equal(secondCard.x + secondCard.width, gridBox.x + gridBox.width, "Card row right edge flush with grid, no right blank");
    }

    // Agent 卡层级：头像与名称同行、状态与固定靠右、调用数与最近调用
    // 同一数据行左右分置、两按钮等宽填满。
    const agentCard = cards.first();
    const avatarBox = await rect(agentCard.locator(".agent-avatar-tile"));
    const nameBox = await rect(agentCard.locator(".record-name"));
    assert.ok(Math.abs(nameBox.y - avatarBox.y) <= 8, "Agent name shares the avatar row");
    const primaryBox = await rect(agentCard.locator(".record-primary"));
    const sideBox = await rect(agentCard.locator(".record-stat-side"));
    assert.ok(sideBox.x > primaryBox.x + primaryBox.width, "Last-call fact sits right of the call count");
    assert.ok(Math.abs(sideBox.x + sideBox.width - (firstCard.x + firstCard.width - 21)) <= 1, "Last-call fact flush with card right padding");
    if (mobile) {
      const onlyAction = await rect(agentCard.locator(".card-actions > button").first());
      assert.ok(Math.abs(onlyAction.x + onlyAction.width - (firstCard.x + firstCard.width - 21)) <= 1, "Mobile single agent action fills the card width");
    } else {
      const actionBoxes = await Promise.all([0, 1].map((i) => rect(agentCard.locator(".card-actions > button").nth(i))));
      assert.ok(Math.abs(actionBoxes[0].width - actionBoxes[1].width) <= 1, "Agent actions equal width");
      assert.ok(Math.abs(actionBoxes[1].x + actionBoxes[1].width - (firstCard.x + firstCard.width - 21)) <= 1, "Agent actions fill the card width");
    }

    await page.locator('.topbar-actions [data-action="open-create"]').click();
    const select = page.locator("dialog[open] .cs-btn").first();
    await select.click();
    const dropdown = page.locator("dialog[open] .cs-list:visible").first();
    const trigger = await rect(select);
    const menu = await rect(dropdown);
    const check = await rect(dropdown.locator(".cs-check"));
    assert.ok(menu.y >= trigger.y + trigger.height && menu.x + menu.width <= width);
    assert.ok(check.x > menu.x + menu.width / 2);

    await page.goto(base + "/settings/personal/account");
    assert.equal(await page.locator(".page-breadcrumb").count(), 0, "No breadcrumb on settings deep link");
    assert.equal(await page.locator(".page-subtitle").count(), 0, "No subtitle on settings deep link");
    const input = page.locator('[data-field="profileInput"]');
    await input.waitFor();
    const field = await rect(input);
    const label = await rect(input.locator(".."));
    assert.ok(field.x - label.x >= 88 && field.x + field.width <= label.x + label.width + 1);
    assert.equal(field.y, label.y);
    if (mobile) {
      await page.evaluate(() => localStorage.setItem("openmos-sidebar", "collapsed"));
      await page.reload();
      await openDrawer();
      await page.locator(".sidebar-switch").waitFor();
      await page.locator(".sidebar-storage").waitFor();
      assert.equal(await page.evaluate(() => localStorage.getItem("openmos-sidebar")), "collapsed");
    }
    assert.deepEqual(errors, []);
    return { width, heading, machineRow, capsule, statsGap, listGap, firstCard, dropdownOffset: menu.y - trigger.y - trigger.height, settingsLabelX: label.x, settingsInputX: field.x, skeleton, loaded };
  } finally {
    releaseOverview();
    await context.close();
  }
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", args: ["--no-sandbox"] });
  for (const width of [1280, 390]) console.log(JSON.stringify(await verify(width)));
} finally {
  if (browser) await browser.close();
  server.close();
}
