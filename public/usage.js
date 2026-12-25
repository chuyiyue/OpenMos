/* 用量统计视图。数字格式在 usage-format.js。数据仍是 GET /api/vault/gateway-usage。
   由模型网关页挂进默认标签，不自己独占一页。 */
(function () {
  var C = window.HiveCommon;
  var F = window.OpenMosUsageFormat;
  var USAGE_PERIOD_LABELS = { all: "全部", month: "近 30 天", week: "近 7 天" };
  var usagePeriod = "all";
  var usageResult;
  var usagePending = false;

  function sourceText() {
    return "来源 tokens.ci" + (usageResult ? " · @" + usageResult.username : "");
  }

  function usageMeta(snapshot) {
    var data = snapshot.data;
    var parts = [];
    if (data.dateRange) parts.push(data.dateRange.start + " 至 " + data.dateRange.end);
    if (data.updatedAt) parts.push("数据更新 " + C.formatMinute(Date.parse(data.updatedAt)));
    if (snapshot.stale) parts.push("当前无法获取，显示上次数据");
    return parts.length ? '<p class="subtle">' + C.escapeHtml(parts.join(" · ")) + "</p>" : "";
  }

  function usageRows(title, snapshot, sortByTokens) {
    var box = "<details><summary>" + C.escapeHtml(title) + "</summary>";
    if (!snapshot || !snapshot.data) return box + '<p class="subtle">暂时无法获取数据</p></details>';
    var rows = snapshot.data.rows.slice().sort(function (a, b) {
      return sortByTokens ? b.tokens - a.tokens : b.label.localeCompare(a.label);
    });
    return box + usageMeta(snapshot) + (rows.length ? '<dl class="kv">' + rows.map(function (row) {
      return F.renderUsageRow(row);
    }).join("") + "</dl>" : '<p class="subtle">该范围内暂无记录</p>') + "</details>";
  }

  function usageBody() {
    if (usagePending || usageResult === undefined) return '<p class="subtle">正在加载用量</p>';
    if (!usageResult) return C.emptyState("暂时无法获取用量", "重新打开页面后可再试");
    var stats = usageResult.stats;
    var body = stats && stats.data ? usageMeta(stats) + F.renderUsageFigures(stats.data.stats) : C.emptyState("暂时无法获取汇总", "");
    return '<div class="stack">' + body +
      usageRows("每日用量 · " + USAGE_PERIOD_LABELS[usageResult.period || "all"], usageResult.daily, false) +
      usageRows("按模型 · " + USAGE_PERIOD_LABELS[usageResult.period || "all"], usageResult.models, true) + "</div>";
  }

  function usageSection() {
    var periods = USAGE_PERIOD_LABELS;
    var select = '<label>汇总周期<select data-usage-period' + (usagePending ? " disabled" : "") + ">" + Object.keys(periods).map(function (period) {
      return '<option value="' + period + '"' + (usagePeriod === period ? " selected" : "") + ">" + periods[period] + "</option>";
    }).join("") + "</select></label>";
    return C.section("模型用量", sourceText(), '<div class="stack">' + select +
      '<div data-usage-body aria-live="polite">' + usageBody() + "</div></div>");
  }

  function paint() {
    var page = document.getElementById("page");
    if (!page) return;
    var hint = page.querySelector("[data-panel='usage'] .section-head .subtle") || page.querySelector(".section-head .subtle");
    if (hint) hint.textContent = sourceText();
    var node = page.querySelector("[data-usage-body]");
    if (node) node.innerHTML = usageBody();
    var select = page.querySelector("[data-usage-period]");
    if (select) select.disabled = usagePending;
  }

  async function loadUsage() {
    var period = usagePeriod;
    if (usagePending) return;
    usagePending = true;
    paint();
    try {
      var result = await C.api("GET", "/api/vault/gateway-usage?period=" + period);
      var data = result.data;
      usageResult = data && data.ok ? data : null;
    } catch (error) {
      usageResult = null;
    } finally {
      usagePending = false;
      paint();
    }
  }

  function ensure() {
    if (usagePending || usageResult !== undefined) return;
    loadUsage();
  }

  var page = document.getElementById("page");
  if (page) {
    page.addEventListener("change", function (event) {
      var select = event.target;
      if (!(select instanceof Element) || !select.matches("[data-usage-period]")) return;
      if (!Object.prototype.hasOwnProperty.call(USAGE_PERIOD_LABELS, select.value)) return;
      usagePeriod = select.value;
      loadUsage();
    });
  }

  window.OpenMosUsage = {
    sectionHtml: usageSection,
    ensure: ensure,
  };
})();
