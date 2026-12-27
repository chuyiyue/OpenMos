#!/usr/bin/env node
// 仓库存储设置面板的渲染向量。
//
// 为什么用假数据跑真实文件：仓库下拉为空是「后端返回一个私人仓库、下拉却
// 什么都没有」这类序列化/字段错位最典型的症状，而这种错位只有把设置页真正
// 渲染一次才看得见。这里不复制 settings.js 的渲染逻辑，而是用 vm 把
// public/settings.js 原样加载进一个最小 DOM 桩，喂给它假的接口响应，然后
// 断言它吐出来的 HTML。
//
//   node scripts/repo-storage-ui-vectors.mjs
//   （settings.js 是普通 JS，不需要 --experimental-transform-types）

import assert from "node:assert/strict";
import vm from "node:vm";

let pass = 0;
let TOTAL = 0;
// 用例可以是同步的，也可以返回 Promise（导出那条线要等 then 链跑完）。
// 同步异常与异步 reject 都算失败，并且都只记一次。
const failures = [];
const report = (name, error) => {
  failures.push(name);
  console.error("FAIL", name, error);
  process.exitCode = 1;
};
// 每条用例都在自己的 try 里跑，同步异常与 Promise reject 都算失败且只记一次。
const runCase = async (name, fn) => {
  TOTAL++;
  try {
    await fn();
    pass++;
  } catch (error) {
    report(name, error);
  }
};
// 用例一律先登记、后执行：导出那几条会互相改 state 与假时钟，必须严格串行，
// 不能像以前那样在登记时就执行（那会让几条异步用例的请求叠在一起）。
const cases = [];
const ok = (name, fn) => {
  cases.push({ name, fn });
};

// ---- 最小 DOM 桩 -----------------------------------------------------------
// settings.js 顶层的 getElementById / querySelector / querySelectorAll 是硬
// 需求；render() 写的是 .settings-section-content.innerHTML，所以桩里记下这些
// 赋值就是渲染结果。其余方法一律返回空节点或空数组，够跑通不改渲染逻辑。

function node(id) {
  return {
    id: id || "",
    innerHTML: "",
    textContent: "",
    disabled: false,
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    style: {},
    children: [],
    scrollMarginTop: "0px",
    getAttribute: () => null,
    setAttribute() {},
    hasAttribute: () => false,
    removeAttribute() {},
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    insertBefore() {},
    contains: () => false,
    matches: () => false,
    closest: () => null,
    focus() {},
    select() {},
    scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, bottom: 0, left: 0, right: 0, height: 0, width: 0 }),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
}

// 五个设置分区 + 各自的内容容器，顺序与 settings.html 的顶部标签一致。
const SECTION_IDS = ["account-panel", "sessions-panel", "features-panel", "backup-panel", "system-panel"];
const contents = SECTION_IDS.map(() => node());
const sections = SECTION_IDS.map((id, index) => {
  const section = node(id);
  section.querySelector = (selector) =>
    selector === ".settings-section-content" ? contents[index] : null;
  return section;
});
const links = SECTION_IDS.map((id) => {
  const link = node();
  link.hash = "#" + id;
  return link;
});

const page = node("page");
const settingsNav = node();
settingsNav.querySelectorAll = (selector) => (selector === "a" ? links : []);

const byId = {
  page,
  "account-panel": sections[0],
  "sessions-panel": sections[1],
  "features-panel": sections[2],
  "backup-panel": sections[3],
  "system-panel": sections[4],
};

