// 日历视图：月视图 + 议程视图（移动端优先默认议程），按来源过滤。
// 周视图按计划留到后续阶段，不做半成品入口。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var state = A.state;

  function defaultView() {
    if (state.cal.view) return state.cal.view;
    return window.matchMedia && window.matchMedia("(max-width: 639px)").matches ? "agenda" : "month";
  }

  function initCal() {
    var now = new Date(Date.now() + Number(new Date().getTimezoneOffset() * 0));
    var p = A.localParts(Date.now(), A.tz());
    if (!state.cal.year) {
      state.cal.year = p.y;
      state.cal.month = p.mo - 1;
      state.cal.selected = A.dateKeyOfMs(Date.now(), A.tz());
    }
    state.cal.view = defaultView();
  }

  function eventsByDay() {
    var byDay = {};
    state.events.forEach(function (item) {
      var key = item.all_day && item.start_date ? item.start_date : A.dateKeyOfMs(item.start || 0, A.tz());
      (byDay[key] = byDay[key] || []).push(item);
    });
    return byDay;
  }

  function monthGridHtml() {
    var tzid = A.tz();
    var byDay = eventsByDay();
    var firstDow = (new Date(Date.UTC(state.cal.year, state.cal.month, 1)).getUTCDay());
    var daysInMonth = new Date(Date.UTC(state.cal.year, state.cal.month + 1, 0)).getUTCDate();
    var head = ["一", "二", "三", "四", "五", "六", "日"].map(function (d) { return '<div class="cal-dow">' + d + "</div>"; }).join("");
    var cells = "";
    for (var i = 0; i < firstDow; i++) cells += '<div class="cal-cell cal-pad"></div>';
    var todayKey = A.dateKeyOfMs(Date.now(), tzid);
    for (var d = 1; d <= daysInMonth; d++) {
      var key = state.cal.year + "-" + (state.cal.month + 1 < 10 ? "0" : "") + (state.cal.month + 1) + "-" + (d < 10 ? "0" : "") + d;
      var cls = "cal-cell" + (key === todayKey ? " cal-today" : "") + (key === state.cal.selected ? " cal-selected" : "");
      var chips = "";
      var dayItems = byDay[key] || [];
      dayItems.slice(0, 3).forEach(function (item) {
        var color = (item.source && item.source.color) || "#CC785C";
        chips +=
          '<span class="cal-event" style="background:' + C.escapeHtml(color) + '2e;border-left:3px solid ' + C.escapeHtml(color) + '">' +
          C.escapeHtml(item.title) + "</span>";
      });
      if (dayItems.length > 3) chips += '<span class="cal-more">还有 ' + (dayItems.length - 3) + " 条</span>";
      cells += '<div class="' + cls + '" data-day="' + key + '" role="button" tabindex="0" aria-label="' + key + "，" + dayItems.length + ' 条安排"><span class="cal-day">' + d + "</span>" + chips + "</div>";
    }
    return '<div class="cal-grid">' + head + cells + "</div>";
  }

  function agendaHtml() {
    var byDay = eventsByDay();
    var keys = [];
    state.events.forEach(function (item) {
      var key = item.all_day && item.start_date ? item.start_date : A.dateKeyOfMs(item.start || 0, A.tz());
      if (keys.indexOf(key) < 0) keys.push(key);
    });
    keys.sort();
    if (!keys.length) return C.emptyState("这个范围没有日程", "调整月份或检查数据源过滤");
    return keys.map(function (key) {
      var dayItems = byDay[key] || [];
      return (
        '<div class="agenda-day-group"><h3 class="agenda-day-head">' + C.escapeHtml(key) + " · " + dayItems.length + " 条</h3>" +
        C.list(dayItems.map(function (item) { return A.itemCard(item); }).join("")) +
        "</div>"
      );
    }).join("");
  }

  function dayListHtml() {
    var byDay = eventsByDay();
    var dayItems = byDay[state.cal.selected] || [];
    if (!dayItems.length) return C.emptyState("这一天没有日程", "");
    return C.list(dayItems.map(function (item) { return A.itemCard(item); }).join(""));
  }

  function render() {
    initCal();
    if (!state.loaded.events) {
      return '<div class="stack">' + C.section("日历", "", C.emptyState("正在读取", "稍等片刻")) + "</div>";
    }
    if (state.error) {
      return '<div class="stack">' + C.section("日历", "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>") + "</div>";
    }
    var nav =
      '<button type="button" class="secondary" data-action="cal-prev" aria-label="上一个月">上个月</button> ' +
      '<button type="button" class="secondary" data-action="cal-next" aria-label="下一个月">下个月</button>';
    var seg =
      '<div class="segmented" role="group" aria-label="视图">' +
      '<button type="button" class="segment' + (state.cal.view === "agenda" ? " is-selected" : "") + '" data-cal-view="agenda" aria-pressed="' + (state.cal.view === "agenda" ? "true" : "false") + '">议程</button>' +
      '<button type="button" class="segment' + (state.cal.view === "month" ? " is-selected" : "") + '" data-cal-view="month" aria-pressed="' + (state.cal.view === "month" ? "true" : "false") + '">月视图</button>' +
      "</div>";
    var title = state.cal.year + " 年 " + (state.cal.month + 1) + " 月";
    var body = state.cal.view === "month"
      ? monthGridHtml() + C.section(state.cal.selected + " 的日程", "", dayListHtml())
      : agendaHtml();
    return (
      '<div class="stack">' +
      C.section("日历", title, body, seg + " " + nav) +
      "</div>"
    );
  }

  window.AgendaViews = window.AgendaViews || {};
  window.AgendaViews.calendar = render;
})();
