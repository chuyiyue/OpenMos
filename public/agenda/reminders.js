// 提醒设置（数据源设置页的分区 + 事项详情里的单事项规则）：
// 规则三级全局默认 / 数据源 / 单事项，多渠道（Webhook + 站内记录），
// 可追踪（近期任务与投递记录）。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var state = A.state;

  var OFFSET_PRESETS = [
    ["", "选择提前量"],
    ["43200", "提前 30 天"],
    ["10080", "提前 7 天"],
    ["1440", "提前 1 天"],
    ["custom", "自定义分钟"],
    ["local", "当天固定时间"],
  ];

  function scopeText(rule) {
    if (rule.scope_kind === "global") return "全局默认";
    if (rule.scope_kind === "collection") {
      var source = A.sourceById(rule.scope_id);
      return "数据源：" + (source ? source.account_label + " / " + source.collection_name : rule.scope_id);
    }
    return "单事项：" + rule.scope_id;
  }

  function ruleText(rule) {
    if (rule.offset_minutes != null) {
      var days = Math.floor(rule.offset_minutes / 1440);
      if (days >= 1 && rule.offset_minutes % 1440 === 0) return "提前 " + days + " 天";
      return "提前 " + rule.offset_minutes + " 分钟";
    }
    return "当天 " + (rule.local_time || "09:00") + "（" + (rule.timezone || A.tz()) + "）";
  }

  function channelsText(rule) {
    try {
      var list = JSON.parse(rule.channels_json || "[]");
      if (!list.length) return "全部启用渠道";
      return list.length + " 个指定渠道";
    } catch (error) {
      return "全部启用渠道";
    }
  }

  function ruleRow(rule) {
    return C.record({
      icon: "bell",
      title: ruleText(rule),
      status: rule.enabled === 1 ? "enabled" : "disabled",
      facts: [
        ["层级", C.escapeHtml(scopeText(rule))],
        ["渠道", C.escapeHtml(channelsText(rule))],
        ["时区", C.escapeHtml(rule.timezone || A.tz())],
      ],
      actions:
        '<button type="button" class="secondary" data-rule-toggle="' + C.escapeHtml(rule.id) + '">' + (rule.enabled === 1 ? "停用" : "启用") + "</button> " +
        '<button type="button" class="danger" data-confirm-delete data-delete-name="提醒规则" data-delete-effect="这条规则将停止发送提醒" data-rule-delete="' + C.escapeHtml(rule.id) + '">删除</button>',
    });
  }

  function rulesOfScope(scopeKind, scopeId) {
    return state.rules.filter(function (rule) {
      if (rule.scope_kind !== scopeKind) return false;
      if (scopeKind === "global") return true;
      return rule.scope_id === scopeId;
    });
  }

  function addRuleFields(scopeKind, scopeId, itemAnchorless) {
    var scopeField = "";
    if (scopeKind === "item") {
      scopeField = '<input type="hidden" name="scope_kind" value="item" /><input type="hidden" name="scope_id" value="' + C.escapeHtml(scopeId || "") + '" />';
    } else if (scopeKind === "collection") {
      var options = state.sources.map(function (source) {
        return '<option value="' + C.escapeHtml(source.collection_id) + '">' + C.escapeHtml(source.account_label + " / " + source.collection_name) + "</option>";
      }).join("");
      scopeField = '<label>作用的数据源<select name="scope_id">' + options + "</select></label>";
    } else {
      scopeField = '<input type="hidden" name="scope_kind" value="global" />';
    }
    var preset = OFFSET_PRESETS.map(function (pair) {
      return '<option value="' + pair[0] + '">' + pair[1] + "</option>";
    }).join("");
    return (
      scopeField +
      '<label>提前量<select name="offset_preset">' + preset + "</select></label>" +
      '<label>自定义分钟<input name="offset_custom" inputmode="numeric" placeholder="如 120" autocomplete="off" /></label>' +
      (itemAnchorless ? "" : '<label>固定时间<input name="local_time" placeholder="HH:MM" value="' + C.escapeHtml(state.settings.default_local_time) + '" autocomplete="off" /></label>') +
      '<label>时区<input name="timezone" value="' + C.escapeHtml(A.tz()) + '" autocomplete="off" /></label>'
    );
  }

  function readRulePayload(form) {
    var preset = form.querySelector('[name="offset_preset"]').value;
    var custom = (form.querySelector('[name="offset_custom"]') || {}).value || "";
    var localTime = form.querySelector('[name="local_time"]') ? form.querySelector('[name="local_time"]').value.trim() : "";
    var tzValue = form.querySelector('[name="timezone"]') ? form.querySelector('[name="timezone"]').value.trim() : A.tz();
    var payload = {
      scope_kind: (form.querySelector('[name="scope_kind"]') || {}).value || "global",
      timezone: tzValue,
    };
    if (form.querySelector('[name="scope_id"]')) payload.scope_id = form.querySelector('[name="scope_id"]').value;
    if (preset === "custom") {
      var n = Number(custom);
      if (!Number.isFinite(n) || n < 0 || n > 43200) return { error: "自定义分钟需要在 0 到 43200 之间" };
      payload.offset_minutes = Math.floor(n);
    } else if (preset === "local") {
      if (!/^[01]\d:[0-5]\d$|^2[0-3]:[0-5]\d$/.test(localTime)) return { error: "固定时间请用 HH:MM" };
      payload.local_time = localTime;
    } else if (preset !== "") {
      payload.offset_minutes = Number(preset);
    } else {
      return { error: "请选择提前量" };
    }
    return { payload: payload };
  }

  // ---- 渠道 ----------------------------------------------------------------

  function channelRow(channel) {
    return C.record({
      icon: "gateway",
      title: "Webhook 渠道",
      status: channel.enabled ? "enabled" : "disabled",
      facts: [
        ["地址", "已密封"],
        ["创建", C.escapeHtml(C.formatMinute(channel.created_at) || "")],
      ],
      actions:
        '<button type="button" class="secondary" data-channel-toggle="' + C.escapeHtml(channel.id) + '">' + (channel.enabled ? "停用" : "启用") + "</button> " +
        '<button type="button" class="danger" data-confirm-delete data-delete-name="提醒渠道" data-delete-effect="此渠道将无法再发送提醒" data-channel-delete="' + C.escapeHtml(channel.id) + '">删除</button>',
    });
  }

  // ---- 分区渲染 ---------------------------------------------------------------

  function remindersSection() {
    var globals = rulesOfScope("global");
    var body =
      (globals.length ? C.list(globals.map(ruleRow).join("")) : C.emptyState("还没有全局提醒", "")) +
      (state.channels.length ? C.list(state.channels.map(channelRow).join("")) : C.emptyState("还没有 Webhook 渠道", ""));
    var jobsBody = state.jobs.length
      ? '<ol class="feed">' + state.jobs.slice(0, 12).map(function (job) {
          return "<li><time>" + C.escapeHtml(C.formatMinute(job.updated_at) || "") + "</time><span>提醒任务 · " + C.escapeHtml(job.status) + " · 第 " + job.attempts + " 次</span></li>";
        }).join("") + "</ol>"
      : C.emptyState("还没有提醒任务", "");
    return (
      C.section(
        "提醒",
        "",
        body,
        '<button type="button" class="secondary" data-action="add-global-rule" aria-label="添加规则" title="添加规则"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button>' +
        '<button type="button" class="secondary" data-action="add-channel" aria-label="添加 Webhook" title="添加 Webhook">' + C.iconSvg("link") + '添加</button>' +
        A.infoIcon("规则三级：单事项 > 数据源 > 全局；全天事项按配置时区当地时间计算，默认 09:00")
      ) +
      '<section class="panel"><details class="oauth-fold"><summary><span>提醒追踪</span>' +
      '<span class="subtle">' + state.jobs.length + ' 条</span></summary>' + jobsBody + "</details></section>"
    );
  }

  function itemRulesHtml(item, rules) {
    var rows = rules.length
      ? C.list(rules.map(function (rule) {
          return C.record({
            icon: "bell",
            title: ruleText(rule),
            status: rule.enabled === 1 ? "enabled" : "disabled",
            facts: [["渠道", C.escapeHtml(channelsText(rule))]],
            actions: '<button type="button" class="danger" data-confirm-delete data-delete-name="提醒规则" data-delete-effect="这条规则将停止发送提醒" data-rule-delete="' + C.escapeHtml(rule.id) + '">删除</button>',
          });
        }).join(""))
      : C.emptyState("还没有专属提醒", "");
    return (
      rows +
      '<div class="card-actions"><button type="button" class="secondary" data-action="add-item-rule" data-item-kind="' + item.kind + '" data-item-id="' + C.escapeHtml(item.id) + '" aria-label="添加事项级规则" title="添加事项级规则"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button></div>'
    );
  }

  window.AgendaReminders = {
    remindersSection: remindersSection,
    itemRulesHtml: itemRulesHtml,
    addRuleFields: addRuleFields,
    readRulePayload: readRulePayload,
    rulesOfScope: rulesOfScope,
    scopeText: scopeText,
    ruleText: ruleText,
  };
})();