// C 只实现插件点得到的那几件事：escapeHtml、facts、按钮文案。
const commonSource = (await import("node:fs")).readFileSync(new URL("../public/common.js", import.meta.url), "utf8");
const hrefFn = commonSource.slice(commonSource.indexOf("safeHref: function") + "safeHref: ".length, commonSource.indexOf(",\n    safeColor:"));
const C = {
  safeHref: vm.runInNewContext("(" + hrefFn + ")", { URL }),
  escapeHtml: (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;"),
  facts: (pairs) => '<dl class="facts">' + pairs.map((p) => "<dt>" + p[0] + "</dt><dd>" + p[1] + "</dd>").join("") + "</dl>",
  formatMinute: () => "",
  // 与 common.js 里的真实现一致：有原文就用原文，没有才用兜底。
  explain: (value, fallback) => (typeof value === "string" && value.trim() ? value.trim() : fallback || ""),
  api: (method, url, body, options) => fakeApi(method, url, body, options),
  refreshSelects() {},
  refreshButton(attrs, label, busy) { return '<button ' + attrs + (busy ? ' disabled' : '') + '>' + label + '</button>'; },
  mount() {},
};

const toasts = [];
// 导出这条线上需要真时间轴：按钮每秒要改一次文本，超时必须真的到点才触发。
// 所以这里给出自己的定时器队列，测试里显式推进，而不是等墙上时间。
//   timers.now      —— vm 里 Date.now() 看到的时间
//   timers.pending  —— setTimeout / setInterval 的待执行表
const timers = { now: 1_000_000, seq: 0, pending: [] };
const setTimer = (fn, delay, repeat) => {
  const id = ++timers.seq;
  const every = repeat ? Math.max(1, Number(delay) || 1) : 0;
  timers.pending.push({ id, at: timers.now + (Number(delay) || 0), fn, every });
  return id;
};
const clearTimer = (id) => {
  const index = timers.pending.findIndex((entry) => entry.id === id);
  if (index >= 0) timers.pending.splice(index, 1);
};
const advanceTimers = (ms) => {
  const target = timers.now + ms;
  for (let guard = 0; guard < 1000; guard++) {
    const due = timers.pending.filter((entry) => entry.at <= target).sort((a, b) => a.at - b.at)[0];
    if (!due) break;
    timers.now = due.at;
    if (due.every) due.at += due.every;
    else clearTimer(due.id);
    if (typeof due.fn === "function") due.fn();
  }
  timers.now = target;
};
// 只跑零延迟的一次性定时器（Promise 链接尾部的收尾逻辑用它，替掉墙上等待）。
// 带延迟的一次性定时器（导出那条 60 秒超时线）不在这里跑：让 settle 顺手推到
// 点会把上一条用例留下的超时提前触发，污染下一条用例。
const flushTimers = () => {
  for (let guard = 0; guard < 1000; guard++) {
    const instant = timers.pending
      .filter((entry) => !entry.every && entry.at <= timers.now)
      .sort((a, b) => a.at - b.at)[0];
    if (!instant) return;
    clearTimer(instant.id);
    if (typeof instant.fn === "function") instant.fn();
  }
};
// 假的 C.api：默认 200 空对象，可按路径换掉。导出相关的向量用它模拟挂起、
// 后端返回错误码，不必真起后端。
const apiCalls = [];
const apiRoutes = new Map();
const fakeApi = (method, url, body, options) => {
  apiCalls.push({ method, url, body, options });
  const handler = apiRoutes.get(url);
  if (handler) return handler({ method, url, body, options });
  return Promise.resolve({ status: 200, data: {} });
};

const context = {
  window: {
    HiveCommon: C,
    addEventListener() {},
    setTimeout: (fn) => {
      if (typeof fn === "function") fn();
      return 0;
    },
    location: { hash: "", pathname: "/settings.html", search: "", reload() {} },
  },
  document: {
    readyState: "complete",
    body: node("body"),
    documentElement: { scrollHeight: 0 },
    activeElement: null,
    getElementById: (id) => byId[id] || null,
    querySelector: (selector) => (selector === ".settings-nav" ? settingsNav : null),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
    createElement: () => node(),
  },
  location: { hash: "", pathname: "/settings.html", search: "", reload() {} },
  history: { replaceState() {} },
  getComputedStyle: () => ({ scrollMarginTop: "0px" }),
  requestAnimationFrame: (fn) => {
    if (typeof fn === "function") fn();
    return 0;
  },
  URLSearchParams,
  // settings.js 用 Date.now() 算已等待秒数，这里让它跟着假时钟走。
  Date: new Proxy(Date, {
    get: (target, key) => (key === "now" ? () => timers.now : target[key]),
    construct: (target, args) => new target(...args),
  }),
  Number,
  JSON,
  Array,
  Object,
  Math,
  Promise,
  String,
  Boolean,
  RegExp,
  Error,
  isFinite: Number.isFinite,
  parseFloat,
  parseInt,
  setTimeout: (fn, delay) => setTimer(fn, delay, false),
  clearTimeout: (id) => clearTimer(id),
  setInterval: (fn, delay) => setTimer(fn, delay, true),
  clearInterval: (id) => clearTimer(id),
  console,
};
context.window.window = context.window;
context.window.document = context.document;
context.window.location = context.location;
context.window.history = context.history;
context.globalThis = context;

vm.createContext(context);

// 从 settings.js 源码里摘出渲染相关的一段，避免执行末尾的 load()/mount()
// 触发真实网络请求：SettingsPanel 需要的那几个函数彼此独立，摘出来不影响
// 渲染结果，签也仍然是原文件里的原文。
const source = await import("node:fs").then((fs) =>
  fs.readFileSync(new URL("../public/settings.js", import.meta.url), "utf8"),
);
// 导出计时只改那一行按钮的文本，靠的是 document.querySelector 找得到按钮；
// 这个登记表要在加载前挂进 context，harness 里的 document.querySelector 会用它。
const rowButtons = { skill: node("btn-skill"), mcp: node("btn-mcp"), soul: node("btn-soul"), memory: node("btn-memory") };
context.__rowButtons = rowButtons;

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `settings.js 里找不到 ${startMarker}`);
  return source.slice(start, end);
}

