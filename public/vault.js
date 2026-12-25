/* 保险库条目及模型网关。凭据在本页弹窗里经受审计的 reveal 读取。 */
(function () {
  var C = window.HiveCommon;
  var activeTab = location.hash === "#gateway" ? "gateway" : location.hash === "#totp" ? "totp" : "vault";
  // 保险库页签内的子层：条目（默认）/ 外部指引；#guide 深链直达指引子层
  var vaultSub = location.hash === "#guide" ? "guide" : "entries";

  var ENTRIES = null;
  var GROUPS = null;
  var GATEWAYS = null;
  var loadErrors = {};
  // 网关密钥明文缓存：同一页里同一条网关只 reveal 一次，避免重开弹窗再写一条访问记录。
  // 替换密钥保存成功后清掉，下次打开再取新值。
  var gatewayKeyCache = {};
  var usagePeriod = "all";
  var usageResult;
  var usagePending = false;



  function loadEntries() {
    return C.api("GET", "/api/vault/entries").then(function (result) {
      if (result.data && result.data.ok && Array.isArray(result.data.entries)) {
        ENTRIES = result.data.entries;
        delete loadErrors.entries;
      } else {
        loadErrors.entries = (result.data && result.data.error) || "条目加载失败";
      }
      render();
    }).catch(function () {
      loadErrors.entries = "条目加载失败";
      render();
    });
  }

  function loadGroups() {
    return C.api("GET", "/api/vault/groups").then(function (result) {
      if (result.data && result.data.ok && Array.isArray(result.data.groups)) {
        GROUPS = result.data.groups;
        delete loadErrors.groups;
      } else {
        loadErrors.groups = (result.data && result.data.error) || "分组加载失败";
      }
      render();
    }).catch(function () {
      loadErrors.groups = "分组加载失败";
      render();
    });
  }

  function loadGateways() {
    return C.api("GET", "/api/vault/gateways").then(function (result) {
      if (result.data && result.data.ok && Array.isArray(result.data.gateways)) {
        GATEWAYS = result.data.gateways;
        delete loadErrors.gateways;
      } else {
        loadErrors.gateways = (result.data && result.data.error) || "网关加载失败";
      }
      render();
    }).catch(function () {
      loadErrors.gateways = "网关加载失败";
      render();
    });
  }

  function vaultFact(label, value) {
    return "<div><dt>" + C.escapeHtml(label) + "</dt><dd>" + C.escapeHtml(value) + "</dd></div>";
  }

  // 与服务器卡片 IP 相同：data-copy / data-label 都是完整值，视觉省略由 .copy-text 负责。
  function copyValueHtml(value) {
    var shown = C.escapeHtml(value);
    return "<span class=\"copy-text\" tabindex=\"0\" role=\"button\" data-copy=\"" + shown + "\" data-label=\"" + shown + "\" title=\"点击复制\">" + shown + "</span>";
  }

  function entryPasswordFact(item) {
    var id = C.escapeHtml(item.id);
    var tail = item.has_password ? "已保存" : "未填写";
    return "<div><dt>密码</dt><dd data-entry-secret=\"" + id + "\">" + tail +
      " <button type=\"button\" class=\"ghost\" data-entry-show=\"" + id + "\">显示</button></dd></div>";
  }

  function showEntrySecret(id) {
    var node = null;
    document.querySelectorAll("[data-entry-secret]").forEach(function (el) {
      if (el.getAttribute("data-entry-secret") === id) node = el;
    });
    if (!node || node.getAttribute("data-revealing") === "1") return;
    node.setAttribute("data-revealing", "1");
    var button = node.querySelector("[data-entry-show]");
    if (button) button.disabled = true;
    C.api("POST", "/api/vault/reveal", { kind: "entry", id: id }).then(function (result) {
      if (!node.isConnected) return;
      node.removeAttribute("data-revealing");
      var value = result.data && result.data.ok && result.data.reveal ? result.data.reveal.value : null;
      if (typeof value !== "string") {
        if (button) button.disabled = false;
        C.toast((result.data && result.data.error) || "读取失败", "danger");
        return;
      }
      node.innerHTML = value ? copyValueHtml(value) : "已保存";
    }).catch(function () {
      if (!node.isConnected) return;
      node.removeAttribute("data-revealing");
      if (button) button.disabled = false;
      C.toast("网络异常，请重试", "danger");
    });
  }

  function entryManageBody(item) {
    var id = C.escapeHtml(item.id);
    return (
      "<dl class=\"kv\">" +
      vaultFact("网址", item.url || "未填写") +
      vaultFact("账号", item.username || "未填写") +
      entryPasswordFact(item) +
      vaultFact("备注", item.note || "无") +
      vaultFact("分组", groupName(item.group_id)) +
      "</dl>" +
      "<div class=\"manage-actions\">" +
      "<button type=\"button\" class=\"secondary\" data-vact=\"edit\" data-kind=\"secret\" data-id=\"" + id + "\">编辑</button>" +
      "<button type=\"button\" class=\"secondary\" data-vact=\"group\" data-kind=\"secret\" data-id=\"" + id + "\">设置分组</button>" +
      "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-effect=\"保存的凭据会随此记录删除\" data-vact=\"delete\" data-kind=\"secret\" data-id=\"" + id + "\">删除</button>" +
      "</div>"
    );
  }

  function entryRow(item) {
    var id = C.escapeHtml(item.id);
    return (
      "<div class=\"entry-row\"><article class=\"session-row\" data-manage=\"entry:" + id + "\" tabindex=\"0\" role=\"button\" aria-haspopup=\"dialog\" aria-label=\"管理：" + C.escapeHtml(item.name) + "\">" +
      "<div class=\"session-main\"><div class=\"session-title\"><h3>" + C.escapeHtml(item.name) + "</h3></div></div>" +
      "<span class=\"row-chev\" aria-hidden=\"true\">›</span>" +
      "</article></div>"
    );
  }

  // ---- 管理弹窗（点行/卡信息区打开） ----

  function openManage(key) {
    if (!key) return;
    var sep = key.indexOf(":");
    var kind = key.slice(0, sep);
    var id = key.slice(sep + 1);
    var pool = kind === "entry" ? ENTRIES : GATEWAYS;
    var found = null;
    (pool || []).forEach(function (entry) {
      if (entry.id === id) found = entry;
    });
    if (!found) return;
    if (kind === "entry") openEntryManage(found);
    else if (kind === "gateway") openGatewayDialog(found);
  }

  function wireManage(ctrl) {
    ctrl.dialog.addEventListener("click", handleClick);
  }

  function openEntryManage(item) {
    var ctrl = C.openManageDialog({
      size: "sm",
      title: item.name,
      bodyHtml: C.manageInfoHead({ icon: "lock", title: item.name, sub: "保险库" }) + entryManageBody(item),
    });
    wireManage(ctrl);
    if (item.has_password) showEntrySecret(item.id);
  }

  function groupName(gid) {
    var name = "未分组";
    (GROUPS || []).forEach(function (group) {
      if (group.id === gid) name = group.name;
    });
    return name;
  }

  // 分组头不再放按钮：分组的排序/改名/删除/新建统一走页头「分组管理」
  // 按钮打开的 C.openGroupManager 面板，管保险库与模型网关共用的
  // vault_groups 池；成员数按当前页签的条目计。
  function vaultGroupCounts() {
    var items = activeTab === "gateway" ? GATEWAYS || [] : ENTRIES || [];
    var counts = {};
    items.forEach(function (item) {
      if (item.group_id) counts[item.group_id] = (counts[item.group_id] || 0) + 1;
    });
    return counts;
  }

  function openVaultGroupManager(btn) {
    C.openGroupManager({
      anchor: btn,
      groups: GROUPS || [],
      counts: vaultGroupCounts(),
      onCreate: function () { openGroupDialog(null); },
      onRename: function (group) { openGroupDialog(group); },
      onDelete: function (group, slot) {
        C.askConfirm({
          anchor: slot,
          title: "删除分组",
          text: "确认删除分组「" + group.name + "」吗？组内条目会回到未分组，不会被删除",
          confirmLabel: "删除",
          danger: true,
        }).then(function (yes) {
          if (yes) deleteVaultGroup(group);
        });
      },
      onReorder: function (ids) {
        C.api("POST", "/api/vault/groups/reorder", { ids: ids }).then(function (result) {
          if (result.data && result.data.ok) loadGroups();
        });
      },
      onSettled: function () {
        return { groups: GROUPS || [], counts: vaultGroupCounts() };
      },
    });
  }

  // 账号密码与模型网关按共用分组池分区展示，分组在前、未分组置后
  function entriesGroupedBody() {
    if (loadErrors.entries) return C.emptyState("加载失败", loadErrors.entries);
    if (!ENTRIES || !GROUPS) return C.emptyState("正在加载", "马上就好");
    if (!ENTRIES.length && !GROUPS.length) return C.emptyState("还没有条目", "点上方「添加条目」把第一个账号密码存进来");
    return C.groupedSections({
      groups: GROUPS,
      items: ENTRIES,
      groupOf: function (item) { return item.group_id || null; },
      renderItem: entryRow,
      emptyGroupText: "添加条目时选择这个分组即可归入",
    });
  }

  function gatewayCard(item) {
    return C.record({
      id: item.id,
      icon: "gateway",
      title: item.name,
      status: item.status,
      facts: [
        ["端点", C.escapeHtml(item.base_url || "未填写")],
      ],
      manage: "gateway:" + item.id,
    });
  }

  function gatewaysGroupedBody() {
    if (loadErrors.gateways) return C.emptyState("加载失败", loadErrors.gateways);
    if (!GATEWAYS || !GROUPS) return C.emptyState("正在加载", "马上就好");
    if (!GATEWAYS.length && !GROUPS.length) return C.emptyState("还没有网关", "点上方「添加网关」接入第一个模型网关");
    return C.groupedSections({
      groups: GROUPS,
      items: GATEWAYS,
      groupOf: function (item) { return item.group_id || null; },
      renderItem: gatewayCard,
      cardGrid: true,
      emptyGroupText: "添加网关时选择这个分组即可归入",
    });
  }

  function openGroupDialog(group) {
    var editing = !!group;
    C.openFormDialog({
      title: editing ? "重命名分组" : "添加分组",
      bodyHtml: "<label>分组名<input name=\"name\" maxlength=\"60\" autocomplete=\"off\" value=\"" + (editing ? C.escapeHtml(group.name) : "") + "\" /></label>",
      submitLabel: editing ? "保存" : "添加分组",
      onSubmit: function (ctrl) {
        var name = C.val(ctrl, "name");
        if (!name) { ctrl.setError("请填写分组名"); return; }
        submitForm(
          ctrl,
          editing ? C.api("PATCH", "/api/vault/groups/" + encodeURIComponent(group.id), { name: name }) : C.api("POST", "/api/vault/groups", { name: name }),
          loadGroups
        );
      },
    });
  }

  function deleteVaultGroup(group) {
    C.api("DELETE", "/api/vault/groups/" + encodeURIComponent(group.id)).then(function (result) {
      if (result.data && result.data.ok) {
        loadGroups();
        loadEntries();
        loadGateways();
      }
    });
  }

  // 管理弹窗里的「设置分组」：单独一个小表单，保存后关掉管理弹窗并刷新列表
  function openSetGroupDialog(kind, item) {
    var isEntry = kind === "secret";
    C.openFormDialog({
      title: "设置分组",
      bodyHtml: "<label>分组" + C.groupSelect("group_id", GROUPS || [], item.group_id || "") + "</label>",
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        var gid = C.val(ctrl, "group_id");
        submitForm(
          ctrl,
          C.api("PATCH", (isEntry ? "/api/vault/entries/" : "/api/vault/gateways/") + encodeURIComponent(item.id), { group_id: gid || null }),
          function () {
            C.closeCurrentOverlay();
            if (isEntry) loadEntries();
            else loadGateways();
          }
        );
      },
    });
  }

  var USAGE_PERIOD_LABELS = { all: "全部", month: "近 30 天", week: "近 7 天" };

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
    if (!snapshot.data) return box + '<p class="subtle">暂时无法获取数据</p></details>';
    var rows = snapshot.data.rows.slice().sort(function (a, b) {
      return sortByTokens ? b.tokens - a.tokens : b.label.localeCompare(a.label);
    });
    return box + usageMeta(snapshot) + (rows.length ? '<dl class="kv">' + rows.map(function (row) {
      return renderUsageRow(row);
    }).join("") + "</dl>" : '<p class="subtle">该范围内暂无记录</p>') + "</details>";
  }

  function usageBody() {
    if (usagePending || usageResult === undefined) return '<p class="subtle">正在加载用量</p>';
    if (!usageResult) return C.emptyState("暂时无法获取用量", "重新打开页面后可再试");
    var stats = usageResult.stats;
    var body = stats.data ? usageMeta(stats) + renderUsageFigures(stats.data.stats) : C.emptyState("暂时无法获取汇总", "");
    // 每日用量跟随上面选的汇总周期（服务端按 period 取 daily），标题同口径。
    return '<div class="stack">' + body +
      usageRows("每日用量 · " + USAGE_PERIOD_LABELS[usageResult.period || "all"], usageResult.daily, false) +
      usageRows("按模型 · " + USAGE_PERIOD_LABELS[usageResult.period || "all"], usageResult.models, true) + "</div>";
  }

  function usageSection() {
    var periods = USAGE_PERIOD_LABELS;
    var select = '<label>汇总周期<select data-usage-period' + (usagePending ? ' disabled' : '') + '>' + Object.keys(periods).map(function (period) {
      return '<option value="' + period + '"' + (usagePeriod === period ? " selected" : "") + ">" + periods[period] + "</option>";
    }).join("") + "</select></label>";
    var source = "来源 tokens.ci" + (usageResult ? " · @" + usageResult.username : "");
    return C.section("模型用量", source, '<div class="stack">' + select +
      '<div data-usage-body aria-live="polite">' + usageBody() + "</div></div>");
  }

  async function loadUsage() {
    var period = usagePeriod;
    if (usagePending) return;
    usagePending = true;
    function paint() {
      var node = document.querySelector("[data-usage-body]");
      if (node) node.innerHTML = usageBody();
      var select = document.querySelector("[data-usage-period]");
      if (select) select.disabled = usagePending;
    }
    paint();
    try {
      var result = await C.api("GET", "/api/vault/gateway-usage?period=" + period);
      var data = result.data;
      usageResult = data && data.ok ? data : null;
    } catch {
      usageResult = null;
    } finally {
      usagePending = false;
      paint();
    }
  }

  function render() {
    var entriesBody = entriesGroupedBody();
    var vaultHtml =
      "<div class=\"stack\">" +
      entriesBody +
      C.section("回收站", "", C.emptyState("回收站是空的", "")) +
      "</div>";
    var gatewayBody = gatewaysGroupedBody();
    var gatewayHtml =
      "<div class=\"stack\">" +
      gatewayBody +
      usageSection() +
      "</div>";
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<button class="page-tab" type="button" role="tab" data-tab="vault" aria-selected="' +
      (activeTab === "vault" ? "true" : "false") +
      '">保险库</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="totp" aria-selected="' +
      (activeTab === "totp" ? "true" : "false") +
      '">验证码</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="gateway" aria-selected="' +
      (activeTab === "gateway" ? "true" : "false") +
      '">模型网关</button>' +
      "</div>" +
      '<div class="page-head-actions">' +
      (activeTab === "vault"
        ? vaultSub === "guide"
          ? ""
          : C.addBar({ addLabel: "添加条目", addAction: "add-secret", groupAction: "add-vgroup" })
        : activeTab === "gateway"
          ? C.addBar({ addLabel: "添加网关", addAction: "add-gateway", groupAction: "add-vgroup" })
          : '<button type="button" class="secondary" data-auth-settings>设置</button>') +
      "</div></div>";
    // 保险库页签内部顶部一层子层切换：条目 / 外部指引，指引容器就挂在指引子层里
    var vaultPanel =
      '<div class="page-tabs guide-subtabs" role="tablist" aria-label="保险库子层">' +
      '<button type="button" class="guide-tab" role="tab" data-vault-sub="entries" aria-selected="' +
      (vaultSub === "entries" ? "true" : "false") +
      '">条目</button>' +
      '<button type="button" class="guide-tab" role="tab" data-vault-sub="guide" aria-selected="' +
      (vaultSub === "guide" ? "true" : "false") +
      '">外部指引</button>' +
      "</div>" +
      "<div data-vault-sub-panel=\"entries\"" + (vaultSub === "entries" ? "" : " hidden") + ">" + vaultHtml + "</div>" +
      "<div data-vault-sub-panel=\"guide\"" + (vaultSub === "guide" ? "" : " hidden") + "><div data-guide-root></div></div>";
    C.mount(
      C.layout(
        head +
          "<div data-panel=\"vault\"" + (activeTab === "vault" ? "" : " hidden") + ">" + vaultPanel + "</div>" +
          "<div data-panel=\"gateway\"" + (activeTab === "gateway" ? "" : " hidden") + ">" + gatewayHtml + "</div>" +
          "<div data-panel=\"totp\"" + (activeTab === "totp" ? "" : " hidden") + "><div data-totp-root></div></div>"
      )
    );
    if (window.HiveVaultTotp) window.HiveVaultTotp.afterRender(activeTab === "totp");
    if (window.HiveVaultGuide) window.HiveVaultGuide.afterRender(activeTab === "vault" && vaultSub === "guide");
  }

  function submitForm(ctrl, request, onOk) {
    ctrl.setBusy(true);
    request.then(function (result) {
      ctrl.setBusy(false);
      if (result.data && result.data.ok) {
        ctrl.close();
        onOk();
      } else {
        ctrl.setError((result.data && result.data.error) || "保存失败，请重试");
      }
    }).catch(function () {
      ctrl.setBusy(false);
      ctrl.setError("网络异常，请重试");
    });
  }

  // 添加与编辑共用同一套字段构建；item 为空是添加，传入条目是编辑并预填。
  // 编辑时由 openSecretDialog 经 reveal 预填密码现值，提交时与原值相同
  // 不发 password 字段，清空也不发（不会删掉已存密码）。
  function secretFields(item) {
    var v = item || { name: "", url: "", username: "", note: "" };
    return (
      "<label>名称<input name=\"name\" maxlength=\"60\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.name) + "\" /></label>" +
      "<label>网址<input name=\"url\" maxlength=\"300\" autocomplete=\"off\" placeholder=\"例如 https://example.com\" value=\"" + C.escapeHtml(v.url) + "\" /></label>" +
      "<label>账号<input name=\"username\" maxlength=\"120\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.username) + "\" /></label>" +
      "<label>密码<input name=\"password\" data-secret-input maxlength=\"200\" autocomplete=\"off\" />" + (item ? "<p class=\"subtle field-hint\">已预填现值，清空表示不修改</p>" : "") + "</label>" +
      "<label>备注<textarea name=\"note\" rows=\"3\" maxlength=\"300\">" + C.escapeHtml(v.note) + "</textarea></label>" +
      "<label>分组" + C.groupSelect("group_id", GROUPS || [], v.group_id || "") + "</label>"
    );
  }
  function openSecretDialog(item) {
    var editing = !!item;
    // 编辑时 reveal 回的当前密码原文：预填展示用，也用来判断提交时
    // 密码字段有没有真改动（与原值相同就不提交，保持不修改语义）。
    var revealedPassword = null;
    var ctrl = C.openFormDialog({
      title: editing ? "编辑条目" : "添加条目",
      bodyHtml: (editing && item.has_password ? C.credentialNotice() : "") + secretFields(item),
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var name = C.val(ctrl, "name");
        var password = C.val(ctrl, "password");
        if (!name) { ctrl.setError("请填写名称"); return; }
        if (!editing && !password) { ctrl.setError("请填写密码"); return; }
        var payload = { name: name, url: C.val(ctrl, "url"), username: C.val(ctrl, "username"), note: C.val(ctrl, "note"), group_id: C.val(ctrl, "group_id") || null };
        if (password && password !== revealedPassword && password !== (revealedPassword || "").trim()) payload.password = password;
        submitForm(
          ctrl,
          editing ? C.api("PATCH", "/api/vault/entries/" + encodeURIComponent(item.id), payload) : C.api("POST", "/api/vault/entries", payload),
          loadEntries
        );
      },
    });
    if (editing && item.has_password) {
      C.api("POST", "/api/vault/reveal", { kind: "entry", id: item.id }).then(function (result) {
        var value = result.data && result.data.ok && result.data.reveal ? result.data.reveal.value : null;
        if (typeof value !== "string" || !value) return;
        revealedPassword = value;
        var input = ctrl.form.querySelector('[name="password"]');
        if (input && !input.value) input.value = value;
      }).catch(function () {});
    }
  }

  function gatewayKeySlot(id) {
    var slot = null;
    document.querySelectorAll("[data-gateway-reveal]").forEach(function (node) {
      if (node.getAttribute("data-gateway-reveal") === id) slot = node.querySelector("[data-gateway-key-value]");
    });
    return slot;
  }

  function paintGatewayKey(id) {
    var slot = gatewayKeySlot(id);
    if (!slot) return;
    var entry = gatewayKeyCache[id];
    if (!entry || entry.status === "loading") {
      slot.innerHTML = '<p class="subtle">正在读取密钥…</p>';
      return;
    }
    if (entry.status === "error") {
      slot.innerHTML = '<div class="row-actions"><p class="field-error">读取失败</p><button type="button" class="secondary" data-gateway-key-retry="' +
        C.escapeHtml(id) + '">重试</button></div>';
      return;
    }
    slot.innerHTML = entry.value ? C.copyLine(entry.value, "复制密钥") : '<p class="subtle">未填写密钥</p>';
  }

  function ensureGatewayKey(id) {
    var entry = gatewayKeyCache[id];
    if (entry && (entry.status === "loading" || entry.status === "ok")) {
      paintGatewayKey(id);
      return;
    }
    gatewayKeyCache[id] = { status: "loading", value: "" };
    paintGatewayKey(id);
    C.api("POST", "/api/vault/reveal", { kind: "gateway", id: id }).then(function (result) {
      var value = result.data && result.data.ok && result.data.reveal ? result.data.reveal.value : null;
      gatewayKeyCache[id] = typeof value === "string" ? { status: "ok", value: value } : { status: "error", value: "" };
      paintGatewayKey(id);
    }).catch(function () {
      gatewayKeyCache[id] = { status: "error", value: "" };
      paintGatewayKey(id);
    });
  }

  function gatewayFields(item) {
    var v = item || { name: "", base_url: "", status: "paused" };
    var reveal = "";
    if (item && item.has_key) {
      reveal =
        C.credentialNotice() +
        '<label>密钥<div data-gateway-reveal="' + C.escapeHtml(item.id) + '"><div data-gateway-key-value><p class="subtle">正在读取密钥…</p></div></div></label>';
    }
    var keyLabel = item && item.has_key ? "替换密钥" : "密钥";
    var keyPlaceholder = item && item.has_key ? ' placeholder="留空保留当前密钥"' : "";
    return (
      "<label>名称<input name=\"name\" maxlength=\"60\" value=\"" + C.escapeHtml(v.name) + "\" /></label>" +
      "<label>端点<input name=\"base\" maxlength=\"300\" value=\"" + C.escapeHtml(v.base_url) + "\" /></label>" +
      "<label>状态<select name=\"status\"><option value=\"active\"" + (v.status === "active" ? " selected" : "") +
      ">启用</option><option value=\"paused\"" + (v.status !== "active" ? " selected" : "") + ">暂停</option></select></label>" +
      "<label>分组" + C.groupSelect("group_id", GROUPS || [], v.group_id || "") + "</label>" +
      reveal +
      "<label>" + keyLabel +
      "<input name=\"key\" data-secret-input maxlength=\"200\" autocomplete=\"off\"" + keyPlaceholder + " /></label>"
    );
  }

  function openGatewayDialog(item) {
    var editing = !!item;
    var ctrl = C.openFormDialog({
      title: editing ? (item.name || "模型网关") : "添加网关",
      bodyHtml: (editing ? C.manageInfoHead({ icon: "gateway", title: item.name, sub: "模型网关" }) : "") + gatewayFields(item),
      actionsLeftHtml: editing ? '<button type="button" class="danger" data-confirm-delete data-delete-effect="保存的凭据会随此记录删除" data-vact="delete" data-kind="gateway" data-id="' +
        C.escapeHtml(item.id) + '">删除</button>' : "",
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var name = C.val(ctrl, "name");
        var key = ctrl.form.elements.key.value;
        if (!name) { ctrl.setError("请填写名称"); return; }
        if (!editing && !key.trim()) { ctrl.setError("请填写密钥"); return; }
        var payload = {
          name: name,
          base_url: C.val(ctrl, "base"),
          status: C.val(ctrl, "status"),
          group_id: C.val(ctrl, "group_id") || null,
        };
        if (key.trim()) payload.key = key;
        submitForm(
          ctrl,
          editing ? C.api("PATCH", "/api/vault/gateways/" + encodeURIComponent(item.id), payload) : C.api("POST", "/api/vault/gateways", payload),
          function () {
            if (editing && key.trim()) delete gatewayKeyCache[item.id];
            C.toast(editing ? "模型网关已保存" : "网关已添加");
            loadGateways();
          }
        );
      },
    });
    wireManage(ctrl);
    if (editing && item.has_key) ensureGatewayKey(item.id);
  }

  function deleteVaultItem(kind, item) {
    var url = kind === "secret" ? "/api/vault/entries/" : "/api/vault/gateways/";
    var reload = kind === "secret" ? loadEntries : loadGateways;
    C.api("DELETE", url + encodeURIComponent(item.id)).then(function (result) {
      if (result.data && result.data.ok) {
        C.closeCurrentOverlay();
        reload();
      }
    });
  }

  var page = document.getElementById("page");
  page.addEventListener("click", handleClick);
  page.addEventListener("change", function (event) {
    var select = event.target;
    if (!select.matches("[data-usage-period]")) return;
    usagePeriod = select.value;
    loadUsage();
  });

  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("[data-copy]")) return;
    var keyRetry = target.closest("[data-gateway-key-retry]");
    if (keyRetry) {
      var retryId = keyRetry.getAttribute("data-gateway-key-retry") || "";
      delete gatewayKeyCache[retryId];
      ensureGatewayKey(retryId);
      return;
    }
    var showSecret = target.closest("[data-entry-show]");
    if (showSecret) {
      showEntrySecret(showSecret.getAttribute("data-entry-show"));
      return;
    }
    var vsub = target.closest("[data-vault-sub]");
    if (vsub) {
      vaultSub = vsub.getAttribute("data-vault-sub") || "entries";
      history.replaceState(null, "", vaultSub === "guide" ? "#guide" : "#vault");
      render();
      return;
    }
    var tab = target.closest(".page-tab");
    if (tab) {
      activeTab = tab.getAttribute("data-tab");
      history.replaceState(null, "", "#" + (activeTab === "vault" && vaultSub === "guide" ? "guide" : activeTab));
      render();
      if (activeTab === "gateway" && usageResult === undefined) loadUsage();
      return;
    }
    var act2 = target.closest("[data-action]");
    if (act2) {
      var a2 = act2.getAttribute("data-action");
      var gid2 = act2.getAttribute("data-id") || "";
      var gfound = null;
      (GROUPS || []).forEach(function (g) { if (g.id === gid2) gfound = g; });
      if (a2 === "add-secret") { openSecretDialog(null); return; }
      if (a2 === "add-gateway") { openGatewayDialog(null); return; }
      if (a2 === "add-vgroup") { openVaultGroupManager(act2); return; }
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea")) {
      openManage(zone.getAttribute("data-manage"));
      return;
    }
    var vact = target.closest("[data-vact]");
    if (vact) {
      var vkind = vact.getAttribute("data-kind");
      var vid = vact.getAttribute("data-id");
      var vpool = vkind === "secret" ? ENTRIES : GATEWAYS;
      var vfound = null;
      (vpool || []).forEach(function (entry) { if (entry.id === vid) vfound = entry; });
      if (vfound) {
        var act = vact.getAttribute("data-vact");
        if (act === "edit") {
          if (vkind === "secret") openSecretDialog(vfound);
          else if (vkind === "gateway") openGatewayDialog(vfound);
        } else if (act === "group") openSetGroupDialog(vkind, vfound);
        else if (act === "delete") deleteVaultItem(vkind, vfound);
      }
    }
  }
  render();
  loadGroups();
  loadEntries();
  loadGateways();
  if (activeTab === "gateway") loadUsage();
})();
