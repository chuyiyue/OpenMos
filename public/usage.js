/* 用量统计视图。数字格式在 usage-format.js。数据仍是 GET /api/vault/gateway-usage。
   由模型网关页挂进默认标签，不自己独占一页。
   视觉：汇总卡 + 构成占比条 + 每日柱状 + 按模型排行条，少文字多图形。
   刷新：手动按钮强制刷新（服务端 10 秒停损）；自动刷新跟随系统缓存节奏
   60 秒，页面可见且用量面板在看时才刷，切后台停。 */
(function () {
  var C = window.HiveCommon;
  var F = window.OpenMosUsageFormat;
  var USAGE_PERIOD_LABELS = { all: "全部", month: "近 30 天", week: "近 7 天" };
  var AUTO_REFRESH_MS = 60_000;
  var usagePeriod = "all";
  var usageResult;
  var usagePending = false;
  var usageRefreshing = false;
  var lastFetchedAt = 0;

  function sourceText() {
    return "来源 tokens.ci" + (usageResult ? " · @" + usageResult.username : "");
  }

  function updatedText() {
    if (usageRefreshing) return "正在刷新";
    if (!lastFetchedAt) return "";
    return "更新于 " + C.formatMinute(lastFetchedAt);
  }

  function pct(part, total) {
    if (!total) return "0%";
    var value = (part / total) * 100;
    return (value >= 10 ? value.toFixed(0) : value.toFixed(1)) + "%";
  }

  // 构成五色照搬 tokens.ci 统计图（--token-*，浅深两版在 tokens.css）。
  var PARTS = [
    ["inputTokens", "输入", "var(--token-input)"],
    ["outputTokens", "输出", "var(--token-output)"],
    ["cacheReadTokens", "缓存读取", "var(--token-cache-read)"],
    ["cacheWriteTokens", "缓存写入", "var(--token-cache-write)"],
    ["reasoningTokens", "推理", "var(--token-reasoning)"],
  ];

  // 按模型指示条照搬 tokens.ci 的服务商色：家族定基色，同族按名次
  // 向白混（其 MODEL_SHADE_FACTORS）。近黑的 Grok 按其做法抬到石板灰。
  var FAMILY_COLORS = [
    [/gpt|codex|o\d/i, "#10b981"],
    [/claude/i, "#f97316"],
    [/gemini/i, "#8b5cf6"],
    [/grok/i, "#64748b"],
    [/deepseek/i, "#1a73e8"],
    [/qwen/i, "#1a73e8"],
    [/kimi/i, "#8b5cf6"],
    [/glm/i, "#00a67d"],
  ];
  var SHADE_FACTORS = [0, 0.11, 0.22, 0.33, 0.44, 0.56, 0.67];
  function modelColor(label, rankInFamily) {
    var base = "#737373";
    for (var i = 0; i < FAMILY_COLORS.length; i++) {
      if (FAMILY_COLORS[i][0].test(label)) { base = FAMILY_COLORS[i][1]; break; }
    }
    var f = SHADE_FACTORS[Math.min(rankInFamily, SHADE_FACTORS.length - 1)];
    return f ? "color-mix(in srgb, " + base + " " + Math.round((1 - f) * 100) + "%, #fff)" : base;
  }

  function compositionHtml(stats) {
    var total = PARTS.reduce(function (sum, part) { return sum + (stats[part[0]] || 0); }, 0);
    if (!total) return "";
    var bar = PARTS.map(function (part) {
      var value = stats[part[0]] || 0;
      if (!value) return "";
      var shown = F.usageFigure(part[0], value);
      return '<span class="usage-seg" style="width:' + ((value / total) * 100).toFixed(2) +
        "%;background:" + part[2] + '" title="' + C.escapeHtml(part[1] + " " + shown.title + " · " + pct(value, total)) + '"></span>';
    }).join("");
    var legend = PARTS.map(function (part) {
      var value = stats[part[0]] || 0;
      var shown = F.usageFigure(part[0], value);
      return '<div class="usage-legend-row"><span class="usage-dot" style="background:' + part[2] +
        '"></span><span class="usage-legend-label">' + C.escapeHtml(part[1]) +
        '</span><span class="usage-legend-value" title="' + C.escapeHtml(shown.title) + '">' +
        C.escapeHtml(shown.text) + '</span><span class="usage-legend-pct">' + pct(value, total) + "</span></div>";
    }).join("");
    return '<div class="usage-block" aria-label="构成"><div class="usage-bar" role="img" aria-label="Token 构成占比">' +
      bar + '</div><div class="usage-legend">' + legend + "</div></div>";
  }

  function cardsHtml(stats) {
    var fields = [["totalTokens", "总 Token"], ["totalCost", "估算费用"], ["activeDays", "活跃天数"]];
    return '<div class="stat-grid usage-stats">' + fields.map(function (field) {
      var shown = F.usageFigure(field[0], stats[field[0]]);
      return '<article class="card stat"><p class="stat-label">' + C.escapeHtml(field[1]) +
        '</p><p class="stat-value" title="' + C.escapeHtml(shown.title) + '">' +
        C.escapeHtml(shown.text) + "</p></article>";
    }).join("") + "</div>";
  }

  function dailyHtml(snapshot) {
    var title = "每日用量 · " + USAGE_PERIOD_LABELS[usageResult.period || "all"];
    if (!snapshot || !snapshot.data || !snapshot.data.rows.length) {
      return '<div class="usage-block" aria-label="' + C.escapeHtml(title) + '"><p class="subtle">暂时无法获取数据</p></div>';
    }
    var rows = snapshot.data.rows.slice().sort(function (a, b) { return a.label.localeCompare(b.label); }).slice(-31);
    var max = Math.max.apply(null, rows.map(function (row) { return row.tokens; }).concat([1]));
    var bars = rows.map(function (row) {
      var height = Math.max(2, Math.round((row.tokens / max) * 100));
      var tip = row.label + " · " + F.formatUsageTokens(row.tokens) + " Token";
      return '<span class="usage-col" title="' + C.escapeHtml(tip) + '"><span class="usage-col-fill" style="height:' +
        height + '%"></span></span>';
    }).join("");
    return '<div class="usage-block" aria-label="' + C.escapeHtml(title) + '"><div class="usage-chart" role="img" aria-label="每日用量柱状图">' +
      bars + '</div><div class="usage-chart-axis"><span>' + C.escapeHtml(rows[0].label) +
      "</span><span>" + C.escapeHtml(rows[rows.length - 1].label) + "</span></div></div>";
  }

  function modelsHtml(snapshot) {
    var title = "按模型 · " + USAGE_PERIOD_LABELS[usageResult.period || "all"];
    if (!snapshot || !snapshot.data || !snapshot.data.rows.length) {
      return '<div class="usage-block" aria-label="' + C.escapeHtml(title) + '"><p class="subtle">暂时无法获取数据</p></div>';
    }
    var rows = snapshot.data.rows.slice().sort(function (a, b) { return b.tokens - a.tokens; }).slice(0, 10);
    var max = Math.max.apply(null, rows.map(function (row) { return row.tokens; }).concat([1]));
    var familyRank = {};
    var list = rows.map(function (row) {
      var fam = row.label.split(/[\s/-]/)[0].toLowerCase();
      var rank = familyRank[fam] || 0;
      familyRank[fam] = rank + 1;
      var width = Math.max(1, (row.tokens / max) * 100).toFixed(1);
      var value = F.formatUsageTokens(row.tokens) + " Token";
      return '<div class="usage-rank-row" title="' + C.escapeHtml(row.label + " · " + value) +
        '"><span class="usage-rank-label">' + C.escapeHtml(row.label) +
        '</span><span class="usage-rank-track"><span class="usage-rank-fill" style="width:' + width +
        "%;background:" + modelColor(row.label, rank) + '"></span></span><span class="usage-rank-value">' + C.escapeHtml(value) + "</span></div>";
    }).join("");
    return '<div class="usage-block" aria-label="' + C.escapeHtml(title) + '"><div class="usage-rank">' + list + "</div></div>";
  }

  function usageBody() {
    if ((usagePending || usageResult === undefined) && !usageResult) return '<p class="subtle">正在加载用量</p>';
    if (!usageResult) return C.emptyState("暂时无法获取用量", "点刷新图标重试");
    var stats = usageResult.stats;
    if (!stats || !stats.data) return C.emptyState("暂时无法获取汇总", "点刷新图标重试");
    var meta = [];
    if (stats.data.dateRange) meta.push(stats.data.dateRange.start + " 至 " + stats.data.dateRange.end);
    if (stats.stale) meta.push("当前无法获取，显示上次数据");
    return '<div class="stack">' +
      (meta.length ? '<p class="subtle">' + C.escapeHtml(meta.join(" · ")) + "</p>" : "") +
      cardsHtml(stats.data.stats) +
      compositionHtml(stats.data.stats) +
      dailyHtml(usageResult.daily) +
      modelsHtml(usageResult.models) + "</div>";
  }

  function usageSection() {
    var select = '<label>汇总周期<select data-usage-period' + (usagePending ? " disabled" : "") + ">" +
      Object.keys(USAGE_PERIOD_LABELS).map(function (period) {
        return '<option value="' + period + '"' + (usagePeriod === period ? " selected" : "") + ">" +
          USAGE_PERIOD_LABELS[period] + "</option>";
      }).join("") + "</select></label>";
    var refresh = C.refreshButton("data-usage-refresh", "刷新", usageRefreshing);
    var toolbar = '<div class="usage-toolbar">' + select + refresh +
      '<span class="subtle" data-usage-updated>' + C.escapeHtml(updatedText()) + "</span></div>";
    return C.section("模型用量", sourceText(), '<div class="stack">' + toolbar +
      '<div data-usage-body aria-live="polite">' + usageBody() + "</div></div>",
      '<a class="button secondary" href="/settings/system/sources#tokens">数据源</a>');
  }

  function paint() {
    if (!page) return;
    var hint = page.querySelector("[data-panel='usage'] .section-head .subtle");
    if (hint) hint.textContent = sourceText();
    var node = page.querySelector("[data-usage-body]");
    if (node) node.innerHTML = usageBody();
    var select = page.querySelector("[data-usage-period]");
    if (select) select.disabled = usagePending;
    var button = page.querySelector("[data-usage-refresh]");
    if (button) {
      button.disabled = usageRefreshing;
      button.setAttribute("aria-busy", String(usageRefreshing));
    }
    var updated = page.querySelector("[data-usage-updated]");
    if (updated) updated.textContent = updatedText();
  }

  async function loadUsage(force) {
    if (usagePending) return;
    usagePending = true;
    if (force) usageRefreshing = true;
    paint();
    try {
      var url = "/api/vault/gateway-usage?period=" + usagePeriod + (force ? "&refresh=1" : "");
      var result = await C.api("GET", url);
      var data = result.data;
      if (data && data.ok) {
        usageResult = data;
        lastFetchedAt = data.fetched_at ? Date.parse(data.fetched_at) : Date.now();
      } else if (!usageResult) {
        usageResult = null;
      }
    } catch (error) {
      if (!usageResult) usageResult = null;
    } finally {
      usagePending = false;
      usageRefreshing = false;
      paint();
    }
  }

  function ensure() {
    if (usagePending || usageResult !== undefined) return;
    loadUsage(false);
  }

  function panelVisible() {
    var node = page && page.isConnected && page.querySelector("[data-panel='usage']");
    return !!node && !node.hidden && document.visibilityState === "visible";
  }

  setInterval(function () {
    if (panelVisible() && usageResult !== undefined) loadUsage(false);
  }, AUTO_REFRESH_MS);
  document.addEventListener("visibilitychange", function () {
    if (panelVisible() && usageResult !== undefined && Date.now() - lastFetchedAt >= AUTO_REFRESH_MS) {
      loadUsage(false);
    }
  });

  var page = document.getElementById("page");
  if (page) {
    page.addEventListener("change", function (event) {
      var select = event.target;
      if (!(select instanceof Element) || !select.matches("[data-usage-period]")) return;
      if (!Object.prototype.hasOwnProperty.call(USAGE_PERIOD_LABELS, select.value)) return;
      usagePeriod = select.value;
      loadUsage(false);
    });
    page.addEventListener("click", function (event) {
      var button = event.target instanceof Element ? event.target.closest("[data-usage-refresh]") : null;
      if (!button || button.disabled) return;
      loadUsage(true);
    });
  }

  window.OpenMosUsage = { sectionHtml: usageSection, ensure: ensure };
})();
