// DOM helpers shared by the shell and the page scripts.
// Session helpers talk to /api/auth/me and /api/auth/logout.
(function () {
  var STATUS = {
    online: ["ok", "在线"],
    syncing: ["warn", "同步中"],
    idle: ["idle", "空闲"],
    offline: ["danger", "离线"],
    running: ["ok", "运行中"],
    paused: ["idle", "已暂停"],
    queued: ["warn", "排队"],
    active: ["ok", "进行中"],
    done: ["ok", "已完成"],
    enabled: ["ok", "已启用"],
    disabled: ["idle", "已停用"],
    synced: ["ok", "已同步"],
    stored: ["ok", "已保管"],
    stopped: ["danger", "已停止"],
    error: ["danger", "运行异常"],
    creating: ["warn", "创建中"],
    starting: ["warn", "启动中"],
    stopping: ["warn", "停止中"],
    suspending: ["warn", "暂停中"],
    suspended: ["idle", "已暂停"],
    resuming: ["warn", "恢复中"],
    deleting: ["warn", "删除中"],
    deleted: ["idle", "已删除"],
  };

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Trimmed value of a named field inside a dialog form.
  function val(ctrl, name) {
    var el = ctrl.form.querySelector("[name=\"" + name + "\"]");
    return el ? el.value.trim() : "";
  }

  // Visible form is four bullets, a space, and the last four characters.
  function statusMeta(status) {
    return STATUS[status] || ["idle", String(status || "")];
  }

  function statusPill(status) {
    var meta = statusMeta(status);
    return '<span class="status-indicator" data-status="' + meta[0] + '">' + escapeHtml(meta[1]) + "</span>";
  }

  // 全站空状态共用：居中插画 + 短文案。加载中不配插画（不是空）。
  var EMPTY_ART =
    '<svg class="empty-art" viewBox="0 0 96 72" aria-hidden="true" fill="none">' +
    '<rect x="14" y="10" width="68" height="52" rx="10" fill="var(--bg-sunken)"/>' +
    '<path d="M14 44h20l5 8h18l5-8h20v8a10 10 0 0 1-10 10H24a10 10 0 0 1-10-10v-8Z" fill="var(--surface-hover)"/>' +
    '<circle cx="48" cy="30" r="9" fill="var(--panel-bg)"/>' +
    '<path d="M43 30h10M48 25v10" stroke="var(--text-3)" stroke-width="2" stroke-linecap="round"/>' +
    "</svg>";

  // actionHtml 只放接真实已有行为的下一步按钮（如空状态的添加入口）
  function emptyState(title, text, actionHtml) {
    var loading = /正在|稍等|马上/.test(String(title || ""));
    return '<div class="empty-state' + (loading ? " is-loading" : "") + '">' +
      (loading ? "" : EMPTY_ART) +
      '<p class="empty-title">' + escapeHtml(title) + "</p>" +
      (text ? "<p>" + escapeHtml(text) + "</p>" : "") +
      (actionHtml ? '<div class="empty-action">' + actionHtml + "</div>" : "") + "</div>";
  }

  // 上传浮层（右下角）：文件名 + 逐个进度，多文件排队，成功/失败有反馈。
  // 调用方逐个 add 并 update；done/error 停留几秒后自动收起。
  function uploadTray() {
    var host = document.querySelector(".upload-tray");
    if (!host) {
      host = document.createElement("div");
      host.className = "upload-tray";
      host.setAttribute("role", "status");
      host.setAttribute("aria-label", "上传进度");
      document.body.append(host);
    }
    function row(item) {
      var el = host.querySelector('[data-upload-id="' + item.id + '"]');
      if (!el) {
        el = document.createElement("div");
        el.className = "upload-item";
        el.setAttribute("data-upload-id", item.id);
        el.innerHTML =
          '<div class="upload-item-head"><span class="upload-name"></span>' +
          '<span class="upload-status"></span></div>' +
          '<div class="storage-bar"><span></span></div>';
        host.append(el);
      }
      el.className = "upload-item is-" + item.state;
      el.querySelector(".upload-name").textContent = item.name;
      el.querySelector(".upload-status").textContent =
        item.state === "done" ? "已上传"
        : item.state === "error" ? (item.error || "上传失败")
        : item.state === "uploading" ? item.progress + "%"
        : "排队中";
      el.querySelector(".storage-bar > span").style.width =
        (item.state === "done" ? 100 : item.progress || 0) + "%";
      if ((item.state === "done" || item.state === "error") && !el.__uploadTimer) {
        el.__uploadTimer = window.setTimeout(function () {
          el.remove();
          if (!host.children.length) host.remove();
        }, item.state === "done" ? 3500 : 7000);
      }
      return el;
    }
    return { update: row };
  }

  var SECTION_ICONS = {
    "最近动态": "pulse", "告警": "bell", "调用记录": "calls", "系统日志": "log",
    "日历": "calendar", "待办": "tasks", "今日安排": "calendar", "近期安排": "clock",
    "逾期待办": "tasks", "重要日期": "star", "设备": "monitor", "服务": "plug",
    "共享信息": "shared-info", "置顶": "pin", "模型用量": "chart",
    "数据源": "storage", "日历与清单": "list", "账户": "user",
    "Auth 验证码": "lock", "密码管理器连接": "key", "回收站": "trash",
  };

  function section(title, hint, body, actionsHtml, icon) {
    icon = icon || SECTION_ICONS[title];
    var count = /^\d+\s*(?:个|条|份|项|台)$/.test(hint || "");
    return '<section class="panel" aria-label="' + escapeHtml(title) + '">' +
      '<header class="section-head"><div class="section-title">' +
      (icon ? iconSvg(icon) : "") +
      "<h2>" + escapeHtml(title) + "</h2>" +
      (count ? badge(hint) : "") +
      '</div>' +
      (hint && !count ? '<p class="subtle">' + escapeHtml(hint) + "</p>" : "") +
      (actionsHtml ? '<div class="section-actions">' + actionsHtml + "</div>" : "") +
      "</header>" + body + "</section>";
  }

  // Top action row shared by list pages and by every tab inside a section:
  // one primary add button plus a secondary group button (labelled as the
  // group-management entry by default; it opens the openGroupManager
  // panel), same spot and same markup everywhere. Actions are data-action
  // values handled by the click delegation of the page.
  function addBar(options) {
    options = options || {};
    return (
      '<div class="add-bar"><button type="button" class="secondary add-group-button" data-action="' +
      escapeHtml(options.groupAction || "add-group") +
      '">' +
      iconSvg("folder") +
      escapeHtml(options.groupLabel || "分组") +
      '</button><button type="button" class="add-button" data-action="' +
      escapeHtml(options.addAction || "add") +
      '"' +
      (options.addTitle ? ' aria-label="' + escapeHtml(options.addTitle) + '" title="' + escapeHtml(options.addTitle) + '"' : "") +
      ">" +
      iconSvg("plus") +
      escapeHtml(options.addLabel || "添加") +
      "</button></div>"
    );
  }

  // List-page toolbar search: sits in the page-head row, left of the
  // right-aligned actions, so search and buttons share one row on both
  // desktop and mobile. dataAttr is the page's own hook (e.g.
  // data-project-search); extraClass keeps page-specific styling hooks.
  function pageSearch(options) {
    options = options || {};
    var label = options.label || options.placeholder || "搜索";
    return (
      '<input type="search" class="page-head-search' +
      (options.extraClass ? " " + escapeHtml(options.extraClass) : "") +
      '"' +
      (options.dataAttr ? " " + escapeHtml(options.dataAttr) : "") +
      (options.headTab ? ' data-head-search="' + escapeHtml(options.headTab) + '"' : "") +
      (options.hidden ? " hidden" : "") +
      ' aria-label="' + escapeHtml(label) +
      '" placeholder="' + escapeHtml(options.placeholder || label) +
      '" autocomplete="off" value="' + escapeHtml(options.value || "") + '">'
    );
  }

  // Group picker used by create/edit dialogs: blank value means ungrouped.
  // Toast bubbles, SMSinBox style: stacked bottom-right, auto-dismiss,
  // click to dismiss sooner. When a native dialog is open the bubble is
  // hosted inside it so it stays in the top layer with the dialog.
  function toast(message, tone) {
    if (!message) return;
    var host = document.querySelector("dialog[open]") || document.body;
    var box = null;
    for (var i = 0; i < host.children.length; i++) {
      if (host.children[i].classList && host.children[i].classList.contains("toasts")) box = host.children[i];
    }
    if (!box) {
      box = document.createElement("div");
      box.className = "toasts";
      box.setAttribute("aria-live", "polite");
      host.append(box);
    }
    var el = document.createElement("div");
    el.className = "toast" + (tone === "danger" ? " is-danger" : "");
    var span = document.createElement("span");
    span.textContent = message;
    el.append(span);
    box.append(el);
    var gone = false;
    function dismiss() {
      if (gone) return;
      gone = true;
      el.classList.add("is-out");
      window.setTimeout(function () {
        el.remove();
      }, 260);
    }
    el.addEventListener("click", dismiss);
    window.setTimeout(dismiss, tone === "danger" ? 5200 : 3600);
  }

  function groupSelect(name, groups, current) {
    var html =
      '<select data-field="' +
      escapeHtml(name) +
      '" name="' +
      escapeHtml(name) +
      '"><option value=""' +
      (!current ? " selected" : "") +
      ">未分组</option>";
    (groups || []).forEach(function (group) {
      html +=
        '<option value="' +
        escapeHtml(group.id) +
        '"' +
        (group.id === current ? " selected" : "") +
        ">" +
        escapeHtml(group.name) +
        "</option>";
    });
    return html + "</select>";
  }

  // Renders items bucketed into group sections (group order as given),
  // ungrouped items last. Group sections always render, even when empty;
  // group management itself (sort / rename / delete / create) lives in the
  // openGroupManager panel behind each page's group button. The ungrouped
  // section renders when it has items or when there are no groups at all.
  // options: { groups, items, groupOf, renderItem, groupActions,
  //            ungroupedTitle, emptyGroupText, emptyTitle, emptyText }
  function groupedSections(options) {
    var groups = options.groups || [];
    var buckets = {};
    groups.forEach(function (group) {
      buckets[group.id] = [];
    });
    var loose = [];
    (options.items || []).forEach(function (item) {
      var gid = options.groupOf(item);
      if (gid && Object.prototype.hasOwnProperty.call(buckets, gid)) buckets[gid].push(item);
      else loose.push(item);
    });
    var html = "";
    groups.forEach(function (group) {
      var members = buckets[group.id];
      var body = members.length
        ? (options.cardGrid ? cardList : list)(members.map(options.renderItem).join(""))
        : emptyState("还没有成员", options.emptyGroupText || "添加时选择这个分组即可归入");
      html += section(
        group.name,
        members.length + " 个",
        body,
        options.groupActions ? options.groupActions(group) : "",
        "folder",
      );
    });
    if (loose.length || !groups.length) {
      var looseBody = loose.length
        ? (options.cardGrid ? cardList : list)(loose.map(options.renderItem).join(""))
        : emptyState(options.emptyTitle || "暂无内容", options.emptyText || "");
      html += looseBody;
    }
    return html;
  }

  function badge(label, tone) {
    return '<span class="badge' + (tone ? " is-" + tone : "") + '">' + escapeHtml(label) + "</span>";
  }

  // Prefer the server's error string. fallback is only for an empty body.
  function explain(value, fallback) {
    if (typeof value === "string" && value.trim()) return value.trim();
    return fallback || "操作失败，请稍后重试";
  }

  function facts(pairs) {
    if (!pairs || !pairs.length) return "";
    return (
      '<dl class="kv">' +
      pairs
        .map(function (pair) {
          return "<div><dt>" + escapeHtml(pair[0]) + "</dt><dd>" + pair[1] + "</dd></div>";
        })
        .join("") +
      "</dl>"
    );
  }

  // ---- Card structure (SMSinBox device-card layout) ----
  // A card is one column: a head row (icon, big name, type capsule, status,
  // optional corner control), an optional lede/extra, a two-column
  // label-over-value meta grid, and an equal-width outline button row for
  // direct actions. The head + meta area is the card info zone: when
  // options.manage is set it becomes the click target (focusable, Enter /
  // Space friendly) that opens the item management dialog. Management
  // itself never lives inside the card any more.
  function iconSvg(name) {
    return (
      "<svg class=\"icon record-icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><use href=\"/icons.svg#icon-" +
      escapeHtml(name) +
      "\"/></svg>"
    );
  }

  // ---- Agent avatars ----
  // One render rule everywhere an Agent avatar appears: an uploaded image
  // or an external image link wins, then the library icon, then the
  // default bot icon. The three sources are mutually exclusive (the
  // server clears the others whenever one is set).
  var avatarStylesDone = false;
  function ensureAvatarStyles() {
    if (avatarStylesDone) return;
    avatarStylesDone = true;
    var style = document.createElement("style");
    style.id = "hive-avatar-styles";
    style.textContent = [
      ".agent-avatar-img{object-fit:cover;border-radius:26%}",
      ".agent-avatar-tile{display:inline-grid;place-items:center;width:36px;height:36px;flex:none;border-radius:var(--r-md);background:var(--bg-sunken);overflow:hidden}",
      ".agent-avatar-tile img.agent-avatar-img{width:100%;height:100%;object-fit:cover;display:block;border-radius:0}",
      ".agent-avatar-tile svg{width:20px;height:20px}",
      ".manage-avatar-btn{position:relative;overflow:hidden;display:grid;place-items:center;width:44px;height:44px;padding:0;border:0;border-radius:var(--r-md);background:var(--bg-sunken);color:var(--text-2);cursor:pointer}",
      ".manage-avatar-btn:hover{box-shadow:0 0 0 2px var(--text)}",
      ".manage-avatar-btn .icon{width:24px;height:24px}",
      ".manage-avatar-btn img.agent-avatar-img{width:44px;height:44px;border-radius:inherit;object-fit:cover;display:block}",
      ".manage-avatar-edit{position:absolute;inset:0;display:grid;place-items:center;background:color-mix(in srgb, var(--text) 45%, transparent);color:var(--bg);opacity:0;pointer-events:none;transition:opacity var(--dur-base) var(--ease)}",
      ".manage-avatar-btn:hover .manage-avatar-edit,.manage-avatar-btn:focus-visible .manage-avatar-edit{opacity:1}",
      ".manage-avatar-edit .icon{width:18px;height:18px}",
      ".avatar-search-label{display:block}",
      ".avatar-search-label input{width:100%;margin-top:6px}",
      ".avatar-cat{margin:16px 0 8px;font-size:var(--fs-sm);font-weight:600;color:var(--text-2)}",
      ".avatar-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(62px,1fr));gap:8px}",
      ".avatar-cell{display:flex;flex-direction:column;align-items:center;gap:5px;padding:10px 2px 8px;border:1px solid var(--border);border-radius:var(--r-md);background:var(--surface);color:var(--text-2);cursor:pointer;font-size:var(--fs-xs);line-height:1.2}",
      ".avatar-cell:hover{border-color:var(--border-strong);color:var(--text)}",
      ".avatar-cell.is-current{border-color:var(--text);box-shadow:0 0 0 1px var(--text);color:var(--text)}",
      ".avatar-cell .icon{width:28px;height:28px}",
      ".avatar-picker-preview{display:grid;place-items:center;padding:14px 0 6px}",
      ".avatar-picker-preview img{display:block;width:96px;height:96px;border-radius:var(--r-lg);object-fit:cover;border:1px solid var(--border)}",
      ".avatar-picker-foot{margin-top:18px;justify-content:space-between}",
    ].join("\n");
    document.head.append(style);
  }

  function agentAvatarSrc(agent) {
    if (!agent) return "";
    if (agent.has_custom_avatar) return "/api/agents/" + encodeURIComponent(agent.id) + "/avatar";
    if (agent.avatar_url) return String(agent.avatar_url);
    return "";
  }

  function agentAvatarHtml(agent, cls) {
    ensureAvatarStyles();
    var src = agentAvatarSrc(agent);
    if (src) {
      return "<img class=\"" + cls + " agent-avatar-img\" src=\"" + escapeHtml(src) + "\" alt=\"\" loading=\"lazy\" />";
    }
    var symbol = agent && agent.avatar_icon ? "avatar-" + agent.avatar_icon : "icon-bot";
    return (
      "<svg class=\"" + cls + "\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><use href=\"/icons.svg#" +
      escapeHtml(symbol) +
      "\"></use></svg>"
    );
  }

  function metaGrid(pairs) {
    if (!pairs || !pairs.length) return "";
    return (
      "<dl class=\"card-meta\">" +
      pairs
        .map(function (pair) {
          var date = /^(?:创建时间|更新时间|到期时间|最后活动|最近调用)$/.test(pair[0]);
          return (date ? "<div data-date-fact>" : "<div>") + "<dt>" + escapeHtml(pair[0]) + "</dt><dd>" + pair[1] + "</dd></div>";
        })
        .join("") +
      "</dl>"
    );
  }

  function record(options) {
    var idAttr = options.id ? " id=\"" + escapeHtml(options.id) + "\"" : "";
    var zoneAttrs = options.manage
      ? " data-manage=\"" +
        escapeHtml(options.manage) +
        "\" tabindex=\"0\" role=\"button\" aria-haspopup=\"dialog\" aria-label=\"" +
        escapeHtml("管理：" + (options.title || "")) +
        "\""
      : "";
    var head =
      "<div class=\"record-head\">" +
      (options.iconHtml ? options.iconHtml : options.icon ? iconSvg(options.icon) : "") +
      "<h3 class=\"record-name\">" +
      escapeHtml(options.title) +
      "</h3>" +
      (options.pillHtml ? '<span class="badge">' + options.pillHtml + "</span>" : options.pill ? badge(options.pill) : "") +
      (options.statusHtml ? options.statusHtml : options.status ? statusPill(options.status) : "") +
      (options.corner ? "<span class=\"record-corner\">" + options.corner + "</span>" : "") +
      "</div>";
    return (
      "<article class=\"record" + (options.className ? " " + escapeHtml(options.className) : "") + "\"" +
      idAttr +
      "><div class=\"record-info\"" +
      zoneAttrs +
      ">" +
      head +
      (options.lede ? "<p class=\"lede\">" + escapeHtml(options.lede) + "</p>" : "") +
      (options.extra || "") +
      (options.primary ? '<div class="record-stats"><p class="record-primary">' + escapeHtml(options.primary.value) +
        ' <span class="subtle">' + escapeHtml(options.primary.label) + "</span></p>" +
        (options.primary.sideLabel ? '<p class="record-stat-side"><span>' + escapeHtml(options.primary.sideLabel) +
          "</span><strong>" + escapeHtml(options.primary.sideValue || "") + "</strong></p>" : "") + "</div>" : "") +
      metaGrid(options.facts || []) +
      "</div>" +
      (options.actions ? "<div class=\"card-actions\">" + options.actions + "</div>" : "") +
      "</article>"
    );
  }

  // ---- Overlay containers for secondary (management) content ----
  // Two shared shells, both a modal <dialog> appended to <body> so a page
  // render() never destroys them: a centered floating dialog (card and row
  // management) and a right-hand slide-over panel (sidebar Agent detail).
  // Pages fill the body, wire their own delegated handlers onto ctrl.dialog
  // (the mcp-skills wireDialog pattern), and use ctrl.confirmSlot as the
  // askConfirm anchor for flows started inside.
  var confirmedDelete = new WeakSet();
  var confirmingAction = null;
  var pendingDeletes = new Map();

  document.addEventListener("click", function (event) {
    if (!(event.target instanceof Element)) return;
    var button = event.target.closest("[data-confirm-delete]");
    if (!button || confirmedDelete.delete(button)) return;
    event.preventDefault();
    event.stopPropagation();
    var container = button.closest("[data-manage], .session-row, .record") || button.closest("dialog");
    var heading = container && container.querySelector("h1, h2, h3, .manage-title, .record-title");
    var target = button.getAttribute("data-delete-name") || (heading && heading.textContent.trim());
    var action = button.textContent.trim() || "删除";
    askConfirm({
      title: target ? action + "「" + target + "」" : action,
      text: button.getAttribute("data-delete-effect") || "此操作无法撤销",
      confirmLabel: button.getAttribute("data-delete-label") || action,
      danger: true,
      onConfirm: function () {
        if (!button.isConnected) return;
        confirmedDelete.add(button);
        button.click();
        confirmedDelete.delete(button);
      },
    });
  }, true);

  var currentOverlay = null;

  var CLOSE_ICON =
    "<svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\"><path d=\"M6 6l12 12M18 6L6 18\"/></svg>";

  // ---- 自动填充防护（登录后全站；登录页 body.auth-body 整体跳过）----
  // 浏览器/密码管理器会把保存的登录密码误填进登录后页面的普通输入框
  // （保险库验证码页签的搜索框中招过），按字段分两类统一处理，
  // 与 MiSub 令牌框（machines.js 的 data-misub-token）同一口径：
  // - 普通字段：未显式设置时补 autocomplete="off"，并加密码管理器
  //   忽略标记（data-1p-ignore / data-lpignore / data-bwignore）
  // - 凭据字段（type="password"，或带 data-secret-input 的文本框/文本域）：
  //   忽略标记 + autocomplete="new-password"（源码写明 current-password /
  //   one-time-code 的保留其语义）+ 默认 readonly 锁；首次聚焦/点按时
  //   由下面的文档级监听解锁。源码已带 readonly 的字段（MiSub 令牌框、
  //   验证码显示密钥）不接管解锁，保持其原有行为
  var AUTOFILL_SKIP_TYPES = {
    hidden: 1, checkbox: 1, radio: 1, file: 1, submit: 1, button: 1,
    reset: 1, image: 1, range: 1, color: 1, date: 1, time: 1, month: 1,
    week: 1, "datetime-local": 1,
  };

  function isLoginSurface(el) {
    if (document.body && document.body.classList.contains("auth-body")) return true;
    return !!(el && el.closest && el.closest("#login-form, #totp-form"));
  }

  function refreshButton(attrs, label, busy) {
    return '<button type="button" class="button secondary refresh-btn" ' + attrs +
      ' title="' + escapeHtml(label) + '" aria-label="' + escapeHtml(label) + '"' +
      (busy ? ' disabled aria-busy="true"' : '') + '>' + iconSvg("refresh") + '</button>';
  }

  function secretEye(field) {
    if (field.parentElement && field.parentElement.classList.contains("secret-field")) return;
    if (!field.parentNode) return;
    var wrap = document.createElement("span");
    wrap.className = "secret-field";
    var eye = document.createElement("button");
    eye.type = "button";
    eye.className = "secret-eye";
    if (field.id === "password") eye.id = "password-toggle";
    field.before(wrap);
    wrap.append(field, eye);
    function reveal(show) {
      if (field.tagName === "INPUT") field.type = show ? "text" : "password";
      else field.classList.toggle("secret-masked", !show);
      eye.title = show ? "隐藏密码" : "显示密码";
      eye.setAttribute("aria-label", eye.title);
      eye.setAttribute("aria-pressed", String(show));
      eye.innerHTML = iconSvg(show ? "eye-off" : "eye");
    }
    reveal(field.hasAttribute("data-secret-visible"));
    eye.addEventListener("mousedown", function (event) { event.preventDefault(); });
    eye.addEventListener("click", function () {
      var start = field.selectionStart, end = field.selectionEnd;
      reveal(eye.getAttribute("aria-pressed") !== "true");
      field.focus({ preventScroll: true });
      field.setSelectionRange(start, end);
    });
  }

  function hardenInput(el) {
    if (!el || el.hasAttribute("data-autofill-done")) return;
    var tag = el.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") return;
    if (el.matches('input[type="password"], [data-secret-input]')) secretEye(el);
    if (isLoginSurface(el)) return;
    var type = tag === "INPUT" ? (el.getAttribute("type") || "text").toLowerCase() : "textarea";
    if (AUTOFILL_SKIP_TYPES[type]) {
      el.setAttribute("data-autofill-done", "skip");
      return;
    }
    el.setAttribute("data-autofill-done", "1");
    if (!el.hasAttribute("data-1p-ignore")) el.setAttribute("data-1p-ignore", "true");
    if (!el.hasAttribute("data-lpignore")) el.setAttribute("data-lpignore", "true");
    if (!el.hasAttribute("data-bwignore")) el.setAttribute("data-bwignore", "true");
    var isSecret = type === "password" || el.hasAttribute("data-secret-input");
    if (isSecret) {
      var ac = el.getAttribute("autocomplete");
      if (tag === "INPUT" && ac !== "current-password" && ac !== "one-time-code") {
        el.setAttribute("autocomplete", "new-password");
      }
      if (!el.hasAttribute("readonly")) {
        el.setAttribute("readonly", "");
        el.setAttribute("data-autofill-lock", "1");
      }
    } else if (!el.hasAttribute("autocomplete")) {
      el.setAttribute("autocomplete", "off");
    }
  }

  function hardenInputs(root) {
    if (!root) return;
    if (root.nodeType === 1) hardenInput(root);
    if (!root.querySelectorAll) return;
    var nodes = root.querySelectorAll("input, textarea");
    for (var i = 0; i < nodes.length; i++) hardenInput(nodes[i]);
  }

  function unlockAutofill(event) {
    var t = event.target;
    if (t && t.matches && t.matches("[data-autofill-lock]")) t.removeAttribute("readonly");
  }
  document.addEventListener("focusin", unlockAutofill);
  document.addEventListener("pointerdown", unlockAutofill);

  // 对话框之外的页面级渲染（设置页整页、各页搜索框、内联小表单）靠
  // 观察器兜底；静态内容在脚本执行时与 DOMContentLoaded 各扫一遍。
  if (window.MutationObserver) {
    var autofillObserver = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        var added = records[i].addedNodes;
        for (var j = 0; j < added.length; j++) {
          if (added[j].nodeType === 1) hardenInputs(added[j]);
        }
      }
    });
    autofillObserver.observe(document.documentElement, { childList: true, subtree: true });
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () {
        hardenInputs(document);
      });
    }
    hardenInputs(document);
  }

  function buildOverlay(options, panel) {
    if (currentOverlay) currentOverlay.close();
    var dialog = document.createElement("dialog");
    var sizeCls = options.size === "lg" || options.wide ? " size-lg" : options.size === "sm" ? " size-sm" : " size-md";
    dialog.className = panel ? "modal side-panel" : "modal manage-dialog" + sizeCls;
    dialog.setAttribute("data-manage-dialog", "");
    dialog.setAttribute("aria-label", options.title || "管理");
    var card = document.createElement("div");
    card.className = "modal-card";
    var head = document.createElement("div");
    head.className = "manage-head";
    var heading = document.createElement("h2");
    heading.className = "modal-title";
    heading.textContent = options.title || "";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "icon-btn ghost manage-close";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.innerHTML = CLOSE_ICON;
    if (!options.hideHead) head.append(heading, closeBtn);
    var body = document.createElement("div");
    body.className = "manage-body";
    body.innerHTML = options.bodyHtml || "";
    hardenInputs(body);
    var confirmSlot = document.createElement("div");
    confirmSlot.className = "confirm-slot";
    confirmSlot.setAttribute("data-manage-confirm", "");
    body.append(confirmSlot);
    if (options.hideHead) {
      card.classList.add("headless");
      card.append(closeBtn, body);
    } else {
      card.append(head, body);
    }
    dialog.append(card);
    document.body.append(dialog);
    var ctrl = {
      dialog: dialog,
      bodyEl: body,
      confirmSlot: confirmSlot,
      setTitle: function (text) {
        heading.textContent = text || "";
        dialog.setAttribute("aria-label", text || "管理");
      },
      setBody: function (html) {
        body.innerHTML = html || "";
        hardenInputs(body);
        body.append(confirmSlot);
      },
      close: function () {
        if (dialog.open) dialog.close();
      },
    };
    currentOverlay = ctrl;
    var closeGuard = typeof options.onBeforeClose === "function" ? options.onBeforeClose : null;
    var closeApproved = false;
    ctrl.requestClose = function () {
      if (!closeGuard || closeApproved) {
        ctrl.close();
        return;
      }
      Promise.resolve(closeGuard()).then(function (ok) {
        if (ok) {
          closeApproved = true;
          ctrl.close();
        }
      });
    };
    ctrl.forceClose = function () {
      closeApproved = true;
      ctrl.close();
    };
    closeBtn.addEventListener("click", function () {
      ctrl.requestClose();
    });
    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) ctrl.requestClose();
    });
    dialog.addEventListener("cancel", function (event) {
      if (closeGuard && !closeApproved) {
        event.preventDefault();
        ctrl.requestClose();
      }
    });
    dialog.addEventListener("close", function () {
      document.body.classList.remove("modal-open");
      if (currentOverlay === ctrl) currentOverlay = null;
      dialog.remove();
      if (typeof options.onClose === "function") options.onClose();
    });
    dialog.showModal();
    document.body.classList.add("modal-open");
    closeBtn.focus();
    return ctrl;
  }

  function openManageDialog(options) {
    return buildOverlay(options || {}, false);
  }

  function openSidePanel(options) {
    return buildOverlay(options || {}, true);
  }

  // ---- Agent management (shared by the Agents board dialog and the
  // sidebar side panel) ----
  // One builder + one wiring for both hosts: detail facts, the full
  // management action set and the per-Agent permission switches (saved the
  // moment they are flipped, PATCH with the complete set). The host only
  // picks where it opens (centered dialog vs side panel) and passes an
  // onChanged(message) callback so its own list can refresh.
  // Permission model: a read/write matrix over the domains plus the
  // advanced domains (agents_other / totp / agenda_reminders),
  // each also a read/write pair in its own separate menu. The server stores
  // permissions as an object ({domain: {read, write}, ..., advanced:
  // {key: {read, write}}}); rows that have not been re-saved yet may still
  // carry the legacy array form or the old boolean advanced switches,
  // which normalizePerms folds in (each listed domain = read-only;
  // machines_secret is dropped).
  var PERM_MATRIX = [
    ["mcp", "MCP"],
    ["skills", "Skills"],
    ["api", "API"],
    ["shared_info", "共享信息"],
    ["external", "外部执行", "按连接和操作授权的外部工具"],
    ["agenda", "日程聚合"],
    ["vault", "保险库"],
    ["machines", "云计算资源"],
  ];
  var PERM_ADVANCED = [
    ["agents_other", "操作其他 Agent"],
    ["totp", "操作2FA"],
    ["agenda_reminders", "读取日程提醒"],
  ];
  function emptyPerms() {
    var out = {};
    PERM_MATRIX.forEach(function (entry) {
      out[entry[0]] = { read: false, write: false };
    });
    out.advanced = {};
    PERM_ADVANCED.forEach(function (entry) {
      out.advanced[entry[0]] = { read: false, write: false };
    });
    return out;
  }

  function normalizePerms(input) {
    var out = emptyPerms();
    if (input && typeof input === "object") {
      PERM_MATRIX.forEach(function (entry) {
        var cell = input[entry[0]];
        if (cell && typeof cell === "object") {
          out[entry[0]].read = !!cell.read;
          out[entry[0]].write = !!cell.write;
        }
      });
      var adv = input.advanced;
      if (adv && typeof adv === "object") {
        PERM_ADVANCED.forEach(function (entry) {
          var cell = adv[entry[0]];
          if (cell && typeof cell === "object") {
            out.advanced[entry[0]].read = !!cell.read;
            out.advanced[entry[0]].write = !!cell.write;
          }
        });
        // Old boolean switches migrate; machines_secret is dropped.
        if (adv.vault_totp_code === true) out.advanced.totp.read = true;
      }
    }
    return out;
  }

  function clonePerms(perms) {
    return normalizePerms(JSON.parse(JSON.stringify(perms || {})));
  }

  // Both sides always come from normalizePerms/clonePerms, so key order
  // is fixed and a string compare is an exact compare.
  function permsEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  // options.timeoutMs 是可选的第四参：给了就中止，不给行为与以前完全一致。
  // 超时抛出的错误带 code === "request_timeout"，调用方据此把它和网络故障分开。
  function api(method, url, body, options) {
    var headers = { accept: "application/json" };
    var init = { method: method, headers: headers, cache: "no-store" };
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    var timeoutMs = options && Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 0;
    if (timeoutMs) {
      var controller = new AbortController();
      var timedOut = false;
      init.signal = controller.signal;
      var timer = setTimeout(function () {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      var clear = function () { clearTimeout(timer); };
      if (method === "DELETE" && pendingDeletes.has(url)) {
        clear();
        return Promise.resolve({ status: 409, data: { ok: false, error: "操作处理中" } });
      }
      var guarded = fetch(url, init).then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          return { status: response.status, data: data || {} };
        });
      }, function (error) {
        if (timedOut) {
          var timeout = new Error("请求超时");
          timeout.code = "request_timeout";
          timeout.timeoutMs = timeoutMs;
          throw timeout;
        }
        throw error;
      }).finally(clear);
      if (method !== "DELETE") return guarded;
      return trackDelete(url, guarded);
    }
    if (method === "DELETE" && pendingDeletes.has(url)) {
      return Promise.resolve({ status: 409, data: { ok: false, error: "操作处理中" } });
    }
    var request = fetch(url, init).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        return { status: response.status, data: data || {} };
      });
    });
    if (method !== "DELETE") return request;
    return trackDelete(url, request);
  }

  // DELETE 的确认弹窗收尾与去重登记，超时与非超时两条路共用。
  function trackDelete(url, request) {
    var confirmation = confirmingAction;
    var tracked = request.then(function (result) {
      var ok = result.status < 400 && result.data.ok !== false;
      if (confirmation) confirmation.finish();
      setTimeout(function () {
        toast(ok ? "操作完成" : explain(result.data.error, "操作失败"), ok ? "" : "danger");
      }, 0);
      return result;
    }, function () {
      if (confirmation) confirmation.finish();
      toast("操作失败，请重试", "danger");
      return { status: 0, data: { ok: false, error: "网络异常，请重试" } };
    }).finally(function () {
      pendingDeletes.delete(url);
    });
    if (confirmation) confirmation.request = tracked;
    pendingDeletes.set(url, tracked);
    return tracked;
  }

  function permTextOf(agent) {
    var perms = normalizePerms(agent ? agent.permissions : null);
    var parts = [];
    PERM_MATRIX.forEach(function (entry) {
      var cell = perms[entry[0]];
      if (cell.read && cell.write) parts.push(entry[1] + " 读写");
      else if (cell.read) parts.push(entry[1] + " 只读");
      else if (cell.write) parts.push(entry[1] + " 只写");
    });
    return parts.length ? parts.join(" · ") : "无权限";
  }

  // Permission tag cloud: one badge per granted domain, name only; the
  // read/write state is carried by color, the full text ("MCP · 读写") is
  // the hover/focus bubble. Domains with no grant are omitted; an agent
  // with no grants at all shows a muted "无权限" chip.
  var BASIC_READ = ["mcp", "skills", "api", "shared_info", "tasks", "calendar", "agenda"];

  function permEntriesOf(agent) {
    var perms = normalizePerms(agent ? agent.permissions : null);
    var out = [];
    PERM_MATRIX.forEach(function (entry) {
      var cell = perms[entry[0]];
      if (BASIC_READ.indexOf(entry[0]) !== -1) cell = { read: true, write: cell.write };
      if (cell.read && cell.write) out.push({ name: entry[1], state: "rw", label: "读写" });
      else if (cell.read) out.push({ name: entry[1], state: "r", label: "只读" });
      else if (cell.write) out.push({ name: entry[1], state: "w", label: "只写" });
    });
    return out;
  }

  function permTagsHtml(agent) {
    var entries = permEntriesOf(agent);
    if (!entries.length) {
      return '<span class="perm-cloud perm-cloud-empty" data-perm-cloud><span class="perm-empty">无权限</span></span>';
    }
    var badges = entries
      .map(function (item) {
        var tip = item.name + " · " + item.label;
        return (
          '<span class="perm-badge is-' +
          item.state +
          '" tabindex="0" role="img" data-perm-tip="' +
          escapeHtml(tip) +
          '" aria-label="' +
          escapeHtml(tip) +
          '">' +
          escapeHtml(item.name) +
          "</span>"
        );
      })
      .join("");
    return (
      '<span class="perm-cloud" data-perm-cloud>' +
      badges +
      '<span class="perm-legend" aria-hidden="true">' +
      '<span class="perm-legend-item"><span class="perm-legend-dot is-rw"></span>读写</span>' +
      '<span class="perm-legend-item"><span class="perm-legend-dot is-r"></span>只读</span>' +
      '<span class="perm-legend-item"><span class="perm-legend-dot is-w"></span>只写</span>' +
      "</span></span>"
    );
  }

  // 权限选择器：基础读取默认开启不进手动清单，手动只留写入与敏感。
  function permMatrixHtml(agent, forAgent) {
    var perms = normalizePerms(agent ? agent.permissions : null);
    function check(attr, key, op, on, label) {
      return (
        '<label class="perm-check"><input type="checkbox" ' + attr + '="' + key +
        '" data-perm-op="' + op + '"' + (on ? " checked" : "") +
        ' aria-label="' + escapeHtml(label) + '" /></label>'
      );
    }
    function pairCheck(attr, key, op, on, label, text) {
      return (
        '<label class="perm-check perm-pair-check"><span class="perm-pair-text">' + text + '</span><input type="checkbox" ' + attr + '="' + key +
        '" data-perm-op="' + op + '"' + (on ? " checked" : "") +
        ' aria-label="' + escapeHtml(label) + '" /></label>'
      );
    }
    function pair(attr, key, cell, name) {
      return (
        '<span class="perm-pair">' +
        pairCheck(attr, key, "read", cell.read, name + " 读取", "读") +
        pairCheck(attr, key, "write", cell.write, name + " 写入", "写") +
        "</span>"
      );
    }
    function row(name, desc, control) {
      return (
        '<div class="perm-srow"><span class="perm-sname">' + escapeHtml(name) +
        (desc ? '<span class="perm-sdesc">' + escapeHtml(desc) + "</span>" : "") +
        "</span>" + control + "</div>"
      );
    }
    function permSection(title, hint, rows) {
      return (
        '<div class="perm-section"><div class="perm-section-title">' + escapeHtml(title) +
        (hint ? '<span class="perm-section-hint">' + escapeHtml(hint) + "</span>" : "") +
        "</div>" + rows + "</div>"
      );
    }
    var basic = ["MCP", "Skills", "API", "共享信息", "任务", "日历", "日程聚合"]
      .map(function (name) { return '<span class="perm-badge is-r">' + name + "</span>"; })
      .join("");
    // Agent 基础读取后端默认放行；OAuth 应用没有这条，读取仍要手动勾。
    var basicSection = forAgent
      ? permSection("默认开启", "基础读取，接入即有，不用授权", '<div class="perm-basic-cloud">' + basic + "</div>")
      : permSection("读取权限", "", '<div class="perm-single-grid">' + [
          ["mcp", "MCP"], ["skills", "Skills"], ["api", "API"], ["shared_info", "共享信息"],
          ["tasks", "任务"], ["calendar", "日历"], ["agenda", "日程聚合"],
        ].map(function (entry) {
          return row(entry[1], "", check("data-perm-cell", entry[0], "read", perms[entry[0]].read, entry[1] + " 读取"));
        }).join("") + "</div>");
    var writeRows = [
      ["mcp", "MCP 连接", "添加、修改、删除 MCP 连接"],
      ["skills", "Skills", "添加、修改、删除技能"],
      ["api", "API", "添加、修改、删除接口登记"],
      ["shared_info", "共享信息", "写入和删除共享信息"],
      ["vault", "保险库", "添加、修改、删除条目和模型网关"],
      ["machines", "云计算资源", "添加、修改、删除机器"],
    ].map(function (entry) {
      return row(entry[1], entry[2], check("data-perm-cell", entry[0], "write", perms[entry[0]].write, entry[1] + " 写入"));
    }).join("");
    var sensitiveRows =
      row("MCP 连接配置详情", "能看到连接地址和密钥等完整配置",
        check("data-perm-cell", "mcp", "read", perms.mcp.read, "读取 MCP 连接配置详情")) +
      row("保险库明文", "读取条目和模型网关的明文密钥",
        check("data-perm-cell", "vault", "read", perms.vault.read, "读取保险库明文")) +
      row("云计算资源凭据", "读取机器列表和明文登录凭据",
        check("data-perm-cell", "machines", "read", perms.machines.read, "读取云计算资源凭据"));
    var adv = perms.advanced;
    var advancedSingleRows =
      row("验证码取码", "读取保险库验证码和当前验证码",
        check("data-perm-adv", "totp", "read", adv.totp.read, "验证码取码")) +
      row("日程提醒", "读取日程提醒规则",
        check("data-perm-adv", "agenda_reminders", "read", adv.agenda_reminders.read, "读取日程提醒"));
    // 需要读写分别授权的条目统一放下面，单勾选条目在上面两列排
    var pairRows =
      row("外部执行", "使用外部连接工具的第一道门，具体操作还要在连接里逐项授权",
        pair("data-perm-cell", "external", perms.external, "外部执行")) +
      row("操作其他 Agent", "查看其他 Agent 和取令牌 / 轮换令牌、启停",
        pair("data-perm-adv", "agents_other", adv.agents_other, "操作其他 Agent"));
    return (
      '<div class="perm-matrix" data-perm-matrix>' +
      basicSection +
      permSection("写入权限", "改动数据才需要", '<div class="perm-single-grid">' + writeRows + "</div>") +
      permSection("敏感读取", "涉及密钥和凭据", '<div class="perm-single-grid">' + sensitiveRows + "</div>") +
      permSection("高级权限", "操作别人的资源", '<div class="perm-single-grid">' + advancedSingleRows + "</div>") +
      permSection("读写权限", "读取与写入分别授权", pairRows) +
      '<div class="perm-foot"><button type="button" class="secondary perm-clear" data-perm-clear>全部关闭</button><button type="button" class="secondary perm-save" data-perm-save disabled>保存权限</button></div>' +
      "</div>"
    );
  }

  function mcpEndpoint(token) {
    var url = location.origin + "/mcp";
    return token ? url + "?token=" + encodeURIComponent(token) : url;
  }

  // Display form of the MCP endpoint: the full address, without the
  // protocol prefix (https:// / http://). The protocol-stripped text is
  // only for display; the copy value keeps the complete, directly usable
  // URL including the scheme and token.
  function endpointDisplayText(url) {
    return url.replace(/^https?:\/\//i, "");
  }

  function manageInfoHead(o) {
    return (
      "<div class=\"manage-info-head\"><span class=\"manage-info-icon\">" +
      (o.iconHtml
        ? o.iconHtml
        : "<svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><use href=\"/icons.svg#icon-" +
          escapeHtml(o.icon || "bot") +
          "\"></use></svg>") +
      "</span>" +
      "<div class=\"manage-info-titles\"><h3 class=\"manage-info-name\">" +
      escapeHtml(o.title || "") +
      (o.titleSuffix || "") +
      "</h3>" +
      (o.sub ? "<p class=\"manage-info-sub\">" + escapeHtml(o.sub) + "</p>" : "") +
      "</div></div>"
    );
  }

  function wireManageTabs(ctrl) {
    ctrl.dialog.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var tab = target.closest("[data-mtab]");
      if (!tab) return;
      var name = tab.getAttribute("data-mtab");
      Array.prototype.forEach.call(ctrl.bodyEl.querySelectorAll("[data-mtab]"), function (btn) {
        btn.setAttribute("aria-selected", btn.getAttribute("data-mtab") === name ? "true" : "false");
      });
      Array.prototype.forEach.call(ctrl.bodyEl.querySelectorAll("[data-mpanel]"), function (panel) {
        panel.hidden = panel.getAttribute("data-mpanel") !== name;
      });
    });
  }

  function agentManageBody(agent, groupName, opts) {
    var partial = !!(opts && opts.partial);
    var initialTab = opts && (opts.tab === "perms" || opts.tab === "advanced" || opts.tab === "group" || opts.tab === "records") ? opts.tab : "overview";
    var active = agent.status === "active";
    var advanced =
      "<div class=\"manage-actions\">" +
      (active
        ? "<button type=\"button\" class=\"secondary\" data-agent-act=\"disable\">停用</button>"
        : "<button type=\"button\" data-agent-act=\"enable\">启用</button>") +
      (active ? "<button type=\"button\" class=\"secondary\" data-agent-act=\"rotate\">令牌</button>" : "") +
      "<button type=\"button\" class=\"danger\" data-agent-act=\"delete\">删除</button>" +
      "</div>" +
      (active ? "" : "<p class=\"subtle\">这个 Agent 已停用，启用后可继续调用</p>");
    var permSection = partial
      ? '<p class="subtle" data-perm-pending>权限读取中</p>'
      : permMatrixHtml(agent, true);
    return (
      "<p class=\"manage-status\" data-manage-status role=\"status\"></p>" +
      manageInfoHead({
        iconHtml:
          "<button type=\"button\" class=\"manage-avatar-btn\" data-agent-act=\"avatar\" title=\"更换头像\" aria-label=\"更换头像\">" +
          agentAvatarHtml(agent, "icon") +
          "<span class=\"manage-avatar-edit\" aria-hidden=\"true\"><svg class=\"icon\" viewBox=\"0 0 24 24\"><use href=\"/icons.svg#icon-edit\"></use></svg></span>" +
          "</button>",
        title: agent.name,
        sub: partial ? "读取中" : groupName || "",
        titleSuffix: "<button type=\"button\" class=\"manage-name-edit\" data-agent-act=\"rename\" title=\"改名\" aria-label=\"改名\"><svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><use href=\"/icons.svg#icon-edit\"></use></svg></button>",
      }) +
      "<div class=\"manage-info-card\"><dl class=\"kv\">" +
      "<div><dt>状态</dt><dd>" +
      statusPill(active ? "enabled" : "disabled") +
      "</dd></div>" +
      '<div><dt>接入地址</dt><dd>' +
      '<span data-agent-endpoint-status role="status">正在读取接入地址…</span>' +
      '<span class="mono copy-text" tabindex="0" role="button" data-agent-endpoint data-endpoint-copy title="点击复制" hidden></span>' +
      '</dd></div>' +
      "</dl></div>" +
      "<div class=\"page-tabs manage-tabs\" role=\"tablist\" aria-label=\"Agent 管理\">" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-mtab=\"overview\" aria-selected=\"" + (initialTab === "overview" ? "true" : "false") + "\">概览</button>" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-mtab=\"perms\" aria-selected=\"" + (initialTab === "perms" ? "true" : "false") + "\">权限</button>" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-mtab=\"records\" aria-selected=\"" + (initialTab === "records" ? "true" : "false") + "\">记录</button>" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-mtab=\"group\" aria-selected=\"" + (initialTab === "group" ? "true" : "false") + "\">分组</button>" +
      "<button type=\"button\" class=\"page-tab\" role=\"tab\" data-mtab=\"advanced\" aria-selected=\"" + (initialTab === "advanced" ? "true" : "false") + "\">高级</button>" +
      "</div>" +
      "<div data-mpanel=\"overview\"" + (initialTab === "overview" ? "" : " hidden") + ">" +
      "<dl class=\"kv\">" +
      "<div><dt>权限</dt><dd><span data-perm-summary>" +
      (partial ? "读取中" : permTagsHtml(agent)) +
      "</span></dd></div>" +
      "<div><dt>上次调用</dt><dd>" +
      escapeHtml(formatMinute(agent.last_seen_at) || "还没有调用") +
      "</dd></div>" +
      "<div><dt>创建时间</dt><dd>" +
      (partial ? "读取中" : escapeHtml(formatMinute(agent.created_at) || "未知")) +
      "</dd></div>" +
      "<div><dt>对接 Skill</dt><dd>" +
      '<span data-agent-auto-skill-status role="status">读取中</span>' +
      '<span class="agenda-hint" tabindex="0" role="note" data-hint="按该 Agent 权限自动裁剪接入说明与工具范围，MCP 握手自动注入摘要，也可生成并复制全文" aria-label="按该 Agent 权限自动裁剪接入说明与工具范围，MCP 握手自动注入摘要，也可生成并复制全文">i</span>' +
      "</dd></div>" +
      "</dl>" +
      '<div class="manage-actions">' +
      '<button type="button" class="secondary" data-agent-act="auto-skill-generate">生成对接 Skill</button>' +
      '<button type="button" class="secondary" data-agent-act="auto-skill-copy" disabled>复制对接 Skill</button>' +
      "</div>" +
      "</div>" +
      "<div data-mpanel=\"records\"" + (initialTab === "records" ? "" : " hidden") + ">" +
      "<div data-agent-records-body>" +
      (opts && opts.recordsHtml ? opts.recordsHtml : '<p class="subtle">正在读取</p>') +
      "</div>" +
      "</div>" +
      "<div data-mpanel=\"perms\"" + (initialTab === "perms" ? "" : " hidden") + ">" +
      permSection +
      "</div>" +
      "<div data-mpanel=\"group\"" + (initialTab === "group" ? "" : " hidden") + ">" +
      "<label>分组" + groupSelect("group_id", (opts && opts.groups) || [], agent.group_id || "") + "</label>" +
      "<div class=\"manage-actions\"><button type=\"button\" data-agent-act=\"move-save\">保存分组</button></div>" +
      "</div>" +
      "<div data-mpanel=\"advanced\"" + (initialTab === "advanced" ? "" : " hidden") + ">" +
      advanced +
      "</div>"
    );
  }

  // ---- Anchored dropdown menu (shared) ----
  // C.openMenu(anchorBtn, items): a small white card that drops below the
  // anchor (flips above when the viewport runs out of room), one row per
  // item, danger rows in red. Closes on outside press, Esc, scroll, or
  // resize; arrow keys move between rows, and focus returns to the anchor
  // after Esc. Calling openMenu again with the same anchor closes it.
  var currentMenu = null;

  function activityAge(time) {
    if (!time) return "无记录";
    var minutes = Math.max(0, Math.floor((Date.now() - time) / 60000));
    if (minutes < 1) return "刚刚";
    if (minutes < 60) return minutes + " 分钟前";
    if (minutes < 1440) return Math.floor(minutes / 60) + " 小时前";
    return Math.floor(minutes / 1440) + " 天前";
  }

  // API 页签条目（登记接口与 CloudMail 连接）走和其他页同一张 record 卡片，
  // 再由调用方放进 card-grid。菜单按钮仍是原来的 data 属性，动作不改。
  function apiConnectionRow(row) {
    var time = Number(row.lastActivityAt);
    var age = activityAge(time);
    var dot =
      '<span class="cm-dot" tabindex="0" role="img" aria-label="' +
      escapeHtml(row.status) +
      '" data-label="' +
      escapeHtml(row.status) +
      '" data-status="' +
      escapeHtml(row.tone) +
      '"></span>';
    var menu = !row.menuAttr ? "" :
      '<button type="button" class="ghost cm-more" ' +
      row.menuAttr +
      '="' +
      escapeHtml(row.id) +
      '" aria-haspopup="menu" aria-label="' +
      escapeHtml((row.name || "") + " 操作") +
      '"><span aria-hidden="true">⋯</span></button>';
    return record({
      manage: row.manage,
      className: "api-card",
      iconHtml: dot,
      title: row.name || "",
      corner: menu,
      facts: [
        ["平台", escapeHtml(row.platform || "—")],
        ["类型", escapeHtml(row.channel || "—")],
        ["最后活动", '<time title="' + escapeHtml(time ? formatMinute(time) : age) + '">' + escapeHtml(age) + "</time>"],
      ],
    });
  }

  function closeMenu() {
    if (!currentMenu) return;
    var menu = currentMenu;
    currentMenu = null;
    document.removeEventListener("mousedown", menu.onDocDown, true);
    document.removeEventListener("keydown", menu.onKey, true);
    window.removeEventListener("resize", menu.onClose);
    document.removeEventListener("scroll", menu.onClose, true);
    if (menu.anchor) {
      menu.anchor.removeAttribute("aria-expanded");
      if (menu.restoreFocus) menu.anchor.focus();
    }
    menu.el.remove();
  }

  function openMenu(anchor, items, options) {
    if (currentMenu && currentMenu.anchor === anchor) {
      closeMenu();
      return null;
    }
    closeMenu();
    var el = document.createElement("div");
    el.className = "pop-menu";
    el.setAttribute("role", "menu");
    var state = {
      el: el,
      anchor: anchor,
      restoreFocus: false,
      onClose: null,
      onDocDown: null,
      onKey: null,
    };
    var buttons = [];
    (items || []).forEach(function (item) {
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pop-menu-item" + (item.danger ? " danger" : "");
      btn.setAttribute("role", typeof item.checked === "boolean" ? "menuitemradio" : "menuitem");
      if (typeof item.checked === "boolean") btn.setAttribute("aria-checked", String(item.checked));
      btn.textContent = item.label || "";
      if (item.checked === true) {
        var check = document.createElement("span");
        check.setAttribute("aria-hidden", "true");
        check.textContent = "✓";
        btn.append(check);
      }
      if (item.disabled) btn.disabled = true;
      btn.addEventListener("click", function () {
        state.restoreFocus = false;
        closeMenu();
        if (typeof item.onSelect === "function") item.onSelect();
      });
      buttons.push(btn);
      el.append(btn);
    });
    document.body.append(el);
    function placeMenu() {
      var rect = anchor.getBoundingClientRect();
      var menuRect = el.getBoundingClientRect();
      var top = rect.bottom + 6;
      if (options && options.down) {
        el.style.maxHeight = Math.max(0, window.innerHeight - top - 8) + "px";
        el.style.overflowY = "auto";
      } else if (top + menuRect.height > window.innerHeight - 8) {
        top = Math.max(8, rect.top - menuRect.height - 6);
      }
      var left = Math.min(rect.left, window.innerWidth - menuRect.width - 8);
      el.style.top = Math.max(8, top) + "px";
      el.style.left = Math.max(8, left) + "px";
    }
    placeMenu();
    // Same stale-anchor guard as the custom select: the anchor may be
    // hoisted back into the topbar right after the opening click.
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () {
        if (currentMenu === state) placeMenu();
      });
    }
    anchor.setAttribute("aria-expanded", "true");
    state.onClose = function () {
      closeMenu();
    };
    state.onDocDown = function (event) {
      var target = event.target;
      if (target instanceof Element && (el.contains(target) || anchor.contains(target))) return;
      closeMenu();
    };
    state.onKey = function (event) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        state.restoreFocus = true;
        closeMenu();
        return;
      }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      var active = buttons.indexOf(document.activeElement);
      if (active === -1) return;
      event.preventDefault();
      var next =
        event.key === "ArrowDown"
          ? Math.min(active + 1, buttons.length - 1)
          : Math.max(active - 1, 0);
      if (buttons[next]) buttons[next].focus();
    };
    document.addEventListener("mousedown", state.onDocDown, true);
    document.addEventListener("keydown", state.onKey, true);
    window.addEventListener("resize", state.onClose);
    document.addEventListener("scroll", state.onClose, true);
    currentMenu = state;
    var first = buttons.find(function (btn) {
      return !btn.disabled;
    });
    if (first) first.focus();
    return { close: closeMenu };
  }

  function closeCurrentOverlay() {
    if (currentOverlay) currentOverlay.close();
  }

  function openAgentManage(agentId, options) {
    options = options || {};
    var currentTab = options.tab === "perms" || options.tab === "advanced" || options.tab === "group" || options.tab === "records" ? options.tab : "overview";
    var seed = options.agent && options.agent.id === agentId ? options.agent : null;
    var agent = seed;
    var groups = Array.isArray(options.groups) ? options.groups.slice() : [];
    var groupsKnown = Array.isArray(options.groups);
    var partial = !!seed && !("group_id" in seed);
    var busy = false;
    var interacted = false;

    var permSaved = normalizePerms(seed ? seed.permissions : null);
    var permDesired = clonePerms(permSaved);
    var permSaving = false;
    var promptOpen = false;

    function groupNameOf(target) {
      if (!target || !target.group_id) return "";
      var found = groups.find(function (item) {
        return item.id === target.group_id;
      });
      return found ? found.name : "";
    }

    var ctrl = (options.panel ? openSidePanel : openManageDialog)({
      size: "lg",
      hideHead: true,
      title: seed ? seed.name : "Agent",
      bodyHtml: seed
        ? agentManageBody(seed, groupNameOf(seed), { partial: partial, tab: currentTab, groups: groups })
        : emptyState("正在读取", "稍等片刻"),
      onBeforeClose: function () {
        return guardClose();
      },
    });

    function setStatus(text, isError) {
      var el = ctrl.bodyEl.querySelector("[data-manage-status]");
      if (!el) return;
      el.textContent = text || "";
      el.classList.toggle("is-error", !!isError);
    }

    function changed(message) {
      window.dispatchEvent(new CustomEvent("openmos:sidebar-refresh"));
      if (typeof options.onChanged === "function") options.onChanged(message || "");
    }

    var endpointWithToken = "";
    var endpointStatus = "正在读取接入地址…";
    function applyEndpointToken() {
      var text = ctrl.bodyEl.querySelector("[data-agent-endpoint]");
      if (!text) return;
      var status = ctrl.bodyEl.querySelector("[data-agent-endpoint-status]");
      status.textContent = endpointStatus;
      status.hidden = Boolean(endpointWithToken);
      text.hidden = !endpointWithToken;
      if (endpointWithToken) {
        text.textContent = endpointDisplayText(endpointWithToken);
        text.setAttribute("data-copy", endpointWithToken);
      }
    }

    async function loadEndpointToken() {
      try {
        var result = await api("POST", "/api/agents/" + encodeURIComponent(agentId) + "/reveal-token");
        if (endpointWithToken) return; // Rotation may have supplied a newer token.
        if (result.data && result.data.ok === true && result.data.token) {
          endpointWithToken = mcpEndpoint(result.data.token);
        } else {
          endpointStatus = (result.data && result.data.error) || "接入地址读取失败，请重新打开设置重试";
        }
      } catch (_) {
        endpointStatus = "接入地址读取失败，请重新打开设置重试";
      }
      applyEndpointToken();
    }

    // ---- 对接 Skill（概览区状态 + 生成/复制入口，长注释进 ⓘ，状态不挤压布局） ----
    var autoSkillItem = null;
    var autoSkillBusy = false;
    function applyAutoSkill() {
      var statusEl = ctrl.bodyEl.querySelector("[data-agent-auto-skill-status]");
      if (!statusEl) return;
      var copyBtn = ctrl.bodyEl.querySelector('[data-agent-act="auto-skill-copy"]');
      var genBtn = ctrl.bodyEl.querySelector('[data-agent-act="auto-skill-generate"]');
      if (genBtn) {
        genBtn.disabled = autoSkillBusy;
        genBtn.textContent = autoSkillBusy ? "正在生成" : autoSkillItem && autoSkillItem.exists ? "重新生成" : "生成对接 Skill";
      }
      if (autoSkillBusy) {
        statusEl.textContent = "正在生成";
        if (copyBtn) copyBtn.disabled = true;
        return;
      }
      if (!autoSkillItem) {
        statusEl.textContent = "读取中";
        if (copyBtn) copyBtn.disabled = true;
        return;
      }
      if (autoSkillItem.error) {
        statusEl.textContent = String(autoSkillItem.error).replace(/[。.]$/, "");
        if (copyBtn) copyBtn.disabled = true;
        return;
      }
      if (!autoSkillItem.exists) {
        statusEl.textContent = "未生成";
        if (copyBtn) copyBtn.disabled = true;
        return;
      }
      var parts = [autoSkillItem.stale ? "已过期" : "最新"];
      if (autoSkillItem.stale && autoSkillItem.stale_reason) parts.push(autoSkillItem.stale_reason);
      else if (autoSkillItem.generated_at) parts.push(formatMinute(autoSkillItem.generated_at));
      statusEl.textContent = parts.join(" · ");
      if (copyBtn) copyBtn.disabled = !autoSkillItem.content;
    }
    function loadAutoSkill() {
      return api("GET", "/api/auto-skill/agent/" + encodeURIComponent(agentId))
        .then(function (result) {
          if (result.data && result.data.ok === true && result.data.item) {
            autoSkillItem = result.data.item;
          } else {
            autoSkillItem = { error: (result.data && result.data.error) || "状态读取失败" };
          }
        })
        .catch(function () {
          autoSkillItem = { error: "状态读取失败" };
        })
        .then(applyAutoSkill);
    }
    function doAutoSkillGenerate() {
      if (autoSkillBusy) return;
      autoSkillBusy = true;
      applyAutoSkill();
      api("POST", "/api/auto-skill/generate", { scope: agentId })
        .then(function (result) {
          autoSkillBusy = false;
          if (result.status === 401) { location.assign("/login"); return; }
          if (!result.data || result.data.ok !== true) {
            toast((result.data && result.data.error) || "生成对接 Skill 失败，请重试", "danger");
            applyAutoSkill();
            return;
          }
          if (result.data.status && Array.isArray(result.data.status.agents)) {
            var updated = result.data.status.agents.find(function (a) { return a.agent_id === agentId; });
            if (updated) autoSkillItem = updated;
          }
          toast("已生成对接 Skill");
          if (autoSkillItem && autoSkillItem.exists) applyAutoSkill();
          else loadAutoSkill();
        })
        .catch(function () {
          autoSkillBusy = false;
          toast("网络异常，请重试", "danger");
          applyAutoSkill();
        });
    }
    function doAutoSkillCopy() {
      if (!autoSkillItem || !autoSkillItem.content) {
        toast("这份对接 Skill 还没有生成，先点「生成对接 Skill」", "danger");
        return;
      }
      copyText(autoSkillItem.content).then(
        function () { toast("已复制对接 Skill 全文"); },
        function () { toast("复制失败", "danger"); }
      );
    }

    // ---- Permission matrix (local pending state; one PATCH on save) ----

    function isPermDirty() {
      return !partial && !permsEqual(permDesired, permSaved);
    }

    function permEls() {
      return {
        matrix: ctrl.bodyEl.querySelector("[data-perm-matrix]"),
        save: ctrl.bodyEl.querySelector("[data-perm-save]"),
        clear: ctrl.bodyEl.querySelector("[data-perm-clear]"),
        summary: ctrl.bodyEl.querySelector("[data-perm-summary]"),
      };
    }

    function syncPermUI() {
      var els = permEls();
      if (els.matrix) {
        Array.prototype.forEach.call(els.matrix.querySelectorAll("[data-perm-cell]"), function (input) {
          var cell = permDesired[input.getAttribute("data-perm-cell")];
          input.checked = !!(cell && cell[input.getAttribute("data-perm-op")]);
        });
        Array.prototype.forEach.call(els.matrix.querySelectorAll("[data-perm-adv]"), function (input) {
          var cell = permDesired.advanced[input.getAttribute("data-perm-adv")];
          input.checked = !!(cell && cell[input.getAttribute("data-perm-op")]);
        });
      }
      var dirty = isPermDirty();
      if (els.save) {
        els.save.disabled = !dirty || permSaving;
        els.save.classList.toggle("is-dirty", dirty);
      }
      if (els.clear) {
        var anyOn = anyPermChecked();
        els.clear.textContent = anyOn ? "全部关闭" : "全部开启";
        els.clear.classList.toggle("is-open", !anyOn);
      }
    }

    function visiblePermInputs() {
      return Array.from(ctrl.bodyEl.querySelectorAll("[data-perm-cell], [data-perm-adv]"));
    }

    function anyPermChecked() {
      return visiblePermInputs().some(function (input) { return input.checked; });
    }

    function setVisiblePerms(on) {
      if (partial) return;
      interacted = true;
      visiblePermInputs().forEach(function (input) {
        var domain = input.getAttribute("data-perm-cell");
        var grant = domain ? permDesired[domain] : permDesired.advanced[input.getAttribute("data-perm-adv")];
        grant[input.getAttribute("data-perm-op")] = on;
      });
      syncPermUI();
    }

    function updatePermSummary() {
      var els = permEls();
      if (els.summary && agent) els.summary.innerHTML = permTagsHtml(agent);
    }

    function setPermCell(domain, op, on) {
      if (partial || !domain || !permDesired[domain]) return;
      interacted = true;
      permDesired[domain][op] = !!on;
      syncPermUI();
    }

    function setPermAdvanced(key, op, on) {
      if (partial || !key || !(key in permDesired.advanced)) return;
      interacted = true;
      permDesired.advanced[key][op] = !!on;
      syncPermUI();
    }

    function flashPermSaved() {
      var els = permEls();
      if (!els.save) return;
      var btn = els.save;
      btn.textContent = "已保存";
      btn.classList.add("is-saved");
      setTimeout(function () {
        if (btn.isConnected) {
          btn.textContent = "保存权限";
          btn.classList.remove("is-saved");
        }
      }, 1600);
    }

    function savePerms() {
      if (permSaving) return Promise.resolve(false);
      if (!isPermDirty()) return Promise.resolve(true);
      permSaving = true;
      syncPermUI();
      var target = clonePerms(permDesired);
      return api("PATCH", "/api/agents/" + encodeURIComponent(agentId), { permissions: target })
        .then(function (result) {
          permSaving = false;
          if (result.status === 401) {
            location.assign("/login");
            return false;
          }
          if (!result.data || result.data.ok !== true) {
            setStatus((result.data && result.data.error) || "权限没有保存，请重试", true);
            syncPermUI();
            return false;
          }
          permSaved = clonePerms(target);
          if (agent) agent.permissions = clonePerms(target);
          updatePermSummary();
          syncPermUI();
          flashPermSaved();
          setStatus("已保存权限", false);
          changed("已保存权限");
          loadAutoSkill();
          return true;
        })
        .catch(function () {
          permSaving = false;
          setStatus("网络异常，请重试", true);
          syncPermUI();
          return false;
        });
    }

    function promptPendingPerms() {
      if (!isPermDirty()) return Promise.resolve("saved");
      if (promptOpen) return Promise.resolve("stay");
      promptOpen = true;
      return new Promise(function (resolve) {
        var actions = document.createElement("div");
        actions.className = "unsaved-actions";
        var saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.textContent = "保存权限";
        var stayBtn = document.createElement("button");
        stayBtn.type = "button";
        stayBtn.className = "secondary";
        stayBtn.textContent = "继续编辑";
        var discardBtn = document.createElement("button");
        discardBtn.type = "button";
        discardBtn.className = "danger";
        discardBtn.textContent = "放弃改动";
        actions.append(saveBtn, stayBtn, discardBtn);
        var host = topOpenDialog();
        var panel = host
          ? openInlinePanel(host, {
              title: "权限未保存",
              bodyHtml: "<p>离开后未保存的权限改动会丢失</p>",
              footer: actions,
            })
          : null;
        var dialog = null;
        if (!panel) {
          dialog = document.createElement("dialog");
          dialog.className = "modal size-sm unsaved-dialog";
          dialog.setAttribute("aria-label", "权限未保存");
          var card = document.createElement("div");
          card.className = "modal-card";
          var heading = document.createElement("h2");
          heading.className = "modal-title";
          heading.textContent = "权限未保存";
          var text = document.createElement("p");
          text.textContent = "离开后未保存的权限改动会丢失";
          card.append(heading, text, actions);
          dialog.append(card);
          document.body.append(dialog);
        }
        var done = false;
        function finish(value) {
          if (done) return;
          done = true;
          promptOpen = false;
          if (panel) panel.close();
          if (dialog) {
            if (dialog.open) dialog.close();
            dialog.remove();
          }
          resolve(value);
        }
        saveBtn.addEventListener("click", function () {
          saveBtn.disabled = true;
          savePerms().then(function (ok) {
            finish(ok ? "saved" : "stay");
          });
        });
        discardBtn.addEventListener("click", function () {
          permDesired = clonePerms(permSaved);
          syncPermUI();
          finish("discarded");
        });
        stayBtn.addEventListener("click", function () {
          finish("stay");
        });
        if (dialog) {
          dialog.addEventListener("cancel", function (event) {
            // 强弹窗：Esc 不关，只能点按钮做选择
            event.preventDefault();
          });
          dialog.addEventListener("close", function () {
            finish("stay");
          });
          dialog.showModal();
        }
        saveBtn.focus();
      });
    }


    function guardClose() {
      if (!isPermDirty()) return true;
      return promptPendingPerms().then(function (r) {
        return r !== "stay";
      });
    }

    function guardAction() {
      if (!isPermDirty()) return Promise.resolve(true);
      return promptPendingPerms().then(function (r) {
        return r !== "stay";
      });
    }

    // ---- Data: render from the seed at once; verify silently in background ----

    function refresh(settings) {
      var silent = !!(settings && settings.silent);
      return Promise.all([api("GET", "/api/agents"), api("GET", "/api/groups?scope=agent")])
        .then(function (results) {
          if (results[0].status === 401) {
            location.assign("/login");
            return;
          }
          var list = results[0].data && results[0].data.ok === true ? results[0].data.agents || [] : [];
          var freshGroups = results[1].data && results[1].data.ok === true ? results[1].data.groups || [] : [];
          var fresh =
            list.find(function (item) {
              return item.id === agentId;
            }) || null;
          if (!fresh) {
            if (!silent || !agent) {
              ctrl.setTitle("Agent");
              ctrl.setBody(emptyState("找不到这个 Agent", "它可能已经被停用或删除"));
            }
            return;
          }
          var dataChanged =
            !agent ||
            partial ||
            JSON.stringify(fresh) !== JSON.stringify(agent) ||
            JSON.stringify(freshGroups) !== JSON.stringify(groups);
          groups = freshGroups;
          groupsKnown = true;
          agent = fresh;
          partial = false;
          if (!isPermDirty() && !permSaving) {
            permSaved = normalizePerms(fresh.permissions);
            permDesired = clonePerms(permSaved);
          }
          if (!dataChanged) return;
          if (silent && (interacted || busy)) return;
          ctrl.setTitle(fresh.name);
          ctrl.setBody(agentManageBody(fresh, groupNameOf(fresh), { recordsHtml: agentRecordsHtml, tab: currentTab, groups: groups }));
          syncPermUI();
          applyEndpointToken();
          applyAutoSkill();
        })
        .catch(function () {
          if (!silent) ctrl.setBody(emptyState("读取失败", "网络异常，请稍后重试"));
        });
    }

    function patch(body, okMessage) {
      if (busy || !agent) return Promise.resolve(false);
      interacted = true;
      busy = true;
      return api("PATCH", "/api/agents/" + encodeURIComponent(agent.id), body)
        .then(function (result) {
          busy = false;
          if (result.status === 401) {
            location.assign("/login");
            return false;
          }
          if (!result.data || result.data.ok !== true) {
            var message = (result.data && result.data.error) || "没有保存，请重试";
            return refresh().then(function () {
              setStatus(message, true);
              return false;
            });
          }
          changed(okMessage);
          return refresh().then(function () {
            setStatus(okMessage, false);
            return true;
          });
        })
        .catch(function () {
          busy = false;
          setStatus("网络异常，请重试", true);
          return false;
        });
    }

    function doRename() {
      guardAction().then(function (ok) {
        if (ok) openRenameForm();
      });
    }

    function openRenameForm() {
      openFormDialog({
        title: "改名",
        bodyHtml:
          "<label>名字" +
          "<input data-field=\"name\" name=\"name\" maxlength=\"64\" autocomplete=\"off\" value=\"" +
          escapeHtml(agent.name) +
          "\" /></label>",
        submitLabel: "保存",
        onSubmit: function (c) {
          var input = c.form.querySelector("[data-field=\"name\"]");
          var name = input ? input.value.trim() : "";
          if (!name) {
            c.setError("请填写设备名字");
            return;
          }
          c.setBusy(true);
          patch({ name: name }, "已改名").then(function (ok) {
            c.setBusy(false);
            if (ok) c.close();
          });
        },
      });
    }

    function doMoveSave() {
      guardAction().then(function (ok) {
        if (!ok) return;
        var input = ctrl.bodyEl.querySelector("[data-field=\"group_id\"]");
        var groupId = input ? input.value : "";
        patch({ group_id: groupId || null }, "已移动分组");
      });
    }

    // ---- Avatar picker ----
    // Three mutually exclusive sources in one form, shaped like a chat
    // sticker panel: a searchable library grid with a recent row, an
    // upload pane (center-cropped to a 128x128 square client-side), and
    // an external-link pane that only saves after its preview loads.

    var AVATAR_RECENT_KEY = "openmos-avatar-recent";
    var avatarDialog = null;

    function avatarRecents() {
      try {
        var raw = JSON.parse(localStorage.getItem(AVATAR_RECENT_KEY) || "[]");
        return Array.isArray(raw)
          ? raw.filter(function (id) {
              return typeof id === "string";
            })
          : [];
      } catch (error) {
        return [];
      }
    }

    function pushAvatarRecent(id) {
      try {
        var list = avatarRecents().filter(function (item) {
          return item !== id;
        });
        list.unshift(id);
        localStorage.setItem(AVATAR_RECENT_KEY, JSON.stringify(list.slice(0, 8)));
      } catch (error) {}
    }

    function loadAvatarCatalog() {
      if (window.HiveAvatars) return Promise.resolve(window.HiveAvatars);
      return new Promise(function (resolve, reject) {
        var script = document.createElement("script");
        script.src = "/avatars.js";
        script.onload = function () {
          if (window.HiveAvatars) resolve(window.HiveAvatars);
          else reject(new Error("catalog missing"));
        };
        script.onerror = function () {
          reject(new Error("catalog load failed"));
        };
        document.head.append(script);
      });
    }

    function doAvatar() {
      guardAction().then(function (ok) {
        if (ok) openAvatarPicker();
      });
    }

    function openAvatarPicker() {
      if (!agent) return;
      ensureAvatarStyles();
      loadAvatarCatalog()
        .then(function (catalog) {
          buildAvatarPicker(catalog);
        })
        .catch(function () {
          setStatus("图标库加载失败，请重试", true);
        });
    }

    function buildAvatarPicker(catalog) {
      if (avatarDialog) avatarDialog.close();
      var target = agent;
      var pickerBusy = false;
      var pendingBlob = null;
      var pendingPreviewUrl = "";
      var linkOk = false;
      var currentPane = "icons";
      var linkTimer = null;

      var dialog = document.createElement("dialog");
      dialog.className = "modal size-sm";
      dialog.setAttribute("aria-label", "更换头像");
      var card = document.createElement("div");
      card.className = "modal-card";
      var heading = document.createElement("h2");
      heading.className = "modal-title";
      heading.textContent = "更换头像";
      var body = document.createElement("div");
      body.className = "modal-body avatar-picker";
      body.innerHTML =
        '<div class="page-tabs" role="tablist" aria-label="头像来源">' +
        '<button type="button" class="page-tab" role="tab" data-avatar-tab="icons" aria-selected="true">图标库</button>' +
        '<button type="button" class="page-tab" role="tab" data-avatar-tab="upload" aria-selected="false">上传图片</button>' +
        '<button type="button" class="page-tab" role="tab" data-avatar-tab="link" aria-selected="false">图片链接</button>' +
        "</div>" +
        '<p class="callout danger" role="alert" data-avatar-error hidden></p>' +
        '<div data-avatar-pane="icons">' +
        '<label class="avatar-search-label">搜索<input data-avatar-search type="search" placeholder="搜索图标名称或关键词" autocomplete="off" /></label>' +
        "<div data-avatar-results></div>" +
        "</div>" +
        '<div data-avatar-pane="upload" hidden>' +
        '<div class="avatar-picker-preview" data-avatar-upload-preview></div>' +
        '<input type="file" accept="image/*" data-avatar-file hidden />' +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-avatar-choose>选择图片</button>' +
        "</div>" +
        '<p class="subtle">选图后自动居中裁剪为方图，文件不超过 200 KB</p>' +
        "</div>" +
        '<div data-avatar-pane="link" hidden>' +
        '<label>图片链接<input data-avatar-url type="url" inputmode="url" placeholder="https://example.com/avatar.png" autocomplete="off" /></label>' +
        '<div class="avatar-picker-preview" data-avatar-link-preview hidden><img alt="头像预览" /></div>' +
        '<p class="subtle" data-avatar-link-hint>输入 http 或 https 链接，预览加载成功后才能保存</p>' +
        "</div>" +
        '<div class="manage-actions avatar-picker-foot">' +
        '<button type="button" class="secondary" data-confirm-delete data-delete-name="自定义头像" data-delete-label="恢复默认头像" data-delete-effect="当前头像将换为默认头像" data-avatar-default>恢复默认</button>' +
        '<span class="avatar-picker-right">' +
        '<button type="button" class="secondary" data-avatar-cancel>取消</button>' +
        '<button type="button" data-avatar-save disabled hidden>保存</button>' +
        "</span>" +
        "</div>";
      card.append(heading, body);
      dialog.append(card);
      document.body.append(dialog);

      var ctrl = {
        dialog: dialog,
        close: function () {
          if (dialog.open) dialog.close();
        },
      };
      avatarDialog = ctrl;

      var searchInput = body.querySelector("[data-avatar-search]");
      var resultsBox = body.querySelector("[data-avatar-results]");
      var errorBox = body.querySelector("[data-avatar-error]");
      var fileInput = body.querySelector("[data-avatar-file]");
      var uploadPreview = body.querySelector("[data-avatar-upload-preview]");
      var urlInput = body.querySelector("[data-avatar-url]");
      var linkPreview = body.querySelector("[data-avatar-link-preview]");
      var linkPreviewImg = linkPreview.querySelector("img");
      var linkHint = body.querySelector("[data-avatar-link-hint]");
      var saveBtn = body.querySelector("[data-avatar-save]");
      var LINK_HINT_DEFAULT = "输入 http 或 https 链接，预览加载成功后才能保存";

      function showAvatarError(message) {
        if (message) {
          errorBox.textContent = message;
          errorBox.hidden = false;
        } else {
          errorBox.textContent = "";
          errorBox.hidden = true;
        }
      }

      function cellHtml(icon) {
        var current =
          target.avatar_icon === icon.id && !target.has_custom_avatar && !target.avatar_url;
        return (
          '<button type="button" class="avatar-cell' +
          (current ? " is-current" : "") +
          '" data-avatar-icon="' +
          escapeHtml(icon.id) +
          '" title="' +
          escapeHtml(icon.name) +
          '"><svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><use href="/icons.svg#avatar-' +
          escapeHtml(icon.id) +
          '"></use></svg><span>' +
          escapeHtml(icon.name) +
          "</span></button>"
        );
      }

      function renderAvatarResults() {
        var keyword = searchInput ? searchInput.value : "";
        var html = "";
        if (String(keyword || "").trim()) {
          var hits = catalog.search(keyword);
          html = hits.length
            ? '<div class="avatar-grid">' + hits.map(cellHtml).join("") + "</div>"
            : '<p class="subtle">没有找到匹配的图标</p>';
        } else {
          var recents = avatarRecents().filter(function (id) {
            return catalog.byId(id);
          });
          if (recents.length) {
            html +=
              '<h3 class="avatar-cat">最近使用</h3><div class="avatar-grid">' +
              recents
                .map(function (id) {
                  return cellHtml(catalog.byId(id));
                })
                .join("") +
              "</div>";
          }
          catalog.categories.forEach(function (cat) {
            var items = catalog.icons.filter(function (icon) {
              return icon.cat === cat.key;
            });
            html +=
              '<h3 class="avatar-cat">' +
              escapeHtml(cat.label) +
              '</h3><div class="avatar-grid">' +
              items.map(cellHtml).join("") +
              "</div>";
          });
        }
        resultsBox.innerHTML = html;
      }

      // One save button in the footer serves the upload and link panes;
      // the icon library applies instantly and never shows it.
      function syncAvatarSave() {
        if (currentPane === "upload") {
          saveBtn.hidden = false;
          saveBtn.disabled = !pendingBlob;
        } else if (currentPane === "link") {
          saveBtn.hidden = false;
          saveBtn.disabled = !linkOk;
        } else {
          saveBtn.hidden = true;
        }
      }

      function showPane(name) {
        Array.prototype.forEach.call(body.querySelectorAll("[data-avatar-tab]"), function (tab) {
          tab.setAttribute("aria-selected", tab.getAttribute("data-avatar-tab") === name ? "true" : "false");
        });
        Array.prototype.forEach.call(body.querySelectorAll("[data-avatar-pane]"), function (pane) {
          pane.hidden = pane.getAttribute("data-avatar-pane") !== name;
        });
        currentPane = name;
        syncAvatarSave();
      }

      function finishAvatarChange(message) {
        changed(message);
        ctrl.close();
        refresh().then(function () {
          setStatus(message, false);
        });
      }

      function applyAvatarIcon(id) {
        if (pickerBusy) return;
        pickerBusy = true;
        showAvatarError("");
        patch({ avatar_icon: id }, "已更新头像").then(function (ok) {
          pickerBusy = false;
          if (ok) {
            pushAvatarRecent(id);
            ctrl.close();
          } else {
            showAvatarError("没有保存成功，请重试");
          }
        });
      }

      function processAvatarFile(file) {
        if (!file) return;
        if (!/^image\//.test(file.type || "")) {
          showAvatarError("请选择图片文件");
          return;
        }
        showAvatarError("");
        var objectUrl = URL.createObjectURL(file);
        var img = new Image();
        img.onload = function () {
          var side = Math.min(img.naturalWidth, img.naturalHeight);
          if (!side) {
            URL.revokeObjectURL(objectUrl);
            showAvatarError("这张图片打不开，请换一张");
            return;
          }
          var canvas = document.createElement("canvas");
          canvas.width = 128;
          canvas.height = 128;
          var ctx = canvas.getContext("2d");
          ctx.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, 128, 128);
          URL.revokeObjectURL(objectUrl);
          var wantsPng = file.type === "image/png";
          canvas.toBlob(
            function (blob) {
              if (!blob) {
                showAvatarError("图片处理失败，请换一张");
                return;
              }
              if (blob.size > 200 * 1024 && wantsPng) {
                canvas.toBlob(
                  function (jpegBlob) {
                    if (jpegBlob && jpegBlob.size <= 200 * 1024) acceptUploadBlob(jpegBlob);
                    else showAvatarError("图片压缩后仍超过 200 KB，请换一张");
                  },
                  "image/jpeg",
                  0.88,
                );
                return;
              }
              if (blob.size > 200 * 1024) {
                showAvatarError("图片压缩后仍超过 200 KB，请换一张");
                return;
              }
              acceptUploadBlob(blob);
            },
            wantsPng ? "image/png" : "image/jpeg",
            0.92,
          );
        };
        img.onerror = function () {
          URL.revokeObjectURL(objectUrl);
          showAvatarError("这张图片打不开，请换一张");
        };
        img.src = objectUrl;
      }

      function acceptUploadBlob(blob) {
        pendingBlob = blob;
        if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
        pendingPreviewUrl = URL.createObjectURL(blob);
        uploadPreview.innerHTML = '<img alt="头像预览" src="' + pendingPreviewUrl + '" />';
        syncAvatarSave();
      }

      function saveAvatarUpload() {
        if (!pendingBlob || pickerBusy) return;
        pickerBusy = true;
        showAvatarError("");
        fetch("/api/agents/" + encodeURIComponent(target.id) + "/avatar", {
          method: "POST",
          headers: { "content-type": pendingBlob.type || "application/octet-stream", accept: "application/json" },
          body: pendingBlob,
        })
          .then(function (response) {
            return response
              .json()
              .catch(function () {
                return {};
              })
              .then(function (data) {
                return { status: response.status, data: data || {} };
              });
          })
          .then(function (result) {
            pickerBusy = false;
            if (result.status === 401) {
              location.assign("/login");
              return;
            }
            if (!result.data || result.data.ok !== true) {
              showAvatarError((result.data && result.data.error) || "没有保存成功，请重试");
              return;
            }
            finishAvatarChange("已更新头像");
          })
          .catch(function () {
            pickerBusy = false;
            showAvatarError("网络异常，请重试");
          });
      }

      function checkLinkPreview() {
        var value = urlInput.value.trim();
        linkOk = false;
        syncAvatarSave();
        if (!value) {
          linkPreview.hidden = true;
          linkHint.textContent = LINK_HINT_DEFAULT;
          return;
        }
        if (!/^https?:\/\//i.test(value)) {
          linkPreview.hidden = true;
          linkHint.textContent = "链接要以 http:// 或 https:// 开头";
          return;
        }
        linkHint.textContent = "正在加载预览…";
        var probe = new Image();
        probe.onload = function () {
          if (urlInput.value.trim() !== value) return;
          linkOk = true;
          linkPreviewImg.src = value;
          linkPreview.hidden = false;
          syncAvatarSave();
          linkHint.textContent = "预览加载成功，可以保存";
        };
        probe.onerror = function () {
          if (urlInput.value.trim() !== value) return;
          linkPreview.hidden = true;
          linkHint.textContent = "预览加载失败，请检查链接是否正确";
        };
        probe.src = value;
      }

      function saveAvatarLink() {
        var value = urlInput.value.trim();
        if (!linkOk || !value || pickerBusy) return;
        pickerBusy = true;
        showAvatarError("");
        patch({ avatar_url: value }, "已更新头像").then(function (ok) {
          pickerBusy = false;
          if (ok) ctrl.close();
          else showAvatarError("没有保存成功，请检查链接后重试");
        });
      }

      function restoreDefaultAvatar() {
        if (pickerBusy) return;
        pickerBusy = true;
        showAvatarError("");
        var removeUpload = target.has_custom_avatar
          ? api("DELETE", "/api/agents/" + encodeURIComponent(target.id) + "/avatar").then(function (response) {
              if (response.status === 401) location.assign("/login");
              if (response.status >= 400 || response.status === 0 || response.data.ok === false) {
                throw new Error("没有恢复成功，请重试");
              }
              return true;
            })
          : Promise.resolve(true);
        removeUpload
          .then(function (kept) {
            if (!kept) {
              location.assign("/login");
              return false;
            }
            return patch({ avatar_icon: null, avatar_url: null }, "已恢复默认头像");
          })
          .then(function (ok) {
            pickerBusy = false;
            if (ok) ctrl.close();
            else if (ok === false) showAvatarError("没有恢复成功，请重试");
          })
          .catch(function () {
            pickerBusy = false;
            showAvatarError("网络异常，请重试");
          });
      }

      dialog.addEventListener("click", function (event) {
        var eventTarget = event.target;
        if (eventTarget === dialog) {
          ctrl.close();
          return;
        }
        if (!(eventTarget instanceof Element)) return;
        var tab = eventTarget.closest("[data-avatar-tab]");
        if (tab) {
          showPane(tab.getAttribute("data-avatar-tab"));
          return;
        }
        var cell = eventTarget.closest("[data-avatar-icon]");
        if (cell) {
          applyAvatarIcon(cell.getAttribute("data-avatar-icon"));
          return;
        }
        if (eventTarget.closest("[data-avatar-choose]")) {
          fileInput.click();
          return;
        }
        if (eventTarget.closest("[data-avatar-save]")) {
          if (currentPane === "upload") saveAvatarUpload();
          else if (currentPane === "link") saveAvatarLink();
          return;
        }
        if (eventTarget.closest("[data-avatar-default]")) {
          restoreDefaultAvatar();
          return;
        }
        if (eventTarget.closest("[data-avatar-cancel]")) ctrl.close();
      });
      dialog.addEventListener("input", function (event) {
        if (event.target === searchInput) renderAvatarResults();
        if (event.target === urlInput) {
          if (linkTimer) clearTimeout(linkTimer);
          linkTimer = setTimeout(checkLinkPreview, 350);
        }
      });
      dialog.addEventListener("change", function (event) {
        if (event.target === fileInput) {
          processAvatarFile(fileInput.files && fileInput.files[0]);
          fileInput.value = "";
        }
      });
      dialog.addEventListener("close", function () {
        if (linkTimer) clearTimeout(linkTimer);
        if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
        if (avatarDialog === ctrl) avatarDialog = null;
        dialog.remove();
      });

      if (target.has_custom_avatar) {
        uploadPreview.innerHTML =
          '<img alt="当前头像" src="/api/agents/' + encodeURIComponent(target.id) + '/avatar" />';
      } else if (target.avatar_url) {
        uploadPreview.innerHTML = '<img alt="当前头像" src="' + escapeHtml(target.avatar_url) + '" />';
        urlInput.value = target.avatar_url;
        showPane("link");
        checkLinkPreview();
      } else if (target.avatar_icon) {
        uploadPreview.innerHTML =
          '<svg class="icon" viewBox="0 0 24 24" width="96" height="96" aria-hidden="true"><use href="/icons.svg#avatar-' +
          escapeHtml(target.avatar_icon) +
          '"></use></svg>';
      } else {
        uploadPreview.innerHTML =
          '<svg class="icon" viewBox="0 0 24 24" width="96" height="96" aria-hidden="true"><use href="/icons.svg#icon-bot"></use></svg>';
      }
      renderAvatarResults();
      dialog.showModal();
    }

    function doRotate() {
      guardAction().then(function (ok) {
        if (ok) openRotateConfirm();
      });
    }

    function openRotateConfirm() {
      askConfirm({
        anchor: ctrl.confirmSlot,
        title: "轮换令牌",
        text: "「" + agent.name + "」的旧令牌会立即失效",
        confirmLabel: "轮换令牌",
        danger: true,
      }).then(function (yes) {
        if (!yes || busy) return;
        busy = true;
        api("POST", "/api/agents/" + encodeURIComponent(agent.id) + "/rotate")
          .then(function (result) {
            busy = false;
            if (result.status === 401) {
              location.assign("/login");
              return;
            }
            if (!result.data || result.data.ok !== true || !result.data.token) {
              setStatus((result.data && result.data.error) || "没有轮换成功，请重试", true);
              return;
            }
            endpointWithToken = mcpEndpoint(result.data.token);
            applyEndpointToken();
            changed("已轮换令牌");
            var resultDialog = openFormDialog({
              title: "新令牌",
              bodyHtml: "",
              submitLabel: "完成",
              onSubmit: function (c) {
                c.close();
              },
            });
            resultDialog.showResult(
              "<p>旧令牌已经失效，请复制新令牌并换到设备上</p>" + copyLine(result.data.token, "复制令牌"),
              "我已复制",
            );
          })
          .catch(function () {
            busy = false;
            setStatus("网络异常，请重试", true);
          });
      });
    }

    function doDisable() {
      guardAction().then(function (ok) {
        if (!ok) return;
        busy = true;
        api("PATCH", "/api/agents/" + encodeURIComponent(agent.id), { status: "disabled" })
          .then(function (result) {
            busy = false;
            if (result.status === 401) {
              location.assign("/login");
              return;
            }
            if (!result.data || result.data.ok !== true) {
              setStatus((result.data && result.data.error) || "没有停用成功，请重试", true);
              return;
            }
            ctrl.forceClose();
            changed("已停用");
          })
          .catch(function () {
            busy = false;
            setStatus("网络异常，请重试", true);
          });
      });
    }

    function doDelete() {
      guardAction().then(function (ok) {
        if (ok) openDeleteConfirm();
      });
    }

    function doEnable() {
      guardAction().then(function (ok) {
        if (!ok) return;
        busy = true;
        api("PATCH", "/api/agents/" + encodeURIComponent(agent.id), { status: "active" })
          .then(function (result) {
            busy = false;
            if (result.status === 401) {
              location.assign("/login");
              return;
            }
            if (!result.data || result.data.ok !== true) {
              setStatus((result.data && result.data.error) || "没有启用成功，请重试", true);
              return;
            }
            ctrl.forceClose();
            changed("已启用");
          })
          .catch(function () {
            busy = false;
            setStatus("网络异常，请重试", true);
          });
      });
    }

    function openDeleteConfirm() {
      askConfirm({
        anchor: ctrl.confirmSlot,
        title: "删除 Agent",
        text:
          "删除「" +
          agent.name +
          "」后不可恢复，该 Agent 将无法再访问，它写下的 共享信息等数据会保留",
        confirmLabel: "删除 Agent",
        danger: true,
      }).then(function (yes) {
        if (!yes || busy) return;
        busy = true;
        api("DELETE", "/api/agents/" + encodeURIComponent(agent.id))
          .then(function (result) {
            busy = false;
            if (result.status === 401) {
              location.assign("/login");
              return;
            }
            if (!result.data || result.data.ok !== true) {
              setStatus((result.data && result.data.error) || "没有删除成功，请重试", true);
              return;
            }
            ctrl.forceClose();
            changed("已删除");
          })
          .catch(function () {
            busy = false;
            setStatus("网络异常，请重试", true);
          });
      });
    }

    ctrl.dialog.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-perm-clear]")) {
        setVisiblePerms(!anyPermChecked());
        return;
      }
      if (target.closest("[data-perm-save]")) {
        savePerms();
        return;
      }
      var actBtn = target.closest("[data-agent-act]");
      if (!actBtn || busy || !agent) return;
      var act = actBtn.getAttribute("data-agent-act");
      interacted = true;
      if (act === "rename") doRename();
      else if (act === "move-save") doMoveSave();
      else if (act === "rotate") doRotate();
      else if (act === "disable") doDisable();
      else if (act === "delete") doDelete();
      else if (act === "enable") doEnable();
      else if (act === "avatar") doAvatar();
      else if (act === "auto-skill-generate") doAutoSkillGenerate();
      else if (act === "auto-skill-copy") doAutoSkillCopy();
    });

    ctrl.dialog.addEventListener("change", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var cell = target.closest("[data-perm-cell]");
      if (cell) {
        setPermCell(cell.getAttribute("data-perm-cell"), cell.getAttribute("data-perm-op"), cell.checked);
        return;
      }
      var adv = target.closest("[data-perm-adv]");
      if (adv) setPermAdvanced(adv.getAttribute("data-perm-adv"), adv.getAttribute("data-perm-op"), adv.checked);
    });

    wireManageTabs(ctrl);
    ctrl.dialog.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var tabBtn = target.closest("[data-mtab]");
      if (tabBtn) currentTab = tabBtn.getAttribute("data-mtab") || "overview";
    });
    syncPermUI();
    // ---- This agent's own records (local async fill; never blocks open) ----

    var agentRecordsHtml = null;

    function fillAgentRecords() {
      if (!ctrl.bodyEl || agentRecordsHtml === null) return;
      var body = ctrl.bodyEl.querySelector("[data-agent-records-body]");
      if (body) body.innerHTML = agentRecordsHtml;
    }

    function loadAgentRecords() {
      api("GET", "/api/records?agent_id=" + encodeURIComponent(agentId) + "&limit=8")
        .then(function (result) {
          if (result.status === 401) {
            location.assign("/login");
            return;
          }
          var records =
            result.data && result.data.ok === true && Array.isArray(result.data.records) ? result.data.records : null;
          if (!records) {
            agentRecordsHtml = '<p class="subtle">访问记录暂时读不到</p>';
          } else if (!records.length) {
            agentRecordsHtml = '<p class="subtle">还没有访问记录</p>';
          } else {
            agentRecordsHtml =
              '<ol class="feed">' +
              records
                .map(function (item) {
                  return (
                    '<li><time datetime="' +
                    escapeHtml(new Date(item.at).toISOString()) +
                    '">' +
                    feedStamp(item.at) +
                    '</time><span><span class="tag">' +
                    escapeHtml(item.module_label) +
                    "</span> " +
                    escapeHtml(item.text) +
                    "</span></li>"
                  );
                })
                .join("") +
              "</ol>";
          }
          fillAgentRecords();
        })
        .catch(function () {
          agentRecordsHtml = '<p class="subtle">访问记录暂时读不到</p>';
          fillAgentRecords();
        });
    }


    var initialRefresh = refresh(seed ? { silent: true } : undefined);
    loadAgentRecords();
    loadEndpointToken();
    loadAutoSkill();
    return ctrl;
  }

  function list(html, extraClass) {
    return '<div class="list' + (extraClass ? " " + extraClass : "") + '">' + html + "</div>";
  }

  // Card lists render as a responsive grid (two columns on desktop, one
  // on mobile); row lists keep the plain .list. See .card-grid in
  // components.css for the breakpoints and the equal-height row rules —
  // they live in the shared layer, so every page gets them without opting in.
  function cardList(html) {
    return list(html, "card-grid");
  }

  function stat(label, value, hint, options) {
    options = options || {};
    var loading = options.loading ? ' aria-hidden="true"' : "";
    return '<article class="card stat"' + loading + '><div class="stat-head">' +
      (options.icon ? '<span class="stat-icon">' + iconSvg(options.icon) + '</span>' : "") +
      '<p class="stat-label">' + escapeHtml(label) + '</p>' +
      (options.status ? badge(options.status[0], options.status[1]) : "") +
      '</div><p class="stat-value">' + escapeHtml(value) + "</p>" +
      (hint ? '<p class="subtle stat-caption">' + escapeHtml(hint) + "</p>" : "") +
      "</article>";
  }

  function copyLine(value, label) {
    var text = label || "复制";
    return (
      '<div class="copy-line"><code>' +
      escapeHtml(value) +
      '</code><button type="button" class="copy-btn" data-copy="' +
      escapeHtml(value) +
      '" data-label="' +
      escapeHtml(text) +
      '">' +
      escapeHtml(text) +
      "</button></div>"
    );
  }

  function layout(body) {
    return body;
  }

  function mount(page, html) {
    if (!page) return;
    if (html === undefined) return;
    page.innerHTML = html;
    if (!location.hash) return;
    var node = document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (node && page.contains(node)) node.scrollIntoView();
  }

  var sessionPromise = null;
  var mePromise = null;

  function safeNext(value) {
    if (typeof value !== "string" || value.length === 0 || value.length > 2048) return "/";
    if (value.charAt(0) !== "/" || value.charAt(1) === "/" || value.charAt(1) === "\\") return "/";
    if (value.indexOf("\\") !== -1 || value.indexOf("://") !== -1) return "/";
    if (/[\u0000-\u001f]/.test(value)) return "/";
    if (value.indexOf("/login") === 0) return "/";
    return value;
  }

  function currentUser() {
    if (!sessionPromise) {
      sessionPromise = fetch("/api/auth/me", {
        headers: { accept: "application/json" },
        cache: "no-store",
      }).then(
        function (response) {
          if (!response.ok) return "";
          return response.json().then(
            function (data) {
              if (!data || data.ok !== true || typeof data.username !== "string") return "";
              return data.username.trim();
            },
            function () {
              return "";
            },
          );
        },
        function () {
          return "";
        },
      );
    }
    return sessionPromise;
  }

  function currentMe() {
    if (!mePromise) {
      mePromise = fetch("/api/auth/me", {
        headers: { accept: "application/json" },
        cache: "no-store",
      }).then(
        function (response) {
          if (!response.ok) return null;
          return response.json().then(
            function (data) {
              if (!data || data.ok !== true) return null;
              return data;
            },
            function () {
              return null;
            },
          );
        },
        function () {
          return null;
        },
      );
    }
    return mePromise;
  }

  // Layered account avatar, ported from SMSinBox's paintSidebarAvatar: the
  // uploaded custom avatar first, then the bound GitHub account's avatar,
  // then a GitHub photo when the nickname is a real GitHub handle, then a
  // DiceBear initials avatar generated from the name, then the local initial.
  // Any source that fails to load steps down to the next one.
  function paintAccountAvatar(avatar, me) {
    if (!avatar) return;
    var profileUsername =
      me && typeof me.profile_username === "string" ? me.profile_username.trim() : "";
    var loginName =
      me && me.user && typeof me.user.username === "string" ? me.user.username.trim() : "";
    var display =
      profileUsername || (me && typeof me.username === "string" ? me.username.trim() : "") || loginName;
    var initial = display ? Array.from(display)[0].toUpperCase() : "管";
    var sources = [];
    var custom = me && typeof me.avatar_data === "string" ? me.avatar_data : "";
    if (custom) sources.push(custom);
    var githubAvatar = me && typeof me.github_avatar_url === "string" ? me.github_avatar_url : "";
    if (githubAvatar) sources.push(githubAvatar);
    if (profileUsername) {
      sources.push("https://github.com/" + encodeURIComponent(profileUsername) + ".png?s=96");
    }
    var seed = profileUsername || loginName;
    if (seed) {
      sources.push("https://api.dicebear.com/10.x/initials/svg?seed=" + encodeURIComponent(seed));
    }
    var sig = initial + "|" + sources.join("|");
    if (avatar.getAttribute("data-avatar-sig") === sig) return;
    avatar.setAttribute("data-avatar-sig", sig);
    if (!sources.length) {
      avatar.textContent = initial;
      return;
    }
    var img = document.createElement("img");
    img.alt = "";
    var step = 0;
    img.addEventListener("error", function () {
      step += 1;
      if (step < sources.length) {
        img.src = sources[step];
        return;
      }
      avatar.textContent = initial;
    });
    img.src = sources[0];
    avatar.replaceChildren(img);
  }

  function logout() {
    return fetch("/api/auth/logout", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
    }).then(function (response) {
      if (!response.ok && response.status !== 401) throw new Error("logout");
      sessionPromise = null;
      mePromise = null;
      location.assign("/login");
    });
  }

  function credentialNotice() {
    try {
      if (localStorage.getItem("openmos-credential-notice:" + location.pathname)) return "";
    } catch (_) {}
    return '<div class="callout info credential-notice">' +
      '<span>凭据以明文显示，每次查看都会写入访问记录</span>' +
      '<button type="button" class="ghost" data-dismiss-credential-notice aria-label="关闭凭据提示">×</button></div>';
  }

  function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(value);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.left = "-9999px";
      document.body.append(area);
      area.select();
      var ok = document.execCommand("copy");
      area.remove();
      if (ok) resolve();
      else reject(new Error("copy failed"));
    });
  }

  function formatMinute(value) {
    var time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return "";
    var date = new Date(time);
    if (Number.isNaN(date.getTime())) return "";
    function pad(number) {
      return String(number).padStart(2, "0");
    }
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  // Feed timestamp as two stacked lines: date (YY-MM-DD) over time (HH:MM).
  function feedStamp(value) {
    var time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return "";
    var date = new Date(time);
    if (Number.isNaN(date.getTime())) return "";
    function pad(number) {
      return String(number).padStart(2, "0");
    }
    return (
      '<span class="feed-d">' +
      String(date.getFullYear()).slice(2) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
      '</span><span class="feed-t">' +
      pad(date.getHours()) + ":" + pad(date.getMinutes()) +
      "</span>"
    );
  }

  var closeConfirm = null;

  // Inline confirm. Pages must use this instead of window.confirm.
  function askConfirm(options, legacyOptions) {
    options = legacyOptions || options;
    var host = topOpenDialog();
    if (host) return askConfirmInline(host, options);
    if (closeConfirm) closeConfirm(false);
    return new Promise(function (resolve) {
      var dialog = document.createElement("dialog");
      dialog.className = "modal size-sm";
      var card = document.createElement("div");
      card.className = "modal-card";
      var title = document.createElement("h2");
      title.className = "modal-title";
      title.textContent = options.title || "确认";
      dialog.setAttribute("aria-label", title.textContent);
      var text = document.createElement("p");
      text.className = "modal-body";
      text.textContent = options.text || "";
      var actions = document.createElement("div");
      actions.className = "modal-actions";
      var cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "secondary";
      cancel.textContent = options.cancelLabel || "取消";
      var confirm = document.createElement("button");
      confirm.type = "button";
      confirm.className = options.danger ? "danger" : "";
      confirm.textContent = options.confirmLabel || "确认";
      actions.append(cancel, confirm);
      card.append(title, text, actions);
      dialog.append(card);
      document.body.append(dialog);

      function finish(value) {
        if (closeConfirm === finish) closeConfirm = null;
        dialog.close();
        dialog.remove();
        resolve(value);
      }

      closeConfirm = finish;
      cancel.addEventListener("click", function () { finish(false); });
      dialog.addEventListener("cancel", function (event) {
        event.preventDefault();
        if (!confirm.disabled) finish(false);
      });
      confirm.addEventListener("click", function () {
        confirm.disabled = true;
        cancel.disabled = true;
        confirm.textContent = "处理中…";
        var action = { finish: function () { finish(true); }, request: null };
        confirmingAction = action;
        try {
          if (options.onConfirm) {
            var result = options.onConfirm();
            if (result && !action.request) action.request = Promise.resolve(result).finally(action.finish);
          } else {
            resolve(true);
          }
        } finally {
          queueMicrotask(function () {
            if (confirmingAction === action) confirmingAction = null;
            if (!action.request) finish(true);
          });
        }
      });
      dialog.showModal();
      cancel.focus();
    });
  }

  function topOpenDialog() {
    var dialogs = document.querySelectorAll("dialog[open]");
    return dialogs.length ? dialogs[dialogs.length - 1] : null;
  }

  // Inline sub-view inside an already-open dialog. Used to flatten
  // dialog-in-dialog stacks: sub-actions (rename, move group, confirm,
  // unsaved prompt) switch the current dialog's view instead of opening
  // another <dialog> on top. The panel has no shadow and covers the card.
  function openInlinePanel(dialog, options) {
    var card = dialog.querySelector(".modal-card") || dialog;
    // 面板最多嵌套三层（页面 → 居中面板 → 内联层）：新内联层替换旧的，
    // 不再往上叠；确认层是瞬时覆盖，不算面板嵌套，保留下层表单。
    if (!options.confirm) {
      card.querySelectorAll(".inline-view").forEach(function (old) { old.remove(); });
    }
    var panel = document.createElement("div");
    panel.className = "inline-view";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", options.title || "");
    var heading = document.createElement("h2");
    heading.className = "modal-title";
    heading.textContent = options.title || "";
    var body = document.createElement("div");
    body.className = options.bodyClass || "modal-body";
    body.innerHTML = options.bodyHtml || "";
    hardenInputs(body);
    panel.append(heading, body);
    if (options.footer) panel.append(options.footer);
    card.append(panel);
    return {
      panel: panel,
      body: body,
      close: function () {
        panel.remove();
      },
    };
  }

  function askConfirmInline(host, options) {
    if (closeConfirm) closeConfirm(false);
    return new Promise(function (resolve) {
      var actions = document.createElement("div");
      actions.className = "modal-actions";
      var cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "secondary";
      cancel.textContent = options.cancelLabel || "取消";
      var confirm = document.createElement("button");
      confirm.type = "button";
      confirm.className = options.danger ? "danger" : "";
      confirm.textContent = options.confirmLabel || "确认";
      actions.append(cancel, confirm);
      var panel = openInlinePanel(host, {
        confirm: true,
        title: options.title || "确认",
        bodyHtml: "<p>" + escapeHtml(options.text || "") + "</p>",
        footer: actions,
      });
      var done = false;
      function finish(value) {
        if (done) return;
        done = true;
        if (closeConfirm === finish) closeConfirm = null;
        panel.close();
        resolve(value);
      }
      closeConfirm = finish;
      cancel.addEventListener("click", function () { finish(false); });
      confirm.addEventListener("click", function () {
        confirm.disabled = true;
        cancel.disabled = true;
        confirm.textContent = "处理中…";
        var action = { finish: function () { finish(true); }, request: null };
        confirmingAction = action;
        try {
          if (options.onConfirm) {
            var result = options.onConfirm();
            if (result && !action.request) action.request = Promise.resolve(result).finally(action.finish);
          } else {
            finish(true);
          }
        } finally {
          queueMicrotask(function () {
            if (confirmingAction === action) confirmingAction = null;
            if (!action.request) finish(true);
          });
        }
      });
      cancel.focus();
    });
  }

  function openInlineForm(host, options) {
    if (currentFormDialog) currentFormDialog.close();
    var panel = openInlinePanel(host, {
      title: options.title || "",
      bodyHtml: "",
      bodyClass: "modal-body form-grid",
    });
    var form = document.createElement("form");
    form.className = "modal-form";
    form.setAttribute("novalidate", "");
    var body = panel.body;
    body.innerHTML = options.bodyHtml || "";
    hardenInputs(body);
    var error = document.createElement("p");
    error.className = "field-error modal-error";
    error.hidden = true;
    var actions = document.createElement("div");
    actions.className = "modal-actions";
    if (options.actionsLeftHtml) {
      var actionsLeft = document.createElement("div");
      actionsLeft.className = "modal-actions-left";
      actionsLeft.innerHTML = options.actionsLeftHtml;
      actions.append(actionsLeft);
    }
    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary";
    cancel.textContent = options.cancelLabel || "取消";
    var submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = options.submitLabel || "保存";
    actions.append(cancel, submit);
    form.append(body, error, actions);
    panel.panel.append(form);
    var submitLabel = submit.textContent;
    var ctrl = {
      dialog: host,
      form: form,
      close: function () {
        if (currentFormDialog === ctrl) currentFormDialog = null;
        panel.close();
        if (typeof options.onClose === "function") options.onClose();
      },
      setError: function (message) {
        if (message) {
          error.textContent = message;
          error.hidden = false;
        } else {
          error.textContent = "";
          error.hidden = true;
        }
      },
      setBusy: function (busy) {
        submit.disabled = !!busy;
        cancel.disabled = !!busy;
        submit.textContent = busy ? "处理中…" : submitLabel;
      },
      setBody: function (html) {
        body.innerHTML = html;
        hardenInputs(body);
      },
      showResult: function (html, closeLabel) {
        body.innerHTML = html;
        hardenInputs(body);
        error.hidden = true;
        submit.hidden = true;
        cancel.disabled = false;
        cancel.textContent = closeLabel || "完成";
        cancel.focus();
      },
    };
    currentFormDialog = ctrl;
    cancel.addEventListener("click", function () {
      ctrl.close();
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      ctrl.setError("");
      if (typeof options.onSubmit === "function") options.onSubmit(ctrl);
    });
    var first = form.querySelector("input, textarea, select");
    if (first) first.focus();
    return ctrl;
  }

  var currentFormDialog = null;

  // Shared form dialog built on <dialog>. The element lives on <body>,
  // outside #page, so a page render() (innerHTML swap) never destroys it;
  // it removes itself from the DOM when closed. Pages must use this instead
  // of inline page forms or window.prompt.
  // options: { title, bodyHtml, submitLabel, cancelLabel, size, wide, onSubmit, onClose }
  // size picks a width tier (see components.css); forms default to sm
  // and wide stays as an alias of lg.
  // onSubmit(ctrl) decides what happens next: ctrl.setError() keeps the
  // dialog open with a message, ctrl.showResult() swaps in a result view,
  // ctrl.close() dismisses it.
  function openFormDialog(options) {
    options = options || {};
    var host = topOpenDialog();
    if (host) return openInlineForm(host, options);
    if (currentFormDialog) currentFormDialog.close();
    var dialog = document.createElement("dialog");
    dialog.className =
      "modal" + (options.size === "lg" || options.wide ? " size-lg" : options.size === "md" ? " size-md" : " size-sm");
    dialog.setAttribute("aria-label", options.title || "表单");
    var card = document.createElement("div");
    card.className = "modal-card";
    var heading = document.createElement("h2");
    heading.className = "modal-title";
    heading.textContent = options.title || "";
    var form = document.createElement("form");
    form.className = "modal-form";
    form.setAttribute("novalidate", "");
    var body = document.createElement("div");
    body.className = "modal-body form-grid";
    body.innerHTML = options.bodyHtml || "";
    hardenInputs(body);
    var error = document.createElement("p");
    error.className = "field-error modal-error";
    error.hidden = true;
    var actions = document.createElement("div");
    actions.className = "modal-actions";
    if (options.actionsLeftHtml) {
      var actionsLeft = document.createElement("div");
      actionsLeft.className = "modal-actions-left";
      actionsLeft.innerHTML = options.actionsLeftHtml;
      actions.append(actionsLeft);
    }
    var cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "secondary";
    cancel.textContent = options.cancelLabel || "取消";
    var submit = document.createElement("button");
    submit.type = "submit";
    submit.textContent = options.submitLabel || "保存";
    actions.append(cancel, submit);
    form.append(body, error, actions);
    card.append(heading, form);
    dialog.append(card);
    document.body.append(dialog);

    var submitLabel = submit.textContent;
    var ctrl = {
      dialog: dialog,
      form: form,
      close: function () {
        if (dialog.open) dialog.close();
      },
      setError: function (message) {
        if (message) {
          error.textContent = message;
          error.hidden = false;
        } else {
          error.textContent = "";
          error.hidden = true;
        }
      },
      setBusy: function (busy) {
        submit.disabled = !!busy;
        cancel.disabled = !!busy;
        submit.textContent = busy ? "处理中…" : submitLabel;
      },
      setBody: function (html) {
        body.innerHTML = html;
        hardenInputs(body);
      },
      showResult: function (html, closeLabel) {
        body.innerHTML = html;
        hardenInputs(body);
        error.hidden = true;
        submit.hidden = true;
        cancel.disabled = false;
        cancel.textContent = closeLabel || "完成";
        cancel.focus();
      },
    };
    currentFormDialog = ctrl;
    cancel.addEventListener("click", function () {
      ctrl.close();
    });
    dialog.addEventListener("click", function (event) {
      if (event.target === dialog) ctrl.close();
    });
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      ctrl.setError("");
      if (typeof options.onSubmit === "function") options.onSubmit(ctrl);
    });
    dialog.addEventListener("close", function () {
      document.body.classList.remove("modal-open");
      if (currentFormDialog === ctrl) currentFormDialog = null;
      dialog.remove();
      if (typeof options.onClose === "function") options.onClose();
    });
    dialog.showModal();
    document.body.classList.add("modal-open");
    var first = form.querySelector("input, textarea, select");
    if (first) first.focus();
    return ctrl;
  }


  // Permission badge bubble: hover/focus is CSS; a tap toggles the bubble
  // explicitly on touch devices. Capture phase keeps the tap from opening
  // the surrounding card's management dialog.
  document.addEventListener(
    "click",
    function (event) {
      var target = event.target instanceof Element ? event.target.closest(".perm-badge") : null;
      if (!target) return;
      event.stopPropagation();
      event.preventDefault();
      document.querySelectorAll(".perm-badge.is-tip-open").forEach(function (el) {
        if (el !== target) el.classList.remove("is-tip-open");
      });
      target.classList.toggle("is-tip-open");
    },
    true,
  );
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    var target = event.target instanceof Element ? event.target.closest(".perm-badge") : null;
    if (!target) return;
    event.preventDefault();
    target.classList.toggle("is-tip-open");
  });

  // Route keyboard activation of focusable record and copy targets through click.
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Enter" && event.key !== " ") return;
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.matches("[data-manage], .copy-text[data-copy][role=button]")) return;
    event.preventDefault();
    if (event.repeat && target.matches(".copy-text")) return;
    target.click();
  });

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("[data-dismiss-credential-notice]")) {
      try {
        localStorage.setItem("openmos-credential-notice:" + location.pathname, "1");
      } catch (_) {}
      document.querySelectorAll(".credential-notice").forEach(function (notice) { notice.remove(); });
      return;
    }
    var button = target.closest("[data-copy]");
    if (!button) return;
    var value = button.getAttribute("data-copy") || "";
    if (button.hasAttribute("data-endpoint-copy")) {
      copyText(value).then(
        function () { toast("已复制"); },
        function () { toast("复制失败，请手动复制", "danger"); },
      );
      return;
    }
    var isCopyText = button.classList.contains("copy-text");
    var label = button.getAttribute("data-label") ||
      (isCopyText ? (button._copyOriginal ?? button.textContent) : "复制");
    function showFeedback(message, copied) {
      if ((button.getAttribute("data-copy") || "") !== value) return;
      button._copyOriginal = label;
      button.textContent = message;
      button.classList.toggle("is-copied", copied);
      window.clearTimeout(button._copyTimer);
      button._copyTimer = window.setTimeout(function () {
        if ((button.getAttribute("data-copy") || "") === value) button.textContent = label;
        button.classList.remove("is-copied");
        delete button._copyOriginal;
      }, isCopyText && copied ? 1200 : 1500);
    }
    copyText(value).then(
      function () {
        if (isCopyText) toast("已复制");
        showFeedback(isCopyText ? "已复制 ✓" : "已复制", isCopyText);
      },
      function () {
        showFeedback("请手动复制", false);
      },
    );
  });


  // ---- Custom select enhancer ------------------------------------------------
  // Native <select> elements stay in the DOM as the data source: every
  // existing .value read, FormData harvest and change listener keeps
  // working. Each select gets a styled button + popover list next to it.
  // Skip a select with data-cs-skip; call C.refreshSelects(root) after
  // refilling options from code so the button label re-syncs.
  var csOpenWrap = null;

  function csLabelOf(select) {
    var opt = select.options[select.selectedIndex];
    return opt ? opt.textContent : "";
  }

  function csSyncWrap(wrap) {
    var select = wrap.querySelector("select.cs-native");
    if (!select) return;
    var label = wrap.querySelector(".cs-label");
    if (label) label.textContent = csLabelOf(select);
    var btn = wrap.querySelector(".cs-btn");
    if (btn) btn.disabled = !!select.disabled;
  }

  function csBuildList(wrap) {
    var select = wrap.querySelector("select.cs-native");
    var list = wrap.querySelector(".cs-list");
    if (!select || !list) return;
    if (!select.options.length) {
      list.innerHTML = '<div class="cs-empty">无可选项</div>';
      return;
    }
    var html = "";
    Array.prototype.forEach.call(select.options, function (opt, idx) {
      var selected = idx === select.selectedIndex;
      html +=
        '<button type="button" class="cs-opt' +
        (selected ? " is-selected" : "") +
        '" role="option" data-cs-index="' +
        idx +
        '" aria-selected="' +
        (selected ? "true" : "false") +
        '"' +
        (opt.disabled ? " disabled" : "") +
        '><span class="cs-opt-text">' +
        escapeHtml(opt.textContent) +
        "</span>" +
        (selected
          ? '<svg class="icon cs-check" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
          : "") +
        "</button>";
    });
    list.innerHTML = html;
  }

  function csCloseList() {
    if (!csOpenWrap) return;
    var list = csOpenWrap.querySelector(".cs-list");
    if (list) list.hidden = true;
    var btn = csOpenWrap.querySelector(".cs-btn");
    if (btn) btn.setAttribute("aria-expanded", "false");
    csOpenWrap = null;
  }

  function csPositionList(wrap) {
    var list = wrap.querySelector(".cs-list");
    var btn = wrap.querySelector(".cs-btn");
    if (!list || !btn) return;
    var rect = btn.getBoundingClientRect();
    var gap = 6;
    var margin = 8;
    var width = Math.min(Math.max(rect.width, 160), window.innerWidth - margin * 2);
    var left = Math.min(Math.max(rect.left, margin), window.innerWidth - width - margin);
    var spaceBelow = window.innerHeight - rect.bottom - gap - margin;
    var spaceAbove = rect.top - gap - margin;
    var openUp = spaceBelow < 120 && spaceAbove > spaceBelow;
    var maxHeight = Math.max(120, Math.min(260, openUp ? spaceAbove : spaceBelow));
    list.style.position = "fixed";
    list.style.left = left + "px";
    list.style.width = width + "px";
    list.style.minWidth = "0";
    list.style.maxWidth = "none";
    list.style.maxHeight = maxHeight + "px";
    list.style.top = openUp ? "auto" : rect.bottom + gap + "px";
    list.style.bottom = openUp ? window.innerHeight - rect.top + gap + "px" : "auto";
  }

  function csOpenList(wrap) {
    if (csOpenWrap === wrap) return;
    csCloseList();
    csBuildList(wrap);
    var list = wrap.querySelector(".cs-list");
    var btn = wrap.querySelector(".cs-btn");
    if (btn && window.innerHeight - btn.getBoundingClientRect().bottom < 134) {
      btn.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    }
    if (list) list.hidden = false;
    if (btn) btn.setAttribute("aria-expanded", "true");
    csOpenWrap = wrap;
    csPositionList(wrap);
    // The trigger can move right after this click (the shell hoists
    // page-head actions back into the topbar after bridging a click),
    // which would leave the fixed list anchored to the stale spot.
    // Re-anchor once the move has settled.
    if (window.requestAnimationFrame) {
      window.requestAnimationFrame(function () {
        if (csOpenWrap === wrap) csPositionList(wrap);
      });
    }
  }

  function enhanceSelect(select) {
    if (!select || select.dataset.csEnhanced) return;
    if (select.hasAttribute("data-cs-skip") || select.multiple || select.size > 1) return;
    if (!select.parentNode) return;
    select.dataset.csEnhanced = "1";
    var wrap = document.createElement("span");
    wrap.className = "cs-wrap";
    select.parentNode.insertBefore(wrap, select);
    wrap.appendChild(select);
    select.classList.add("cs-native");
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cs-btn";
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    btn.innerHTML =
      '<span class="cs-label"></span>' +
      '<svg class="icon cs-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var list = document.createElement("div");
    list.className = "cs-list";
    list.setAttribute("role", "listbox");
    list.hidden = true;
    wrap.append(btn, list);
    csSyncWrap(wrap);
    btn.addEventListener("click", function () {
      if (btn.disabled) return;
      if (csOpenWrap === wrap) csCloseList();
      else csOpenList(wrap);
    });
    list.addEventListener("click", function (event) {
      var target = event.target instanceof Element ? event.target.closest("[data-cs-index]") : null;
      if (!target || target.disabled) return;
      var idx = Number(target.getAttribute("data-cs-index"));
      if (select.selectedIndex !== idx) {
        select.selectedIndex = idx;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      csSyncWrap(wrap);
      csCloseList();
      btn.focus();
    });
    select.addEventListener("change", function () {
      csSyncWrap(wrap);
    });
  }

  function refreshSelects(root) {
    var scope = root && root.querySelectorAll ? root : document;
    if (root && root.tagName === "SELECT") enhanceSelect(root);
    Array.prototype.forEach.call(scope.querySelectorAll("select"), enhanceSelect);
    Array.prototype.forEach.call(scope.querySelectorAll(".cs-wrap"), function (wrap) {
      csSyncWrap(wrap);
      if (csOpenWrap === wrap) csBuildList(wrap);
    });
  }

  function initCustomSelects() {
    if (!document.body) return;
    refreshSelects(document);
    document.addEventListener("click", function (event) {
      if (csOpenWrap && !csOpenWrap.contains(event.target)) csCloseList();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") csCloseList();
    });
    window.addEventListener("resize", function () {
      if (csOpenWrap) csPositionList(csOpenWrap);
    });
    document.addEventListener(
      "scroll",
      function (event) {
        if (!csOpenWrap) return;
        if (event.target instanceof Element && csOpenWrap.contains(event.target)) return;
        csPositionList(csOpenWrap);
      },
      true,
    );
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        Array.prototype.forEach.call(mutation.addedNodes, function (node) {
          if (!(node instanceof Element)) return;
          if (node.tagName === "SELECT") enhanceSelect(node);
          else if (node.querySelectorAll) {
            Array.prototype.forEach.call(node.querySelectorAll("select"), enhanceSelect);
          }
        });
      });
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initCustomSelects);
  } else {
    initCustomSelects();
  }


  var currentGroupManager = null;

  // Anchored group-manager popover, one shared implementation for every
  // board: a page's 「分组管理」 button opens it with that page's groups
  // in display order. Row layout (per the maintainer's sketch): drag handle on the
  // left (Pointer Events, mouse and touch), the group name in the middle
  // (clicking the name opens the caller's rename dialog) with its member
  // count, then ↑ / ↓ step buttons (first row cannot go up, last row
  // cannot go down) and a round delete button on the right. Dragging and
  // the step buttons share the caller's onReorder persistence path. The
  // delete button runs the caller's confirm flow, anchored at the panel's
  // own confirm slot; the footer button opens the caller's create dialog.
  // The panel mirrors the page's state via options.onSettled(), re-read
  // whenever #page re-renders, so it refreshes itself after any of the
  // caller's operations land.
  // options: { anchor, title, groups, counts, onCreate, onRename,
  //            onDelete, onReorder, onSettled }
  function openGroupManager(options) {
    options = options || {};
    var anchor = options.anchor;
    if (!anchor) return;
    if (currentGroupManager) {
      var sameAnchor = currentGroupManager.anchor === anchor;
      currentGroupManager.close();
      if (sameAnchor) return;
    }
    var pop = document.createElement("div");
    pop.className = "group-manager-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", options.title || "分组管理");
    var head = document.createElement("div");
    head.className = "gm-head";
    var title = document.createElement("span");
    title.className = "gm-title";
    title.textContent = options.title || "分组管理";
    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "gm-close";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.innerHTML =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
    head.append(title, closeBtn);
    var listEl = document.createElement("div");
    listEl.className = "gm-list";
    var slot = document.createElement("div");
    slot.className = "gm-confirm-slot";
    var foot = document.createElement("div");
    foot.className = "gm-foot";
    var createBtn = document.createElement("button");
    createBtn.type = "button";
    createBtn.className = "gm-create";
    createBtn.textContent = "新建分组";
    foot.append(createBtn);
    pop.append(head, listEl, slot, foot);
    document.body.append(pop);

    var HANDLE_SVG =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
    var UP_SVG =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    var DOWN_SVG =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M19 12l-7 7-7-7"/></svg>';
    var DEL_SVG =
      '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

    var data = { groups: (options.groups || []).slice(), counts: options.counts || {} };
    var dragging = false;
    var closed = false;
    var lastSignature = null;

    function signature() {
      return data.groups
        .map(function (g) {
          return g.id + ":" + g.name + ":" + (data.counts[g.id] || 0);
        })
        .join("|");
    }

    function currentIds() {
      return data.groups.map(function (g) {
        return g.id;
      });
    }

    function draw() {
      if (closed || dragging) return;
      lastSignature = signature();
      listEl.innerHTML = "";
      if (!data.groups.length) {
        var empty = document.createElement("p");
        empty.className = "gm-empty";
        empty.textContent = "还没有分组";
        listEl.append(empty);
        return;
      }
      data.groups.forEach(function (group, index) {
        var row = document.createElement("div");
        row.className = "gm-row";
        row.setAttribute("data-gm-id", group.id);
        var handle = document.createElement("span");
        handle.className = "gm-handle";
        handle.setAttribute("data-gm-handle", "");
        handle.setAttribute("aria-label", "拖动排序");
        handle.innerHTML = HANDLE_SVG;
        var name = document.createElement("button");
        name.type = "button";
        name.className = "gm-name";
        name.setAttribute("data-gm-rename", "");
        name.title = "改名";
        var nameText = document.createElement("span");
        nameText.className = "gm-name-text";
        nameText.textContent = group.name;
        var count = document.createElement("span");
        count.className = "gm-count";
        count.textContent = (data.counts[group.id] || 0) + " 个";
        name.append(nameText, count);
        var up = document.createElement("button");
        up.type = "button";
        up.className = "gm-move";
        up.setAttribute("data-gm-move", "up");
        up.setAttribute("aria-label", "上移");
        up.innerHTML = UP_SVG;
        if (index === 0) up.disabled = true;
        var down = document.createElement("button");
        down.type = "button";
        down.className = "gm-move";
        down.setAttribute("data-gm-move", "down");
        down.setAttribute("aria-label", "下移");
        down.innerHTML = DOWN_SVG;
        if (index === data.groups.length - 1) down.disabled = true;
        var del = document.createElement("button");
        del.type = "button";
        del.className = "gm-del";
        del.setAttribute("data-gm-delete", "");
        del.setAttribute("aria-label", "删除分组");
        del.innerHTML = DEL_SVG;
        row.append(handle, name, up, down, del);
        listEl.append(row);
      });
    }

    function place() {
      var rect = anchor.getBoundingClientRect();
      var width = Math.min(320, window.innerWidth - 16);
      pop.style.width = width + "px";
      var left = rect.right - width;
      if (left < 8) left = 8;
      if (left + width > window.innerWidth - 8) left = window.innerWidth - width - 8;
      pop.style.left = left + "px";
      var height = pop.offsetHeight;
      var top = rect.bottom + 6;
      if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
      pop.style.top = top + "px";
    }

    var page = document.getElementById("page");
    var observer = null;
    var syncTimer = 0;
    function syncFromPage() {
      if (closed || dragging) return;
      if (typeof options.onSettled !== "function") return;
      var next = options.onSettled();
      if (!next) return;
      data.groups = (next.groups || []).slice();
      data.counts = next.counts || {};
      if (signature() !== lastSignature) draw();
    }
    if (page && window.MutationObserver) {
      observer = new MutationObserver(function () {
        if (syncTimer) return;
        syncTimer = window.setTimeout(function () {
          syncTimer = 0;
          syncFromPage();
        }, 60);
      });
      observer.observe(page, { childList: true, subtree: true });
    }

    function close() {
      if (closed) return;
      closed = true;
      if (observer) observer.disconnect();
      if (syncTimer) window.clearTimeout(syncTimer);
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("keydown", onKey, true);
      if (currentGroupManager === ctrl) currentGroupManager = null;
      pop.remove();
    }
    var ctrl = { anchor: anchor, close: close };
    currentGroupManager = ctrl;

    function onOutside(event) {
      if (closed) return;
      if (pop.contains(event.target)) return;
      if (anchor.contains && anchor.contains(event.target)) return;
      // A modal dialog (rename / create / confirm is inline, dialogs are
      // not) sits above the panel: interacting with it must not close us.
      if (document.querySelector("dialog[open]")) return;
      close();
    }
    function onKey(event) {
      if (event.key !== "Escape") return;
      if (document.querySelector("dialog[open]")) return;
      close();
    }
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("keydown", onKey, true);
    if (window.requestAnimationFrame) window.requestAnimationFrame(function () { if (!closed) place(); });
    closeBtn.addEventListener("click", close);
    createBtn.addEventListener("click", function () {
      if (typeof options.onCreate === "function") options.onCreate();
    });

    listEl.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var row = target.closest(".gm-row");
      if (!row) return;
      var id = row.getAttribute("data-gm-id");
      var group = null;
      data.groups.forEach(function (g) {
        if (g.id === id) group = g;
      });
      if (!group) return;
      var moveBtn = target.closest("[data-gm-move]");
      if (moveBtn) {
        if (moveBtn.disabled) return;
        var idx = data.groups.indexOf(group);
        var swap = moveBtn.getAttribute("data-gm-move") === "up" ? idx - 1 : idx + 1;
        if (swap < 0 || swap >= data.groups.length) return;
        var tmp = data.groups[idx];
        data.groups[idx] = data.groups[swap];
        data.groups[swap] = tmp;
        draw();
        if (typeof options.onReorder === "function") options.onReorder(currentIds());
        return;
      }
      if (target.closest("[data-gm-delete]")) {
        if (typeof options.onDelete === "function") options.onDelete(group, slot);
        return;
      }
      if (target.closest("[data-gm-rename]")) {
        if (typeof options.onRename === "function") options.onRename(group);
      }
    });

    listEl.addEventListener("pointerdown", function (event) {
      var handle = event.target instanceof Element ? event.target.closest("[data-gm-handle]") : null;
      if (!handle) return;
      var row = handle.closest(".gm-row");
      if (!row) return;
      event.preventDefault();
      var origIds = currentIds();
      var startY = event.clientY;
      dragging = true;
      row.classList.add("is-dragging");
      listEl.classList.add("is-dragging");
      try {
        handle.setPointerCapture(event.pointerId);
      } catch (error) {
        /* capture is best-effort */
      }
      function onMove(moveEvent) {
        row.style.transform = "translateY(" + (moveEvent.clientY - startY) + "px)";
        var next = row.nextElementSibling;
        if (next && next.classList.contains("gm-row")) {
          var nr = next.getBoundingClientRect();
          if (moveEvent.clientY > nr.top + nr.height / 2) {
            listEl.insertBefore(row, next.nextElementSibling);
            startY += nr.height;
            row.style.transform = "translateY(" + (moveEvent.clientY - startY) + "px)";
            return;
          }
        }
        var prev = row.previousElementSibling;
        if (prev && prev.classList.contains("gm-row")) {
          var pr = prev.getBoundingClientRect();
          if (moveEvent.clientY < pr.top + pr.height / 2) {
            listEl.insertBefore(row, prev);
            startY -= pr.height;
            row.style.transform = "translateY(" + (moveEvent.clientY - startY) + "px)";
          }
        }
      }
      function onUp() {
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
        handle.removeEventListener("pointercancel", onUp);
        row.classList.remove("is-dragging");
        listEl.classList.remove("is-dragging");
        row.style.transform = "";
        dragging = false;
        var ids = Array.prototype.map.call(listEl.querySelectorAll(".gm-row"), function (r) {
          return r.getAttribute("data-gm-id");
        });
        var byId = {};
        data.groups.forEach(function (g) {
          byId[g.id] = g;
        });
        data.groups = ids
          .map(function (gid) {
            return byId[gid];
          })
          .filter(Boolean);
        draw();
        if (ids.join("|") !== origIds.join("|") && typeof options.onReorder === "function") {
          options.onReorder(ids);
        }
      }
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
      handle.addEventListener("pointercancel", onUp);
    });

    draw();
    place();
  }

  // ---- 共享说明气泡（ⓘ）------------------------------------------
  // 全站 ⓘ（.agenda-hint / .cm-i）统一由这里定位：下方优先，下方
  // 不够翻到上方，横向钳制在视口内，固定定位压过输入框与相邻
  // 控件。旧 CSS 气泡贴左/贴右展开会盖住标签与说明文字，且
  // agenda-hint 还带 title 触发原生 tooltip 双叠；这里接管后
  // CSS 气泡退场（html.hint-js），残留 title 也摘掉。
  (function bindHintBubbles() {
    if (typeof document === "undefined" || !document.addEventListener) return;
    document.documentElement.classList.add("hint-js");
    var bubble = null;
    var current = null;
    function hintText(el) {
      return el.getAttribute("data-hint") || el.getAttribute("data-cm-hint") || el.getAttribute("title") || "";
    }
    function hide() {
      if (bubble) bubble.hidden = true;
      current = null;
    }
    function show(el) {
      var text = hintText(el);
      if (!text) return;
      if (el.hasAttribute("title")) el.removeAttribute("title");
      if (!bubble) {
        bubble = document.createElement("div");
        bubble.className = "hint-bubble";
        bubble.setAttribute("role", "tooltip");
      }
      var host = (el.closest && el.closest("dialog[open]")) || document.body;
      if (bubble.parentNode !== host) host.append(bubble);
      current = el;
      bubble.style.left = "0px";
      bubble.style.top = "0px";
      bubble.textContent = text;
      bubble.hidden = false;
      var rect = el.getBoundingClientRect();
      var bw = bubble.offsetWidth;
      var bh = bubble.offsetHeight;
      var margin = 8;
      // 四个方向都算一遍：出视口罚分，与输入框/按钮/选择框重叠
      // 按面积罚分，选罚分最小的——气泡不盖输入框和相邻控件，
      // 窄屏也钳在视口内。右侧优先（标签旁的 ⓘ 右边通常是空的）。
      var controls = [];
      document.querySelectorAll("input, select, textarea, button, h1, h2, h3, h4").forEach(function (node) {
        if (node === el || node.offsetParent === null) return;
        var r = node.getBoundingClientRect();
        if (r.width && r.height && r.bottom > 0 && r.top < window.innerHeight) controls.push({ rect: r, weight: /^H[1-4]$/.test(node.tagName) ? 1 : 4 });
      });
      function score(left, top) {
        var penalty = 0;
        if (left < margin) penalty += (margin - left) * 100;
        if (top < margin) penalty += (margin - top) * 100;
        if (left + bw > window.innerWidth - margin) penalty += (left + bw - window.innerWidth + margin) * 100;
        if (top + bh > window.innerHeight - margin) penalty += (top + bh - window.innerHeight + margin) * 100;
        controls.forEach(function (item) {
          var r = item.rect;
          var ox = Math.min(left + bw, r.right) - Math.max(left, r.left);
          var oy = Math.min(top + bh, r.bottom) - Math.max(top, r.top);
          if (ox > 0 && oy > 0) penalty += ox * oy * item.weight;
        });
        return penalty;
      }
      var midY = rect.top + rect.height / 2 - bh / 2;
      var candidates = [
        [rect.right + 6, midY],
        [rect.left - bw - 6, midY],
        [rect.left, rect.bottom + 6],
        [rect.left, rect.top - bh - 6]
      ];
      var best = candidates[0];
      var bestScore = Infinity;
      candidates.forEach(function (c) {
        var left = Math.min(Math.max(margin, c[0]), Math.max(margin, window.innerWidth - bw - margin));
        var top = Math.min(Math.max(margin, c[1]), Math.max(margin, window.innerHeight - bh - margin));
        var value = score(left, top);
        if (value < bestScore) { bestScore = value; best = [left, top]; }
      });
      bubble.style.left = best[0] + "px";
      bubble.style.top = best[1] + "px";
    }
    function targetOf(event) {
      var t = event.target;
      return t && t.closest ? t.closest(".agenda-hint, .cm-i") : null;
    }
    document.addEventListener("mouseover", function (event) {
      var el = targetOf(event);
      if (el && el !== current) show(el);
    });
    document.addEventListener("mouseout", function (event) {
      var el = targetOf(event);
      if (el && el === current && !el.contains(event.relatedTarget)) hide();
    });
    document.addEventListener("focusin", function (event) {
      var el = targetOf(event);
      if (el) show(el);
    });
    document.addEventListener("focusout", function (event) {
      if (targetOf(event)) hide();
    });
    document.addEventListener("click", function (event) {
      var el = targetOf(event);
      if (el) { if (current === el && bubble && !bubble.hidden) hide(); else show(el); }
      else hide();
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") hide();
    });
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
  })();

  window.HiveCommon = {
    api: api,
    escapeHtml: escapeHtml,
    safeHref: function (raw) {
      if (typeof raw !== "string" || /[\x00-\x20\\]/.test(raw)) return "#";
      if (/^\/(?!\/)/.test(raw)) return raw;
      try {
        var url = new URL(raw);
        if (url.protocol === "https:" && !url.username && !url.password) return url.href;
      } catch (_) {}
      return "#";
    },
    safeColor: function (raw) { return /^#[0-9a-f]{6}$/i.test(raw) ? raw : "#CC785C"; },
    val: val,
    statusMeta: statusMeta,
    statusPill: statusPill,
    emptyState: emptyState,
    uploadTray: uploadTray,
    section: section,
    badge: badge,
    explain: explain,
    facts: facts,
    record: record,
    list: list,
    cardList: cardList,
    stat: stat,
    copyLine: copyLine,
    layout: layout,
    mount: mount,
    vaultPicker: function (choose) {
      var choices = [["secret","保险库条目"],["connection","密码管理器连接"]];
      var ctrl = openFormDialog({
        title: "选择添加类型",
        bodyHtml: choices.map(function (item) {
          return '<button class="secondary" type="button" data-vault-choice="' + item[0] + '">' + item[1] + '</button>';
        }).join("")
      });
      ctrl.form.querySelector('[type="submit"]').hidden = true;
      ctrl.form.addEventListener("click", function (event) {
        var btn = event.target.closest("[data-vault-choice]");
        if (!btn) return;
        var kind = btn.dataset.vaultChoice;
        ctrl.close();
        var dest = kind === "secret" ? "/vault" : "/vault/password-managers";
        if (location.pathname === dest) choose(kind);
        else location.assign(dest + "?add=" + kind);
      });
    },
    consumeVaultChoice: function (choices, choose) {
      var url = new URL(location.href);
      var kind = url.searchParams.get("add");
      if (choices.indexOf(kind) < 0) return;
      url.searchParams.delete("add");
      history.replaceState(null, "", url);
      choose(kind);
    },
    safeNext: safeNext,
    currentUser: currentUser,
    currentMe: currentMe,
    paintAccountAvatar: paintAccountAvatar,
    logout: logout,
    formatMinute: formatMinute,
    feedStamp: feedStamp,
    askConfirm: askConfirm,
    openFormDialog: openFormDialog,
    openGroupManager: openGroupManager,
    openMenu: openMenu,
    apiConnectionRow: apiConnectionRow,
    copyText: copyText,
    credentialNotice: credentialNotice,
    openManageDialog: openManageDialog,
    closeCurrentOverlay: closeCurrentOverlay,
    openSidePanel: openSidePanel,
    openAgentManage: openAgentManage,
    manageInfoHead: manageInfoHead,
    endpointDisplayText: endpointDisplayText,
    wireManageTabs: wireManageTabs,
    permSummaryOf: permTextOf,
    permTagsOf: permTagsHtml,
    metaGrid: metaGrid,
    activityAge: activityAge,
    iconSvg: iconSvg,
    refreshButton: refreshButton,
    agentAvatarHtml: agentAvatarHtml,
    addBar: addBar,
    pageSearch: pageSearch,
    groupSelect: groupSelect,
    toast: toast,
    groupedSections: groupedSections,
    refreshSelects: refreshSelects,
  };
})();
