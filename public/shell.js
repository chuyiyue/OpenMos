// Dynamic shell features: the Agent rail, the mobile drawer, and the theme
// cycle. The static chrome (registry nav, collapse button, persisted sidebar
// state) is painted before the first frame by sidebar-boot.js; when its flag
// is present the chrome init below is skipped so nothing is rendered twice.
// Page bodies are rendered by each page's own script.
(function () {
  var THEME_KEY = "openmos-theme";
  var SIDEBAR_KEY = "openmos-sidebar";

  // Pin 栏数据由服务端组装（GET /api/sidebar/agents）：固定在前、最近
  // 活动填充其后，这里只负责渲染。拉不到时整区隐藏，不挡其他功能。
  var sidebarAgents = [];

  // A page held open across a deployment can keep running old script in a
  // mobile WebView. Remember the server build in this tab; when a later
  // check sees it move, refresh once so the page picks up matching assets.
  var BUILD_KEY = "hm_build";
  var BUILD_RELOADS_KEY = "hm_build_reloads";
  var BUILD_RELOAD_WINDOW_MS = 10 * 60 * 1000;
  var buildCheckInFlight = false;
  var buildReloading = false;

  function buildStorageGet(key) {
    try {
      return window.sessionStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function buildStorageSet(key, value) {
    try {
      window.sessionStorage.setItem(key, value);
    } catch (error) {
      // Storage can be unavailable in restricted WebViews; checks stay inert.
    }
  }

  function recentBuildReloads(now) {
    var parsed;
    try {
      parsed = JSON.parse(buildStorageGet(BUILD_RELOADS_KEY) || "[]");
    } catch (error) {
      parsed = [];
    }
    if (!Array.isArray(parsed)) parsed = [];
    return parsed.filter(function (time) {
      return Number.isFinite(time) && now - time >= 0 && now - time < BUILD_RELOAD_WINDOW_MS;
    });
  }

  function checkBuild() {
    if (buildCheckInFlight || buildReloading || typeof window.fetch !== "function") return;
    buildCheckInFlight = true;
    window
      .fetch("/api/version", {
        cache: "no-store",
        credentials: "same-origin",
        headers: { accept: "application/json" },
      })
      .then(function (response) {
        if (!response.ok) throw new Error("version check failed");
        return response.json();
      })
      .then(function (data) {
        var build = data && typeof data.build === "string" ? data.build : "";
        if (!build || build === "dev") return;
        var known = buildStorageGet(BUILD_KEY);
        if (!known) {
          buildStorageSet(BUILD_KEY, build);
          return;
        }
        if (known === build) return;
        var now = Date.now();
        var reloads = recentBuildReloads(now);
        buildStorageSet(BUILD_RELOADS_KEY, JSON.stringify(reloads));
        if (reloads.length >= 2) return;
        reloads.push(now);
        buildStorageSet(BUILD_RELOADS_KEY, JSON.stringify(reloads));
        buildStorageSet(BUILD_KEY, build);
        buildReloading = true;
        window.location.reload();
      })
      .catch(function () {
        // A failed check says nothing about the deployment; try a later one.
      })
      .finally(function () {
        buildCheckInFlight = false;
      });
  }

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) checkBuild();
  });
  window.addEventListener("pageshow", checkBuild);
  checkBuild();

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

  function fullSeenText(value) {
    var time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return "还没有调用记录";
    var formatted = window.HiveCommon ? window.HiveCommon.formatMinute(time) : "";
    return "上次调用 " + (formatted || new Date(time).toLocaleString());
  }

  function relativeSeenText(value) {
    var time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return "还没有调用记录";
    var diff = Date.now() - time;
    if (diff < 60 * 1000) return "刚刚调用";
    if (diff < 60 * 60 * 1000) return Math.floor(diff / (60 * 1000)) + " 分钟前调用";
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / (60 * 60 * 1000)) + " 小时前调用";
    if (diff < 30 * 24 * 60 * 60 * 1000) return Math.floor(diff / (24 * 60 * 60 * 1000)) + " 天前调用";
    return fullSeenText(time);
  }

  function agentRow(agent) {
    var pinned = !!(agent.pinned || agent.pinned_at);
    var meta = window.HiveCommon ? window.HiveCommon.statusMeta(agent.status) : ["idle", agent.status];
    var item = document.createElement("div");
    item.className = "device-item";
    var link = document.createElement("a");
    link.className = "device-link";
    link.href = "/agents#" + encodeURIComponent(agent.id);
    link.title = fullSeenText(agent.last_seen_at);
    if ((location.hash || "") === "#" + agent.id) link.classList.add("is-active");
    var dot = document.createElement("span");
    dot.className = "ui-status-dot";
    dot.setAttribute("data-status", meta[0]);
    var name = document.createElement("span");
    name.className = "device-name";
    name.textContent = agent.name;
    var state = document.createElement("span");
    state.className = "device-state";
    state.textContent = relativeSeenText(agent.last_seen_at);
    var avatarNode;
    if (agent.has_custom_avatar || agent.avatar_url) {
      avatarNode = document.createElement("img");
      avatarNode.className = "icon agent-avatar-img";
      avatarNode.src = agent.has_custom_avatar
        ? "/api/agents/" + encodeURIComponent(agent.id) + "/avatar"
        : agent.avatar_url;
      avatarNode.alt = "";
      avatarNode.style.borderRadius = "26%";
      avatarNode.style.objectFit = "cover";
    } else if (agent.avatar_icon) {
      avatarNode = svgIcon("avatar-" + agent.avatar_icon);
    } else {
      avatarNode = svgIcon("icon-bot");
    }
    link.append(dot, avatarNode, name, state);
    link.addEventListener("click", function (event) {
      event.preventDefault();
      var common = window.HiveCommon;
      if (common && typeof common.openAgentManage === "function") {
        common.openAgentManage(agent.id, {
          panel: true,
          agent: {
            id: agent.id,
            name: agent.name,
            status: agent.status,
            last_seen_at: agent.last_seen_at,
            pinned_at: pinned ? agent.pinned_at || agent.last_seen_at || 1 : null,
            avatar_icon: agent.avatar_icon || null,
            avatar_url: agent.avatar_url || null,
            has_custom_avatar: !!agent.has_custom_avatar,
          },
          onChanged: function () {
            loadSidebarAgents();
          },
        });
      }
    });
    item.append(link);
    return item;
  }

  function renderAgents() {
    // 固定 Agents 只在第二页展示，第一页没有底部区块。
    renderAllAgents();
  }

  // 第二页：只显示手动固定的 Agent。固定/取消固定在右侧 Agents
  // 页卡片的图钉上操作，侧栏只展示；没有固定时如实空态。
  function renderAllAgents() {
    var box = document.getElementById("sidebar-all-agents");
    if (!box) return;
    box.replaceChildren();
    if (!sidebarAgents.length) {
      var empty = document.createElement("p");
      empty.className = "sidebar-empty";
      empty.textContent = "还没有固定的 Agent";
      box.append(empty);
      return;
    }
    sidebarAgents.forEach(function (agent) {
      box.append(agentRow(agent));
    });
  }

  function setSidebarPage(page) {
    document.documentElement.setAttribute("data-sidebar-page", page);
    document.querySelectorAll("[data-sidebar-page-btn]").forEach(function (node) {
      var on = node.getAttribute("data-sidebar-page-btn") === page;
      node.setAttribute("aria-pressed", on ? "true" : "false");
      node.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  // 总览 / Agents 分段切换：主区同步切到对应页，走无刷新路由；
  // 已在目标页时只切侧栏页。
  function bindSidebarSwitch() {
    var switcher = document.querySelector(".sidebar-switch");
    if (!switcher || switcher.dataset.bound === "1") return;
    switcher.dataset.bound = "1";
    switcher.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-sidebar-page-btn]");
      if (!btn) return;
      var page = btn.getAttribute("data-sidebar-page-btn");
      var here = canonicalPath(location.pathname);
      setSidebarPage(page);
      // 切换栏是总览 / Agents 的唯一入口：不在目标页就跳过去，
      // 从保险库等其他页点总览也要能回首页。
      if (page === "agents" && here !== "/agents") navigateTo("/agents");
      else if (page === "overview" && here !== "/") navigateTo("/");
    });
  }

  // ---- 侧边栏小部件 ---------------------------------------------------------
  var widgetPage = 0;
  var widgetPages = 1;
  function formatWidgetValue(value) {
    if (value === null || value === undefined || value === "") return "—";
    var n = Number(value);
    if (!Number.isFinite(n)) return String(value);
    if (Math.abs(n) >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (Math.abs(n) >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return String(Math.round(n));
  }
  function showWidgetPage(index) {
    var host = document.querySelector(".sidebar-widgets");
    if (!host) return;
    widgetPage = Math.max(0, Math.min(widgetPages - 1, index));
    var track = host.querySelector(".widget-track");
    if (track) track.style.transform = "translateX(-" + widgetPage * 100 + "%)";
    host.querySelectorAll(".widget-dot").forEach(function (dot, i) {
      dot.setAttribute("aria-current", i === widgetPage ? "true" : "false");
    });
  }
  // 大卡片：近 7 天调用柱状图。标题写明数据口径，右上给 7 天总次数，
  // 每根柱顶标当天次数、柱下标周几（最后一根是今日，陶土实色）；
  // 悬停给完整日期。无数据时柱全贴底、右上如实标注暂无调用。
  function pulseTile(pulse) {
    var tile = document.createElement("div");
    tile.className = "widget-tile widget-tile-large widget-activity";
    var total = pulse && Number(pulse.total) > 0 ? Number(pulse.total) : 0;
    var head = document.createElement("div");
    head.className = "widget-activity-head";
    var title = document.createElement("span");
    title.className = "widget-activity-title";
    title.textContent = "近 7 天调用";
    var meta = document.createElement("span");
    meta.className = "widget-activity-meta";
    meta.textContent = total > 0 ? "共 " + formatWidgetValue(total) + " 次" : "暂无调用";
    head.append(title, meta);
    tile.append(head);
    var days = pulse && Array.isArray(pulse.days) ? pulse.days.slice(-7) : [];
    var max = pulse && Number(pulse.max) > 0 ? Number(pulse.max) : 0;
    var weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
    var chart = document.createElement("div");
    chart.className = "widget-activity-chart";
    chart.setAttribute("role", "img");
    var summary = [];
    for (var d = 0; d < 7; d++) {
      var day = days[d] || { date: "", weekday: -1, total: 0 };
      var n = Number(day.total) || 0;
      var isToday = d === 6;
      var label = isToday ? "今日" : weekdays[day.weekday] || "";
      var dateText = "";
      if (/^\d{4}-\d{2}-\d{2}$/.test(day.date || "")) {
        dateText = Number(day.date.slice(5, 7)) + "月" + Number(day.date.slice(8, 10)) + "日";
      }
      summary.push((dateText ? dateText + " " : "") + label + " " + n + " 次");
      var col = document.createElement("div");
      col.className = "widget-activity-col" + (isToday ? " is-today" : "");
      col.title = (dateText ? dateText + " " : "") + (weekdays[day.weekday] || label) + " · " + n + " 次";
      var value = document.createElement("span");
      value.className = "widget-activity-value";
      value.textContent = formatWidgetValue(n);
      var wrap = document.createElement("span");
      wrap.className = "widget-activity-barwrap";
      var bar = document.createElement("span");
      bar.className = "widget-activity-bar";
      bar.style.height = (max > 0 && n > 0 ? Math.max(8, Math.round((n / max) * 100)) : 4) + "%";
      wrap.append(bar);
      var dayLabel = document.createElement("span");
      dayLabel.className = "widget-activity-day";
      dayLabel.innerHTML = "<span class=\"day-full\">" + label + "</span><span class=\"day-short\">" +
        (isToday ? "今" : label.slice(1)) + "</span>";
      col.append(value, wrap, dayLabel);
      chart.append(col);
    }
    chart.setAttribute("aria-label", "近 7 天每日调用次数：" + summary.join("，"));
    tile.append(chart);
    return tile;
  }

  function renderWidgets(data) {
    var host = document.querySelector(".sidebar-widgets");
    if (!host) return;
    var catalog = {};
    var largeIds = {};
    (window.OPENMOS_WIDGETS || []).forEach(function (w) {
      catalog[w.id] = w.label;
      if (w.size === "large") largeIds[w.id] = true;
    });
    var pages = data && data.widgets && Array.isArray(data.widgets.pages) ? data.widgets.pages : [];
    var values = (data && data.values) || {};
    // These counts describe one named dataset within each destination.
    [
      ["mcp-skills", "mcp", "个 MCP 服务"],
      ["memory-soul", "memories", "条记忆"],
      ["agenda", "todos", "项待办"],
    ].forEach(function (item) {
      var link = document.querySelector('.sidebar-nav [data-nav-key="' + item[0] + '"]');
      if (!link) return;
      var count = values[item[1]];
      var badge = link.querySelector(".nav-count");
      if (!Number.isInteger(count) || count < 0) {
        if (badge) badge.remove();
        link.removeAttribute("aria-label");
        return;
      }
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "nav-count";
        badge.setAttribute("aria-hidden", "true");
        link.append(badge);
      }
      badge.textContent = formatWidgetValue(count);
      badge.title = count + " " + item[2];
      link.setAttribute("aria-label", link.title + "，" + badge.title);
    });

    var rows = data && data.widgets && data.widgets.rows === 1 ? 1 : 2;
    // 配置落本地：下次刷新 sidebar-boot 同步读它渲染骨架，一行设置
    // 首帧就是一行，不再先闪两行空框等接口回来。
    try {
      localStorage.setItem("openmos-sidebar-widgets", JSON.stringify({ rows: rows, pages: pages }));
    } catch (error) { /* 无存储时首帧回退两行骨架 */ }
    var slots = rows * 2;
    host.setAttribute("data-rows", String(rows));
    if (!pages.length) pages = [new Array(slots).fill(null)];
    widgetPages = pages.length;
    var track = host.querySelector(".widget-track");
    track.replaceChildren();
    pages.forEach(function (page) {
      var pageEl = document.createElement("div");
      pageEl.className = "widget-page";
      pageEl.setAttribute("data-rows", String(rows));
      var largeId = null;
      page.forEach(function (id) {
        if (id && largeIds[id]) largeId = id;
      });
      if (largeId) {
        pageEl.append(largeId === "pulse" ? pulseTile(data.pulse) : pulseTile(null));
        track.append(pageEl);
        return;
      }
      for (var i = 0; i < slots; i++) {
        var id = page[i] || null;
        var tile = document.createElement("div");
        tile.className = "widget-tile" + (id ? "" : " is-empty");
        if (id) {
          var label = document.createElement("span");
          label.className = "widget-label";
          label.textContent = catalog[id] || id;
          var value = document.createElement("span");
          value.className = "widget-value";
          value.setAttribute("data-widget-value", id);
          value.textContent = id === "tokens" ? "—" : formatWidgetValue(values[id]);
          tile.append(label, value);
        }
        pageEl.append(tile);
      }
      track.append(pageEl);
    });
    var dots = host.querySelector(".widget-dots");
    dots.replaceChildren();
    dots.hidden = widgetPages < 2;
    for (var d = 0; d < widgetPages; d++) {
      var dot = document.createElement("button");
      dot.type = "button";
      dot.className = "widget-dot";
      dot.setAttribute("aria-label", "小部件第 " + (d + 1) + " 页");
      dot.setAttribute("data-widget-dot", String(d));
      dots.append(dot);
    }
    showWidgetPage(Math.min(widgetPage, widgetPages - 1));
    // Token 用量按需单独取（tokens.ci 外部数据，不进 widgets 接口）
    var needsTokens = pages.some(function (page) { return page.indexOf("tokens") >= 0; });
    if (needsTokens) {
      fetch("/api/vault/gateway-usage?period=all", { headers: { accept: "application/json" }, cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (usage) {
          var total = usage && usage.stats && usage.stats.data && usage.stats.data.stats ? usage.stats.data.stats.totalTokens : null;
          host.querySelectorAll('[data-widget-value="tokens"]').forEach(function (node) {
            node.textContent = formatWidgetValue(total);
          });
        })
        .catch(function () {});
    }
  }
  function loadWidgets() {
    if (!document.querySelector(".sidebar-widgets")) return;
    fetch("/api/sidebar/widgets", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (data) {
        if (data && data.ok === true) renderWidgets(data);
      })
      .catch(function () {});
  }
  function bindWidgets() {
    var host = document.querySelector(".sidebar-widgets");
    if (!host || host.dataset.bound === "1") return;
    host.dataset.bound = "1";
    host.addEventListener("click", function (event) {
      var dot = event.target.closest("[data-widget-dot]");
      if (dot) showWidgetPage(Number(dot.getAttribute("data-widget-dot")) || 0);
    });
    var startX = null;
    host.addEventListener("touchstart", function (event) {
      startX = event.changedTouches[0].clientX;
    }, { passive: true });
    host.addEventListener("touchend", function (event) {
      if (startX === null) return;
      var dx = event.changedTouches[0].clientX - startX;
      startX = null;
      if (Math.abs(dx) < 36) return;
      showWidgetPage(widgetPage + (dx < 0 ? 1 : -1));
    }, { passive: true });
  }

  function loadStorageUsage() {
    if (!document.querySelector(".sidebar-storage")) return;
    fetch("/api/storage/usage", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (data) {
        if (!data || data.ok !== true) return;
        var used = data.used_bytes || 0;
        var quota = data.quota_bytes || 10737418240;
        var text = (used < 1048576 ? Math.round(used / 1024) + " KB" :
          used < 1073741824 ? (used / 1048576).toFixed(1) + " MB" :
          (used / 1073741824).toFixed(2) + " GB") + " / 10 GB";
        var pct = Math.min(100, quota ? (used / quota) * 100 : 0);
        var textEl = document.querySelector("[data-storage-text]");
        var barEl = document.querySelector("[data-storage-bar]");
        if (textEl) textEl.textContent = text;
        if (barEl) barEl.style.width = Math.max(pct, used ? 0.6 : 0) + "%";
        try { localStorage.setItem("openmos-storage-usage", JSON.stringify({ text: text, pct: pct })); } catch (error) {}
      })
      .catch(function () {});
  }

  function loadSidebarAgents() {
    fetch("/api/sidebar/agents", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (data) {
        if (!data || data.ok !== true || !Array.isArray(data.agents)) return;
        sidebarAgents = data.agents;
        renderAgents();
      })
      .catch(function () {
        // 侧栏拿不到数据时保持隐藏，不影响页面主体
      });
  }

  function readCollapsed() {
    try {
      return localStorage.getItem(SIDEBAR_KEY) === "collapsed";
    } catch (error) {
      return false;
    }
  }

  function applySidebarState(collapsed, persist) {
    document.documentElement.setAttribute("data-sidebar", collapsed ? "collapsed" : "expanded");
    if (persist) {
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
      // Static markup already carries the button; bind it if nobody has.
      if (button.dataset.bound === "1") return;
      button.dataset.bound = "1";
      button.addEventListener("click", function () {
        var collapsed = document.documentElement.getAttribute("data-sidebar") === "collapsed";
        applySidebarState(!collapsed, true);
      });
      applySidebarState(document.documentElement.getAttribute("data-sidebar") === "collapsed", false);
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
    applySidebarState(document.documentElement.getAttribute("data-sidebar") === "collapsed", false);
  }

  function markAccount() {
    var button = document.querySelector(".account-btn");
    if (!button) return;
    button.classList.remove("active");
    button.removeAttribute("aria-current");
  }

  function alignDrawer() {
    var sidebar = document.getElementById("sidebar");
    if (!sidebar) return;
    var vv = window.visualViewport;
    var mobile = window.matchMedia("(max-width: 639px)").matches;
    if (vv && mobile && sidebar.classList.contains("is-open")) {
      sidebar.style.top = vv.offsetTop + "px";
      sidebar.style.height = vv.height + "px";
    } else {
      sidebar.style.top = "";
      sidebar.style.height = "";
    }
  }

  function closeSidebar() {
    var sidebar = document.getElementById("sidebar");
    if (sidebar) sidebar.classList.remove("is-open");
    alignDrawer();
    var backdrop = document.getElementById("sidebar-backdrop");
    if (backdrop) backdrop.hidden = true;
    var menu = document.getElementById("menu-toggle");
    if (menu) menu.setAttribute("aria-expanded", "false");
    document.body.classList.remove("nav-open");
  }

  function openSidebar() {
    var sidebar = document.getElementById("sidebar");
    if (sidebar) sidebar.classList.add("is-open");
    var backdrop = document.getElementById("sidebar-backdrop");
    if (backdrop) backdrop.hidden = false;
    var menu = document.getElementById("menu-toggle");
    if (menu) menu.setAttribute("aria-expanded", "true");
    document.body.classList.add("nav-open");
    alignDrawer();
  }

  function bindDrawer() {
    var menu = document.getElementById("menu-toggle");
    var backdrop = document.getElementById("sidebar-backdrop");
    if (menu) {
      menu.addEventListener("click", function () {
        var sidebar = document.getElementById("sidebar");
        if (sidebar && sidebar.classList.contains("is-open")) closeSidebar();
        else openSidebar();
      });
    }
    if (backdrop) backdrop.addEventListener("click", closeSidebar);
    // 抽屉打开时主面板右移内嵌浮在侧栏上，点面板任意处关闭（菜单键
    // 除外，它自己的开关逻辑处理）；捕获阶段拦截，避免误触面板内容。
    var main = document.querySelector(".main");
    if (main) {
      main.addEventListener("click", function (event) {
        if (!document.body.classList.contains("nav-open")) return;
        if (event.target.closest && event.target.closest("#menu-toggle")) return;
        event.preventDefault();
        event.stopPropagation();
        closeSidebar();
      }, true);
    }
    if (window.visualViewport) window.visualViewport.addEventListener("resize", alignDrawer);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeSidebar();
    });
  }


  // 未读通知角标：侧栏通知入口（原颜色切换位）右上角计数，通知中心
  // 已读/全部已读后经 openmos:notifications-changed 事件刷新。拉取失败静默。
  function paintNotifyBadge(count) {
    var btn = document.querySelector(".notify-entry") || document.querySelector(".account-btn");
    if (!btn) return;
    var badge = btn.querySelector(".notify-badge");
    if (!count) { if (badge) badge.remove(); return; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "notify-badge";
      btn.appendChild(badge);
    }
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.setAttribute("aria-label", count + " 条未读通知");
  }
  function refreshNotifyBadge() {
    fetch("/api/notifications/unread", { headers: { accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (data) { if (data && data.ok) paintNotifyBadge(Number(data.unread) || 0); })
      .catch(function () {});
  }
  function bindNotifyBadge() {
    if (!document.querySelector(".notify-entry") && !document.querySelector(".account-btn")) return;
    refreshNotifyBadge();
    window.addEventListener("openmos:notifications-changed", refreshNotifyBadge);
    window.addEventListener("openmos:page-show", refreshNotifyBadge);
  }

  function normalizeTheme(theme) {
    var text = String(theme || "").trim().toLowerCase();
    if (text === "light" || text === "dark" || text === "system") return text;
    if (text === "auto" || text === "os" || text === "follow" || text === "default") return "system";
    return "light";
  }

  function applyTheme(theme, persist) {
    var next = normalizeTheme(theme);
    document.documentElement.setAttribute("data-theme", next);
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch (error) {
        // 无存储时只在这次浏览里换主题
      }
    }
    document.querySelectorAll("[data-theme-choice]").forEach(function (node) {
      node.setAttribute("aria-pressed", node.getAttribute("data-theme-choice") === next ? "true" : "false");
    });
  }

  var THEME_ORDER = ["light", "dark", "system"];
  var THEME_LABELS = { light: "浅色", dark: "深色", system: "跟随系统" };
  var THEME_ICONS = { light: "icon-sun", dark: "icon-moon", system: "icon-monitor" };

  function cycleTheme() {
    var current = normalizeTheme(document.documentElement.getAttribute("data-theme") || "light");
    var next = THEME_ORDER[(THEME_ORDER.indexOf(current) + 1) % THEME_ORDER.length];
    applyTheme(next, true);
  }

  function bindSystemScheme() {
    if (!window.matchMedia) return;
    var query = window.matchMedia("(prefers-color-scheme: dark)");
    function paint() {
      document.documentElement.setAttribute("data-os-scheme", query.matches ? "dark" : "light");
    }
    paint();
    if (typeof query.addEventListener === "function") query.addEventListener("change", paint);
    else if (typeof query.addListener === "function") query.addListener(paint);
  }

  function bindTheme() {
    document.querySelectorAll(".topbar [data-theme-toggle]").forEach(function (button) {
      var actions = button.closest(".topbar-actions");
      if (actions) actions.remove();
      else button.remove();
    });
    applyTheme(document.documentElement.getAttribute("data-theme") || "light", false);
    if (document.documentElement.dataset.themeBound === "1") return;
    document.documentElement.dataset.themeBound = "1";
    document.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var choice = target.closest("[data-theme-choice]");
      if (!choice) return;
      applyTheme(choice.getAttribute("data-theme-choice"), true);
    });
    bindSystemScheme();
  }


  // ---- 无刷新导航 -----------------------------------------------------------
  // 侧栏导航、总览/Agents 切换与站内链接走这里：已打开过的页面缓存
  // 整棵 #page 节点（连同它自己的事件委托与状态），切回即时恢复、不
  // 重拉；缓存超过 5 分钟才重新取页刷新数据。首次打开取目标页 HTML，
  // 只换主区并按序执行该页脚本，侧栏/顶栏不重建。深链与前进后退走
  // pushState/popstate，URL 层级与服务端规范路径一致。任何一步失败
  // 回退整页跳转。
  var ROUTE_ROOTS = {
    "/": "/", "/calls": "/", "/logs": "/",
    "/agents": "/agents",
    "/machines": "/machines", "/machines/hosts": "/machines",
    "/machines/edge": "/machines", "/machines/proxy": "/machines",
    "/memory-soul": "/memory-soul", "/memory-soul/soul": "/memory-soul",
    "/mcp-skills": "/mcp-skills", "/mcp-skills/skills": "/mcp-skills",
    "/mcp-skills/api": "/mcp-skills",
    "/agenda": "/agenda", "/agenda/calendar": "/agenda",
    "/agenda/todos": "/agenda", "/agenda/sources": "/agenda",
    "/vault": "/vault", "/vault/totp": "/vault", "/vault/password-managers": "/vault/password-managers",
    "/gateway": "/gateway", "/gateway/channels": "/gateway", "/gateway/cli": "/gateway",
    "/settings": "/settings",
    "/settings/personal/account": "/settings",
    "/settings/personal/sessions": "/settings",
    "/settings/system/features": "/settings",
    "/settings/system/sources": "/settings",
    "/settings/system/storage": "/settings",
    "/settings/system/backup": "/settings",
    "/notifications": "/notifications",
    "/settings/system/info": "/settings",
    "/settings/system/ai": "/settings",
    "/storage": "/storage",
  };
  var ROUTE_TITLES = {
    "/": "总览", "/agents": "Agents", "/machines": "云计算资源",
    "/memory-soul": "记忆与 Soul", "/mcp-skills": "MCP 与 Skills",
    "/agenda": "日程与待办聚合", "/vault": "保险库",
    "/vault/password-managers": "保险库", "/gateway": "模型网关",
    "/notifications": "通知中心", "/storage": "存储空间",
  };
  var SHARED_SCRIPTS = {
    "/theme-boot.js": true, "/registry.js": true, "/sidebar-boot.js": true,
    "/common.js": true, "/shell.js": true,
  };
  var PAGE_CACHE_TTL_MS = 5 * 60 * 1000;
  var pageCache = {};
  var currentRoot = null;
  var navigating = false;
  var pendingNav = null;

  function routeRoot(pathname) {
    return ROUTE_ROOTS[canonicalPath(pathname)] || null;
  }

  function stashCurrentPage() {
    if (!currentRoot) return;
    var page = document.getElementById("page");
    if (!page) return;
    // 顶栏里的页签先送回页面节点，缓存恢复时再由观察器挪回顶栏。
    var slot = document.querySelector("[data-topbar-tabs]");
    if (slot) {
      var tabs = slot.querySelector(".page-tabs");
      if (tabs) restorePrimaryTabs(tabs);
    }
    var actionSlot = document.querySelector("[data-topbar-actions]");
    if (actionSlot) {
      Array.prototype.forEach.call(actionSlot.querySelectorAll(".page-head-actions"), function (actions) {
        restorePrimaryTabs(actions);
      });
    }
    page.setAttribute("data-openmos-root", currentRoot);
    var titleEl = document.querySelector(".topbar-title");
    pageCache[currentRoot] = {
      pageEl: page,
      title: document.title,
      topbarTitle: titleEl ? titleEl.textContent : "",
      scrollY: page.scrollTop || 0,
      at: Date.now(),
    };
  }

  function applyRouteChrome(root, entry) {
    var canonicalTitle = root === "/settings"
      ? (document.documentElement.getAttribute("data-settings-scope") === "system" ? "系统设置" : "个人设置")
      : ROUTE_TITLES[root];
    if (canonicalTitle) document.title = canonicalTitle + " · OpenMos";
    else if (entry && entry.title) document.title = entry.title;
    var titleEl = document.querySelector(".topbar-title");
    if (titleEl && canonicalTitle) titleEl.textContent = canonicalTitle;
    else if (titleEl && entry && entry.topbarTitle) titleEl.textContent = entry.topbarTitle;
    if (window.openmosUpdateNav) window.openmosUpdateNav();
    // 侧栏页跟随路由：Agents 页展示固定 Agents，其余页展示导航
    setSidebarPage(root === "/agents" ? "agents" : "overview");
    placePrimaryTabs();
  }

  function swapPage(entry) {
    var main = document.querySelector(".main");
    var old = document.getElementById("page");
    if (!main || !old) return false;
    stashCurrentPage();
    main.replaceChild(entry.pageEl, old);
    return true;
  }

  function runPageScripts(srcs) {
    return srcs.reduce(function (chain, src) {
      return chain.then(function () {
        return new Promise(function (resolve) {
          var script = document.createElement("script");
          script.src = src;
          script.onload = function () { resolve(); };
          script.onerror = function () { resolve(); };
          document.body.append(script);
        });
      });
    }, Promise.resolve());
  }

  // 无刷新换页进设置页时，换入的静态 HTML 两套标签都在；必须在
  // swapPage 之前把 scope/分区写到 <html>，CSS 首帧才只显示正确
  // 一套，否则要等 settings.js 跑完才过滤、中间闪个人设置。
  // 口径与 settings.html 首帧脚本、settings.js 的路由表一致。
  var SETTINGS_ROUTE_ATTRS = {
    "/settings/personal/account": ["personal", "account-panel"],
    "/settings/personal/sessions": ["personal", "sessions-panel"],
    "/settings/system/features": ["system", "features-panel"],
    "/settings/system/sources": ["system", "sources-panel"],
    "/settings/system/storage": ["system", "storage-panel"],
    "/settings/system/backup": ["system", "backup-panel"],
    "/settings/system/info": ["system", "system-panel"],
    "/settings/system/ai": ["system", "ai-panel"]
  };
  function settingsAttrsFor(url) {
    var route = SETTINGS_ROUTE_ATTRS[canonicalPath(url.pathname)];
    if (route) return route;
    var q = url.searchParams.get("scope");
    return q === "system" ? ["system", "features-panel"] : ["personal", "account-panel"];
  }
  function applySettingsAttrs(url) {
    var attrs = settingsAttrsFor(url);
    document.documentElement.setAttribute("data-settings-scope", attrs[0]);
    document.documentElement.setAttribute("data-settings-panel", attrs[1]);
    return attrs;
  }

  // 首屏已在顶栏排好版的控件也走同一套页面锚点和缓存生命周期。
  function adoptInitialHead(doc, page) {
    var head = page.querySelector(".page-head");
    if (!head) return;
    doc.querySelectorAll(".topbar [data-initial-head]").forEach(function (node) {
      node.removeAttribute("data-initial-head");
      head.append(node);
    });
  }

  function fetchPage(url) {
    return fetch(url.pathname + url.search, {
      headers: { accept: "text/html" },
      cache: "default",
      credentials: "same-origin",
    }).then(function (response) {
      if (!response.ok) throw new Error("page fetch failed");
      return response.text();
    }).then(function (html) {
      var doc = new DOMParser().parseFromString(html, "text/html");
      var fetchedPage = doc.getElementById("page");
      if (!fetchedPage) throw new Error("page markup missing");
      adoptInitialHead(doc, fetchedPage);
      var pageEl = document.createElement("div");
      pageEl.className = fetchedPage.className || "page";
      pageEl.id = "page";
      pageEl.setAttribute("data-openmos-root", routeRoot(url.pathname) || "");
      pageEl.innerHTML = fetchedPage.innerHTML;
      var titleEl = doc.querySelector(".topbar-title");
      // 设置页静态标题含个人/系统两个 span，textContent 会拼成一串；
      // 按目标 scope 给正确标题，applyRouteChrome 回写时不闪错标题。
      var settingsTitle = "";
      if (routeRoot(url.pathname) === "/settings") {
        settingsTitle = settingsAttrsFor(url)[0] === "system" ? "系统设置" : "个人设置";
      }
      var scripts = [];
      doc.querySelectorAll("script[src]").forEach(function (node) {
        var src = node.getAttribute("src") || "";
        if (src && !SHARED_SCRIPTS[src.split("?")[0]]) scripts.push(src);
      });
      return {
        pageEl: pageEl,
        title: settingsTitle ? settingsTitle + " · OpenMos" : doc.title || "",
        topbarTitle: settingsTitle || (titleEl ? titleEl.textContent : ""),
        scrollY: 0,
        at: Date.now(),
        scripts: scripts,
      };
    });
  }

  function afterNavigate(url, root, entry, cached) {
    var shown = document.getElementById("page");
    if (shown && shown.getAttribute("data-openmos-root") && shown.getAttribute("data-openmos-root") !== root) {
      location.assign(url.href);
      return;
    }
    applyRouteChrome(root, entry);
    var scroller = document.getElementById("page");
    if (url.hash) {
      var target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
      if (target) target.scrollIntoView();
      else if (scroller) scroller.scrollTop = entry.scrollY || 0;
    } else if (scroller) {
      scroller.scrollTop = cached ? entry.scrollY || 0 : 0;
    }
    // 同页子路径（页签/分区）靠页面自己的 popstate 处理选页签。
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.dispatchEvent(new CustomEvent("openmos:page-show", {
      detail: { path: url.pathname, root: root, cached: cached },
    }));
    checkBuild();
  }

  function navigateTo(target, push) {
    var url;
    try {
      url = new URL(target, location.href);
    } catch (error) {
      location.assign(target);
      return;
    }
    var root = routeRoot(url.pathname);
    if (!root) { location.assign(url.href); return; }
    if (navigating) { pendingNav = { target: url.href, push: push }; return; }
    closeSidebar();
    closeAccountMenu(false);
    if (root === currentRoot) {
      // 同页子路径切换：只改 URL，页面自己按 popstate 选页签/分区。
      if (push !== false) history.pushState(null, "", url.pathname + url.search + url.hash);
      window.dispatchEvent(new PopStateEvent("popstate"));
      if (url.hash) {
        var node = document.getElementById(decodeURIComponent(url.hash.slice(1)));
        if (node) node.scrollIntoView();
      }
      return;
    }
    navigating = true;
    var cached = pageCache[root];
    var fresh = cached && Date.now() - cached.at < PAGE_CACHE_TTL_MS;
    var done = function (entry, wasCached) {
      navigating = false;
      if (pendingNav) { var next = pendingNav; pendingNav = null; setTimeout(function () { navigateTo(next.target, next.push); }, 0); }
      currentRoot = root;
      if (wasCached && push !== false) history.pushState(null, "", url.pathname + url.search + url.hash);
      afterNavigate(url, root, entry, wasCached);
    };
    if (root === "/settings") applySettingsAttrs(url);
    if (fresh && cached.pageEl.getAttribute("data-openmos-root") !== root) fresh = false;
    if (fresh && swapPage(cached)) {
      done(cached, true);
      return;
    }
    fetchPage(url).then(function (entry) {
      if (root === "/settings") applySettingsAttrs(url);
      if (!swapPage(entry)) throw new Error("swap failed");
      pageCache[root] = entry;
      // 先落 URL 再跑页面脚本：脚本按 location 选页签/分区，顺序反了
      // 会把当前历史条目改写成目标页的默认路径。
      if (push !== false) history.pushState(null, "", url.pathname + url.search + url.hash);
      applyRouteChrome(root, entry);
      return runPageScripts(entry.scripts || []).then(function () {
        entry.at = Date.now();
        done(entry, false);
      });
    }).catch(function () {
      navigating = false;
      location.assign(url.href);
    });
  }

  function bindRouter() {
    var root = routeRoot(location.pathname);
    if (!root) return;
    currentRoot = root;
    var page = document.getElementById("page");
    if (page) {
      adoptInitialHead(document, page);
      page.setAttribute("data-openmos-root", root);
      var titleEl = document.querySelector(".topbar-title");
      pageCache[root] = {
        pageEl: page,
        title: document.title,
        topbarTitle: titleEl ? titleEl.textContent : "",
        scrollY: 0,
        at: Date.now(),
      };
    }
    document.addEventListener("click", function (event) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      var target = event.target;
      if (!(target instanceof Element)) return;
      var link = target.closest("a[href]");
      if (!link || link.hasAttribute("download")) return;
      if (link.target && link.target !== "_self") return;
      var url;
      try {
        url = new URL(link.href, location.href);
      } catch (error) {
        return;
      }
      if (url.origin !== location.origin) return;
      if (!routeRoot(url.pathname)) return;
      // 同页锚点交给浏览器默认行为。
      if (url.pathname === location.pathname && url.search === location.search && url.hash) return;
      event.preventDefault();
      navigateTo(url.href);
    });
    window.addEventListener("popstate", function () {
      var nextRoot = routeRoot(location.pathname);
      if (!nextRoot || nextRoot === currentRoot) return;
      navigateTo(location.href, false);
    });
  }

  // 一级标签留在各页脚本里，点击却绑在 #page 上。挪到顶栏后要把同一次点击
  // 送回原处，页面自己的处理才会跑到。对话框和二级标签不挪。
  function isPrimaryTabs(node) {
    if (!node || !node.classList || !node.classList.contains("page-tabs")) return false;
    if (node.classList.contains("guide-subtabs") || node.classList.contains("auth-tabs") || node.classList.contains("manage-tabs")) return false;
    var page = document.getElementById("page");
    if (!page || !page.contains(node)) return false;
    if (node.closest(".settings-body, .settings-section, dialog, .modal, .inline-panel")) return false;
    if (node.id === "settings-tabs") return true;
    var parent = node.parentElement;
    if (!parent) return false;
    if (parent.classList.contains("page-head")) return true;
    if (parent === page) return true;
    return false;
  }

  // 主面板外上方条（Roye 2026-12-27 参考腾讯网盘）：搜索左、
  // 切换条与 AI 助手右，全部在主面板外面；标题与功能按钮留面板内。
  function topStrip() {
    var main = document.querySelector(".main");
    var topbar = document.querySelector(".topbar");
    if (!main || !topbar) return null;
    var strip = document.querySelector("[data-top-strip]");
    if (!strip) {
      strip = document.createElement("div");
      strip.className = "top-strip";
      strip.setAttribute("data-top-strip", "");
    }
    if (strip.parentElement !== main || strip.nextElementSibling !== topbar) {
      main.insertBefore(strip, topbar);
    }
    return strip;
  }

  function tabSlot() {
    var topbar = document.querySelector(".topbar");
    var strip = topStrip();
    if (!topbar || !strip) return null;
    var slot = document.querySelector("[data-topbar-tabs]");
    if (!slot) {
      slot = document.createElement("div");
      slot.className = "topbar-tabs";
      slot.setAttribute("data-topbar-tabs", "");
    }
    if (slot.parentElement !== strip) strip.append(slot);
    var actions = document.querySelector("[data-topbar-actions]");
    if (!actions) {
      actions = document.createElement("div");
      actions.className = "topbar-actions";
      actions.setAttribute("data-topbar-actions", "");
    }
    if (actions.parentElement !== topbar) topbar.append(actions);
    return slot;
  }

  function actionSlot() {
    tabSlot();
    return document.querySelector("[data-topbar-actions]");
  }

  // 搜索在主面板外上方条左边（Roye 2026-12-27）：各页 .page-head-search
  // 由 shell 统一挪到上方条，PC 常显胶囊搜索条，移动只露放大镜点击展开，
  // 失焦且为空或按 Esc 收起。输入委托绑在 #page 上，桥接同功能按钮：
  // 临时挪回原处重发 input 再挪回，恢复焦点与光标。
  function searchSlot() {
    var strip = topStrip();
    if (!strip) return null;
    var slot = document.querySelector("[data-title-search]");
    if (!slot) {
      slot = document.createElement("div");
      slot.className = "title-search";
      slot.setAttribute("data-title-search", "");
      slot.hidden = true;
      slot.innerHTML =
        '<button type="button" class="title-search-btn" aria-label="搜索" title="搜索">' +
        '<svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-search"></use></svg></button>' +
        '<span class="title-search-box"></span>';
    }
    bindSearchSlot(slot);
    if (slot.parentElement !== strip || strip.firstElementChild !== slot) strip.prepend(slot);
    return slot;
  }
  function bindSearchSlot(slot) {
    if (slot.dataset.searchBound) return;
    slot.dataset.searchBound = "1";
    if (!slot.querySelector(".title-search-btn")) {
      slot.innerHTML =
        '<button type="button" class="title-search-btn" aria-label="搜索" title="搜索">' +
        '<svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-search"></use></svg></button>' +
        '<span class="title-search-box"></span>';
    }
    slot.querySelector(".title-search-btn").addEventListener("click", function () {
        var input = slot.querySelector(".page-head-search");
        // PC 搜索条常显，点放大镜只聚焦不收起；移动端图标展开/收起。
        if (window.matchMedia("(min-width: 640px)").matches) {
          slot.classList.add("is-open");
          if (input) input.focus();
          return;
        }
        var open = slot.classList.toggle("is-open");
        if (open && input) input.focus();
        else if (input) input.blur();
      });
      slot.addEventListener("focusout", function (event) {
        var input = slot.querySelector(".page-head-search");
        if (input && !input.value && !slot.contains(event.relatedTarget)) {
          slot.classList.remove("is-open");
        }
      });
      slot.addEventListener("keydown", function (event) {
        if (event.key !== "Escape") return;
        var input = slot.querySelector(".page-head-search");
        if (input && input.value) {
          input.value = "";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
        slot.classList.remove("is-open");
        if (input) input.blur();
      });
  }

  function placeTitleSearch(page) {
    var slot = searchSlot();
    if (!slot || !page) return;
    var box = slot.querySelector(".title-search-box");
    Array.prototype.forEach.call(box.querySelectorAll(".page-head-search"), function (node) {
      var anchor = node.__openmosAnchor;
      if (!anchor) node.remove();
      else if (!anchor.isConnected) restorePrimaryTabs(node);
    });
    var input = page.querySelector(".page-head-search:not(dialog .page-head-search)");
    if (input && !box.contains(input)) hoistTabs(input, box);
    var current = box.querySelector(".page-head-search");
    var show = !!(current && !current.hidden);
    slot.hidden = !show;
    var stripEl = document.querySelector("[data-top-strip]"); if (stripEl) stripEl.classList.toggle("has-title-search", show);
    if (!show) slot.classList.remove("is-open");
    else if (current.value) slot.classList.add("is-open");
  }

  function collapseHead(tabs) {
    var anchor = tabs && tabs.__openmosAnchor;
    var head = anchor && anchor.parentElement;
    if (!head || !head.classList || !head.classList.contains("page-head")) return;
    var visible = false;
    for (var i = 0; i < head.children.length; i++) {
      if (!head.children[i].hidden) {
        visible = true;
        break;
      }
    }
    head.classList.toggle("is-collapsed", !visible);
  }

  function syncTabPresence() {
    var main = document.querySelector(".main");
    var slot = document.querySelector("[data-topbar-tabs]");
    if (!main) return;
    main.classList.toggle("has-page-tabs", !!(slot && slot.querySelector(".page-tabs")));
  }

  var TAB_LABELS = {
    全部: "grid", 产物: "box", 附件: "clip", 备份: "archive", 收集: "inbox", 分享: "share",
    总览: "overview", 概览: "overview", 调用: "calls", 日志: "log", 日历: "calendar", 待办: "tasks", 数据源: "storage",
    用量: "chart", 渠道: "gateway", CLI: "terminal", 服务器: "monitor", 云主机: "cloud", 边缘计算: "bolt", 代理: "gateway",
    MCP: "mcp", Skills: "puzzle", API: "code", 记忆: "memory", Soul: "soul",
    保险库: "lock", 验证码: "clock", 密码管理器: "key", 账号: "user", 会话: "monitor",
    功能: "sliders", 仓库: "branch", "AI 功能": "bot", 状态: "pulse",
    Workers: "cloudflare", Vercel: "vercel", InstaBox: "instabox", "更多厂商（即将支持）": "more",
    "GitHub 仓库": "brand-github", "WebDAV 网盘": "cloud", 密码: "lock", 密钥: "key",
    权限: "shield", 记录: "log", 分组: "folder", 高级: "settings", 快照: "camera", 设置: "settings",
    图标库: "grid", 上传图片: "upload", 图片链接: "link", 关闭: "power", 全天: "sun", 时段: "clock",
    服务商: "cloud", 条目: "list", 授权: "shield", 审计: "log"
  };
  var TAB_ICONS = [
    [/服务器|云主机|主机/, "icon-monitor"], [/边缘/, "icon-plug"], [/代理|渠道|网关/, "icon-gateway"],
    [/记忆/, "icon-memory"], [/Soul/i, "icon-soul"], [/Skills/i, "icon-puzzle"],
    [/MCP|API/, "icon-plug"], [/日历|倒数/, "icon-calendar"], [/待办|任务/, "icon-tasks"],
    [/验证码|密码|保险|密钥/, "icon-lock"], [/用量|调用|概览|总览/, "icon-overview"],
    [/CLI|会话|记录|日志/, "icon-monitor"], [/数据源|仓库|备份|存储|文件/, "icon-storage"],
    [/AI/, "icon-bot"], [/账号|Agents/i, "icon-bot"], [/通知/, "icon-bell"],
    [/功能|设置|高级|权限|分组/, "icon-settings"], [/状态/, "icon-monitor"]
  ];
  function decorateTabs(tabs) {
    tabs.querySelectorAll(".page-tab, .guide-tab").forEach(function (tab) {
      if (tab.dataset.tabDecorated) return;
      var label = tab.textContent.trim();
      if (!label) return;
      tab.dataset.tabDecorated = "1";
      tab.setAttribute("aria-label", label);
      tab.title = label;
      var name = TAB_LABELS[label];
      var iconId = name && name.startsWith("brand-") ? name : name ? "icon-" + name : "";
      for (var i = 0; !iconId && i < TAB_ICONS.length; i++) if (TAB_ICONS[i][0].test(label)) { iconId = TAB_ICONS[i][1]; break; }
      if (!iconId) return;
      var span = document.createElement("span");
      span.className = "page-tab-label";
      span.textContent = label;
      tab.replaceChildren(svgIcon(iconId), span);
    });
  }

  function hoistTabs(tabs, slot) {
    decorateTabs(tabs);
    slot = slot || tabSlot();
    if (!slot) return;
    if (tabs.parentElement === slot) {
      collapseHead(tabs);
      return;
    }
    var anchor = tabs.__openmosAnchor;
    if (!anchor || !anchor.isConnected) {
      anchor = document.createComment("primary-tabs");
      tabs.__openmosAnchor = anchor;
      if (tabs.parentNode) tabs.parentNode.insertBefore(anchor, tabs);
    }
    slot.appendChild(tabs);
    collapseHead(tabs);
  }

  function restorePrimaryTabs(tabs) {
    var anchor = tabs.__openmosAnchor;
    if (!anchor || !anchor.parentNode) return false;
    var head = anchor.parentElement;
    if (head && head.classList) head.classList.remove("is-collapsed");
    anchor.parentNode.insertBefore(tabs, anchor);
    return true;
  }

  var PAGE_SUBTITLES = {
    "/": "运行概况",
    "/agents": "设备与权限",
    "/machines": "主机与服务商",
    "/memory-soul": "上下文与人格",
    "/mcp-skills": "工具与能力",
    "/agenda": "日历与任务",
    "/vault": "凭据与验证",
    "/gateway": "模型与用量",
    "/storage": "文件与备份",
  };

  function updatePageHeading(slot) {
    var title = document.querySelector(".topbar-title");
    if (!title) return;
    var heading = title.closest(".topbar-heading");
    if (!heading) {
      heading = document.createElement("div");
      heading.className = "topbar-heading";
      var line = document.createElement("div");
      line.className = "topbar-heading-line";
      var trail = document.createElement("nav");
      trail.className = "page-breadcrumb";
      trail.setAttribute("aria-label", "当前位置");
      var subtitle = document.createElement("p");
      subtitle.className = "page-subtitle";
      title.before(heading);
      line.append(title, subtitle);
      heading.append(trail, line);
    }
    var path = canonicalPath(location.pathname);
    var root = routeRoot(path);
    var parentPath = path === "/vault/password-managers" ? "/vault" : root;
    var parent = (window.OPENMOS_MODULES || []).find(function (item) { return item.href === parentPath; });
    var selected = slot.querySelector('.page-tab[aria-selected="true"]:not([hidden])');
    if (selected && slot.__openmosSelectedTab !== selected) {
      var track = selected.parentElement;
      if (track && track.scrollWidth > track.clientWidth) {
        var itemBounds = selected.getBoundingClientRect();
        var trackBounds = track.getBoundingClientRect();
        if (itemBounds.right > trackBounds.right) track.scrollLeft += itemBounds.right - trackBounds.right + 3;
        else if (itemBounds.left < trackBounds.left) track.scrollLeft += itemBounds.left - trackBounds.left - 3;
      }
    }
    slot.__openmosSelectedTab = selected;
    var current = path === "/vault/password-managers" ? "密码管理器" : selected && selected.textContent.trim();
    var breadcrumb = heading.querySelector(".page-breadcrumb");
    var show = !!(parent && path !== parentPath && current);
    var parentTitle = root === "/settings"
      ? (document.documentElement.getAttribute("data-settings-scope") === "system" ? "系统设置" : "个人设置")
      : parent && parent.title;
    var signature = show ? [parent.icon, parentTitle, current].join("/") : "";
    breadcrumb.hidden = !show;
    if (show && breadcrumb.dataset.route !== signature) {
      var ancestor = document.createElement("span");
      ancestor.textContent = parentTitle;
      var separator = document.createElement("span");
      separator.setAttribute("aria-hidden", "true");
      separator.textContent = "›";
      var leaf = document.createElement("span");
      leaf.setAttribute("aria-current", "page");
      leaf.textContent = current;
      breadcrumb.replaceChildren(svgIcon(parent.icon), ancestor, separator, leaf);
      breadcrumb.dataset.route = signature;
    }
    var caption = heading.querySelector(".page-subtitle");
    var text = !show && root === path ? PAGE_SUBTITLES[root] || "" : "";
    if (caption.textContent !== text) caption.textContent = text;
    caption.hidden = !text;
  }

  function placePrimaryTabs() {
    // stash 与 swap 同步完成，等待脚本期间只提升当前节点内的控件。
    var slot = tabSlot();
    var page = document.getElementById("page");
    if (!slot || !page) return;
    Array.prototype.forEach.call(slot.querySelectorAll(".page-tabs"), function (tabs) {
      var anchor = tabs.__openmosAnchor;
      if (!anchor) tabs.remove();
      else if (!anchor.isConnected) restorePrimaryTabs(tabs);
    });
    var actions = actionSlot();
    if (actions) {
      Array.prototype.forEach.call(actions.querySelectorAll(".page-head-actions"), function (node) {
        var anchor = node.__openmosAnchor;
        if (!anchor) node.remove();
        else if (!anchor.isConnected) restorePrimaryTabs(node);
      });
    }
    var nodes = page.querySelectorAll(".page-tabs");
    for (var i = 0; i < nodes.length; i++) {
      if (!isPrimaryTabs(nodes[i])) continue;
      hoistTabs(nodes[i]);
      break;
    }
    // 功能按钮组：page-head 直属的 .page-head-actions 全部挪到切换条左边
    // （MCP 页三组按页签 hidden 切换，hidden 原样保留）。
    if (actions) {
      Array.prototype.forEach.call(page.querySelectorAll(".page-head > .page-head-actions"), function (node) {
        hoistTabs(node, actions);
      });
    }
    placeTitleSearch(page);
    syncTabPresence();
    updatePageHeading(slot);
  }

  function bindPrimaryTabs() {
    // Secondary tabs can be mounted outside main, including in dialogs.
    function scanTabs(root) {
      if (root.nodeType !== 1) return;
      var tabs = root.closest(".page-tabs");
      if (tabs) decorateTabs(tabs);
      root.querySelectorAll(".page-tabs").forEach(decorateTabs);
    }
    scanTabs(document.body);
    new MutationObserver(function (records) {
      records.forEach(function (record) { record.addedNodes.forEach(scanTabs); });
    }).observe(document.body, { childList: true, subtree: true });
    var main = document.querySelector(".main");
    if (main && window.MutationObserver) {
      var observer = new MutationObserver(function () {
        placePrimaryTabs();
      });
      observer.observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-selected"] });
    }
    placePrimaryTabs();
    document.addEventListener("input", function (event) {
      if (event.__openmosSearchBridge) return;
      var target = event.target;
      if (!(target instanceof Element) || !target.classList.contains("page-head-search")) return;
      if (!target.closest("[data-title-search]")) return;
      var start = target.selectionStart;
      var end = target.selectionEnd;
      if (!restorePrimaryTabs(target)) return;
      var bridged = new Event("input", { bubbles: true });
      bridged.__openmosSearchBridge = true;
      try {
        target.dispatchEvent(bridged);
      } finally {
        placePrimaryTabs();
        var slot = document.querySelector("[data-title-search]");
        if (slot) slot.classList.add("is-open");
        target.focus();
        try { target.setSelectionRange(start, end); } catch (e) { /* search inputs may reject */ }
      }
    }, true);
    document.addEventListener("click", function (event) {
      if (event.__openmosTabBridge) return;
      var target = event.target;
      if (!(target instanceof Element)) return;
      var tab = target.closest(".page-tab");
      var tabs = tab ? tab.closest(".page-tabs") : null;
      if (!tabs || !tabs.closest("[data-topbar-tabs]")) {
        // 功能按钮同理：委托绑在 #page 上，挪回原处重发点击再挪回顶栏。
        var btn = target.closest("button, a");
        tabs = btn ? btn.closest(".page-head-actions") : null;
        if (!tabs || !tabs.closest("[data-topbar-actions]")) return;
        tab = btn;
      }
      if (!restorePrimaryTabs(tabs)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      var bridged = new MouseEvent("click", { bubbles: true, cancelable: true, view: window });
      bridged.__openmosTabBridge = true;
      try {
        tab.dispatchEvent(bridged);
      } finally {
        placePrimaryTabs();
      }
    }, true);
  }

  var accountMenu = null;

  function closeAccountMenu(restoreFocus) {
    if (!accountMenu) return false;
    var state = accountMenu;
    accountMenu = null;
    document.removeEventListener("mousedown", state.onDocDown, true);
    document.removeEventListener("keydown", state.onKey, true);
    window.removeEventListener("resize", state.onPlace);
    document.removeEventListener("scroll", state.onClose, true);
    if (state.anchor) {
      state.anchor.setAttribute("aria-expanded", "false");
      if (restoreFocus && state.anchor.focus) state.anchor.focus();
    }
    if (state.el) state.el.remove();
    return true;
  }

  function placeAccountMenu() {
    if (!accountMenu) return;
    var menu = accountMenu.el;
    var rect = accountMenu.anchor.getBoundingClientRect();
    var anchorAvatar = accountMenu.anchor.querySelector(".account-avatar");
    var avatarRect = anchorAvatar ? anchorAvatar.getBoundingClientRect() : rect;
    menu.style.maxHeight = "";
    menu.style.overflow = "";
    var height = menu.offsetHeight;
    var gap = 6;
    var spaceAbove = rect.top - gap;
    var spaceBelow = window.innerHeight - rect.bottom - gap;
    var top;
    // 侧栏账号在底部，列表优先向上展开。
    if (height <= spaceAbove || spaceAbove >= spaceBelow) {
      if (height > spaceAbove) {
        menu.style.maxHeight = Math.max(160, spaceAbove) + "px";
        menu.style.overflow = "hidden";
        height = menu.offsetHeight;
      }
      top = Math.max(8, rect.top - height - gap);
    } else {
      top = rect.bottom + gap;
    }
    var width = menu.offsetWidth;
    var left = avatarRect.left - 12;
    if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
    if (left < 0) left = 0;
    menu.style.left = Math.round(left) + "px";
    menu.style.top = Math.round(top) + "px";
  }

  function checkIcon() {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon account-menu-check");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", "M4 12.5l5 5L20 6.5");
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.5");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
    return svg;
  }

  // 菜单图标只引用 icons.svg 里已有的 symbol，不另画路径。
  // 精灵没有人形符号：个人设置用改资料的 icon-edit，系统设置用设置页同款 icon-settings。

  function menuLead(iconId, label) {
    var lead = document.createElement("span");
    lead.className = "account-menu-lead";
    var icon = svgIcon(iconId);
    icon.classList.add("account-menu-glyph");
    var text = document.createElement("span");
    text.className = "account-menu-text";
    text.textContent = label;
    lead.append(icon, text);
    return lead;
  }

  function menuSeparator() {
    var sep = document.createElement("div");
    sep.className = "account-menu-sep";
    sep.setAttribute("role", "separator");
    return sep;
  }

  function accountAccessibleLabel(name) {
    var text = String(name || "").trim() || "管理员";
    return text + "，个人信息";
  }

  function applyAccountLabel(button, name) {
    if (!button) return;
    var label = accountAccessibleLabel(name);
    button.title = label;
    button.setAttribute("aria-label", label);
  }

  function openAccountMenu(anchor) {
    if (accountMenu && accountMenu.anchor === anchor) {
      closeAccountMenu(false);
      return;
    }
    closeAccountMenu(false);
    var menu = document.createElement("div");
    menu.className = "account-menu";
    menu.setAttribute("role", "menu");
    menu.setAttribute("aria-label", "账号菜单");
    menu.tabIndex = -1;
    var body = document.createElement("div");
    body.className = "account-menu-body";
    var personal = document.createElement("a");
    personal.className = "account-menu-item";
    personal.href = "/settings/personal/account";
    personal.setAttribute("role", "menuitem");
    personal.append(menuLead("icon-edit", "个人设置"));
    var system = document.createElement("a");
    system.className = "account-menu-item";
    system.href = "/settings/system/features";
    system.setAttribute("role", "menuitem");
    system.append(menuLead("icon-settings", "系统设置"));
    var settingsGroup = document.createElement("div");
    settingsGroup.className = "account-menu-group";
    settingsGroup.setAttribute("role", "group");
    settingsGroup.setAttribute("aria-label", "设置");
    settingsGroup.append(personal, system);
    var logout = document.createElement("button");
    logout.type = "button";
    logout.className = "account-menu-item danger";
    logout.setAttribute("role", "menuitem");
    logout.append(menuLead("icon-log-out", "退出登录"));
    logout.addEventListener("click", function () {
      if (logout.disabled) return;
      logout.disabled = true;
      var common = window.HiveCommon;
      if (!common || typeof common.logout !== "function") {
        location.assign("/login");
        return;
      }
      common.logout().catch(function () {
        logout.disabled = false;
        var text = logout.querySelector(".account-menu-text");
        if (text) text.textContent = "退出失败，请重试";
      });
    });
    // 外观收进头像菜单：横条选择条（浅色 / 深色 / 跟随系统）
    var themeGroup = document.createElement("div");
    themeGroup.className = "account-menu-group";
    themeGroup.setAttribute("role", "group");
    themeGroup.setAttribute("aria-label", "外观");
    var themeLabel = document.createElement("div");
    themeLabel.className = "account-menu-label";
    themeLabel.textContent = "外观";
    var themeBar = document.createElement("div");
    themeBar.className = "segmented account-menu-theme";
    themeBar.setAttribute("role", "group");
    themeBar.setAttribute("aria-label", "外观");
    THEME_ORDER.forEach(function (value) {
      var option = document.createElement("button");
      option.type = "button";
      option.className = "segment";
      option.setAttribute("data-theme-choice", value);
      option.setAttribute("aria-pressed", "false");
      option.setAttribute("aria-label", THEME_LABELS[value]);
      option.title = THEME_LABELS[value];
      option.append(svgIcon(THEME_ICONS[value]));
      themeBar.append(option);
    });
    themeGroup.append(themeLabel, themeBar);
    var exitGroup = document.createElement("div");
    exitGroup.className = "account-menu-group";
    exitGroup.setAttribute("role", "group");
    exitGroup.setAttribute("aria-label", "退出");
    exitGroup.append(logout);
    body.append(settingsGroup, menuSeparator(), themeGroup, menuSeparator(), exitGroup);
    menu.append(body);
    document.body.append(menu);
    anchor.setAttribute("aria-expanded", "true");
    var state = { el: menu, anchor: anchor };
    state.onClose = function () { closeAccountMenu(false); };
    state.onPlace = function () { placeAccountMenu(); };
    state.onDocDown = function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      if (menu.contains(target) || anchor.contains(target)) return;
      closeAccountMenu(false);
    };
    state.onKey = function (event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      closeAccountMenu(true);
    };
    accountMenu = state;
    document.addEventListener("mousedown", state.onDocDown, true);
    document.addEventListener("keydown", state.onKey, true);
    window.addEventListener("resize", state.onPlace);
    document.addEventListener("scroll", state.onClose, true);
    applyTheme(document.documentElement.getAttribute("data-theme") || "light", false);
    placeAccountMenu();
    if (menu.focus) menu.focus({ preventScroll: true });
  }

  function bindAccountMenu() {
    document.querySelectorAll(".account-logout").forEach(function (node) { node.remove(); });
    var anchor = document.querySelector(".account-btn");
    if (!anchor || anchor.dataset.menuBound === "1") return;
    anchor.dataset.menuBound = "1";
    if (anchor.tagName !== "BUTTON") {
      var button = document.createElement("button");
      button.type = "button";
      button.className = anchor.className;
      button.innerHTML = anchor.innerHTML;
      button.dataset.menuBound = "1";
      anchor.replaceWith(button);
      anchor = button;
    }
    anchor.setAttribute("aria-haspopup", "menu");
    anchor.setAttribute("aria-expanded", "false");
    var seedName = document.querySelector(".account-name");
    applyAccountLabel(anchor, seedName && seedName.textContent);
    anchor.addEventListener("click", function (event) {
      event.preventDefault();
      openAccountMenu(anchor);
    });
  }

  function initialOf(name) {
    var value = String(name || "").trim();
    if (!value) return "管";
    return Array.from(value)[0].toUpperCase();
  }

  function showLoggedIn(username, me) {
    var nameEl = document.querySelector(".account-name");
    var avatar = document.querySelector(".sidebar-footer .account-avatar");
    var accountBtn = document.querySelector(".account-btn");
    if (nameEl) nameEl.textContent = username;
    if (avatar) {
      var common = window.HiveCommon;
      if (me && common && typeof common.paintAccountAvatar === "function") {
        common.paintAccountAvatar(avatar, me);
      } else {
        avatar.textContent = initialOf(username);
      }
    }
    applyAccountLabel(accountBtn, username);
    document.querySelectorAll(".account-logout").forEach(function (node) { node.remove(); });
  }

  function paintAccount() {
    var common = window.HiveCommon;
    if (!common) return;
    if (typeof common.currentMe === "function") {
      common.currentMe().then(function (me) {
        if (!me || typeof me.username !== "string" || !me.username) return;
        showLoggedIn(me.username, me);
      });
      return;
    }
    if (typeof common.currentUser !== "function") return;
    common.currentUser().then(function (username) {
      if (!username) return;
      showLoggedIn(username, null);
    });
  }

  window.addEventListener("openmos:sidebar-refresh", function () {
    loadSidebarAgents();
    loadWidgets();
  });
  var chromeDone = !!window.__OPENMOS_SIDEBAR_BOOT__ &&
    !!document.querySelector(".sidebar-collapse[data-bound=\"1\"]");
  if (!chromeDone) {
    markAccount();
    injectCollapseButton();
    applySidebarState(readCollapsed(), false);
  }
  renderAgents();
  loadSidebarAgents();
  bindSidebarSwitch();
  bindWidgets();
  loadWidgets();
  loadStorageUsage();
  bindRouter();
  bindDrawer();
  bindNotifyBadge();
  bindTheme();
  bindAccountMenu();
  bindPrimaryTabs();
  paintAccount();
})();

// AI 助手：顶栏右上角页面组件，脚本自带防重复。
(function () {
  var script = document.createElement("script");
  var meta=document.querySelector('meta[name="openmos-build"]'); script.src = "/ai-assistant.js" + (meta&&meta.content?"?v="+encodeURIComponent(meta.content):"");
  document.body.appendChild(script);
})();
