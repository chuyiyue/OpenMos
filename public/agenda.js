// 日程与待办聚合页面控制器：页签、来源过滤、详情侧滑面板。
// 支持独立挂载与嵌入邮件板块「日程」页签；数据源配置统一在邮件板块 · 数据源。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var R = window.AgendaReminders;
  var state = A.state;
  var ownerPage = null;
  var embedded = false;
  var onViewChange = null;
  var popBound = false;

  var TABS = [
    ["overview", "概览"],
    ["calendar", "日历"],
    ["todos", "待办"],
    ["sources", "数据源"],
  ];

  function tabPath(tab) {
    return tab === "overview" ? "/agenda" : "/agenda/" + tab;
  }
  function isValidTab(name) {
    for (var i = 0; i < TABS.length; i++) if (TABS[i][0] === name) return true;
    return false;
  }
  function currentTab(preferred) {
    if (preferred && isValidTab(preferred)) return preferred;
    var view = new URLSearchParams(location.search).get("view");
    if (view && isValidTab(view)) return view;
    var seg = location.pathname.replace(/^\/agenda\/?/, "");
    if (isValidTab(seg)) return seg;
    var hash = location.hash.replace("#", "");
    if (isValidTab(hash)) return hash;
    return "overview";
  }

  function mountPage(html) {
    if (!ownerPage) return;
    C.mount(ownerPage, html);
  }

  function ensureLoaded() {
    var jobs = [];
    if (!state.loaded.sources) jobs.push(A.loadSources());
    if (!state.loaded.settings) jobs.push(A.loadSettings());
    if (state.tab === "overview" && !state.loaded.overview) jobs.push(A.loadOverview());
    if (state.tab === "calendar" && !state.loaded.events) jobs.push(A.loadEvents());
    if (state.tab === "todos" && !state.loaded.todos) jobs.push(A.loadTodos());
    if (jobs.length) {
      Promise.all(jobs).then(render);
    }
  }

  function render() {
    var views = window.AgendaViews;
    var bodyHtml =
      state.tab === "calendar" ? views.calendar()
      : state.tab === "todos" ? views.todos()
      : state.tab === "sources" ? views.sourcesDisplay()
      : views.overview();
    var filterBar = state.tab === "sources"
      ? ""
      : '<div class="agenda-filters" role="group" aria-label="按来源过滤">' + A.sourceChips() + "</div>";
    var tabClass = embedded ? "page-tabs manage-tabs agenda-subtabs" : "page-tabs";
    var head =
      '<div class="' + (embedded ? "agenda-head" : "page-head") + '"><div class="' + tabClass + '" role="tablist">' +
      TABS.filter(function (tab) { return !embedded || tab[0] !== "sources"; }).map(function (tab) {
        return (
          '<button class="page-tab" type="button" role="tab" data-tab="' + tab[0] + '" aria-selected="' +
          (state.tab === tab[0] ? "true" : "false") + '">' + C.iconSvg({ overview: "overview", calendar: "calendar", todos: "tasks", sources: "plug" }[tab[0]]) + tab[1] + "</button>"
        );
      }).join("") +
      "</div>" + (embedded ? filterBar : "") + "</div>";
    var banner = state.error ? '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>" : "";
    mountPage(head + (embedded ? "" : filterBar) + banner + bodyHtml);
  }

  function refreshTab() {
    if (state.tab === "overview") state.loaded.overview = false;
    if (state.tab === "calendar") state.loaded.events = false;
    if (state.tab === "todos") state.loaded.todos = false;
    if (state.tab === "sources") state.loaded.sources = false;
    ensureLoaded();
    render();
  }

  // ---- 详情侧滑面板 -----------------------------------------------------------

  function pinAreaHtml(item, pin) {
    if (pin) {
      return (
        '<div class="agenda-detail-block"><h3 class="manage-subhead">重要日期</h3>' +
        "<p>" + (pin.state === "invalid" ? "已失效" : pin.state === "none" ? "只置顶，不显示倒数" : pin.days === 0 ? "就是今天" : pin.days > 0 ? "还有 " + pin.days + " 天" : "已过去 " + (-pin.days) + " 天") + "</p>" +
        '<div class="card-actions"><button type="button" class="danger" data-detail-unpin="' + C.escapeHtml(pin.pin_id) + '">取消置顶</button></div></div>'
      );
    }
    return (
      '<div class="agenda-detail-block"><h3 class="manage-subhead">重要日期 ' + A.infoIcon("置顶后在概览显示，并按显示时区计算倒数天数") + '</h3>' +
      '<div class="card-actions"><button type="button" data-detail-pin="' + C.escapeHtml(item.kind) + ":" + C.escapeHtml(item.id) + '">置顶为重要日期</button></div></div>'
    );
  }

  function detailHtml(item, pin) {
    var source = item.source || {};
    var itemRules = R.rulesOfScope("item", item.id);
    var facts = [
      ["时间", C.escapeHtml(A.itemWhenText(item))],
      ["来源", C.escapeHtml((source.account_label || "") + " / " + (source.collection_name || ""))],
      ["最后同步", item.last_synced_at ? C.escapeHtml(C.formatMinute(item.last_synced_at) || "未知") : "从未"],
    ];
    if (item.location) facts.push(["地点", C.escapeHtml(item.location)]);
    var noteBlock = item.note
      ? '<div class="agenda-detail-block"><h3 class="manage-subhead">备注</h3><p class="prose">' + C.escapeHtml(item.note) + "</p></div>"
      : "";
    var openRemote = item.remote_url
      ? '<a class="button secondary" href="' + C.escapeHtml(C.safeHref(item.remote_url)) + '" target="_blank" rel="noopener noreferrer">打开原服务</a> '
      : "";
    return (
      '<div class="manage-info-card">' +
      "<p><strong>" + C.escapeHtml(item.title) + "</strong> " + (item.stale ? '<span class="badge is-warn">缓存过期</span>' : "") + "</p>" +
      C.metaGrid(facts) +
      '<div class="card-actions">' + openRemote + "</div>" +
      "</div>" +
      noteBlock +
      pinAreaHtml(item, pin) +
      '<div class="agenda-detail-block"><h3 class="manage-subhead">提醒 ' + A.infoIcon("单事项规则优先于数据源与全局默认；未配置时按其上层规则") + "</h3>" +
      R.itemRulesHtml(item, itemRules) +
      "</div>"
    );
  }

  function findPinOf(kind, id) {
    for (var i = 0; i < state.countdowns.length; i++) {
      if (state.countdowns[i].item_kind === kind && state.countdowns[i].item_id === id) return state.countdowns[i];
    }
    return null;
  }

  function openItemDetail(kind, id, anchor) {
    var url = "/api/agenda/items/" + encodeURIComponent(kind) + "/" + encodeURIComponent(id) + (anchor ? "?instance=" + anchor : "");
    A.api("GET", url).then(function (res) {
      var data = A.requireOk(res, "暂时无法读取事项");
      if (!data || !data.item) {
        C.toast("事项不存在或已删除", "danger");
        return;
      }
      var item = data.item;
      // 倒数信息可能与详情不在同一次加载里：直接用本地缓存匹配。
      A.api("GET", "/api/agenda/pins?tz=" + encodeURIComponent(A.tz())).then(function (pinRes) {
        if (pinRes.data && pinRes.data.ok) {
          state.countdowns = pinRes.data.pins || [];
          A.loadReminders().then(function () {
            openDetailPanel(item);
          });
        } else {
          openDetailPanel(item);
        }
      });
    });
  }

  function openDetailPanel(item) {
    var pin = findPinOf(item.kind, item.id);
    var ctrl = C.openSidePanel({ title: "事项详情", bodyHtml: detailHtml(item, pin) });
    ctrl.bodyEl.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var pinBtn = target.closest("[data-detail-pin]");
      if (pinBtn) {
        var parts = pinBtn.getAttribute("data-detail-pin").split(":");
        A.api("POST", "/api/agenda/pins?tz=" + encodeURIComponent(A.tz()), { item_kind: parts[0], item_id: parts[1] }).then(function (res) {
          if (res.data && res.data.ok) {
            state.countdowns = res.data.pins || [];
            C.toast("已置顶为重要日期");
            ctrl.setBody(detailHtml(item, findPinOf(item.kind, item.id)));
            render();
          } else C.toast((res.data && res.data.error) || "置顶失败", "danger");
        });
        return;
      }
      var unpinBtn = target.closest("[data-detail-unpin]");
      if (unpinBtn) {
        A.api("DELETE", "/api/agenda/pins/" + encodeURIComponent(unpinBtn.getAttribute("data-detail-unpin"))).then(function (res) {
          if (res.data && res.data.ok) {
            state.countdowns = res.data.pins || [];
            C.toast("已取消置顶");
            ctrl.setBody(detailHtml(item, null));
            render();
          } else C.toast("取消失败", "danger");
        });
        return;
      }
      var addRule = target.closest("[data-action=add-item-rule]");
      if (addRule) {
        openRuleDialog("item", addRule.getAttribute("data-item-id"), item, ctrl);
      }
      var delRule = target.closest("[data-rule-delete]");
      if (delRule) {
        A.api("DELETE", "/api/agenda/reminders/" + encodeURIComponent(delRule.getAttribute("data-rule-delete"))).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast("已删除规则");
            A.loadReminders().then(function () {
              ctrl.setBody(detailHtml(item, findPinOf(item.kind, item.id)));
            });
          } else C.toast("删除规则失败，规则仍保留", "danger");
        });
      }
    });
  }

  function openRuleDialog(scopeKind, scopeId, item, detailCtrl) {
    C.openFormDialog({
      title: scopeKind === "global" ? "添加全局提醒规则" : "添加提醒规则",
      bodyHtml: R.addRuleFields(scopeKind, scopeId, item && item.all_day),
      submitLabel: "添加规则",
      onSubmit: function (ctrl) {
        var parsed = R.readRulePayload(ctrl.form);
        if (parsed.error) {
          ctrl.setError(parsed.error);
          return;
        }
        ctrl.setBusy(true);
        A.api("POST", "/api/agenda/reminders", parsed.payload).then(function (res) {
          ctrl.setBusy(false);
          if (res.data && res.data.ok) {
            ctrl.close();
            C.toast("规则已添加，任务将在下次同步后重算");
            A.loadReminders().then(function () {
              if (detailCtrl) detailCtrl.setBody(detailHtml(item, findPinOf(item.kind, item.id)));
              render();
            });
          } else {
            ctrl.setError((res.data && res.data.error) || "添加规则失败，请重试");
          }
        });
      },
    });
  }

  // ---- 事件 ----------------------------------------------------------------

  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var tabEl = target.closest(".page-tab");
    if (tabEl) {
      state.tab = tabEl.getAttribute("data-tab");
      if (embedded) {
        if (onViewChange) onViewChange(state.tab);
      } else {
        history.pushState(null, "", tabPath(state.tab));
      }
      render();
      ensureLoaded();
      return;
    }
    var chip = target.closest("[data-source-chip]");
    if (chip) {
      A.toggleSourceFilter(chip.getAttribute("data-source-chip"));
      state.loaded.overview = false;
      state.loaded.events = false;
      state.loaded.todos = false;
      ensureLoaded();
      render();
      return;
    }
    var calView = target.closest("[data-cal-view]");
    if (calView) {
      state.cal.view = calView.getAttribute("data-cal-view");
      render();
      return;
    }
    var todoStatus = target.closest("[data-todo-status]");
    if (todoStatus) {
      state.todosStatus = todoStatus.getAttribute("data-todo-status");
      state.loaded.todos = false;
      ensureLoaded();
      render();
      return;
    }
    var actionEl = target.closest("[data-action]");
    if (actionEl) {
      var action = actionEl.getAttribute("data-action");
      if (action === "cal-prev") { state.cal.month--; if (state.cal.month < 0) { state.cal.month = 11; state.cal.year--; } state.loaded.events = false; ensureLoaded(); render(); return; }
      if (action === "cal-next") { state.cal.month++; if (state.cal.month > 11) { state.cal.month = 0; state.cal.year++; } state.loaded.events = false; ensureLoaded(); render(); return; }
    }
    var dayCell = target.closest(".cal-cell[data-day]");
    if (dayCell && !target.closest(".cal-event")) {
      state.cal.selected = dayCell.getAttribute("data-day");
      render();
      return;
    }
    // 事项详情：点击卡片本体直接打开（不重复加管理按钮）。
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      var parts = zone.getAttribute("data-manage").split(":");
      if (parts[0] === "item" && parts[1] && parts[2]) {
        openItemDetail(parts[1], parts[2], parts[3]);
      }
      return;
    }
  }

  // ---- 挂载入口 ----------------------------------------------------------------

  function mount(host, opts) {
    if (!host) return;
    opts = opts || {};
    ownerPage = host;
    embedded = !!opts.embedded;
    onViewChange = typeof opts.onViewChange === "function" ? opts.onViewChange : null;
    state.tab = currentTab(opts.view);
    if (!embedded && location.hash) history.replaceState(null, "", tabPath(state.tab));
    if (!host.dataset.agendaBound) {
      host.dataset.agendaBound = "1";
      host.addEventListener("click", handleClick);
    }
    render();
    ensureLoaded();
    if (!embedded && !popBound) {
      popBound = true;
      window.addEventListener("popstate", function () {
        if (!ownerPage || !ownerPage.isConnected || !location.pathname.startsWith("/agenda")) return;
        state.tab = currentTab();
        render();
        ensureLoaded();
      });
    }
  }

  function setView(view) {
    if (!ownerPage || !ownerPage.isConnected) return;
    state.tab = currentTab(view);
    render();
    ensureLoaded();
  }

  window.AgendaPage = { mount: mount, setView: setView };

  // 独立打开 /agenda 时自动挂载（正常流量经服务端重定向到 /mail?tab=agenda）。
  if (location.pathname.startsWith("/agenda")) {
    mount(document.getElementById("page"), { embedded: false });
  }
})();
