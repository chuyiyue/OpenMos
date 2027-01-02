/* 模型网关。打开板块先看到用量统计；标准 API 中转在「渠道」标签，
   命令行工具的端点/密钥/账号在「CLI」标签，两类共用同一张 gateways
   表，靠 kind 分开（api / cli），增删改与密钥 reveal 完全同等，
   配置就在各自页签原位编辑（系统功能回原位，不进数据源）。
   密钥在弹窗里经受审计的 reveal 读取，全量明文并可复制。 */
(function () {
  var C = window.HiveCommon;
  var ownerPage = document.getElementById("page");
  var mountPage = C.mount.bind(null, ownerPage);
  var GROUPS = null;
  var GATEWAYS = null;
  var loadErrors = {};
  // 同一页里同一条只 reveal 一次，避免重开弹窗再写一条访问记录。
  // 替换密钥保存成功后清掉，下次打开再取新值。
  var gatewayKeyCache = {};
  var channelsRequested = false;

  function tabFromUrl() {
    if (location.pathname === "/gateway/channels") return "channels";
    if (location.pathname === "/gateway/cli") return "cli";
    var hash = location.hash;
    if (hash === "#cli") return "cli";
    if (hash === "#channels" || hash === "#gateway") return "channels";
    return "usage";
  }

  var activeTab = tabFromUrl();

  // 标签 -> kind。存量行没有 kind（旧接口）一律算渠道，与后端默认一致。
  function kindOfTab(tab) {
    return tab === "cli" ? "cli" : "api";
  }
  function itemKind(item) {
    return item && item.kind === "cli" ? "cli" : "api";
  }
  function itemsOfKind(kind) {
    return (GATEWAYS || []).filter(function (item) { return itemKind(item) === kind; });
  }
  function kindLabel(kind) {
    return kind === "cli" ? "CLI" : "渠道";
  }
  function addLabel(kind) {
    return kind === "cli" ? "添加 CLI" : "添加渠道";
  }

  function loadGroups() {
    return C.api("GET", "/api/vault/groups").then(function (result) {
      if (result.data && result.data.ok && Array.isArray(result.data.groups)) {
        GROUPS = result.data.groups;
        delete loadErrors.groups;
      } else {
        loadErrors.groups = (result.data && result.data.error) || "分组加载失败";
      }
      paint();
    }).catch(function () {
      loadErrors.groups = "分组加载失败";
      paint();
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
      paint();
    }).catch(function () {
      loadErrors.gateways = "网关加载失败";
      paint();
    });
  }

  function findGateway(id) {
    var found = null;
    (GATEWAYS || []).forEach(function (entry) {
      if (entry.id === id) found = entry;
    });
    return found;
  }

  function openManage(key) {
    if (!key) return;
    var sep = key.indexOf(":");
    if (key.slice(0, sep) !== "gateway") return;
    var found = findGateway(key.slice(sep + 1));
    if (found) openGatewayDialog(found);
  }

  function wireManage(ctrl) {
    ctrl.dialog.addEventListener("click", handleClick);
  }

  function groupCounts(kind) {
    var counts = {};
    itemsOfKind(kind).forEach(function (item) {
      if (item.group_id) counts[item.group_id] = (counts[item.group_id] || 0) + 1;
    });
    return counts;
  }

  function openGroupManager(btn, kind) {
    C.openGroupManager({
      anchor: btn,
      groups: GROUPS || [],
      counts: groupCounts(kind),
      onCreate: function () { openGroupDialog(null); },
      onRename: function (group) { openGroupDialog(group); },
      onDelete: function (group, slot) {
        C.askConfirm({
          anchor: slot,
          title: "删除分组",
          text: "「" + group.name + "」组内条目会回到未分组，不会被删除",
          confirmLabel: "删除分组",
          danger: true,
        }).then(function (yes) {
          if (yes) deleteGroup(group);
        });
      },
      onReorder: function (ids) {
        C.api("POST", "/api/vault/groups/reorder", { ids: ids }).then(function (result) {
          if (result.data && result.data.ok) loadGroups();
        });
      },
      onSettled: function () {
        return { groups: GROUPS || [], counts: groupCounts(kind) };
      },
    });
  }

  function gatewayCard(item) {
    var facts = [["端点", C.escapeHtml(item.base_url || "未填写")]];
    if (item.account) facts.push(["账号", C.escapeHtml(item.account)]);
    return C.record({
      id: item.id,
      icon: "gateway",
      title: item.name,
      status: item.status,
      facts: facts,
      manage: "gateway:" + item.id,
    });
  }

  function gatewaysGroupedBody(kind) {
    if (loadErrors.gateways) return C.emptyState("加载失败", loadErrors.gateways);
    if (loadErrors.groups && !GROUPS) return C.emptyState("加载失败", loadErrors.groups);
    if (!GATEWAYS || !GROUPS) return C.emptyState("正在加载", "马上就好");
    var items = itemsOfKind(kind);
    if (!items.length) {
      return C.emptyState(
        kind === "cli" ? "还没有 CLI" : "还没有渠道",
        kind === "cli" ? "点上方「添加 CLI」接入第一个命令行工具" : "点上方「添加渠道」接入第一个标准 API 中转"
      );
    }
    // 分组池两类共用，但本页只露本类有成员的分组，另一类的空分组不串页。
    var visibleGroups = GROUPS.filter(function (group) {
      return items.some(function (item) { return item.group_id === group.id; });
    });
    return C.groupedSections({
      groups: visibleGroups,
      items: items,
      groupOf: function (item) { return item.group_id || null; },
      renderItem: gatewayCard,
      cardGrid: true,
      emptyGroupText: "添加时选择这个分组即可归入",
    });
  }

  function openGroupDialog(group) {
    var editing = !!group;
    C.openFormDialog({
      title: editing ? "重命名分组" : "添加分组",
      bodyHtml: "<label>分组名<input name=\"name\" maxlength=\"60\" autocomplete=\"off\" value=\"" + (editing ? C.escapeHtml(group.name) : "") + "\" /></label>",
      submitLabel: editing ? "保存" : "添加",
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

  function deleteGroup(group) {
    C.api("DELETE", "/api/vault/groups/" + encodeURIComponent(group.id)).then(function (result) {
      if (result.data && result.data.ok) {
        loadGroups();
        loadGateways();
      }
    });
  }

  function tabButton(tab, label) {
    return '<button class="page-tab" type="button" role="tab" data-tab="' + tab +
      '" aria-selected="' + (activeTab === tab ? "true" : "false") + '">' + label + "</button>";
  }

  function render() {
    var usageOn = activeTab === "usage";
    var kind = kindOfTab(activeTab);
    var usage = window.OpenMosUsage;
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist" aria-label="模型网关">' +
      tabButton("usage", "用量") +
      tabButton("channels", "渠道") +
      tabButton("cli", "CLI") +
      "</div>" +
      (usageOn
        ? ""
        : '<div class="page-head-actions"><div class="add-bar">' +
          '<button type="button" class="secondary add-group-button" data-action="add-vgroup" data-kind="' + kind + '">分组管理</button>' +
          '<button type="button" class="add-button" data-action="add-gateway" data-kind="' + kind + '" aria-label="' + addLabel(kind) + '" title="' + addLabel(kind) + '">' + C.iconSvg("plus") + "添加</button>" +
          "</div></div>") +
      "</div>";
    mountPage(
      C.layout(
        head +
          '<div data-panel="usage"' + (usageOn ? "" : " hidden") + ">" +
          (usage ? usage.sectionHtml() : "") +
          "</div>" +
          (usageOn
            ? ""
            : '<div data-panel="' + activeTab + '"><div class="stack">' +
              gatewaysGroupedBody(kind) +
              "</div></div>")
      )
    );
  }

  function paint() {
    render();
  }

  function ensureChannels() {
    if (channelsRequested) return;
    channelsRequested = true;
    loadGroups();
    loadGateways();
  }

  function showTab(name) {
    if (name !== "usage" && name !== "channels" && name !== "cli") return;
    activeTab = name;
    history.pushState(null, "", name === "channels" ? "/gateway/channels" : name === "cli" ? "/gateway/cli" : "/gateway");
    render();
    if (activeTab === "usage" && window.OpenMosUsage) window.OpenMosUsage.ensure();
    else ensureChannels();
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

  function gatewayFields(item, presetKind) {
    var v = item || { name: "", base_url: "", account: "", status: "paused" };
    var kind = item ? itemKind(item) : (presetKind === "cli" ? "cli" : "api");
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
      '<div class="form-cols-2">' +
      "<label>类型<select name=\"kind\"><option value=\"api\"" + (kind === "api" ? " selected" : "") +
      ">渠道（标准 API）</option><option value=\"cli\"" + (kind === "cli" ? " selected" : "") + ">CLI</option></select></label>" +
      "<label>状态<select name=\"status\"><option value=\"active\"" + (v.status === "active" ? " selected" : "") +
      ">启用</option><option value=\"paused\"" + (v.status !== "active" ? " selected" : "") + ">暂停</option></select></label>" +
      "</div>" +
      "<label>端点<input name=\"base\" maxlength=\"300\" value=\"" + C.escapeHtml(v.base_url) + "\" /></label>" +
      "<label>账号<input name=\"account\" maxlength=\"120\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.account || "") + "\" /></label>" +
      "<label>分组" + C.groupSelect("group_id", GROUPS || [], v.group_id || "") + "</label>" +
      reveal +
      "<label>" + keyLabel +
      "<input name=\"key\" data-secret-input maxlength=\"200\" autocomplete=\"off\"" + keyPlaceholder + " /></label>"
    );
  }

  function openGatewayDialog(item, presetKind) {
    var editing = !!item;
    var kind = item ? itemKind(item) : (presetKind === "cli" ? "cli" : "api");
    var ctrl = C.openFormDialog({
      title: editing ? (item.name || kindLabel(kind)) : addLabel(kind),
      bodyHtml: (editing ? C.manageInfoHead({ icon: "gateway", title: item.name, sub: kindLabel(kind) }) : "") + gatewayFields(item, presetKind),
      actionsLeftHtml: editing ? '<button type="button" class="danger" data-confirm-delete data-delete-label="删除' + kindLabel(kind) + '" data-delete-effect="保存的凭据会随此记录删除" data-vact="delete" data-kind="gateway" data-id="' +
        C.escapeHtml(item.id) + '">删除</button>' : "",
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var name = C.val(ctrl, "name");
        var key = ctrl.form.elements.key.value;
        if (!name) { ctrl.setError("请填写名称"); return; }
        if (!editing && !key.trim()) { ctrl.setError("请填写密钥"); return; }
        var payload = {
          name: name,
          kind: C.val(ctrl, "kind") === "cli" ? "cli" : "api",
          account: C.val(ctrl, "account"),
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
            C.toast(editing ? kindLabel(payload.kind) + "已保存" : kindLabel(payload.kind) + "已添加");
            loadGateways();
          }
        );
      },
    });
    wireManage(ctrl);
    if (editing && item.has_key) ensureGatewayKey(item.id);
  }

  function deleteGateway(item) {
    C.api("DELETE", "/api/vault/gateways/" + encodeURIComponent(item.id)).then(function (result) {
      if (result.data && result.data.ok) {
        C.closeCurrentOverlay();
        loadGateways();
      }
    });
  }

  var page = ownerPage;
  if (page) page.addEventListener("click", handleClick);

  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("[data-copy]")) return;
    var tab = target.closest(".page-tab");
    if (tab) {
      showTab(tab.getAttribute("data-tab"));
      return;
    }
    var keyRetry = target.closest("[data-gateway-key-retry]");
    if (keyRetry) {
      var retryId = keyRetry.getAttribute("data-gateway-key-retry") || "";
      delete gatewayKeyCache[retryId];
      ensureGatewayKey(retryId);
      return;
    }
    var act2 = target.closest("[data-action]");
    if (act2) {
      var a2 = act2.getAttribute("data-action");
      if (a2 === "add-gateway") { openGatewayDialog(null, act2.getAttribute("data-kind")); return; }
      if (a2 === "add-vgroup") { openGroupManager(act2, act2.getAttribute("data-kind") === "cli" ? "cli" : "api"); return; }
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      openManage(zone.getAttribute("data-manage"));
      return;
    }
    var vact = target.closest("[data-vact]");
    if (vact && vact.getAttribute("data-vact") === "delete" && vact.getAttribute("data-kind") === "gateway") {
      var found = findGateway(vact.getAttribute("data-id"));
      if (found) deleteGateway(found);
    }
  }

  function syncTabFromUrl() {
    if (!ownerPage.isConnected || !location.pathname.startsWith("/gateway")) return;
    var next = tabFromUrl();
    if (next === activeTab) return;
    activeTab = next;
    render();
    if (activeTab === "usage" && window.OpenMosUsage) window.OpenMosUsage.ensure();
    else ensureChannels();
  }
  window.addEventListener("hashchange", syncTabFromUrl);
  window.addEventListener("popstate", syncTabFromUrl);
  // 旧 hash 深链落到规范路径
  if (location.hash === "#channels" || location.hash === "#gateway") {
    history.replaceState(null, "", "/gateway/channels");
  } else if (location.hash === "#cli") {
    history.replaceState(null, "", "/gateway/cli");
  } else if (location.hash === "#usage") {
    history.replaceState(null, "", "/gateway");
  }
  render();
  if (activeTab === "usage" && window.OpenMosUsage) window.OpenMosUsage.ensure();
  else ensureChannels();
})();
