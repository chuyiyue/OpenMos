/* 密码管理器独立页面（归保险库板块，规范路径 /vault/password-managers）。
   上方：1Password 与 Bitwarden 真实连接流程（HTTPS 地址 + 凭据 enc1 加密保存、
   保存当场真实请求校验、状态展示、断开/重连、详情全量可复制不打码、列表不出现密钥）。 */
(function () {
  var C = window.HiveCommon;
  var ownerPage = document.getElementById("page");
  var mountPage = C.mount.bind(null, ownerPage);
  if (!C) return;
  var esc = C.escapeHtml;

  var API_BASE = "/api/password-managers";
  var PROVIDERS = [
    {
      id: "1password",
      name: "1Password",
      hint: "支持 1Password Connect Server（HTTPS 地址 + Connect 令牌），保存时校验 /v1/vaults",
      urlPlaceholder: "https://connect.example.com",
      credLabel: "Connect 令牌",
      credPlaceholder: "eyJ...",
    },
    {
      id: "bitwarden",
      name: "Bitwarden",
      hint: "可粘贴 API 密钥两行或 Secrets Manager 令牌。仅校验并统计条目、集合或项目，不接收主密码，不解密内容。请到 Bitwarden 客户端解锁。",
      urlPlaceholder: "https://api.bitwarden.com",
      credLabel: "访问令牌 / Bearer 令牌",
      credPlaceholder: "0.xxxx.yyyy:zzzz 或 Bearer 令牌",
    },
  ];

  var state = {
    loaded: false,
    loading: false,
    vaultReady: true,
    loadError: "",
    connections: [],
  };

  function providerMeta(id) {
    for (var i = 0; i < PROVIDERS.length; i++) {
      if (PROVIDERS[i].id === id) return PROVIDERS[i];
    }
    return PROVIDERS[0];
  }

  function statusBadge(conn) {
    if (!conn) return C.badge("未连接");
    if (conn.status === "connected") return C.badge("已连接", "ok");
    if (conn.status === "error") return C.badge("连接异常", "danger");
    return C.badge("已断开");
  }

  function detailSummary(conn) {
    var d = conn && conn.detail ? conn.detail : {};
    if (conn.provider === "1password" && typeof d.vault_count === "number") {
      return d.vault_count + " 个库";
    }
    if (conn.provider === "bitwarden") {
      if (typeof d.item_count === "number") return d.item_count + ({personal:" 个条目",organization:" 个集合",secrets_manager:" 个项目"}[d.mode] || " 项");
      if (d.mode === "bearer") return "Bearer API";
    }
    return "";
  }

  function infoTipHtml(text) {
    return (
      '<button type="button" class="ghost pm-info-btn" data-pm-info="' +
      esc(text) +
      '" aria-label="说明" title="' +
      esc(text) +
      '">ⓘ</button>'
    );
  }

  function copyBlockHtml(value) {
    var shown = esc(value);
    return (
      '<span class="copy-text mono pm-secret-full" tabindex="0" role="button" data-copy="' +
      shown +
      '" data-label="' +
      shown +
      '" title="点击复制">' +
      shown +
      '</span> <button type="button" class="copy-btn" data-copy="' +
      shown +
      '">复制</button>'
    );
  }

  function connectionCardHtml(item) {
    var meta = providerMeta(item.provider);
    var id = esc(item.id);
    var facts = [
      ["类型", esc(meta.name)],
      ["地址", esc(item.host || item.base_url)],
    ];
    if (item.last_check_at) {
      facts.push(["最近校验", esc(C.formatMinute(item.last_check_at))]);
    }
    var summary = detailSummary(item);
    if (summary) facts.push(["模式", esc(summary)]);
    var extra = "";
    if (item.status === "error" && item.last_error) {
      extra = '<p class="callout danger pm-card-err" role="status">' + esc(item.last_error) + "</p>";
    } else if (item.note) {
      extra = '<p class="subtle pm-card-note">' + esc(item.note) + "</p>";
    }
    var actions =
      '<button type="button" class="secondary icon-action" data-pm-detail="' + id + '" title="详情" aria-label="详情"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-eye"/></svg></button>' +
      '<button type="button" class="secondary icon-action" data-pm-check="' + id + '" title="' + (item.status === "disconnected" ? "重连" : "校验") + '" aria-label="' + (item.status === "disconnected" ? "重连" : "校验") + '"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-' + (item.status === "disconnected" ? "refresh" : "check") + '"/></svg></button>' +
      (item.status === "disconnected"
        ? ""
        : '<button type="button" class="secondary icon-action" data-pm-disconnect="' + id + '" title="断开" aria-label="断开"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-power"/></svg></button>') +
      '<button type="button" class="secondary icon-action" data-pm-edit="' + id + '" title="编辑" aria-label="编辑"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-edit"/></svg></button>' +
      '<button type="button" class="danger icon-action" data-confirm-delete data-delete-label="删除连接" data-pm-delete="' + id + '" title="删除连接" aria-label="删除连接"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-trash"/></svg></button>';
    return C.record({
      id: "pm-" + item.id,
      icon: "lock",
      title: item.name,
      pill: meta.name,
      corner: statusBadge(item),
      facts: facts,
      extra: extra,
      actions: actions,
      manage: "pm:" + item.id,
    });
  }

  function connectionsSectionHtml() {
    if (state.loadError) {
      return C.section("密码管理器连接", "", '<p class="callout danger" role="alert">' + esc(state.loadError) + "</p>");
    }
    if (!state.loaded) {
      return C.section("密码管理器连接", "", C.emptyState("正在加载", "马上就好"));
    }
    var tipRow =
      '<div class="pm-sec-hint"><span class="subtle">1Password / Bitwarden 真实连接校验</span>' +
      infoTipHtml("凭据以 enc1 加密存储，列表不出现密钥；出站仅允许 HTTPS 公网地址并逐跳校验重定向") +
      "</div>";
    var alert = state.vaultReady
      ? ""
      : '<p class="callout danger" role="alert">未配置加密密钥 VAULT_KEY，暂时无法保存凭据</p>';
    var cards = state.connections.length
      ? C.cardList(state.connections.map(connectionCardHtml).join(""))
      : C.emptyState("暂无连接", "点右上方「添加」连接密码管理器");
    return C.section(
      "密码管理器连接",
      "",
      tipRow + alert + cards
    );
  }

  function render() {
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<a class="page-tab" href="/vault">保险库</a>' +
      '<a class="page-tab" href="/vault/totp">验证码</a>' +
      '<button class="page-tab" type="button" role="tab" aria-selected="true">密码管理器</button>' +
      "</div>" +
      '<div class="page-head-actions"><button type="button" class="add-button" data-action="vault-picker"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-plus"/></svg>添加</button></div></div>';
    mountPage(
      C.layout(
        head +
        '<div class="stack">' +
        connectionsSectionHtml() +
        "</div>"
      )
    );
  }

  function load() {
    if (state.loading) return;
    state.loading = true;
    state.loadError = "";
    render();
    C.api("GET", API_BASE)
      .then(function (res) {
        state.loading = false;
        if (res.data && res.data.ok && Array.isArray(res.data.connections)) {
          state.connections = res.data.connections;
          state.vaultReady = res.data.vault_ready !== false;
          state.loaded = true;
        } else {
          state.loadError = (res.data && res.data.error) || "连接列表加载失败，请刷新重试";
        }
        render();
      })
      .catch(function () {
        state.loading = false;
        state.loadError = "连接列表加载失败，请刷新重试";
        render();
      });
  }

  function findConn(id) {
    for (var i = 0; i < state.connections.length; i++) {
      if (state.connections[i].id === id) return state.connections[i];
    }
    return null;
  }

  function providerSegHtml(current, disabled) {
    return (
      '<div class="segmented" role="group" aria-label="类型">' +
      PROVIDERS.map(function (p) {
        return (
          '<button type="button" class="segment" data-pm-seg="' +
          esc(p.id) +
          '" aria-pressed="' +
          (current === p.id ? "true" : "false") +
          '"' +
          (disabled ? " disabled" : "") +
          ">" +
          esc(p.name) +
          "</button>"
        );
      }).join("") +
      '</div><input type="hidden" name="provider" value="' +
      esc(current) +
      '" />'
    );
  }

  function applyProviderHints(form, providerId) {
    form.querySelectorAll("[data-bw]").forEach(function (el) { el.hidden = providerId !== "bitwarden"; });
    form.querySelector("[data-op]").hidden = providerId === "bitwarden";
    var meta = providerMeta(providerId);
    var urlInput = form.querySelector('[name="base_url"]');
    var credInput = form.querySelector('[name="credential"]');
    var credLabel = form.querySelector("[data-pm-cred-label]");
    var hintEl = form.querySelector("[data-pm-provider-hint]");
    if (urlInput && !urlInput.value) urlInput.placeholder = meta.urlPlaceholder;
    if (credInput) credInput.placeholder = meta.credPlaceholder;
    if (credLabel) credLabel.textContent = meta.credLabel;
    if (hintEl) hintEl.textContent = meta.hint;
  }

  function openConnectDialog(defaultProvider, item) {
    var editing = !!item;
    var providerId = editing ? item.provider : (defaultProvider || "1password");
    var meta = providerMeta(providerId);
    var bodyHtml =
      '<div class="tag-field"><span>类型</span>' +
      providerSegHtml(providerId, editing) +
      "</div>" +
      '<p class="subtle field-hint" data-pm-provider-hint>' + esc(meta.hint) + "</p>" +
      '<label>名称<input name="name" maxlength="60" autocomplete="off" value="' + esc(editing ? item.name : meta.name) + '" /></label>' +
      '<label>服务地址（HTTPS）<input name="base_url" maxlength="500" autocomplete="off" placeholder="' + esc(meta.urlPlaceholder) + '" value="' + esc(editing ? item.base_url : "") + '" /></label>' +
      '<label data-bw>客户端 ID<input name="client_id" data-secret-input autocomplete="off" placeholder="user.… / organization.… / 机器账号 ID" /></label>' +
      '<label data-bw>客户端密钥<input name="client_secret" data-secret-input autocomplete="off" placeholder="' + (editing ? "两项留空保留原凭据" : "输入密钥或粘贴完整令牌") + '" /></label>' +
      '<span data-bw class="subtle" role="status" data-split></span>' +
      '<button hidden type="button" class="secondary" data-reconfigure>重新配置</button>' +
      '<label data-op><span data-pm-cred-label>' + esc(meta.credLabel) + '</span>' +
      '<input name="credential" data-secret-input maxlength="4096" autocomplete="off" placeholder="' + esc(editing ? "留空保持原凭据" : meta.credPlaceholder) + '" /></label>' +
      '<label>备注<textarea name="note" rows="2" maxlength="300">' + esc(editing ? item.note : "") + "</textarea></label>";

    var ctrl = C.openFormDialog({
      title: editing ? "编辑连接" : "连接密码管理器",
      bodyHtml: bodyHtml,
      submitLabel: editing ? "保存并校验" : "校验并连接",
      onSubmit: function (c) {
        var provider = C.val(c, "provider") || providerId;
        var name = C.val(c, "name");
        var baseUrl = C.val(c, "base_url");
        var credential = C.val(c, "credential");
        var note = C.val(c, "note");
        if (!name) { c.setError("请填写名称"); return; }
        if (!baseUrl) { c.setError("请填写 HTTPS 服务地址"); return; }
        if (provider !== "bitwarden" && !editing && !credential) { c.setError("请填写凭据"); return; }
        var payload = { name: name, base_url: baseUrl, note: note };
        if (!editing) payload.provider = provider;
        if (provider === "bitwarden") {
          var id = C.val(c, "client_id"), secret = C.val(c, "client_secret");
          if (!editing || id || secret) {
            if (!id || !secret) return c.setError("请分别填写客户端 ID 和客户端密钥");
            payload.client_id = id;
            payload.client_secret = secret;
          }
          payload.verify = true;
        } else if (credential) payload.credential = credential;
        c.setBusy(true);
        var req = editing
          ? C.api("PATCH", API_BASE + "/" + encodeURIComponent(item.id), payload)
          : C.api("POST", API_BASE, payload);
        req.then(function (res) {
          c.setBusy(false);
          if (res.data && res.data.ok) {
            c.close();
            C.toast(editing ? "已保存并通过校验" : "已连接并通过校验");
            load();
          } else {
            ctrl.form.querySelector("[data-reconfigure]").hidden = false;
            c.setError((res.data && res.data.error) || "校验失败，请检查地址与凭据");
            ctrl.form.querySelector(".modal-error").scrollIntoView({block:"nearest"});
          }
        }).catch(function () {
          c.setBusy(false);
          form.querySelector("[data-reconfigure]").hidden = false;
          c.setError("网络异常，请重试");
          form.querySelector(".modal-error").scrollIntoView({block:"nearest"});
        });
      },
    });

    var form = ctrl.form;
    applyProviderHints(form, providerId);
    if (editing) form.elements.credential.placeholder = "留空保持原凭据";
    form.querySelector("[data-reconfigure]").onclick = function () {
      ctrl.setError("");
      form.elements.base_url.focus();
      form.elements.base_url.select();
    };
    form.addEventListener("paste", function (event) {
      if (!event.target.closest("[data-bw]") || !event.clipboardData) return;
      var raw = event.clipboardData.getData("text").trim();
      var token = /^0\.([a-f0-9-]{36})\.([^:\s]+):\S+$/i.exec(raw);
      var id = /(?:client[ _-]?id|客户端\s*ID)["']?\s*[:：=]?\s*["']?((?:(?:user|organization)\.)?[a-f0-9-]{36})/i.exec(raw);
      var key = /(?:client[ _-]?secret|客户端密钥)["']?\s*[:：=]?\s*["']?([^\s"',}]+)/i.exec(raw);
      var pair = /^((?:(?:user|organization)\.)?[a-f0-9-]{36})(?:\s+([^\s]+))?$/i.exec(raw);
      if (pair && !pair[2] && event.target.name === "client_secret" && !raw.includes(".")) {
        form.querySelector("[data-split]").textContent = "已粘贴密钥，请确认客户端 ID";
        return;
      }
      var client = token || id || pair;
      var secret = token ? token[2] : key ? key[1] : pair && pair[2];
      var status = form.querySelector("[data-split]");
      if (!client && !key) {
        status.textContent = "未识别成对凭据，请分开填写客户端 ID 和客户端密钥";
        if (/\s|^0\./.test(raw)) event.preventDefault();
        return;
      }
      event.preventDefault();
      if (client) form.elements.client_id.value = client[1];
      if (secret) form.elements.client_secret.value = secret;
      status.textContent = client && secret ? "已拆分客户端 ID 和客户端密钥" : client ? "已识别客户端 ID，请补充密钥" : "已识别密钥，请补充客户端 ID";
    });
    ctrl.form.addEventListener("click", function (event) {
      var seg = event.target instanceof Element ? event.target.closest("[data-pm-seg]") : null;
      if (!seg || seg.disabled) return;
      var chosen = seg.getAttribute("data-pm-seg");
      ctrl.form.querySelectorAll("[data-pm-seg]").forEach(function (peer) {
        peer.setAttribute("aria-pressed", peer === seg ? "true" : "false");
      });
      var hidden = ctrl.form.querySelector('input[name="provider"]');
      if (hidden) hidden.value = chosen;
      var nameInput = ctrl.form.querySelector('[name="name"]');
      if (nameInput && !editing && (nameInput.value === "1Password" || nameInput.value === "Bitwarden")) {
        nameInput.value = providerMeta(chosen).name;
      }
      applyProviderHints(ctrl.form, chosen);
    });
  }

  function openDetail(item) {
    var ctrl = C.openManageDialog({
      size: "sm",
      title: item.name,
      bodyHtml:
        C.manageInfoHead({ icon: "lock", title: item.name, sub: providerMeta(item.provider).name + " · 详情" }) +
        C.credentialNotice() +
        '<dl class="kv">' +
        "<div><dt>状态</dt><dd>" + statusBadge(item) + "</dd></div>" +
        "<div><dt>地址</dt><dd>" + copyBlockHtml(item.base_url) + "</dd></div>" +
        '<div><dt>凭据</dt><dd data-pm-cred-slot="1">正在读取</dd></div>' +
        (item.last_check_at ? "<div><dt>最近校验</dt><dd>" + esc(C.formatMinute(item.last_check_at)) + "</dd></div>" : "") +
        (item.last_error ? "<div><dt>最近错误</dt><dd>" + esc(item.last_error) + "</dd></div>" : "") +
        (item.note ? "<div><dt>备注</dt><dd>" + esc(item.note) + "</dd></div>" : "") +
        "</dl>",
    });
    C.api("GET", API_BASE + "/" + encodeURIComponent(item.id) + "/detail")
      .then(function (res) {
        var slot = ctrl.bodyEl.querySelector("[data-pm-cred-slot]");
        if (!slot || !slot.isConnected) return;
        if (res.data && res.data.ok && res.data.connection && typeof res.data.connection.credential === "string") {
          var row = res.data.connection;
          slot.innerHTML = row.client_id ? "客户端 ID" + copyBlockHtml(row.client_id) + "客户端密钥" + copyBlockHtml(row.client_secret) : copyBlockHtml(row.credential);
        } else {
          slot.textContent = (res.data && res.data.error) || "读取失败";
        }
      })
      .catch(function () {
        var slot = ctrl.bodyEl.querySelector("[data-pm-cred-slot]");
        if (slot && slot.isConnected) slot.textContent = "网络异常，读取失败";
      });
  }

  function runCheck(item, btn) {
    if (btn) btn.disabled = true;
    C.api("POST", API_BASE + "/" + encodeURIComponent(item.id) + "/check")
      .then(function (res) {
        if (btn) btn.disabled = false;
        if (res.data && res.data.ok) C.toast("校验通过，已连接");
        else C.toast((res.data && res.data.error) || "校验失败", "danger");
        load();
      })
      .catch(function () {
        if (btn) btn.disabled = false;
        C.toast("网络异常，请重试", "danger");
      });
  }

  function runDisconnect(item) {
    C.api("POST", API_BASE + "/" + encodeURIComponent(item.id) + "/disconnect")
      .then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("已断开连接");
          load();
        } else {
          C.toast((res.data && res.data.error) || "断开失败", "danger");
        }
      })
      .catch(function () { C.toast("网络异常，请重试", "danger"); });
  }

  function runDelete(item) {
    C.api("DELETE", API_BASE + "/" + encodeURIComponent(item.id))
      .then(function (res) {
        if (res.data && res.data.ok) {
          C.toast("已删除连接");
          load();
        } else {
          C.toast((res.data && res.data.error) || "删除连接失败，连接仍保留", "danger");
        }
      })
      .catch(function () { C.toast("网络异常，请重试", "danger"); });
  }

  function onClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var infoBtn = target.closest("[data-pm-info]");
    if (infoBtn) {
      C.toast(infoBtn.getAttribute("data-pm-info") || "");
      return;
    }
    if (target.closest('[data-action="vault-picker"]')) {
      C.vaultPicker(function (kind) {
        if (kind === "connection") openConnectDialog("1password", null);
      });
      return;
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      var manageKey = zone.getAttribute("data-manage") || "";
      if (manageKey.indexOf("pm:") === 0) {
        var mitem = findConn(manageKey.slice(3));
        if (mitem) openDetail(mitem);
      }
      return;
    }
    var detailBtn = target.closest("[data-pm-detail]");
    if (detailBtn) {
      var ditem = findConn(detailBtn.getAttribute("data-pm-detail"));
      if (ditem) openDetail(ditem);
      return;
    }
    var checkBtn = target.closest("[data-pm-check]");
    if (checkBtn) {
      var citem = findConn(checkBtn.getAttribute("data-pm-check"));
      if (citem) runCheck(citem, checkBtn);
      return;
    }
    var discBtn = target.closest("[data-pm-disconnect]");
    if (discBtn) {
      var xitem = findConn(discBtn.getAttribute("data-pm-disconnect"));
      if (xitem) runDisconnect(xitem);
      return;
    }
    var editBtn = target.closest("[data-pm-edit]");
    if (editBtn) {
      var eitem = findConn(editBtn.getAttribute("data-pm-edit"));
      if (eitem) openConnectDialog(eitem.provider, eitem);
      return;
    }
    var delBtn = target.closest("[data-pm-delete]");
    if (delBtn) {
      var ritem = findConn(delBtn.getAttribute("data-pm-delete"));
      if (ritem) runDelete(ritem);
    }
  }

  var page = ownerPage;
  if (page) page.addEventListener("click", onClick);
  load();
  C.consumeVaultChoice(["connection"], function () { openConnectDialog("1password", null); });
})();