const repoBlock = sliceBetween("  var REPO_STATUS = {", "  function repoStoragePanel() {");
const panelBlock = sliceBetween("  function repoStoragePanel() {", "  function repoAction(");
const buttonBlock = sliceBetween("  function button(", "  function repoReady()");
// 点击处理只摘仓库存储这一段：前面的 gateway/vault 分支不在本次范围，摘掉不影响
// repo-migrate 的判定顺序（它排在摘出来的第一条）。
const clickBlock = sliceBetween('    if (action === "repo-migrate") {', '    if (action === "avatar-remove")');

// state 只保留仓库存储用得到的字段，撤销状态一律留空。
const harness = `
  ${sliceBetween("  function infoHint(", "  function cronSegment(")}
  var C = window.HiveCommon;
  var state = { repoStatus: null, repoError: "", repoBusy: false, repoInstallations: [], repoSelected: "",
    repoResults: {}, repoExport: { domain: "", since: 0 }, repoCutover: {}, repoAppEdit: false, repoAppId: "", repoAppSlug: "" };
  var toast = function (text) { globalThis.__toasts.push(String(text)); };
  globalThis.__toasts = [];
  function button(label, action, kind, busy) {
    return '<button type="button"' + (kind ? ' class="' + kind + '"' : "") +
      ' data-action="' + action + '"' + (busy ? " disabled" : "") + ">" + label + "</button>";
  }
  // 导出计时只改按钮文本、不整页重绘，所以它得能从 DOM 里找得到那个按钮。
  // 这里把每行按钮按 data-domain 登记成节点，document.querySelector 只认这一个选择器。
  var rowButtons = globalThis.__rowButtons;
  document.querySelector = function (selector) {
    var match = /\\[data-action="repo-migrate"\\]\\[data-domain="([^"]+)"\\]/.exec(selector);
    if (match) return rowButtons[match[1]] || null;
    return null;
  };
  ${repoBlock}
  ${panelBlock}
  globalThis.__panel = repoStoragePanel;
  globalThis.__state = state;
  // 导出开始时的那一次整页重绘：桩里没有真 DOM 分区，这里让它什么也不做。
  // 断言一律直接调 repoStoragePanel()，所以内部重绘不会污染既有向量。
  function render() {}
  function onClick(event) {
    var target = event.target;
    var control = target.closest("[data-action]");
    if (!control || state.busy) return;
    var action = control.getAttribute("data-action");
  ${clickBlock}
  }
  globalThis.__clickHandler = function (element) { return onClick({ target: element }); };
`;
vm.runInContext(harness, context);

// 断言读的是当前状态渲染出来的 HTML。页面内部调 render() 时不能改这条路
// （见 harness 里的说明），否则先前的向量会因为读到缓存而失真。
const render = () => context.__panel();
const state = context.__state;

// ---- 向量 ----------------------------------------------------------------

const STATUS = { status: "installed_unselected", app_id: "6365861", app_slug: "openmos-config-sync", install_url: "https://github.com/apps/openmos-config-sync/installations/new" };

ok("后端返回一个私人仓库时，下拉里正好出现它", () => {
  state.repoStatus = STATUS;
  state.repoInstallations = [
    { installation_id: 98765, account: "chuyiyue", repositories: [{ repo_id: 4444, full_name: "chuyiyue/openmos-config", private: true }] },
  ];
  const html = render();
  assert.match(html, /<optgroup label="chuyiyue">/);
  assert.match(html, /<option value="98765:4444">chuyiyue\/openmos-config<\/option>/);
  assert.doesNotMatch(html, /field-hint/);
});

ok("安装存在但没有任何仓库时，只剩占位项，并给出可执行的下一步", () => {
  state.repoStatus = STATUS;
  state.repoInstallations = [{ installation_id: 98765, account: "chuyiyue", repositories: [] }];
  const html = render();
  assert.doesNotMatch(html, /<optgroup/);
  assert.match(html, /<option value="">选择私人仓库<\/option><\/select>/);
  // 合并后的提示沿用仓库既有 .field-hint 正文样式（A 线的 repoPickerHint）。
  assert.match(html, /<p class="subtle field-hint">/);
  assert.match(html, /没有私人仓库/);
});

