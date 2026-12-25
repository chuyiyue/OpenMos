// 用量数字格式，供用量统计页使用。
// 标记之间的正文与 vault.js 里的副本一致。vault.js 由并行线持有，这里不改它。
// 依赖先加载的 HiveCommon.escapeHtml。
(function () {
  var C = window.HiveCommon;
  // usage-format:start
  // 费用固定两位小数。Token 按百万计、一位小数。
  // 大于 0 且不到 5 万时，一位小数会收成 0.0，改成 <0.1M。悬停标题是精确值。
  var usageDays = new Intl.NumberFormat("zh-CN");
  var usageMillions = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  var usageExactCount = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 20 });
  var usageCost = new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  var usageExactCost = new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 8,
  });
  var usageLabels = {
    totalTokens: "总 Token", totalCost: "估算费用（USD）", activeDays: "活跃天数",
    inputTokens: "输入 Token", outputTokens: "输出 Token", cacheReadTokens: "缓存读取 Token",
    cacheWriteTokens: "缓存写入 Token", reasoningTokens: "推理 Token",
  };

  function formatUsageTokens(value) {
    if (typeof value !== "number" || !Number.isFinite(value)) return usageDays.format(value);
    if (value > 0 && value < 5e4) return "<0.1M";
    return usageMillions.format(value / 1e6) + "M";
  }

  function usageTitleAttr(title) {
    return title ? ' title="' + C.escapeHtml(title) + '"' : "";
  }

  function usageStat(label, value, title) {
    return '<article class="card stat"><p class="stat-label">' + C.escapeHtml(label) +
      '</p><p class="stat-value"' + usageTitleAttr(title) + ">" + C.escapeHtml(value) + "</p></article>";
  }

  function usageFact(label, value, title) {
    return "<div><dt>" + C.escapeHtml(label) + "</dt><dd" + usageTitleAttr(title) + ">" + C.escapeHtml(value) + "</dd></div>";
  }

  function usageFigure(field, value) {
    if (field === "totalCost") return { text: usageCost.format(value), title: usageExactCost.format(value) };
    if (field === "activeDays") return { text: usageDays.format(value), title: "" };
    return { text: formatUsageTokens(value), title: usageExactCount.format(value) + " Token" };
  }

  function renderUsageFigures(stats) {
    var cards = ["totalTokens", "totalCost", "activeDays"].map(function (field) {
      var shown = usageFigure(field, stats[field]);
      return usageStat(usageLabels[field], shown.text, shown.title);
    }).join("");
    var rows = ["inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "reasoningTokens"].map(function (field) {
      var shown = usageFigure(field, stats[field]);
      return usageFact(usageLabels[field], shown.text, shown.title);
    }).join("");
    return '<div class="stat-grid usage-stats">' + cards + '</div><dl class="kv">' + rows + "</dl>";
  }

  function renderUsageRow(row) {
    return usageFact(
      row.label,
      formatUsageTokens(row.tokens) + " Token · " + usageCost.format(row.cost),
      usageExactCount.format(row.tokens) + " Token · " + usageExactCost.format(row.cost)
    );
  }
  // usage-format:end
  window.OpenMosUsageFormat = {
    formatUsageTokens: formatUsageTokens,
    usageFigure: usageFigure,
    renderUsageFigures: renderUsageFigures,
    renderUsageRow: renderUsageRow,
  };
})();
