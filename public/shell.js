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

  function renderNav() {
    var nav = document.querySelector(".sidebar-nav");
    if (!nav) return;
    var active = canonicalPath(location.pathname);
    var items = window.OPENMOS_MODULES || [];
    nav.replaceChildren();
    items.forEach(function (item) {
      if (item.nav === false) return;
      var icon = /^icon-[a-z0-9-]+$/.test(item.icon || "") ? item.icon : "icon-layout";
      var link = document.createElement("a");
      link.href = item.href;
      link.setAttribute("data-nav-key", item.key || "");
      link.title = item.title;
      if (canonicalPath(item.href) === active) {
        link.classList.add("active");
        link.setAttribute("aria-current", "page");
      }
      var label = document.createElement("span");
      label.className = "nav-label";
      label.textContent = item.title;
      link.append(svgIcon(icon), label);
      nav.append(link);
    });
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
            loadAllAgents();
          },
        });
      }
    });
    item.append(link);
    if (pinned) {
      var unpin = document.createElement("button");
      unpin.type = "button";
      unpin.className = "device-unpin";
      unpin.title = "取消固定";
      unpin.setAttribute("aria-label", "取消固定 " + agent.name);
      unpin.append(svgIcon("icon-pin"));
      unpin.addEventListener("click", function () {
        unpin.disabled = true;
        fetch("/api/agents/" + encodeURIComponent(agent.id), {
          method: "PATCH",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ pinned: false }),
        })
          .then(function (response) {
            if (!response.ok) throw new Error("unpin failed");
            loadSidebarAgents();
            loadAllAgents();
          })
          .catch(function () {
            unpin.disabled = false;
          });
      });
      item.append(unpin);
    }
    return item;
  }

  function renderAgents() {
    var box = document.getElementById("sidebar-agents");
    if (!box) return;
    var section = box.closest(".sidebar-devices");
    if (section) section.hidden = sidebarAgents.length === 0;
    box.replaceChildren();
    sidebarAgents.forEach(function (agent) {
      box.append(agentRow(agent));
    });
  }

  // 第二页：全部 Agents，与第一页底部同一套行样式。
  var allAgents = [];
  function renderAllAgents() {
    var box = document.getElementById("sidebar-all-agents");
    if (!box) return;
    box.replaceChildren();
    if (!allAgents.length) {
      var empty = document.createElement("p");
      empty.className = "sidebar-empty";
      empty.textContent = "还没有 Agent";
      box.append(empty);
      return;
    }
    allAgents.forEach(function (agent) {
      box.append(agentRow(agent));
    });
  }

  function loadAllAgents() {
    if (!document.getElementById("sidebar-all-agents")) return;
    fetch("/api/agents", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(function (response) {
        return response.ok ? response.json() : null;
      })
      .then(function (data) {
        if (!data || data.ok !== true || !Array.isArray(data.agents)) return;
        allAgents = data.agents;
        renderAllAgents();
      })
      .catch(function () {});
  }

  // 总览 / Agents 分段切换：切到 Agents 时主区同步展示 Agents 页，
  // 切回总览回总览页；已在目标页时只切侧栏页。
  function bindSidebarSwitch() {
    var switcher = document.querySelector(".sidebar-switch");
    if (!switcher || switcher.dataset.bound === "1") return;
    switcher.dataset.bound = "1";
    switcher.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-sidebar-page-btn]");
      if (!btn) return;
      var page = btn.getAttribute("data-sidebar-page-btn");
      var onAgents = canonicalPath(location.pathname) === "/agents";
      if (page === "agents" && !onAgents) {
        location.assign("/agents");
        return;
      }
      if (page === "overview" && onAgents) {
        location.assign("/");
        return;
      }
      document.documentElement.setAttribute("data-sidebar-page", page);
      switcher.querySelectorAll("[data-sidebar-page-btn]").forEach(function (node) {
        var on = node.getAttribute("data-sidebar-page-btn") === page;
        node.setAttribute("aria-pressed", on ? "true" : "false");
        node.setAttribute("aria-selected", on ? "true" : "false");
      });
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
  function renderWidgets(data) {
    var host = document.querySelector(".sidebar-widgets");
    if (!host) return;
    var catalog = {};
    (window.OPENMOS_WIDGETS || []).forEach(function (w) { catalog[w.id] = w.label; });
    var pages = data && data.widgets && Array.isArray(data.widgets.pages) ? data.widgets.pages : [];
    var values = (data && data.values) || {};
    if (!pages.length) pages = [[null, null, null, null]];
    widgetPages = pages.length;
    var track = host.querySelector(".widget-track");
    track.replaceChildren();
    pages.forEach(function (page) {
      var pageEl = document.createElement("div");
      pageEl.className = "widget-page";
      for (var i = 0; i < 4; i++) {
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
          var total = usage && usage.data && usage.data.stats ? usage.data.stats.totalTokens : null;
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
    button.append(svgIcon("icon-chevron-left"));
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
    if (window.visualViewport) window.visualViewport.addEventListener("resize", alignDrawer);
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") closeSidebar();
    });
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
    var label = THEME_LABELS[next];
    var cycleLabel = "外观：" + label + "，点击切换";
    document.querySelectorAll("[data-theme-cycle]").forEach(function (node) {
      node.setAttribute("aria-label", cycleLabel);
      node.title = cycleLabel;
      var use = node.querySelector("use");
      if (use) use.setAttribute("href", "/icons.svg#" + THEME_ICONS[next]);
      var text = node.querySelector(".account-menu-text");
      if (text) text.textContent = "外观 · " + label;
      var glyph = node.querySelector(".account-menu-glyph use");
      if (glyph) glyph.setAttribute("href", "/icons.svg#" + THEME_ICONS[next]);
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
      var choice = target.closest("[data-theme-cycle]");
      if (!choice) return;
      cycleTheme();
    });
    bindSystemScheme();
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

  function tabSlot() {
    var slot = document.querySelector("[data-topbar-tabs]");
    if (slot) return slot;
    var topbar = document.querySelector(".topbar");
    if (!topbar) return null;
    slot = document.createElement("div");
    slot.className = "topbar-tabs";
    slot.setAttribute("data-topbar-tabs", "");
    topbar.append(slot);
    return slot;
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

  function hoistTabs(tabs) {
    var slot = tabSlot();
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

  function placePrimaryTabs() {
    var slot = tabSlot();
    var page = document.getElementById("page");
    if (!slot || !page) return;
    Array.prototype.forEach.call(slot.querySelectorAll(".page-tabs"), function (tabs) {
      var anchor = tabs.__openmosAnchor;
      if (!anchor || !anchor.isConnected) tabs.remove();
    });
    var nodes = page.querySelectorAll(".page-tabs");
    for (var i = 0; i < nodes.length; i++) {
      if (!isPrimaryTabs(nodes[i])) continue;
      hoistTabs(nodes[i]);
      break;
    }
    syncTabPresence();
  }

  function bindPrimaryTabs() {
    var page = document.getElementById("page");
    if (page && window.MutationObserver) {
      var observer = new MutationObserver(function () {
        placePrimaryTabs();
      });
      observer.observe(page, { childList: true, subtree: true });
    }
    placePrimaryTabs();
    document.addEventListener("click", function (event) {
      if (event.__openmosTabBridge) return;
      var target = event.target;
      if (!(target instanceof Element)) return;
      var tab = target.closest(".page-tab");
      if (!tab) return;
      var tabs = tab.closest(".page-tabs");
      if (!tabs || !tabs.closest("[data-topbar-tabs]")) return;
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
    path.setAttribute("stroke-width", "1.8");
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

  function themeCycleOption() {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "account-menu-item";
    button.setAttribute("role", "menuitem");
    button.setAttribute("data-theme-cycle", "");
    var current = normalizeTheme(document.documentElement.getAttribute("data-theme") || "light");
    button.append(menuLead(THEME_ICONS[current], "外观 · " + THEME_LABELS[current]));
    return button;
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
    var appearance = document.createElement("div");
    appearance.className = "account-menu-group account-menu-appearance";
    appearance.setAttribute("role", "group");
    appearance.setAttribute("aria-label", "外观");
    appearance.append(themeCycleOption());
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
    var exitGroup = document.createElement("div");
    exitGroup.className = "account-menu-group";
    exitGroup.setAttribute("role", "group");
    exitGroup.setAttribute("aria-label", "退出");
    exitGroup.append(logout);
    body.append(settingsGroup, menuSeparator(), appearance, menuSeparator(), exitGroup);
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
    loadAllAgents();
    loadWidgets();
  });
  var chromeDone = !!window.__OPENMOS_SIDEBAR_BOOT__ &&
    !!document.querySelector(".sidebar-collapse[data-bound=\"1\"]");
  if (!chromeDone) {
    renderNav();
    markAccount();
    injectCollapseButton();
    applySidebarState(readCollapsed(), false);
  }
  renderAgents();
  loadSidebarAgents();
  bindSidebarSwitch();
  bindWidgets();
  loadWidgets();
  loadAllAgents();
  bindDrawer();
  bindTheme();
  bindAccountMenu();
  bindPrimaryTabs();
  paintAccount();
})();