ok("后端只回安装元数据（没有 repositories 字段）时不再渲染空分组标题", () => {
  state.repoStatus = STATUS;
  // 这正是 /api/repo-storage/installations/refresh 早期响应的形状：
  // 只有 id/account/repositories_url，前端却按 repositories[].repo_id 读。
  state.repoInstallations = [{ id: 98765, account: "chuyiyue", repositories_url: "https://api.github.com/installation/repositories" }];
  const html = render();
  assert.doesNotMatch(html, /<optgroup/);
  assert.doesNotMatch(html, />chuyiyue</);
  assert.match(html, /<p class="subtle field-hint">/);
});

ok("完全没有安装时提示先安装", () => {
  state.repoStatus = STATUS;
  state.repoInstallations = [];
  const html = render();
  assert.doesNotMatch(html, /<optgroup/);
  assert.match(html, /还没有读到安装/);
});

ok("公开仓库被标记为不可用，不会让人误以为可绑定", () => {
  state.repoStatus = STATUS;
  state.repoInstallations = [
    { installation_id: 1, account: "chuyiyue", repositories: [
      { repo_id: 10, full_name: "chuyiyue/public-ish", private: false },
      { repo_id: 11, full_name: "chuyiyue/secret", private: true },
    ] },
  ];
  const html = render();
  assert.match(html, /<option value="1:10" disabled>chuyiyue\/public-ish · 公开仓库不可用<\/option>/);
  assert.match(html, /<option value="1:11">chuyiyue\/secret<\/option>/);
});

// ---- 绑定之后卡片说的是什么 -----------------------------------------------
// 绑定成功后卡片必须显示「现在绑的是哪个仓库」，并且复检/解绑可用；刷新拿到的
// 安装清单可能已经过期（或用户根本没点过「刷新」），不能再拿「还没有读到安装」
// 提醒一个已经绑定好的仓库。

const BOUND = {
  status: "ready",
  repo_full_name: "chuyiyue/openmos-config",
  shared_count: 0,
  shared_names: [],
  app_id: "6365861",
  app_slug: "openmos-config-sync",
  install_url: "https://github.com/apps/openmos-config-sync/installations/new",
  cutover_domains: [],
};
// 某个 data-action 的按钮在 HTML 里是不是带 disabled。
const buttonState = (html, action) => {
  const match = html.match(new RegExp('<button[^>]*data-action="' + action + '"[^>]*>'));
  assert.ok(match, "页面上必须有 " + action + " 按钮");
  return /\sdisabled/.test(match[0]);
};
const fieldHints = (html) => [...html.matchAll(/<p class="subtle field-hint">([^<]*)<\/p>/g)].map((m) => m[1]);

ok("绑定后卡片显示已绑定仓库，复检与解绑可用", () => {
  state.repoStatus = BOUND;
  state.repoInstallations = [];
  const html = render();
  assert.match(html, /<dt>仓库<\/dt><dd>chuyiyue\/openmos-config<\/dd>/);
  assert.equal(buttonState(html, "repo-check"), false, "已绑定后复检必须可点");
  assert.equal(buttonState(html, "repo-unbind"), false, "已绑定后解绑必须可点");
  assert.match(html, /data-status="ok">已就绪/);
  // 只有 owner 时后端给 shared_count 0，卡片不该出现共享者一行。
  assert.doesNotMatch(html, /共享者/);
});

ok("绑定后不再显示「还没有读到安装」，卡上不留空清单提示", () => {
  state.repoStatus = BOUND;
  state.repoInstallations = [];
  const html = render();
  assert.doesNotMatch(html, /还没有读到安装/);
  assert.doesNotMatch(html, /没有私人仓库/);
  assert.deepEqual(fieldHints(html), [], "已绑定的卡片没有待说明的空清单");
});

ok("共享只读时卡片列出他人共享者，导出与切读仍不可用", () => {
  state.repoStatus = { ...BOUND, status: "shared_readonly", shared_count: 1, shared_names: ["someone-else"] };
  state.repoInstallations = [];
  const html = render();
  assert.match(html, /<dt>共享者<\/dt><dd>1（someone-else）<\/dd>/);
  assert.match(html, /data-status="warn">共享只读/);
  assert.equal(buttonState(html, "repo-migrate"), true, "只读时导出必须禁用");
  assert.equal(buttonState(html, "repo-check"), false, "只读状态仍然可以复检");
});

