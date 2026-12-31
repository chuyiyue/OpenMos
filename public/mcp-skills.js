/* MCP 与 Skills 合并板块。MCP 注册表走 /api/mcp-servers，Skills 与 API 走
   /api/extras/skills 与 /api/extras/apis；三个页签各有独立分组池
   （scope=mcp / skills / api）。共用同一套操作区、分组分区、卡片与
   中央高级菜单组件 */
(function () {
  var C = window.HiveCommon;
  var ownerPage = document.getElementById("page");
  var mountPage = C.mount.bind(null, ownerPage);
  var repoGateStatus = null;
  var repoGateKnown = false;
  var repoGateTimer = 0;
  function repoGateBlocked() { return repoGateKnown && repoGateStatus !== "ready"; }
  function repoGateReason() { return repoGateStatus === "shared_readonly" ? "仓库有共享者，当前为只读" : "请先完成 GitHub 仓库存储安装与绑定"; }
  function repoGateHtml() {
    if (!repoGateBlocked()) return "";
    var shared = repoGateStatus === "shared_readonly";
    return '<div class="callout ' + (shared ? "warn" : "info") + '" role="status">' + (shared ? "仓库有共享者，当前只读" : 'MCP 与 Skills 数据存于 GitHub 仓库，请先完成安装与绑定 <a class="secondary button" href="/settings/system/storage">去设置</a>') + '</div>';
  }
  function applyRepoGate() {
    if (!ownerPage.isConnected) return;
    if (!repoGateBlocked()) return;
    var selectors = '[data-action="add"], [data-action="edit"], [data-action="delete"], [data-action="local-add"], [data-action="local-edit"], [data-action="local-delete"], [data-action="add-group"], [data-action="local-add-group"]';
    document.querySelectorAll(selectors).forEach(function (button) {
      if (button.getAttribute("data-scope") === "api" || button.closest('[data-head-actions="api"]')) return;
      if (button.disabled && button.getAttribute("data-repo-gated") === "true") return;
      button.disabled = true; button.title = repoGateReason(); button.setAttribute("data-repo-gated", "true");
    });
  }
  function watchRepoGate() {
    if (!window.MutationObserver) return;
    var observer = new MutationObserver(function () {
      if (repoGateTimer) clearTimeout(repoGateTimer);
      repoGateTimer = window.setTimeout(function () { repoGateTimer = 0; applyRepoGate(); }, 40);
    });
    observer.observe(document.getElementById("page") || document.body, { childList: true, subtree: true });
  }
  var state = {
    loading: true,
    loadError: "",
    servers: [],
    query: "",
    refreshing: new Set(),
    groupsByScope: { mcp: [], skills: [], api: [] },
    audit: [],
    selectedId: "",
    mode: "create",
    draft: emptyDraft(),
    snapshotText: "",
    notice: "",
    noticeKind: "danger",
    busy: false,
    // Skills / API 页签的条目走 /api/extras/*（load 时拉取）；分组各页签
    // 独立（state.groupsByScope），这里只留条目数组
    local: {
      seq: 0,
      skills: { groups: [], items: [] },
      api: { groups: [], items: [] },
    },
    // 对接 Skill 状态走 /api/auto-skill/status（全局 + 各 Agent + 失效引用）
    autoSkill: { loading: true, error: "", status: null, busy: false },
  };

  function emptyDraft() {
    return {
      name: "",
      title: "",
      description: "",
      endpoint_url: "",
      transport: "http",
      launch_config_json: "",
      auth_type: "bearer",
      config_json: "",
      tags: "",
      category: "",
      group_id: "",
      summary: "",
      status: "active",
      ttl_seconds: "86400",
    };
  }

  function groupsFor(scope) {
    return state.groupsByScope[scope] || [];
  }

  function advancedFields(inner) {
    return '<details class="form-advanced"><summary>高级</summary><div class="form-advanced-body">' + inner + "</div></details>";
  }

  function selected() {
    return state.servers.find(function (server) {
      return server.id === state.selectedId;
    });
  }

  function humanTagText(server) {
    return (server.tags || [])
      .filter(function (tag) {
        return tag.source === "human";
      })
      .map(function (tag) {
        return tag.text;
      })
      .join(", ");
  }

  function draftFrom(server) {
    return {
      name: server.name || "",
      title: server.title || "",
      description: server.description || "",
      endpoint_url: server.endpoint_url || "",
      transport: server.transport || "http",
      launch_config_json: server.launch_config_json || "",
      auth_type: server.auth_type || "none",
      config_json: server.config_json || "",
      tags: humanTagText(server),
      category: server.category || "",
      group_id: server.group_id || "",
      summary: server.summary_source === "human" ? server.summary || "" : "",
      status: server.status || "active",
      ttl_seconds: String(server.ttl_seconds || 86400),
    };
  }

  function pill(kind, label) {
    return '<span class="status-indicator" data-status="' + kind + '">' + C.escapeHtml(label) + "</span>";
  }

  function kv(label, html) {
    return "<div><dt>" + C.escapeHtml(label) + "</dt><dd>" + html + "</dd></div>";
  }

  function tagsHtml(tags) {
    if (!tags || !tags.length) return '<p class="subtle">无标签</p>';
    return (
      '<div class="tag-row">' +
      tags
        .map(function (tag) {
          var source = tag.source === "ai" ? "ai" : "human";
          var mark = source === "ai" ? "AI" : "人工";
          return '<span class="tag tag-' + source + '">' + C.escapeHtml(tag.text) + '<span class="tag-source">' + mark + "</span></span>";
        })
        .join("") +
      "</div>"
    );
  }

  function snapshotMeta(server) {
    var map = {
      ok: ["ok", "检测成功"],
      failed: ["danger", "检测失败"],
      manual: ["warn", "手填"],
      none: ["idle", "尚无快照"],
    };
    return map[server.snapshot_status] || map.none;
  }

  function copyBlock(value, label) {
    if (!value) return '<p class="subtle">未填写</p>';
    return (
      '<div class="copy-block"><pre class="config-block">' +
      C.escapeHtml(value) +
      '</pre><button type="button" class="copy-btn" data-copy="' +
      C.escapeHtml(value) +
      '" data-label="' +
      C.escapeHtml(label) +
      '">' +
      C.escapeHtml(label) +
      "</button></div>"
    );
  }

  function choices(name, current, options) {
    return (
      '<div class="choice-row" role="group">' +
      options
        .map(function (option) {
          var pressed = option[0] === current ? "true" : "false";
          return (
            '<button type="button" class="secondary" data-choice="' +
            C.escapeHtml(name) +
            '" data-value="' +
            C.escapeHtml(option[0]) +
            '" aria-pressed="' +
            pressed +
            '">' +
            C.escapeHtml(option[1]) +
            "</button>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function field(label, control, hint) {
    return "<label>" + C.escapeHtml(label) + control + (hint ? '<p class="subtle field-hint">' + C.escapeHtml(hint) + "</p>" : "") + "</label>";
  }

  function input(name, value, extra) {
    return '<input data-field="' + name + '" name="' + name + '" value="' + C.escapeHtml(value) + '" ' + (extra || "") + " />";
  }

  function area(name, value, rows) {
    return '<textarea data-field="' + name + '" name="' + name + '" rows="' + rows + '">' + C.escapeHtml(value) + "</textarea>";
  }

  function noticeHtml() {
    if (state.notice) {
      var text = state.notice;
      var kind = state.noticeKind;
      state.notice = "";
      C.toast(text, kind === "ok" ? "ok" : kind === "warn" ? "warn" : "danger");
    }
    return "";
  }


  function card(server) {
    var meta = snapshotMeta(server);
    var id = C.escapeHtml(server.id);
    var refreshing = state.refreshing.has(server.id);
    return C.record({
      id: server.id,
      className: "mcp-project-card",
      icon: "plug",
      title: server.title,
      extra: '<div>' + pill(meta[0], meta[1]) + "</div>",
      actions:
        C.refreshButton('data-action="refresh" data-id="' + id + '"', "刷新快照", refreshing) +
        '<button type="button" class="secondary" data-copy="' + C.escapeHtml(server.endpoint_url || "") +
        '" data-label="复制地址"' + (server.endpoint_url ? "" : " disabled") + '>复制地址</button>',
      manage: "mcp:" + server.id,
    });
  }

  // ---- 管理弹窗（点卡片信息区打开） ----

  function openManage(key, entry) {
    if (!key) return;
    var sep = key.indexOf(":");
    var kind = key.slice(0, sep);
    var id = key.slice(sep + 1);
    if (kind === "mcp") {
      var server = state.servers.find(function (item) {
        return item.id === id;
      });
      if (server) openServerManage(server, entry);
    } else if (kind === "skills" || kind === "api") {
      var item = findLocalItem(kind, id);
      if (item) openLocalManage(kind, item);
    }
  }

  function openServerManage(server, entry) {
    var id = C.escapeHtml(server.id);
    var meta = snapshotMeta(server);
    var tools = server.snapshot && server.snapshot.tools ? server.snapshot.tools : [];
    var toolList = tools.length
      ? '<ul class="tool-list">' +
        tools
          .map(function (tool) {
            return (
              "<li><p class=\"mono tool-name\">" +
              C.escapeHtml(tool.name) +
              "</p>" +
              (tool.description ? "<p>" + C.escapeHtml(tool.description) + "</p>" : "") +
              "</li>"
            );
          })
          .join("") +
        "</ul>" +
        copyBlock(JSON.stringify(server.snapshot, null, 2), "复制快照")
      : C.emptyState("还没有工具快照", "http 与 sse 点卡片上的刷新图标检测，stdio 请手动填写");
    var audits = state.audit.filter(function (item) {
      return item.server_id === server.id;
    });
    var auditHtml = audits.length
      ? '<ul class="feed">' +
        audits
          .map(function (item) {
            var when = C.feedStamp(item.created_at) || "未知时间";
            var who = item.agent_name || "未知 Agent";
            return "<li><time>" + when + "</time><span>" + C.escapeHtml(who) + " 取过配置</span></li>";
          })
          .join("") +
        "</ul>"
      : C.emptyState("还没有获取记录", "");
    var scroller = document.getElementById("page");
    var scrollY = scroller ? scroller.scrollTop : 0;
    var ctrl = C.openManageDialog({
      size: "lg",
      hideHead: true,
      title: server.title,
      onClose: function () {
        if (document.querySelector("dialog[open]")) {
          document.body.classList.add("modal-open");
          return;
        }
        var currentEntry = serverEntry(server.id) || entry;
        if (currentEntry) currentEntry.focus({ preventScroll: true });
        if (scroller) scroller.scrollTop = scrollY;
      },
      bodyHtml:
        C.manageInfoHead({
          icon: "plug",
          title: server.title,
          sub: server.name,
        }) +
        '<div class="manage-info-card"><dl class="kv">' +
        kv("端点",
          server.endpoint_url
            ? '<span class="mono copy-text" tabindex="0" role="button" data-endpoint-copy title="点击复制" data-copy="' +
              C.escapeHtml(server.endpoint_url) + '">' + C.escapeHtml(C.endpointDisplayText(server.endpoint_url)) + "</span>"
            : "未填写"
        ) +
        kv("状态", pill(server.status === "active" ? "ok" : "idle", server.status === "active" ? "已启用" : "已停用")) +
        "</dl></div>" +
        '<div class="page-tabs manage-tabs" role="tablist" aria-label="MCP 管理">' +
        '<button type="button" class="page-tab" role="tab" data-mtab="overview" aria-selected="true">概览</button>' +
        '<button type="button" class="page-tab" role="tab" data-mtab="snapshot" aria-selected="false">快照</button>' +
        '<button type="button" class="page-tab" role="tab" data-mtab="settings" aria-selected="false">设置</button>' +
        "</div>" +
        '<div class="stack-tight" data-mpanel="overview">' +
        '<dl class="kv">' +
        kv("传输", C.escapeHtml(server.transport)) +
        kv("鉴权", C.escapeHtml(server.auth_type)) +
        kv("快照状态", pill(meta[0], meta[1])) +
        snapshotTimeHtml(server) +
        (server.snapshot_error ? kv("检测失败原因", C.escapeHtml(server.snapshot_error)) : "") +
        "</dl>" +
        "<h3>标签</h3>" + tagsHtml(server.tags) +
        "<h3>简介</h3>" +
        (server.summary
          ? "<p>" + C.escapeHtml(server.summary) + ' <span class="subtle">' + (server.summary_source === "human" ? "人工" : "AI") + "</span></p>"
          : '<p class="subtle">还没有简介</p>') +
        "<h3>最近获取</h3>" + auditHtml +
        "</div>" +
        '<div class="stack-tight" data-mpanel="snapshot" hidden>' +
        '<dl class="kv">' + kv("工具数量", String(tools.length) + " 个") + "</dl>" +
        toolList +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-action="snapshot" data-id="' + id + '">手填快照</button>' +
        "</div></div>" +
        '<div class="stack-tight" data-mpanel="settings" hidden>' +
        field("分组", C.groupSelect("mcp_group", groupsFor("mcp"), server.group_id || "")) +
        advancedFields(
          "<h3>配置</h3>" + copyBlock(server.config_json, "复制配置") +
          "<h3>启动配置</h3>" + copyBlock(server.launch_config_json, "复制启动配置")
        ) +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-action="edit" data-id="' + id + '">编辑条目</button>' +
        '<button type="button" class="danger" data-confirm-delete data-action="delete" data-id="' + id + '">删除条目</button>' +
        "</div></div>",
    });
    ctrl.dialog.classList.add("mcp-project-dialog");
    wireDialog(ctrl);
    C.wireManageTabs(ctrl);
    ctrl.dialog.addEventListener("change", function (event) {
      var select = event.target.closest('[data-field="mcp_group"]');
      if (select) moveServerGroup(server, select.value || null, select);
    });
  }

  function snapshotTimeHtml(server) {
    var label = "快照时间";
    if (server.snapshot_status === "manual") label = "手填时间";
    if (server.snapshot_status === "ok" || server.snapshot_status === "failed") label = "最近检测";
    return kv(label, C.formatMinute(server.snapshot_at) || "尚无");
  }

  function serverEntry(id) {
    var card = document.getElementById(id);
    return card && card.querySelector(".record-info[data-manage]");
  }

  // Fields only: the dialog supplies the <form>, title and actions.
  // 添加只填备注名（可中文）+ 端点 + 传输/鉴权/分组，名称与 id 由系统
  // 生成；JSON 等低频项折进「高级」。
  function formFieldsHtml() {
    var draft = state.draft;
    var current = state.mode === "edit" ? selected() : null;
    var aiHint = current && current.summary_source === "ai" && current.summary ? "当前 AI 简介：" + current.summary : "留空时由 AI 补一句";
    var basics =
      field("备注名", input("title", draft.title, 'maxlength="120" autocomplete="off"')) +
      field("端点", input("endpoint_url", draft.endpoint_url, 'spellcheck="false" autocomplete="off"'), "http 与 sse 填 URL，stdio 填启动命令") +
      field("传输", choices("transport", draft.transport, [["http", "http"], ["sse", "sse"], ["stdio", "stdio"]])) +
      field("鉴权", choices("auth_type", draft.auth_type, [["none", "无"], ["bearer", "Bearer"], ["oauth", "OAuth"]])) +
      field("分组", C.groupSelect("group_id", groupsFor("mcp"), draft.group_id));
    if (state.mode !== "edit") {
      return basics + advancedFields(
        field("配置 JSON", area("config_json", draft.config_json, 5), "密钥写成 {{vault://路径}} 占位，不要粘贴真实令牌")
      );
    }
    return basics +
      field("状态", choices("status", draft.status, [["active", "已启用"], ["disabled", "已停用"]])) +
      advancedFields(
        field("名称", input("name", draft.name, 'maxlength="64" spellcheck="false" autocomplete="off"'), "系统生成，一般不用改") +
        field("说明", area("description", draft.description, 3)) +
        field("启动配置 JSON", area("launch_config_json", draft.launch_config_json, 4)) +
        field("配置 JSON", area("config_json", draft.config_json, 5), "密钥写成 {{vault://路径}} 占位，不要粘贴真实令牌") +
        field("标签", input("tags", draft.tags, 'placeholder="邮件, inbox"'), "逗号分隔") +
        field("分类", input("category", draft.category, 'maxlength="40"')) +
        field("简介", input("summary", draft.summary, 'maxlength="200"'), aiHint) +
        field("存活秒数", input("ttl_seconds", draft.ttl_seconds, 'inputmode="numeric"'))
      );
  }

  var TAB_PATHS = { mcp: "/mcp-skills", skills: "/mcp-skills/skills", api: "/mcp-skills/api" };
  var activeTab = location.pathname === "/mcp-skills/skills" || location.hash === "#skills" ? "skills"
    : location.pathname === "/mcp-skills/api" || location.hash === "#api" ? "api" : "mcp";
  if (location.hash === "#skills" || location.hash === "#api" || location.hash === "#mcp") {
    history.replaceState(null, "", TAB_PATHS[activeTab]);
  }

  // ---- 三个页签共用的列表骨架 ----
  // 操作区（C.addBar）、分组分区（C.groupedSections）、卡片（C.record）与
  // 分组 section 头操作在三个页签里是同一套渲染；差异只在 data-action 前缀
  // 与卡片内容。三个页签的分组都走后端 scope=mcp 分组池

  // 分组头不再放按钮：每个页签管理自己的分组池（scope 与页签同名），
  // 排序/改名/删除/新建统一走页头「分组管理」按钮打开的
  // C.openGroupManager 面板；成员数用服务端计数。
  function tabGroupCounts() {
    var counts = {};
    groupsFor(activeTab).forEach(function (g) {
      counts[g.id] = g.member_count || 0;
    });
    return counts;
  }

  function openBackendGroupManager(btn) {
    var scope = activeTab;
    C.openGroupManager({
      anchor: btn,
      groups: groupsFor(scope),
      counts: tabGroupCounts(),
      onCreate: function () { openGroupDialog(scope); },
      onRename: function (group) { openRenameGroupDialog(scope, group); },
      onDelete: function (group, slot) {
        C.askConfirm({
          anchor: slot,
          title: "删除分组",
          text: "「" + group.name + "」组内条目会回到未分组，不会被删除",
          confirmLabel: "删除分组",
          danger: true,
        }).then(function (yes) {
          if (yes) deleteGroupFlow(scope, group);
        });
      },
      onReorder: function (ids) {
        C.api("POST", "/api/groups/reorder", { scope: scope, ids: ids })
          .then(function () { return refreshGroups(scope); })
          .then(render)
          .catch(function () { refreshGroups(scope).then(render); });
      },
      onSettled: function () {
        return { groups: groupsFor(scope), counts: tabGroupCounts() };
      },
    });
  }

  function groupedHtml(scope, groups, items, renderItem, emptyText) {
    var list = items || [];
    var groupList = groups || [];
    // 登记表完全为空时不再画「暂无内容」。API 页签下面还有 CloudMail 分组，
    // 有连接时那一行空状态会叠在真内容上面；整页真的空，由 CloudMail 分区自己说。
    if (scope === "api" && !list.length && !groupList.length) return "";
    return C.groupedSections({
      cardGrid: true,
      groups: groupList,
      items: list,
      groupOf: function (item) {
        return item.group_id || null;
      },
      renderItem: renderItem,
      bareUngrouped: true,
      emptyGroupText: "添加时选择这个分组即可归入",
      emptyTitle: "暂无内容",
      emptyText: emptyText,
    });
  }

  function brokenRefsFor(item) {
    var status = state.autoSkill.status;
    if (!status || !status.broken_refs) return [];
    var hit = status.broken_refs.find(function (entry) { return entry.skill_id === item.id; });
    return hit ? hit.invalid_tools || [] : [];
  }

  function openLocalManage(scope, item) {
    var id = C.escapeHtml(item.id);
    var facts;
    var extraHtml = "";
    var actionsHtml;
    if (scope === "skills") {
      var isAuto = item.source === "auto";
      facts =
        kv("备注", C.escapeHtml(item.description || "无")) +
        (item.trigger ? kv("触发条件", C.escapeHtml(item.trigger)) : "") +
        (isAuto ? kv("来源", '<span class="badge">自动生成</span>') : "") +
        (item.version ? kv("版本", C.escapeHtml(item.version)) : "");
      var broken = brokenRefsFor(item);
      if (broken.length) {
        extraHtml += '<p class="callout danger" role="alert">正文引用了不存在的工具：' +
          broken.map(function (name) { return C.escapeHtml(name); }).join("、") + "，请改掉或删除这条引用</p>";
      }
      if (isAuto) {
        extraHtml +=
          '<p class="subtle">自动层由面板按最新工具与权限生成，手改会在下次生成时被覆盖；办事规矩在规则层编辑</p>' +
          '<pre class="file-preview-text">' + C.escapeHtml(item.content || "") + "</pre>";
      }
      actionsHtml =
        (isAuto
          ? '<button type="button" class="secondary" data-action="auto-copy-skill" data-id="' + id + '">复制全文</button>' +
            '<button type="button" class="secondary" data-action="auto-download-skill" data-id="' + id + '">下载 SKILL.md</button>' +
            '<button type="button" class="secondary" data-action="auto-generate" data-scope="all">重新生成</button>'
          : '<button type="button" class="secondary" data-action="local-edit" data-scope="' + scope + '" data-id="' + id + '">编辑</button>') +
        '<button type="button" class="danger" data-confirm-delete data-delete-label="删除技能" data-action="local-delete" data-scope="' + scope + '" data-id="' + id + '">删除</button>';
    } else {
      facts =
        kv("端点", C.escapeHtml(item.base)) +
        kv("鉴权", C.escapeHtml(item.auth)) +
        kv("说明", C.escapeHtml(item.note || "无"));
    }
    var ctrl = C.openManageDialog({
      hideHead: true,
      title: item.name,
      bodyHtml:
        C.manageInfoHead({
          icon: scope === "skills" ? "puzzle" : "gateway",
          title: item.name,
          sub: scope === "skills" ? "技能" : (item.auth || "") + " · API",
        }) +
        "<dl class=\"kv\">" + facts + "</dl>" +
        extraHtml +
        "<div class=\"manage-actions\">" +
        (actionsHtml ||
          "<button type=\"button\" class=\"secondary\" data-action=\"local-edit\" data-scope=\"" + scope + "\" data-id=\"" + id + "\">编辑</button>" +
          "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-label=\"删除 API\" data-action=\"local-delete\" data-scope=\"" + scope + "\" data-id=\"" + id + "\">删除</button>") +
        "</div>"
    });
    wireDialog(ctrl);
  }

  function skillsCard(item) {
    var facts = [];
    if (item.description) facts.push(["备注", C.escapeHtml(item.description)]);
    if (item.trigger) facts.push(["触发条件", C.escapeHtml(item.trigger)]);
    var broken = brokenRefsFor(item);
    if (broken.length) facts.push(["失效引用", '<span class="badge">' + broken.length + " 个工具不存在</span>"]);
    return C.record({
      id: item.id,
      icon: "puzzle",
      title: item.name,
      pill: item.source === "auto" ? "自动生成" : "",
      status: item.status,
      facts: facts,
      actions:
        "<button type=\"button\" class=\"secondary\" data-copy=\"" + C.escapeHtml(item.content || "") + "\" data-label=\"复制正文\">复制正文</button>",
      manage: "skills:" + item.id,
    });
  }

  function autoScopeBadge(item) {
    if (!item || !item.exists) return '<span class="badge">未生成</span>';
    if (item.stale) return '<span class="badge">已过期</span>';
    return '<span class="badge">最新</span>';
  }

  function autoScopeLine(item) {
    if (!item) return "";
    if (!item.exists) return "还没有生成，点「生成对接 Skill」后外部 AI 接入即知办事流程";
    var parts = [];
    if (item.generated_at) parts.push("上次生成 " + C.formatMinute(item.generated_at));
    parts.push("含 " + (item.tool_count || 0) + " 个工具");
    if (item.version) parts.push("版本 " + item.version);
    if (item.stale && item.stale_reason) parts.push("过期原因：" + item.stale_reason);
    return parts.join(" · ");
  }

  function autoSkillHtml() {
    var auto = state.autoSkill;
    var head =
      '<div class="record-head"><h3 class="record-name">对接 Skill</h3>' +
      (auto.status ? autoScopeBadge(auto.status.global) : "") +
      "</div>";
    var body;
    if (auto.loading) {
      body = '<p class="subtle">正在读取对接 Skill 状态</p>';
    } else if (auto.error || !auto.status) {
      body = '<p class="callout danger" role="alert">' + C.escapeHtml(auto.error || "暂时无法读取对接 Skill 状态") + "</p>";
    } else {
      var status = auto.status;
      var summary = status.summary || {};
      var line = autoScopeLine(status.global);
      if (summary.generated_count) {
        line += " · 共 " + summary.generated_count + " 份（全局 + 各 Agent）";
        if (summary.stale_count) line += "，其中 " + summary.stale_count + " 份已过期";
      }
      body = '<p class="subtle">' + C.escapeHtml(line) + "</p>";
      var broken = status.broken_refs || [];
      if (broken.length) {
        body += '<p class="callout danger" role="alert">有 ' + broken.length +
          " 条手写 Skill 引用了不存在的工具：" +
          broken.map(function (entry) {
            return C.escapeHtml(entry.skill_name) + "（" + (entry.invalid_tools || []).map(C.escapeHtml).join("、") + "）";
          }).join("；") + "</p>";
      }
      var agents = (status.agents || []).filter(function (item) { return item.agent_status === "active"; });
      if (agents.length) {
        body += '<dl class="kv">' + agents.map(function (item) {
          return kv(
            item.agent_name || item.skill_name,
            autoScopeBadge(item) + " " + C.escapeHtml(autoScopeLine(item)) +
              ' <button type="button" class="secondary" data-action="auto-preview" data-scope="' + C.escapeHtml(item.scope) + '">预览</button>' +
              ' <button type="button" class="secondary" data-action="auto-copy" data-scope="' + C.escapeHtml(item.scope) + '"' + (item.content ? "" : " disabled") + ">复制</button>"
          );
        }).join("") + "</dl>";
      }
    }
    var busy = auto.busy;
    return (
      '<section class="panel" aria-label="对接 Skill">' + head + body +
      '<div class="manage-actions">' +
      '<button type="button" data-action="auto-generate" data-scope="all"' + (busy ? ' disabled aria-busy="true"' : "") + ">" +
      (busy ? "正在生成" : "生成对接 Skill") + "</button>" +
      '<button type="button" class="secondary" data-action="auto-preview" data-scope="global">预览全局版</button>' +
      '<button type="button" class="secondary" data-action="auto-rules">编辑规则层</button>' +
      "</div></section>"
    );
  }

  function autoScopeItem(scope) {
    var status = state.autoSkill.status;
    if (!status) return null;
    if (scope === "global") return status.global;
    return (status.agents || []).find(function (item) { return item.scope === scope; }) || null;
  }

  function downloadSkill(name, content) {
    var blob = new Blob([content || ""], { type: "text/markdown;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var link = document.createElement("a");
    link.href = url;
    link.download = (name || "SKILL") + ".md";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function openAutoPreview(scope) {
    var item = autoScopeItem(scope);
    if (!item) { C.toast("还没有读到对接 Skill 状态，请稍后再试", "danger"); return; }
    if (!item.exists || !item.content) {
      C.toast("这份对接 Skill 还没有生成，先点「生成对接 Skill」", "danger");
      return;
    }
    var ctrl = C.openManageDialog({
      size: "lg",
      hideHead: true,
      title: item.skill_name,
      bodyHtml:
        C.manageInfoHead({
          icon: "puzzle",
          title: item.skill_name,
          sub: item.agent_name ? "Agent「" + item.agent_name + "」专属版" : "全局版",
        }) +
        '<dl class="kv">' +
        kv("状态", autoScopeBadge(item) + (item.stale_reason ? " " + C.escapeHtml(item.stale_reason) : "")) +
        kv("生成时间", C.escapeHtml(item.generated_at ? C.formatMinute(item.generated_at) : "未生成")) +
        kv("工具数量", String(item.tool_count || 0) + " 个") +
        (item.version ? kv("版本", C.escapeHtml(item.version)) : "") +
        "</dl>" +
        '<p class="subtle">自动层由面板生成，手改无效；办事规矩在规则层编辑，保存后自动重新生成</p>' +
        '<pre class="file-preview-text">' + C.escapeHtml(item.content) + "</pre>" +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-action="auto-copy" data-scope="' + C.escapeHtml(scope) + '">复制全文</button>' +
        '<button type="button" class="secondary" data-action="auto-download" data-scope="' + C.escapeHtml(scope) + '">下载 SKILL.md</button>' +
        '<button type="button" data-action="auto-generate" data-scope="' + C.escapeHtml(scope) + '">重新生成</button>' +
        "</div>",
    });
    wireDialog(ctrl);
  }

  function openAutoRules() {
    var status = state.autoSkill.status;
    var rules = status && status.rules ? status.rules : { content: "", default_content: "" };
    var ctrl = C.openFormDialog({
      title: "编辑规则层",
      size: "md",
      bodyHtml:
        '<p class="subtle">规则层是生成内容里唯一手写的部分，保存后自动拼进全部对接 Skill 并重新生成</p>' +
        field("办事规矩", area("auto_rules", rules.content || "", 8)) +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-action="auto-rules-default">恢复草稿</button>' +
        '<button type="button" class="danger" data-action="auto-rules-clear">清空规则层</button>' +
        "</div>",
      submitLabel: "保存规则层",
      onSubmit: function (dialogCtrl) {
        var input = dialogCtrl.form.querySelector('[data-field="auto_rules"]');
        var content = input ? input.value : "";
        dialogCtrl.setBusy(true);
        C.api("PUT", "/api/auto-skill/rules", { content: content })
          .then(function (result) {
            if (authRedirect(result.status)) return;
            if (!result.data || result.data.ok !== true) {
              dialogCtrl.setBusy(false);
              dialogCtrl.setError((result.data && result.data.error) || "规则层没有保存，请重试");
              return;
            }
            if (result.data.status) {
              state.autoSkill.status = result.data.status;
              state.autoSkill.loading = false;
              state.autoSkill.error = "";
            }
            C.toast(result.data.regenerated ? "已保存规则层并重新生成 " + result.data.regenerated + " 份" : "已保存规则层");
            dialogCtrl.close();
            load();
          })
          .catch(function () {
            dialogCtrl.setBusy(false);
            dialogCtrl.setError("网络异常，请重试");
          });
      },
    });
    ctrl.dialog.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var button = target.closest("[data-action]");
      if (!button) return;
      var action = button.getAttribute("data-action");
      if (action === "auto-rules-default") {
        var input = ctrl.form.querySelector('[data-field="auto_rules"]');
        if (input) input.value = rules.default_content || "";
      } else if (action === "auto-rules-clear") {
        C.askConfirm({
          anchor: button,
          title: "清空规则层",
          text: "清空后生成的对接 Skill 不再带办事规矩，自动层不受影响",
          confirmLabel: "清空规则层",
          danger: true,
        }).then(function (yes) {
          if (!yes) return;
          C.api("DELETE", "/api/auto-skill/rules")
            .then(function (result) {
              if (authRedirect(result.status)) return;
              if (!result.data || result.data.ok !== true) {
                C.toast((result.data && result.data.error) || "没有清空，请重试", "danger");
                return;
              }
              if (result.data.status) state.autoSkill.status = result.data.status;
              C.toast("已清空规则层");
              ctrl.close();
              load();
            })
            .catch(function () { C.toast("网络异常，请重试", "danger"); });
        });
      }
    });
  }

  function generateAutoSkill(scope) {
    if (state.autoSkill.busy) return;
    state.autoSkill.busy = true;
    render();
    C.api("POST", "/api/auto-skill/generate", { scope: scope || "all" })
      .then(function (result) {
        state.autoSkill.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          C.toast((result.data && result.data.error) || "生成对接 Skill 失败，请重试", "danger");
          render();
          return;
        }
        if (result.data.status) {
          state.autoSkill.status = result.data.status;
          state.autoSkill.loading = false;
          state.autoSkill.error = "";
        }
        var count = (result.data.generated || []).length;
        C.toast(count > 1 ? "已生成对接 Skill，共 " + count + " 份" : "已生成对接 Skill");
        C.closeCurrentOverlay();
        load();
      })
      .catch(function () {
        state.autoSkill.busy = false;
        C.toast("网络异常，请重试", "danger");
        render();
      });
  }

  function loadAutoSkill() {
    return C.api("GET", "/api/auto-skill/status")
      .then(function (result) {
        if (result.data && result.data.ok === true) {
          state.autoSkill.status = result.data;
          state.autoSkill.error = "";
        } else {
          state.autoSkill.error = (result.data && result.data.error) || "暂时无法读取对接 Skill 状态";
        }
      })
      .catch(function () {
        state.autoSkill.error = "暂时无法读取对接 Skill 状态";
      })
      .then(function () {
        state.autoSkill.loading = false;
      });
  }

  function skillsHtml() {
    var store = state.local.skills;
    return (
      '<div class="stack">' +
      autoSkillHtml() +
      groupedHtml("skills", groupsFor("skills"), store.items, skillsCard, "点上方「添加 Skill」登记第一个，或生成对接 Skill") +
      C.section("待审核", "", C.emptyState("没有待审核的技能", "")) +
      "</div>"
    );
  }

  function apiCard(item) {
    var channel = "—";
    try { channel = new URL(item.base).hostname || channel; } catch (error) {}
    var enabled = item.status === "active";
    return C.apiConnectionRow({
      id: item.id, name: item.name, platform: "API", channel: channel,
      tone: enabled ? "ok" : "idle", status: enabled ? "已启用" : "未启用",
      menuAttr: "data-api-more",
      manage: "api:" + item.id,
    });
  }

  // CloudMail 是系统功能（API 转 MCP），配置就在 API 页签原位编辑。
  function cloudmailHost() {
    return (
      '<div class="stack" data-cloudmail id="cloudmail">' +
      (window.CloudMailSection ? "" : C.emptyState("CloudMail 接入区没有加载", "请刷新页面重试")) +
      "</div>"
    );
  }

  function paintCloudMail() {
    var host = document.querySelector("[data-cloudmail]");
    if (!host || !window.CloudMailSection) return;
    window.CloudMailSection.render(host);
  }

  function apiHtml() {
    var store = state.local.api;
    return (
      '<div class="stack">' +
      groupedHtml("api", groupsFor("api"), store.items, apiCard, "") +
      cloudmailHost() +
      "</div>"
    );
  }

  window.addEventListener("popstate", function () {
    if (!ownerPage.isConnected || !location.pathname.startsWith("/mcp-skills")) return;
    var next = Object.keys(TAB_PATHS).find(function (key) { return TAB_PATHS[key] === location.pathname; }) || "mcp";
    if (next !== activeTab) activateTab(next, true);
  });
  function activateTab(name, restoring) {
    activeTab = name;
    document.querySelectorAll(".page-tab[data-tab]").forEach(function (btn) {
      btn.setAttribute("aria-selected", btn.getAttribute("data-tab") === name ? "true" : "false");
    });
    document.querySelectorAll("[data-panel]").forEach(function (panel) {
      panel.hidden = panel.getAttribute("data-panel") !== name;
    });
    document.querySelectorAll("[data-head-actions]").forEach(function (el) {
      el.hidden = el.getAttribute("data-head-actions") !== name;
    });
    document.querySelectorAll("[data-head-search]").forEach(function (el) {
      el.hidden = el.getAttribute("data-head-search") !== name;
    });
    if (name === "api") {
      if (window.CloudMailSection) {
        window.CloudMailSection.load().then(paintCloudMail);
      }
      paintCloudMail();
    }
    if (!restoring) history.pushState(null, "", TAB_PATHS[name] || "/mcp-skills");
  }

  function projectListHtml() {
    var query = state.query.trim().toLowerCase();
    var items = state.servers;
    var groups = groupsFor("mcp");
    if (query && items.length) {
      items = items.filter(function (server) {
        return [server.title, server.name].some(function (name) {
          return (name || "").toLowerCase().includes(query);
        });
      });
      if (!items.length) return C.emptyState("没有符合条件的项目", "请调整搜索条件");
      groups = groups.filter(function (group) {
        return items.some(function (server) { return server.group_id === group.id; });
      });
    }
    return groupedHtml("mcp", groups, items, card, "点上方「添加 MCP」登记第一条");
  }

  function render() {
    var body = noticeHtml();
    if (state.loading) body += C.section("服务", "", C.emptyState("正在读取", ""));
    else if (state.loadError) body += C.section("服务", "", '<p class="callout danger" role="alert">' + C.escapeHtml(state.loadError) + "</p>");
    else {
      body += '<div class="stack" data-project-list>' + projectListHtml() + "</div>";
    }
    var searchHtml = !state.loading && !state.loadError && state.servers.length
      ? C.pageSearch({
          extraClass: "mcp-project-search",
          dataAttr: "data-project-search",
          headTab: "mcp",
          hidden: activeTab !== "mcp",
          label: "搜索项目",
          value: state.query,
        })
      : "";
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<button class="page-tab" type="button" role="tab" data-tab="mcp" aria-selected="' +
      (activeTab === "mcp" ? "true" : "false") +
      '">MCP</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="skills" aria-selected="' +
      (activeTab === "skills" ? "true" : "false") +
      '">Skills</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="api" aria-selected="' +
      (activeTab === "api" ? "true" : "false") +
      '">API</button>' +
      "</div>" +
      searchHtml +
      '<div class="page-head-actions" data-head-actions="mcp"' +
      (activeTab === "mcp" ? "" : " hidden") +
      ">" +
      C.addBar({ addLabel: "添加 MCP", addAction: "add", groupAction: "add-group" }) +
      "</div>" +
      '<div class="page-head-actions" data-head-actions="skills"' +
      (activeTab === "skills" ? "" : " hidden") +
      ">" +
      C.addBar({ addLabel: "添加 Skill", addAction: "local-add", groupAction: "add-group" }) +
      "</div>" +
      '<div class="page-head-actions" data-head-actions="api"' +
      (activeTab === "api" ? "" : " hidden") +
      ">" +
      C.addBar({ addLabel: "添加 API", addAction: "local-add", groupAction: "add-group" }) +
      "</div></div>";
    mountPage(
      C.layout(
        repoGateHtml() + head +
          "<div data-panel=\"mcp\"" +
          (activeTab === "mcp" ? "" : " hidden") +
          "><div class=\"stack\">" +
          body +
          "</div></div>" +
          "<div data-panel=\"skills\"" +
          (activeTab === "skills" ? "" : " hidden") +
          ">" +
          skillsHtml() +
          "</div>" +
          "<div data-panel=\"api\"" +
          (activeTab === "api" ? "" : " hidden") +
          ">" +
          apiHtml() +
          "</div>"
      )
    );
    bind();
    if (window.CloudMailSection) {
      window.CloudMailSection.load().then(paintCloudMail);
      paintCloudMail();
    }
  }

  var bound = false;
  watchRepoGate();
  C.api("GET", "/api/repo-storage/status").then(function (result) {
    if (!result.data || !result.data.status) return;
    repoGateStatus = result.data.status; repoGateKnown = true; render(); applyRepoGate();
  }).catch(function () {});
  function bind() {
    var page = ownerPage;
    if (!page || bound) return;
    bound = true;
    page.addEventListener("input", onInput);
    page.addEventListener("click", onClick);
  }

  function onInput(event) {
    var target = event.target;
    if (!(target instanceof HTMLElement)) return;
    // CloudMail 分区的输入自己处理，别混进 MCP 表单草稿
    if (target.closest("[data-cloudmail]")) return;
    if (target.hasAttribute("data-project-search")) {
      state.query = target.value;
      document.querySelector("[data-project-list]").innerHTML = projectListHtml();
      return;
    }
    var key = target.getAttribute("data-field");
    if (!key) return;
    if (key === "snapshotText") state.snapshotText = target.value;
    else if (state.draft) state.draft[key] = target.value;
  }

  function onClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    // CloudMail 分区的按钮与菜单由 mcp-skills-cloudmail.js 自己派发
    if (target.closest("[data-cloudmail]")) return;
    var tab = target.closest(".page-tab[data-tab]");
    if (tab) {
      activateTab(tab.getAttribute("data-tab"));
      return;
    }
    var more = target.closest("[data-api-more]");
    if (more) {
      var item = findLocalItem("api", more.getAttribute("data-api-more"));
      C.openMenu(more, [
        { label: "设置", onSelect: function () { openLocalDialog("api", item); } },
        { label: "复制", onSelect: function () { C.copyText(item.base).then(function () { C.toast("已复制"); }, function () { C.toast("复制失败", "danger"); }); } },
        { label: "删除", danger: true, onSelect: function () { deleteLocalItem("api", item); } },
      ], { down: true });
      return;
    }
    var choice = target.closest("[data-choice]");
    if (choice) {
      var group = choice.getAttribute("data-choice");
      var value = choice.getAttribute("data-value") || "";
      if (group && state.draft) state.draft[group] = value;
      var row = choice.parentElement;
      if (row) {
        row.querySelectorAll("[data-choice]").forEach(function (peer) {
          peer.setAttribute("aria-pressed", peer === choice ? "true" : "false");
        });
      }
      return;
    }
    var zone = target.closest("[data-manage]");
    var projectCard = target.closest(".mcp-project-card");
    if (!zone && projectCard) zone = serverEntry(projectCard.id);
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      openManage(zone.getAttribute("data-manage"), zone);
      return;
    }
    var button = target.closest("[data-action]");
    if (!button || state.busy) return;
    var action = button.getAttribute("data-action");
    var id = button.getAttribute("data-id") || state.selectedId;
    if (action === "add") openCreateDialog();
    else if (action === "edit") openEditDialog(id);
    else if (action === "snapshot") openSnapshotDialog(id);
    else if (action === "refresh") refresh(id);
    else if (action === "delete") removeServer(id, button);
    else if (action === "add-group") openBackendGroupManager(button);
    else if (action === "local-add") openLocalDialog(activeTab, null);
    else if (action === "local-add-group") openLocalGroupDialog(activeTab, null);
    else if (action === "local-edit") {
      var editScope = button.getAttribute("data-scope") || "";
      var editItem = findLocalItem(editScope, id);
      if (editItem) openLocalDialog(editScope, editItem);
    } else if (action === "local-delete") {
      var delScope2 = button.getAttribute("data-scope") || "";
      var delItem = findLocalItem(delScope2, id);
      if (delItem) deleteLocalItem(delScope2, delItem);
    }
    else if (action === "auto-generate") generateAutoSkill(button.getAttribute("data-scope") || "all");
    else if (action === "auto-preview") openAutoPreview(button.getAttribute("data-scope") || "global");
    else if (action === "auto-rules") openAutoRules();
    else if (action === "auto-copy") {
      var copyItem = autoScopeItem(button.getAttribute("data-scope") || "global");
      if (copyItem && copyItem.content) {
        C.copyText(copyItem.content).then(function () { C.toast("已复制对接 Skill 全文"); }, function () { C.toast("复制失败", "danger"); });
      } else C.toast("这份对接 Skill 还没有生成", "danger");
    }
    else if (action === "auto-download") {
      var dlItem = autoScopeItem(button.getAttribute("data-scope") || "global");
      if (dlItem && dlItem.content) downloadSkill(dlItem.skill_name, dlItem.content);
      else C.toast("这份对接 Skill 还没有生成", "danger");
    }
    else if (action === "auto-copy-skill") {
      var skillItem = findLocalItem("skills", id);
      if (skillItem) C.copyText(skillItem.content || "").then(function () { C.toast("已复制全文"); }, function () { C.toast("复制失败", "danger"); });
    }
    else if (action === "auto-download-skill") {
      var skillDl = findLocalItem("skills", id);
      if (skillDl) downloadSkill(skillDl.name, skillDl.content || "");
    }
  }

  // The dialog lives outside #page, so the page-level delegation never
  // sees its events; wire the same handlers onto the dialog element so
  // data-field inputs and data-choice groups keep updating state.draft.
  function wireDialog(ctrl) {
    ctrl.dialog.addEventListener("input", onInput);
    ctrl.dialog.addEventListener("change", onInput);
    ctrl.dialog.addEventListener("click", onClick);
  }

  function openServerDialog() {
    var creating = state.mode !== "edit";
    var ctrl = C.openFormDialog({
      title: creating ? "添加 MCP" : "编辑 MCP",
      bodyHtml: formFieldsHtml(),
      submitLabel: creating ? "添加" : "保存",
      size: creating ? "md" : "lg",
      onSubmit: function (c) {
        saveServer(c);
      },
    });
    wireDialog(ctrl);
  }

  function openCreateDialog() {
    if (state.busy) return;
    state.mode = "create";
    state.draft = emptyDraft();
    openServerDialog();
  }

  function openEditDialog(id) {
    var server = state.servers.find(function (item) {
      return item.id === id;
    });
    if (!server || state.busy) return;
    state.selectedId = id;
    state.mode = "edit";
    state.draft = draftFrom(server);
    state.snapshotText = server.snapshot ? JSON.stringify(server.snapshot, null, 2) : "";
    C.closeCurrentOverlay();
    openServerDialog();
  }

  function openSnapshotDialog(id) {
    var server = state.servers.find(function (item) {
      return item.id === id;
    });
    if (!server || state.busy) return;
    state.selectedId = id;
    state.snapshotText = server.snapshot ? JSON.stringify(server.snapshot, null, 2) : "";
    C.closeCurrentOverlay();
    var ctrl = C.openFormDialog({
      title: "手填快照",
      bodyHtml:
        '<p class="subtle field-hint">stdio 不能自动检测</p>' +
        '<textarea data-field="snapshotText" rows="8">' +
        C.escapeHtml(state.snapshotText) +
        "</textarea>",
      submitLabel: "保存手填快照",
      size: "md",
      onSubmit: function (c) {
        saveSnapshot(c);
      },
    });
    wireDialog(ctrl);
  }

  function replaceServer(server) {
    var found = false;
    state.servers = state.servers.map(function (item) {
      if (item.id !== server.id) return item;
      found = true;
      return server;
    });
    if (!found) state.servers.unshift(server);
    state.selectedId = server.id;
    state.mode = "edit";
    state.draft = draftFrom(server);
    if (server.snapshot) state.snapshotText = JSON.stringify(server.snapshot, null, 2);
  }


  function authRedirect(status) {
    if (status !== 401) return false;
    location.assign("/login?next=" + encodeURIComponent(location.pathname + location.search + location.hash));
    return true;
  }

  function showResult(result, okText) {
    if (authRedirect(result.status)) return false;
    if (result.data && result.data.server) replaceServer(result.data.server);
    if (result.data && result.data.probe_error) {
      state.notice = okText + "。" + result.data.probe_error;
      state.noticeKind = "warn";
    } else if (result.data && result.data.ok === true) {
      state.notice = okText;
      state.noticeKind = "ok";
    } else {
      state.notice = (result.data && result.data.error) || "没有保存成功，请重试";
      state.noticeKind = "danger";
    }
    return !!(result.data && result.data.ok === true);
  }

  function payload() {
    var draft = state.draft;
    return {
      name: draft.name.trim(),
      title: draft.title.trim(),
      description: draft.description.trim(),
      endpoint_url: draft.endpoint_url.trim(),
      transport: draft.transport,
      launch_config_json: draft.launch_config_json,
      auth_type: draft.auth_type,
      config_json: draft.config_json,
      tags: draft.tags,
      category: draft.category.trim(),
      group_id: draft.group_id || null,
      summary: draft.summary.trim(),
      status: draft.status,
      ttl_seconds: draft.ttl_seconds.trim(),
    };
  }

  // Failures stay inside the dialog (state.notice is borrowed as the
  // message, then cleared so the page does not repeat it); success closes
  // the dialog and lets the page show the notice as before.
  function dialogFailure(ctrl) {
    ctrl.setBusy(false);
    ctrl.setError(state.notice || "没有保存成功，请重试");
    state.notice = "";
  }

  function saveServer(ctrl) {
    if (state.busy) return;
    state.busy = true;
    ctrl.setBusy(true);
    var creating = state.mode !== "edit" || !state.selectedId;
    var url = creating ? "/api/mcp-servers" : "/api/mcp-servers/" + encodeURIComponent(state.selectedId);
    var body = payload();
    if (!body.title) { ctrl.setBusy(false); state.busy = false; ctrl.setError("请填写备注名"); return; }
    // 名称与 id 由系统按备注名生成，添加时不传 name
    if (creating) body.name = "";
    C.api(creating ? "POST" : "PUT", url, body)
      .then(function (result) {
        state.busy = false;
        var ok = showResult(result, creating ? "已添加" : "已保存");
        if (!ok) {
          dialogFailure(ctrl);
          return;
        }
        ctrl.close();
        render();
        if (state.selectedId && history.replaceState) history.replaceState(null, "", "#" + encodeURIComponent(state.selectedId));
      })
      .catch(function () {
        state.busy = false;
        ctrl.setBusy(false);
        ctrl.setError("网络异常，请重试");
      });
  }

  function saveSnapshot(ctrl) {
    var server = selected();
    if (!server || state.busy) return;
    state.busy = true;
    ctrl.setBusy(true);
    C.api("PUT", "/api/mcp-servers/" + encodeURIComponent(server.id), { snapshot_json: state.snapshotText })
      .then(function (result) {
        state.busy = false;
        var ok = showResult(result, "已保存手填快照");
        if (!ok) {
          dialogFailure(ctrl);
          return;
        }
        ctrl.close();
        render();
      })
      .catch(function () {
        state.busy = false;
        ctrl.setBusy(false);
        ctrl.setError("网络异常，请重试");
      });
  }

  function refresh(id) {
    if (state.refreshing.has(id)) return;
    state.refreshing.add(id);
    var entry = document.getElementById(id);
    var button = entry.querySelector('[data-action="refresh"]');
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    C.api("POST", "/api/mcp-servers/" + encodeURIComponent(id) + "/refresh-snapshot")
      .then(function (result) {
        if (authRedirect(result.status)) return;
        var data = result.data;
        var updated = data.server;
        // 探活失败时接口也会返回新检测结果，并保留已有工具快照。
        if (updated && updated.id === id) {
          state.servers = state.servers.map(function (server) {
            return server.id === id && updated.version >= server.version ? updated : server;
          });
        }
        C.toast(data.ok ? "已刷新工具快照" : data.error || "刷新失败，请重试", data.ok ? "ok" : "danger");
      })
      .catch(function () {
        C.toast("网络异常，请重试", "danger");
      })
      .finally(function () {
        state.refreshing.delete(id);
        var node = document.getElementById(id);
        var server = state.servers.find(function (item) { return item.id === id; });
        if (!node || !server) return;
        var currentButton = node.querySelector('[data-action="refresh"]');
        currentButton.disabled = false;
        currentButton.removeAttribute("aria-busy");
        var meta = snapshotMeta(server);
        node.querySelector(".record-info .status-indicator").outerHTML = pill(meta[0], meta[1]);
      });
  }

  // 添加后改分组：设置面板里直接选，保存即生效（全量 PUT 沿用现值）
  function moveServerGroup(server, groupId, select) {
    if (state.busy) return;
    state.busy = true;
    if (select) select.disabled = true;
    var keepDraft = state.draft;
    var keepMode = state.mode;
    state.draft = draftFrom(server);
    state.draft.group_id = groupId || "";
    var body = payload();
    state.draft = keepDraft;
    state.mode = keepMode;
    C.api("PUT", "/api/mcp-servers/" + encodeURIComponent(server.id), body)
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          if (select) { select.disabled = false; select.value = server.group_id || ""; }
          C.toast((result.data && result.data.error) || "没有改成分组，请重试", "danger");
          return;
        }
        if (result.data.server) replaceServer(result.data.server);
        else server.group_id = groupId;
        C.toast("已改分组");
        C.closeCurrentOverlay();
        render();
      })
      .catch(function () {
        state.busy = false;
        if (select) { select.disabled = false; select.value = server.group_id || ""; }
        C.toast("网络异常，请重试", "danger");
      });
  }

  function removeServer(id, srcEl) {
    var server = state.servers.find(function (item) {
      return item.id === id;
    });
    if (!server || state.busy) return;
    var dlg = srcEl && srcEl.closest ? srcEl.closest("[data-manage-dialog]") : null;
    
      state.busy = true;
      C.api("DELETE", "/api/mcp-servers/" + encodeURIComponent(id))
        .then(function (result) {
          state.busy = false;
          if (authRedirect(result.status)) return;
          if (!result.data || result.data.ok !== true) {
            state.notice = (result.data && result.data.error) || "没有删除，请重试";
            state.noticeKind = "danger";
            render();
            return;
          }
          state.servers = state.servers.filter(function (item) {
            return item.id !== id;
          });
          state.notice = "已删除";
          state.noticeKind = "ok";
          C.closeCurrentOverlay();
          if (state.selectedId === id) {
            state.selectedId = "";
            state.mode = "create";
            state.draft = emptyDraft();
            state.snapshotText = "";
          }
          render();
        })
        .catch(function () {
          state.busy = false;
          state.notice = "网络异常，请重试";
          state.noticeKind = "danger";
          render();
        });
    
  }

  // ---- 分组（每页签独立 scope：mcp / skills / api） ----

  function refreshGroups(scope) {
    return C.api("GET", "/api/groups?scope=" + scope)
      .then(function (result) {
        if (result.data && result.data.ok === true) state.groupsByScope[scope] = result.data.groups || [];
      })
      .catch(function () {});
  }

  function groupNameField(value) {
    return (
      "<label>分组名" +
      '<input data-field="groupName" name="groupName" maxlength="64" autocomplete="off" value="' +
      C.escapeHtml(value || "") +
      '" /></label>'
    );
  }

  function readGroupName(ctrl) {
    var input = ctrl.form.querySelector('[data-field="groupName"]');
    return input ? input.value.trim() : "";
  }

  function openGroupDialog(scope) {
    if (state.busy) return;
    C.openFormDialog({
      title: "添加分组",
      bodyHtml: groupNameField(""),
      submitLabel: "添加分组",
      onSubmit: function (ctrl) {
        var name = readGroupName(ctrl);
        if (!name) {
          ctrl.setError("请填写分组名");
          return;
        }
        state.busy = true;
        ctrl.setBusy(true);
        C.api("POST", "/api/groups", { scope: scope, name: name })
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
            refreshGroups(scope).then(render);
          })
          .catch(function () {
            state.busy = false;
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function openRenameGroupDialog(scope, group) {
    if (state.busy) return;
    C.openFormDialog({
      title: "分组改名",
      bodyHtml: groupNameField(group.name),
      submitLabel: "保存",
      onSubmit: function (ctrl) {
        var name = readGroupName(ctrl);
        if (!name) {
          ctrl.setError("请填写分组名");
          return;
        }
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
            refreshGroups(scope).then(render);
          })
          .catch(function () {
            state.busy = false;
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function deleteGroupFlow(scope, group) {
    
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
          state.groupsByScope[scope] = groupsFor(scope).filter(function (item) {
            return item.id !== group.id;
          });
          if (scope === "mcp") {
            state.servers = state.servers.map(function (server) {
              if (server.group_id !== group.id) return server;
              var copy = Object.assign({}, server);
              copy.group_id = null;
              return copy;
            });
          }
          [scope].forEach(function (localScope) {
            var store = state.local[localScope];
            if (!store) return;
            store.items = store.items.map(function (entry) {
              if (entry.group_id !== group.id) return entry;
              var copy = Object.assign({}, entry);
              copy.group_id = null;
              return copy;
            });
          });
          if (state.draft && state.draft.group_id === group.id) state.draft.group_id = "";
          state.notice = "已删除分组";
          state.noticeKind = "ok";
          render();
        })
        .catch(function () {
          state.busy = false;
          state.notice = "网络异常，请重试";
          state.noticeKind = "danger";
          render();
        });
    
  }

  // ---- MCP 卡片动作（展开区按钮直达，逻辑与原菜单一致） ----

  // ---- Skills / API 页签（条目走 /api/extras/*，分组各页签独立） ----

  function localStore(scope) {
    return state.local[scope] || null;
  }

  function findLocalItem(scope, id) {
    var store = localStore(scope);
    if (!store) return null;
    return store.items.find(function (item) {
      return item.id === id;
    });
  }

  
  function authOptions(current, withCloudMail) {
    var options = ["无", "Bearer 令牌", "Bearer API Key", "API Key", "Admin Token", "OAuth"];
    if (withCloudMail) options.push("CloudMail");
    return options
      .map(function (option) {
        return (
          '<option value="' +
          C.escapeHtml(option) +
          '"' +
          (option === current ? " selected" : "") +
          ">" +
          C.escapeHtml(option) +
          "</option>"
        );
      })
      .join("");
  }

  function mapSkillRow(row) {
    return {
      id: row.id,
      name: row.name,
      status: row.status || "enabled",
      group_id: row.group_id || null,
      description: row.description || "",
      content: row.content || "",
      source: row.source || "",
      trigger: row.trigger || "",
      version: row.version || "",
    };
  }

  function mapApiRow(row) {
    return {
      id: row.id,
      name: row.name,
      base: row.base_url || "",
      auth: row.auth_note || "",
      createdAt: row.created_at,
      note: row.note || "",
      status: row.status || "active",
      group_id: row.group_id || null,
    };
  }

  function openLocalDialog(scope, item) {
    var store = localStore(scope);
    if (!store) return;
    var editing = !!item;
    var bodyHtml;
    if (scope === "skills") {
      // 纯存储条目：只存名称、正文、备注、分组
      bodyHtml =
        field("名称", input("name", editing ? item.name : "", 'maxlength="64" autocomplete="off"')) +
        field("正文", area("content", editing ? item.content || "" : "", 6)) +
        field("分组", C.groupSelect("group_id", groupsFor("skills"), editing ? item.group_id || "" : "")) +
        advancedFields(
          field("触发条件", input("trigger", editing ? item.trigger || "" : "", 'maxlength="300" placeholder="什么情况下必须先读这条 Skill"')) +
          field("备注", area("description", editing ? item.description || "" : "", 2))
        );
    } else {
      // CloudMail 是预设鉴权方式：选中后切换为连接字段并自动填端点，
      // 提交走 CloudMail 连接创建，不再有单独的添加入口
      bodyHtml =
        field("名称", input("name", editing ? item.name : "", 'maxlength="64" autocomplete="off"')) +
        field("鉴权方式", '<select data-field="auth" name="auth">' + authOptions(editing ? item.auth : "Bearer API Key", !editing) + "</select>") +
        '<div data-api-normal>' +
        field("端点", input("base", editing ? item.base : "", 'spellcheck="false" autocomplete="off" placeholder="https://"')) +
        field("分组", C.groupSelect("group_id", groupsFor("api"), editing ? item.group_id || "" : "")) +
        advancedFields(
          field("备注", area("note", editing ? item.note || "" : "", 2)) +
          (editing ? '<p class="subtle">创建时间 · ' + C.escapeHtml(item.createdAt ? C.formatMinute(item.createdAt) : "无记录") + "</p>" : "")
        ) +
        "</div>" +
        '<div data-api-cloudmail hidden>' +
        field("地址", input("cm_base", "", 'spellcheck="false" autocomplete="off" placeholder="mail.example.com"')) +
        field("登录邮箱", input("cm_email", "", 'type="email" autocomplete="off"')) +
        field("密码", '<input data-field="cm_password" name="cm_password" type="password" autocomplete="new-password" />') +
        "</div>";
    }
    var ctrl = C.openFormDialog({
      title: (editing ? "编辑" : "添加") + (scope === "skills" ? " Skill" : " API"),
      bodyHtml: bodyHtml,
      submitLabel: editing ? "保存" : "添加",
      size: scope === "skills" ? "md" : "sm",
      onSubmit: function (dialogCtrl) {
        var read = function (name) {
          var el = dialogCtrl.form.querySelector('[data-field="' + name + '"]');
          return el ? el.value.trim() : "";
        };
        var name = read("name");
        if (!name) {
          dialogCtrl.setError("请填写名称");
          return;
        }
        var groupId = read("group_id") || null;
        var payload;
        if (scope === "skills") {
          payload = {
            name: name,
            description: read("description"),
            trigger: read("trigger"),
            content: read("content"),
            group_id: groupId,
          };
        } else if (!editing && read("auth") === "CloudMail") {
          if (!window.CloudMailSection || !window.CloudMailSection.create) {
            dialogCtrl.setError("CloudMail 接入区没有加载，请刷新页面重试");
            return;
          }
          dialogCtrl.setBusy(true);
          window.CloudMailSection.create({
            name: name,
            base: read("cm_base"),
            email: read("cm_email"),
            password: read("cm_password"),
          }).then(function (result) {
            if (!result.ok) {
              dialogCtrl.setBusy(false);
              dialogCtrl.setError(result.error || "没有添加成功，请重试");
              return;
            }
            state.notice = "已添加";
            state.noticeKind = "ok";
            dialogCtrl.close();
            render();
          });
          return;
        } else {
          var base = read("base");
          if (!base) {
            dialogCtrl.setError("请填写端点");
            return;
          }
          payload = { name: name, base_url: base, auth_note: read("auth"), note: read("note"), group_id: groupId };
        }
        var collection = scope === "skills" ? "/api/extras/skills" : "/api/extras/apis";
        dialogCtrl.setBusy(true);
        C.api(editing ? "PATCH" : "POST", editing ? collection + "/" + encodeURIComponent(item.id) : collection, payload)
          .then(function (result) {
            if (authRedirect(result.status)) return;
            var saved = result.data && (scope === "skills" ? result.data.skill : result.data.api);
            if (!result.data || result.data.ok !== true || !saved) {
              dialogCtrl.setBusy(false);
              dialogCtrl.setError((result.data && result.data.error) || "没有保存成功，请重试");
              return;
            }
            var mapped = scope === "skills" ? mapSkillRow(saved) : mapApiRow(saved);
            if (editing) {
              store.items = store.items.map(function (entry) {
                return entry.id === mapped.id ? mapped : entry;
              });
            } else {
              store.items.unshift(mapped);
            }
            state.notice = editing ? "已保存" : "已添加";
            state.noticeKind = "ok";
            dialogCtrl.close();
            render();
          })
          .catch(function () {
            dialogCtrl.setBusy(false);
            dialogCtrl.setError("网络异常，请重试");
          });
      },
    });
    if (scope === "api" && !editing) {
      var authSelect = ctrl.form.querySelector('[data-field="auth"]');
      var normalBox = ctrl.form.querySelector("[data-api-normal]");
      var cloudmailBox = ctrl.form.querySelector("[data-api-cloudmail]");
      authSelect.addEventListener("change", function () {
        var isCloudMail = authSelect.value === "CloudMail";
        normalBox.hidden = isCloudMail;
        cloudmailBox.hidden = !isCloudMail;
        if (!isCloudMail) return;
        // 预设自动填：名称、地址（已有连接的域名）、端点字段
        var preset = window.CloudMailSection && window.CloudMailSection.preset ? window.CloudMailSection.preset() : {};
        var nameInput = ctrl.form.querySelector('[data-field="name"]');
        var baseInput = ctrl.form.querySelector('[data-field="base"]');
        var cmBase = ctrl.form.querySelector('[data-field="cm_base"]');
        var cmEmail = ctrl.form.querySelector('[data-field="cm_email"]');
        if (!nameInput.value.trim()) nameInput.value = "CloudMail";
        if (!cmBase.value.trim() && preset.baseUrl) cmBase.value = preset.baseUrl.replace(/^https?:\/\//i, "").replace(/\/api\/?$/i, "");
        if (!cmEmail.value.trim() && preset.email) cmEmail.value = preset.email;
        var host = cmBase.value.trim() || "mail.example.com";
        baseInput.value = "https://" + host + "/api";
      });
    }
  }

  function openLocalGroupDialog(scope, group) {
    var store = localStore(scope);
    if (!store) return;
    var editing = !!group;
    C.openFormDialog({
      title: editing ? "分组改名" : "添加分组",
      bodyHtml: groupNameField(editing ? group.name : ""),
      submitLabel: editing ? "保存" : "添加分组",
      onSubmit: function (ctrl) {
        var name = readGroupName(ctrl);
        if (!name) {
          ctrl.setError("请填写分组名");
          return;
        }
        var dup = store.groups.some(function (item) {
          return item.name === name && (!editing || item.id !== group.id);
        });
        if (dup) {
          ctrl.setError("这个分组名已存在");
          return;
        }
        if (editing) group.name = name;
        else store.groups.push({ id: "grp_local_" + ++state.local.seq, name: name });
        state.notice = editing ? "已改名" : "已添加分组";
        state.noticeKind = "ok";
        ctrl.close();
        render();
      },
    });
  }

  
  function deleteLocalItem(scope, item) {
    
      var store = localStore(scope);
      if (!store) return;
      var collection = scope === "skills" ? "/api/extras/skills" : "/api/extras/apis";
      C.api("DELETE", collection + "/" + encodeURIComponent(item.id))
        .then(function (result) {
          if (authRedirect(result.status)) return;
          if (!result.data || result.data.ok !== true) {
            state.notice = (result.data && result.data.error) || "没有删除，请重试";
            state.noticeKind = "danger";
            render();
            return;
          }
          store.items = store.items.filter(function (entry) {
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

  function load() {
    Promise.all([
      C.api("GET", "/api/mcp-servers"),
      C.api("GET", "/api/mcp-audit"),
      C.api("GET", "/api/groups?scope=mcp"),
      C.api("GET", "/api/groups?scope=skills"),
      C.api("GET", "/api/groups?scope=api"),
      C.api("GET", "/api/extras/skills"),
      C.api("GET", "/api/extras/apis"),
      C.api("GET", "/api/auto-skill/status").catch(function () { return { status: 0, data: null }; }),
    ])
      .then(function (results) {
        if (authRedirect(results[0].status) || authRedirect(results[1].status)) return;
        state.loading = false;
        if (!results[0].data || results[0].data.ok !== true) {
          state.loadError = (results[0].data && results[0].data.error) || "没有读到条目，请重试";
          render();
          return;
        }
        state.servers = results[0].data.servers || [];
        state.audit = results[1].data && results[1].data.ok === true ? results[1].data.audit || [] : [];
        ["mcp", "skills", "api"].forEach(function (scope, index) {
          var result = results[2 + index];
          state.groupsByScope[scope] = result.data && result.data.ok === true ? result.data.groups || [] : [];
        });
        if (results[5].data && results[5].data.ok === true) {
          state.local.skills.items = (results[5].data.skills || []).map(mapSkillRow);
        }
        if (results[6].data && results[6].data.ok === true) {
          state.local.api.items = (results[6].data.apis || []).map(mapApiRow);
        }
        state.autoSkill.loading = false;
        if (results[7] && results[7].data && results[7].data.ok === true) {
          state.autoSkill.status = results[7].data;
          state.autoSkill.error = "";
        } else {
          state.autoSkill.error = (results[7] && results[7].data && results[7].data.error) || "暂时无法读取对接 Skill 状态";
        }
        var hash = "";
        try {
          hash = decodeURIComponent(location.hash.slice(1));
        } catch (error) {
          hash = "";
        }
        render();
        if (activeTab === "mcp" && hash) openManage("mcp:" + hash, serverEntry(hash));
        if (activeTab === "api" && hash === "cloudmail") {
          setTimeout(function () {
            var cm = document.getElementById("cloudmail");
            if (cm && cm.scrollIntoView) cm.scrollIntoView({ block: "start" });
          }, 0);
        }
      })
      .catch(function () {
        state.loading = false;
        state.loadError = "网络异常，请重试";
        render();
      });
  }

  render();
  load();
  if (window.CloudMailSection) {
    window.CloudMailSection.load().then(paintCloudMail);
    paintCloudMail();
  }
})();
