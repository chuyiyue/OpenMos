// 日程与待办聚合（P0-C）共享层：接口封装、显示时区换算、状态文案、
// 详情侧滑面板。视图模块（overview / calendar / todos / sources /
// reminders）都挂在这一个命名空间下，无构建步骤，按 script 顺序加载。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;

  // ---- 状态 -----------------------------------------------------------------
  var state = {
    tab: "overview",
    sources: [],
    accounts: [],
    settings: { display_timezone: "Asia/Shanghai", default_local_time: "09:00" },
    filters: { collections: [] },
    countdowns: [],
    overviewEvents: [],
    upcoming: [],
    overdueTodos: [],
    todos: [],
    todosStatus: "open",
    todoCursor: null,
    events: [],
    eventCursor: null,
    feeds: [],
    rules: [],
    jobs: [],
    channels: [],
    cal: { year: 0, month: 0, selected: "", view: "" },
    loaded: { sources: false, settings: false, overview: false, todos: false, events: false, feeds: false, rules: false },
    busy: false,
    error: "",
  };

  function api(method, url, body) {
    return C.api(method, url, body).then(function (res) {
      if (res.status === 401) {
        location.assign("/login?next=" + encodeURIComponent(location.pathname));
        return { status: 401, data: {} };
      }
      return res;
    });
  }

  function requireOk(res, fallback) {
    if (res.status === 401) return null;
    if (!res.data || res.data.ok !== true) {
      state.error = (res.data && res.data.error) || fallback || "读取失败";
      return null;
    }
    state.error = "";
    return res.data;
  }

  // ---- 显示时区换算（与服务端同一套 Intl 口径）--------------------------------
  function tz() {
    return state.settings.display_timezone || "Asia/Shanghai";
  }

  var partsCache = {};
  function localParts(ms, tzid) {
    var key = tzid;
    var fmt = partsCache[key];
    if (!fmt) {
      fmt = partsCache[key] = new Intl.DateTimeFormat("en-GB", {
        timeZone: tzid, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", hour12: false, weekday: "short",
      });
    }
    var bag = {};
    fmt.formatToParts(new Date(ms)).forEach(function (part) { bag[part.type] = part.value; });
    var dowMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
    return {
      y: Number(bag.year), mo: Number(bag.month), d: Number(bag.day),
      h: Number(bag.hour) % 24, mi: Number(bag.minute), dow: dowMap[bag.weekday] || 1,
    };
  }

  function tzOffsetMs(utcMs, tzid) {
    var p = localParts(utcMs, tzid);
    return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, 0) - Math.floor(utcMs / 60000) * 60000;
  }

  function localToUtc(y, mo, d, h, mi, tzid) {
    var guess = Date.UTC(y, mo - 1, d, h, mi, 0);
    var utc = guess - tzOffsetMs(guess, tzid);
    return guess - tzOffsetMs(utc, tzid);
  }

  function dayStartMs(ms, tzid) {
    var p = localParts(ms, tzid);
    return localToUtc(p.y, p.mo, p.d, 0, 0, tzid);
  }

  function dateKeyOfMs(ms, tzid) {
    var p = localParts(ms, tzid);
    var pad = function (n) { return (n < 10 ? "0" : "") + n; };
    return p.y + "-" + pad(p.mo) + "-" + pad(p.d);
  }

  var WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function fmtDate(ms) {
    var p = localParts(ms, tz());
    return p.y + "-" + pad2(p.mo) + "-" + pad2(p.d);
  }

  function fmtDateTime(ms) {
    var p = localParts(ms, tz());
    return p.y + "-" + pad2(p.mo) + "-" + pad2(p.d) + " " + pad2(p.h) + ":" + pad2(p.mi);
  }

  function fmtShort(ms) {
    var p = localParts(ms, tz());
    return pad2(p.mo) + "-" + pad2(p.d) + " " + WEEKDAYS[p.dow % 7] + " " + pad2(p.h) + ":" + pad2(p.mi);
  }

  function itemWhenText(item) {
    if (item.kind === "todo") {
      if (item.due_at) return "截止 " + fmtDateTime(item.due_at);
      if (item.due_date) return "截止 " + item.due_date;
      return "无截止时间";
    }
    if (item.all_day) return (item.start_date || "") + " 全天";
    if (item.start) return fmtDateTime(item.start) + " 至 " + (item.end ? fmtDateTime(item.end) : "");
    return "无时间";
  }

  // ---- 状态与来源文案 ----------------------------------------------------------
  var SOURCE_STATUS = {
    not_connected: ["idle", "未接入"],
    syncing: ["warn", "同步中"],
    ok: ["ok", "正常"],
    stale: ["warn", "缓存过期"],
    auth_failed: ["danger", "授权失效"],
    sync_failed: ["danger", "同步失败"],
    paused: ["idle", "已暂停"],
  };

  function statusIndicator(status) {
    var meta = SOURCE_STATUS[status] || ["idle", status];
    return '<span class="status-indicator" data-status="' + meta[0] + '">' + C.escapeHtml(meta[1]) + "</span>";
  }

  function sourceOfItem(item) {
    if (!item || !item.source) return null;
    return sourceById(item.source.collection_id);
  }

  function sourceById(id) {
    for (var i = 0; i < state.sources.length; i++) if (state.sources[i].collection_id === id) return state.sources[i];
    return null;
  }

  function accountById(id) {
    for (var i = 0; i < state.accounts.length; i++) if (state.accounts[i].id === id) return state.accounts[i];
    return null;
  }

  function sourceChips() {
    if (!state.sources.length) return "";
    var selected = state.filters.collections;
    return state.sources.map(function (source) {
      var on = selected.indexOf(source.collection_id) >= 0;
      return (
        '<button type="button" class="segment' + (on ? ' is-selected"' : '"') +
        ' aria-pressed="' + (on ? "true" : "false") + '" data-source-chip="' + C.escapeHtml(source.collection_id) + '"' +
        ' title="' + C.escapeHtml(source.account_label + " / " + source.collection_name) + '">' +
        '<span class="agenda-dot" aria-hidden="true" style="background:' + C.safeColor(source.color) + '"></span>' +
        C.escapeHtml(source.collection_name) + "</button>"
      );
    }).join("");
  }

  function collectionFilterParam() {
    return state.filters.collections.length ? state.filters.collections.join(",") : "";
  }

  // 长提示折叠进 ⓘ 图标（data-hint + aria-label），避免正文堆字。
  function infoIcon(text) {
    return '<span class="agenda-hint" tabindex="0" role="note" data-hint="' + C.escapeHtml(text) + '" aria-label="' + C.escapeHtml(text) + '">i</span>';
  }

  function staleBadge(item) {
    if (!item || !item.stale) return "";
    return '<span class="badge is-warn" title="距上次成功同步已超过 48 小时，内容可能过期">缓存过期</span>';
  }

  // ---- 数据加载 ---------------------------------------------------------------

  function loadSources() {
    return api("GET", "/api/agenda/sources").then(function (res) {
      var data = requireOk(res, "暂时无法读取数据源");
      if (data) {
        state.sources = data.sources || [];
        state.loaded.sources = true;
      }
      return api("GET", "/api/agenda/accounts");
    }).then(function (res) {
      if (res.status !== 401 && res.data && res.data.ok) state.accounts = res.data.accounts || [];
    });
  }

  function loadSettings() {
    return api("GET", "/api/agenda/settings").then(function (res) {
      var data = requireOk(res, "暂时无法读取设置");
      if (data) {
        state.settings = data.settings || state.settings;
        state.loaded.settings = true;
      }
    });
  }

  function loadOverview() {
    var tzid = tz();
    var now = Date.now();
    var todayStart = dayStartMs(now, tzid);
    var q = collectionFilterParam();
    var suffix = q ? "&collections=" + encodeURIComponent(q) : "";
    return Promise.all([
      api("GET", "/api/agenda/pins?tz=" + encodeURIComponent(tzid)),
      api("GET", "/api/agenda/events?from=" + todayStart + "&to=" + (todayStart + 24 * 3600 * 1000) + "&limit=100" + suffix),
      api("GET", "/api/agenda/events?from=" + (todayStart + 24 * 3600 * 1000) + "&to=" + (todayStart + 8 * 24 * 3600 * 1000) + "&limit=100" + suffix),
      api("GET", "/api/agenda/todos?overdue=1&limit=100" + suffix),
    ]).then(function (all) {
      if (all[0].status === 401) return;
      var pins = requireOk(all[0], "暂时无法读取重要日期");
      var today = requireOk(all[1], "暂时无法读取今日安排");
      var upcoming = requireOk(all[2], "暂时无法读取近期安排");
      var overdue = requireOk(all[3], "暂时无法读取逾期待办");
      if (pins) state.countdowns = pins.pins || [];
      if (today) state.overviewEvents = today.items || [];
      if (upcoming) state.upcoming = upcoming.items || [];
      if (overdue) state.overdueTodos = overdue.items || [];
      state.loaded.overview = true;
    });
  }

  function loadEvents() {
    var tzid = tz();
    var now = Date.now();
    var monthStart = localToUtc(state.cal.year, state.cal.month + 1, 1, 0, 0, tzid);
    var nextMonth = state.cal.month + 1 > 11 ? { y: state.cal.year + 1, m: 0 } : { y: state.cal.year, m: state.cal.month + 1 };
    var monthEnd = localToUtc(nextMonth.y, nextMonth.m + 1, 1, 0, 0, tzid) + 31 * 24 * 3600 * 1000;
    var q = collectionFilterParam();
    var url = "/api/agenda/events?from=" + (monthStart - 31 * 24 * 3600 * 1000) + "&to=" + monthEnd + "&limit=200" +
      (q ? "&collections=" + encodeURIComponent(q) : "");
    return api("GET", url).then(function (res) {
      var data = requireOk(res, "暂时无法读取日程");
      if (data) {
        state.events = data.items || [];
        state.eventCursor = data.next_cursor || null;
        state.loaded.events = true;
      }
    });
  }

  function loadTodos() {
    var q = collectionFilterParam();
    var url = "/api/agenda/todos?status=" + state.todosStatus + "&limit=100" +
      (q ? "&collections=" + encodeURIComponent(q) : "");
    return api("GET", url).then(function (res) {
      var data = requireOk(res, "暂时无法读取待办");
      if (data) {
        state.todos = data.items || [];
        state.todoCursor = data.next_cursor || null;
        state.loaded.todos = true;
      }
    });
  }

  function loadFeeds() {
    return api("GET", "/api/agenda/feeds").then(function (res) {
      var data = requireOk(res, "暂时无法读取订阅");
      if (data) {
        state.feeds = data.feeds || [];
        state.loaded.feeds = true;
      }
    });
  }

  function loadReminders() {
    return api("GET", "/api/agenda/reminders").then(function (res) {
      var data = requireOk(res, "暂时无法读取提醒配置");
      if (data) {
        state.rules = data.rules || [];
        state.jobs = data.jobs || [];
        state.channels = data.channels || [];
        state.loaded.rules = true;
      }
    });
  }

  function toggleSourceFilter(id) {
    var list = state.filters.collections;
    var at = list.indexOf(id);
    if (at >= 0) list.splice(at, 1);
    else list.push(id);
  }

  // 概览与列表共用：事项 → 可点卡片（点击直接打开详情，不加管理按钮）。
  function emptyAgenda(title) {
    return C.emptyState(title, "", '<button data-mail-goto="sources">' + C.iconSvg("plug") + '管理数据源</button>');
  }

  function itemCard(item, overdue) {
    var source = item.source || {};
    var origin = [source.account_label, source.collection_name].filter(Boolean).join(" / ");
    var when = itemWhenText(item);
    if (!item.all_day && item.start && item.end && dateKeyOfMs(item.start, tz()) === dateKeyOfMs(item.end, tz())) {
      when = fmtDateTime(item.start) + " – " + fmtDateTime(item.end).slice(-5);
    }
    return C.record({
      className: "agenda-entry",
      icon: item.kind === "todo" ? "tasks" : "calendar",
      title: item.title,
      statusHtml: '<span class="badge' + (overdue === true ? ' is-danger' : ' is-info') + '">' +
        C.iconSvg("clock") + (overdue === true ? "逾期 · " : "") + C.escapeHtml(when) + '</span>',
      pill: item.stale ? "缓存过期" : item.status === "tentative" ? "暂定" : item.status === "completed" ? "已完成" : "",
      extra: '<div class="agenda-origin">' + C.iconSvg("plug") + C.escapeHtml(origin) +
        (item.location ? " · " + C.escapeHtml(item.location) : "") + '</div>',
      manage: "item:" + item.kind + ":" + item.id + (item.start ? ":" + item.start : ""),
    });
  }

  window.AgendaCore = {
    emptyAgenda: emptyAgenda,
    state: state,
    api: api,
    requireOk: requireOk,
    tz: tz,
    localParts: localParts,
    localToUtc: localToUtc,
    dayStartMs: dayStartMs,
    dateKeyOfMs: dateKeyOfMs,
    fmtDate: fmtDate,
    fmtDateTime: fmtDateTime,
    fmtShort: fmtShort,
    itemWhenText: itemWhenText,
    statusIndicator: statusIndicator,
    sourceOfItem: sourceOfItem,
    sourceById: sourceById,
    accountById: accountById,
    sourceChips: sourceChips,
    collectionFilterParam: collectionFilterParam,
    infoIcon: infoIcon,
    staleBadge: staleBadge,
    loadSources: loadSources,
    loadSettings: loadSettings,
    loadOverview: loadOverview,
    loadEvents: loadEvents,
    loadTodos: loadTodos,
    loadFeeds: loadFeeds,
    loadReminders: loadReminders,
    toggleSourceFilter: toggleSourceFilter,
    itemCard: itemCard,
  };
})();
