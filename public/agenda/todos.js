// 待办视图：按截止日期、完成状态、来源筛选；只读——不提供本地完成按钮，
// 完成操作回原服务做。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;
  var state = A.state;

  function statusSeg() {
    var options = [["open", "未完成"], ["completed", "已完成"], ["all", "全部"]];
    return (
      '<div class="segmented" role="group" aria-label="完成状态">' +
      options.map(function (pair) {
        var on = state.todosStatus === pair[0];
        return (
          '<button type="button" class="segment' + (on ? " is-selected" : "") + '" data-todo-status="' + pair[0] + '" aria-pressed="' + (on ? "true" : "false") + '">' + pair[1] + "</button>"
        );
      }).join("") +
      "</div>"
    );
  }

  function render() {
    if (!state.loaded.todos) {
      return '<div class="stack">' + C.section("待办", "", C.emptyState("正在读取", "稍等片刻")) + "</div>";
    }
    if (state.error) {
      return '<div class="stack">' + C.section("待办", "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>") + "</div>";
    }
    var items = state.todos;
    var body;
    if (!items.length) {
      body = C.emptyState("没有符合条件的待办", "切换状态或来源过滤再看");
    } else {
      body = C.list(items.map(function (item) {
        var facts = [];
        if (item.due_at) facts.push(["截止", C.escapeHtml(A.fmtDateTime(item.due_at))]);
        else if (item.due_date) facts.push(["截止", C.escapeHtml(item.due_date)]);
        else facts.push(["截止", "无截止时间"]);
        return A.itemCard(item, facts);
      }).join(""));
    }
    return (
      '<div class="stack">' +
      C.section(
        "待办",
        items.length ? items.length + " 条" : "",
        body,
        statusSeg() + " " + A.infoIcon("待办从数据源同步而来，这里只读；完成或修改请回原服务操作")
      ) +
      "</div>"
    );
  }

  window.AgendaViews = window.AgendaViews || {};
  window.AgendaViews.todos = render;
})();
