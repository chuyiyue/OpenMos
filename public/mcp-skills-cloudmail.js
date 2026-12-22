/* CloudMail 接入区（MCP 与 Skills → API 页签里的一个分区）。

   数据只走冻结契约里的管理员 API：
     GET  /api/cloudmail                      连接、操作表、待审批
     POST /api/cloudmail                      新建连接
     PUT  /api/cloudmail/connections/:id      更新连接（密码留空不改）
     DELETE /api/cloudmail/connections/:id    删除连接
     POST /api/cloudmail/connections/:id/test 校验身份
     POST /api/cloudmail/connections/:id/addresses 拉邮箱地址
     POST /api/cloudmail/approvals/:id        批准 / 拒绝
   授权 Agent 的候选来自 /api/agents（只读，不改 Agent 本身）。
   密码与 JWT 永不回显：这里只用服务端给的掩码提示。 */
(function () {
  var C = window.HiveCommon;
  var PATH = "/api/cloudmail";

  // 服务端回的是状态码（state），这里翻成用户能读的一句话。出站是直连：
  // Worker 自己连管理员填的地址，没有中继可配，连不上就是地址或网络的问题。
  var ERRORS = {
    invalid_base: "地址要以 https 开头、只允许默认端口、只能有一个 /api 前缀",
    egress_unavailable: "出站不可用，请联系管理员",
    network: "连不上这个地址，检查域名和网络",
    timeout: "这个地址太久没响应",
    outcome_unknown: "请求超时，上游可能已经执行，先核对再重试",
    unauthorized: "登录凭据被拒绝，检查登录邮箱和密码",
    forbidden: "这个账号没有该接口的权限",
    upstream_rate: "对方限流，稍后再试",
    upstream_server: "对方服务错误",
    upstream_http: "对方返回了非预期状态",
    upstream_business: "对方判定这次操作失败",
    invalid_size: "请求或响应超出大小上限",
    credential_unavailable: "凭据密封不可用",
    unavailable_or_limited: "被限速、并发或冷却拦下，稍后再试",
    tool_denied: "没有这个操作的授权",
    mailbox_denied: "这个邮箱不在开放范围内",
    body_denied: "正文要单独授权",
    cloudmail_unavailable: "服务端出错，稍后再试",
  };

  function explain(state, fallback) {
    return ERRORS[state] || C.explain(state, fallback);
  }

  // 契约的 17 个操作。short 是给用户看的中文短名，分组只影响显示顺序
  var OPS = [
    { key: "identity", route: "my/loginUserInfo", short: "读身份", group: "身份" },
    { key: "list_email", route: "email/list", short: "读邮件", group: "邮件", body: true },
    { key: "send_email", route: "email/send", short: "发邮件", group: "邮件", write: true },
    { key: "delete_email", route: "email/delete", short: "删邮件", group: "邮件", write: true },
    { key: "list_accounts", route: "account/list", short: "读邮箱", group: "邮箱" },
    { key: "add_account", route: "account/add", short: "加邮箱", group: "邮箱", write: true },
    { key: "delete_account", route: "account/delete", short: "删邮箱", group: "邮箱", write: true },
    { key: "list_users", route: "user/list", short: "读用户", group: "用户", admin: true },
    { key: "add_user", route: "user/add", short: "加用户", group: "用户", write: true, admin: true },
    { key: "set_user_status", route: "user/setStatus", short: "改用户状态", group: "用户", write: true, admin: true },
    { key: "delete_users", route: "user/delete", short: "删用户", group: "用户", write: true, admin: true },
    { key: "list_all_email", route: "allEmail/list", short: "读全站邮件", group: "全站邮件", admin: true },
    { key: "delete_all_email", route: "allEmail/delete", short: "删全站邮件", group: "全站邮件", write: true, admin: true },
    { key: "list_reg_keys", route: "regKey/list", short: "读注册码", group: "注册码", admin: true },
    { key: "add_reg_key", route: "regKey/add", short: "加注册码", group: "注册码", write: true, admin: true },
    { key: "reg_key_history", route: "regKey/history", short: "读注册码历史", group: "注册码", admin: true },
    { key: "delete_reg_keys", route: "regKey/delete", short: "删注册码", group: "注册码", write: true, admin: true },
  ];
  var GROUPS = ["身份", "邮件", "邮箱", "用户", "全站邮件", "注册码"];

  var state = {
    loading: true,
    loadError: "",
    rows: [],
    approvals: [],
    agents: null,
    agentsError: "",
    menuOpenId: "",
    testing: {},
    deciding: {},
    acting: {},
  };

  function opOf(key) {
    for (var i = 0; i < OPS.length; i++) if (OPS[i].key === key) return OPS[i];
    return null;
  }

  function opShort(key) {
    var op = opOf(key);
    return op ? op.short : "未知操作";
  }

  function str(value) {
    return value === 0 || value ? String(value) : "";
  }

  // 相对时间：连接的最后活动、审批的发起时间共用
  function ago(value) {
    var time = typeof value === "number" ? value : Date.parse(value);
    if (!Number.isFinite(time) || time <= 0) return "无记录";
    var diff = Date.now() - time;
    if (diff < 60 * 1000) return "刚刚";
    if (diff < 60 * 60 * 1000) return Math.floor(diff / 60000) + " 分钟前";
    if (diff < 24 * 60 * 60 * 1000) return Math.floor(diff / 3600000) + " 小时前";
    if (diff < 30 * 24 * 60 * 60 * 1000) return Math.floor(diff / 86400000) + " 天前";
    return (C.formatMinute(time) || "").slice(0, 10) || "无记录";
  }

  function fullTime(value) {
    var time = typeof value === "number" ? value : Date.parse(value);
    return Number.isFinite(time) && time > 0 ? C.formatMinute(time) : "无记录";
  }

  function hint(message, label) {
    return (
      '<span class="cm-i" tabindex="0" role="img" aria-label="' +
      C.escapeHtml(label || "说明") +
      '" data-cm-hint="' +
      C.escapeHtml(message) +
      '">i</span>'
    );
  }

  // ---- 读取 ----

  function isEnabled(row) {
    if (typeof row.enabled === "boolean") return row.enabled;
    return row.status !== "disabled" && row.status !== "off" && row.status !== "idle";
  }

  function scopeItem(item) {
    if (item && typeof item === "object") {
      return {
        accountId: str(item.accountId != null ? item.accountId : item.id),
        email: str(item.email || item.address || item.name),
      };
    }
    return { accountId: str(item), email: "" };
  }

  function scopeList(list) {
    return (Array.isArray(list) ? list : [])
      .map(scopeItem)
      .filter(function (item) {
        return item.accountId !== "";
      });
  }

  // 核心线管理员 API 字段：连接 {base,accounts,approval,max_rate,max_concurrent,
  // credential,version,enabled 0/1}，授权与 OAuth 绑定在顶层 grants/links，
  // 正文授权是 operation=list_email:full，审批摘要在 details。
  function approvalSummary(item) {
    var d = item.details && typeof item.details === "object" ? item.details : null;
    if (!d) return str(item.summary);
    if (item.operation === "send_email") {
      var to = Array.isArray(d.receiveEmail) ? d.receiveEmail.join("、") : str(d.receiveEmail);
      return [d.sender, to ? "发给 " + to : "", d.subject, d.summary].filter(Boolean).join(" · ");
    }
    return Object.keys(d)
      .map(function (key) {
        var v = d[key];
        return key + "：" + (Array.isArray(v) ? v.join("、") : str(v));
      })
      .join(" · ")
      .slice(0, 320);
  }

  function normalize(payload) {
    var connections = Array.isArray(payload.connections) ? payload.connections : [];
    var approvals = Array.isArray(payload.approvals) ? payload.approvals : [];
    var allGrants = Array.isArray(payload.grants) ? payload.grants : [];
    var allLinks = Array.isArray(payload.links) ? payload.links : [];
    if (Array.isArray(payload.agents) && payload.agents.length) state.agents = payload.agents;
    return {
      rows: connections.map(function (row) {
        var grants = [];
        allGrants.forEach(function (grant) {
          if (!grant || grant.connection_id !== row.id || !grant.agent || !grant.operation) return;
          var full = /:full$/.test(grant.operation);
          var operation = full ? grant.operation.slice(0, -5) : grant.operation;
          var hit = null;
          grants.forEach(function (g) {
            if (g.agentId === grant.agent && g.operation === operation) hit = g;
          });
          if (hit) hit.body = hit.body || full;
          else grants.push({ agentId: str(grant.agent), agentName: "", operation: operation, body: full });
        });
        return {
          id: str(row.id),
          alias: str(row.alias) || "未命名",
          name: str(row.name),
          baseUrl: str(row.base),
          email: str(row.email),
          status: row.enabled ? "ok" : "idle",
          enabled: !!row.enabled,
          version: row.version,
          concurrent: row.max_concurrent,
          lastActivityAt: null,
          mailScope: scopeList(row.accounts),
          requireApproval: !!row.approval,
          rateLimit: row.max_rate,
          passwordHint: str(row.credential),
          grants: grants,
          links: allLinks
            .filter(function (link) { return link && link.connection_id === row.id; })
            .map(function (link) { return { app: str(link.app), agent: str(link.agent) }; }),
        };
      }),
      approvals: approvals.map(function (item) {
        return {
          id: str(item.id),
          operation: str(item.operation),
          agentId: "",
          agentName: str(item.agent),
          summary: approvalSummary(item),
          createdAt: null,
        };
      }),
    };
  }

  function load() {
    return C.api("GET", PATH).then(
      function (result) {
        state.loading = false;
        if (result.status === 401 || result.status === 403) {
          state.loadError = "没有管理员会话，读不到 CloudMail 连接";
          return;
        }
        if (result.status >= 400) {
          state.loadError = explain(result.data && result.data.error, "读取 CloudMail 连接失败");
          return;
        }
        var data = normalize(result.data || {});
        state.rows = data.rows;
        state.approvals = data.approvals;
        state.loadError = "";
      },
      function () {
        state.loading = false;
        state.loadError = "读取 CloudMail 连接失败：网络错误";
      },
    );
  }

  function loadAgents() {
    if (state.agents) return Promise.resolve();
    return C.api("GET", "/api/agents").then(
      function (result) {
        if (result.status >= 400) {
          state.agents = [];
          state.agentsError = C.explain(result.data && result.data.error, "读取 Agent 列表失败");
          return;
        }
        var rows = result.data && (result.data.agents || result.data.items || result.data);
        state.agents = (Array.isArray(rows) ? rows : []).map(function (agent) {
          return {
            id: str(agent.id),
            name: str(agent.name) || "未命名 Agent",
            avatar_icon: agent.avatar_icon || null,
            avatar_url: agent.avatar_url || null,
            has_custom_avatar: !!agent.has_custom_avatar,
          };
        });
        state.agentsError = "";
      },
      function () {
        state.agents = [];
        state.agentsError = "读取 Agent 列表失败";
      },
    );
  }

  function agentName(id) {
    var list = state.agents || [];
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i].name;
    return id || "未知 Agent";
  }

  function rowOf(id) {
    for (var i = 0; i < state.rows.length; i++) if (state.rows[i].id === id) return state.rows[i];
    return null;
  }

  function refresh() {
    return load().then(function () {
      paint();
    });
  }

  // ---- 连接列表 ----

  function dotOf(row) {
    if (!row.enabled) return "idle";
    if (row.status === "ok" || row.status === "active") return "ok";
    if (row.status === "warn" || row.status === "danger" || row.status === "failed") return row.status === "failed" ? "danger" : row.status;
    return "idle";
  }

  var DOT_TEXT = { ok: "正常", warn: "异常", danger: "失败", idle: "未启用" };

  function rowCard(row) {
    var menuOpen = state.menuOpenId === row.id;
    var test = state.testing[row.id];
    var busy = test === "busy";
    var names = [];
    row.grants.forEach(function (grant) {
      var name = grant.agentName || agentName(grant.agentId);
      if (names.indexOf(name) === -1) names.push(name);
    });
    return (
      '<article class="record cm-row" data-cm-id="' +
      C.escapeHtml(row.id) +
      '"><div class="record-info"><div class="record-head">' +
      '<span class="cm-dot" data-status="' +
      dotOf(row) +
      '" title="' +
      DOT_TEXT[dotOf(row)] +
      '"></span>' +
      '<h3 class="record-name">' +
      C.escapeHtml(row.name || row.alias) +
      "</h3>" +
      '<span class="badge mono">' +
      C.escapeHtml(row.alias) +
      "</span>" +
      '<span class="cm-corner">' +
      '<time class="cm-ago" title="最后活动：' +
      C.escapeHtml(fullTime(row.lastActivityAt)) +
      '">' +
      C.escapeHtml(ago(row.lastActivityAt)) +
      "</time>" +
      '<span class="cm-more-wrap">' +
      '<button type="button" class="ghost cm-more" data-cm-more="' +
      C.escapeHtml(row.id) +
      '" aria-haspopup="menu" aria-expanded="' +
      (menuOpen ? "true" : "false") +
      '" aria-label="操作：' +
      C.escapeHtml(row.name || row.alias) +
      '"><span aria-hidden="true">⋯</span></button>' +
      '<div class="cm-menu" role="menu"' +
      (menuOpen ? "" : " hidden") +
      ">" +
      '<button type="button" role="menuitem" class="cm-menu-item" data-cm-act="edit" data-cm-id="' +
      C.escapeHtml(row.id) +
      '">编辑</button>' +
      '<button type="button" role="menuitem" class="cm-menu-item" data-cm-act="test" data-cm-id="' +
      C.escapeHtml(row.id) +
      '"' +
      (busy ? " disabled" : "") +
      ">" +
      (busy ? "测试中…" : "测试") +
      "</button>" +
      '<button type="button" role="menuitem" class="cm-menu-item" data-cm-act="toggle" data-cm-id="' +
      C.escapeHtml(row.id) +
      '">' +
      (row.enabled ? "停用" : "启用") +
      "</button>" +
      '<button type="button" role="menuitem" class="cm-menu-item is-danger" data-cm-act="delete" data-cm-id="' +
      C.escapeHtml(row.id) +
      '">删除</button>' +
      "</div></span></span></div>" +
      '<dl class="card-meta">' +
      '<div><dt>地址</dt><dd class="mono cm-base">' +
      C.escapeHtml(row.baseUrl || "未设置") +
      "</dd></div>" +
      '<div><dt>邮箱</dt><dd class="mono">' +
      C.escapeHtml(row.email || "未设置") +
      "</dd></div>" +
      '<div><dt>范围</dt><dd>' +
      C.escapeHtml(row.mailScope.length ? row.mailScope.length + " 个地址" : "全部地址") +
      "</dd></div>" +
      '<div><dt>授权</dt><dd>' +
      (row.grants.length ? C.escapeHtml(row.grants.length + " 项 · " + names.join("、")) : "未授权") +
      "</dd></div></dl></div>" +
      (test && !busy
        ? '<p class="cm-test ' +
          (test.ok ? "is-ok" : "is-fail") +
          '" role="status">' +
          C.escapeHtml(test.message) +
          "</p>"
        : "") +
      "</article>"
    );
  }

  function rowsHtml() {
    if (state.loading) return C.emptyState("正在读取连接", "");
    if (state.loadError) return '<p class="callout danger" role="alert">' + C.escapeHtml(state.loadError) + "</p>";
    if (!state.rows.length) return C.emptyState("还没有连接", "点「添加连接」接入第一个 CloudMail 服务端");
    return '<div class="cm-rows">' + state.rows.map(rowCard).join("") + "</div>";
  }

  // ---- 审批队列 ----

  function approvalRow(item) {
    var busy = state.deciding[item.id];
    var op = opOf(item.operation);
    var agent = null;
    (state.agents || []).forEach(function (candidate) {
      if (candidate.id === item.agentId) agent = candidate;
    });
    return (
      '<li class="cm-appr" data-cm-approval="' +
      C.escapeHtml(item.id) +
      '">' +
      '<span class="cm-appr-avatar">' +
      (agent ? C.agentAvatarHtml(agent, "icon") : C.iconSvg("bot")) +
      "</span>" +
      '<div class="cm-appr-main"><div class="cm-appr-head">' +
      '<span class="cm-appr-op' +
      (op && op.write ? " is-write" : "") +
      '">' +
      C.escapeHtml(opShort(item.operation)) +
      "</span>" +
      '<span class="cm-appr-agent">' +
      C.escapeHtml(item.agentName || agentName(item.agentId)) +
      "</span>" +
      '<time class="cm-appr-time" title="' +
      C.escapeHtml(fullTime(item.createdAt)) +
      '">' +
      C.escapeHtml(ago(item.createdAt)) +
      "</time></div>" +
      (item.summary ? '<p class="cm-appr-sum">' + C.escapeHtml(item.summary) + "</p>" : "") +
      "</div>" +
      '<div class="cm-appr-actions">' +
      '<button type="button" class="secondary" data-cm-decide="approved" data-cm-id="' +
      C.escapeHtml(item.id) +
      '"' +
      (busy ? " disabled" : "") +
      ">" +
      (busy === "approved" ? "批准中…" : "批准") +
      "</button>" +
      '<button type="button" class="danger" data-cm-decide="rejected" data-cm-id="' +
      C.escapeHtml(item.id) +
      '"' +
      (busy ? " disabled" : "") +
      ">" +
      (busy === "rejected" ? "拒绝中…" : "拒绝") +
      "</button></div></li>"
    );
  }

  function approvalsHtml() {
    if (state.loading) return C.emptyState("正在读取审批", "");
    if (!state.approvals.length) return C.emptyState("没有待审批", "写操作会排到这里等你决定");
    return '<ul class="cm-appr-list">' + state.approvals.map(approvalRow).join("") + "</ul>";
  }

  function decide(id, decision) {
    if (state.deciding[id]) return;
    state.deciding[id] = decision;
    paint();
    C.api("POST", PATH + "/approvals/" + encodeURIComponent(id), { decision: decision }).then(
      function (result) {
        delete state.deciding[id];
        if (result.status >= 400) {
          C.toast(explain(result.data && result.data.error, "审批没提交成功"), "danger");
          paint();
          return;
        }
        state.approvals = state.approvals.filter(function (item) {
          return item.id !== id;
        });
        C.toast(decision === "approved" ? "已批准" : "已拒绝");
        paint();
      },
      function () {
        delete state.deciding[id];
        C.toast("审批没提交成功：网络错误", "danger");
        paint();
      },
    );
  }

  // ---- 单个连接的动作 ----

  function testConnection(id) {
    if (state.testing[id] === "busy") return;
    state.testing[id] = "busy";
    state.menuOpenId = "";
    paint();
    C.api("POST", PATH + "/connections/" + encodeURIComponent(id) + "/test").then(
      function (result) {
        var data = result.data || {};
        var who = (data.data && (data.data.email || data.data.name)) || data.email || "";
        var ok = result.status < 400 && data.ok !== false;
        state.testing[id] = ok
          ? { ok: true, message: "身份校验通过" + (who ? "：" + who : "") }
          : { ok: false, message: "身份校验失败：" + explain(data.detail || data.error, "服务端拒绝了这次登录") };
        var row = rowOf(id);
        if (row && ok) {
          row.lastActivityAt = Date.now();
          row.status = "ok";
        }
        C.toast(ok ? "身份校验通过" : "身份校验失败", ok ? "ok" : "danger");
        paint();
      },
      function () {
        state.testing[id] = { ok: false, message: "身份校验失败：网络错误" };
        C.toast("身份校验失败", "danger");
        paint();
      },
    );
  }

  // 核心线保存是全量替换：每次下发完整连接、全部授权与 OAuth 绑定，带 version 防并发覆盖
  function expandGrants(grants) {
    var out = [];
    grants.forEach(function (grant) {
      out.push({ agent: grant.agentId, operation: grant.operation });
      if (grant.body) out.push({ agent: grant.agentId, operation: grant.operation + ":full" });
    });
    return out;
  }

  function savePayload(row, patch) {
    var payload = {
      alias: row.alias,
      name: row.name,
      base: row.baseUrl,
      email: row.email,
      password: "",
      accounts: row.mailScope.map(function (item) { return Number(item.accountId); }),
      enabled: row.enabled,
      approval: row.requireApproval,
      rate: row.rateLimit || 30,
      concurrent: row.concurrent || 2,
      grants: expandGrants(row.grants),
      links: row.links || [],
      version: row.version,
    };
    Object.keys(patch || {}).forEach(function (key) { payload[key] = patch[key]; });
    return payload;
  }

  function toggleConnection(id) {
    var row = rowOf(id);
    if (!row || state.acting[id]) return;
    state.acting[id] = true;
    state.menuOpenId = "";
    paint();
    C.api("PUT", PATH + "/connections/" + encodeURIComponent(id), savePayload(row, { enabled: !row.enabled })).then(
      function (result) {
        delete state.acting[id];
        if (result.status >= 400) {
          C.toast(explain(result.data && result.data.error, "没能改动启用状态"), "danger");
          paint();
          return;
        }
        row.enabled = !row.enabled;
        row.status = row.enabled ? "ok" : "idle";
        C.toast(row.enabled ? "已启用" : "已停用");
        paint();
      },
      function () {
        delete state.acting[id];
        C.toast("没能改动启用状态：网络错误", "danger");
        paint();
      },
    );
  }

  function deleteConnection(id, anchor) {
    state.menuOpenId = "";
    paint();
    var card = document.querySelector('[data-cm-id="' + id + '"]');
    C.askConfirm({
      anchor: card || anchor.closest(".panel") || document.getElementById("page"),
      title: "删除连接",
      text: "删除后 Agent 立刻失去这个连接的全部工具",
      confirmLabel: "删除连接",
      danger: true,
    }).then(function (yes) {
      if (!yes) return;
      C.api("DELETE", PATH + "/connections/" + encodeURIComponent(id)).then(
        function (result) {
          if (result.status >= 400) {
            C.toast(explain(result.data && result.data.error, "没能删除连接"), "danger");
            return;
          }
          state.rows = state.rows.filter(function (item) {
            return item.id !== id;
          });
          C.toast("已删除连接");
          paint();
        },
        function () {
          C.toast("没能删除连接：网络错误", "danger");
        },
      );
    });
  }

  // ---- 新建 / 编辑表单 ----

  function blankDraft() {
    return {
      id: "",
      alias: "",
      name: "",
      baseUrl: "",
      email: "",
      password: "",
      passwordHint: "",
      scope: [],
      addresses: null,
      addressesBusy: false,
      addressesError: "",
      grants: {},
      approval: true,
      rateLimit: "",
      enabled: true,
    };
  }

  function draftOf(row) {
    var draft = blankDraft();
    draft.id = row.id;
    draft.alias = row.alias === "未命名" ? "" : row.alias;
    draft.name = row.name;
    draft.baseUrl = row.baseUrl;
    draft.email = row.email;
    draft.scope = row.mailScope.slice();
    draft.passwordHint = row.passwordHint;
    draft.approval = row.requireApproval;
    draft.rateLimit = row.rateLimit == null ? "" : String(row.rateLimit);
    draft.enabled = row.enabled;
    draft.version = row.version;
    draft.concurrent = row.concurrent;
    draft.links = row.links || [];
    draft.rowGrants = row.grants;
    row.grants.forEach(function (grant) {
      var key = grant.agentId + "|" + grant.operation;
      draft.grants[key] = { body: draft.grants[key] ? draft.grants[key].body || grant.body : grant.body };
    });
    return draft;
  }

  function agentCount(draft, keys) {
    return (state.agents || []).filter(function (agent) {
      return keys.every(function (key) {
        return draft.grants[agent.id + "|" + key];
      });
    }).length;
  }

  function scopeHtml(draft) {
    if (draft.addressesBusy) return C.emptyState("正在拉取地址", "");
    if (draft.addressesError) {
      return (
        '<div class="cm-scope-empty"><p class="callout danger" role="alert">' +
        C.escapeHtml(draft.addressesError) +
        '</p><button type="button" class="secondary" data-cm-act="fetch-addresses">重试</button></div>'
      );
    }
    if (!draft.addresses) {
      return (
        '<div class="cm-scope-empty"><p class="subtle">' +
        (draft.id ? "拉取服务端的邮箱地址，再挑要开放的范围" : "建好连接后才能拉取地址") +
        "</p>" +
        (draft.id ? '<button type="button" class="secondary" data-cm-act="fetch-addresses">拉取地址</button>' : "") +
        "</div>"
      );
    }
    var list = draft.addresses.slice();
    draft.scope.forEach(function (item) {
      var found = list.some(function (address) {
        return address.accountId === item.accountId;
      });
      if (!found) list.push(item);
    });
    if (!list.length) return C.emptyState("服务端没有邮箱地址", "留空表示不限制范围");
    return (
      '<div class="cm-scope-list">' +
      list
        .map(function (address) {
          var checked = draft.scope.some(function (item) {
            return item.accountId === address.accountId;
          });
          return (
            '<label class="cm-scope"><input type="checkbox" data-cm-scope="' +
            C.escapeHtml(address.accountId) +
            '" data-cm-scope-email="' +
            C.escapeHtml(address.email) +
            '"' +
            (checked ? " checked" : "") +
            ' /><span class="cm-scope-text"><span class="cm-scope-name">' +
            C.escapeHtml(address.email || address.accountId) +
            '</span><span class="cm-scope-id mono">' +
            C.escapeHtml(address.accountId) +
            "</span></span></label>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function grantHtml(draft) {
    if (!state.agents) return C.emptyState("正在读取 Agent", "");
    if (state.agentsError) return '<p class="callout danger" role="alert">' + C.escapeHtml(state.agentsError) + "</p>";
    if (!state.agents.length) return C.emptyState("还没有 Agent", "先在 Agents 页建设备，再回来选授权对象");
    var head =
      '<div class="cm-orow cm-ohead"><span class="cm-oname">操作</span>' +
      state.agents
        .map(function (agent) {
          return '<span class="cm-oagent" title="' + C.escapeHtml(agent.name) + '">' + C.escapeHtml(agent.name) + "</span>";
        })
        .join("") +
      "</div>";
    var rows = GROUPS.map(function (group) {
      var keys = OPS.filter(function (op) {
        return op.group === group;
      }).map(function (op) {
        return op.key;
      });
      var risky = keys.some(function (key) {
        var op = opOf(key);
        return op.admin || op.write;
      });
      var enabled = agentCount(draft, keys);
      var groupRow =
        '<div class="cm-orow cm-ogroup"><span class="cm-oname">' +
        C.escapeHtml(group) +
        (risky ? hint("含写操作或管理员级操作，可能改动别人的邮箱和账号", "风险") : "") +
        "</span>" +
        state.agents
          .map(function (agent) {
            var on = keys.every(function (key) {
              return draft.grants[agent.id + "|" + key];
            });
            return (
              '<label class="cm-oagent"><input type="checkbox" data-cm-group="' +
              C.escapeHtml(keys.join(",")) +
              '" data-cm-agent="' +
              C.escapeHtml(agent.id) +
              '" aria-label="' +
              C.escapeHtml(group + "整组给 " + agent.name) +
              '"' +
              (on ? " checked" : "") +
              " /></label>"
            );
          })
          .join("") +
        "</div>";
      var opRows = keys
        .map(function (key) {
          var op = opOf(key);
          var count = 0;
          state.agents.forEach(function (agent) {
            if (draft.grants[agent.id + "|" + key]) count += 1;
          });
          return (
            '<div class="cm-orow' +
            (count ? " is-on" : "") +
            '"><span class="cm-oname">' +
            C.escapeHtml(op.short) +
            (op.admin ? '<span class="cm-risk">管理员</span>' : "") +
            "</span>" +
            state.agents
              .map(function (agent) {
                var cell = draft.grants[agent.id + "|" + key];
                return (
                  '<label class="cm-oagent"><input type="checkbox" data-cm-op="' +
                  C.escapeHtml(key) +
                  '" data-cm-agent="' +
                  C.escapeHtml(agent.id) +
                  '" aria-label="' +
                  C.escapeHtml(op.short + "给 " + agent.name) +
                  '"' +
                  (cell ? " checked" : "") +
                  " /></label>"
                );
              })
              .join("") +
            "</div>"
          );
        })
        .join("");
      void enabled;
      return groupRow + opRows;
    }).join("");
    var bodyKeys = Object.keys(draft.grants).filter(function (key) {
      return draft.grants[key] && draft.grants[key].body;
    });
    var bodyRow =
      '<div class="cm-orow cm-obody' +
      (bodyKeys.length ? " is-on" : "") +
      '"><span class="cm-oname">读邮件正文' +
      hint("list_email 的 full=1，会把整封正文交给 Agent", "正文授权") +
      "</span>" +
      state.agents
        .map(function (agent) {
          var key = agent.id + "|list_email";
          var cell = draft.grants[key];
          return (
            '<label class="cm-oagent"><input type="checkbox" data-cm-body="' +
            C.escapeHtml(agent.id) +
            '" aria-label="' +
            C.escapeHtml("读邮件正文给 " + agent.name) +
            '"' +
            (cell && cell.body ? " checked" : "") +
            " /></label>"
          );
        })
        .join("") +
      "</div>";
    return (
      '<div class="cm-ogrid" role="group" aria-label="逐操作授权" style="--cm-agents:' +
      state.agents.length +
      '">' +
      head +
      rows +
      bodyRow +
      "</div>" +
      '<p class="subtle cm-note">默认全部关闭，勾上的操作才有对应工具</p>'
    );
  }

  function formHtml(draft) {
    var editing = !!draft.id;
    var addressBlock = scopeHtml(draft);
    return (
      '<div class="cm-form-grid">' +
      "<label>别名" +
      hint("小写字母、数字、连字符；工具名里用它区分连接", "别名") +
      '<input data-cm-field="alias" value="' +
      C.escapeHtml(draft.alias) +
      '" maxlength="32" autocomplete="off" spellcheck="false" placeholder="work" /></label>' +
      "<label>名称" +
      hint("给自己看的名字", "名称") +
      '<input data-cm-field="name" value="' +
      C.escapeHtml(draft.name) +
      '" maxlength="64" autocomplete="off" placeholder="公司邮局" /></label>' +
      '<label class="cm-span">地址' +
      hint("只允许 HTTPS，只有一个 /api 前缀", "地址") +
      '<input data-cm-field="baseUrl" value="' +
      C.escapeHtml(draft.baseUrl) +
      '" spellcheck="false" autocomplete="off" placeholder="https://mail.example.com/api" /></label>' +
      "<label>登录邮箱" +
      hint("CloudMail 管理员登录用的邮箱", "登录邮箱") +
      '<input data-cm-field="email" value="' +
      C.escapeHtml(draft.email) +
      '" autocomplete="off" spellcheck="false" placeholder="admin@example.com" /></label>' +
      "<label>密码" +
      hint(editing ? "留空保持原密码" : "只用于换登录凭据，保存后不回显", "密码") +
      '<input type="password" data-cm-password value="" autocomplete="new-password" placeholder="' +
      C.escapeHtml(editing ? draft.passwordHint || "不修改" : "") +
      '" /></label>' +
      "<label>限速" +
      hint("每分钟最多次数，留空用服务端默认", "限速") +
      '<input type="number" min="1" step="1" data-cm-field="rateLimit" value="' +
      C.escapeHtml(draft.rateLimit) +
      '" /></label>' +
      '<div class="cm-switches"><label class="cm-switch-row">' +
      '<button type="button" class="cm-switch" role="switch" data-cm-switch="enabled" aria-checked="' +
      (draft.enabled ? "true" : "false") +
      '"><span class="cm-switch-knob"></span></button><span>启用</span></label>' +
      '<label class="cm-switch-row"><button type="button" class="cm-switch" role="switch" data-cm-switch="approval" aria-checked="' +
      (draft.approval ? "true" : "false") +
      '"><span class="cm-switch-knob"></span></button><span>写操作需审批</span>' +
      hint("关掉后 Agent 的写操作直接执行，不进队列", "审批") +
      "</label></div></div>" +
      '<section class="cm-block"><div class="cm-block-head"><h3>邮箱范围</h3>' +
      hint("只对勾上的邮箱开放读写", "邮箱范围") +
      '</div><div data-cm-scope-box>' +
      addressBlock +
      "</div></section>" +
      '<section class="cm-block"><div class="cm-block-head"><h3>授权 Agent</h3>' +
      hint("先勾操作，再勾允许的 Agent", "授权") +
      '</div><div data-cm-grant-box>' +
      grantHtml(draft) +
      "</div></section>"
    );
  }

  function collect(ctrl, draft) {
    ctrl.form.querySelectorAll("[data-cm-field]").forEach(function (input) {
      draft[input.getAttribute("data-cm-field")] = input.value.trim();
    });
    var password = ctrl.form.querySelector("[data-cm-password]");
    if (password) draft.password = password.value;
    return draft;
  }

  function save(ctrl, draft, editing) {
    collect(ctrl, draft);
    if (!draft.name) return ctrl.setError("请填写名称");
    if (!draft.alias) return ctrl.setError("请填写别名");
    if (!/^[a-z][a-z0-9]{0,23}$/.test(draft.alias)) {
      return ctrl.setError("别名以小写字母开头，只用小写字母和数字，最长 24 位");
    }
    if (!/^https:\/\/[^\s]+$/i.test(draft.baseUrl)) return ctrl.setError("地址要以 https:// 开头");
    if (!draft.email) return ctrl.setError("请填写登录邮箱");
    if (!editing && !draft.password) return ctrl.setError("请填写密码");
    var grants = Object.keys(draft.grants).map(function (key) {
      var parts = key.split("|");
      return { agentId: parts[0], operation: parts[1], body: !!draft.grants[key].body };
    });
    var rate = Number(draft.rateLimit);
    var payload = {
      alias: draft.alias,
      name: draft.name,
      base: draft.baseUrl,
      email: draft.email,
      password: draft.password || "",
      accounts: draft.scope.map(function (item) { return Number(item.accountId); }),
      enabled: draft.enabled,
      approval: draft.approval,
      rate: Number.isFinite(rate) && rate > 0 ? Math.min(120, Math.round(rate)) : 30,
      concurrent: draft.concurrent || 2,
      grants: expandGrants(grants),
      links: draft.links || [],
    };
    if (editing) payload.version = draft.version;
    ctrl.setBusy(true);
    var url = editing ? PATH + "/connections/" + encodeURIComponent(editing.id) : PATH;
    C.api(editing ? "PUT" : "POST", url, payload).then(
      function (result) {
        ctrl.setBusy(false);
        if (result.status >= 400) {
          ctrl.setError(explain(result.data && result.data.error, "没有保存成功"));
          return;
        }
        ctrl.close();
        C.toast(editing ? "已保存连接" : "已添加连接");
        refresh();
      },
      function () {
        ctrl.setBusy(false);
        ctrl.setError("没有保存成功：网络错误");
      },
    );
  }

  function openDialog(row) {
    var editing = !!row;
    var draft = editing ? draftOf(row) : blankDraft();
    var ctrl = C.openFormDialog({
      title: editing ? "编辑连接" : "添加连接",
      bodyHtml: formHtml(draft),
      submitLabel: editing ? "保存" : "添加连接",
      size: "lg",
      actionsLeftHtml: editing
        ? '<button type="button" class="secondary" data-cm-act="test-now" data-cm-id="' +
          C.escapeHtml(draft.id) +
          '">测试</button>'
        : "",
      onSubmit: function (dialogCtrl) {
        save(dialogCtrl, draft, editing ? row : null);
      },
    });
    var bodyEl = ctrl.form.querySelector(".modal-body");
    bodyEl.classList.remove("form-grid");
    bodyEl.classList.add("cm-form");

    function repaintGrants() {
      var box = bodyEl.querySelector("[data-cm-grant-box]");
      if (box) box.innerHTML = grantHtml(draft);
    }

    function repaintScope() {
      var box = bodyEl.querySelector("[data-cm-scope-box]");
      if (box) box.innerHTML = scopeHtml(draft);
    }

    ctrl.form.addEventListener("input", function (event) {
      var target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.hasAttribute("data-cm-scope")) {
        var accountId = target.getAttribute("data-cm-scope");
        var email = target.getAttribute("data-cm-scope-email") || "";
        draft.scope = draft.scope.filter(function (item) {
          return item.accountId !== accountId;
        });
        if (target.checked) draft.scope.push({ accountId: accountId, email: email });
        return;
      }
      if (target.hasAttribute("data-cm-op")) {
        var key = target.getAttribute("data-cm-agent") + "|" + target.getAttribute("data-cm-op");
        if (target.checked) draft.grants[key] = draft.grants[key] || { body: false };
        else delete draft.grants[key];
        return;
      }
      if (target.hasAttribute("data-cm-group")) {
        var ops = (target.getAttribute("data-cm-group") || "").split(",");
        var agentId = target.getAttribute("data-cm-agent");
        ops.forEach(function (op) {
          var grantKey = agentId + "|" + op;
          if (target.checked) draft.grants[grantKey] = draft.grants[grantKey] || { body: false };
          else delete draft.grants[grantKey];
        });
        repaintGrants();
        return;
      }
      if (target.hasAttribute("data-cm-body")) {
        var bodyKey = target.getAttribute("data-cm-body") + "|list_email";
        if (target.checked) draft.grants[bodyKey] = draft.grants[bodyKey] || { body: true };
        else if (draft.grants[bodyKey]) draft.grants[bodyKey].body = false;
        repaintGrants();
      }
    });

    ctrl.form.addEventListener("change", function (event) {
      var target = event.target;
      if (target instanceof HTMLElement && target.hasAttribute("data-cm-op")) repaintGrants();
    });

    ctrl.form.addEventListener("click", function (event) {
      var target = event.target;
      if (!(target instanceof Element)) return;
      var switchBtn = target.closest("[data-cm-switch]");
      if (switchBtn) {
        var name = switchBtn.getAttribute("data-cm-switch");
        draft[name] = !draft[name];
        switchBtn.setAttribute("aria-checked", draft[name] ? "true" : "false");
        return;
      }
      var action = target.closest("[data-cm-act]");
      if (!action) return;
      var kind = action.getAttribute("data-cm-act");
      if (kind === "fetch-addresses") {
        if (draft.addressesBusy) return;
        draft.addressesBusy = true;
        draft.addressesError = "";
        repaintScope();
        C.api("POST", PATH + "/connections/" + encodeURIComponent(draft.id) + "/addresses").then(
          function (result) {
            draft.addressesBusy = false;
            if (result.status >= 400) {
              draft.addressesError = explain(result.data && result.data.error, "没有拉到地址");
            } else {
              var list = result.data && result.data.data;
              draft.addresses = scopeList(Array.isArray(list) ? list : []);
              if (!draft.scope.length) draft.scope = draft.addresses.slice();
              C.toast("已拉到 " + draft.addresses.length + " 个地址");
            }
            repaintScope();
          },
          function () {
            draft.addressesBusy = false;
            draft.addressesError = "没有拉到地址：网络错误";
            repaintScope();
          },
        );
        return;
      }
      if (kind === "test-now") {
        state.testing[draft.id] = "busy";
        action.disabled = true;
        action.textContent = "测试中…";
        C.api("POST", PATH + "/connections/" + encodeURIComponent(draft.id) + "/test").then(
          function (result) {
            var data = result.data || {};
            var ok = result.status < 400 && data.ok !== false;
            var who = (data.data && (data.data.email || data.data.name)) || data.email || "";
            delete state.testing[draft.id];
            action.disabled = false;
            action.textContent = "测试";
            C.toast(ok ? "身份校验通过" + (who ? "：" + who : "") : "身份校验失败", ok ? "ok" : "danger");
            if (ok) {
              var target = rowOf(draft.id);
              if (target) {
                target.lastActivityAt = Date.now();
                target.status = "ok";
              }
            }
          },
          function () {
            delete state.testing[draft.id];
            action.disabled = false;
            action.textContent = "测试";
            C.toast("身份校验失败：网络错误", "danger");
          },
        );
      }
    });
    return ctrl;
  }

  // ---- 分区渲染 ----

  function html() {
    return (
      C.section(
        "CloudMail",
        state.rows.length && !state.loading ? state.rows.length + " 个连接" : "",
        rowsHtml(),
        '<button type="button" class="add-button" data-cm-act="add">添加连接</button>',
      ) +
      C.section("待审批", state.approvals.length ? state.approvals.length + " 条" : "", approvalsHtml())
    );
  }

  function paint() {
    var host = document.querySelector("[data-cloudmail]");
    if (host) host.innerHTML = html();
  }

  function onClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var more = target.closest("[data-cm-more]");
    if (more) {
      var menuId = more.getAttribute("data-cm-more");
      state.menuOpenId = state.menuOpenId === menuId ? "" : menuId;
      paint();
      return;
    }
    var action = target.closest("[data-cm-act]");
    if (action) {
      var kind = action.getAttribute("data-cm-act");
      var id = action.getAttribute("data-cm-id") || "";
      var row;
      if (kind === "add") openDialog(null);
      else if (kind === "edit") {
        row = rowOf(id);
        if (row) openDialog(row);
      } else if (kind === "test") testConnection(id);
      else if (kind === "toggle") toggleConnection(id);
      else if (kind === "delete") deleteConnection(id, action);
      if (state.menuOpenId) {
        state.menuOpenId = "";
        paint();
      }
      return;
    }
    var decision = target.closest("[data-cm-decide]");
    if (decision) {
      decide(decision.getAttribute("data-cm-id"), decision.getAttribute("data-cm-decide"));
      return;
    }
    if (state.menuOpenId && !target.closest(".cm-menu")) {
      state.menuOpenId = "";
      paint();
    }
  }

  function render(host) {
    if (!host) return;
    host.innerHTML = html();
    if (host.dataset.cmBound) return;
    host.dataset.cmBound = "1";
    host.addEventListener("click", onClick);
  }

  window.CloudMailSection = {
    render: render,
    load: function () {
      return Promise.all([load(), loadAgents()]);
    },
  };
})();
