/* 存储空间：统一文件列表（产物/附件/收集用来源标签区分），用量只在
   侧栏底部展示、页内不再重复。备份归备份与恢复，不进存储空间。
   文件收集与文件分享各收在右上角按钮打开的二级面板里，不占选择条。 */
(function () {
  var C = window.HiveCommon;
  var state = {
    files: [], collections: [], used: 0, quota: 10 * 1024 * 1024 * 1024,
    filter: "all", error: "", busy: false, refreshing: false,
  };
  var CATS = { artifact: "产物", attachment: "附件", collect: "收集" };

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
  var storagePage = document.getElementById("page");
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
      return C.emptyState("还没有收集", "新建收集后，把链接发给对方即可免登录上传", '<button type="button" class="button" id="collect-create-empty-btn">新建收集</button>');
    }
    return '<div class="storage-list' + (grid ? " storage-grid" : "") + '">' + state.collections.map(function (task) {
      var burned = Boolean(task.burned_at);
      return '<div class="storage-row collect-row" id="collect-' + C.escapeHtml(task.id) + '" data-collect-id="' + C.escapeHtml(task.id) + '">' +
        '<div class="storage-file" data-manage="storage-collect:' + C.escapeHtml(task.id) + '" tabindex="0" role="button" aria-haspopup="dialog" aria-label="编辑：' + esc(task.title) + '"><span class="storage-name">' + esc(task.title) +
        (burned ? ' <span class="file-tag is-burned">已焚毁</span>'
          : task.burn_after_upload ? ' <span class="file-tag">上传后即焚</span>' : "") + "</span>" +
        (task.description ? '<span class="subtle">' + esc(task.description) + "</span>" : "") +
        '<span class="subtle">' + esc(collectionMeta(task)) + "</span></div>" +
        '<div class="storage-row-actions">' +
        (burned ? "" : '<button type="button" class="button secondary small" data-collect-act="link">链接与二维码</button>') +
        '<button type="button" class="button secondary small icon-action" data-collect-act="edit" title="编辑" aria-label="编辑"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-edit"/></svg></button>' +
        (burned ? "" : '<button type="button" class="button secondary small" data-collect-act="toggle">' + (task.enabled ? "停用" : "启用") + "</button>") +
        '<button type="button" class="button secondary small" data-collect-act="rotate">' + (burned ? "轮换链接重新启用" : "轮换链接") + "</button>" +
        '<button type="button" class="button secondary small icon-action" data-collect-act="delete" title="删除" aria-label="删除"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-trash"/></svg></button>' +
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


  function shareListHtml() {
    var shared = state.files.filter(function (f) { return f.shared; });
    if (!shared.length) return C.emptyState("还没有分享", "在文件行点分享图标生成链接");
    return '<div class="storage-list">' + shared.map(function (f) {
      return '<div class="storage-row" data-share-id="' + C.escapeHtml(f.id) + '">' +
        '<div class="storage-file" data-manage="storage-share:' + C.escapeHtml(f.id) + '" tabindex="0" role="button" aria-haspopup="dialog" aria-label="预览：' + esc(f.name) + '"><span class="storage-name">' + esc(f.name) + "</span>" +
        '<span class="subtle">' + esc(fmtSize(f.size) + " · 分享至 " + fmtTime(f.share_expires_at)) + "</span></div>" +
        '<div class="storage-row-actions">' +
        '<button type="button" class="button secondary small icon-action" data-share-act="preview" title="预览" aria-label="预览"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-eye"/></svg></button>' +
        '<a class="button secondary small icon-action" href="/api/storage/files/' + C.escapeHtml(f.id) + '/download" title="下载" aria-label="下载"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-download"/></svg></a>' +
        '<button type="button" class="button secondary small" data-share-act="unshare">撤销分享</button>' +
        "</div></div>";
    }).join("") + "</div>";
  }
  function sharePanelHtml() {
    var count = state.files.filter(function (f) { return f.shared; }).length;
    return '<div class="collect-panel"><div class="collect-panel-head"><span class="subtle">' +
      (count ? count + " 个分享中" : "") + "</span></div>" + shareListHtml() + "</div>";
  }
  var sharePanel = null;
  function bindShare(rootEl) {
    rootEl.querySelectorAll("[data-share-id]").forEach(function (row) {
      var id = row.getAttribute("data-share-id");
      var file = state.files.filter(function (item) { return item.id === id; })[0];
      var zone = row.querySelector("[data-manage]");
      if (zone && file) {
        zone.addEventListener("click", function (event) {
          if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) return;
          openPreview(file);
        });
      }
      row.querySelectorAll("[data-share-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          if (btn.getAttribute("data-share-act") === "preview" && file) openPreview(file);
          else C.api("DELETE", "/api/storage/files/" + id + "/share").then(function () { C.toast("分享已撤销"); load(); });
        });
      });
    });
  }
  function paintSharePanel() {
    if (!sharePanel) return;
    sharePanel.setBody(sharePanelHtml());
    bindShare(sharePanel.dialog);
  }
  function openSharePanel() {
    sharePanel = C.openSidePanel({
      title: "文件分享",
      bodyHtml: sharePanelHtml(),
      onClose: function () { sharePanel = null; },
    });
    bindShare(sharePanel.dialog);
  }

  var grid = false;
  try { grid = localStorage.getItem("openmos-storage-layout") === "grid"; } catch {}

  function paint() {
    var host = storagePage;
    if (!host) return;
    var rows = state.files.filter(function (f) { return state.filter === "all" || f.category === state.filter; });
    var html = "";
    filters.querySelectorAll("[data-filter]").forEach(function (btn) {
      btn.setAttribute("aria-selected", String(btn.dataset.filter === state.filter));
    });
    var refresh = actions.querySelector("#storage-refresh-btn");
    refresh.disabled = state.refreshing;
    refresh.setAttribute("aria-busy", String(state.refreshing));
    var layout = actions.querySelector("#storage-layout");
    layout.setAttribute("aria-pressed", String(grid));
    layout.querySelector("use").setAttribute("href", "/icons.svg#icon-" + (grid ? "list" : "grid"));
    actions.querySelector("#collect-open-btn").title = "文件收集（" + state.collections.length + "）";
    var shareBtn = actions.querySelector("#share-open-btn");
    if (shareBtn) shareBtn.title = "文件分享（" + state.files.filter(function (f) { return f.shared; }).length + "）";
    if (state.error) html += '<p class="callout danger" role="alert">' + esc(state.error) + "</p>";
    if (!state.loaded && !state.error) html += C.emptyState("正在加载文件", "");
    else if (!rows.length && !state.error) {
      html += state.files.length
        ? C.emptyState("没有符合筛选的文件", "换个筛选看看")
        : C.emptyState("还没有文件", "点上传文件，或把文件拖到此处");
    } else {
      html += '<div class="storage-list' + (grid ? " storage-grid" : "") + '">' + rows.map(function (f) {
        var meta = [fmtSize(f.size), fmtTime(f.created_at)];
        if (f.category === "collect") {
          if (f.collect_title) meta.push("来自收集「" + f.collect_title + "」");
          if (f.uploader_name) meta.push("上传者 " + f.uploader_name);
          if (f.uploader_note) meta.push("备注：" + f.uploader_note);
        }
        if (f.expires_at) meta.push("过期 " + fmtTime(f.expires_at));
        if (f.shared) meta.push("已分享至 " + fmtTime(f.share_expires_at));
        return '<div class="storage-row" data-id="' + C.escapeHtml(f.id) + '">' +
          '<div class="storage-file" data-manage="storage-file:' + C.escapeHtml(f.id) + '" tabindex="0" role="button" aria-haspopup="dialog" aria-label="预览：' + esc(f.name) + '"><span class="storage-name">' + esc(f.name) +
          ' <span class="file-tag">' + esc(CATS[f.category] || f.category) + "</span></span>" +
          '<span class="subtle">' + esc(meta.join(" · ")) + "</span></div>" +
          '<div class="storage-row-actions">' +
          '<button type="button" class="button secondary small icon-action" data-act="preview" title="预览" aria-label="预览"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-eye"/></svg></button>' +
          '<a class="button secondary small icon-action" href="/api/storage/files/' + C.escapeHtml(f.id) + '/download" title="下载" aria-label="下载"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-download"/></svg></a>' +
          '<button type="button" class="button secondary small icon-action" data-act="share" title="分享" aria-label="分享"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-share"/></svg></button>' +
          (f.shared ? '<button type="button" class="button secondary small" data-act="unshare">撤销分享</button>' : "") +
          '<button type="button" class="button secondary small icon-action" data-act="delete" title="删除" aria-label="删除"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-trash"/></svg></button>' +
          "</div></div>";
      }).join("") + "</div>";
    }
    host.querySelector("[data-storage-body]").innerHTML = html;
    bindRows();
    paintCollectPanel();
    paintSharePanel();
    var hash = String(location.hash || "").replace(/^#/, "");
    if (host.isConnected && hash.indexOf("collect-") === 0 && !collectPanel) {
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
        state.loaded = true;
        state.files = result.data.files || [];
        state.used = result.data.used_bytes || 0;
        state.quota = result.data.quota_bytes || state.quota;
        state.error = "";
      } else {
        state.error = (result.data && result.data.error) || "存储空间加载失败，请点击刷新重试";
      }
      var collections = results[1];
      if (collections.data && collections.data.ok) state.collections = collections.data.collections || [];
      paint();
    }).catch(function () { state.error = "存储空间加载失败，请点击刷新重试"; paint(); });
  }

  var uploadQueue = [];
  var uploading = false;
  function enqueueUploads(files) {
    var tray = C.uploadTray();
    Array.prototype.forEach.call(files, function (file) {
      var item = {
        id: "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
        file: file, name: file.name, state: "waiting", progress: 0, error: "",
        category: "attachment",
      };
      uploadQueue.push(item);
      tray.update(item);
    });
    pumpUploads();
  }
  function pumpUploads() {
    if (uploading) return;
    var item = uploadQueue.filter(function (entry) { return entry.state === "waiting"; })[0];
    if (!item) return;
    uploading = true;
    item.state = "uploading";
    var tray = C.uploadTray();
    tray.update(item);
    var url = "/api/storage/upload?name=" + encodeURIComponent(item.file.name) + "&category=" + item.category;
    var xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("content-type", item.file.type || "application/octet-stream");
    xhr.upload.addEventListener("progress", function (event) {
      if (event.lengthComputable) {
        item.progress = Math.min(99, Math.round((event.loaded / event.total) * 100));
        tray.update(item);
      }
    });
    function done(ok, error) {
      uploading = false;
      item.state = ok ? "done" : "error";
      item.progress = ok ? 100 : item.progress;
      item.error = error || "";
      tray.update(item);
      if (ok) load();
      pumpUploads();
    }
    xhr.addEventListener("load", function () {
      var data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch (error) { data = {}; }
      if (xhr.status >= 200 && xhr.status < 300 && data.ok) done(true);
      else done(false, (data && data.error) || "上传失败");
    });
    xhr.addEventListener("error", function () { done(false, "网络异常，请重试"); });
    xhr.send(item.file);
  }

  function previewKind(f) {
    var type = String(f.content_type || "").toLowerCase();
    var ext = String(f.name || "").split(".").pop().toLowerCase();
    if (type.indexOf("image/") === 0 || ["png", "jpg", "jpeg", "gif", "webp", "svg", "avif"].indexOf(ext) >= 0) return "image";
    if (type === "application/pdf" || ext === "pdf") return "pdf";
    if (type.indexOf("text/") === 0 || ["txt", "md", "log", "csv", "json", "xml", "yml", "yaml"].indexOf(ext) >= 0) return "text";
    return "other";
  }

  function openPreview(f) {
    var kind = previewKind(f);
    var src = "/api/storage/files/" + C.escapeHtml(f.id) + "/preview";
    var body = "";
    if (kind === "image") body = '<img class="file-preview-img" src="' + src + '" alt="' + esc(f.name) + '" />';
    else if (kind === "pdf") body = '<iframe class="file-preview-frame" src="' + src + '" title="' + esc(f.name) + '"></iframe>';
    else if (kind === "text") body = '<pre class="file-preview-text" data-preview-text>正在读取…</pre>';
    else body = C.emptyState("暂不支持预览", fmtSize(f.size) + " · " + esc(f.content_type || "未知类型"));
    var ctrl = C.openManageDialog({
      title: f.name,
      bodyHtml: '<div class="file-preview">' + body +
        '<div class="collect-dialog-actions">' +
        '<a class="button" href="/api/storage/files/' + C.escapeHtml(f.id) + '/download">下载文件</a>' +
        "</div></div>",
    });
    if (kind === "text") {
      fetch(src, { headers: { accept: "text/plain" } })
        .then(function (r) { return r.ok ? r.text() : Promise.reject(new Error("bad")); })
        .then(function (text) {
          var el = ctrl.dialog.querySelector("[data-preview-text]");
          if (el) el.textContent = text.slice(0, 200000);
        })
        .catch(function () {
          var el = ctrl.dialog.querySelector("[data-preview-text]");
          if (el) el.textContent = "读取失败";
        });
    }
  }

  function openShareDialog(f) {
    var ctrl = C.openManageDialog({
      title: "分享文件",
      bodyHtml: '<div class="form-grid">' +
        '<label>有效期<select id="share-days">' +
        '<option value="1">1 天</option><option value="7" selected>7 天</option>' +
        '<option value="30">30 天</option><option value="90">90 天</option></select></label>' +
        '<div class="collect-dialog-actions">' +
        '<button type="button" class="button secondary" id="share-cancel">取消</button>' +
        '<button type="button" class="button" id="share-create">生成链接</button>' +
        "</div></div>",
    });
    var root = ctrl.dialog;
    root.querySelector("#share-cancel").addEventListener("click", function () { ctrl.close(); });
    root.querySelector("#share-create").addEventListener("click", function () {
      var days = Number(root.querySelector("#share-days").value || 7);
      C.api("POST", "/api/storage/files/" + C.escapeHtml(f.id) + "/share", { days: days }).then(function (result) {
        if (result.data && result.data.ok) {
          var url = result.data.url;
          ctrl.close();
          load();
          var done = C.openManageDialog({
            title: "分享链接",
            bodyHtml: '<div class="collect-link">' +
              '<label>链接<input type="text" id="share-url" readonly value="' + esc(url) + '" /></label>' +
              '<div class="collect-dialog-actions">' +
              '<button type="button" class="button secondary" id="share-copy">复制链接</button>' +
              '<button type="button" class="button" id="share-done">完成</button>' +
              "</div></div>",
          });
          done.dialog.querySelector("#share-copy").addEventListener("click", function () {
            if (navigator.clipboard) navigator.clipboard.writeText(url).then(function () { C.toast("链接已复制"); }, function () {});
          });
          done.dialog.querySelector("#share-done").addEventListener("click", function () { done.close(); });
        } else C.toast((result.data && result.data.error) || "分享失败", "danger");
      });
    });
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
          errorEl.textContent = (result.data && result.data.error) || "保存收集失败，请重试";
        }
      }).catch(function () {
        errorEl.hidden = false;
        errorEl.textContent = "保存收集失败：网络异常";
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
      C.api("DELETE", "/api/storage/collections/" + C.escapeHtml(task.id) + (deleteFiles ? "?delete_files=1" : ""))
        .then(function (result) {
          if (result.data && result.data.ok) {
            ctrl.close();
            C.toast(deleteFiles ? "收集与文件已删除" : "收集已删除，文件保留");
            load().then(openCollectPanel);
          } else C.toast((result.data && result.data.error) || "删除收集失败，收集仍保留", "danger");
        });
    });
  }

  function bindCollect(root) {
    root = root || document;
    var createBtn = root.querySelector("#collect-create-btn");
    if (createBtn) createBtn.addEventListener("click", function () { openTaskDialog(null); });
    var createEmptyBtn = root.querySelector("#collect-create-empty-btn");
    if (createEmptyBtn) createEmptyBtn.addEventListener("click", function () { openTaskDialog(null); });
    root.querySelectorAll("[data-collect-id]").forEach(function (row) {
      var id = row.getAttribute("data-collect-id");
      var task = state.collections.filter(function (item) { return item.id === id; })[0];
      if (!task) return;
      var zone = row.querySelector("[data-manage]");
      if (zone) {
        zone.addEventListener("click", function (event) {
          if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) return;
          openTaskDialog(task);
        });
      }
      row.querySelectorAll("[data-collect-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-collect-act");
          if (act === "link") {
            C.api("POST", "/api/storage/collections/" + id + "/reveal", {}).then(function (result) {
              if (result.data && result.data.url) showLinkDialog(task, result.data.url, true);
              else C.toast("链接无法回看，请检查任务状态", "danger");
            });
          } else if (act === "edit") {
            openTaskDialog(task);
          } else if (act === "toggle") {
            C.api("PATCH", "/api/storage/collections/" + id, { enabled: !task.enabled }).then(function (result) {
              if (result.data && result.data.ok) { C.toast(task.enabled ? "收集已停用" : "收集已启用"); load(); }
              else C.toast((result.data && result.data.error) || (task.enabled ? "停用失败，收集仍启用" : "启用失败，收集仍停用"), "danger");
            });
          } else if (act === "rotate") {
            C.askConfirm({
              title: "轮换收集链接",
              text: "生成新链接与二维码，旧链接立即失效，已收集文件保留",
              confirmLabel: "轮换收集链接",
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

  var actions = document.getElementById("storage-actions");
  var filters = document.getElementById("storage-filters");
  function bind() {
    var host = storagePage;
    actions.querySelector("#storage-layout").addEventListener("click", function () {
      grid = !grid;
      try { localStorage.setItem("openmos-storage-layout", grid ? "grid" : "list"); } catch {}
      paint();
    });
    var collectBtn = actions.querySelector("#collect-open-btn");
    if (collectBtn) collectBtn.addEventListener("click", openCollectPanel);
    var shareOpenBtn = actions.querySelector("#share-open-btn");
    if (shareOpenBtn) shareOpenBtn.addEventListener("click", openSharePanel);
    filters.querySelectorAll("[data-filter]").forEach(function (btn) {
      btn.addEventListener("click", function () { state.filter = btn.getAttribute("data-filter"); paint(); });
    });
    var refreshBtn = actions.querySelector("#storage-refresh-btn");
    if (refreshBtn) refreshBtn.addEventListener("click", function () {
      if (state.refreshing) return;
      state.refreshing = true; paint();
      load().then(function () {
        state.refreshing = false; paint();
        C.toast(state.error ? "刷新失败" : "已刷新", state.error ? "danger" : undefined);
      });
    });
    var uploadBtn = actions.querySelector("#storage-upload-btn");
    var fileInput = host.querySelector("#storage-file");
    if (uploadBtn && fileInput) {
      uploadBtn.addEventListener("click", function () { fileInput.click(); });
      fileInput.addEventListener("change", function () {
        if (fileInput.files && fileInput.files.length) enqueueUploads(fileInput.files);
        fileInput.value = "";
      });
    }
    if (host && !host.dataset.storageDropBound) {
      host.dataset.storageDropBound = "1";
      ["dragenter", "dragover"].forEach(function (name) {
        host.addEventListener(name, function (event) {
          if (event.dataTransfer && Array.prototype.indexOf.call(event.dataTransfer.types || [], "Files") >= 0) {
            event.preventDefault();
            host.classList.add("is-drop");
          }
        });
      });
      ["dragleave", "drop"].forEach(function (name) {
        host.addEventListener(name, function (event) {
          event.preventDefault();
          host.classList.remove("is-drop");
        });
      });
      host.addEventListener("drop", function (event) {
        var files = event.dataTransfer && event.dataTransfer.files;
        if (files && files.length) enqueueUploads(files);
      });
    }
  }

  function bindRows() {
    storagePage.querySelectorAll(".storage-row[data-id]").forEach(function (row) {
      var id = row.getAttribute("data-id");
      var zone = row.querySelector("[data-manage]");
      if (zone) {
        zone.addEventListener("click", function (event) {
          if (event.target instanceof Element && event.target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) return;
          var file = state.files.filter(function (item) { return item.id === id; })[0];
          if (file) openPreview(file);
        });
      }
      row.querySelectorAll("[data-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-act");
          var file = state.files.filter(function (item) { return item.id === id; })[0];
          if (act === "preview" && file) {
            openPreview(file);
          } else if (act === "delete") {
            C.askConfirm({
              title: "删除文件",
              text: "删除「" + (file ? file.name : "") + "」后无法恢复",
              confirmLabel: "删除文件",
              danger: true,
              onConfirm: function () {
                return C.api("DELETE", "/api/storage/files/" + id).then(function () { C.toast("已删除"); load(); });
              },
            });
          } else if (act === "unshare") {
            C.api("DELETE", "/api/storage/files/" + id + "/share").then(function () { C.toast("分享已撤销"); load(); });
          } else if (act === "share" && file) {
            openShareDialog(file);
          }
        });
      });
    });
  }

  bind();
  paint();
  load();
  window.addEventListener("openmos:page-show", function (event) {
    if (storagePage.isConnected && event.detail && event.detail.cached && event.detail.path === "/storage") load();
  });
})();
