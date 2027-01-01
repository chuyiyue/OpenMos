/* 系统设置「对接 Skill」分区：面板按最新工具、权限与资源自动生成的
   接入说明在这里管——全局版状态、生成/重新生成、预览/复制/下载与
   规则层编辑。每个 Agent 的专属版在该 Agent 的概览页管，Skills 板块
   只存外部/手写 Skill，三者不要混。 */
(function () {
  var C = window.HiveCommon;
  var panel = document.getElementById("auto-skill-panel");
  if (!C || !panel) return;
  var host = panel.querySelector(".settings-section-content");
  if (!host) return;

  var state = { loading: true, error: "", status: null, busy: false };

  function kv(label, html) {
    return "<div><dt>" + C.escapeHtml(label) + "</dt><dd>" + html + "</dd></div>";
  }
  function field(label, inner) {
    return "<label><span>" + C.escapeHtml(label) + "</span>" + inner + "</label>";
  }
  function area(name, value, rows) {
    return '<textarea data-field="' + name + '" name="' + name + '" rows="' + rows + '">' + C.escapeHtml(value) + "</textarea>";
  }
  function authRedirect(status) {
    if (status !== 401) return false;
    location.assign("/login");
    return true;
  }
  function badge(item) {
    if (!item || !item.exists) return '<span class="badge">未生成</span>';
    if (item.stale) return '<span class="badge">已过期</span>';
    return '<span class="badge">最新</span>';
  }
  function scopeLine(item) {
    if (!item) return "";
    if (!item.exists) return "还没有生成，点「生成对接 Skill」后外部 AI 接入即知办事流程";
    var parts = [];
    if (item.generated_at) parts.push("上次生成 " + C.formatMinute(item.generated_at));
    parts.push("含 " + (item.tool_count || 0) + " 个工具");
    if (item.version) parts.push("版本 " + item.version);
    if (item.stale && item.stale_reason) parts.push("过期原因：" + item.stale_reason);
    return parts.join(" · ");
  }

  function render() {
    var head =
      '<div class="record-head"><h3 class="record-name">对接 Skill' +
      '<span class="agenda-hint" tabindex="0" role="note" data-hint="与 Skills 板块的外部 Skill 不同：对接 Skill 由面板按最新工具与权限自动生成，MCP 握手自动注入摘要；每个 Agent 专属版在该 Agent 概览查看与生成" aria-label="与 Skills 板块的外部 Skill 不同：对接 Skill 由面板按最新工具与权限自动生成，MCP 握手自动注入摘要；每个 Agent 专属版在该 Agent 概览查看与生成">i</span>' +
      "</h3>" +
      (state.status ? badge(state.status.global) : "") +
      "</div>" +
      '<p class="subtle">按最新工具与权限自动生成接入说明，每个 Agent 的专属版在该 Agent 概览查看与生成</p>';
    var body;
    if (state.loading) {
      body = '<p class="subtle">正在读取对接 Skill 状态</p>';
    } else if (state.error || !state.status) {
      body = '<p class="callout danger" role="alert">' + C.escapeHtml(state.error || "暂时无法读取对接 Skill 状态") + "</p>";
    } else {
      var status = state.status;
      var summary = status.summary || {};
      var line = scopeLine(status.global);
      if (summary.generated_count) {
        line += " · 共 " + summary.generated_count + " 份（全局 + 各 Agent）";
        if (summary.stale_count) line += "，其中 " + summary.stale_count + " 份已过期";
      }
      body = '<p class="subtle">' + C.escapeHtml(line) + "</p>";
      var reasons = (summary.stale_reasons || []).filter(Boolean);
      if (summary.stale_count && reasons.length) {
        body += '<p class="callout warn" role="status">过期原因：' + C.escapeHtml(reasons.join("；")) + "，点「生成对接 Skill」刷新全部</p>";
      }
    }
    var globalItem = state.status ? state.status.global : null;
    var hasContent = !!(globalItem && globalItem.exists && globalItem.content);
    host.innerHTML =
      head + body +
      '<div class="row-actions">' +
      '<button type="button" data-auto-action="generate"' + (state.busy ? ' disabled aria-busy="true"' : "") + ">" +
      (state.busy ? "正在生成" : "生成对接 Skill") + "</button>" +
      '<button type="button" class="secondary" data-auto-action="preview"' + (hasContent ? "" : " disabled") + ">预览全局版</button>" +
      '<button type="button" class="secondary" data-auto-action="copy"' + (hasContent ? "" : " disabled") + ">复制全文</button>" +
      '<button type="button" class="secondary" data-auto-action="download"' + (hasContent ? "" : " disabled") + ">下载 SKILL.md</button>" +
      '<button type="button" class="secondary" data-auto-action="rules">编辑规则层</button>' +
      "</div>";
  }

  function load() {
    return C.api("GET", "/api/auto-skill/status")
      .then(function (result) {
        if (authRedirect(result.status)) return;
        if (result.data && result.data.ok === true) {
          state.status = result.data;
          state.error = "";
        } else {
          state.error = (result.data && result.data.error) || "暂时无法读取对接 Skill 状态";
        }
      })
      .catch(function () {
        state.error = "暂时无法读取对接 Skill 状态";
      })
      .then(function () {
        state.loading = false;
        render();
      });
  }

  function download(name, content) {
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

  function generate(scope) {
    if (state.busy) return;
    state.busy = true;
    render();
    C.api("POST", "/api/auto-skill/generate", { scope: scope || "all" })
      .then(function (result) {
        state.busy = false;
        if (authRedirect(result.status)) return;
        if (!result.data || result.data.ok !== true) {
          C.toast((result.data && result.data.error) || "生成对接 Skill 失败，请重试", "danger");
          render();
          return;
        }
        if (result.data.status) {
          state.status = result.data.status;
          state.loading = false;
          state.error = "";
        }
        var count = (result.data.generated || []).length;
        C.toast(count > 1 ? "已生成对接 Skill，共 " + count + " 份" : "已生成对接 Skill");
        C.closeCurrentOverlay();
        render();
      })
      .catch(function () {
        state.busy = false;
        C.toast("网络异常，请重试", "danger");
        render();
      });
  }

  function copyGlobal() {
    var item = state.status && state.status.global;
    if (item && item.content) {
      C.copyText(item.content).then(
        function () { C.toast("已复制对接 Skill 全文"); },
        function () { C.toast("复制失败", "danger"); }
      );
    } else C.toast("这份对接 Skill 还没有生成", "danger");
  }

  function openPreview() {
    var item = state.status && state.status.global;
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
        C.manageInfoHead({ icon: "puzzle", title: item.skill_name, sub: "全局版" }) +
        '<dl class="kv">' +
        kv("状态", badge(item) + (item.stale_reason ? " " + C.escapeHtml(item.stale_reason) : "")) +
        kv("生成时间", C.escapeHtml(item.generated_at ? C.formatMinute(item.generated_at) : "未生成")) +
        kv("工具数量", String(item.tool_count || 0) + " 个") +
        (item.version ? kv("版本", C.escapeHtml(item.version)) : "") +
        "</dl>" +
        '<p class="subtle">自动层由面板生成，手改无效；办事规矩在规则层编辑，保存后自动重新生成</p>' +
        '<pre class="file-preview-text">' + C.escapeHtml(item.content) + "</pre>" +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-auto-action="copy">复制全文</button>' +
        '<button type="button" class="secondary" data-auto-action="download">下载 SKILL.md</button>' +
        '<button type="button" data-auto-action="generate-global">重新生成</button>' +
        "</div>",
    });
    ctrl.dialog.addEventListener("click", onAction);
  }

  function openRules() {
    var rules = state.status && state.status.rules ? state.status.rules : { content: "", default_content: "" };
    var ctrl = C.openFormDialog({
      title: "编辑规则层",
      size: "md",
      bodyHtml:
        '<p class="subtle">规则层是生成内容里唯一手写的部分，保存后自动拼进全部对接 Skill 并重新生成</p>' +
        field("办事规矩", area("auto_rules", rules.content || "", 8)) +
        '<div class="manage-actions">' +
        '<button type="button" class="secondary" data-auto-action="rules-default">恢复草稿</button>' +
        '<button type="button" class="danger" data-auto-action="rules-clear">清空规则层</button>' +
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
              state.status = result.data.status;
              state.loading = false;
              state.error = "";
            }
            C.toast(result.data.regenerated ? "已保存规则层并重新生成 " + result.data.regenerated + " 份" : "已保存规则层");
            dialogCtrl.close();
            render();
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
      var button = target.closest("[data-auto-action]");
      if (!button) return;
      var action = button.getAttribute("data-auto-action");
      if (action === "rules-default") {
        var input = ctrl.form.querySelector('[data-field="auto_rules"]');
        if (input) input.value = rules.default_content || "";
      } else if (action === "rules-clear") {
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
              if (result.data.status) state.status = result.data.status;
              C.toast("已清空规则层");
              ctrl.close();
              render();
            })
            .catch(function () { C.toast("网络异常，请重试", "danger"); });
        });
      }
    });
  }

  function onAction(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var button = target.closest("[data-auto-action]");
    if (!button || button.disabled) return;
    var action = button.getAttribute("data-auto-action");
    if (action === "generate") generate("all");
    else if (action === "generate-global") generate("global");
    else if (action === "preview") openPreview();
    else if (action === "copy") copyGlobal();
    else if (action === "download") {
      var item = state.status && state.status.global;
      if (item && item.content) download(item.skill_name, item.content);
      else C.toast("这份对接 Skill 还没有生成", "danger");
    } else if (action === "rules") openRules();
  }

  host.addEventListener("click", onAction);
  render();
  load();
})();
