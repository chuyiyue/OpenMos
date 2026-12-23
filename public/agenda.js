// 日程与待办聚合（P0-C）页面控制器：页签、来源过滤、详情侧滑面板、
// 数据源设置的弹窗交互。本页走独立路由 /agenda.html（feature flag 隔离），
// 不进现有导航、不动首页统计——导航切换在 P0-D 处理。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var R = window.AgendaReminders;
  var state = A.state;

  var TABS = [
    ["overview", "概览"],
    ["calendar", "日历"],
    ["todos", "待办"],
    ["sources", "数据源"],
    ["history", "历史数据"],
  ];

  function currentTab() {
    var hash = location.hash.replace("#", "");
    for (var i = 0; i < TABS.length; i++) if (TABS[i][0] === hash) return TABS[i][0];
    return "overview";
  }

  function ensureLoaded() {
    var jobs = [];
    if (!state.loaded.sources) jobs.push(A.loadSources());
    if (!state.loaded.settings) jobs.push(A.loadSettings());
    if (state.tab === "overview" && !state.loaded.overview) jobs.push(A.loadOverview());
    if (state.tab === "calendar" && !state.loaded.events) jobs.push(A.loadEvents());
    if (state.tab === "todos" && !state.loaded.todos) jobs.push(A.loadTodos());
    if (state.tab === "sources" && !state.loaded.feeds) jobs.push(A.loadFeeds());
    if (state.tab === "sources" && !state.loaded.rules) jobs.push(A.loadReminders());
    if (state.tab === "history" && window.AgendaHistory) jobs.push(window.AgendaHistory.load());
    if (jobs.length) {
      Promise.all(jobs).then(render);
    }
  }

  function render() {
    var views = window.AgendaViews;
    var bodyHtml =
      state.tab === "calendar" ? views.calendar()
      : state.tab === "todos" ? views.todos()
      : state.tab === "sources" ? views.sources()
      : state.tab === "history" ? views.history()
      : views.overview();
    var filterBar = state.tab === "sources" || state.tab === "history"
      ? ""
      : '<div class="agenda-filters" role="group" aria-label="按来源过滤">' + A.sourceChips() + "</div>";
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      TABS.map(function (tab) {
        return (
          '<button class="page-tab" type="button" role="tab" data-tab="' + tab[0] + '" aria-selected="' +
          (state.tab === tab[0] ? "true" : "false") + '">' + tab[1] + "</button>"
        );
      }).join("") +
      "</div></div>";
    var banner = state.error ? '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>" : "";
    C.mount(head + filterBar + banner + bodyHtml);
  }

  function refreshTab() {
    if (state.tab === "overview") state.loaded.overview = false;
    if (state.tab === "calendar") state.loaded.events = false;
    if (state.tab === "todos") state.loaded.todos = false;
    if (state.tab === "sources") {
      state.loaded.sources = false;
      state.loaded.feeds = false;
      state.loaded.rules = false;
    }
    if (state.tab === "history" && window.AgendaHistory) window.AgendaHistory.state.loaded = false;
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
      '<div class="agenda-detail-block"><h3 class="manage-subhead">重要日期</h3>' +
      "<p>置顶后在概览置顶显示，并按显示时区计算倒数天数</p>" +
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
      ? '<a class="button secondary" href="' + C.escapeHtml(item.remote_url) + '" target="_blank" rel="noopener noreferrer">打开原服务</a> '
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
          } else C.toast("删除失败", "danger");
        });
      }
    });
  }

  function openRuleDialog(scopeKind, scopeId, item, detailCtrl) {
    C.openFormDialog({
      title: scopeKind === "global" ? "添加全局提醒规则" : "添加提醒规则",
      bodyHtml: R.addRuleFields(scopeKind, scopeId, item && item.all_day),
      submitLabel: "保存",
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
            C.toast("规则已保存，任务将在下次同步后重算");
            A.loadReminders().then(function () {
              if (detailCtrl) detailCtrl.setBody(detailHtml(item, findPinOf(item.kind, item.id)));
              render();
            });
          } else {
            ctrl.setError((res.data && res.data.error) || "保存失败");
          }
        });
      },
    });
  }

  // ---- 数据源设置弹窗 -----------------------------------------------------------

  function verifyCredentialsAccount(accountId) {
    A.api("POST", "/api/agenda/accounts/" + encodeURIComponent(accountId) + "/authorize", {}).then(function (res) {
      if (res.data && res.data.ok) {
        C.toast("凭据验证通过，发现 " + (res.data.discovered || 0) + " 个集合");
      } else {
        C.toast((res.data && res.data.error) || "凭据验证未通过，请在账户卡片里重试", "danger");
      }
      refreshTab();
    });
  }

  // 添加数据源的「类型」是横向分段控件（七个取值），与其它选择类控件同一口径：
  // 点一下切换选中态，隐藏 input 承接提交值，[data-kind-fields] 跟着切换。
  var SOURCE_TYPES = [
    ["ics", "ICS 订阅"],
    ["google", "Google"],
    ["microsoft", "Microsoft"],
    ["caldav", "CalDAV / iCloud"],
    ["todoist", "Todoist"],
    ["ticktick", "TickTick"],
    ["dida365", "嘀嗒清单"],
  ];

  function providerSegmentsHtml() {
    return SOURCE_TYPES.map(function (type, index) {
      return (
        '<button type="button" class="segment" data-provider="' + type[0] + '" aria-pressed="' +
        (index === 0 ? "true" : "false") + '">' + type[1] + "</button>"
      );
    }).join("");
  }

  function openAddAccountDialog() {
    var ctrl = C.openFormDialog({
      title: "添加数据源",
      bodyHtml:
        '<label>名称<input name="label" maxlength="128" autocomplete="off" placeholder="如 我的日历" /></label>' +
        '<div class="add-source-type"><span id="add-source-kind-label">类型</span>' +
          '<div class="segmented add-source-types" role="group" aria-labelledby="add-source-kind-label">' +
            providerSegmentsHtml() +
          "</div>" +
        "</div>" +
        '<input type="hidden" name="provider" value="ics" />' +
        '<div data-kind-fields="ics"><label>ICS 订阅地址<input name="source_url" maxlength="2000" placeholder="https://…" autocomplete="off" /></label></div>' +
        '<div data-kind-fields="caldav" hidden>' +
          '<label>服务器地址<input name="server_url" maxlength="2000" autocomplete="off" placeholder="https://caldav.example.com/" /></label>' +
          '<label>用户名<input name="username" maxlength="256" autocomplete="off" /></label>' +
          '<label>应用专用密码<input name="password" type="password" maxlength="256" autocomplete="new-password" /></label>' +
          '<p class="field-hint">iCloud 在 appleid.apple.com 生成应用专用密码；凭据加密保存，接口不回显</p>' +
        "</div>" +
        '<div data-kind-fields="todoist" hidden>' +
          '<label>API 令牌<input name="api_token" type="password" maxlength="256" autocomplete="new-password" /></label>' +
          '<p class="field-hint">在 Todoist 设置的「集成」区块生成 API 令牌</p>' +
        "</div>" +
        '<div data-kind-fields="ticktick" hidden><p class="field-hint">OAuth 应用在 developer.ticktick.com/manage 登记</p></div>' +
        '<div data-kind-fields="dida365" hidden><p class="field-hint">OAuth 应用在 developer.dida365.com/manage 登记，回调填 /api/agenda/oauth/dida365/callback</p></div>' +
        '<p class="field-hint">Google / Microsoft / TickTick / 嘀嗒清单先建账户，保存后在账户卡片里点「授权」</p>',
      submitLabel: "添加",
      onSubmit: function (ctrl) {
        var label = C.val(ctrl, "label");
        if (!label) {
          ctrl.setError("请填写名称");
          return;
        }
        var provider = C.val(ctrl, "provider") || "ics";
        var payload = { provider: provider, label: label };
        if (provider === "ics") {
          var sourceUrl = C.val(ctrl, "source_url");
          if (!sourceUrl) {
            ctrl.setError("ICS 数据源需要订阅地址");
            return;
          }
          payload.source_url = sourceUrl;
        } else if (provider === "caldav") {
          var serverUrl = C.val(ctrl, "server_url");
          var username = C.val(ctrl, "username");
          var password = C.val(ctrl, "password");
          if (!serverUrl || !username || !password) {
            ctrl.setError("请填写服务器地址、用户名与应用专用密码");
            return;
          }
          payload.config = { server_url: serverUrl, username: username, password: password };
        } else if (provider === "todoist") {
          var apiToken = C.val(ctrl, "api_token");
          if (!apiToken) {
            ctrl.setError("请填写 Todoist API 令牌");
            return;
          }
          payload.config = { api_token: apiToken };
        }
        ctrl.setBusy(true);
        A.api("POST", "/api/agenda/accounts", payload).then(function (res) {
          ctrl.setBusy(false);
          if (res.data && res.data.ok) {
            ctrl.close();
            if (provider === "caldav" || provider === "todoist") {
              C.toast("账户已创建，正在验证凭据并发现集合");
              verifyCredentialsAccount(res.data.account.id);
            } else if (provider === "google" || provider === "microsoft" || provider === "ticktick" || provider === "dida365") {
              C.toast("账户已创建，请在账户卡片里点「授权」完成绑定");
            } else {
              C.toast("账户已创建，同步将自动开始");
            }
            refreshTab();
          } else {
            ctrl.setError((res.data && res.data.error) || "创建失败");
          }
        });
      },
    });
    var providerInput = ctrl.form.querySelector('input[name="provider"]');
    function setProvider(provider) {
      if (providerInput) providerInput.value = provider;
      ctrl.form.querySelectorAll(".add-source-types [data-provider]").forEach(function (button) {
        button.setAttribute("aria-pressed", button.getAttribute("data-provider") === provider ? "true" : "false");
      });
      ctrl.form.querySelectorAll("[data-kind-fields]").forEach(function (box) {
        box.hidden = box.getAttribute("data-kind-fields").split(" ").indexOf(provider) === -1;
      });
    }
    ctrl.form.addEventListener("click", function (event) {
      var button = event.target.closest ? event.target.closest(".add-source-types [data-provider]") : null;
      if (button) setProvider(button.getAttribute("data-provider"));
    });
    setProvider(providerInput ? providerInput.value : "ics");
  }

  function authorizeAccount(accountId) {
    var account = A.accountById(accountId);
    if (account && (account.provider === "caldav" || account.provider === "todoist")) {
      C.toast("正在验证凭据并发现集合");
      A.api("POST", "/api/agenda/accounts/" + encodeURIComponent(accountId) + "/authorize", {}).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("凭据验证通过，发现 " + (res.data.discovered || 0) + " 个集合");
        } else {
          C.toast((res.data && res.data.error) || "验证未通过", "danger");
        }
        refreshTab();
      });
      return;
    }
    A.api("POST", "/api/agenda/accounts/" + encodeURIComponent(accountId) + "/authorize", {}).then(function (res) {
      if (res.data && res.data.ok) {
        window.open(res.data.authorize_url, "_blank", "noopener");
        C.toast("已打开授权页，完成后回到面板点「立即同步」");
      } else {
        C.toast((res.data && res.data.error) || "无法启动授权", "danger");
      }
    });
  }

  function syncAccount(accountId) {
    C.toast("同步已开始，稍后刷新查看");
    A.api("POST", "/api/agenda/accounts/" + encodeURIComponent(accountId) + "/sync", {}).then(function (res) {
      if (res.data && res.data.ok) {
        var upserted = (res.data.results || []).reduce(function (sum, row) { return sum + (row.upserted || 0); }, 0);
        C.toast("同步完成，更新 " + upserted + " 条");
      } else {
        C.toast((res.data && res.data.error) || "同步失败", "danger");
      }
      refreshTab();
    });
  }

  function openAddFeedDialog() {
    if (!state.sources.length) {
      C.toast("先接入数据源再生成订阅", "danger");
      return;
    }
    var checks = state.sources.map(function (source) {
      return (
        '<label class="choice-row"><input type="checkbox" name="feed-col" value="' + C.escapeHtml(source.collection_id) + '" checked /> ' +
        C.escapeHtml(source.account_label + " / " + source.collection_name) + "</label>"
      );
    }).join("");
    C.openFormDialog({
      title: "生成只读订阅",
      bodyHtml:
        '<label>名称<input name="label" maxlength="128" autocomplete="off" placeholder="如 手机日历" /></label>' +
        "<fieldset><legend>包含的日历与清单</legend>" + checks + "</fieldset>" +
        '<label>内容模式<select name="mode"><option value="full">完整（标题、备注、地点）</option><option value="no_notes">隐藏备注</option><option value="busy">仅忙闲</option></select></label>' +
        '<label class="choice-row"><input type="checkbox" name="include_todos" checked /> 包含未完成待办</label>' +
        '<p class="field-hint">地址只在本页显示一次，请立即复制保存</p>',
      submitLabel: "生成",
      onSubmit: function (ctrl) {
        var label = C.val(ctrl, "label");
        if (!label) {
          ctrl.setError("请填写名称");
          return;
        }
        var chosen = [];
        ctrl.form.querySelectorAll('[name="feed-col"]:checked').forEach(function (box) { chosen.push(box.value); });
        if (!chosen.length) {
          ctrl.setError("请至少选择一个日历或清单");
          return;
        }
        var payload = {
          label: label,
          mode: C.val(ctrl, "mode") || "full",
          collections: chosen,
          include_todos: ctrl.form.querySelector('[name="include_todos"]').checked,
        };
        ctrl.setBusy(true);
        A.api("POST", "/api/agenda/feeds", payload).then(function (res) {
          ctrl.setBusy(false);
          if (res.data && res.data.ok) {
            ctrl.close();
            C.toast("订阅已生成，地址已复制到剪贴板");
            try {
              var origin = location.origin;
              navigator.clipboard.writeText(origin + "/agenda/feed/" + res.data.token + ".ics");
            } catch (error) {
              // 剪贴板不可用时退回下面这行展示
            }
            C.openSidePanel({
              title: "订阅地址",
              bodyHtml:
                '<p class="subtle">只显示这一次，请立即复制保存</p>' +
                '<div class="copy-line"><code id="agenda-feed-url" class="mono">' + C.escapeHtml(location.origin + "/agenda/feed/" + res.data.token + ".ics") + "</code>" +
                '<button type="button" class="secondary copy-btn" data-copy-feed="' + C.escapeHtml(location.origin + "/agenda/feed/" + res.data.token + ".ics") + '">复制</button></div>',
            });
            A.loadFeeds().then(render);
          } else {
            ctrl.setError((res.data && res.data.error) || "生成失败");
          }
        });
      },
    });
  }

  function openAddChannelDialog() {
    C.openFormDialog({
      title: "添加提醒 Webhook",
      bodyHtml:
        '<label>Webhook 地址<input name="url" placeholder="https://…" autocomplete="off" /></label>' +
        '<p class="field-hint">地址只加密保管，列表里不回显；提醒以 JSON POST 发送</p>',
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        var urlValue = C.val(ctrl, "url");
        if (!/^https:\/\//.test(urlValue)) {
          ctrl.setError("地址需要 https:// 开头");
          return;
        }
        ctrl.setBusy(true);
        A.api("POST", "/api/agenda/channels", { url: urlValue }).then(function (res) {
          ctrl.setBusy(false);
          if (res.data && res.data.ok) {
            ctrl.close();
            C.toast("渠道已添加");
            A.loadReminders().then(render);
          } else {
            ctrl.setError((res.data && res.data.error) || "保存失败");
          }
        });
      },
    });
  }

  function saveSettings() {
    var anchor = document.getElementById("agenda-settings-anchor");
    if (!anchor) return;
    var tzInput = anchor.querySelector('[name="display_timezone"]');
    var localInput = anchor.querySelector('[name="default_local_time"]');
    A.api("PUT", "/api/agenda/settings", {
      display_timezone: tzInput ? tzInput.value.trim() : undefined,
      default_local_time: localInput ? localInput.value.trim() : undefined,
    }).then(function (res) {
      if (res.data && res.data.ok) {
        state.settings = res.data.settings;
        state.loaded.overview = false;
        state.loaded.events = false;
        C.toast("显示设置已保存");
        ensureLoaded();
        render();
      } else {
        C.toast((res.data && res.data.error) || "保存失败", "danger");
      }
    });
  }

  // ---- 事件 ----------------------------------------------------------------

  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var tabEl = target.closest(".page-tab");
    if (tabEl) {
      state.tab = tabEl.getAttribute("data-tab");
      history.replaceState(null, "", "#" + state.tab);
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
      if (action === "add-account") { openAddAccountDialog(); return; }
      if (action === "add-feed") { openAddFeedDialog(); return; }
      if (action === "add-channel") { openAddChannelDialog(); return; }
      if (action === "add-global-rule") { openRuleDialog("global", null, null, null); return; }
      if (action === "save-settings") { saveSettings(); return; }
    }
    var dayCell = target.closest(".cal-cell[data-day]");
    if (dayCell && !target.closest(".cal-event")) {
      state.cal.selected = dayCell.getAttribute("data-day");
      render();
      return;
    }
    // 数据源设置的动作
    var accountSync = target.closest("[data-account-sync]");
    if (accountSync) { syncAccount(accountSync.getAttribute("data-account-sync")); return; }
    var accountAuthorize = target.closest("[data-account-authorize]");
    if (accountAuthorize) { authorizeAccount(accountAuthorize.getAttribute("data-account-authorize")); return; }
    var accountToggle = target.closest("[data-account-toggle]");
    if (accountToggle) {
      var accountId = accountToggle.getAttribute("data-account-toggle");
      var account = A.accountById(accountId);
      if (account) {
        A.api("PATCH", "/api/agenda/accounts/" + encodeURIComponent(accountId), { enabled: !(account.enabled === 1 || account.enabled === true) }).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast(account.enabled ? "已暂停" : "已启用");
            refreshTab();
          } else C.toast("操作失败", "danger");
        });
      }
      return;
    }
    var accountDelete = target.closest("[data-account-delete]");
    if (accountDelete) {
      var delId = accountDelete.getAttribute("data-account-delete");
      A.api("DELETE", "/api/agenda/accounts/" + encodeURIComponent(delId)).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("已断开");
          refreshTab();
        } else C.toast("断开失败", "danger");
      });
      return;
    }
    var collectionToggle = target.closest("[data-collection-toggle]");
    if (collectionToggle) {
      var collectionId = collectionToggle.getAttribute("data-collection-toggle");
      var field = collectionToggle.getAttribute("data-field");
      var source = A.sourceById(collectionId);
      if (source) {
        var patch = {};
        patch[field] = !source[field];
        A.api("PATCH", "/api/agenda/collections/" + encodeURIComponent(collectionId), patch).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast("已保存");
            refreshTab();
          } else C.toast("保存失败", "danger");
        });
      }
      return;
    }
    var feedRevoke = target.closest("[data-feed-revoke]");
    if (feedRevoke) {
      A.api("DELETE", "/api/agenda/feeds/" + encodeURIComponent(feedRevoke.getAttribute("data-feed-revoke"))).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("已吊销");
          A.loadFeeds().then(render);
        } else C.toast("吊销失败", "danger");
      });
      return;
    }
    var ruleToggle = target.closest("[data-rule-toggle]");
    if (ruleToggle) {
      var ruleId = ruleToggle.getAttribute("data-rule-toggle");
      var rule = null;
      state.rules.forEach(function (row) { if (row.id === ruleId) rule = row; });
      if (rule) {
        A.api("PATCH", "/api/agenda/reminders/" + encodeURIComponent(ruleId), { enabled: !(rule.enabled === 1 || rule.enabled === true) }).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast("规则已更新");
            A.loadReminders().then(render);
          } else C.toast("操作失败", "danger");
        });
      }
      return;
    }
    var ruleDelete = target.closest("[data-rule-delete]");
    if (ruleDelete) {
      A.api("DELETE", "/api/agenda/reminders/" + encodeURIComponent(ruleDelete.getAttribute("data-rule-delete"))).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("已删除规则");
          A.loadReminders().then(render);
        } else C.toast("删除失败", "danger");
      });
      return;
    }
    var channelToggle = target.closest("[data-channel-toggle]");
    if (channelToggle) {
      var channelId = channelToggle.getAttribute("data-channel-toggle");
      var channel = null;
      state.channels.forEach(function (row) { if (row.id === channelId) channel = row; });
      if (channel) {
        A.api("PATCH", "/api/agenda/channels/" + encodeURIComponent(channelId), { enabled: !channel.enabled }).then(function (res) {
          if (res.data && res.data.ok) {
            C.toast("渠道已更新");
            A.loadReminders().then(render);
          } else C.toast("操作失败", "danger");
        });
      }
      return;
    }
    var channelDelete = target.closest("[data-channel-delete]");
    if (channelDelete) {
      A.api("DELETE", "/api/agenda/channels/" + encodeURIComponent(channelDelete.getAttribute("data-channel-delete"))).then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("渠道已删除");
          A.loadReminders().then(render);
        } else C.toast("删除失败", "danger");
      });
      return;
    }
    var copyFeed = target.closest("[data-copy-feed]");
    if (copyFeed) {
      navigator.clipboard.writeText(copyFeed.getAttribute("data-copy-feed")).then(function () {
        C.toast("已复制");
      });
      return;
    }
    // 事项详情：点击卡片本体直接打开（不重复加管理按钮）。
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea")) {
      var parts = zone.getAttribute("data-manage").split(":");
      if (parts[0] === "item" && parts[1] && parts[2]) {
        openItemDetail(parts[1], parts[2], parts[3]);
      }
      return;
    }
  }

  // ---- 启动 ----------------------------------------------------------------

  state.tab = currentTab();
  var page = document.getElementById("page");
  page.addEventListener("click", handleClick);
  render();
  ensureLoaded();
  window.addEventListener("hashchange", function () {
    state.tab = currentTab();
    render();
    ensureLoaded();
  });
})();
