// 概览视图：重要日期（置顶优先）、今日与近期安排、逾期待办。
// 不堆叠重复统计卡片——数字就地写在分区标题里。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var state = A.state;

  function countdownText(pin) {
    if (pin.state === "invalid") return "已失效，源事项已取消或删除";
    if (pin.state === "none") return pin.countdown_mode === "none" ? "只置顶" : "无日期，仅置顶显示";
    if (pin.days === 0) return "就是今天";
    if (pin.days > 0) return "还有 " + pin.days + " 天";
    return "已过去 " + (-pin.days) + " 天";
  }

  function countdownCard(pin) {
    var item = pin.item;
    var title = pin.label || (item ? item.title : "") || "重要日期";
    var facts = [
      ["倒数", C.escapeHtml(countdownText(pin))],
    ];
    if (pin.next_at) facts.push(["时间", C.escapeHtml((item && item.all_day) ? (item.start_date || "") : A.fmtDateTime(pin.next_at))]);
    if (item && item.source) facts.push(["来源", C.escapeHtml(item.source.account_label + " / " + item.source.collection_name)]);
    return C.record({
      icon: "star",
      title: title,
      status: pin.state === "invalid" ? "disabled" : pin.state === "elapsed" ? "done" : "active",
      pill: pin.state === "today" ? "今天" : pin.state === "invalid" ? "已失效" : "",
      facts: facts,
      manage: item ? "item:" + pin.item_kind + ":" + pin.item_id + (pin.next_at ? ":" + pin.next_at : "") : "",
    });
  }

  function todaySection() {
    var items = state.overviewEvents;
    var body;
    if (!items.length) body = C.emptyState("今天没有安排", "接入数据源并完成同步后，这里的日程会自动出现");
    else body = C.list(items.map(function (item) { return A.itemCard(item); }).join(""));
    return C.section("今日安排", items.length ? items.length + " 条" : "", body);
  }

  function upcomingSection() {
    var items = state.upcoming;
    var body;
    if (!items.length) body = C.emptyState("近一周没有安排", "");
    else {
      var byDay = {};
      var order = [];
      items.forEach(function (item) {
        var key = A.dateKeyOfMs(item.start || item.due_at || Date.now(), A.tz());
        if (!byDay[key]) { byDay[key] = []; order.push(key); }
        byDay[key].push(item);
      });
      body = order.map(function (key) {
        var dayItems = byDay[key];
        return (
          '<div class="agenda-day-group"><h3 class="agenda-day-head">' + C.escapeHtml(key) + " · " + dayItems.length + " 条</h3>" +
          C.list(dayItems.map(function (item) { return A.itemCard(item); }).join("")) +
          "</div>"
        );
      }).join("");
    }
    return C.section("近期安排", "未来一周", body);
  }

  function overdueSection() {
    var items = state.overdueTodos;
    var body;
    if (!items.length) body = C.emptyState("没有逾期待办", "");
    else body = C.list(items.map(function (item) {
      return A.itemCard(item, [["逾期", item.due_at ? C.escapeHtml(A.fmtDateTime(item.due_at)) : C.escapeHtml(item.due_date || "")]]);
    }).join(""));
    return C.section("逾期待办", items.length ? items.length + " 条" : "", body);
  }

  function render() {
    if (!state.loaded.overview) {
      return '<div class="stack">' + C.section("概览", "", C.emptyState("正在读取", "稍等片刻")) + "</div>";
    }
    if (state.error) {
      return '<div class="stack">' + C.section("概览", "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>") + "</div>";
    }
    var countdowns = state.countdowns;
    var countdownBody;
    if (!countdowns.length) {
      countdownBody = C.emptyState("还没有重要日期", "在日程或待办的详情里点「置顶」就会出现在这里");
    } else {
      countdownBody = C.list(countdowns.map(countdownCard).join(""));
    }
    return (
      '<div class="stack">' +
      C.section("重要日期", countdowns.length ? countdowns.length + " 个" : "", countdownBody) +
      todaySection() +
      upcomingSection() +
      overdueSection() +
      "</div>"
    );
  }

  window.AgendaViews = window.AgendaViews || {};
  window.AgendaViews.overview = render;
})();
