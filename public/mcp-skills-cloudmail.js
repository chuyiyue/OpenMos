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

  // 契约的 17 个操作。short 是给用户看的中文短名，只在待审批里出现；
  // 授权矩阵不逐操作摆，只摆下面四个权限分类。
  var OPS = [
    { key: "identity", route: "my/loginUserInfo", short: "读身份" },
    { key: "list_email", route: "email/list", short: "读邮件" },
    { key: "send_email", route: "email/send", short: "发邮件", write: true },
    { key: "delete_email", route: "email/delete", short: "删邮件", write: true },
    { key: "list_accounts", route: "account/list", short: "读邮箱" },
    { key: "add_account", route: "account/add", short: "加邮箱", write: true },
    { key: "delete_account", route: "account/delete", short: "删邮箱", write: true },
    { key: "list_users", route: "user/list", short: "读用户", admin: true },
    { key: "add_user", route: "user/add", short: "加用户", write: true, admin: true },
    { key: "set_user_status", route: "user/setStatus", short: "改用户状态", write: true, admin: true },
    { key: "delete_users", route: "user/delete", short: "删用户", write: true, admin: true },
    { key: "list_all_email", route: "allEmail/list", short: "读全站邮件", admin: true },
    { key: "delete_all_email", route: "allEmail/delete", short: "删全站邮件", write: true, admin: true },
    { key: "list_reg_keys", route: "regKey/list", short: "读注册码", admin: true },
    { key: "add_reg_key", route: "regKey/add", short: "加注册码", write: true, admin: true },
    { key: "reg_key_history", route: "regKey/history", short: "读注册码历史", admin: true },
    { key: "delete_reg_keys", route: "regKey/delete", short: "删注册码", write: true, admin: true },
  ];

  // 四个权限分类，17 个操作每个恰好归一类（服务端 template.ts 是同一张表）。
  // 正文跟着它自己那类走：勾了分类就有正文，不再单独一行。
  // 四个分类只在服务端定义一次，面板跟 GET /api/cloudmail 的 permissionClasses 走，
  // 免得两边各写一份、众数对不上。拿到之前按空表渲染（矩阵先不出现）。
  var CLASSES = [];
  function setClasses(list) {
    CLASSES = (Array.isArray(list) ? list : [])
      .map(function (item) {
        return {
          key: str(item.key),
          name: str(item.name) || str(item.key),
          note: str(item.note) || str(item.hint),
          operations: Array.isArray(item.operations) ? item.operations.map(str) : [],
          body: !!item.body,
          admin: !!item.admin,
          write: !!item.admin,
        };
      })
      .filter(function (item) { return item.key && item.operations.length; });
  }

  var BODY_SUFFIX = ":full";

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

  // 标签文字与它的 ⓘ 包在同一个 span 里：label 是 grid，裸文本节点会被
  // 挤成独占一行，气泡也就跟着悬在输入框上方。
  function caption(text, message, label) {
    return '<span class="cm-caption">' + text + (message ? hint(message, label) : "") + "</span>";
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
  // credential,version,enabled 0/1}，授权与 OAuth 绑定在顶层 grants/links。
  // 授权在存储里仍是逐操作（正文是 list_email:full / list_all_email:full），
  // 这里按四个权限分类归并显示；审批摘要在 details。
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
    var allLinks = Array.isArray(payload.links) ? payload.links : [];
    if (Array.isArray(payload.agents) && payload.agents.length) state.agents = payload.agents;
    return {
      rows: connections.map(function (row) {
        // 授权按分类归并：服务端随连接下发 grantsByClass（按 Agent × 分类算好），
        // 没给的时候再按逐操作授权自己推一遍（只认整类齐）。
        var counted = (Array.isArray(payload.grantsByClass) ? payload.grantsByClass : [])
          .filter(function (cell) { return cell && cell.connection_id === row.id; })[0];
        if (counted && counted.cells) {
          var given = {};
          var values = {};
          Object.keys(counted.cells).forEach(function (agentId) {
            given[agentId] = {};
            values[agentId] = {};
            CLASSES.forEach(function (item) {
              given[agentId][item.key] = !!counted.cells[agentId][item.key];
              values[agentId][item.key] = given[agentId][item.key];
            });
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
            grants: given,
            classValues: values,
            classCells: counted.cells,
            links: allLinks
              .filter(function (link) { return link && link.connection_id === row.id; })
              .map(function (link) { return { app: str(link.app), agent: str(link.agent) }; }),
          };
        }
        var held = {};
        var classValues = {};
        (Array.isArray(payload.grants) ? payload.grants : []).forEach(function (grant) {
          if (!grant || grant.connection_id !== row.id || !grant.agent || !grant.operation) return;
          held[grant.agent] = held[grant.agent] || {};
          held[grant.agent][grant.operation] = true;
        });
        var classes = {};
        Object.keys(held).forEach(function (agent) {
          classes[agent] = {};
          classValues[agent] = {};
          CLASSES.forEach(function (item) {
            var keys = classKeys(item);
            classes[agent][item.key] = keys.every(function (key) {
              return held[agent][key];
            });
            // 关掉一个开关再打开这类开关时，原样把整类提交回去
            classValues[agent][item.key] = classes[agent][item.key];
          });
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
          grants: classes,
          classValues: classValues,
          classCells: null,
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
        setClasses(result.data && result.data.permissionClasses);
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
    // 列表只说「几个 Agent 有权限」，不摆分类细节也不露代码标识
    var names = Object.keys(row.grants).map(agentName);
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
      (names.length ? C.escapeHtml(names.join("、")) : "未授权") +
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
    if (!state.rows.length) return C.emptyState("还没有连接", "点「添加」接入第一个 CloudMail 服务端");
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

  // 核心线保存是全量替换：每次下发完整连接、全部授权与 OAuth 绑定，带 version 防并发覆盖。
  // 提交的是四个分类，服务端展开成逐操作授权。draft 里每个 Agent 的分类是
  // 勾上的数组（blankDraft 写的是 {}，draftOf 写的是 []），两种都认。
  function classGrants(draftClasses) {
    var out = [];
    Object.keys(draftClasses || {}).forEach(function (agentId) {
      var held = draftClasses[agentId] || [];
      CLASSES.forEach(function (item) {
        if (held.indexOf(item.key) === -1) return;
        out.push({ agent: agentId, operation: item.key });
      });
    });
    return out;
  }

  function savePayload(row, patch) {
    var payload = {
      name: row.name,
      base: row.baseUrl,
      email: row.email,
      password: "",
      accounts: row.mailScope.map(function (item) { return Number(item.accountId); }),
      enabled: row.enabled,
      approval: row.requireApproval,
      rate: row.rateLimit || 30,
      concurrent: row.concurrent || 2,
      grants: classGrants(row.grants),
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
      confirmLabel: "删除",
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
      name: "",
      baseUrl: "",
      email: "",
      password: "",
      passwordHint: "",
      scope: [],
      addresses: null,
      addressesBusy: false,
      addressesError: "",
      // 分类 -> 展开后的操作（含正文），只用来判断「以前勾过的授权不能丢」
      classes: {},
      // 旧数据里勾了操作、没勾正文：这类只补操作，不顺带把正文送出去
      keep: {},
      approval: true,
      rateLimit: "",
      enabled: true,
    };
  }

  // 一类在存储里对应哪些操作：正文跟着只读类走，所以这里把 :full 也算进去
  function classKeys(item) {
    return item.operations.concat(item.body ? [item.operations[0] + BODY_SUFFIX] : []);
  }

  function classOfOperation(operation) {
    var key = operation.replace(/:full$/, "");
    var body = /:full$/.test(operation);
    for (var i = 0; i < CLASSES.length; i++) {
      if (CLASSES[i].operations.indexOf(key) === -1) continue;
      if (body && !CLASSES[i].body) return null;
      return CLASSES[i].key;
    }
    return null;
  }

  // 服务端没下发 grantsByClass 时的退路：按逐操作授权推每个分类是否整类齐。
  function classCellsFrom(grants) {
    var cells = {};
    Object.keys(grants || {}).forEach(function (agentId) {
      cells[agentId] = {};
      CLASSES.forEach(function (item) {
        cells[agentId][item.key] = classKeys(item).every(function (key) { return grants[agentId][key]; });
      });
    });
    return cells;
  }

  function classHas(draft, agentId, item) {
    return !!(draft.classes[agentId] && draft.classes[agentId].indexOf(item.key) !== -1);
  }

  function draftOf(row) {
    var draft = blankDraft();
    draft.id = row.id;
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
    // 已有授权按分类展开：服务端随连接给了 grantsByClass 就用它，没给再按逐操作推。
    // 整类齐才勾上；只勾了部分操作的不扩权，那几条走 keep，保存时原样带回去（不丢）。
    var cells = row.classCells || classCellsFrom(row.grants);
    Object.keys(cells).forEach(function (agentId) {
      var classes = [];
      var keep = [];
      CLASSES.forEach(function (item) {
        if (cells[agentId][item.key]) {
          classes.push(item.key);
          return;
        }
        classKeys(item).forEach(function (key) {
          if (row.grants && row.grants[agentId] && row.grants[agentId][key]) keep.push(agentId + "|" + key);
        });
      });
      draft.classes[agentId] = classes;
      draft.keep[agentId] = keep;
    });
    return draft;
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

  // 授权矩阵只摆四个分类，每类一行、按 Agent 勾选。说明紧贴分类名后的 ⓘ，
  // 不给代码标识；正文跟着只读类，不再单独一行。
  function grantHtml(draft) {
    if (!state.agents) return C.emptyState("正在读取 Agent", "");
    if (state.agentsError) return '<p class="callout danger" role="alert">' + C.escapeHtml(state.agentsError) + "</p>";
    if (!state.agents.length) return C.emptyState("还没有 Agent", "先在 Agents 页建设备，再回来选授权对象");
    var head =
      '<div class="cm-orow cm-ohead"><span class="cm-oname">权限</span>' +
      state.agents
        .map(function (agent) {
          return '<span class="cm-oagent" title="' + C.escapeHtml(agent.name) + '">' + C.escapeHtml(agent.name) + "</span>";
        })
        .join("") +
      "</div>";
    var rows = CLASSES.map(function (item) {
      var on = state.agents.filter(function (agent) {
        return classHas(draft, agent.id, item);
      }).length;
      return (
        '<div class="cm-orow cm-oclass' +
        (on ? " is-on" : "") +
        '"><span class="cm-oname">' +
        C.escapeHtml(item.name) +
        hint(item.note, item.name) +
        "</span>" +
        state.agents
          .map(function (agent) {
            return (
              '<label class="cm-oagent"><input type="checkbox" data-cm-class="' +
              C.escapeHtml(item.key) +
              '" data-cm-agent="' +
              C.escapeHtml(agent.id) +
              '" aria-label="' +
              C.escapeHtml(item.name + "给 " + agent.name) +
              '"' +
              (classHas(draft, agent.id, item) ? " checked" : "") +
              " /></label>"
            );
          })
          .join("") +
        "</div>"
      );
    }).join("");
    return (
      '<div class="cm-ogrid" role="group" aria-label="按权限分类授权" style="--cm-agents:' +
      state.agents.length +
      '">' +
      head +
      rows +
      "</div>" +
      '<p class="subtle cm-note">默认全部关闭，勾上的分类才给对应工具；邮件正文跟随只读分类</p>'
    );
  }

  function formHtml(draft) {
    var editing = !!draft.id;
    var addressBlock = scopeHtml(draft);
    return (
      '<div class="cm-form-grid">' +
      '<label class="cm-span">' +
      caption("名称", "给这个连接起的名字，工具名与授权都跟着它走", "名称") +
      '<input data-cm-field="name" value="' +
      C.escapeHtml(draft.name) +
      '" maxlength="64" autocomplete="off" placeholder="公司邮局" /></label>' +
      '<label class="cm-span">' +
      caption("地址", "填域名就够了，路径由服务端补成 /api", "地址") +
      '<input data-cm-field="baseUrl" value="' +
      C.escapeHtml(draft.baseUrl) +
      '" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="mail.example.com" /></label>' +
      '<label>' +
      caption("登录邮箱", "CloudMail 管理员登录用的邮箱", "登录邮箱") +
      '<input data-cm-field="email" value="' +
      C.escapeHtml(draft.email) +
      '" autocomplete="off" spellcheck="false" placeholder="admin@example.com" /></label>' +
      '<label>' +
      caption("密码", editing ? "留空保持原密码" : "保存后不回显", "密码") +
      '<input type="password" data-cm-password value="" autocomplete="new-password" placeholder="' +
      C.escapeHtml(editing ? draft.passwordHint || "不修改" : "") +
      '" /></label>' +
      '<label>' +
      caption("限速", "每分钟最多调用次数", "限速") +
      '<input type="number" min="1" step="1" data-cm-field="rateLimit" value="' +
      C.escapeHtml(draft.rateLimit) +
      '" /></label>' +
      '<div class="cm-switches"><label class="cm-switch-row">' +
      '<button type="button" class="cm-switch" role="switch" data-cm-switch="enabled" aria-checked="' +
      (draft.enabled ? "true" : "false") +
      '"><span class="cm-switch-knob"></span></button>' +
      caption("启用", "关掉后 Agent 立刻看不到这个连接的工具", "启用") +
      "</label>" +
      '<label class="cm-switch-row"><button type="button" class="cm-switch" role="switch" data-cm-switch="approval" aria-checked="' +
      (draft.approval ? "true" : "false") +
      '"><span class="cm-switch-knob"></span></button>' +
      caption("写操作需审批", "关掉后 Agent 的写操作直接执行，不进队列", "审批") +
      "</div></div>" +
      '<section class="cm-block"><div class="cm-block-head"><h3>' +
      caption("邮箱范围", "只对勾上的邮箱开放读写", "邮箱范围") +
      '</h3></div><div data-cm-scope-box>' +
      addressBlock +
      "</div></section>" +
      '<section class="cm-block"><div class="cm-block-head"><h3>' +
      caption("授权 Agent", "按权限分类给 Agent 勾选，写操作照旧走审批", "授权") +
      '</h3></div><div data-cm-grant-box>' +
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

  // 地址只填主域名：这里只把明显的写法问题挡在提交前，权威规范化在服务端
  function addressProblem(value) {
    if (!value) return "请填写地址";
    if (/[\s?#]/.test(value)) return "地址里不要带空格、问号或井号";
    var host = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").split("/")[0];
    if (!/^[A-Za-z0-9.-]+(:\d+)?$/.test(host) || host.indexOf(".") === -1) return "地址要写成域名，例如 mail.example.com";
    if (/:\d+$/.test(host) && host.slice(host.lastIndexOf(":") + 1) !== "443") return "只支持默认端口";
    if (/^http:\/\//i.test(value)) return "只用 https，服务端会自己补上";
    return "";
  }

  function save(ctrl, draft, editing) {
    collect(ctrl, draft);
    if (!draft.name) return ctrl.setError("请填写名称");
    var addressError = addressProblem(draft.baseUrl);
    if (addressError) return ctrl.setError(addressError);
    if (!draft.email) return ctrl.setError("请填写登录邮箱");
    if (!editing && !draft.password) return ctrl.setError("请填写密码");
    var rate = Number(draft.rateLimit);
    // 不提交 alias：新建时服务端从名称派生，编辑时沿用旧值，工具名不会漂移
    var payload = {
      name: draft.name,
      base: draft.baseUrl,
      email: draft.email,
      password: draft.password || "",
      accounts: draft.scope.map(function (item) { return Number(item.accountId); }),
      enabled: draft.enabled,
      approval: draft.approval,
      rate: Number.isFinite(rate) && rate > 0 ? Math.min(120, Math.round(rate)) : 30,
      concurrent: draft.concurrent || 2,
      grants: classGrants(draft.classes).concat(
        // 以前只勾了部分操作的老数据：原样带回去，不因为在界面上看不到就丢掉
        Object.keys(draft.keep || {}).flatMap(function (agentId) {
          return (draft.keep[agentId] || []).map(function (key) {
            return { agent: agentId, operation: key.slice(agentId.length + 1) };
          });
        }),
      ),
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
      submitLabel: editing ? "保存" : "添加",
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
    });

    ctrl.form.addEventListener("change", function (event) {
      var target = event.target;
      if (!(target instanceof HTMLElement) || !target.hasAttribute("data-cm-class")) return;
      var agentId = target.getAttribute("data-cm-agent") || "";
      var key = target.getAttribute("data-cm-class") || "";
      var list = draft.classes[agentId] || [];
      draft.classes[agentId] = target.checked
        ? list.indexOf(key) === -1 ? list.concat([key]) : list
        : list.filter(function (item) { return item !== key; });
      // 勾上整类就顺带把老数据里残着的那几条操作收进这一类，否则保存后它们会重复带上
      if (target.checked) {
        draft.keep[agentId] = (draft.keep[agentId] || []).filter(function (entry) {
          return classOfOperation(entry.slice(agentId.length + 1)) !== key;
        });
      }
      repaintGrants();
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
        '<button type="button" class="add-button" data-cm-act="add">添加</button>',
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
    // 分类表由服务端下发：测试与调试用它核对面板渲染的是不是同一份口径。
    classes: function () { return CLASSES.map(function (item) { return item.key; }); },
    load: function () {
      return Promise.all([load(), loadAgents()]);
    },
  };
})();
