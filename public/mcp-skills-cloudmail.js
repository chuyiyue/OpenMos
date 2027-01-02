/* CloudMail 接入区（MCP 与 Skills → API 页签里的一个分区）。

   数据只走冻结契约里的管理员 API：
     GET  /api/cloudmail                      连接与授权
     POST /api/cloudmail                      新建连接
     PUT  /api/cloudmail/connections/:id      更新连接（密码留空不改）
     DELETE /api/cloudmail/connections/:id    删除连接
     POST /api/cloudmail/connections/:id/test 校验身份
     POST /api/cloudmail/connections/:id/addresses 拉邮箱地址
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
    body_denied: "正文需要对应的只读授权",
    cloudmail_unavailable: "服务端出错，稍后再试",
  };

  function explain(state, fallback) {
    return ERRORS[state] || C.explain(state, fallback);
  }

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
    agents: null,
    agentsError: "",
    testing: {},
    acting: {},
  };

  function str(value) {
    return value === 0 || value ? String(value) : "";
  }

  function hint(message, label) {
    return (
      '<span class="cm-i" tabindex="0" role="img" aria-label="' +
      C.escapeHtml((label || "说明") + "：" + message) +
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

  // 核心线管理员 API 字段：连接 {base,accounts,max_rate,max_concurrent,
  // credential,version,enabled 0/1}，授权在顶层 grants。
  // 授权在存储里仍是逐操作（正文是 list_email:full / list_all_email:full），
  // 这里按四个权限分类归并显示。
  function normalize(payload) {
    var connections = Array.isArray(payload.connections) ? payload.connections : [];
    if (Array.isArray(payload.agents) && payload.agents.length) state.agents = payload.agents;
    return {
      rows: connections.map(function (row) {
        var counted = (payload.grantsByClass || []).find(function (entry) {
          return entry.connection_id === row.id;
        });
        var held = {};
        (Array.isArray(payload.grants) ? payload.grants : []).forEach(function (grant) {
          if (!grant || grant.connection_id !== row.id || !grant.agent || !grant.operation) return;
          held[grant.agent] = held[grant.agent] || {};
          held[grant.agent][grant.operation] = true;
        });
        return {
          id: str(row.id),
          name: str(row.name),
          baseUrl: str(row.base),
          email: str(row.email),
          enabled: !!row.enabled,
          version: row.version,
          concurrent: row.max_concurrent,
          lastActivityAt: row.last_activity_at,
          createdAt: row.created_at,
          mailScope: scopeList(row.excludedAccounts),
          rateLimit: row.max_rate,
          grants: held,
          classCells: counted && counted.cells,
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

  var sync = new Map();
  function setSync(sources) {
    sync = new Map(sources.map(function (s) { return [s.id, s]; }));
    paint();
  }

  function rowCard(row) {
    var source = sync.get("cm_" + row.id);
    var failed = source && (source.failures || source.status === "error");
    var tone = !row.enabled ? "idle" : failed ? "danger" : "ok";
    var status = !row.enabled ? "未启用" : failed ? "同步失败" : "已启用";
    return C.record({
      icon: "cloud",
      title: row.name,
      pill: "CloudMail",
      statusHtml: '<span class="status-indicator" data-status="' + tone + '">' + status + '</span>',
      extra: '<div class="sync-age">' + C.iconSvg("clock") + '最后同步 · ' + (source?.last_sync ? C.activityAge(source.last_sync) : "从未") + '</div>',
      corner: '<button type="button" class="ghost icon-btn" data-cm-more="' + C.escapeHtml(row.id) + '" aria-haspopup="menu" title="操作" aria-label="操作">' + C.iconSvg("more") + '</button>',
      manage: "cloudmail:" + row.id,
    });
  }

  function rowsHtml() {
    if (state.loading) return C.emptyState("正在读取", "");
    if (state.loadError) return '<p class="callout danger" role="alert">' + C.escapeHtml(state.loadError) + "</p>";
    if (!state.rows.length) return C.emptyState("还没有连接", "");
    return C.cardList(state.rows.map(rowCard).join(""));
  }

  function testConnection(id) {
    if (state.testing[id] === "busy") return;
    state.testing[id] = "busy";
    C.toast("测试中…");
    C.api("POST", PATH + "/connections/" + encodeURIComponent(id) + "/test").then(
      function (result) {
        var data = result.data || {};
        var ok = result.status < 400 && data.ok !== false;
        C.toast(ok ? "身份校验通过" : explain(data.error, "身份校验失败"), ok ? "ok" : "danger");
        return refresh();
      },
      function () {
        C.toast("身份校验失败：网络错误", "danger");
      },
    ).finally(function () { delete state.testing[id]; });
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

  function draftGrants(draft) {
    // Preserve partial grants from connections created before the four-class matrix.
    return classGrants(draft.classes).concat(Object.keys(draft.keep).flatMap(function (agent) {
      return draft.keep[agent].map(function (operation) { return { agent: agent, operation: operation }; });
    }));
  }

  function togglePayload(row) {
    return {
      name: row.name,
      base: row.baseUrl,
      email: row.email,
      password: "",
      excludedAccounts: row.mailScope.map(function (item) { return Number(item.accountId); }),
      enabled: !row.enabled,
      rate: row.rateLimit || 30,
      concurrent: row.concurrent || 2,
      grants: draftGrants(draftOf(row)),
      version: row.version,
    };
  }

  function toggleConnection(id) {
    var row = rowOf(id);
    if (!row || state.acting[id]) return;
    state.acting[id] = true;
    C.api("PUT", PATH + "/connections/" + encodeURIComponent(id), togglePayload(row)).then(
      function (result) {
        delete state.acting[id];
        if (result.status >= 400) {
          C.toast(explain(result.data && result.data.error, "没能改动启用状态"), "danger");
          paint();
          return;
        }
        row.enabled = !row.enabled;
        row.version = result.data.version;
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
    C.askConfirm({
      anchor: anchor,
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
      name: "",
      baseUrl: "",
      email: "",
      password: "",
      scope: [],
      addresses: null,
      addressesBusy: false,
      addressesError: "",
      // 分类 -> 展开后的操作（含正文），只用来判断「以前勾过的授权不能丢」
      classes: {},
      // 旧数据里勾了操作、没勾正文：这类只补操作，不顺带把正文送出去
      keep: {},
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
    draft.createdAt = row.createdAt;
    draft.scope = row.mailScope.slice();
    draft.rateLimit = row.rateLimit == null ? "" : String(row.rateLimit);
    draft.enabled = row.enabled;
    draft.version = row.version;
    draft.concurrent = row.concurrent;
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
          if (row.grants && row.grants[agentId] && row.grants[agentId][key]) keep.push(key);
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
        draft.id ? '<button type="button" class="secondary" data-cm-act="fetch-addresses">选择邮箱</button>' :
          '<button type="button" class="secondary" disabled>选择邮箱</button>'
      );
    }
    var list = draft.addresses.slice();
    draft.scope.forEach(function (item) {
      var found = list.some(function (address) {
        return address.accountId === item.accountId;
      });
      if (!found) list.push(item);
    });
    if (!list.length) return C.emptyState("服务端没有邮箱地址", "");
    return (
      '<div class="cm-scope-list">' +
      list
        .map(function (address) {
          var checked = !draft.scope.some(function (item) {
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
            C.escapeHtml(address.email || "已选邮箱") +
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
    if (!state.agents.length) return C.emptyState("还没有 Agent", "");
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
      "</div>"
    );
  }

  function formHtml(draft) {
    var editing = !!draft.id;
    function field(label, fieldName, value, attrs) {
      return '<label class="perm-row cm-setting-row"><span class="perm-meta"><strong>' + label +
        '</strong></span><input data-cm-field="' + fieldName + '" value="' +
        C.escapeHtml(value) + '" ' + attrs + ' /></label>';
    }
    function section(title, hintText, body) {
      return '<section class="cm-block"><header class="cm-block-head"><h3>' +
        (hintText ? caption(title, hintText, title) : title) +
        '</h3></header>' + body + '</section>';
    }
    var credentials = '<div class="perm-row cm-setting-row"><label class="perm-meta" for="cm-password">' +
      '<strong>密码</strong></label><div class="cm-password-control"><textarea id="cm-password" ' +
      'rows="1" data-secret-input data-cm-password autocomplete="new-password" placeholder="' +
      (editing ? '读取中…' : '') + '"></textarea>' +
      '<button type="button" class="secondary" data-cm-act="copy-password" disabled>复制</button></div></div>';
    var enabled = '<div class="perm-row cm-setting-row"><span class="perm-meta"><strong>启用</strong></span>' +
      '<button type="button" class="switch" role="switch" aria-label="启用" data-cm-switch="enabled" aria-checked="' +
      (draft.enabled ? "true" : "false") + '"><span class="switch-knob"></span></button></div>';
    var basics = field("名称", "name", draft.name, 'maxlength="80" autocomplete="off"') +
      field(caption("地址", "填写邮局域名", "地址"), "baseUrl", draft.baseUrl, 'spellcheck="false" placeholder="mail.example.com"') +
      field("登录邮箱", "email", draft.email, 'type="email" autocomplete="off"') + credentials +
      enabled +
      '<details class="form-advanced"><summary>高级</summary><div class="form-advanced-body">' +
      field(caption("限速", "每分钟最多调用次数", "限速"), "rateLimit", draft.rateLimit, 'type="number" min="1" max="120"') +
      (editing ? '<div class="perm-row cm-setting-row"><span class="perm-meta"><strong>创建时间</strong></span>' +
        '<span class="subtle">' + C.escapeHtml(draft.createdAt ? C.formatMinute(draft.createdAt) : "无记录") + '</span></div>' : "") +
      "</div></details>";
    return section("连接设置", "", basics) +
      section("邮箱范围", "默认全部邮箱，保存连接后可拉取并取消勾选需排除的邮箱", '<div data-cm-scope-box>' + scopeHtml(draft) + '</div>') +
      section("授权 Agent", "邮件正文随只读分类授权", '<div data-cm-grant-box>' + grantHtml(draft) + '</div>');
  }

  function collect(ctrl, draft) {
    ctrl.form.querySelectorAll("[data-cm-field]").forEach(function (input) {
      draft[input.getAttribute("data-cm-field")] = input.value.trim();
    });
    var password = ctrl.form.querySelector("[data-cm-password]");
    if (password) draft.password = password.value === draft.loadedPassword ? "" : password.value;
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
      excludedAccounts: draft.scope.map(function (item) { return Number(item.accountId); }),
      enabled: draft.enabled,
      rate: Number.isFinite(rate) && rate > 0 ? Math.min(120, Math.round(rate)) : 30,
      concurrent: draft.concurrent || 2,
      grants: draftGrants(draft),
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
      title: editing ? "CloudMail 设置" : "添加 CloudMail",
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

    var secretInput = ctrl.form.querySelector("[data-cm-password]");
    var copyPassword = ctrl.form.querySelector("[data-cm-act=copy-password]");
    secretInput.addEventListener("input", function () { copyPassword.disabled = !secretInput.value; });
    if (editing) {
      C.api("POST", PATH + "/connections/" + encodeURIComponent(draft.id) + "/credential").then(function (result) {
        if (!secretInput.isConnected) return;
        if (result.data && result.data.ok && !secretInput.value) {
          draft.loadedPassword = result.data.value;
          secretInput.value = result.data.value;
        }
        secretInput.placeholder = result.data && result.data.ok ? "不修改" : "读取失败，可输入新密码";
        copyPassword.disabled = !secretInput.value;
      }).catch(function () { secretInput.placeholder = "读取失败，可输入新密码"; });
    }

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
        if (!target.checked) draft.scope.push({ accountId: accountId, email: email });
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
          return classOfOperation(entry) !== key;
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
      if (kind === "copy-password") {
        navigator.clipboard.writeText(secretInput.value).then(function () {
          C.toast("已复制");
        }, function () { C.toast("复制失败", "danger"); });
        return;
      }
      if (kind === "fetch-addresses") {
        if (draft.addressesBusy) return;
        draft.addressesBusy = true;
        draft.addressesError = "";
        repaintScope();
        C.api("POST", PATH + "/connections/" + encodeURIComponent(draft.id) + "/addresses", {}).then(
          function (result) {
            draft.addressesBusy = false;
            if (result.status >= 400) {
              draft.addressesError = explain(result.data && result.data.error, "没有拉到地址");
            } else {
              var list = result.data && result.data.data;
              draft.addresses = scopeList(Array.isArray(list) ? list : []);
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
                paint();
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

  // 添加入口已融合进「添加 API」的 CloudMail 预设鉴权方式，这里只列
  // 已有连接供设置/测试/启停/删除
  function html() {
    var addBtn = '<button type="button" data-cm-act="new" aria-label="添加 CloudMail" title="添加 CloudMail">' + C.iconSvg("plus") + '添加</button>';
    return C.section("CloudMail", state.rows.length ? state.rows.length + " 个" : "", rowsHtml(), addBtn);
  }

  function paint() {
    var host = document.querySelector("[data-cloudmail]");
    if (host) host.innerHTML = html();
  }

  function onClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var newBtn = target.closest('[data-cm-act="new"]');
    if (newBtn) {
      openDialog(null);
      return;
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      var cmRow = rowOf(String(zone.getAttribute("data-manage") || "").replace(/^cloudmail:/, ""));
      if (cmRow) openDialog(cmRow);
      return;
    }
    var more = target.closest("[data-cm-more]");
    if (more) {
      var id = more.getAttribute("data-cm-more");
      var row = rowOf(id);
      C.openMenu(more, [
        { label: "设置", onSelect: function () { openDialog(row); } },
        { label: state.testing[id] === "busy" ? "测试中…" : "测试", disabled: state.testing[id] === "busy",
          onSelect: function () { testConnection(id); } },
        { label: state.acting[id] ? "更新中…" : row.enabled ? "停用" : "启用", disabled: !!state.acting[id], onSelect: function () { toggleConnection(id); } },
        { label: "删除", danger: true, onSelect: function () { deleteConnection(id, more); } },
      ], { down: true });
      return;
    }
  }

  function render(host) {
    if (!host) return;
    host.innerHTML = html();
    if (host.dataset.cmBound) return;
    host.dataset.cmBound = "1";
    host.addEventListener("click", onClick);
  }

  // 「添加 API」选中 CloudMail 预设时自动填端点：已有连接的地址与
  // 登录邮箱作预填，没有则留空由用户填域名
  function preset() {
    var row = state.rows[0];
    return row ? { baseUrl: row.baseUrl, email: row.email } : {};
  }

  // 预设添加只收名称/地址/登录邮箱/密码，其余系统默认（启用、限速
  // 30、并发 2、邮箱范围与授权保存后在设置里选）
  function create(input) {
    var name = (input.name || "").trim();
    var base = (input.base || "").trim();
    var email = (input.email || "").trim();
    if (!name) return Promise.resolve({ ok: false, error: "请填写名称" });
    var addressError = addressProblem(base);
    if (addressError) return Promise.resolve({ ok: false, error: addressError });
    if (!email) return Promise.resolve({ ok: false, error: "请填写登录邮箱" });
    if (!input.password) return Promise.resolve({ ok: false, error: "请填写密码" });
    return C.api("POST", PATH, {
      name: name,
      base: base,
      email: email,
      password: input.password,
      accounts: [],
      enabled: true,
      rate: 30,
      concurrent: 2,
      grants: [],
    }).then(function (result) {
      if (result.status >= 400) return { ok: false, error: explain(result.data && result.data.error, "没有添加成功") };
      return refresh().then(function () { return { ok: true }; });
    }, function () {
      return { ok: false, error: "没有添加成功：网络错误" };
    });
  }

  window.CloudMailSection = {
    setSync: setSync,
    render: render,
    openAdd: function () { openDialog(null); },
    preset: preset,
    create: create,
    // 分类表由服务端下发：测试与调试用它核对面板渲染的是不是同一份口径。
    classes: function () { return CLASSES.map(function (item) { return item.key; }); },
    load: function () {
      return Promise.all([load(), loadAgents()]);
    },
  };
})();
