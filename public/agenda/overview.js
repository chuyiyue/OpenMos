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

  function render() {
    if (!state.loaded.overview) return C.emptyState("正在读取", "");
    if (state.error) return "";
    var cards = state.countdowns.map(countdownCard)
      .concat(state.overdueTodos.map(function (item) { return A.itemCard(item, true); }))
      .concat(state.overviewEvents.concat(state.upcoming).map(function (item) { return A.itemCard(item); }));
    return cards.length ? C.list(cards.join("")) : A.emptyAgenda("暂无日程");
  }

  window.AgendaViews = window.AgendaViews || {};
  window.AgendaViews.overview = render;
})();
