// Paint the primary nav and the sidebar chrome before the first frame.
// Loaded synchronously at the end of the <aside>, right after registry.js,
// mirroring SMSinBox's sidebar-boot: nav rendering, the account entry mark,
// the collapse button wrap, and the persisted collapsed state are all
// settled before the parser moves past the sidebar, so a refresh never
// reflows the brand row or animates the sidebar width. The collapsed state
// is also set by an inline script in <head> before the stylesheet, so the
// very first style computation already uses the final width.
// shell.js keeps the dynamic features (Agent rail, drawer, theme, account)
// and skips this chrome when the boot flag below is set. Keep the storage
// key, the state attribute, and the rendered markup aligned with
// public/shell.js.
(function () {
  var SIDEBAR_KEY = "openmos-sidebar";

  window.__OPENMOS_SIDEBAR_BOOT__ = true;

  function canonicalPath(pathname) {
    var path = pathname || "/";
    if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
    if (path === "/index.html" || path === "/index") return "/";
    if (path.endsWith(".html")) path = path.slice(0, -5);
    return path || "/";
  }

  function iconRef(id) {
    return "/icons.svg#" + id;
  }

  function svgIcon(id) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    var ref = iconRef(id);
    use.setAttribute("href", ref);
    use.setAttributeNS("http://www.w3.org/1999/xlink", "href", ref);
    svg.append(use);
    return svg;
  }

  function updateNav() {
    var path = canonicalPath(location.pathname);
    document.querySelectorAll(".sidebar-nav a[data-nav-key]").forEach(function (link) {
      var href = canonicalPath(link.getAttribute("href"));
      var isPage = href === path;
      var isSection = href === "/" ? path === "/calls" || path === "/logs" : path.startsWith(href + "/");
      link.classList.toggle("active", isPage || isSection);
      if (isPage || isSection) link.setAttribute("aria-current", isPage ? "page" : "location");
      else link.removeAttribute("aria-current");
    });
  }

  function renderNav() {
    var nav = document.querySelector(".sidebar-nav");
    if (!nav) return;
    var items = window.OPENMOS_MODULES || [];
    var groupLists = new Map();
    nav.replaceChildren();
    (window.OPENMOS_NAV_GROUPS || []).forEach(function (group) {
      var key = "openmos-nav-group-" + group.key;
      var section = document.createElement("div");
      section.className = "nav-group";
      var button = document.createElement("button");
      button.type = "button";
      button.className = "ghost nav-group-toggle";
      button.setAttribute("aria-controls", key);
      var block = document.createElement("span");
      block.className = "nav-group-icon";
      block.append(svgIcon(group.icon));
      var label = document.createElement("span");
      label.textContent = group.title;
      var chevron = svgIcon("icon-chevron-left");
      chevron.classList.add("nav-group-chevron");
      button.append(block, label, chevron);
      var list = document.createElement("div");
      list.className = "nav-group-links";
      list.id = key;
      var expanded = true;
      try { expanded = localStorage.getItem(key) !== "collapsed"; } catch (error) { /* storage disabled */ }
      button.setAttribute("aria-expanded", String(expanded));
      button.addEventListener("click", function () {
        expanded = !expanded;
        button.setAttribute("aria-expanded", String(expanded));
        try { localStorage.setItem(key, expanded ? "expanded" : "collapsed"); } catch (error) { /* storage disabled */ }
      });
      section.append(button, list);
      groupLists.set(group.key, { section: section, list: list });
    });
    items.forEach(function (item) {
      if (item.nav === false) return;
      var link = document.createElement("a");
      link.href = item.href;
      // The switcher owns these routes when the sidebar is expanded.
      if (item.key === "overview" || item.key === "agents") link.className = "nav-switcher-item";
      link.setAttribute("data-nav-key", item.key);
      link.title = item.title;
      var label = document.createElement("span");
      label.className = "nav-label";
      label.textContent = item.title;
      link.append(svgIcon(item.icon), label);
      var group = groupLists.get(item.group);
      if (group) {
        if (!group.section.parentElement) nav.append(group.section);
        group.list.append(link);
      } else {
        nav.append(link);
      }
    });
    updateNav();
  }

  window.openmosUpdateNav = updateNav;

  function markAccount() {
    var button = document.querySelector(".account-btn");
    if (!button) return;
    // 底部是个人信息菜单，不再是「设置」链接，不要标成当前页。
    button.classList.remove("active");
    button.removeAttribute("aria-current");
  }

  function readCollapsed() {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === "collapsed";
    } catch (error) {
      return false;
    }
  }

  var desktopViewport = window.matchMedia("(min-width: 640px)");
  var desktopCollapsed = readCollapsed();

  function applySidebarState(collapsed, persist) {
    document.documentElement.setAttribute("data-sidebar", collapsed ? "collapsed" : "expanded");
    if (persist) {
      desktopCollapsed = collapsed;
      try {
        localStorage.setItem(SIDEBAR_KEY, collapsed ? "collapsed" : "expanded");
      } catch (error) {
        // 无存储时只在这次浏览里收起
      }
    }
    var button = document.querySelector(".sidebar-collapse");
    if (!button) return;
    var label = collapsed ? "展开侧栏" : "收起侧栏";
    button.setAttribute("aria-label", label);
    button.setAttribute("title", label);
    button.setAttribute("aria-expanded", collapsed ? "false" : "true");
  }

  function injectCollapseButton() {
    var button = document.querySelector(".sidebar-collapse");
    if (button) {
      // The button ships in the page markup so the brand row has its final
      // geometry from the first parsed frame; the boot only binds it.
      if (button.dataset.bound === "1") return;
      button.dataset.bound = "1";
      button.addEventListener("click", function () {
        var collapsed = document.documentElement.getAttribute("data-sidebar") === "collapsed";
        applySidebarState(!collapsed, true);
      });
      return;
    }
    var brand = document.querySelector(".sidebar > .brand");
    if (!brand) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = "sidebar-collapse ghost icon-btn";
    button.dataset.bound = "1";
    button.append(svgIcon("icon-panel-left"));
    button.addEventListener("click", function () {
      var collapsed = document.documentElement.getAttribute("data-sidebar") === "collapsed";
      applySidebarState(!collapsed, true);
    });
    var row = document.createElement("div");
    row.className = "sidebar-brand-row";
    brand.parentNode.insertBefore(row, brand);
    row.append(brand, button);
  }

  // 侧边栏两页：标题下方固定尺寸小部件区（2x2，最多两页），其下是
  // 总览 / Agents 分段切换（与侧栏其他板块等宽、居中），再下是两页
  // 内容：第一页现有导航 + 底部固定 Agents，第二页固定 Agents 名单。
  // 结构在这里同步注入，首帧就是最终几何；数据由 shell.js 填充。
  function injectSidebarPages() {
    var sidebar = document.querySelector(".sidebar");
    if (!sidebar || sidebar.querySelector(".sidebar-switch")) return;
    var nav = sidebar.querySelector(".sidebar-nav");
    var footer = sidebar.querySelector(".sidebar-footer");
    if (!nav || !footer) return;
    var onAgents = canonicalPath(location.pathname) === "/agents";
    document.documentElement.setAttribute("data-sidebar-page", onAgents ? "agents" : "overview");

    var widgets = document.createElement("div");
    widgets.className = "sidebar-widgets";
    widgets.setAttribute("aria-label", "小部件");
    // 骨架按已保存配置同步渲染：shell.js 每次拿到配置就落本地，
    // 这里读行数与第一页构成。设成一行时首帧就是一行，不先闪两行
    // 空框；大卡片页首帧就是大卡片骨架，高度不跳。无缓存（首次）
    // 回退默认两行。
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem("openmos-sidebar-widgets") || "null"); } catch (error) { cached = null; }
    var rows = cached && cached.rows === 1 ? 1 : 2;
    widgets.setAttribute("data-rows", String(rows));
    var catalog = {};
    var largeIds = {};
    (window.OPENMOS_WIDGETS || []).forEach(function (w) {
      catalog[w.id] = w.label;
      if (w.size === "large") largeIds[w.id] = true;
    });
    var firstPage = cached && Array.isArray(cached.pages) && Array.isArray(cached.pages[0]) ? cached.pages[0] : null;
    var largeId = null;
    if (firstPage) firstPage.forEach(function (id) { if (id && largeIds[id]) largeId = id; });
    var tiles = "";
    if (largeId) {
      var weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
      var cols = "";
      // 与 pulseActivity 的 UTC+8 自然日及 shell.js 的从早到晚顺序一致。
      var today = new Date(Date.now() + 8 * 3600000).getUTCDay();
      for (var d = 0; d < 7; d++) {
        var label = d === 0 ? "今日" : weekdays[(today + 7 - d) % 7];
        cols = '<div class="widget-activity-col' + (d === 0 ? " is-today" : "") + '">' +
          '<span class="widget-activity-value">&nbsp;</span>' +
          '<span class="widget-activity-barwrap"><span class="widget-activity-bar" style="height:4%"></span></span>' +
          '<span class="widget-activity-day">' + label + "</span></div>" + cols;
      }
      tiles =
        '<div class="widget-tile widget-tile-large widget-activity">' +
        '<div class="widget-activity-head"><span class="widget-activity-title">近 7 天调用</span>' +
        '<span class="widget-activity-meta">—</span></div>' +
        '<div class="widget-activity-chart" aria-hidden="true">' + cols + "</div></div>";
    } else {
      for (var i = 0; i < rows * 2; i++) {
        var id = firstPage ? firstPage[i] : null;
        tiles += id && catalog[id]
          ? '<div class="widget-tile"><span class="widget-label">' + catalog[id] + '</span><span class="widget-value">—</span></div>'
          : '<div class="widget-tile is-empty"></div>';
      }
    }
    widgets.innerHTML =
      '<div class="widget-track"><div class="widget-page" data-rows="' + rows + '">' +
      tiles +
      '</div></div><div class="widget-dots" hidden></div>';

    var switcher = document.createElement("div");
    switcher.className = "segmented sidebar-switch";
    switcher.setAttribute("role", "tablist");
    switcher.setAttribute("aria-label", "侧边栏页面");
    [["overview", "总览", "icon-overview"], ["agents", "Agents", "icon-bot"]].forEach(function (entry) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "segment";
      btn.append(svgIcon(entry[2]), document.createTextNode(entry[1]));
      btn.setAttribute("role", "tab");
      btn.setAttribute("data-sidebar-page-btn", entry[0]);
      btn.setAttribute("aria-pressed", (entry[0] === "agents") === onAgents ? "true" : "false");
      btn.setAttribute("aria-selected", (entry[0] === "agents") === onAgents ? "true" : "false");
      switcher.append(btn);
    });

    var pages = document.createElement("div");
    pages.className = "sidebar-pages";
    var pageOverview = document.createElement("div");
    pageOverview.className = "sidebar-page";
    pageOverview.setAttribute("data-sidebar-page-panel", "overview");
    var pageAgents = document.createElement("div");
    pageAgents.className = "sidebar-page";
    pageAgents.setAttribute("data-sidebar-page-panel", "agents");
    // Agents 页只显示手动固定的 Agent；固定在右侧卡片图钉上操作。
    pageAgents.innerHTML = '<div id="sidebar-all-agents" class="device-list"></div>';

    // 侧栏底部存储用量条：首帧占位（缓存值），shell.js 拉 /api/storage/usage 回填。
    var usage = document.createElement("a");
    usage.className = "sidebar-storage";
    usage.href = "/storage";
    usage.setAttribute("aria-label", "存储空间，查看文件");
    if (canonicalPath(location.pathname) === "/storage") {
      usage.classList.add("is-active");
      usage.setAttribute("aria-current", "page");
    }
    var cachedUsage = null;
    try { cachedUsage = JSON.parse(localStorage.getItem("openmos-storage-usage") || "null"); } catch (error) { cachedUsage = null; }
    var usedText = cachedUsage && cachedUsage.text ? cachedUsage.text : "— / 10 GB";
    var usedPct = cachedUsage && cachedUsage.pct ? cachedUsage.pct : 0;
    usage.innerHTML = '<span class="sidebar-storage-head"><span>存储空间</span><span data-storage-text>' +
      usedText + '</span></span><span class="storage-bar"><span data-storage-bar style="width:' + usedPct + '%"></span></span>';

    sidebar.insertBefore(widgets, nav);
    sidebar.insertBefore(switcher, nav);
    sidebar.insertBefore(pages, footer);
    pageOverview.append(nav);
    // 第一页只留导航，固定 Agents 只在第二页展示。
    pages.append(pageOverview, pageAgents);
    sidebar.insertBefore(usage, footer);
  }

  renderNav();
  markAccount();
  injectCollapseButton();
  injectSidebarPages();
  function syncViewportSidebar() {
    applySidebarState(desktopViewport.matches && desktopCollapsed, false);
  }
  syncViewportSidebar();
  desktopViewport.addEventListener("change", syncViewportSidebar);

})();
