/* 存储空间：统一文件列表（产物/附件/备份/收集/分享用来源标签区分、
   可按标签筛选），用量只在侧栏底部展示、页内不再重复。文件收集管理
   收在右上角按钮打开的面板里，不与文件列表混排。 */
(function () {
  var C = window.HiveCommon;
  var state = {
    files: [], collections: [], used: 0, quota: 10 * 1024 * 1024 * 1024,
    filter: "all", error: "", busy: false,
  };
  var CATS = { backup: "备份", artifact: "产物", attachment: "附件", share: "分享", collect: "收集" };

  function fmtSize(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1048576).toFixed(1) + " MB";
    return (bytes / 1073741824).toFixed(2) + " GB";
  }
  function fmtTime(ms) {
    var d = new Date(ms);
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function page() { return document.getElementById("page"); }
  function esc(value) { return C.escapeHtml(value == null ? "" : String(value)); }

  function collectionMeta(task) {
    var meta = [];
    if (task.burned_at) meta.push("已焚毁 · 链接已销毁");
    else if (task.burn_after_upload) meta.push("上传后即焚");
    if (!task.enabled) meta.push("已停用");
    else if (task.expires_at && task.expires_at <= Date.now()) meta.push("已过期");
    meta.push(task.expires_at ? "有效期至 " + fmtTime(task.expires_at) : "永久有效");
    meta.push("已收 " + task.file_count + " 个 · " + fmtSize(task.total_bytes));
    meta.push("单文件 ≤ " + fmtSize(task.max_file_bytes));
    if (task.max_total_bytes) meta.push("总容量 ≤ " + fmtSize(task.max_total_bytes));
    if (task.max_files) meta.push("最多 " + task.max_files + " 个");
    if (task.has_password) meta.push("有访问密码");
    return meta.join(" · ");
  }

  function collectListHtml() {
    if (!state.collections.length) {
      return C.emptyState("还没有收集", "");
    }
    return '<div class="storage-list">' + state.collections.map(function (task) {
      var burned = Boolean(task.burned_at);
      return '<div class="storage-row collect-row" id="collect-' + task.id + '" data-collect-id="' + task.id + '">' +
        '<div class="storage-file"><span class="storage-name">' + esc(task.title) +
        (burned ? ' <span class="file-tag is-burned">已焚毁</span>'
          : task.burn_after_upload ? ' <span class="file-tag">上传后即焚</span>' : "") + "</span>" +
        (task.description ? '<span class="subtle">' + esc(task.description) + "</span>" : "") +
        '<span class="subtle">' + esc(collectionMeta(task)) + "</span></div>" +
        '<div class="storage-row-actions">' +
        (burned ? "" : '<button type="button" class="button secondary small" data-collect-act="link">链接与二维码</button>') +
        '<button type="button" class="button secondary small" data-collect-act="edit">编辑</button>' +
        (burned ? "" : '<button type="button" class="button secondary small" data-collect-act="toggle">' + (task.enabled ? "停用" : "启用") + "</button>") +
        '<button type="button" class="button secondary small" data-collect-act="rotate">' + (burned ? "轮换链接重新启用" : "轮换链接") + "</button>" +
        '<button type="button" class="button secondary small" data-collect-act="delete">删除</button>' +
        "</div></div>";
    }).join("") + "</div>";
  }

  function collectPanelHtml() {
    return '<div class="collect-panel">' +
      '<div class="collect-panel-head"><span class="subtle">' +
      (state.collections.length ? state.collections.length + " 个收集" : "") + "</span>" +
      '<button type="button" class="button" id="collect-create-btn">新建收集</button></div>' +
      collectListHtml() + "</div>";
  }

  var collectPanel = null;
  function paintCollectPanel() {
    if (!collectPanel) return;
    collectPanel.setBody(collectPanelHtml());
    bindCollect(collectPanel.dialog);
  }
  function openCollectPanel() {
    collectPanel = C.openSidePanel({
      title: "文件收集",
      bodyHtml: collectPanelHtml(),
      onClose: function () { collectPanel = null; },
    });
    bindCollect(collectPanel.dialog);
  }

  function paint() {
    var host = page();
    if (!host) return;
    var rows = state.files.filter(function (f) { return state.filter === "all" || f.category === state.filter; });
    var html = "";
    html += '<div class="storage-actions">' +
      '<div class="segmented" role="tablist" aria-label="来源">' +
      [["all", "全部"], ["artifact", "产物"], ["attachment", "附件"], ["backup", "备份"], ["collect", "收集"], ["share", "分享"]].map(function (item) {
        return '<button type="button" class="segment" data-filter="' + item[0] +
          '" aria-pressed="' + (state.filter === item[0]) + '">' + item[1] + "</button>";
      }).join("") + "</div>" +
      '<div class="storage-buttons">' +
      '<button type="button" class="button secondary" id="collect-open-btn">文件收集' +
      (state.collections.length ? "（" + state.collections.length + "）" : "") + "</button>" +
      '<label class="storage-cat">来源 <select id="storage-category">' +
      '<option value="attachment" selected>附件</option><option value="artifact">产物</option>' +
      '<option value="share">分享（7 天过期）</option>' +
      "</select></label>" +
      '<button type="button" class="button secondary" id="storage-upload-btn"' + (state.busy ? " disabled" : "") + ">上传文件</button>" +
      '<input type="file" id="storage-file" hidden />' +
      '<button type="button" class="button" id="storage-backup-btn"' + (state.busy ? " disabled" : "") + ">生成备份包</button>" +
      "</div></div>";

    if (state.error) html += '<p class="callout danger" role="alert">' + esc(state.error) + "</p>";
    if (!rows.length) {
      html += C.emptyState("还没有文件", "");
    } else {
      html += '<div class="storage-list">' + rows.map(function (f) {
        var meta = [fmtSize(f.size), fmtTime(f.created_at)];
        if (f.category === "collect") {
          if (f.collect_title) meta.push("来自收集「" + f.collect_title + "」");
          if (f.uploader_name) meta.push("上传者 " + f.uploader_name);
          if (f.uploader_note) meta.push("备注：" + f.uploader_note);
        }
        if (f.expires_at) meta.push("过期 " + fmtTime(f.expires_at));
        if (f.shared) meta.push("已分享至 " + fmtTime(f.share_expires_at));
        return '<div class="storage-row" data-id="' + f.id + '">' +
          '<div class="storage-file"><span class="storage-name">' + esc(f.name) +
          ' <span class="file-tag">' + esc(CATS[f.category] || f.category) + "</span></span>" +
          '<span class="subtle">' + esc(meta.join(" · ")) + "</span></div>" +
          '<div class="storage-row-actions">' +
          '<a class="button secondary small" href="/api/storage/files/' + f.id + '/download">下载</a>' +
          '<button type="button" class="button secondary small" data-act="share">分享</button>' +
          (f.shared ? '<button type="button" class="button secondary small" data-act="unshare">撤销分享</button>' : "") +
          '<button type="button" class="button secondary small" data-act="delete">删除</button>' +
          "</div></div>";
      }).join("") + "</div>";
    }
    host.innerHTML = html;
    bind();
    paintCollectPanel();
    var hash = String(location.hash || "").replace(/^#/, "");
    if (hash.indexOf("collect-") === 0 && !collectPanel) {
      openCollectPanel();
      var target = document.getElementById(hash);
      if (target) {
        target.classList.add("is-highlight");
        target.scrollIntoView({ block: "center" });
      }
    }
  }

  function load() {
    return Promise.all([
      C.api("GET", "/api/storage"),
      C.api("GET", "/api/storage/collections"),
    ]).then(function (results) {
      var result = results[0];
      if (result.data && result.data.ok) {
        state.files = result.data.files || [];
        state.used = result.data.used_bytes || 0;
        state.quota = result.data.quota_bytes || state.quota;
        state.error = "";
      } else {
        state.error = (result.data && result.data.error) || "存储空间加载失败";
      }
      var collections = results[1];
      if (collections.data && collections.data.ok) state.collections = collections.data.collections || [];
      paint();
    }).catch(function () { state.error = "存储空间加载失败"; paint(); });
  }

  function upload(file) {
    var category = document.getElementById("storage-category").value;
    state.busy = true; paint();
    var url = "/api/storage/upload?name=" + encodeURIComponent(file.name) + "&category=" + category +
      (category === "share" ? "&days=7" : "");
    fetch(url, { method: "POST", headers: { "content-type": file.type || "application/octet-stream" }, body: file })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        state.busy = false;
        if (data && data.ok) { C.toast("已上传 " + file.name); load(); }
        else { state.error = (data && data.error) || "上传失败"; paint(); }
      })
      .catch(function () { state.busy = false; state.error = "上传失败"; paint(); });
  }

  function showLinkDialog(task, url, backToPanel) {
    var qrHtml = "";
    try {
      if (window.OpenMosQR) qrHtml = window.OpenMosQR.toSvg(url, 6);
    } catch (error) { qrHtml = ""; }
    var ctrl = C.openManageDialog({
      title: "收集链接 · " + task.title,
      onClose: function () { if (backToPanel) openCollectPanel(); },
      bodyHtml:
        '<div class="collect-link">' +
        (qrHtml ? '<div class="collect-qr" aria-label="收集链接二维码">' + qrHtml + "</div>" : "") +
        '<label>收集链接<input type="text" id="collect-link-url" readonly value="' + esc(url) + '" /></label>' +
        '<p class="subtle">把链接或二维码发给对方，对方免登录即可上传' +
        (task.has_password ? "（需要访问密码）" : "") + "</p>" +
        '<div class="collect-dialog-actions">' +
        '<button type="button" class="button secondary" id="collect-link-copy">复制链接</button>' +
        (qrHtml ? '<button type="button" class="button secondary" id="collect-qr-download">下载二维码</button>' : "") +
        '<button type="button" class="button" id="collect-link-done">完成</button>' +
        "</div></div>",
    });
    var root = ctrl.dialog;
    root.querySelector("#collect-link-copy").addEventListener("click", function () {
      var input = root.querySelector("#collect-link-url");
      input.select();
      if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(function () { C.toast("链接已复制"); }, function () {});
      }
    });
    var download = root.querySelector("#collect-qr-download");
    if (download) download.addEventListener("click", function () {
      var blob = new Blob([qrHtml], { type: "image/svg+xml" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "collect-qr.svg";
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    });
    root.querySelector("#collect-link-done").addEventListener("click", function () { ctrl.close(); });
  }

  function taskFormHtml(task) {
    var editing = Boolean(task);
    var daysOptions = editing
      ? [["keep", "保持不变"], ["1", "从现在起 1 天"], ["7", "从现在起 7 天"], ["30", "从现在起 30 天"], ["90", "从现在起 90 天"], ["permanent", "永久有效"]]
      : [["1", "1 天"], ["7", "7 天"], ["30", "30 天"], ["90", "90 天"], ["permanent", "永久有效"]];
    var maxMb = task ? Math.max(1, Math.round(task.max_file_bytes / 1048576)) : 15;
    return '<form class="form-grid collect-form" id="collect-form">' +
      '<label>标题<input type="text" id="collect-title" maxlength="80" required value="' + esc(task ? task.title : "") + '" placeholder="如：交作业、收证件照" /></label>' +
      '<label>说明（可选）<textarea id="collect-description" maxlength="500" placeholder="告诉对方要传什么">' + esc(task ? task.description : "") + "</textarea></label>" +
      '<div class="form-cols-2">' +
      '<label>有效期<select id="collect-days">' + daysOptions.map(function (item, index) {
        var selected = editing ? index === 0 : item[0] === "7";
        return '<option value="' + item[0] + '"' + (selected ? " selected" : "") + ">" + item[1] + "</option>";
      }).join("") + "</select></label>" +
      '<label>单文件上限 MB（最高 15）<input type="number" id="collect-max-file" min="1" max="15" step="1" value="' + maxMb + '" /></label>' +
      "</div>" +
      '<div class="form-cols-2">' +
      '<label>总容量上限 MB（可选）<input type="number" id="collect-max-total" min="1" step="1" value="' +
        (task && task.max_total_bytes ? Math.round(task.max_total_bytes / 1048576) : "") + '" placeholder="不限" /></label>' +
      '<label>文件数上限（可选）<input type="number" id="collect-max-files" min="1" step="1" value="' +
        (task && task.max_files ? task.max_files : "") + '" placeholder="不限" /></label>' +
      "</div>" +
      '<label>访问密码（可选）<input type="password" id="collect-password" maxlength="128" placeholder="' +
        (editing ? (task.has_password ? "已设置，留空不改" : "未设置") : "留空则免密码") + '" /></label>' +
      (editing && task.has_password
        ? '<label class="collect-check"><input type="checkbox" id="collect-clear-password" /> 清除访问密码</label>'
        : "") +
      '<label class="collect-check"><input type="checkbox" id="collect-burn"' +
      (task && task.burn_after_upload ? " checked" : "") +
      ' /> 上传后即焚<span class="subtle">首次上传完成后链接自动销毁，文件保留</span></label>' +
      '<p class="subtle">只能收文档、图片、压缩包等不可执行文件，单文件 15 MB 以内</p>' +
      '<p class="callout danger" id="collect-form-error" role="alert" hidden></p>' +
      '<div class="collect-dialog-actions">' +
      '<button type="button" class="button secondary" id="collect-form-cancel">取消</button>' +
      '<button type="submit" class="button">' + (editing ? "保存" : "创建收集") + "</button>" +
      "</div></form>";
  }

  function openTaskDialog(task) {
    var ctrl = C.openManageDialog({
      title: task ? "编辑收集" : "新建收集",
      bodyHtml: taskFormHtml(task),
    });
    var root = ctrl.dialog;
    root.querySelector("#collect-form-cancel").addEventListener("click", function () { ctrl.close(); openCollectPanel(); });
    root.querySelector("#collect-form").addEventListener("submit", function (event) {
      event.preventDefault();
      var errorEl = root.querySelector("#collect-form-error");
      var daysValue = root.querySelector("#collect-days").value;
      var payload = {
        title: root.querySelector("#collect-title").value.trim(),
        description: root.querySelector("#collect-description").value.trim(),
        max_file_mb: Number(root.querySelector("#collect-max-file").value || 15),
        max_total_mb: root.querySelector("#collect-max-total").value === ""
          ? null : Number(root.querySelector("#collect-max-total").value),
        max_files: root.querySelector("#collect-max-files").value === ""
          ? null : Number(root.querySelector("#collect-max-files").value),
        burn_after_upload: root.querySelector("#collect-burn").checked,
      };
      if (daysValue === "permanent") payload.days = null;
      else if (daysValue !== "keep") payload.days = Number(daysValue);
      var password = root.querySelector("#collect-password").value;
      var clearPassword = root.querySelector("#collect-clear-password");
      if (clearPassword && clearPassword.checked) payload.password = null;
      else if (password) payload.password = password;
      else if (!task) payload.password = null;
      var request = task
        ? C.api("PATCH", "/api/storage/collections/" + task.id, payload)
        : C.api("POST", "/api/storage/collections", payload);
      request.then(function (result) {
        if (result.data && result.data.ok) {
          ctrl.close();
          C.toast(task ? "收集已保存" : "收集已创建");
          load().then(function () {
            if (!task && result.data.collection && result.data.collection.url) {
              showLinkDialog(result.data.collection, result.data.collection.url, true);
            } else openCollectPanel();
          });
        } else {
          errorEl.hidden = false;
          errorEl.textContent = (result.data && result.data.error) || "保存失败";
        }
      }).catch(function () {
        errorEl.hidden = false;
        errorEl.textContent = "保存失败";
      });
    });
  }

  function openDeleteDialog(task) {
    var ctrl = C.openManageDialog({
      title: "删除收集「" + task.title + "」",
      bodyHtml:
        '<div class="form-grid">' +
        "<p>删除后收集链接立即失效。已收集的 " + task.file_count + " 个文件默认保留在存储空间里</p>" +
        '<label class="collect-check"><input type="checkbox" id="collect-delete-files" /> 同时删除已收集的 ' +
        task.file_count + " 个文件</label>" +
        '<div class="collect-dialog-actions">' +
        '<button type="button" class="button secondary" id="collect-delete-cancel">取消</button>' +
        '<button type="button" class="button danger" id="collect-delete-confirm">删除收集</button>' +
        "</div></div>",
    });
    var root = ctrl.dialog;
    root.querySelector("#collect-delete-cancel").addEventListener("click", function () { ctrl.close(); openCollectPanel(); });
    root.querySelector("#collect-delete-confirm").addEventListener("click", function () {
      var deleteFiles = root.querySelector("#collect-delete-files").checked;
      C.api("DELETE", "/api/storage/collections/" + task.id + (deleteFiles ? "?delete_files=1" : ""))
        .then(function (result) {
          if (result.data && result.data.ok) {
            ctrl.close();
            C.toast(deleteFiles ? "收集与文件已删除" : "收集已删除，文件保留");
            load().then(openCollectPanel);
          } else C.toast((result.data && result.data.error) || "删除失败", "danger");
        });
    });
  }

  function bindCollect(root) {
    root = root || document;
    var createBtn = root.querySelector("#collect-create-btn");
    if (createBtn) createBtn.addEventListener("click", function () { openTaskDialog(null); });
    root.querySelectorAll("[data-collect-id]").forEach(function (row) {
      var id = row.getAttribute("data-collect-id");
      var task = state.collections.filter(function (item) { return item.id === id; })[0];
      if (!task) return;
      row.querySelectorAll("[data-collect-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-collect-act");
          if (act === "link") {
            if (task.url) showLinkDialog(task, task.url, true);
            else C.toast("链接无法回看，轮换链接可生成新的", "danger");
          } else if (act === "edit") {
            openTaskDialog(task);
          } else if (act === "toggle") {
            C.api("PATCH", "/api/storage/collections/" + id, { enabled: !task.enabled }).then(function (result) {
              if (result.data && result.data.ok) { C.toast(task.enabled ? "收集已停用" : "收集已启用"); load(); }
              else C.toast((result.data && result.data.error) || "操作失败", "danger");
            });
          } else if (act === "rotate") {
            C.askConfirm({
              title: "轮换收集链接",
              text: "生成新链接与二维码，旧链接立即失效，已收集文件保留",
              confirmLabel: "轮换",
              onConfirm: function () {
                C.api("POST", "/api/storage/collections/" + id + "/rotate", {}).then(function (result) {
                  if (result.data && result.data.ok) {
                    C.toast("链接已轮换");
                    load().then(function () { showLinkDialog(task, result.data.url, true); });
                  } else C.toast((result.data && result.data.error) || "轮换失败", "danger");
                });
              },
            });
          } else if (act === "delete") {
            openDeleteDialog(task);
          }
        });
      });
    });
  }

  function bind() {
    var host = page();
    var collectBtn = document.getElementById("collect-open-btn");
    if (collectBtn) collectBtn.addEventListener("click", openCollectPanel);
    host.querySelectorAll("[data-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () { state.filter = btn.getAttribute("data-filter"); paint(); });
    });
    var uploadBtn = document.getElementById("storage-upload-btn");
    var fileInput = document.getElementById("storage-file");
    if (uploadBtn && fileInput) {
      uploadBtn.addEventListener("click", function () { fileInput.click(); });
      fileInput.addEventListener("change", function () {
        if (fileInput.files && fileInput.files[0]) upload(fileInput.files[0]);
      });
    }
    var backupBtn = document.getElementById("storage-backup-btn");
    if (backupBtn) backupBtn.addEventListener("click", function () {
      state.busy = true; paint();
      C.api("POST", "/api/storage/backup", {}).then(function (result) {
        state.busy = false;
        if (result.data && result.data.ok) { C.toast("备份包已存到存储空间"); load(); }
        else { state.error = (result.data && result.data.error) || "备份失败"; paint(); }
      }).catch(function () { state.busy = false; state.error = "备份失败"; paint(); });
    });
    host.querySelectorAll(".storage-row[data-id]").forEach(function (row) {
      var id = row.getAttribute("data-id");
      row.querySelectorAll("[data-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-act");
          if (act === "delete") {
            if (!window.confirm("删除这个文件？")) return;
            C.api("DELETE", "/api/storage/files/" + id).then(function () { C.toast("已删除"); load(); });
          } else if (act === "unshare") {
            C.api("DELETE", "/api/storage/files/" + id + "/share").then(function () { C.toast("分享已撤销"); load(); });
          } else if (act === "share") {
            var days = window.prompt("分享链接有效天数（1-365）", "7");
            if (!days) return;
            C.api("POST", "/api/storage/files/" + id + "/share", { days: Number(days) }).then(function (result) {
              if (result.data && result.data.ok) {
                var url = result.data.url;
                if (navigator.clipboard) navigator.clipboard.writeText(url).catch(function () {});
                window.prompt("分享链接（已复制）", url);
                load();
              } else C.toast((result.data && result.data.error) || "分享失败", "danger");
            });
          }
        });
      });
    });
  }

  paint();
  load();
  window.addEventListener("openmos:page-show", function (event) {
    if (event.detail && event.detail.path === "/storage") load();
  });
})();
