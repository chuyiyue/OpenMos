// 日程数据源配置（系统设置 · 数据源）：账户添加/授权/同步/断开、
// 集合开关、显示设置、提醒默认值与 Webhook、订阅输出、OAuth 应用登记。
// 视图复用 agenda/sources.js 与 agenda/reminders.js；日程页只展示。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var R = window.AgendaReminders;
  var state = A.state;
  var host = null;
  var oauthApps = {};
  var oauthLoaded = false;

  function refresh() {
    state.loaded.sources = false;
    state.loaded.feeds = false;
    state.loaded.rules = false;
    loadAll().then(paint);
    paint();
  }

  function loadAll() {
    var jobs = [];
    if (!state.loaded.sources) jobs.push(A.loadSources());
    if (!state.loaded.settings) jobs.push(A.loadSettings());
    if (!state.loaded.feeds) jobs.push(A.loadFeeds());
    if (!state.loaded.rules) jobs.push(A.loadReminders());
    if (!oauthLoaded) jobs.push(loadOAuthApps());
    return Promise.all(jobs);
  }

  var OAUTH_PROVIDERS = [
    ["google", "Google"],
    ["outlook", "Outlook 邮件"],
    ["microsoft", "Microsoft"],
    ["ticktick", "TickTick"],
    ["dida365", "嘀嗒清单"],
  ];

  function loadOAuthApps() {
    return Promise.all(OAUTH_PROVIDERS.map(function (pair) {
      return A.api("GET", "/api/agenda/oauth-apps/" + pair[0]).then(function (res) {
        if (res.data && res.data.ok) oauthApps[pair[0]] = res.data.app || null;
      }).catch(function () {});
    })).then(function () { oauthLoaded = true; });
  }

  function oauthAppsSection() {
    var done = OAUTH_PROVIDERS.filter(function (pair) {
      return oauthApps[pair[0]] && oauthApps[pair[0]].client_id;
    }).length;
    var rows = OAUTH_PROVIDERS.map(function (pair) {
      var app = oauthApps[pair[0]];
      var registered = Boolean(app && app.client_id);
      var status = !oauthLoaded ? "读取中" : registered
        ? (app.secret_configured ? "已登记" : "未填密钥") : "未登记";
      return '<div class="oauth-row"><span class="oauth-name">' + C.escapeHtml(pair[1]) + "</span>" +
        '<span class="status-indicator" data-status="' + (registered ? "ok" : "idle") + '">' + status + "</span>" +
        '<button type="button" class="secondary small" data-oauth-app="' + pair[0] + '">' +
        (registered ? "修改" : "登记") + "</button></div>";
    }).join("");
    // 登记界面默认折叠收纳，不平铺占版面；点开才看四家状态，表单在弹窗。
    return '<section class="panel"><details class="oauth-fold">' +
      '<summary><span>OAuth 应用</span>' +
      '<span class="subtle">' + done + " / " + OAUTH_PROVIDERS.length + " 已登记</span>" +
      A.infoIcon("授权前先登记应用，密钥加密保存、不会再次显示") + "</summary>" +
      '<div class="oauth-rows">' + rows + "</div></details></section>";
  }

  function openOAuthAppDialog(provider) {
    var pair = OAUTH_PROVIDERS.filter(function (row) { return row[0] === provider; })[0];
    var app = oauthApps[provider] || {};
    C.openFormDialog({
      title: (pair ? pair[1] : provider) + " OAuth 应用",
      bodyHtml:
        '<label>Client ID<input name="client_id" maxlength="256" autocomplete="off" value="' + C.escapeHtml(app.client_id || "") + '" /></label>' +
        '<label>Client Secret<input name="client_secret" type="password" maxlength="512" autocomplete="new-password" placeholder="' + (app.secret_configured ? "留空保留当前密钥" : "") + '" /></label>' +
        (provider === "microsoft" ? '<label>租户<input name="tenant" maxlength="128" autocomplete="off" value="' + C.escapeHtml(app.tenant || "") + '" placeholder="common" /></label>' : "") +
        '<p class="field-hint">回调地址填 ' + C.escapeHtml(location.origin + "/api/agenda/oauth/" + provider + "/callback") + "</p>",
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        var clientId = C.val(ctrl, "client_id");
        if (!clientId) { ctrl.setError("请填写 Client ID"); return; }
        var payload = { client_id: clientId };
        var secret = ctrl.form.elements.client_secret.value;
        if (secret) payload.client_secret = secret;
        if (provider === "microsoft") payload.tenant = C.val(ctrl, "tenant") || null;
        ctrl.setBusy(true);
        A.api("PUT", "/api/agenda/oauth-apps/" + provider, payload).then(function (res) {
          ctrl.setBusy(false);
          if (res.data && res.data.ok) {
            oauthApps[provider] = res.data.app || null;
            ctrl.close();
            C.toast("OAuth 应用已保存");
            paint();
          } else ctrl.setError((res.data && res.data.error) || "保存失败");
        });
      },
    });
  }

  function openGlobalRuleDialog() {
    C.openFormDialog({
      title: "添加全局提醒规则",
      bodyHtml: R.addRuleFields("global", null, false),
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        var parsed = R.readRulePayload(ctrl.form);
        if (parsed.error) { ctrl.setError(parsed.error); return; }
        ctrl.setBusy(true);
        A.api("POST", "/api/agenda/reminders", parsed.payload).then(function (res) {
          ctrl.setBusy(false);
          if (res.data && res.data.ok) {
            ctrl.close();
            C.toast("规则已保存，任务将在下次同步后重算");
            state.loaded.rules = false;
            loadAll().then(paint);
          } else ctrl.setError((res.data && res.data.error) || "保存失败");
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
      refresh();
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
        '<label>备注名<input name="label" maxlength="128" autocomplete="off" placeholder="如 工作邮箱" /></label>' +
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
          '<p class="field-hint">iCloud 在 appleid.apple.com 生成应用专用密码；凭据加密保存，不会再次显示</p>' +
        "</div>" +
        '<div data-kind-fields="todoist" hidden>' +
          '<label>API 令牌<input name="api_token" type="password" maxlength="256" autocomplete="new-password" /></label>' +
          '<p class="field-hint">在 Todoist 设置的「集成」区块生成 API 令牌</p>' +
        "</div>" +
        '<div data-kind-fields="ticktick" hidden><p class="field-hint">OAuth 应用在 developer.ticktick.com/manage 登记</p></div>' +
        '<div data-kind-fields="dida365" hidden><p class="field-hint">OAuth 应用在 developer.dida365.com/manage 登记，回调填 /api/agenda/oauth/dida365/callback</p></div>' +
        '<p data-kind-fields="ics google microsoft caldav todoist ticktick dida365" class="field-hint">Google / Microsoft / TickTick / 嘀嗒清单先建账户，保存后在账户卡片里点「授权」</p>',
      submitLabel: "添加",
      onSubmit: function (ctrl) {
        var label = C.val(ctrl, "label");
        if (!label) {
          ctrl.setError("请填写名称");
          return;
        }
        var provider = C.val(ctrl, "provider") || "ics";
        var payload = { provider: provider, label: label };
        if (provider === "outlook") {
          ctrl.setBusy(true);
          A.api("POST", "/api/agenda/accounts", payload).then(function (res) {
            if (res.data && res.data.authorize_url) location.assign(res.data.authorize_url);
            else { ctrl.setBusy(false); ctrl.setError((res.data && res.data.error) || "授权失败"); }
          }).catch(function () { ctrl.setBusy(false); ctrl.setError("请从邮件页重试授权"); });
          return;
        }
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
            refresh();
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
        refresh();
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
      refresh();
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
            A.loadFeeds().then(refresh);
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
        '<p class="field-hint">地址加密保存，列表里不会再次显示</p>',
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
            A.loadReminders().then(refresh);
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
        paint();
      } else {
        C.toast((res.data && res.data.error) || "保存失败", "danger");
      }
    });
  }


  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var oauthBtn = target.closest("[data-oauth-app]");
    if (oauthBtn) { openOAuthAppDialog(oauthBtn.getAttribute("data-oauth-app")); return; }
    var actionEl = target.closest("[data-action]");
    if (actionEl) {
      var action = actionEl.getAttribute("data-action");
      if (action === "add-account") { openAddAccountDialog(); return; }
      if (action === "add-feed") { openAddFeedDialog(); return; }
      if (action === "add-channel") { openAddChannelDialog(); return; }
      if (action === "add-global-rule") { openGlobalRuleDialog(); return; }
      if (action === "save-settings") { saveSettings(); return; }
    }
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
          if (res.data && res.data.ok) { C.toast(account.enabled ? "已暂停" : "已启用"); refresh(); }
          else C.toast("操作失败", "danger");
        });
      }
      return;
    }
    var accountDelete = target.closest("[data-account-delete]");
    if (accountDelete) {
      A.api("DELETE", "/api/agenda/accounts/" + encodeURIComponent(accountDelete.getAttribute("data-account-delete"))).then(function (res) {
        if (res.data && res.data.ok) { C.toast("已断开"); refresh(); }
        else C.toast("断开失败", "danger");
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
          if (res.data && res.data.ok) { C.toast("已保存"); refresh(); }
          else C.toast("保存失败", "danger");
        });
      }
      return;
    }
    var feedRevoke = target.closest("[data-feed-revoke]");
    if (feedRevoke) {
      A.api("DELETE", "/api/agenda/feeds/" + encodeURIComponent(feedRevoke.getAttribute("data-feed-revoke"))).then(function (res) {
        if (res.data && res.data.ok) { C.toast("已吊销"); state.loaded.feeds = false; loadAll().then(paint); }
        else C.toast("吊销失败", "danger");
      });
      return;
    }
    var ruleToggle = target.closest("[data-rule-toggle]");
    if (ruleToggle) {
      var rule = null;
      state.rules.forEach(function (row) { if (row.id === ruleToggle.getAttribute("data-rule-toggle")) rule = row; });
      if (rule) {
        A.api("PATCH", "/api/agenda/reminders/" + encodeURIComponent(rule.id), { enabled: !(rule.enabled === 1 || rule.enabled === true) }).then(function (res) {
          if (res.data && res.data.ok) { C.toast("规则已更新"); state.loaded.rules = false; loadAll().then(paint); }
          else C.toast("操作失败", "danger");
        });
      }
      return;
    }
    var ruleDelete = target.closest("[data-rule-delete]");
    if (ruleDelete) {
      A.api("DELETE", "/api/agenda/reminders/" + encodeURIComponent(ruleDelete.getAttribute("data-rule-delete"))).then(function (res) {
        if (res.data && res.data.ok) { C.toast("已删除规则"); state.loaded.rules = false; loadAll().then(paint); }
        else C.toast("删除失败", "danger");
      });
      return;
    }
    var channelToggle = target.closest("[data-channel-toggle]");
    if (channelToggle) {
      var channel = null;
      state.channels.forEach(function (row) { if (row.id === channelToggle.getAttribute("data-channel-toggle")) channel = row; });
      if (channel) {
        A.api("PATCH", "/api/agenda/channels/" + encodeURIComponent(channel.id), { enabled: !channel.enabled }).then(function (res) {
          if (res.data && res.data.ok) { C.toast("渠道已更新"); state.loaded.rules = false; loadAll().then(paint); }
          else C.toast("操作失败", "danger");
        });
      }
      return;
    }
    var channelDelete = target.closest("[data-channel-delete]");
    if (channelDelete) {
      A.api("DELETE", "/api/agenda/channels/" + encodeURIComponent(channelDelete.getAttribute("data-channel-delete"))).then(function (res) {
        if (res.data && res.data.ok) { C.toast("渠道已删除"); state.loaded.rules = false; loadAll().then(paint); }
        else C.toast("删除失败", "danger");
      });
      return;
    }
    var copyFeed = target.closest("[data-copy-feed]");
    if (copyFeed) {
      navigator.clipboard.writeText(copyFeed.getAttribute("data-copy-feed")).then(function () { C.toast("已复制"); });
    }
  }

  function paint() {
    if (!host || !host.isConnected) return;
    host.innerHTML = window.AgendaViews.sources() + '<div data-mail-config></div>' + oauthAppsSection();
    const box = host.querySelector("[data-mail-config]");
    A.api("GET", "/api/mail/sources").then(function (res) {
      if (!box.isConnected || !res.data.ok) return;
      const lines = (res.data.sources || []).map(function (s) {
        const name = C.escapeHtml(s.label) + (s.kind === "outlook" ? " · Outlook" : " · CloudMail");
        return '<div class="card-actions"><span>' + name + '</span>' +
          (s.kind === "outlook" ? '<button class="secondary" data-mail-auth="' + C.escapeHtml(s.id) + '">' +
            (s.status === "unauthorized" ? "授权" : "重新授权") + '</button>' : '') + '</div>';
      }).join("");
      box.innerHTML = C.section("邮件来源", "", lines + '<a href="/mail">打开邮件</a>');
      box.querySelectorAll("[data-mail-auth]").forEach(function (b) {
        b.onclick = function () {
          A.api("POST", "/api/mail/authorize", {source:b.dataset.mailAuth}).then(function (res) {
            if (res.data && res.data.authorize_url) location.assign(res.data.authorize_url);
            else C.toast((res.data && res.data.error) || "授权失败", "danger");
          }).catch(function () { C.toast("授权失败", "danger"); });
        };
      });
    }).catch(function () { box.textContent = "暂时无法读取邮件来源"; });
  }

  function mount(el) {
    if (!el) return;
    host = el;
    if (!el.dataset.agendaConfigBound) {
      el.dataset.agendaConfigBound = "1";
      el.addEventListener("click", handleClick);
    }
    paint();
    loadAll().then(paint);
  }

  window.AgendaConfig = { mount: mount };
})();
