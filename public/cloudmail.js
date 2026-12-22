(function () {
  "use strict";
  var C = window.HiveCommon;
  var escape = C.escapeHtml;
  var data;
  var loaded = false;
  var endpoint = "/api/cloudmail";
  var groups = [
    ["list_email:full", "邮箱正文"],
    ["list_all_email:full", "跨用户正文"],
  ];

  function paint() {
    var root = document.querySelector("[data-cloudmail]");
    if (!root || !data) return;
    if (!data.ok) {
      root.innerHTML = C.section("CloudMail", "", '<p role="alert">连接管理暂不可用</p>');
      return;
    }
    var cards = data.connections.map(function (row) {
      return '<article class="record"><div class="cloudmail-row"><div class="record-main">' +
        '<strong>' + escape(row.name) + '</strong> <span class="cloudmail-dot' +
        (row.enabled ? ' is-on' : '') + '" aria-label="' + (row.enabled ? '启用' : '停用') + '"></span>' +
        '<div class="muted">' + escape(row.alias) + ' · ' + escape(row.email) + '</div></div>' +
        '<button type="button" class="ghost icon-btn" data-cloudmail-menu="' + escape(row.id) +
        '" aria-label="操作">⋯</button></div></article>';
    }).join("");
    var pending = data.approvals.map(function (row) {
      return '<article class="record"><div class="cloudmail-row"><div class="record-main"><strong>' +
        escape(row.connection) + '</strong><div class="muted">' + escape(row.agent) + ' · ' + escape(row.operation) +
        '</div></div><button type="button" class="secondary" data-cloudmail-review="' + escape(row.id) +
        '">审阅</button></div></article>';
    }).join("");
    root.innerHTML = C.section("CloudMail", "", '<div class="stack">' + (cards || '<p class="muted">暂无连接</p>') +
      '</div>', '<button type="button" data-cloudmail-new>添加</button>') +
      C.section("审批", "", '<div class="stack">' + (pending || '<p class="muted">暂无待审请求</p>') + '</div>');
  }

  async function load() {
    try {
      data = (await C.api("GET", endpoint)).data;
    } catch {
      data = { ok: false };
    }
    paint();
  }

  function field(label, key, value, type, extra) {
    return '<label class="field"><span>' + label + '</span><input name="' + key + '" type="' + type +
      '" value="' + escape(String(value == null ? "" : value)) + '" ' + (extra || "") + '></label>';
  }

  function edit(row) {
    row = row || {};
    var grants = data.grants.filter(function (grant) { return grant.connection_id === row.id; });
    var choices = data.operations.map(function (op) {
      return [op.key, op.route + (op.admin ? " · 管理员" : "") + (op.write ? " · 写入" : "")];
    }).concat(groups);
    var chooser = data.agents.map(function (agent) {
      var options = choices.map(function (op) {
        var checked = grants.some(function (g) { return g.agent === agent.id && g.operation === op[0]; });
        return '<label class="cloudmail-choice"><span>' + escape(op[1]) + '</span><input type="checkbox" name="grant" value="' +
          escape(agent.id + "|" + op[0]) + '"' + (checked ? " checked" : "") + '></label>';
      }).join("");
      return '<details><summary>' + escape(agent.name) + '</summary>' + options + '</details>';
    }).join("");
    var apps = (data.apps || []).map(function (app) {
      var link = (data.links || []).find(function (item) { return item.connection_id === row.id && item.app === app.id; });
      var options = data.agents.map(function (agent) {
        return '<option value="' + escape(agent.id) + '"' + (link && link.agent === agent.id ? " selected" : "") +
          '>' + escape(agent.name) + '</option>';
      }).join("");
      return '<label class="field"><span>' + escape(app.name) + '</span><select name="oauth:' +
        escape(app.id) + '"><option value="">未绑定</option>' + options + '</select></label>';
    }).join("");
    var url = endpoint + (row.id ? "/connections/" + row.id : "");
    var editor = C.openFormDialog({
      title: row.id ? "编辑连接" : "添加连接",
      size: "md",
      bodyHtml: field("名称", "name", row.name, "text", 'maxlength="80"') +
        field("别名", "alias", row.alias, "text", row.id ? "readonly" : 'placeholder="cloudmail" maxlength="24"') +
        field("API 地址", "base", row.base, "url", 'placeholder="https://mail.example.com/api"') +
        field("登录邮箱", "email", row.email, "email") +
        field("密码", "password", "", "password", 'autocomplete="new-password" placeholder="' + (row.id ? row.credential : "") + '"') +
        field("邮箱 ID", "accounts", (row.accounts || []).join(", "), "text", 'placeholder="例如 12, 34"') +
        (row.id ? '<div><button type="button" class="secondary" data-address-load>邮箱选择</button><div class="stack" data-address-items></div></div>' : '') +
        '<details class="field-hint"><summary aria-label="邮箱范围说明">ⓘ</summary>留空时不授权任何邮箱。用逗号分隔已授权的邮箱 ID</details>' +
        field("每分钟调用数", "rate", row.max_rate || 30, "number", 'min="1" max="120"') +
        field("并发", "concurrent", row.max_concurrent || 2, "number", 'min="1" max="8"') +
        '<label class="cloudmail-choice">启用<input name="enabled" type="checkbox"' + (row.enabled ? " checked" : "") + '></label>' +
        '<label class="cloudmail-choice">写入审批<input name="approval" type="checkbox"' + (row.approval === 0 ? "" : " checked") + '></label>' +
        '<div class="stack"><strong>Agent 授权</strong>' + (chooser || '<p class="muted">暂无 Agent</p>') + '</div>' +
        (apps ? '<details><summary>OAuth 绑定</summary>' + apps + '</details>' : ''),
      onSubmit: async function (ctrl) {
        var form = new FormData(ctrl.form);
        var accountText = form.get("accounts").trim();
        if (accountText && !/^\d+(?:\s*[,，]\s*\d+)*$/.test(accountText)) {
          ctrl.setError("请用逗号分隔邮箱 ID");
          return;
        }
        var values = Object.fromEntries(form);
        delete values.grant;
        values.version = row.version;
        values.accounts = accountText ? accountText.split(/[,，]/).map(Number) : [];
        values.rate = Number(values.rate);
        values.concurrent = Number(values.concurrent);
        values.enabled = form.has("enabled");
        values.approval = form.has("approval");
        values.links = [];
        form.forEach(function (value, key) {
          if (key.indexOf("oauth:") !== 0) return;
          delete values[key];
          if (value) values.links.push({ app: key.slice(6), agent: value });
        });
        values.grants = form.getAll("grant").map(function (value) {
          var pair = value.split("|");
          return { agent: pair[0], operation: pair[1] };
        });
        ctrl.setBusy(true);
        var result = await C.api(row.id ? "PUT" : "POST", url, values).catch(function () { return { data: {} }; });
        ctrl.setBusy(false);
        if (!result.data.ok) return ctrl.setError(result.data.error || "保存失败");
        ctrl.close();
        load();
      },
    });
      if (!row.id) return;
    var addressButton = editor.form.querySelector("[data-address-load]");
    var addressItems = editor.form.querySelector("[data-address-items]");
    var accountInput = editor.form.elements.accounts;
    var cursor = {};
    addressButton.addEventListener("click", async function () {
      addressButton.disabled = true;
      editor.setError("");
      var result = await C.api("POST", url + "/addresses", cursor).catch(function () { return { data: {} }; });
      addressButton.disabled = false;
      if (!result.data.ok) return editor.setError(result.data.error || "读取邮箱失败");
      var addresses = result.data.data;
      if (!addresses.length) {
        addressButton.hidden = true;
        addressItems.insertAdjacentHTML("beforeend", '<p class="muted">已到末页</p>');
        return;
      }
      var selected = accountInput.value.split(/[,，]/).map(Number);
      var next = addresses.at(-1);
      addresses.forEach(function (address) {
        var id = Number(address.accountId || address.id);
        if (!Number.isSafeInteger(id) || id < 1) return;
        var checkbox = document.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = selected.includes(id);
        var label = document.createElement("label");
        label.className = "cloudmail-choice";
        label.append(document.createTextNode(String(address.email)), checkbox);
        addressItems.append(label);
        function updateCheckbox() {
          checkbox.checked = accountInput.value.split(/[,，]/).map(Number).includes(id);
        }
        accountInput.addEventListener("input", updateCheckbox);
        checkbox.addEventListener("change", function () {
          var ids = accountInput.value.split(/[,，]/).map(Number).filter(function (value) { return value > 0 && value !== id; });
          if (checkbox.checked) ids.push(id);
          accountInput.value = ids.join(", ");
        });
      });
      cursor = { accountId: next.accountId || next.id, lastSort: next.sort };
      addressButton.hidden = addresses.length < 30;
      addressButton.textContent = "下一页";
    });
  }


  function review(row) {
    var details = row.details;
    var labels = { sender: "发件地址", accountId: "邮箱 ID", receiveEmail: "收件人", subject: "主题", summary: "正文摘要",
      attachments: "附件", emailIds: "邮件 ID", userIds: "用户 ID", regKeyIds: "注册码 ID" };
    var lines = details ? Object.entries(details).map(function (pair) {
      return '<div><dt>' + escape(labels[pair[0]] || pair[0]) + '</dt><dd>' + escape(
        Array.isArray(pair[1]) ? pair[1].join(", ") : String(pair[1] == null ? "" : pair[1])) + '</dd></div>';
    }).join("") : '<p>审批内容不可用</p>';
    var warning = row.operation.indexOf("delete") !== -1 ? '<p class="callout danger">此操作可能永久删除数据</p>' : "";
    async function decide(ctrl, decision) {
      ctrl.setBusy(true);
      var result = await C.api("POST", endpoint + "/approvals/" + row.id, { decision: decision })
        .catch(function () { return { data: {} }; });
      ctrl.setBusy(false);
      if (!result.data.ok) return ctrl.setError(result.data.error || "审批失败");
      ctrl.close();
      load();
    }
    var ctrl = C.openFormDialog({
      title: "审阅", size: "md", submitLabel: "批准",
      actionsLeftHtml: '<button type="button" class="danger" data-reject>拒绝</button>',
      bodyHtml: '<p>' + escape(row.connection + " · " + row.agent + " · " + row.operation) + '</p>' + warning + '<dl class="cloudmail-preview">' + lines + '</dl>',
      onSubmit: function (dialog) {
        if (details) decide(dialog, "approved");
      },
    });
    ctrl.form.querySelector("[data-reject]").addEventListener("click", function () { decide(ctrl, "rejected"); });
    ctrl.form.querySelector('[type="submit"]').disabled = !details;
  }

  function menu(row) {
    var url = endpoint + "/connections/" + row.id;
    C.openActionMenu({
      title: row.name,
      items: [
        { label: "编辑", onSelect: function () { edit(row); } },
        { label: "测试", onSelect: async function () {
          var tested = await C.api("POST", url + "/test").catch(function () { return { data: {} }; });
          var identity = tested.data.data;
          var ctrl = C.openFormDialog({ title: "测试" });
          ctrl.showResult("<p>" + escape(tested.data.ok ? "身份已验证 · " + String(identity.email || identity.name || row.email) :
            tested.data.error || "测试失败") + "</p>");
        } },
        { label: "删除", danger: true, onSelect: function () {
          C.openFormDialog({
            title: "删除连接", submitLabel: "删除",
            bodyHtml: "<p>删除「" + escape(row.name) + "」及其授权和待审请求？</p>",
            onSubmit: async function (ctrl) {
              ctrl.setBusy(true);
              var result = await C.api("DELETE", url).catch(function () { return { data: {} }; });
              ctrl.setBusy(false);
              if (!result.data.ok) return ctrl.setError(result.data.error || "删除失败");
              ctrl.close();
              load();
            },
          });
        } },
      ],
    });
  }

  document.addEventListener("click", function (event) {
    var button = event.target.closest("[data-cloudmail] button");
    if (!button || !data || !data.ok) return;
    if (button.hasAttribute("data-cloudmail-new")) edit();
    if (button.dataset.cloudmailMenu) menu(data.connections.find(function (row) { return row.id === button.dataset.cloudmailMenu; }));
    if (button.dataset.cloudmailReview) review(data.approvals.find(function (row) { return row.id === button.dataset.cloudmailReview; }));
  });

  window.OpenMosCloudMail = function () {
    if (!loaded) {
      loaded = true;
      load();
    } else paint();
  };
})();