ok("未绑定时才提示还没读到安装，文案末尾不加句号", () => {
  state.repoStatus = { ...BOUND, status: "installed_unselected", repo_full_name: null };
  state.repoInstallations = [];
  const html = render();
  const hints = fieldHints(html);
  assert.equal(hints.length, 1);
  assert.match(hints[0], /还没有读到安装/);
  assert.equal(/[。.]$/.test(hints[0]), false, "字段说明不加句号");
  assert.equal(buttonState(html, "repo-check"), true, "未绑定时复检不可点");
  assert.equal(buttonState(html, "repo-unbind"), true, "未绑定时解绑不可点");
});

ok("提示文案统一不带句号（空清单与无私人仓库两处）", () => {
  state.repoStatus = { ...BOUND, status: "installed_unselected", repo_full_name: null };
  state.repoInstallations = [{ installation_id: 1, account: "chuyiyue", repositories: [] }];
  const hints = fieldHints(render());
  assert.equal(hints.length, 1);
  assert.match(hints[0], /没有私人仓库/);
  assert.equal(/[。.]$/.test(hints[0]), false, "字段说明不加句号");
});

// ---- 导出：进行中的反馈、超时、错误回显、unchanged ------------------------
// 导出走的是 onClick 里的 repo-migrate 分支，这里把按钮做成一个足够被 closest
// 认出来的元素，直接调用同一个 onClick。计时器用上面的假时钟推进，不等墙上时间。

const READY = { ...BOUND, status: "ready" };
// 一次点击用到的按钮桩：closest 让事件冒泡到它自己，getAttribute 只有 data-*。
function clickable(action, attributes) {
  const attrs = Object.assign({ "data-action": action }, attributes || {});
  const element = {
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    closest: (selector) => {
      if (selector === "[data-action]") return action ? element : null;
      if (selector === ".confirm-panel" || selector === "[data-copy]") return null;
      return null;
    },
  };
  return element;
}
// settings.js 里 toast 走的是元素文本，这里统一从 __toasts 读，取最后一条。
const lastToast = () => context.__toasts[context.__toasts.length - 1];

const resetExport = () => {
  context.__toasts.length = 0;
  apiCalls.length = 0;
  apiRoutes.clear();
  state.repoBusy = false;
  state.repoExport = { domain: "", since: 0 };
  state.repoResults = {};
  Object.keys(rowButtons).forEach((domain) => {
    rowButtons[domain].textContent = "";
    rowButtons[domain].attributes = {};
    rowButtons[domain].setAttribute = function (name, value) { this.attributes[name] = String(value); };
    rowButtons[domain].getAttribute = function (name) { return name in this.attributes ? this.attributes[name] : null; };
  });
  timers.pending.length = 0;
};
// 让 vm 里的 Promise 链跑完（toast / render 都在 then 里）。vm 的微任务排在
// 宿主宏任务之后，所以每轮用 setImmediate 让出一拍；零延迟定时器一并放行。
// 带延迟的定时器（60 秒超时线）不在这里跑——那是 advanceTimers 的事，提前放行
// 会把上一条用例的超时推到下一条里触发。
// 注意用 setTimeout(0) 而不是 setImmediate：vm 里的 Promise 链尾会再排一个
// 定时器，只有真正让出宏任务才跑得完；setImmediate 会让到一半就返回。
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushTimers();
  }
};
// 每条用例跑完再兜一次：把上一条用例 late 送到的 toast 清掉，免得算到下一条头上。
const drain = async () => {
  await settle();
  context.__toasts.length = 0;
};

ok("导出中点中的那行按钮带 aria-busy 与「导出中… 0 秒」，其它域按钮和切读一律禁用", () => {
  resetExport();
  state.repoStatus = READY;
  state.repoInstallations = [];
  apiRoutes.set("/api/repo-storage/migrate", () => new Promise(() => {}));
  context.__clickHandler(clickable("repo-migrate", { "data-domain": "memory" }));
  const html = render();
  assert.equal(state.repoBusy, true, "导出期间沿用 repoBusy 语义");
  const migrate = html.match(/<button[^>]*data-action="repo-migrate"[^>]*data-domain="memory"[^>]*>[^<]*<\/button>/);
  assert.ok(migrate, "记忆这一行必须有导出按钮");
  assert.match(migrate[0], /aria-busy="true"/, "导出中的按钮要带 aria-busy");
  assert.match(migrate[0], /导出中… 0 秒/, "首次重绘就带上已等待秒数");
  assert.match(migrate[0], /\sdisabled/, "导出中的按钮自己也要禁用");
  ["skill", "mcp", "soul"].forEach((domain) => {
    assert.equal(buttonState(html, "repo-migrate"), true, "其它域的导出按钮同样禁用");
  });
  assert.match(html, /data-action="repo-cutover" data-domain="memory"[^>]*disabled/, "切读保持禁用");
  // 请求确实带上了 60 秒超时参数，不能是裸调用。
  const call = apiCalls.find((entry) => entry.url === "/api/repo-storage/migrate");
  assert.ok(call, "导出必须真的发出请求");
  assert.equal(call.options && call.options.timeoutMs, 60000, "导出要传 60 秒超时");
});

