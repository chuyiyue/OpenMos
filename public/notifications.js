/* 通知中心独立页（Roye 2026-12-27：侧栏已有入口，不再放系统设置里）。
   站内通知列表 + 事件开关 + OnPush 链接/渠道 + 接收推送，整块自
   settings.js 迁出，接口不变（/api/notifications*）。旧深链
   /settings/system/notifications 由服务端重定向到 /notifications。 */
(function () {
  var C = window.HiveCommon;
  var root = document.getElementById("notifications-root");
  if (!C || !root) return;
  var state = {
    notifyPending: true,
    notifyError: "",
    notifications: [],
    notifyUnread: 0,
    notifyEvents: [],
    onpush: null,
    onpushBase: "https://push.outtw.com",
    onpushKey: "",
    onpushChannels: null,
    onpushError: "",
    onpushStatus: "",
    onpushBusy: false,
    editing: false,
    inbound: null,
  };
  function infoHint(text) {
    return '<span class="agenda-hint" tabindex="0" role="note" data-hint="' + C.escapeHtml(text) + '" aria-label="' + C.escapeHtml(text) + '">i</span>';
  }
  var panel = null;
  var settingsReady = false;
  function openSettings() {
    if (panel) return;
    panel = C.openSidePanel({
      title: "通知设置",
      onClose: function () {
        panel = null;
        settingsReady = false;
        state.onpushKey = "";
        state.editing = false;
        state.inbound = state.onpush = null;
      },
    });
    panel.bodyEl.addEventListener("input", onInput);
    panel.bodyEl.addEventListener("change", onChange);
    panel.bodyEl.addEventListener("click", onClick);
    var current = panel;
    panel.setBody('<p class="subtle">正在加载通知设置…</p>');
    settingsRequest("GET", "/api/notifications/settings").then(function (result) {
      if (panel !== current) return;
      if (!result.data || !result.data.ok) {
        panel.setBody('<p role="alert">设置读取失败，请关闭后重新打开</p>');
        return;
      }
      settingsReady = true;
      state.onpush = result.data.onpush || null;
      state.inbound = result.data.inbound || null;
      state.onpushBase = state.onpush ? state.onpush.base_url : "https://push.outtw.com";
      state.onpushKey = state.onpush ? state.onpush.api_key : "";
      renderSettings();
    });
  }
  function renderSettings() {
    if (!panel || !settingsReady) return;
    var active = document.activeElement;
    var field = panel.bodyEl.contains(active) && active.getAttribute("data-field");
    var selection = field && [active.selectionStart, active.selectionEnd, active.selectionDirection];
    var scroll = panel.bodyEl.scrollTop;
    panel.setBody(settingsHtml());
    if (field) {
      var again = panel.bodyEl.querySelector('[data-field="' + field + '"]');
      again.focus({ preventScroll: true });
      again.setSelectionRange.apply(again, selection);
    }
    panel.bodyEl.scrollTop = scroll;
  }
  function render() {
    root.innerHTML = notificationsPanel();
    renderSettings();
  }
  // 站内通知列表 + 按事件类型开关 + OnPush 链接与渠道勾选。事件类型由
  // 服务端注册表下发，后续功能登记新类型后这里自动多一行开关。
  function fmtNotifyTime(ms) {
    var d = new Date(ms);
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function notificationsPanel() {
    var html = "";
    if (state.notifyError) html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.notifyError) + "</p>";
    html += '<div class="page-head">' +
      (state.notifyUnread ? '<span class="subtle">' + state.notifyUnread + " 条未读</span>" : "") +
      '<div class="page-head-actions">' +
      C.refreshButton('data-action="notify-refresh"', "刷新", state.notifyPending) +
      (state.notifyUnread
        ? '<button type="button" class="button secondary small" data-action="notify-read-all">全部已读</button>'
        : "") +
      '<button type="button" class="button secondary small" data-action="notify-settings">设置</button></div></div>';
    if (state.notifyPending) return html + '<p class="subtle">正在加载通知…</p>';
    if (state.notifyError && !state.notifications.length) return html;
    if (!state.notifications.length) {
      html += C.emptyState("还没有通知", "文件收集有人上传时，通知会出现在这里");
    } else {
      html += '<div class="notify-list">' + state.notifications.map(function (item) {
        var unread = !item.read_at;
        return '<div class="notify-row' + (unread ? " is-unread" : "") + '">' +
          '<div class="notify-main"><span class="notify-title">' +
          (unread ? '<span class="notify-dot" aria-label="未读"></span>' : "") +
          C.escapeHtml(item.title) + "</span>" +
          (item.body ? '<span class="subtle">' + C.escapeHtml(item.body) + "</span>" : "") +
          '<span class="subtle">' + C.escapeHtml(item.source || item.event_label || "") +
          " · " + fmtNotifyTime(item.created_at) + "</span></div>" +
          '<div class="notify-actions">' +
          (item.link ? '<a class="button secondary small" href="' + C.escapeHtml(C.safeHref(item.link)) +
            '" data-action="notify-open" data-id="' + C.escapeHtml(item.id) + '">查看</a>' : "") +
          (unread ? '<button type="button" class="button secondary small" data-action="notify-read" data-id="' +
            C.escapeHtml(item.id) + '">标为已读</button>' : "") +
          "</div></div>";
      }).join("") + "</div>";
    }

    return html;
  }
  function settingsHtml() {
    var html = state.notifyError ? '<p class="callout danger" role="alert">' + C.escapeHtml(state.notifyError) + '</p>' : "";
    html += '<div class="notify-section"><h3>事件开关</h3>' +
      state.notifyEvents.map(function (event) {
        return '<div class="notify-pref-row"><div class="notify-pref-main">' +
          "<strong>" + C.escapeHtml(event.label) + "</strong>" +
          '<span class="subtle">' + C.escapeHtml(event.source) + "</span></div>" +
          '<div class="notify-switches">' +
          '<label class="notify-switch"><input type="checkbox" data-notify-pref="' + event.key +
          '" data-pref-field="enabled"' + (event.enabled ? " checked" : "") + " /> 站内通知</label>" +
          (event.key === "onpush.inbound" ? "" :
          '<label class="notify-switch"><input type="checkbox" data-notify-pref="' + event.key +
          '" data-pref-field="channel_onpush"' + (event.channel_onpush ? " checked" : "") +
          (state.onpush ? "" : " disabled") + " /> OnPush 外发</label>") +
          "</div></div>";
      }).join("") + "</div>";

    html += '<div class="notify-section"><h3>OnPush</h3>';
    if (state.onpushError) html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.onpushError) + "</p>";
    if (state.onpushStatus) html += '<p class="callout ok">' + C.escapeHtml(state.onpushStatus) + "</p>";
    html += '<div class="form-grid">' +
      '<label>OnPush 地址<input type="text" data-field="onpushBase" value="' + C.escapeHtml(state.onpushBase) +
      '" placeholder="https://push.outtw.com" /></label>' +
      '<label>OnPush MCP 密钥<input type="text" data-secret-input data-field="onpushKey" value="' +
      C.escapeHtml(state.onpushKey) + '" placeholder="在 OnPush 的 MCP 密钥页创建（推送档即可）" /></label>' +
      '<div class="notify-actions">' +
      (state.onpush ? '<button type="button" class="secondary" data-action="reveal-onpush">查看密钥</button>' : "") +
      (state.onpushKey ? '<button type="button" class="secondary" data-action="copy-onpush">复制密钥</button>' : "") +
      '<button type="button" class="button" data-action="onpush-link"' + (state.onpushBusy ? " disabled" : "") + ">" +
      (state.onpush ? "保存并校验" : "链接 OnPush") + "</button>" +
      (state.onpush
        ? '<button type="button" class="button secondary" data-action="onpush-channels-refresh">拉取渠道</button>' +
          '<button type="button" class="button secondary" data-action="onpush-test">测试发送</button>' +
          '<button type="button" class="button secondary" data-action="onpush-unlink">断开链接</button>'
        : "") +
      "</div></div>";
    if (state.onpush) {
      if (state.onpushChannels === null) {
        html += '<p class="subtle">已链接，点「拉取渠道」选择要用的通知渠道</p>';
      } else if (!state.onpushChannels.length) {
        html += '<p class="subtle">OnPush 里还没有通知渠道，先去 OnPush 创建渠道再回来拉取</p>';
      } else {
        html += '<p class="subtle">勾选作为 OpenMos 通知渠道的 OnPush 渠道，可多选</p>' +
          '<div class="notify-channel-list">' + state.onpushChannels.map(function (channel) {
            var checked = state.onpush.channel_ids.indexOf(channel.id) >= 0;
            return '<label class="notify-channel"><input type="checkbox" data-notify-channel="' +
              C.escapeHtml(channel.id) + '"' + (checked ? " checked" : "") + " />" +
              '<span class="notify-channel-main"><strong>' + C.escapeHtml(channel.name) + "</strong>" +
              '<span class="subtle">' + C.escapeHtml(channel.type) +
              (channel.status === "active" ? "" : " · 已停用") + "</span></span></label>";
          }).join("") + "</div>";
      }
    }
    html += "</div>";

    var inbound = state.inbound || {};
    html += '<div class="notify-section"><h3>接收推送' + infoHint("把接收地址与密钥填进 OnPush 的 webhook，推送会进通知列表") + "</h3>";
    if (!inbound.configured) {
      html += '<div class="notify-actions"><button type="button" class="button" data-action="inbound-rotate">生成密钥</button></div>';
    } else {
      html += '<div class="form-grid">' +
        '<label>接收地址<span class="copy-row"><input type="text" readonly value="' + C.escapeHtml(inbound.url || "") + '" />' +
        '<button type="button" class="button secondary small icon-action" title="复制" aria-label="复制" data-action="inbound-copy" data-copy="' + C.escapeHtml(inbound.url || "") + '"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-copy"/></svg></button></span></label>' +
        '<button type="button" class="secondary" data-action="reveal-inbound">查看入站密钥</button>' +
        '<label>密钥<span class="copy-row"><input type="text" readonly data-secret-input value="' + C.escapeHtml(inbound.secret || "") + '" />' +
        '<button type="button" class="button secondary small icon-action" title="复制" aria-label="复制" data-action="inbound-copy" data-copy="' + C.escapeHtml(inbound.secret || "") + '"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-copy"/></svg></button></span></label>' +
        '<div class="notify-actions">' +
        '<label class="notify-switch"><input type="checkbox" data-inbound-enabled' + (inbound.enabled ? " checked" : "") + " /> 接收</label>" +
        '<button type="button" class="button secondary" data-action="inbound-rotate">轮换密钥</button>' +
        (inbound.last_received_at ? '<span class="subtle">最近收到 ' + fmtNotifyTime(inbound.last_received_at) + "</span>" : "") +
        "</div></div>";
    }
    html += "</div>";
    return html;
  }
  function applyNotifyState(data) {
    state.notifications = Array.isArray(data.notifications) ? data.notifications : [];
    state.notifyUnread = Number(data.unread) || 0;
    state.notifyEvents = Array.isArray(data.events) ? data.events : [];
    window.dispatchEvent(new Event("openmos:notifications-changed"));
  }
  function settingsRequest(method, path, body) {
    return C.api(method, path, body).catch(function () {
      return { data: { ok: false, error: "网络异常，请重试" } };
    });
  }
  function loadNotifications() {
    return C.api("GET", "/api/notifications").then(function (result) {
      state.notifyPending = false;
      if (result.data && result.data.ok) {
        state.notifyError = "";
        applyNotifyState(result.data);
      } else {
        state.notifyError = (result.data && result.data.error) || "通知加载失败，请点击刷新重试";
      }
      render();
    }).catch(function () {
      state.notifyPending = false;
      state.notifyError = "通知加载失败，请点击刷新重试";
      render();
    });
  }
  function onNotifyAction(action, control) {
    if (action === "notify-settings") { openSettings(); return true; }
    if (action === "notify-refresh") {
      if (state.notifyPending) return true;
      state.notifyPending = true;
      control.disabled = true;
      control.setAttribute("aria-busy", "true");
      loadNotifications().then(function () {
        if (!state.notifyError) C.toast("已刷新");
      });
      return true;
    }
    if (action === "notify-read-all") {
      C.api("POST", "/api/notifications/read-all", {}).then(function () { loadNotifications(); });
      return true;
    }
    if (action === "notify-read") {
      C.api("POST", "/api/notifications/read", { id: control.getAttribute("data-id") })
        .then(function () { loadNotifications(); });
      return true;
    }
    if (action === "notify-open") {
      // 查看即已读，但不拦跳转
      C.api("POST", "/api/notifications/read", { id: control.getAttribute("data-id") }).catch(function () {});
      return false;
    }
    if (action === "reveal-inbound" || action === "reveal-onpush") {
      var kind = action.slice(7);
      settingsRequest("POST", "/api/notifications/" + kind + "/reveal", {}).then(function (result) {
        if (!result.data || !result.data.secret) return C.toast("密钥读取失败", "danger");
        if (kind === "onpush") state.onpushKey = result.data.secret;
        else state.inbound.secret = result.data.secret;
        render();
      });
      return true;
    }
    if (action === "copy-onpush") {
      C.copyText(state.onpushKey).then(function () { C.toast("已复制"); }).catch(function () { C.toast("请手动复制密钥"); });
      return true;
    }
    if (action === "onpush-link") {
      var submittedKey = state.onpushKey;
      var submittedBase = state.onpushBase;
      state.onpushBusy = true;
      state.onpushError = "";
      state.onpushStatus = "";
      render();
      settingsRequest("PUT", "/api/notifications/onpush", {
        base_url: state.onpushBase.trim(),
        api_key: state.onpushKey.trim(),
      }).then(function (result) {
        state.onpushBusy = false;
        if (result.data && result.data.ok) {
          state.editing = submittedKey !== state.onpushKey || submittedBase !== state.onpushBase;
          state.onpush = result.data.onpush;
          state.onpushChannels = result.data.channels || [];
          state.onpushStatus = "已链接 OnPush，拉到 " + state.onpushChannels.length + " 个渠道，勾选要用的即可";
          loadNotifications();
        } else {
          state.onpushError = (result.data && result.data.error) || "链接失败";
          render();
        }
      }).catch(function () {
        state.onpushBusy = false;
        state.onpushError = "链接失败";
        render();
      });
      return true;
    }
    if (action === "onpush-channels-refresh") {
      settingsRequest("GET", "/api/notifications/onpush/channels").then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushChannels = result.data.channels || [];
          state.onpushStatus = "已拉取 " + state.onpushChannels.length + " 个渠道";
          if (state.onpush) state.onpush.channel_ids = result.data.channel_ids || [];
          state.onpushError = "";
        } else {
          state.onpushError = (result.data && result.data.error) || "渠道拉取失败";
        }
        render();
      });
      return true;
    }
    if (action === "onpush-test") {
      settingsRequest("POST", "/api/notifications/onpush/test", {}).then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushStatus = "测试通知已发送，看看勾选渠道收到没有";
          state.onpushError = "";
        } else {
          state.onpushError = (result.data && result.data.error) || "测试发送失败";
          state.onpushStatus = "";
        }
        render();
      });
      return true;
    }
    if (action === "inbound-rotate") {
      var rotate = function () {
        settingsRequest("POST", "/api/notifications/inbound/rotate", {}).then(function (result) {
          if (result.data && result.data.ok) {
            state.inbound = result.data.inbound;
            state.onpushStatus = "接收密钥已生成，旧密钥已失效";
            state.onpushError = "";
          } else state.onpushError = (result.data && result.data.error) || "生成失败";
          render();
        });
      };
      if (state.inbound && state.inbound.configured) {
        C.askConfirm({
          title: "轮换接收密钥",
          text: "旧密钥立即失效，OnPush 那边要换新密钥",
          confirmLabel: "轮换接收密钥",
          onConfirm: rotate,
        });
      } else rotate();
      return true;
    }
    if (action === "inbound-copy") {
      var text = control.getAttribute("data-copy") || "";
      C.copyText(text).then(function () { C.toast("已复制"); }, function () { C.toast("复制失败", "danger"); });
      return true;
    }
    if (action === "onpush-unlink") {
      C.askConfirm({
        title: "断开 OnPush 链接",
        text: "断开后通知只留站内，不再经 OnPush 外发",
        confirmLabel: "断开 OnPush",
        danger: true,
        onConfirm: function () {
          settingsRequest("DELETE", "/api/notifications/onpush").then(function (result) {
            if (!result.data || !result.data.ok) {
              C.toast((result.data && result.data.error) || "断开失败", "danger");
              return;
            }
            state.editing = false;
            state.onpush = null;
            state.onpushChannels = null;
            state.onpushKey = "";
            state.onpushStatus = "";
            loadNotifications();
          });
        },
      });
      return true;
    }
    return false;
  }


  function onInput(event) {
    var field = event.target.getAttribute && event.target.getAttribute("data-field");
    if (field && Object.prototype.hasOwnProperty.call(state, field)) {
      state[field] = event.target.value;
      state.editing = true;
    }
  }
  function onClick(event) {
    var control = event.target.closest ? event.target.closest("[data-action]") : null;
    if (!control) return;
    onNotifyAction(control.getAttribute("data-action"), control);
  }
  function onChange(event) {
    var pref = event.target.closest ? event.target.closest("[data-notify-pref]") : null;
    if (pref) {
      var payload = { event_type: pref.getAttribute("data-notify-pref") };
      payload[pref.getAttribute("data-pref-field")] = pref.checked;
      settingsRequest("PUT", "/api/notifications/prefs", payload).then(function (result) {
        if (!(result.data && result.data.ok)) {
          C.toast((result.data && result.data.error) || "开关保存失败", "danger");
        }
        loadNotifications();
      });
      return;
    }
    var inboundToggle = event.target.closest ? event.target.closest("[data-inbound-enabled]") : null;
    if (inboundToggle) {
      settingsRequest("PUT", "/api/notifications/inbound", { enabled: inboundToggle.checked }).then(function (result) {
        if (result.data && result.data.ok) state.inbound = result.data.inbound;
        else C.toast((result.data && result.data.error) || "开关保存失败", "danger");
        render();
      });
      return;
    }
    var channel = event.target.closest ? event.target.closest("[data-notify-channel]") : null;
    if (channel && state.onpush) {
      var ids = state.onpush.channel_ids.slice();
      var channelId = channel.getAttribute("data-notify-channel");
      if (channel.checked && ids.indexOf(channelId) < 0) ids.push(channelId);
      if (!channel.checked) ids = ids.filter(function (id) { return id !== channelId; });
      var previous = state.onpush.channel_ids;
      state.onpush.channel_ids = ids;
      settingsRequest("PUT", "/api/notifications/onpush/channels", { channel_ids: ids }).then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushStatus = ids.length ? "已选 " + ids.length + " 个通知渠道" : "未选渠道，通知只留站内";
          state.onpushError = "";
        } else {
          if (state.onpush) state.onpush.channel_ids = previous;
          state.onpushStatus = "";
          state.onpushError = (result.data && result.data.error) || "渠道保存失败";
        }
        render();
      });
    }
  }
  root.addEventListener("click", onClick);
  C.mount();
  render();
  loadNotifications();
})();
