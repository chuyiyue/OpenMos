// 数据源连接配置视图（系统设置 · 连接配置）：账户、授权、日历/清单选择、
// 订阅输出与提醒默认值；日程页数据源页签只读展示同一批数据。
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

  function accountCard(account) {
    var actions =
      '<button type="button" class="secondary" data-account-sync="' + C.escapeHtml(account.id) + '">立即同步</button> ';
    if (account.provider === "google" || account.provider === "microsoft" || account.provider === "ticktick" || account.provider === "dida365") {
      actions += '<button type="button" class="secondary" data-account-authorize="' + C.escapeHtml(account.id) + '">授权</button> ';
    }
    if (account.provider === "caldav" || account.provider === "todoist") {
      actions += '<button type="button" class="secondary" data-account-authorize="' + C.escapeHtml(account.id) + '">验证</button> ';
    }
    actions +=
      '<button type="button" class="secondary" data-account-toggle="' + C.escapeHtml(account.id) + '">' + (account.enabled ? "暂停" : "启用") + "</button> " +
      '<button type="button" class="danger" data-confirm-delete data-delete-name="日程数据源" data-delete-effect="断开后清除该数据源的缓存事项" data-account-delete="' + C.escapeHtml(account.id) + '">断开</button>';
    return C.record({
      icon: "plug",
      title: account.label,
      status: account.enabled ? "enabled" : "paused",
      pillHtml: C.escapeHtml(PROVIDER_LABELS[account.provider] || account.provider),
      statusHtml: authPill(account.auth_status),
      facts: [
        ["集合", account.collection_count + " 个"],
        ["远端身份", C.escapeHtml(account.remote_account_id || "")],
      ],
      actions: actions,
    });
  }

  function collectionCard(source) {
    var account = A.accountById(source.account_id);
    var actions =
      '<button type="button" class="secondary" data-collection-toggle="' + C.escapeHtml(source.collection_id) + '" data-field="visible">' + (source.visible ? "从视图隐藏" : "在视图显示") + "</button> " +
      '<button type="button" class="secondary" data-collection-toggle="' + C.escapeHtml(source.collection_id) + '" data-field="enabled">' + (source.enabled ? "暂停同步" : "恢复同步") + "</button> " +
      '<button type="button" class="secondary" data-collection-toggle="' + C.escapeHtml(source.collection_id) + '" data-field="reminder_enabled">' + (source.reminder_enabled ? "关闭提醒" : "开启提醒") + "</button>";
    var facts = [
      ["账户", C.escapeHtml(source.account_label)],
      ["类型", source.kind === "todo" ? "清单" : "日历"],
      ["最后同步", source.last_synced_at ? C.escapeHtml(C.formatMinute(source.last_synced_at) || "未知") : "从未"],
    ];
    if (source.error_code) facts.push(["最近错误", C.escapeHtml(source.error_code + (source.error_message ? " · " + source.error_message : ""))]);
    if (source.capability) {
      try {
        var cap = JSON.parse(source.capability);
        var capText = cap.incremental ? (cap.mode === "sync-token" ? "增量（sync-token）" : "增量") : "全量 + ETag（无增量）";
        if (cap.provider === "ticktick" || cap.provider === "dida365") capText = "全量快照（官方 API 无增量游标）";
        if (cap.provider === "caldav") capText += cap.vtodo ? " · 含 VTODO" : " · 仅 VEVENT";
        if (cap.webhook === false) capText += " · 无 webhook";
        facts.push(["实际能力", capText]);
      } catch (error) {
        /* 能力记录不可解析就不展示，不影响其它事实 */
      }
    }
    if (account && account.provider === "google" || account && account.provider === "microsoft") {
      facts.push(["提醒", source.reminder_enabled ? "开" : "关"]);
    }
    return C.record({
      icon: source.kind === "todo" ? "tasks" : "calendar",
      title: source.collection_name,
      statusHtml: A.statusIndicator(source.status),
      pillHtml: '<span class="agenda-dot" aria-hidden="true" style="background:' + C.escapeHtml(source.color) + '"></span>',
      facts: facts,
      actions: actions,
    });
  }

  function accountsSection() {
    var body = state.accounts.length
      ? C.list(state.accounts.map(accountCard).join(""))
      : C.emptyState("还没有接入账户", "添加 ICS 订阅、连接 Google / Microsoft / TickTick / 嘀嗒清单、配置 CalDAV 或 Todoist 后，同步会自动开始");
    var add =
      '<button type="button" data-action="add-account">添加数据源</button>';
    return C.section("账户", state.accounts.length ? state.accounts.length + " 个" : "", body, add);
  }

  function collectionsSection() {
    var body = state.sources.length
      ? C.list(state.sources.map(collectionCard).join(""))
      : C.emptyState("还没有集合", "授权或添加订阅并完成发现后会出现在这里");
    return C.section(
      "日历与清单",
      state.sources.length ? state.sources.length + " 个" : "",
      body,
      A.infoIcon("暂停同步仍保留缓存可看；授权失效或同步失败时也显示可用缓存")
    );
  }

  function feedsSection() {
    var body = state.feeds.length
      ? C.list(state.feeds.map(function (feed) {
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
              ["待办", feed.include_todos ? "包含" : "不含"],
              ["最近拉取", feed.last_used_at ? C.escapeHtml(C.formatMinute(feed.last_used_at) || "未知") : "还没被拉取"],
            ],
            actions: feed.revoked ? "" : '<button type="button" class="danger" data-confirm-delete data-delete-name="日历订阅" data-delete-effect="此订阅地址将立即失效" data-feed-revoke="' + C.escapeHtml(feed.id) + '">吊销</button>',
          });
        }).join(""))
      : C.emptyState("还没有只读订阅", "生成后把地址填进手机或电脑的日历订阅");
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
      '<label>全天事项提醒的默认当地时间<input name="default_local_time" value="' + C.escapeHtml(state.settings.default_local_time) + '" placeholder="HH:MM" autocomplete="off" /></label>' +
      '<div class="card-actions"><button type="button" class="secondary" data-action="save-settings">保存显示设置</button></div>';
    return C.section(
      "显示与提醒设置",
      "",
      body,
      A.infoIcon("显示时区决定倒数日按哪里的自然日计算，也用于提醒的当地时间换算")
    );
  }

  function render() {
    if (!state.loaded.sources) {
      return '<div class="stack">' + C.section("数据源", "", C.emptyState("正在读取", "稍等片刻")) + "</div>";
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
    return C.record({
      icon: "plug",
      title: account.label,
      status: account.enabled ? "enabled" : "paused",
      pillHtml: C.escapeHtml(PROVIDER_LABELS[account.provider] || account.provider),
      statusHtml: authPill(account.auth_status),
      facts: [
        ["集合", account.collection_count + " 个"],
        ["远端身份", C.escapeHtml(account.remote_account_id || "")],
      ],
    });
  }

  function displayCollectionCard(source) {
    return C.record({
      icon: source.kind === "todo" ? "tasks" : "calendar",
      title: source.collection_name,
      statusHtml: A.statusIndicator(source.status),
      pillHtml: '<span class="agenda-dot" aria-hidden="true" style="background:' + C.escapeHtml(source.color) + '"></span>',
      facts: [
        ["账户", C.escapeHtml(source.account_label)],
        ["类型", source.kind === "todo" ? "清单" : "日历"],
        ["最后同步", source.last_synced_at ? C.escapeHtml(C.formatMinute(source.last_synced_at) || "未知") : "从未"],
      ],
    });
  }

  // 日程页只展示：配置统一在系统设置 · 连接配置。
  function renderDisplay() {
    var link = '<a class="button secondary" href="/settings.html?scope=system#connections-agenda">连接配置</a>';
    if (!state.loaded.sources) {
      return '<div class="stack">' + C.section("数据源", "", C.emptyState("正在读取", "稍等片刻"), link) + "</div>";
    }
    var accounts = state.accounts.length
      ? C.list(state.accounts.map(displayAccountCard).join(""))
      : C.emptyState("还没有接入账户", "在连接配置里添加数据源后，同步会自动开始");
    var collections = state.sources.length
      ? C.list(state.sources.map(displayCollectionCard).join(""))
      : C.emptyState("还没有集合", "授权或添加订阅并完成发现后会出现在这里");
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