ok("每秒更新一次秒数，且只改按钮文本节点、不整页重绘", () => {
  resetExport();
  state.repoStatus = READY;
  apiRoutes.set("/api/repo-storage/migrate", () => new Promise(() => {}));
  // 先走 1 秒再点：秒数从点击那一刻算，刚到 0 就点会让每次读都还是 0。
  advanceTimers(1000);
  context.__clickHandler(clickable("repo-migrate", { "data-domain": "memory" }));
  const button = rowButtons.memory;
  assert.equal(button.textContent, "导出中… 0 秒");
  const snapshot = render();
  const withoutSeconds = (html) => html.replace(/(data-action="repo-migrate"[^>]*>)[^<]*<\/button>/g, "$1</button>");
  assert.match(snapshot, /导出中… 0 秒/);
  advanceTimers(1000);
  assert.equal(button.textContent, "导出中… 1 秒");
  advanceTimers(5000);
  assert.equal(button.textContent, "导出中… 6 秒");
  assert.equal(button.attributes["aria-busy"], "true", "计时期间 aria-busy 不能掉");
  // 只改文本的证据：render() 按当前时钟重算秒数，所以要证明「没重绘」只能比较
  // 触发前后两次渲染的输出——除按钮文本外一模一样，秒数没有渗进整页 HTML。
  assert.equal(withoutSeconds(render()), withoutSeconds(snapshot), "秒表没改整页 HTML，只改了按钮文本");
  assert.match(render(), /data-domain="memory"[^>]*aria-busy="true"/, "重绘出来的那一行仍带 aria-busy");
  assert.equal(timers.pending.filter((entry) => entry.every === 1000).length, 1, "同一时刻只有一个秒表");
});

ok("前端超时：按钮恢复可用，提示明确说超时而不是网络异常，并说明可以重试", () => {
  resetExport();
  state.repoStatus = READY;
  // 后端一直不回：在假时钟上 60 秒后 api 会 abort 并抛 request_timeout。
  // 这里模拟的是 C.api 的契约：给了 timeoutMs 就到点 abort 并抛 code=request_timeout。
  // 真实的 fetch/AbortController 在浏览器里，node 沙箱里没有，所以断言落在
  // settings.js 拿到这个错误后的处理上（按钮恢复、文案、秒表停）。
  apiRoutes.set("/api/repo-storage/migrate", () =>
    new Promise((_resolve, reject) => {
      setTimer(() => {
        const error = new Error("请求超时");
        error.code = "request_timeout";
        reject(error);
      }, 60000, false);
    }),
  );
  context.__clickHandler(clickable("repo-migrate", { "data-domain": "memory" }));
  assert.equal(state.repoBusy, true);
  advanceTimers(59999);
  assert.equal(state.repoBusy, true, "59 秒时还没到点，仍在导出中");
  advanceTimers(1);
  // 到点后 reject 走的是 settings.js 里的 catch；必须在这一条用例里把它等干净，
  // 不然那条 toast 会落到下一条用例头上。
  return settle().then(() => {
    assert.equal(state.repoBusy, false, "超时后必须恢复可点");
    const text = String(lastToast() || "");
    assert.match(text, /超时/, "提示里要有「超时」");
    // 已等待秒数必须是真等到的那些秒，不能是清状态之后归零算出来的 0。
    assert.match(text, /已等 60 秒/, "提示里的已等待秒数要是真实的 60 秒");
    assert.match(text, /稍后重试/, "要说明可以重试");
    assert.match(text, /不会产生重复文件/, "要说明重复导出安全");
    assert.doesNotMatch(text, /网络异常/, "不能把超时误报成网络异常");
    assert.equal(state.repoExport.domain, "", "导出状态要清空");
    assert.equal(timers.pending.filter((entry) => entry.every === 1000).length, 0, "秒表必须停");
    assert.equal(state.repoExport.domain, "", "导出状态必须清空");
  });
});

