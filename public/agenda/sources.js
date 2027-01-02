// 数据源配置视图（邮件板块 · 数据源）：账户、授权、日历/清单选择、
// 订阅输出与提醒默认值；日程页数据源子页签只读展示同一批数据。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var state = A.state;

  var PROVIDER_LABELS = { ics: "ICS 订阅", google: "Google", microsoft: "Microsoft", caldav: "CalDAV", todoist: "Todoist", ticktick: "TickTick", dida365: "嘀嗒清单" };

  var AUTH_STATUS = {
    pending: ["idle", "待授权"],
    ok: ["ok", "已授权"],
    reauth: ["danger", "需重新授权"],
    forbidden: ["danger", "权限不足"],
    error: ["danger", "异常"],
  };

  function authPill(status) {
    var meta = AUTH_STATUS[status] || ["idle", status || ""];
    return '<span class="status-indicator" data-status="' + meta[0] + '">' + C.escapeHtml(meta[1]) + "</span>";
  }

  function action(attr, id, label, icon, extra) {
    return '<button type="button" class="secondary icon-btn" title="' + label + '" aria-label="' + label +
      '" ' + attr + '="' + C.escapeHtml(id) + '" ' + (extra || "") + '>' + C.iconSvg(icon) + '</button>';
  }

  function accountCard(account) {
    var needsMailReauth = account.provider === "microsoft" && account.auth_status === "ok" && account.mail_scope_status === "needs_reauth";
    var mailSharedOk = account.provider === "microsoft" && account.auth_status === "ok" && account.mail_scope_status === "ok";
    var actions = action("data-account-sync", account.id, "同步", "refresh");
    if (account.provider === "google" || account.provider === "microsoft" || account.provider === "ticktick" || account.provider === "dida365") {
      actions += action("data-account-authorize", account.id, needsMailReauth || account.auth_status === "reauth" ? "重新授权" : "授权", "key");
    } else if (["caldav", "todoist"].includes(account.provider)) {
      actions += action("data-account-authorize", account.id, "验证", "shield");
    }
    actions += action("data-account-toggle", account.id, account.enabled ? "暂停" : "启用", "power") +
      action("data-account-delete", account.id, "断开", "trash", 'data-confirm-delete data-delete-name="日程数据源" data-delete-effect="断开后清除该数据源的缓存事项"');
    var statusHtml = needsMailReauth
      ? '<span class="mail-scope"><span class="status-indicator" data-status="warn">需补齐邮件权限</span>' + A.infoIcon("重新授权当前连接即可同时用于日程与邮件，无需新建连接") + "</span>"
      : authPill(account.auth_status);
    var last = Math.max(0, ...state.sources.filter(function (s) { return s.account_id === account.id; })
      .map(function (s) { return s.last_synced_at || 0; }));
    return C.record({
      icon: account.provider === "microsoft" ? "os-windows" : account.provider === "google" ? "calendar" : "plug",
      title: account.label,
      pill: PROVIDER_LABELS[account.provider] || account.provider,
      statusHtml: account.enabled ? statusHtml : '<span class="status-indicator" data-status="idle">已暂停</span>',
      extra: '<div class="sync-age">' + C.iconSvg("clock") + '最后同步 · ' + (last ? C.activityAge(last) : "从未") + (mailSharedOk ? " · 日程 · 邮件" : "") + '</div>',
      actions: actions,
    });
  }

  function collectionCard(source) {
    var id = source.collection_id;
    var actions = action("data-collection-toggle", id, source.visible ? "隐藏" : "显示", source.visible ? "eye" : "eye-off", 'data-field="visible"') +
      action("data-collection-toggle", id, source.enabled ? "暂停" : "恢复", "power", 'data-field="enabled"') +
      action("data-collection-toggle", id, source.reminder_enabled ? "关提醒" : "开提醒", "bell", 'data-field="reminder_enabled" aria-pressed="' + Boolean(source.reminder_enabled) + '"');
    return C.record({
      icon: source.kind === "todo" ? "tasks" : "calendar",
      title: source.collection_name,
      statusHtml: A.statusIndicator(source.status),
      pillHtml: '<span class="agenda-dot" aria-hidden="true" style="background:' + C.safeColor(source.color) + '"></span>',
      extra: '<div class="sync-age">' + C.iconSvg("clock") + C.escapeHtml(source.account_label) + ' · ' +
        (source.last_synced_at ? C.activityAge(source.last_synced_at) : "从未") + '</div>' +
        (source.error_code ? '<span class="badge is-danger">' + C.escapeHtml(source.error_code) + '</span>' : ""),
      actions: actions,
    });
  }

  function accountsSection() {
    var body = state.accounts.length
      ? C.cardList(state.accounts.map(accountCard).join(""))
      : C.emptyState("还没有账户", "");
    var add =
      A.infoIcon("添加 ICS 订阅、连接 Google / Microsoft / TickTick / 嘀嗒清单、配置 CalDAV 或 Todoist 后，同步会自动开始") +
      ' <button type="button" data-action="add-account" aria-label="添加账户" title="添加账户">' + C.iconSvg("plus") + '添加</button>';
    return C.section("账户", state.accounts.length ? state.accounts.length + " 个" : "", body, add);
  }

  function collectionsSection() {
    var body = state.sources.length
      ? C.cardList(state.sources.map(collectionCard).join(""))
      : C.emptyState("还没有集合", "");
    return C.section(
      "日历与清单",
      state.sources.length ? state.sources.length + " 个" : "",
      body,
      A.infoIcon("暂停同步仍保留缓存可看；授权失效或同步失败时也显示可用缓存")
    );
  }

  function feedsSection() {
    var body = state.feeds.length
      ? C.cardList(state.feeds.map(function (feed) {
          var names = (feed.collections || []).map(function (id) {
            var source = A.sourceById(id);
            return source ? source.collection_name : id;
          }).join("、");
          return C.record({
            icon: "gateway",
            title: feed.label,
            status: feed.revoked ? "disabled" : "active",
            facts: [
              ["范围", C.escapeHtml(names || "未选择")],
              ["模式", feed.mode === "busy" ? "仅忙闲" : feed.mode === "no_notes" ? "隐藏备注" : "完整"],
              ["最近拉取", feed.last_used_at ? C.escapeHtml(C.formatMinute(feed.last_used_at) || "未知") : "未拉取"],
            ],
            actions: feed.revoked ? "" : '<button type="button" class="danger" data-confirm-delete data-delete-name="日历订阅" data-delete-effect="此订阅地址将立即失效" data-feed-revoke="' + C.escapeHtml(feed.id) + '">吊销</button>',
          });
        }).join(""))
      : C.emptyState("还没有订阅", "");
    return C.section(
      "订阅输出",
      state.feeds.length ? state.feeds.length + " 条" : "",
      body,
      '<button type="button" class="secondary" data-action="add-feed">生成订阅</button>'
    );
  }

  function settingsSection() {
    var body =
      '<label>显示时区<input name="display_timezone" value="' + C.escapeHtml(state.settings.display_timezone) + '" autocomplete="off" /></label>' +
      '<label>默认提醒时间<input name="default_local_time" value="' + C.escapeHtml(state.settings.default_local_time) + '" placeholder="HH:MM" autocomplete="off" /></label>' +
      '<div class="card-actions"><button type="button" class="secondary" data-action="save-settings">保存设置</button></div>';
    return C.section(
      "显示与提醒",
      "",
      body,
      A.infoIcon("显示时区决定倒数日按哪里的自然日计算，也用于提醒的当地时间换算")
    );
  }

  function render() {
    if (!state.loaded.sources) {
      return '<div class="stack">' + C.section("数据源", "", C.emptyState("正在读取", "")) + "</div>";
    }
    if (state.error) {
      return '<div class="stack">' + C.section("数据源", "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>") + "</div>";
    }
    return (
      '<div class="stack" id="agenda-settings-anchor">' +
      accountsSection() +
      collectionsSection() +
      settingsSection() +
      window.AgendaReminders.remindersSection() +
      feedsSection() +
      "</div>"
    );
  }


  function displayAccountCard(account) {
    var needsMailReauth = account.provider === "microsoft" && account.auth_status === "ok" && account.mail_scope_status === "needs_reauth";
    var mailSharedOk = account.provider === "microsoft" && account.auth_status === "ok" && account.mail_scope_status === "ok";
    var facts = [["集合", account.collection_count + " 个"]];
    if (mailSharedOk) facts.push(["范围", "日程 · 邮件"]);
    return C.record({
      icon: "plug",
      title: account.label,
      status: account.enabled ? "enabled" : "paused",
      pillHtml: C.escapeHtml(PROVIDER_LABELS[account.provider] || account.provider),
      statusHtml: needsMailReauth
        ? '<span class="status-indicator" data-status="warn">需补齐邮件权限</span>' + A.infoIcon("前往数据源页重新授权即可同时用于日程与邮件")
        : authPill(account.auth_status),
      facts: facts,
    });
  }

  function displayCollectionCard(source) {
    return C.record({
      icon: source.kind === "todo" ? "tasks" : "calendar",
      title: source.collection_name,
      statusHtml: A.statusIndicator(source.status),
      pillHtml: '<span class="agenda-dot" aria-hidden="true" style="background:' + C.safeColor(source.color) + '"></span>',
      facts: [
        ["账户", C.escapeHtml(source.account_label)],
        ["类型", source.kind === "todo" ? "清单" : "日历"],
        ["最后同步", source.last_synced_at ? C.escapeHtml(C.formatMinute(source.last_synced_at) || "未知") : "从未"],
      ],
    });
  }

  // 日程页只展示：配置统一在邮件板块 · 数据源。
  function renderDisplay() {
    var link = '<a class="button secondary" href="/mail?tab=sources" data-mail-goto="sources">管理数据源</a>';
    if (!state.loaded.sources) {
      return '<div class="stack">' + C.section("数据源", "", C.emptyState("正在读取", ""), link) + "</div>";
    }
    var accounts = state.accounts.length
      ? C.cardList(state.accounts.map(displayAccountCard).join(""))
      : C.emptyState("还没有账户", "");
    var collections = state.sources.length
      ? C.cardList(state.sources.map(displayCollectionCard).join(""))
      : C.emptyState("还没有集合", "");
    return (
      '<div class="stack">' +
      C.section("账户", state.accounts.length ? state.accounts.length + " 个" : "", accounts, link) +
      C.section("日历与清单", state.sources.length ? state.sources.length + " 个" : "", collections) +
      "</div>"
    );
  }

  window.AgendaViews = window.AgendaViews || {};
  window.AgendaViews.sources = render;
  window.AgendaViews.sourcesDisplay = renderDisplay;
})();
