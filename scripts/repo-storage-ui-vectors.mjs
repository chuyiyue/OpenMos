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
const ok = (name, fn) => {
  TOTAL++;
  try {
    fn();
    pass++;
  } catch (error) {
    console.error("FAIL", name, error);
    process.exitCode = 1;
  }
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

// 六个设置分区 + 各自的内容容器，顺序与 settings.html 的 .settings-nav 一致。
const SECTION_IDS = ["account-panel", "sessions-panel", "features-panel", "backup-panel", "gateway-panel", "system-panel"];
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
  "gateway-panel": sections[4],
  "system-panel": sections[5],
};

// C 只实现插件点得到的那几件事：escapeHtml、facts、按钮文案。
const C = {
  escapeHtml: (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;"),
  facts: (pairs) => '<dl class="facts">' + pairs.map((p) => "<dt>" + p[0] + "</dt><dd>" + p[1] + "</dd>").join("") + "</dl>",
  formatMinute: () => "",
  explain: (_code, fallback) => fallback || "",
  api: () => Promise.resolve({ status: 200, data: {} }),
  refreshSelects() {},
  mount() {},
};

const toasts = [];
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
  Date,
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
  setTimeout: (fn) => {
    if (typeof fn === "function") fn();
    return 0;
  },
  clearTimeout() {},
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

function sliceBetween(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `settings.js 里找不到 ${startMarker}`);
  return source.slice(start, end);
}

const repoBlock = sliceBetween("  var REPO_STATUS = {", "  function repoStoragePanel() {");
const panelBlock = sliceBetween("  function repoStoragePanel() {", "  function repoAction(");
const buttonBlock = sliceBetween("  function button(", "  function repoReady()");

// state 只保留仓库存储用得到的字段，撤销状态一律留空。
const harness = `
  var C = window.HiveCommon;
  var state = { repoStatus: null, repoError: "", repoBusy: false, repoInstallations: [], repoSelected: "",
    repoResults: {}, repoCutover: {}, repoAppEdit: false, repoAppId: "", repoAppSlug: "" };
  var toast = function (text) { globalThis.__toasts.push(String(text)); };
  globalThis.__toasts = [];
  function button(label, action, kind, busy) {
    return '<button type="button"' + (kind ? ' class="' + kind + '"' : "") +
      ' data-action="' + action + '"' + (busy ? " disabled" : "") + ">" + label + "</button>";
  }
  ${repoBlock}
  ${panelBlock}
  globalThis.__panel = repoStoragePanel;
  globalThis.__state = state;
`;
vm.runInContext(harness, context);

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
  assert.match(html, /<p><strong>仓库<\/strong> · chuyiyue\/openmos-config<\/p>/);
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
  assert.match(html, /<p><strong>共享者<\/strong> · 1（someone-else）<\/p>/);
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

console.log("repo-storage-ui vectors: " + pass + " passed, " + (TOTAL - pass) + " failed");
if (pass !== TOTAL) process.exitCode = 1;