// 后端失败码共用一个断言函数：一次点击、一个码、一组期望文案。
function expectExportFailure(domain, code, status, must, more) {
  resetExport();
  state.repoStatus = READY;
  apiRoutes.set("/api/repo-storage/migrate", () =>
    Promise.resolve({ status, data: { ok: false, code, error: "backend raw text" } }),
  );
  context.__clickHandler(clickable("repo-migrate", { "data-domain": domain }));
  return settle().then(() => {
    const text = String(lastToast() || "");
    assert.match(text, must, code + " 要有对应中文说明");
    assert.match(text, more, code + " 的文案要能指导下一步");
    assert.notEqual(text, "导出失败", code + " 不能被吞成「导出失败」");
    assert.doesNotMatch(text, /backend raw text/, code + " 已知 code 走映射文案，不甩英文原文");
    assert.equal(state.repoBusy, false, code + " 失败后按钮恢复");
    assert.equal(state.repoExport.domain, "", code + " 失败后导出状态清空");
    assert.equal(state.repoResults.memory, undefined, code + " 失败不写行内结果");
  });
}

ok("repository_timeout 显示超时与可重试的中文说明", () =>
  expectExportFailure("memory", "repository_timeout", 504, /GitHub 响应超时/, /可以稍后重试/));

ok("repository_rate_limited 显示限流说明，而不是泛称失败", () =>
  expectExportFailure("memory", "repository_rate_limited", 429, /限流/, /再试/));

ok("repository_secret_blocked 显示敏感凭据被拦截的说明", () =>
  expectExportFailure("memory", "repository_secret_blocked", 400, /敏感凭据/, /换掉明文密钥/));

ok("repository_conflict 与 repository_readonly 也有对应中文说明", () =>
  expectExportFailure("memory", "repository_conflict", 409, /不一致/, /重新检查/).then(() =>
    expectExportFailure("memory", "repository_readonly", 403, /只读/, /只读/)));

ok("HTTP 200 但 data.ok===false 也按失败处理并显示后端原文", () => {
  resetExport();
  state.repoStatus = READY;
  apiRoutes.set("/api/repo-storage/migrate", () =>
    Promise.resolve({ status: 200, data: { ok: false, error: "记忆条目的正文超过单文件上限" } }),
  );
  context.__clickHandler(clickable("repo-migrate", { "data-domain": "memory" }));
  return settle().then(() => {
    assert.equal(lastToast(), "记忆条目的正文超过单文件上限", "没有 code 时用后端 error 原文");
    assert.equal(state.repoBusy, false);
    assert.equal(state.repoResults.memory, undefined, "失败不能写进行内结果");
  });
});

ok("unchanged 成功文案与普通成功可区分，行内仍显示 commit 短 sha", () => {
  resetExport();
  state.repoStatus = READY;
  apiRoutes.set("/api/repo-storage/migrate", () =>
    Promise.resolve({ status: 200, data: { ok: true, domain: "memory", count: 43, files: 1, commit_sha: "abcdef1234567890", unchanged: true } }),
  );
  context.__clickHandler(clickable("repo-migrate", { "data-domain": "memory" }));
  return settle().then(() => {
    const text = String(lastToast() || "");
    assert.match(text, /内容未变/);
    assert.doesNotMatch(text, /已导出 \d+ 条/, "unchanged 不能报成新导出");
    const row = render().match(/<strong>记忆<\/strong><span class="subtle">([^<]*)<\/span><\/span><span class="repo-domain-actions"><button[^>]*data-action="repo-migrate" data-domain="memory"/);
    assert.ok(row, "行内结果必须保留");
    assert.equal(row[1], "内容未变，已是最新 · abcdef1", "unchanged 也要显示 commit 短 sha");
  });
});

ok("普通导出成功提示条数，行内显示「已导出 N 条 · 短 sha」，按钮文案回到「导出」", () => {
  resetExport();
  state.repoStatus = READY;
  apiRoutes.set("/api/repo-storage/migrate", () =>
    Promise.resolve({ status: 200, data: { ok: true, domain: "memory", count: 43, files: 2, commit_sha: "1234567890abcdef" } }),
  );
  context.__clickHandler(clickable("repo-migrate", { "data-domain": "memory" }));
  return settle().then(() => {
    assert.match(String(lastToast() || ""), /已导出 43 条/);
    const html = render();
    const row = html.match(/<strong>记忆<\/strong><span class="subtle">([^<]*)<\/span><\/span><span class="repo-domain-actions"><button[^>]*data-action="repo-migrate" data-domain="memory"[^>]*>([^<]*)<\/button>/);
    assert.ok(row, "行内结果必须出现");
    assert.equal(row[2], "导出", "结束后按钮文案回到「导出」");
    assert.equal(row[1], "已导出 43 条 · 1234567");
    assert.doesNotMatch(html, /导出中/);
    assert.equal(buttonState(html, "repo-migrate"), false, "结束后可选导出");
    assert.equal(/[。.]$/.test(String(lastToast() || "")), false, "提示不加句号");
  });
});

