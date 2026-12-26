/* 密码管理器独立页面（归保险库板块，规范路径 /vault/password-managers）。
   上方：1Password 与 Bitwarden 真实连接流程（HTTPS 地址 + 凭据 enc1 加密保存、
   保存当场真实请求校验、状态展示、断开/重连、详情全量可复制不打码、列表不出现密钥）。
   下方：原有外部指引目录（vault-guide.js 挂载到 [data-guide-root]）。 */
(function () {
  var C = window.HiveCommon;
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
      hint: "支持 Secrets Manager 访问令牌（0.id.secret:key）或自托管 Vaultwarden / Bitwarden Bearer 令牌",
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
      if (d.mode === "secrets_manager") return "Secrets Manager";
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
      '<button type="button" class="secondary" data-pm-detail="' + id + '">详情</button>' +
      '<button type="button" class="secondary" data-pm-check="' + id + '">' +
      (item.status === "disconnected" ? "重连" : "校验") +
      "</button>" +
      (item.status === "disconnected"
        ? ""
        : '<button type="button" class="secondary" data-pm-disconnect="' + id + '">断开</button>') +
      '<button type="button" class="secondary" data-pm-edit="' + id + '">编辑</button>' +
      '<button type="button" class="danger" data-confirm-delete data-pm-delete="' + id + '">删除</button>';
    return C.record({
      id: "pm-" + item.id,
      icon: "lock",
      title: item.name,
      pill: meta.name,
      corner: statusBadge(item),
      facts: facts,
      extra: extra,
      actions: actions,
      manage: null,
    });
  }

  function quickSlotHtml(provider) {
    return (
      '<article class="record pm-empty-slot">' +
      '<div class="record-info">' +
      '<div class="record-head">' +
      '<h3 class="record-name">' + esc(provider.name) + "</h3>" +
      infoTipHtml(provider.hint) +
      '<span class="record-corner">' + C.badge("未连接") + "</span>" +
      "</div>" +
      '<p class="subtle pm-slot-sub">填 HTTPS 地址与令牌后当场校验</p>' +
      "</div>" +
      '<div class="card-actions">' +
      '<button type="button" class="add-button pm-connect-btn" data-pm-add="' + esc(provider.id) + '">连接 ' + esc(provider.name) + "</button>" +
      "</div>" +
      "</article>"
    );
  }

  function connectionsSectionHtml() {
    var addBtn =
      '<button type="button" class="add-button edge-add-conn" data-pm-add="1password"' +
      (state.vaultReady ? "" : " disabled") +
      ">添加连接</button>";
    if (state.loadError) {
      return C.section("密码管理器连接", "", '<p class="callout danger" role="alert">' + esc(state.loadError) + "</p>", addBtn);
    }
    if (!state.loaded) {
      return C.section("密码管理器连接", "", C.emptyState("正在加载", "马上就好"), addBtn);
    }
    var tipRow =
      '<div class="pm-sec-hint"><span class="subtle">1Password / Bitwarden 真实连接校验</span>' +
      infoTipHtml("凭据以 enc1 加密存储，列表不出现密钥；出站仅允许 HTTPS 公网地址并逐跳校验重定向") +
      "</div>";
    var alert = state.vaultReady
      ? ""
      : '<p class="callout danger" role="alert">未配置加密密钥 VAULT_KEY，暂时无法保存凭据</p>';
    var cards = state.connections.map(connectionCardHtml);
    PROVIDERS.forEach(function (provider) {
      var exists = state.connections.some(function (c) { return c.provider === provider.id; });
      if (!exists) cards.push(quickSlotHtml(provider));
    });
    return C.section(
      "密码管理器连接",
      "",
      tipRow + alert + '<div class="pm-cards">' + cards.join("") + "</div>",
      addBtn
    );
  }

  function render() {
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<a class="page-tab" href="/vault">保险库</a>' +
      '<a class="page-tab" href="/vault/totp">验证码</a>' +
      '<button class="page-tab" type="button" role="tab" aria-selected="true">密码管理器</button>' +
      "</div>" +
      '<div class="page-head-actions"></div></div>';
    var guideSection =
      '<div class="pm-guide-wrap">' +
      '<h2 class="pm-guide-title">指引目录</h2>' +
      '<div data-guide-root></div>' +
      "</div>";
    C.mount(
      C.layout(
        head +
        '<div class="stack">' +
        connectionsSectionHtml() +
        guideSection +
        "</div>"
      )
    );
    if (window.HiveVaultGuide && window.HiveVaultGuide.afterRender) {
      window.HiveVaultGuide.afterRender(true);
    }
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
          state.loadError = (res.data && res.data.error) || "连接列表加载失败";
        }
        render();
      })
      .catch(function () {
        state.loading = false;
        state.loadError = "连接列表加载失败";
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
      '<label><span data-pm-cred-label>' + esc(meta.credLabel) + '</span>' +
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
        if (!editing && !credential) { c.setError("请填写凭据"); return; }
        var payload = { name: name, base_url: baseUrl, note: note };
        if (!editing) payload.provider = provider;
        if (credential) payload.credential = credential;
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
            c.setError((res.data && res.data.error) || "校验失败，请检查地址与凭据");
          }
        }).catch(function () {
          c.setBusy(false);
          c.setError("网络异常，请重试");
        });
      },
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
          slot.innerHTML = copyBlockHtml(res.data.connection.credential);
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
          C.toast((res.data && res.data.error) || "删除失败", "danger");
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
    var addBtn = target.closest("[data-pm-add]");
    if (addBtn) {
      openConnectDialog(addBtn.getAttribute("data-pm-add") || "1password", null);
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

  var page = document.getElementById("page");
  if (page) page.addEventListener("click", onClick);
  load();
})();
