/* Agent 集群板块，两页签。Agents：按设备管理的方式组织，列表走
   GET /api/agents + GET /api/groups?scope=agent，按分组分区展示；添加 Agent/
   添加分组走弹窗，卡片高级操作（改名、移动分组、高级设置、轮换令牌、停用）
   走卡片「管理Agent」下拉菜单（改名/分组/权限直达管理弹窗对应页签）。
   应用：手动登记条目（/api/extras/apps）与 OAuth 授权创建的应用
   （/api/oauth/apps，自带令牌与权限矩阵）同列表展示、卡片标出来源；
   分组没有独立的后端
   scope，仍是页内状态（group_id 不落库），其余与 Agents 页签共用同一套
   操作区、分组分区与卡片。令牌除存摘要外另以 AES-GCM 密封保存，卡片
   「复制密钥」走 reveal 端点（先写审计再回明文）；页面状态从不持有明文 */
(function () {
  var C = window.HiveCommon;

  var state = {
    loading: true,
    loadError: "",
    agents: [],
    groups: [],
    notice: "",
    noticeKind: "danger",
    busy: false,
    activeTab: location.hash === "#apps" ? "apps" : "agents",
    // 应用页签：手动条目走 /api/extras/apps、OAuth 应用走 /api/oauth/apps
    // （loadAll 时一并拉取）；分组没有后端 scope 可用，仍是页内状态
    apps: {
      seq: 0,
      groups: [],
      items: [],
      oauthItems: [],
    },
  };

  function kv(label, html) {
    return "<div><dt>" + C.escapeHtml(label) + "</dt><dd>" + html + "</dd></div>";
  }

  function noticeHtml() {
    if (state.notice) {
      var text = state.notice;
      var kind = state.noticeKind;
      state.notice = "";
      C.toast(text, kind === "ok" ? "ok" : "danger");
    }
    return "";
  }


  function findAgent(id) {
    return state.agents.find(function (item) {
      return item.id === id;
    });
  }

  function findGroup(id) {
    return state.groups.find(function (item) {
      return item.id === id;
    });
  }

  // transitional: 后端返回的 permissions 已是「域 × read/write + advanced」对象，
  // 这里只把读取折回旧面板认识的域列表；选择器与保存载荷仍归并行任务重写。
  function permText(agent) {
    return C.permSummaryOf(agent);
  }

  function pinCorner(agent) {
    var pinned = !!agent.pinned_at;
    return (
      "<button type=\"button\" class=\"pin-btn\" data-action=\"pin\" data-id=\"" +
      C.escapeHtml(agent.id) +
      "\" aria-pressed=\"" +
      (pinned ? "true" : "false") +
      "\" title=\"" +
      (pinned ? "取消固定" : "固定到侧边栏") +
      "\" aria-label=\"" +
      (pinned ? "取消固定" : "固定到侧边栏") +
      "\"><svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><use href=\"/icons.svg#" + (pinned ? "icon-pin-filled" : "icon-pin") + "\"/></svg></button>"
    );
  }

  // Card-only short form of C.formatMinute (YY-MM-DD HH:mm, short year).
  // The shared helper stays untouched: other views keep full timestamps.
  function shortMinute(value) {
    var time = Number(value);
    if (!Number.isFinite(time) || time <= 0) return "";
    var date = new Date(time);
    if (Number.isNaN(date.getTime())) return "";
    function pad(number) {
      return String(number).padStart(2, "0");
    }
    return String(date.getFullYear()).slice(2) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) + " " + pad(date.getHours()) + ":" + pad(date.getMinutes());
  }

  function card(agent) {
    var seen = shortMinute(agent.last_seen_at);
    var active = agent.status === "active";
    return C.record({
      id: agent.id,
      className: "agent-card",
      iconHtml: '<span class="agent-avatar-tile">' + C.agentAvatarHtml(agent, "icon record-icon") + "</span>",
      title: agent.name,
      status: active ? "enabled" : "disabled",
      corner: pinCorner(agent),
      facts: [
        ["标识", "<span class=\"mono\">" + C.escapeHtml(agent.id) + "</span>"],
        ["权限", C.escapeHtml(permText(agent))],
        ["最近调用", C.escapeHtml(seen || "还没有调用")],
        ["调用次数", C.escapeHtml(String(agent.call_count || 0) + " 次")],
      ],
      actions:
        "<button type=\"button\" class=\"secondary\" data-action=\"copy-token\" data-id=\"" +
        C.escapeHtml(agent.id) +
        "\">复制密钥</button>" +
        "<button type=\"button\" class=\"secondary\" data-action=\"agent-perms\" data-id=\"" +
        C.escapeHtml(agent.id) +
        "\">设置权限</button>" +
        "<button type=\"button\" class=\"secondary\" data-action=\"manage-agent\" data-id=\"" +
        C.escapeHtml(agent.id) +
        "\" aria-haspopup=\"menu\">管理Agent</button>",
      manage: "agent:" + agent.id,
    });
  }

  // 分组头不再放按钮：分组的排序/改名/删除/新建统一走页头「分组管理」
  // 按钮打开的 C.openGroupManager 面板（Agents 页签管后端 scope=agent
  // 分组池，应用页签管页内 state.apps.groups）。
  function memberCounts(items) {
    var counts = {};
    (items || []).forEach(function (item) {
      if (item.group_id) counts[item.group_id] = (counts[item.group_id] || 0) + 1;
    });
    return counts;
  }

  function groupCounts(groups) {
    var counts = {};
    (groups || []).forEach(function (g) {
      counts[g.id] = g.member_count || 0;
    });
    return counts;
  }

  function confirmDeleteGroupBySlot(group, slot, run) {
    C.askConfirm({
      anchor: slot,
      title: "删除分组",
      text: "确认删除分组「" + group.name + "」吗？组内条目会回到未分组，不会被删除",
      confirmLabel: "删除",
      danger: true,
    }).then(function (yes) {
      if (yes) run();
    });
  }

  function openAgentGroupManager(btn) {
    C.openGroupManager({
      anchor: btn,
      groups: state.groups,
      counts: groupCounts(state.groups),
      onCreate: function () { openGroup(); },
      onRename: function (group) { openRenameGroup(group); },
      onDelete: function (group, slot) {
        confirmDeleteGroupBySlot(group, slot, function () { deleteGroup(group); });
      },
      onReorder: function (ids) {
        C.api("POST", "/api/groups/reorder", { scope: "agent", ids: ids })
          .then(function (result) {
            if (!result.data || result.data.ok !== true) {
              state.notice = (result.data && result.data.error) || "排序没有保存，请重试";
              state.noticeKind = "danger";
            }
            loadAll();
          })
          .catch(function () { loadAll(); });
      },
      onSettled: function () {
        return { groups: state.groups, counts: groupCounts(state.groups) };
      },
    });
  }

  function openAppGroupManager(btn) {
    C.openGroupManager({
      anchor: btn,
      groups: state.apps.groups,
      counts: memberCounts(allApps()),
      onCreate: function () { openAppGroupDialog(null); },
      onRename: function (group) { openAppGroupDialog(group); },
      onDelete: function (group, slot) {
        confirmDeleteGroupBySlot(group, slot, function () { deleteAppGroup(group); });
      },
      onReorder: function (ids) {
        var byId = {};
        state.apps.groups.forEach(function (g) { byId[g.id] = g; });
        state.apps.groups = ids
          .map(function (id) { return byId[id]; })
          .filter(Boolean);
        render();
      },
      onSettled: function () {
        return { groups: state.apps.groups, counts: memberCounts(allApps()) };
      },
    });
  }

  function render() {
    var body;
    if (state.loading) {
      body = C.section("设备", "", C.emptyState("正在读取", "稍等片刻"));
    } else if (state.loadError) {
      body = C.section("设备", "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.loadError) + "</p>");
    } else {
      body = C.groupedSections({
        cardGrid: true,
        groups: state.groups,
        items: state.agents,
        groupOf: function (agent) {
          return agent.group_id || null;
        },
        renderItem: card,
        ungroupedTitle: "未分组",
        emptyGroupText: "添加 Agent时选择这个分组即可归入",
        emptyTitle: "还没有设备",
        emptyText: "点上方「添加 Agent」创建第一个",
      });
    }
    var agentsPanel = '<div class="stack">' + noticeHtml() + body + "</div>";
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<button class="page-tab" type="button" role="tab" data-tab="agents" aria-selected="' +
      (state.activeTab === "agents" ? "true" : "false") +
      '">Agents</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="apps" aria-selected="' +
      (state.activeTab === "apps" ? "true" : "false") +
      '">应用</button>' +
      "</div>" +
      '<div class="page-head-actions" data-head-actions="agents"' +
      (state.activeTab === "agents" ? "" : " hidden") +
      ">" +
      C.addBar({ addLabel: "添加 Agent", addAction: "open-create", groupAction: "add-group" }) +
      "</div>" +
      '<div class="page-head-actions" data-head-actions="apps"' +
      (state.activeTab === "apps" ? "" : " hidden") +
      ">" +
      C.addBar({ addLabel: "添加应用", addAction: "app-add", groupAction: "app-add-group" }) +
      "</div></div>";
    C.mount(
      C.layout(
        head +
          '<div data-panel="agents"' +
          (state.activeTab === "agents" ? "" : " hidden") +
          ">" +
          agentsPanel +
          "</div>" +
          '<div data-panel="apps"' +
          (state.activeTab === "apps" ? "" : " hidden") +
          ">" +
          appsHtml() +
          "</div>",
      ),
    );
    bind();
  }

  function activateTab(name) {
    state.activeTab = name;
    document.querySelectorAll(".page-tab").forEach(function (btn) {
      btn.setAttribute("aria-selected", btn.getAttribute("data-tab") === name ? "true" : "false");
    });
    document.querySelectorAll("[data-panel]").forEach(function (panel) {
      panel.hidden = panel.getAttribute("data-panel") !== name;
    });
    document.querySelectorAll("[data-head-actions]").forEach(function (el) {
      el.hidden = el.getAttribute("data-head-actions") !== name;
    });
    history.replaceState(null, "", "#" + name);
  }

  var bound = false;
  function bind() {
    var page = document.getElementById("page");
    if (!page || bound) return;
    bound = true;
    page.addEventListener("click", handleClick);
  }

  function handleClick(event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var tab = target.closest(".page-tab");
      if (tab) {
        activateTab(tab.getAttribute("data-tab"));
        return;
      }
      var zone = target.closest("[data-manage]");
      if (zone && !target.closest("button, a, input, select, textarea")) {
        openManage(zone.getAttribute("data-manage"));
        return;
      }
      var button = target.closest("[data-action]");
      if (!button || state.busy) return;
      var action = button.getAttribute("data-action");
      var id = button.getAttribute("data-id") || "";
      if (action === "open-create") openCreate();
      else if (action === "add-group") openAgentGroupManager(button);
      else if (action === "copy-token") {
        var agentC = findAgent(id);
        if (agentC) copyToken(agentC, button);
      } else if (action === "agent-perms") {
        if (findAgent(id)) openManage("agent:" + id, "perms");
      } else if (action === "manage-agent") {
        var agentM = findAgent(id);
        if (agentM) openAgentMenu(agentM, button);
      }
      else if (action === "pin") {
        var agent3 = findAgent(id);
        if (agent3) togglePin(agent3);
      } else if (action === "app-add") openAppDialog(null);
      else if (action === "app-add-group") openAppGroupManager(button);
      else if (action === "app-edit") {
        var app = findApp(id);
        if (app) openAppDialog(app);
      } else if (action === "app-delete") {
        var app2 = findApp(id);
        if (app2) deleteApp(app2);
      }
  }


  function authRedirect(status) {
    if (status !== 401) return false;
    location.assign("/login.html?next=" + encodeURIComponent(location.pathname + location.search));
    return true;
  }

  function loadAll() {
    return Promise.all([
      C.api("GET", "/api/agents"),
      C.api("GET", "/api/groups?scope=agent"),
      C.api("GET", "/api/extras/apps"),
      C.api("GET", "/api/oauth/apps"),
    ])
      .then(function (results) {
        if (authRedirect(results[0].status) || authRedirect(results[1].status)) return;
        state.loading = false;
        if (!results[0].data || results[0].data.ok !== true) {
          state.loadError = (results[0].data && results[0].data.error) || "没有读到设备，请重试";
          render();
          return;
        }
        state.agents = results[0].data.agents || [];
        state.groups = results[1].data && results[1].data.ok === true ? results[1].data.groups || [] : [];
        if (results[2].data && results[2].data.ok === true) {
          state.apps.items = (results[2].data.apps || []).map(mapApp);
        }
        state.apps.oauthItems =
          results[3].data && results[3].data.ok === true ? (results[3].data.apps || []).map(mapOAuthApp) : [];
        state.loadError = "";
        render();
      })
      .catch(function () {
        state.loading = false;
        state.loadError = "网络异常，请重试";
        render();
      });
  }


  
  // ---- 添加 Agent ----

  function openCreate() {
    C.openFormDialog({
      title: "添加 Agent",
      bodyHtml:
        "<label>名字" +
        '<input data-field="name" name="name" maxlength="64" autocomplete="off" />' +
        '</label>' +
        "<label>分组" +
        C.groupSelect("group_id", state.groups, "") +
        "</label>",
      submitLabel: "添加 Agent",
      onSubmit: function (ctrl) {
        create(ctrl);
      },
      onClose: function () {
        loadAll();
      },
    });
  }

  // The plaintext token exists in this closure and in the dialog DOM
  // only: page state never holds it, so a render() can never leak it back
  // onto the page. (The server keeps a sealed copy for 复制密钥.)
  function create(ctrl) {
    if (state.busy) return;
    var nameInput = ctrl.form.querySelector('[data-field="name"]');
    var groupInput = ctrl.form.querySelector('[data-field="group_id"]');
    var name = nameInput ? nameInput.value.trim() : "";
    var groupId = groupInput ? groupInput.value : "";
    if (!name) {
      ctrl.setError("请填写设备名字");
      return;
    }
    state.busy = true;
    ctrl.setBusy(true);
    C.api("POST", "/api/agents", { name: name, group_id: groupId || null })
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true || !result.data.agent) {
          ctrl.setBusy(false);
          ctrl.setError((result.data && result.data.error) || "没有添加成功，请重试");
          return;
        }
        state.notice = "";
        ctrl.showResult(
          "<p>这是新 Agent 的密钥，请复制并配置到 Agent 上</p>" + C.copyLine(result.data.agent.token || "", "复制令牌"),
          "我已复制",
        );
      })
      .catch(function () {
        state.busy = false;
        ctrl.setBusy(false);
        ctrl.setError("网络异常，请重试");
      });
  }

  // ---- 分组 ----

  function openGroup() {
    C.openFormDialog({
      title: "添加分组",
      bodyHtml: "<label>分组名" + '<input data-field="name" name="name" maxlength="64" autocomplete="off" />' + "</label>",
      submitLabel: "添加分组",
      onSubmit: function (ctrl) {
        var input = ctrl.form.querySelector('[data-field="name"]');
        var name = input ? input.value.trim() : "";
        if (!name) {
          ctrl.setError("请填写分组名");
          return;
        }
        if (state.busy) return;
        state.busy = true;
        ctrl.setBusy(true);
        C.api("POST", "/api/groups", { scope: "agent", name: name })
          .then(function (result) {
            state.busy = false;
            if (authRedirect(result.status)) return;
            if (!result.data || result.data.ok !== true) {
              ctrl.setBusy(false);
              ctrl.setError((result.data && result.data.error) || "没有添加成功，请重试");
              return;
            }
            state.notice = "已添加分组";
            state.noticeKind = "ok";
            ctrl.close();
            loadAll();
          })
          .catch(function () {
            state.busy = false;
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function openRenameGroup(group) {
    C.openFormDialog({
      title: "分组改名",
      bodyHtml:
        "<label>分组名" +
        '<input data-field="name" name="name" maxlength="64" autocomplete="off" value="' +
        C.escapeHtml(group.name) +
        '" /></label>',
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        var input = ctrl.form.querySelector('[data-field="name"]');
        var name = input ? input.value.trim() : "";
        if (!name) {
          ctrl.setError("请填写分组名");
          return;
        }
        if (state.busy) return;
        state.busy = true;
        ctrl.setBusy(true);
        C.api("PATCH", "/api/groups/" + encodeURIComponent(group.id), { name: name })
          .then(function (result) {
            state.busy = false;
            if (authRedirect(result.status)) return;
            if (!result.data || result.data.ok !== true) {
              ctrl.setBusy(false);
              ctrl.setError((result.data && result.data.error) || "没有保存成功，请重试");
              return;
            }
            state.notice = "已改名";
            state.noticeKind = "ok";
            ctrl.close();
            loadAll();
          })
          .catch(function () {
            state.busy = false;
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function deleteGroup(group) {
    
      state.busy = true;
      C.api("DELETE", "/api/groups/" + encodeURIComponent(group.id))
        .then(function (result) {
          state.busy = false;
          if (authRedirect(result.status)) return;
          if (!result.data || result.data.ok !== true) {
            state.notice = (result.data && result.data.error) || "没有删除，请重试";
            state.noticeKind = "danger";
            render();
            return;
          }
          state.notice = "已删除分组";
          state.noticeKind = "ok";
          loadAll();
        })
        .catch(function () {
          state.busy = false;
          state.notice = "网络异常，请重试";
          state.noticeKind = "danger";
          render();
        });
    
  }

  function togglePin(agent) {
    if (state.busy) return;
    state.busy = true;
    C.api("PATCH", "/api/agents/" + encodeURIComponent(agent.id), { pinned: !agent.pinned_at })
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          state.notice = (result.data && result.data.error) || "没有保存，请重试";
          state.noticeKind = "danger";
          render();
          return;
        }
        state.notice = agent.pinned_at ? "已取消固定" : "已固定到侧边栏";
        state.noticeKind = "ok";
        window.dispatchEvent(new CustomEvent("openmos:sidebar-refresh"));
        loadAll();
      })
      .catch(function () {
        state.busy = false;
        state.notice = "网络异常，请重试";
        state.noticeKind = "danger";
        render();
      });
  }


  // ---- 卡片动作：复制密钥 / 轮换密钥 / 管理Agent 菜单 ----

  function flashButton(button, text, restore) {
    if (!button || !document.body.contains(button)) return;
    button.textContent = text;
    window.setTimeout(function () {
      if (document.body.contains(button)) button.textContent = restore;
    }, 1500);
  }

  function showTokenDialog(title, token, note) {
    var ctrl = C.openFormDialog({
      title: title,
      bodyHtml: "",
      submitLabel: "完成",
      onSubmit: function (c) {
        c.close();
      },
    });
    ctrl.showResult("<p>" + C.escapeHtml(note) + "</p>" + C.copyLine(token, "复制密钥"), "我已复制");
  }

  function copyToken(agent, button) {
    if (state.busy) return;
    state.busy = true;
    C.api("POST", "/api/agents/" + encodeURIComponent(agent.id) + "/reveal-token")
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true || !result.data.token) {
          state.notice = (result.data && result.data.error) || "没有复制成功，请重试";
          state.noticeKind = "danger";
          render();
          return;
        }
        var token = result.data.token;
        C.copyText(token).then(
          function () {
            flashButton(button, "已复制", "复制密钥");
          },
          function () {
            showTokenDialog("密钥", token, "自动复制没有成功，请在这里手动复制");
          },
        );
      })
      .catch(function () {
        state.busy = false;
        state.notice = "网络异常，请重试";
        state.noticeKind = "danger";
        render();
      });
  }

  function rotateToken(agent, button) {
    if (state.busy) return;
    var anchor = button.closest("article") || button;
    C.askConfirm({
      anchor: anchor,
      title: "轮换密钥",
      text: "确认轮换「" + agent.name + "」的密钥吗？旧密钥会立即失效",
      confirmLabel: "轮换",
      danger: true,
    }).then(function (yes) {
      if (!yes || state.busy) return;
      state.busy = true;
      C.api("POST", "/api/agents/" + encodeURIComponent(agent.id) + "/rotate")
        .then(function (result) {
          state.busy = false;
          if (authRedirect(result.status)) return;
          if (!result.data || result.data.ok !== true || !result.data.token) {
            state.notice = (result.data && result.data.error) || "没有轮换成功，请重试";
            state.noticeKind = "danger";
            render();
            return;
          }
          state.notice = "已轮换密钥";
          state.noticeKind = "ok";
          showTokenDialog("新密钥", result.data.token, "新密钥已经生效，旧密钥立即失效。之后也可以在卡片上点「复制密钥」再复制");
          loadAll();
        })
        .catch(function () {
          state.busy = false;
          state.notice = "网络异常，请重试";
          state.noticeKind = "danger";
          render();
        });
    });
  }

  function deleteAgent(agent) {
    if (state.busy) return;
    state.busy = true;
    C.api("DELETE", "/api/agents/" + encodeURIComponent(agent.id))
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          state.notice = (result.data && result.data.error) || "没有删除，请重试";
          state.noticeKind = "danger";
          render();
          return;
        }
        state.notice = "已删除";
        state.noticeKind = "ok";
        window.dispatchEvent(new CustomEvent("openmos:sidebar-refresh"));
        loadAll();
      })
      .catch(function () {
        state.busy = false;
        state.notice = "网络异常，请重试";
        state.noticeKind = "danger";
        render();
      });
  }

  function enableAgent(agent) {
    if (state.busy) return;
    state.busy = true;
    C.api("PATCH", "/api/agents/" + encodeURIComponent(agent.id), { status: "active" })
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          state.notice = (result.data && result.data.error) || "没有启用成功，请重试";
          state.noticeKind = "danger";
          render();
          return;
        }
        state.notice = "已启用";
        state.noticeKind = "ok";
        window.dispatchEvent(new CustomEvent("openmos:sidebar-refresh"));
        loadAll();
      })
      .catch(function () {
        state.busy = false;
        state.notice = "网络异常，请重试";
        state.noticeKind = "danger";
        render();
      });
  }

  function openAgentMenu(agent, button) {
    var items = [
      {
        label: "更改名称",
        onSelect: function () {
          openManage("agent:" + agent.id, "advanced");
        },
      },
      {
        label: "设置分组",
        onSelect: function () {
          openManage("agent:" + agent.id, "advanced");
        },
      },
      {
        label: "轮换密钥",
        onSelect: function () {
          rotateToken(agent, button);
        },
      },
    ];
    var deleteItem = {
      label: "删除",
      danger: true,
      onSelect: function () {
        var anchor = button.closest("article") || button;
        C.askConfirm({
          anchor: anchor,
          title: "删除 Agent",
          text:
            "确定要删除 Agent「" +
            agent.name +
            "」吗？删除后不可恢复，该 Agent 将无法再访问，它写下的 Soul、记忆等数据会保留",
          confirmLabel: "删除",
          danger: true,
        }).then(function (yes) {
          if (yes) deleteAgent(agent);
        });
      },
    };
    if (agent.status === "active") {
      items.push(deleteItem);
    } else {
      items.push({
        label: "启用",
        onSelect: function () {
          enableAgent(agent);
        },
      });
      items.push(deleteItem);
    }
    C.openMenu(button, items);
  }

  // ---- 应用页签（条目走后端，分组页内，与 Agents 页签同一套骨架） ----

  function mapApp(row) {
    return {
      id: row.id,
      source: "manual",
      name: row.name,
      type: row.type || "",
      note: row.note || "",
      last_used: row.last_used_at ? C.formatMinute(row.last_used_at) : "还没有使用",
      group_id: row.group_id || null,
    };
  }

  function mapOAuthApp(row) {
    return {
      id: row.id,
      source: "oauth",
      name: row.name,
      client_name: row.client_name || "",
      permissions: row.permissions || null,
      created_at: row.created_at || 0,
      last_used_at: row.last_used_at || 0,
      group_id: null,
    };
  }

  // 应用页签的统一列表：OAuth 应用在前、手动条目在后，同列表展示。
  function allApps() {
    return state.apps.oauthItems.concat(state.apps.items);
  }

  function findApp(id) {
    return allApps().find(function (item) {
      return item.id === id;
    });
  }

  
  function appCard(item) {
    if (item.source === "oauth") return oauthAppCard(item);
    var id = C.escapeHtml(item.id);
    return C.record({
      id: item.id,
      icon: "layout",
      title: item.name,
      pill: item.type || "",
      facts: [
        ["最近使用", C.escapeHtml(item.last_used || "还没有使用")],
        ["说明", C.escapeHtml(item.note || "无")],
      ],
      actions:
        "<button type=\"button\" class=\"secondary\" data-action=\"app-edit\" data-id=\"" + id + "\">编辑</button>",
      manage: "app:" + item.id,
    });
  }

  function oauthAppCard(item) {
    return C.record({
      id: item.id,
      icon: "layout",
      title: item.name,
      pill: "OAuth",
      facts: [
        ["来源", "OAuth"],
        ["客户端", C.escapeHtml(item.client_name || "未命名客户端")],
        ["最近使用", C.escapeHtml(item.last_used_at ? shortMinute(item.last_used_at) : "还没有使用")],
        ["权限", C.escapeHtml(C.permSummaryOf({ permissions: item.permissions }))],
      ],
      actions: "",
      manage: "app:" + item.id,
    });
  }

  // ---- 管理弹窗（点卡片信息区打开；Agent 走 common 的共用构建） ----

  function openManage(key, tab) {
    if (!key) return;
    var sep = key.indexOf(":");
    var kind = key.slice(0, sep);
    var id = key.slice(sep + 1);
    if (kind === "agent") {
      var agent = findAgent(id);
      if (!agent) return;
      C.openAgentManage(agent.id, {
        agent: agent,
        groups: state.groups,
        tab: tab || "overview",
        onChanged: function (message) {
          if (message) {
            state.notice = message;
            state.noticeKind = "ok";
          }
          loadAll();
        },
      });
    } else if (kind === "app") {
      var app = findApp(id);
      if (!app) return;
      if (app.source === "oauth") openOAuthAppManage(app);
      else openAppManage(app);
    }
  }

  function openAppManage(item) {
    var id = C.escapeHtml(item.id);
    var ctrl = C.openManageDialog({
      title: item.name,
      bodyHtml:
        "<dl class=\"kv\">" +
        kv("类型", C.escapeHtml(item.type || "未注明类型")) +
        kv("最近使用", C.escapeHtml(item.last_used || "还没有使用")) +
        kv("说明", C.escapeHtml(item.note || "无")) +
        "</dl>" +
        "<div class=\"manage-actions\">" +
        "<button type=\"button\" class=\"secondary\" data-action=\"app-edit\" data-id=\"" + id + "\">编辑</button>" +
        "<button type=\"button\" class=\"danger\" data-confirm-delete data-action=\"app-delete\" data-id=\"" + id + "\">删除</button>" +
        "</div>"
    });
    ctrl.dialog.addEventListener("click", handleClick);
  }

  // OAuth 应用的管理弹窗：权限矩阵（与 Agent 同一套矩阵组件，保存走
  // PATCH /api/oauth/apps/:id，令牌实时按新权限校验）、查看令牌
  // （审计先行）、删除应用（令牌立即全灭）。
  function openOAuthAppManage(item) {
    var savedPerms = C.normalizePerms(item.permissions);
    var desired = C.permClone(savedPerms);
    var busy = false;
    var ctrl = C.openManageDialog({
      title: item.name,
      hideHead: true,
      size: "lg",
      bodyHtml:
        C.manageInfoHead({ icon: "layout", title: item.name }) +
        '<dl class="kv">' +
        kv("来源", "OAuth") +
        kv("客户端", C.escapeHtml(item.client_name || "未命名客户端")) +
        kv("创建时间", C.escapeHtml(item.created_at ? shortMinute(item.created_at) : "未知")) +
        kv("最近使用", C.escapeHtml(item.last_used_at ? shortMinute(item.last_used_at) : "还没有使用")) +
        "</dl>" +
        '<p class="manage-status" data-manage-status aria-live="polite"></p>' +
        C.permMatrixHtml({ permissions: desired }) +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-oapp-reveal>查看令牌</button>' +
        '<button type="button" class="danger" data-oapp-delete>删除应用</button>' +
        "</div>" +
        '<div data-oapp-tokens></div>',
    });

    function setStatus(message, isError) {
      var el = ctrl.bodyEl.querySelector("[data-manage-status]");
      if (!el) return;
      el.textContent = message || "";
      el.classList.toggle("is-error", !!isError);
    }

    function syncMatrix() {
      ctrl.bodyEl.querySelectorAll("[data-perm-cell]").forEach(function (box) {
        var cell = desired[box.getAttribute("data-perm-cell")];
        box.checked = !!(cell && cell[box.getAttribute("data-perm-op")]);
      });
      ctrl.bodyEl.querySelectorAll("[data-perm-adv]").forEach(function (box) {
        var cell = desired.advanced[box.getAttribute("data-perm-adv")];
        box.checked = !!(cell && cell[box.getAttribute("data-perm-op")]);
      });
      var saveBtn = ctrl.bodyEl.querySelector("[data-perm-save]");
      if (saveBtn) saveBtn.disabled = busy || C.permsEqual(desired, savedPerms);
    }
    syncMatrix();

    ctrl.dialog.addEventListener("change", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var domain = target.getAttribute("data-perm-cell");
      var adv = target.getAttribute("data-perm-adv");
      var op = target.getAttribute("data-perm-op");
      if (domain && desired[domain]) desired[domain][op] = !!target.checked;
      else if (adv && desired.advanced[adv]) desired.advanced[adv][op] = !!target.checked;
      else return;
      syncMatrix();
    });

    ctrl.dialog.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest("[data-perm-clear]")) {
        desired = C.emptyPerms();
        syncMatrix();
        return;
      }
      if (target.closest("[data-perm-save]")) {
        if (busy) return;
        busy = true;
        syncMatrix();
        C.api("PATCH", "/api/oauth/apps/" + encodeURIComponent(item.id), { permissions: desired })
          .then(function (result) {
            busy = false;
            if (!result.data || result.data.ok !== true) {
              setStatus((result.data && result.data.error) || "保存失败，请重试", true);
              syncMatrix();
              return;
            }
            savedPerms = C.permClone(desired);
            item.permissions = C.permClone(desired);
            setStatus("权限已保存", false);
            syncMatrix();
            loadAll();
          })
          .catch(function () {
            busy = false;
            setStatus("网络异常，请重试", true);
            syncMatrix();
          });
        return;
      }
      if (target.closest("[data-oapp-reveal]")) {
        if (busy) return;
        busy = true;
        C.api("POST", "/api/oauth/apps/" + encodeURIComponent(item.id) + "/reveal-tokens")
          .then(function (result) {
            busy = false;
            if (!result.data || result.data.ok !== true) {
              setStatus((result.data && result.data.error) || "令牌暂时取不到", true);
              return;
            }
            var slot = ctrl.bodyEl.querySelector("[data-oapp-tokens]");
            if (!slot) return;
            var html =
              '<dl class="kv">' +
              "<div><dt>访问令牌</dt><dd><span class=\"mono\">" +
              C.escapeHtml(result.data.access_token) +
              '</span> <button type="button" class="copy-btn" data-copy="' +
              C.escapeHtml(result.data.access_token) +
              '" data-label="复制">复制</button></dd></div>';
            if (result.data.refresh_token) {
              html +=
                "<div><dt>刷新令牌</dt><dd><span class=\"mono\">" +
                C.escapeHtml(result.data.refresh_token) +
                '</span> <button type="button" class="copy-btn" data-copy="' +
                C.escapeHtml(result.data.refresh_token) +
                '" data-label="复制">复制</button></dd></div>';
            }
            slot.innerHTML = html + "</dl>";
          })
          .catch(function () {
            busy = false;
            setStatus("网络异常，请重试", true);
          });
        return;
      }
      if (target.closest("[data-oapp-delete]")) {
        C.askConfirm({
          title: "删除应用",
          danger: true,
          confirmLabel: "删除",
          text: "确定要删除应用「" + item.name + "」吗？删除后它的令牌立即全部失效，外部客户端需要重新授权",
          onConfirm: function () {
            return C.api("DELETE", "/api/oauth/apps/" + encodeURIComponent(item.id)).then(function (result) {
              if (!result.data || result.data.ok !== true) {
                throw new Error((result.data && result.data.error) || "删除失败，请重试");
              }
              state.notice = "应用已删除";
              state.noticeKind = "ok";
              ctrl.close();
              loadAll();
            });
          },
        });
      }
    });
  }


  function appsHtml() {
    return (
      '<div class="stack">' +
      C.groupedSections({
        cardGrid: true,
        groups: state.apps.groups,
        items: allApps(),
        groupOf: function (item) {
          return item.group_id || null;
        },
        renderItem: appCard,
        ungroupedTitle: "未分组",
        emptyGroupText: "添加应用时选择这个分组即可归入",
        emptyTitle: "还没有应用",
        emptyText: "手动登记，或让外部 AI 客户端通过 OAuth 授权创建",
      }) +
      "</div>"
    );
  }

  function openAppDialog(item) {
    var editing = !!item;
    C.openFormDialog({
      title: editing ? "编辑应用" : "添加应用",
      bodyHtml:
        "<label>名称" +
        '<input data-field="name" name="name" maxlength="64" autocomplete="off" value="' +
        C.escapeHtml(editing ? item.name : "") +
        '" /></label>' +
        "<label>类型" +
        '<input data-field="type" name="type" maxlength="40" autocomplete="off" placeholder="如：桌面客户端" value="' +
        C.escapeHtml(editing ? item.type : "") +
        '" /></label>' +
        "<label>说明（可选）" +
        '<textarea data-field="note" name="note" rows="2" maxlength="200">' +
        C.escapeHtml(editing ? item.note : "") +
        "</textarea></label>" +
        "<label>分组" +
        C.groupSelect("group_id", state.apps.groups, editing ? item.group_id || "" : "") +
        "</label>",
      submitLabel: editing ? "保存" : "添加应用",
      onSubmit: function (ctrl) {
        var read = function (name) {
          var el = ctrl.form.querySelector('[data-field="' + name + '"]');
          return el ? el.value.trim() : "";
        };
        var name = read("name");
        if (!name) {
          ctrl.setError("请填写名称");
          return;
        }
        var type = read("type") || "未注明类型";
        var note = read("note");
        var groupId = read("group_id") || null;
        ctrl.setBusy(true);
        C.api(editing ? "PATCH" : "POST", editing ? "/api/extras/apps/" + encodeURIComponent(item.id) : "/api/extras/apps", {
          name: name,
          type: type,
          note: note,
        })
          .then(function (result) {
            if (authRedirect(result.status)) return;
            if (!result.data || result.data.ok !== true || !result.data.app) {
              ctrl.setBusy(false);
              ctrl.setError((result.data && result.data.error) || "没有保存成功，请重试");
              return;
            }
            var saved = mapApp(result.data.app);
            saved.group_id = groupId;
            if (editing) {
              state.apps.items = state.apps.items.map(function (entry) {
                return entry.id === saved.id ? saved : entry;
              });
            } else {
              state.apps.items.unshift(saved);
            }
            state.notice = editing ? "已保存" : "已添加应用";
            state.noticeKind = "ok";
            ctrl.close();
            render();
          })
          .catch(function () {
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function openAppGroupDialog(group) {
    var editing = !!group;
    C.openFormDialog({
      title: editing ? "分组改名" : "添加分组",
      bodyHtml:
        "<label>分组名" +
        '<input data-field="name" name="name" maxlength="64" autocomplete="off" value="' +
        C.escapeHtml(editing ? group.name : "") +
        '" /></label>',
      submitLabel: editing ? "保存" : "添加分组",
      onSubmit: function (ctrl) {
        var input = ctrl.form.querySelector('[data-field="name"]');
        var name = input ? input.value.trim() : "";
        if (!name) {
          ctrl.setError("请填写分组名");
          return;
        }
        var dup = state.apps.groups.some(function (item) {
          return item.name === name && (!editing || item.id !== group.id);
        });
        if (dup) {
          ctrl.setError("这个分组名已存在");
          return;
        }
        if (editing) group.name = name;
        else state.apps.groups.push({ id: "grp_app_" + ++state.apps.seq, name: name });
        state.notice = editing ? "已改名" : "已添加分组";
        state.noticeKind = "ok";
        ctrl.close();
        render();
      },
    });
  }

  function deleteAppGroup(group) {
    
      state.apps.groups = state.apps.groups.filter(function (item) {
        return item.id !== group.id;
      });
      state.apps.items.forEach(function (item) {
        if (item.group_id === group.id) item.group_id = null;
      });
      state.notice = "已删除分组";
      state.noticeKind = "ok";
      render();
    
  }

  function deleteApp(item) {
    
      C.api("DELETE", "/api/extras/apps/" + encodeURIComponent(item.id))
        .then(function (result) {
          if (authRedirect(result.status)) return;
          if (!result.data || result.data.ok !== true) {
            state.notice = (result.data && result.data.error) || "没有删除，请重试";
            state.noticeKind = "danger";
            render();
            return;
          }
          state.apps.items = state.apps.items.filter(function (entry) {
            return entry.id !== item.id;
          });
          state.notice = "已删除";
          C.closeCurrentOverlay();
          state.noticeKind = "ok";
          render();
        })
        .catch(function () {
          state.notice = "网络异常，请重试";
          state.noticeKind = "danger";
          render();
        });
    
  }

  render();
  loadAll();
})();
