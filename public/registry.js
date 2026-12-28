// Single source of truth for primary modules.
// shell.js renders the sidebar from this list. Each page still loads its own
// script tag; the script field is the view file reserved for a later in-shell
// switch. Field meanings:
//   key    stable id, also the nav item's data-nav-key
//   title  sidebar label
//   href   canonical path
//   icon   symbol id in /icons.svg
//   script view file for this href
//   group  optional sidebar group
//   nav    set false to keep a module routable but out of the sidebar
window.OPENMOS_MODULES = Object.freeze([
  Object.freeze({ key: "overview", title: "总览", href: "/", icon: "icon-overview", script: "/index.js" }),
  Object.freeze({ key: "agents", title: "Agents", href: "/agents", icon: "icon-bot", script: "/agents.js" }),
  Object.freeze({ key: "machines", group: "resources", title: "云计算资源", href: "/machines", icon: "icon-monitor", script: "/machines.js" }),
  Object.freeze({ key: "memory-soul", group: "workspace", title: "记忆与 Soul", href: "/memory-soul", icon: "icon-memory", script: "/memory-soul.js" }),
  Object.freeze({ key: "mcp-skills", group: "resources", title: "MCP 与 Skills", href: "/mcp-skills", icon: "icon-plug", script: "/mcp-skills.js" }),
  Object.freeze({ key: "agenda", group: "workspace", title: "日程与待办", href: "/agenda", icon: "icon-tasks", script: "/agenda.js" }),
  Object.freeze({ key: "vault", group: "workspace", title: "保险库", href: "/vault", icon: "icon-lock", script: "/vault.js" }),
  Object.freeze({ key: "gateway", group: "resources", title: "模型网关", href: "/gateway", icon: "icon-gateway", script: "/gateway.js" }),
  // 存储空间不进导航：侧栏底部用量区就是入口（Roye 2026-12-27）
  Object.freeze({ key: "storage", title: "存储空间", href: "/storage", icon: "icon-storage", script: "/storage.js", nav: false }),
  Object.freeze({ key: "notifications", title: "通知中心", href: "/notifications", icon: "icon-bell", script: "/notifications.js", nav: false }),
  Object.freeze({ key: "settings", title: "设置", href: "/settings", icon: "icon-settings", script: "/settings.js", nav: false }),
  Object.freeze({ key: "login", title: "登录", href: "/login", icon: "icon-log-in", script: "/login.js", nav: false }),
]);

window.OPENMOS_NAV_GROUPS = Object.freeze([
  Object.freeze({ key: "resources", title: "资源", icon: "icon-box" }),
  Object.freeze({ key: "workspace", title: "工作区", icon: "icon-folder" }),
]);

// 侧边栏小部件目录：id 与服务端 settings.ts 的 SIDEBAR_WIDGET_IDS 对齐，
// 标签在这里维护；数值由 GET /api/sidebar/widgets 给（tokens 除外，
// 前端按需走 gateway-usage）。新小部件先加服务端 id 再加这里。
window.OPENMOS_WIDGETS = Object.freeze([
  Object.freeze({ id: "mcp", label: "MCP 服务" }),
  Object.freeze({ id: "calls", label: "调用次数" }),
  Object.freeze({ id: "agents", label: "Agents" }),
  Object.freeze({ id: "memories", label: "记忆" }),
  Object.freeze({ id: "souls", label: "Soul" }),
  Object.freeze({ id: "machines", label: "云主机" }),
  Object.freeze({ id: "vault", label: "保险库条目" }),
  Object.freeze({ id: "todos", label: "待办" }),
  Object.freeze({ id: "events7d", label: "近 7 天日程" }),
  Object.freeze({ id: "tokens", label: "Token 用量" }),
  Object.freeze({ id: "pulse", label: "近 7 天调用", size: "large" }),
]);
