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
    inbound: null,
  };
  function infoHint(text) {
    return '<span class="agenda-hint" tabindex="0" role="note" data-hint="' + C.escapeHtml(text) + '" aria-label="' + C.escapeHtml(text) + '">i</span>';
  }
  function render() {
    var active = document.activeElement;
    var field = active && active.getAttribute ? active.getAttribute("data-field") : "";
    var pos = active && typeof active.selectionStart === "number" ? active.selectionStart : null;
    root.innerHTML = notificationsPanel();
    if (field) {
      var again = root.querySelector('[data-field="' + field + '"]');
      if (again && again.focus) {
        again.focus();
        if (pos != null && again.setSelectionRange) again.setSelectionRange(Math.min(pos, again.value.length), Math.min(pos, again.value.length));
      }
    }
  }
  // 站内通知列表 + 按事件类型开关 + OnPush 链接与渠道勾选。事件类型由
  // 服务端注册表下发，后续功能登记新类型后这里自动多一行开关。
  function fmtNotifyTime(ms) {
    var d = new Date(ms);
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function notificationsPanel() {
    if (state.notifyPending) return '<p class="subtle">正在加载通知…</p>';
    var html = "";
    if (state.notifyError) html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.notifyError) + "</p>";
    html += '<div class="notify-head"><h3>通知' +
      (state.notifyUnread ? "（" + state.notifyUnread + " 条未读）" : "") + "</h3>" +
      '<div class="notify-actions">' +
      '<button type="button" class="button secondary small" data-action="notify-refresh">刷新</button>' +
      (state.notifyUnread
        ? '<button type="button" class="button secondary small" data-action="notify-read-all">全部已读</button>'
        : "") +
      "</div></div>";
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
          (item.link ? '<a class="button secondary small" href="' + C.escapeHtml(item.link) +
            '" data-action="notify-open" data-id="' + item.id + '">查看</a>' : "") +
          (unread ? '<button type="button" class="button secondary small" data-action="notify-read" data-id="' +
            item.id + '">标为已读</button>' : "") +
          "</div></div>";
      }).join("") + "</div>";
    }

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
    html += '<div class="notify-section"><h3>接收推送' + infoHint("把接收地址与密钥填进 OnPush 的 webhook，推送会进上面的通知列表") + "</h3>";
    if (!inbound.configured) {
      html += '<div class="notify-actions"><button type="button" class="button" data-action="inbound-rotate">生成密钥</button></div>';
    } else {
      html += '<div class="form-grid">' +
        '<label>接收地址<span class="copy-row"><input type="text" readonly value="' + C.escapeHtml(inbound.url || "") + '" />' +
        '<button type="button" class="button secondary small" data-action="inbound-copy" data-copy="' + C.escapeHtml(inbound.url || "") + '">复制</button></span></label>' +
        '<label>密钥<span class="copy-row"><input type="text" readonly data-secret-input value="' + C.escapeHtml(inbound.secret || "") + '" />' +
        '<button type="button" class="button secondary small" data-action="inbound-copy" data-copy="' + C.escapeHtml(inbound.secret || "") + '">复制</button></span></label>' +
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
    state.onpush = data.onpush || null;
    state.inbound = data.inbound || null;
    if (state.onpush) {
      state.onpushBase = state.onpush.base_url || "";
      state.onpushKey = state.onpush.api_key || "";
    }
    window.dispatchEvent(new Event("openmos:notifications-changed"));
  }
  function loadNotifications() {
    return C.api("GET", "/api/notifications").then(function (result) {
      state.notifyPending = false;
      if (result.data && result.data.ok) {
        state.notifyError = "";
        applyNotifyState(result.data);
      } else {
        state.notifyError = (result.data && result.data.error) || "通知加载失败";
      }
      render();
    }).catch(function () {
      state.notifyPending = false;
      state.notifyError = "通知加载失败";
      render();
    });
  }
  function onNotifyAction(action, control) {
    if (action === "notify-refresh") { loadNotifications(); return true; }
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
    if (action === "onpush-link") {
      state.onpushBusy = true;
      state.onpushError = "";
      state.onpushStatus = "";
      render();
      C.api("PUT", "/api/notifications/onpush", {
        base_url: state.onpushBase.trim(),
        api_key: state.onpushKey.trim(),
      }).then(function (result) {
        state.onpushBusy = false;
        if (result.data && result.data.ok) {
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
      C.api("GET", "/api/notifications/onpush/channels").then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushChannels = result.data.channels || [];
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
      C.api("POST", "/api/notifications/onpush/test", {}).then(function (result) {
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
        C.api("POST", "/api/notifications/inbound/rotate", {}).then(function (result) {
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
          confirmLabel: "轮换",
          onConfirm: rotate,
        });
      } else rotate();
      return true;
    }
    if (action === "inbound-copy") {
      var text = control.getAttribute("data-copy") || "";
      if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(function () { toast("已复制"); }, function () {});
      }
      return true;
    }
    if (action === "onpush-unlink") {
      C.askConfirm({
        title: "断开 OnPush 链接",
        text: "断开后通知只留站内，不再经 OnPush 外发",
        confirmLabel: "断开",
        danger: true,
        onConfirm: function () {
          C.api("DELETE", "/api/notifications/onpush").then(function () {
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


  root.addEventListener("input", function (event) {
    var field = event.target.getAttribute && event.target.getAttribute("data-field");
    if (field && Object.prototype.hasOwnProperty.call(state, field)) state[field] = event.target.value;
  });
  root.addEventListener("click", function (event) {
    var control = event.target.closest ? event.target.closest("[data-action]") : null;
    if (!control) return;
    onNotifyAction(control.getAttribute("data-action"), control);
  });
  root.addEventListener("change", function (event) {
    var pref = event.target.closest ? event.target.closest("[data-notify-pref]") : null;
    if (pref) {
      var payload = { event_type: pref.getAttribute("data-notify-pref") };
      payload[pref.getAttribute("data-pref-field")] = pref.checked;
      C.api("PUT", "/api/notifications/prefs", payload).then(function (result) {
        if (!(result.data && result.data.ok)) {
          state.notifyError = (result.data && result.data.error) || "开关保存失败";
        }
        loadNotifications();
      });
      return;
    }
    var inboundToggle = event.target.closest ? event.target.closest("[data-inbound-enabled]") : null;
    if (inboundToggle) {
      C.api("PUT", "/api/notifications/inbound", { enabled: inboundToggle.checked }).then(function (result) {
        if (result.data && result.data.ok) state.inbound = result.data.inbound;
        else state.notifyError = (result.data && result.data.error) || "开关保存失败";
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
      state.onpush.channel_ids = ids;
      C.api("PUT", "/api/notifications/onpush/channels", { channel_ids: ids }).then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushStatus = ids.length ? "已选 " + ids.length + " 个通知渠道" : "未选渠道，通知只留站内";
          state.onpushError = "";
        } else {
          state.onpushError = (result.data && result.data.error) || "渠道保存失败";
        }
        render();
      });
    }
  });
  C.mount();
  render();
  loadNotifications();
})();