// ---- C.api 自身：超时参数与既有行为不变 -----------------------------------
// 上面那些向量用的是假的 C.api（验证 settings.js 的反应），这一组把
// public/common.js 里的 api 原样加载进来、只桩掉 fetch，验证超时选项本身：
//   不传 options  → 行为与以前一致（不挂 signal、不改返回值）
//   传 timeoutMs  → 到点 abort，抛 code=request_timeout
// AbortController 是 node 自带的，这里用 node 的时钟，真等一小会儿就到了。

const apiBlock = (() => {
  const start = commonSource.indexOf("  function api(method, url, body, options) {");
  const end = commonSource.indexOf("  function permTextOf(", start);
  assert.ok(start >= 0 && end > start, "common.js 里找不到 api()");
  return commonSource.slice(start, end);
})();

// 沙箱里造出来的 Promise 只能排到宿主宏任务之前，所以用例本身要在 vm 里跑完再
// 把普通值（字符串/布尔）回传，不跨 realm 比对象。
function runApiPassCase(fetchImpl, invoke) {
  return new Promise((resolve, reject) => {
    const sandbox = {
      fetch: fetchImpl,
      AbortController,
      Promise,
      Error,
      Number,
      JSON,
      String,
      Map,
      setTimeout: (fn, delay) => setTimeout(fn, delay),
      clearTimeout: (id) => clearTimeout(id),
      pendingDeletes: new Map(),
      toast() {},
      explain: (value, fallback) => (typeof value === "string" && value.trim() ? value.trim() : fallback || "操作失败，请稍后重试"),
    };
    sandbox.globalThis = sandbox;
    sandbox.confirmingAction = null;
    vm.createContext(sandbox);
    vm.runInContext("var confirmingAction = null;\n" + apiBlock, sandbox);
    vm.runInContext("globalThis.__run = function (fn) { return fn(api); };", sandbox);
    sandbox.__run(invoke).then(resolve, reject);
  });
}

ok("C.api 不传 options 时行为完全不变：没有 signal，返回值形状照旧", () => {
  const seen = { hasSignal: null };
  return runApiPassCase(
    (_url, init) => {
      seen.hasSignal = "signal" in init;
      return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true, count: 43 }) });
    },
    (api) =>
      api("POST", "/api/repo-storage/migrate", { domain: "memory" }).then((result) =>
        [result.status, result.data.ok, result.data.count].join("|"),
      ),
  ).then((summary) => {
    assert.equal(seen.hasSignal, false, "不传超时就不能带 AbortSignal");
    assert.equal(summary, "200|true|43", "返回值形状与以前一致");
  });
});

ok("C.api 传 timeoutMs 时到点 abort，抛 code=request_timeout", () => {
  const seen = { hasSignal: false, aborted: false };
  return runApiPassCase(
    (_url, init) => {
      seen.hasSignal = !!init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          seen.aborted = true;
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    },
    (api) =>
      api("POST", "/api/repo-storage/migrate", { domain: "memory" }, { timeoutMs: 30 }).then(
        () => "resolved",
        (error) => [error.code || "no-code", error.name || ""].join("|"),
      ),
  ).then((outcome) => {
    assert.equal(seen.hasSignal, true, "超时路径必须带 AbortSignal");
    assert.equal(seen.aborted, true, "到点要真的 abort");
    assert.equal(outcome, "request_timeout|Error", "对调用方暴露的是超时错误，不是裸 AbortError");
  });
});

ok("C.api 的 fetch 走网络失败（非超时）时保持原样抛出，不被伪装成超时", () =>
  runApiPassCase(
    () => Promise.reject(new TypeError("Failed to fetch")),
    (api) =>
      api("POST", "/api/repo-storage/migrate", {}, { timeoutMs: 50 }).then(
        () => "resolved",
        (error) => [error.name || "", error.code || "no-code"].join("|"),
      ),
  ).then((outcome) => {
    assert.equal(outcome, "TypeError|no-code", "网络错误原样上抛，不带 request_timeout");
  }));

// 按登记顺序逐条跑，跑完每条把迟到的 toast 清掉，最后报真实计数。
for (const entry of cases) {
  await runCase(entry.name, entry.fn);
  await drain();
}

console.log("repo-storage-ui vectors: " + pass + " passed, " + (TOTAL - pass) + " failed");
if (pass !== TOTAL) process.exitCode = 1;
