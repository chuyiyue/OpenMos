/* Agents 板块：按设备管理的方式组织，列表走 GET /api/agents +
   GET /api/groups?scope=agent，按分组分区展示；添加 Agent/添加分组走
   弹窗，卡片高级操作（改名、移动分组、高级设置、轮换令牌、停用）走
   卡片「管理Agent」下拉菜单（改名/分组/权限直达管理弹窗对应页签）。
   令牌除存摘要外另以 AES-GCM 密封保存，卡片「复制密钥」走 reveal
   端点（先写审计再回明文）；页面状态从不持有明文。旧「应用」页签已
   删除（与 Agents 重叠），#apps 深链落到本页默认视图。 */
(function () {
  var C = window.HiveCommon;
  var ownerPage = document.getElementById("page");
  var mountPage = C.mount.bind(null, ownerPage);

  var state = {
    loading: true,
    loadError: "",
    agents: [],
    groups: [],
    notice: "",
    noticeKind: "danger",
    busy: false,
  };
  if (location.hash === "#apps") history.replaceState(null, "", "/agents");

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
      "<button type=\"button\" class=\"pin-btn" + (pinned ? " is-pinned" : "") + "\" data-action=\"pin\" data-id=\"" +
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

  function connectionBadge(kind, icon, count, label, empty) {
    var total = Number(count) || 0;
    return '<span class="agent-connection' + (total ? " " + kind : "") + '">' +
      C.iconSvg(icon) + (total ? label : empty) + "<strong>" + total + "</strong></span>";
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
      extra: '<div class="agent-connections">' +
        connectionBadge("mcp", "mcp", agent.mcp_count, "已连接 MCP", "未连接 MCP") +
        connectionBadge("skill", "puzzle", agent.skill_count, "已配置 Skill", "未配置 Skill") +
        "</div>",
      primary: { label: "次调用", value: agent.call_count || 0, sideLabel: "最近调用", sideValue: seen || "还没有调用" },
      facts: [["权限", C.permTagsOf(agent)]],
      actions:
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
  // 按钮打开的 C.openGroupManager 面板（后端 scope=agent 分组池）。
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
      text: "「" + group.name + "」组内条目会回到未分组，不会被删除",
      confirmLabel: "删除分组",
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
        bareUngrouped: true,
        emptyGroupText: "添加 Agent时选择这个分组即可归入",
        emptyTitle: "还没有设备",
        emptyText: "点上方「添加 Agent」创建第一个",
      });
    }
    var head =
      '<div class="page-head"><div></div>' +
      '<div class="page-head-actions">' +
      C.addBar({ addLabel: "添加 Agent", addAction: "open-create", groupAction: "add-group" }) +
      "</div></div>";
    mountPage(C.layout(head + '<div class="stack">' + noticeHtml() + body + "</div>"));
    bind();
  }

  var bound = false;
  function bind() {
    var page = ownerPage;
    if (!page || bound) return;
    bound = true;
    page.addEventListener("click", handleClick);
  }

  function handleClick(event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(".perm-badge")) return;
      var zone = target.closest("[data-manage]");
      if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
        openManage(zone.getAttribute("data-manage"));
        return;
      }
      var button = target.closest("[data-action]");
      if (!button || state.busy) return;
      var action = button.getAttribute("data-action");
      var id = button.getAttribute("data-id") || "";
      if (action === "open-create") openCreate();
      else if (action === "add-group") openAgentGroupManager(button);
      else if (action === "agent-perms") {
        if (findAgent(id)) openManage("agent:" + id, "perms");
      } else if (action === "manage-agent") {
        var agentM = findAgent(id);
        if (agentM) openAgentMenu(agentM, button);
      }
      else if (action === "pin") {
        var agent3 = findAgent(id);
        if (agent3) togglePin(agent3);
      }  }


  function authRedirect(status) {
    if (status !== 401) return false;
    location.assign("/login?next=" + encodeURIComponent(location.pathname + location.search));
    return true;
  }

  function loadAll() {
    return Promise.all([
      C.api("GET", "/api/agents"),
      C.api("GET", "/api/groups?scope=agent"),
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
    if (agent.pinBusy) return;
    agent.pinBusy = true;
    var wasPinned = !!agent.pinned_at;
    // 即时反馈：先翻图钉态再发请求，失败翻回并提示。
    agent.pinned_at = wasPinned ? null : Date.now();
    state.notice = wasPinned ? "已取消固定" : "已固定到侧边栏";
    state.noticeKind = "ok";
    render();
    C.api("PATCH", "/api/agents/" + encodeURIComponent(agent.id), { pinned: !wasPinned })
      .then(function (result) {
        agent.pinBusy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          agent.pinned_at = wasPinned ? Date.now() : null;
          state.notice = (result.data && result.data.error) || "没有保存，请重试";
          state.noticeKind = "danger";
          render();
          return;
        }
        window.dispatchEvent(new CustomEvent("openmos:sidebar-refresh"));
      })
      .catch(function () {
        agent.pinBusy = false;
        agent.pinned_at = wasPinned ? Date.now() : null;
        state.notice = "网络异常，请重试";
        state.noticeKind = "danger";
        render();
      });
  }


  // ---- 卡片动作：复制密钥 / 轮换令牌 / 管理Agent 菜单 ----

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

  function rotateToken(agent, button) {
    if (state.busy) return;
    var anchor = button.closest("article") || button;
    C.askConfirm({
      anchor: anchor,
      title: "轮换令牌",
      text: "「" + agent.name + "」的旧密钥会立即失效",
      confirmLabel: "轮换令牌",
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
          state.notice = "已轮换令牌";
          state.noticeKind = "ok";
          showTokenDialog("新密钥", result.data.token, "新密钥已经生效，旧密钥立即失效。也可在 Agent 设置复制接入地址");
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
          openManage("agent:" + agent.id, "group");
        },
      },
      {
        label: "轮换令牌",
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
            "删除「" +
            agent.name +
            "」后不可恢复，该 Agent 将无法再访问，它写下的 Soul、记忆等数据会保留",
          confirmLabel: "删除 Agent",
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
    }
  }

  render();
  loadAll();
})();
