(function () {
  "use strict";

  var C = window.HiveCommon;
  var esc = C.escapeHtml;
  var base = "/api/vault/auth/";
  var currentRoot;

  async function request(method, url, body) {
    var response = await C.api(method, url, body);
    if (!response.data.ok) {
      var error = new Error(response.data.error || "请求失败，请重试");
      error.state = response.data.state;
      throw error;
    }
    return response.data;
  }

  function button(label, type) {
    return '<button type="' + (type || "button") + '" class="secondary">' + label + "</button>";
  }

  function status(element, label, detail, kind) {
    element.innerHTML = C.badge(label, kind) + (detail ? " " + esc(detail) : "");
  }

  function caption(label, hint) {
    return '<span class="cm-caption">' + label + ' <span class="cm-i" tabindex="0" role="img" aria-label="' +
      esc(hint) + '" data-cm-hint="' + esc(hint) + '">i</span></span>';
  }

  async function settings(trigger, onChanged) {
    trigger.disabled = true;
    trigger.textContent = "加载中…";
    try {
      var config = await request("GET", base + "settings");
      var panel = C.openSidePanel({
        title: "Auth 设置",
        bodyHtml: '<form class="form-grid vault-auth-settings">' +
          '<label>' + caption("Auth 地址", "填写主域名即可，保存时统一使用 HTTPS") +
          '<input name="address" autocomplete="off" spellcheck="false" placeholder="auth.example.com" value="' + esc(config.endpoint || "") + '"></label>' +
          '<label>' + caption("MCP 令牌", "完整令牌以明文显示，请妥善保管") +
          '<textarea name="token" class="mono" rows="3" autocomplete="off" spellcheck="false" data-1p-ignore="true">' +
          esc(config.token || "") + '</textarea></label>' +
          '<div class="manage-actions"><button type="submit">保存</button>' +
          button("复制") + button("测试") + '<button type="button" class="danger">断开</button></div>' +
          '<div role="status"></div></form>',
      });
      var form = panel.dialog.querySelector("form");
      var address = form.elements.namedItem("address");
      var token = form.elements.namedItem("token");
      var feedback = form.querySelector('[role="status"]');
      var buttons = Array.from(form.querySelectorAll("button"));
      var copy = buttons[1], test = buttons[2], disconnect = buttons[3];
      var busy = false;

      function sync() {
        var changed = address.value !== (config.endpoint || "") || token.value !== (config.token || "");
        buttons.forEach(function (item) { item.disabled = busy; });
        copy.disabled = busy || !token.value;
        test.disabled = busy || !config.configured || !config.token || changed;
        disconnect.disabled = busy || !config.configured;
      }

      async function run(label, action) {
        busy = true;
        sync();
        status(feedback, label + "中…");
        try {
          status(feedback, "完成", await action());
        } catch (error) {
          status(feedback, "失败", error.message, "danger");
        } finally {
          busy = false;
          sync();
        }
      }

      form.addEventListener("input", sync);
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        if (busy) return;
        run("保存", async function () {
          var saved = await request("PUT", base + "settings", { address: address.value, token: token.value });
          address.value = saved.endpoint;
          token.value = token.value.trim();
          config = { configured: true, endpoint: address.value, token: token.value };
          if (currentRoot && currentRoot.isConnected) loadPanel(currentRoot);
          if (onChanged) onChanged();
          return "连接已保存，可测试 Auth";
        });
      });
      copy.addEventListener("click", function () {
        run("复制", async function () {
          await C.copyText(token.value);
          return "令牌已复制";
        });
      });
      test.addEventListener("click", function () {
        run("测试", async function () {
          var result = await request("POST", base + "test");
          return "连接成功，可访问 " + result.count + " 个数据源";
        });
      });
      disconnect.addEventListener("click", async function () {
        if (!await C.askConfirm({
          title: "断开 Auth",
          text: "只删除 OpenMos 保存的地址和令牌，Auth 中的数据会保留",
          confirmLabel: "断开",
          danger: true,
        })) return;
        await run("断开", async function () {
          await request("DELETE", base + "settings");
          config = { configured: false };
          address.value = token.value = "";
          if (currentRoot && currentRoot.isConnected) loadPanel(currentRoot);
          if (onChanged) onChanged();
          return "连接已断开";
        });
      });
      if (config.configured && !config.token) status(feedback, "令牌无法读取", "请检查保险库密钥后重新保存令牌", "danger");
      sync();
    } catch (error) {
      C.toast(error.message, "danger");
    } finally {
      trigger.disabled = false;
      trigger.textContent = "设置";
    }
  }

  function sourceLabel(row, index, count) {
    if (!row.name.includes("@")) return row.name;
    var number = index + 1;
    if (row.type === "kv" && row.mode === "mirror") {
      return "镜像数据源" + (count > 1 ? " " + number : "");
    }
    return "数据源 " + number;
  }

  function card(entry, legacy) {
    var article = document.createElement("article");
    var issuer = esc(entry.issuer || "未命名");
    var account = esc(entry.account);
    var tags = legacy ? [] : entry.tags;
    article.className = "totp-card totp-card-main";
    article.innerHTML = '<div><div class="totp-card-top"><h3 title="' + issuer + '">' + issuer + '</h3>' +
      C.badge(legacy ? "TOTP" : entry.type.toUpperCase()) + '</div>' +
      '<div class="subtle totp-account" title="' + account + '">' + account + "</div></div>" +
      '<div class="totp-tags">' + tags.map(function (tag) { return C.badge(tag); }).join("") + "</div>" +
      '<div class="totp-output" role="status">' + C.badge("待取码") + '</div>' +
      '<div class="manage-actions">' + button("取码") + button("复制") + "</div>";
    var output = article.querySelector('[role="status"]');
    var buttons = article.querySelectorAll("button");
    var expire;

    async function read(copy) {
      clearInterval(expire);
      buttons.forEach(function (item) { item.disabled = true; });
      status(output, "取码中…");
      try {
        var code;
        if (legacy) {
          var result = await request("GET", "/api/vault/totp/codes?id=" + encodeURIComponent(entry.id));
          var local = result.entries[0];
          if (!local) throw new Error("遗留验证码不可用，请检查保险库密钥");
          code = { code: local.code, expires_in: local.remaining };
        } else {
          code = await request("POST", base + "code", { id: entry.id, source_id: entry.source_id });
        }
        output.innerHTML = '<div class="totp-code mono" aria-label="当前码">' + esc(code.code) + "</div>" +
          (code.next_code ? '<div>下一码 <span class="mono">' + esc(code.next_code) + "</span></div>" : "") +
          (code.counter != null ? '<div>计数 ' + esc(code.counter) + " · 取码不会推进计数</div>" : "") +
          '<span data-time class="subtle"></span>';
        var remaining = output.querySelector("[data-time]");
        var lifetime = code.expires_in;
        var deadline = Date.now() + (lifetime ?? 30) * 1000;
        function tick() {
          var seconds = Math.ceil((deadline - Date.now()) / 1000);
          if (!article.isConnected || seconds <= 0) {
            clearInterval(expire);
            status(output, "已收起");
          } else if (lifetime != null) {
            remaining.textContent = "剩余 " + seconds + " 秒";
          }
        }
        expire = setInterval(tick, 250);
        tick();
        if (copy) {
          await C.copyText(code.code);
          C.toast("验证码已复制");
        }
      } catch (error) {
        status(output, "取码或复制失败", error.message, "danger");
      } finally {
        buttons.forEach(function (item) { item.disabled = false; });
      }
    }

    buttons[0].addEventListener("click", function () { read(false); });
    buttons[1].addEventListener("click", function () { read(true); });
    return article;
  }

  function options(select, choices, first) {
    var value = select.value;
    select.replaceChildren(new Option(first, ""));
    choices.forEach(function (choice) { select.add(new Option(choice.label, choice.value)); });
    select.value = choices.some(function (choice) { return choice.value === value; }) ? value : "";
  }

  function loadPanel(root) {
    root.innerHTML = C.section("Auth 验证码", "",
      '<form class="vault-auth-filters"><label>数据源<select name="source_id"></select></label>' +
      '<label>标签<select name="tag"></select></label>' +
      '<label>搜索<input type="search" name="query" maxlength="200" placeholder="服务名或账号"></label>' +
      button("搜索", "submit") + '</form><div role="status" data-auth-status></div><div class="totp-grid" data-auth-entries></div>') +
      '<div data-legacy></div>';
    var form = root.querySelector("form");
    var source = form.elements.namedItem("source_id");
    var tag = form.elements.namedItem("tag");
    var feedback = root.querySelector("[data-auth-status]");
    var entries = root.querySelector("[data-auth-entries]");
    var legacy = root.querySelector("[data-legacy]");
    var tags = [];
    options(source, [], "全部");
    options(tag, [], "全部");

    function updateTags() {
      var values = new Set(tags.filter(function (row) {
        return !source.value || row.sourceId === source.value;
      }).map(function (row) { return row.tag; }));
      options(tag, Array.from(values).sort().map(function (value) { return { value: value, label: value }; }), "全部");
    }

    async function load() {
      var query = new URLSearchParams(new FormData(form));
      Array.from(form.elements).forEach(function (element) { element.disabled = true; });
      C.refreshSelects(form);
      entries.replaceChildren();
      status(feedback, "加载中…");
      try {
        var result = await request("GET", base + "entries?" + query);
        var choices = result.sources.map(function (row, index) {
          return { value: row.sourceId, label: sourceLabel(row, index, result.sources.length) };
        });
        var sources = new Map(choices.map(function (choice) { return [choice.value, choice.label]; }));
        options(source, choices, "全部");
        tags = result.tags;
        updateTags();
        result.entries.forEach(function (entry) {
          entries.append(card(entry, false));
        });
        if (result.truncated) {
          var names = result.truncated_sources.map(function (id) { return sources.get(id) || "Auth"; });
          status(feedback, "结果有截断", "已显示 " + result.entries.length + " / " + result.total +
            " 条，" + names.join("、") + " 的其余条目可按服务名或账号搜索");
        } else {
          status(feedback, "已连接", result.entries.length ? result.entries.length + " 条" : "无匹配条目，可调整筛选条件");
        }
      } catch (error) {
        var unconfigured = error.state === "not_configured";
        status(feedback, unconfigured ? "未配置" : "连接不可用", error.message, unconfigured ? "" : "danger");
      } finally {
        Array.from(form.elements).forEach(function (element) { element.disabled = false; });
        C.refreshSelects(form);
      }
    }

    source.addEventListener("change", function () { updateTags(); load(); });
    tag.addEventListener("change", load);
    form.addEventListener("submit", function (event) { event.preventDefault(); load(); });
    load();
    legacy.innerHTML = C.section("遗留验证码", "", C.badge("加载中…"));
    request("GET", "/api/vault/totp").then(function (result) {
      legacy.innerHTML = C.section("遗留验证码", result.entries.length + " 条",
        '<div class="callout info">' + C.badge("只读") + " 仅管理员可取码</div>" +
        '<div class="totp-grid"></div>');
      result.entries.forEach(function (entry) {
        legacy.querySelector(".totp-grid").append(card(entry, true));
      });
    }).catch(function (error) {
      legacy.innerHTML = C.section("遗留验证码", "", esc(error.message));
    });
  }

  window.HiveVaultTotp = {
    // 连接配置页的 Auth 设置入口，弹窗与原来保险库页的一致。
    openSettings: function (trigger, onChanged) { settings(trigger, onChanged); },
    afterRender: function (active) {
      if (!active) {
        currentRoot = null;
        return;
      }
      var root = document.querySelector("[data-totp-root]");
      if (!root || root === currentRoot) return;
      var settingsButton = document.querySelector("[data-auth-settings]");
      if (settingsButton) settingsButton.addEventListener("click", function (event) {
        settings(event.currentTarget);
      });
      // Other vault sections render as their data arrives. Preserve the active
      // filters and in-flight Auth request across those parent renders.
      if (currentRoot) {
        root.replaceWith(currentRoot);
      } else {
        currentRoot = root;
        loadPanel(root);
      }
    },
  };
})();
