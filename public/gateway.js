/* 模型网关。打开板块先看到用量统计，渠道是同一页的另一个标签，只展示；
   渠道连接配置在系统设置 · 连接配置（本文件以配置模式挂载到设置页），
   密钥在渠道弹窗里经受审计的 reveal 读取，全量明文并可复制。 */
(function () {
  var C = window.HiveCommon;
  var GROUPS = null;
  var GATEWAYS = null;
  var loadErrors = {};
  // 同一页里同一条渠道只 reveal 一次，避免重开弹窗再写一条访问记录。
  // 替换密钥保存成功后清掉，下次打开再取新值。
  var gatewayKeyCache = {};
  var channelsRequested = false;
  // 设置页加载本文件时只暴露渠道配置挂载点，不接管整页。
  // 生产规范路径是 /settings（assets 把 .html 307 到无扩展名），两种都要认，
  // 只认 .html 会把设置页误判成网关页接管整页，深链直接打不开。
  var configMode = /\/settings(\.html)?$/.test(location.pathname);
  var configHost = null;

  function tabFromHash() {
    var hash = location.hash;
    if (hash === "#channels" || hash === "#gateway") return "channels";
    return "usage";
  }

  var activeTab = tabFromHash();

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

  function groupCounts() {
    var counts = {};
    (GATEWAYS || []).forEach(function (item) {
      if (item.group_id) counts[item.group_id] = (counts[item.group_id] || 0) + 1;
    });
    return counts;
  }

  function openGroupManager(btn) {
    C.openGroupManager({
      anchor: btn,
      groups: GROUPS || [],
      counts: groupCounts(),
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
          if (yes) deleteGroup(group);
        });
      },
      onReorder: function (ids) {
        C.api("POST", "/api/vault/groups/reorder", { ids: ids }).then(function (result) {
          if (result.data && result.data.ok) loadGroups();
        });
      },
      onSettled: function () {
        return { groups: GROUPS || [], counts: groupCounts() };
      },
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
      manage: configMode ? "gateway:" + item.id : null,
    });
  }

  function gatewaysGroupedBody() {
    if (loadErrors.gateways) return C.emptyState("加载失败", loadErrors.gateways);
    if (loadErrors.groups && !GROUPS) return C.emptyState("加载失败", loadErrors.groups);
    if (!GATEWAYS || !GROUPS) return C.emptyState("正在加载", "马上就好");
    if (!GATEWAYS.length && !GROUPS.length) return C.emptyState("还没有网关", configMode ? "点上方「添加网关」接入第一个模型网关" : "在连接配置里添加网关后会出现在这里");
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

  function deleteGroup(group) {
    C.api("DELETE", "/api/vault/groups/" + encodeURIComponent(group.id)).then(function (result) {
      if (result.data && result.data.ok) {
        loadGroups();
        loadGateways();
      }
    });
  }

  function render() {
    var usageOn = activeTab === "usage";
    var usage = window.OpenMosUsage;
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist" aria-label="模型网关">' +
      '<button class="page-tab" type="button" role="tab" data-tab="usage" aria-selected="' +
      (usageOn ? "true" : "false") +
      '">用量统计</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="channels" aria-selected="' +
      (usageOn ? "false" : "true") +
      '">渠道</button>' +
      "</div>" +
      (usageOn
        ? ""
        : '<div class="page-head-actions"><a class="button secondary" href="/settings.html?scope=system#connections-gateway">连接配置</a></div>') +
      "</div>";
    C.mount(
      C.layout(
        head +
          '<div data-panel="usage"' + (usageOn ? "" : " hidden") + ">" +
          (usage ? usage.sectionHtml() : "") +
          "</div>" +
          '<div data-panel="channels"' + (usageOn ? " hidden" : "") + '><div class="stack">' +
          gatewaysGroupedBody() +
          "</div></div>"
      )
    );
  }

  function paint() {
    if (configMode) {
      if (configHost && configHost.isConnected) {
        configHost.innerHTML =
          '<div class="add-bar"><button type="button" class="secondary add-group-button" data-action="add-vgroup">分组管理</button>' +
          '<button type="button" class="add-button" data-action="add-gateway">添加网关</button></div>' +
          gatewaysGroupedBody();
      }
      return;
    }
    render();
  }

  function mountConfig(host) {
    if (!host) return;
    configHost = host;
    if (!host.dataset.gatewayConfigBound) {
      host.dataset.gatewayConfigBound = "1";
      host.addEventListener("click", handleClick);
    }
    paint();
    ensureChannels();
  }

  function ensureChannels() {
    if (channelsRequested) return;
    channelsRequested = true;
    loadGroups();
    loadGateways();
  }

  function showTab(name) {
    if (name !== "usage" && name !== "channels") return;
    activeTab = name;
    history.replaceState(null, "", name === "channels" ? "#channels" : "#usage");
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

  function deleteGateway(item) {
    C.api("DELETE", "/api/vault/gateways/" + encodeURIComponent(item.id)).then(function (result) {
      if (result.data && result.data.ok) {
        C.closeCurrentOverlay();
        loadGateways();
      }
    });
  }

  var page = document.getElementById("page");
  if (!configMode && page) page.addEventListener("click", handleClick);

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
      if (a2 === "add-gateway") { openGatewayDialog(null); return; }
      if (a2 === "add-vgroup") { openGroupManager(act2); return; }
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea")) {
      openManage(zone.getAttribute("data-manage"));
      return;
    }
    var vact = target.closest("[data-vact]");
    if (vact && vact.getAttribute("data-vact") === "delete" && vact.getAttribute("data-kind") === "gateway") {
      var found = findGateway(vact.getAttribute("data-id"));
      if (found) deleteGateway(found);
    }
  }

  if (configMode) {
    window.OpenMosGatewayChannels = { mount: mountConfig };
  } else {
    window.addEventListener("hashchange", function () {
      var next = tabFromHash();
      if (next === activeTab) return;
      activeTab = next;
      render();
      if (activeTab === "usage" && window.OpenMosUsage) window.OpenMosUsage.ensure();
      else ensureChannels();
    });
    render();
    if (activeTab === "usage" && window.OpenMosUsage) window.OpenMosUsage.ensure();
    else ensureChannels();
  }
})();
