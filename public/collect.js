/* 文件收集公开页：免登录上传。链接令牌在路径 /c/:token，密码验过后
   服务端发短期会话，上传逐文件走 XHR 报进度。 */
(function () {
  var card = document.getElementById("collect-card");
  var token = (location.pathname.match(/^\/c\/([A-Za-z0-9_-]+)$/) || [])[1] || "";
  var meta = null;
  var session = null;
  var queue = [];
  var uploading = false;
  var burnedDone = false;

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function fmtSize(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + " KB";
    return (bytes / 1048576).toFixed(1) + " MB";
  }
  function fmtTime(ms) {
    var d = new Date(ms);
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  var BRAND =
    '<header class="public-brand">' +
    '<span class="mark" aria-hidden="true"><img src="/logo.svg" alt="" /></span>' +
    '<span class="brand-name">OpenMos</span></header>';

  function showError(message) {
    card.innerHTML = BRAND +
      '<h1 class="collect-title">文件收集</h1>' +
      '<p class="callout danger" role="alert">' + esc(message) + "</p>";
  }

  function paint() {
    if (!meta) return;
    var needsPassword = meta.needs_password && !session;
    card.innerHTML = BRAND +
      '<h1 class="collect-title">' + esc(meta.title) + "</h1>" +
      (meta.description ? '<p class="collect-desc">' + esc(meta.description) + "</p>" : "") +
      (meta.expires_at
        ? '<p class="collect-deadline"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-clock"/></svg>截止 ' + fmtTime(meta.expires_at) + "</p>"
        : "") +
      '<ul class="collect-rules">' +
      "<li>类型：" + esc(meta.allowed_label) + "</li>" +
      "<li>单文件不超过 " + fmtSize(meta.max_file_bytes) + "</li>" +
      "<li>不能上传可执行文件</li>" +
      (meta.burn_after_upload ? "<li>上传后链接即销毁</li>" : "") +
      "</ul>" +
      (needsPassword
        ? '<form class="form-grid" id="collect-verify">' +
          '<label>访问密码<input type="password" id="collect-password" autocomplete="current-password" required /></label>' +
          '<p class="callout danger" id="collect-verify-error" role="alert" hidden></p>' +
          '<button type="submit" class="button collect-submit">验证并继续</button></form>'
        : '<div class="form-grid">' +
          '<div class="form-cols-2">' +
          '<label>你的昵称（可选）<input type="text" id="collect-uploader" maxlength="40" placeholder="让对方知道是谁传的" /></label>' +
          '<label>备注（可选）<input type="text" id="collect-note" maxlength="200" placeholder="补充说明" /></label>' +
          "</div>" +
          '<div class="collect-drop" id="collect-drop" role="button" tabindex="0" aria-label="选择要上传的文件">' +
          "<strong>点击选择文件</strong><span>或把文件拖到这里，可多选</span></div>" +
          '<input type="file" id="collect-files" multiple hidden />' +
          '<div class="collect-queue" id="collect-queue"></div>' +
          '<button type="button" class="button collect-submit" id="collect-upload-btn" disabled>上传</button>' +
          "</div>");
    if (needsPassword) {
      document.getElementById("collect-verify").addEventListener("submit", verify);
    } else {
      bindUpload();
      paintQueue();
    }
  }

  function verify(event) {
    event.preventDefault();
    var password = document.getElementById("collect-password").value;
    var errorEl = document.getElementById("collect-verify-error");
    fetch("/api/collect/" + token + "/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password: password }),
    }).then(function (r) { return r.json().then(function (data) { return { status: r.status, data: data }; }); })
      .then(function (result) {
        if (result.data && result.data.ok) {
          session = result.data.session;
          paint();
        } else {
          errorEl.hidden = false;
          errorEl.textContent = (result.data && result.data.error) || "验证失败";
        }
      })
      .catch(function () {
        errorEl.hidden = false;
        errorEl.textContent = "网络异常，请重试";
      });
  }

  function paintQueue() {
    var host = document.getElementById("collect-queue");
    if (!host) return;
    if (!queue.length) { host.innerHTML = ""; return; }
    host.innerHTML = queue.map(function (item, index) {
      var status = item.state === "done" ? "已上传"
        : item.state === "error" ? esc(item.error || "上传失败")
        : item.state === "uploading" ? "上传中 " + item.progress + "%"
        : "待上传";
      return '<div class="collect-file is-' + item.state + '">' +
        '<div class="collect-file-head"><span class="collect-file-name">' + esc(item.file.name) + "</span>" +
        '<span class="collect-file-meta"><span class="subtle">' + fmtSize(item.file.size) + " · " + status + "</span>" +
        (item.state === "pending"
          ? '<button type="button" class="button secondary small icon-action" data-collect-remove="' + index + '" title="移除文件" aria-label="移除文件"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-trash"/></svg></button>'
          : "") +
        "</span></div>" +
        (item.state === "pending" ? ""
          : '<div class="storage-bar"><span style="width:' + (item.state === "done" ? 100 : item.progress) + '%"></span></div>') +
        "</div>";
    }).join("") +
      (burnedDone && !queue.some(function (entry) { return entry.state === "waiting" || entry.state === "uploading"; })
        ? '<p class="callout ok" role="status">上传完成，这个收集链接已销毁</p>' : "");
    host.querySelectorAll("[data-collect-remove]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        queue.splice(Number(btn.getAttribute("data-collect-remove")), 1);
        paintQueue();
      });
    });
    var uploadBtn = document.getElementById("collect-upload-btn");
    if (uploadBtn) {
      var pending = queue.filter(function (entry) { return entry.state === "pending"; }).length;
      uploadBtn.disabled = !pending || uploading || burnedDone;
      uploadBtn.textContent = uploading ? "上传中…" : pending ? "上传 " + pending + " 个文件" : "上传";
    }
  }

  // 选文件不自动上传：先进待上传清单，可删，点上传按钮才传。
  function enqueue(files) {
    if (burnedDone) return;
    Array.prototype.forEach.call(files, function (file) {
      queue.push({ file: file, state: "pending", progress: 0, error: "", batch: "" });
    });
    paintQueue();
  }

  function startUpload() {
    if (burnedDone || uploading) return;
    // 一次点上传算一次提交：同批文件共用 batch，即焚只认这一批。
    var batch = "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
    var any = false;
    queue.forEach(function (item) {
      if (item.state === "pending" || item.state === "error") {
        item.state = "waiting";
        item.progress = 0;
        item.error = "";
        item.batch = batch;
        any = true;
      }
    });
    if (!any) return;
    paintQueue();
    pump();
  }

  function pump() {
    if (uploading) return;
    var item = queue.filter(function (entry) { return entry.state === "waiting"; })[0];
    if (!item) return;
    uploading = true;
    item.state = "uploading";
    paintQueue();
    var uploader = (document.getElementById("collect-uploader") || {}).value || "";
    var note = (document.getElementById("collect-note") || {}).value || "";
    var url = "/api/collect/" + token + "/upload?name=" + encodeURIComponent(item.file.name) +
      "&batch=" + encodeURIComponent(item.batch || "") +
      "&uploader=" + encodeURIComponent(uploader.trim()) +
      "&note=" + encodeURIComponent(note.trim());
    var xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("content-type", item.file.type || "application/octet-stream");
    if (session) xhr.setRequestHeader("x-collect-session", session);
    xhr.upload.addEventListener("progress", function (event) {
      if (event.lengthComputable) {
        item.progress = Math.min(99, Math.round((event.loaded / event.total) * 100));
        paintQueue();
      }
    });
    xhr.addEventListener("load", function () {
      var data = {};
      try { data = JSON.parse(xhr.responseText || "{}"); } catch (error) { data = {}; }
      if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
        item.state = "done";
        item.progress = 100;
        if (data.burned) burnedDone = true;
      } else {
        item.state = "error";
        item.error = data.error || "上传失败";
        if (data.needs_password) {
          session = null;
          uploading = false;
          paint();
          return;
        }
      }
      uploading = false;
      paintQueue();
      pump();
    });
    xhr.addEventListener("error", function () {
      item.state = "error";
      item.error = "网络异常，请重试";
      uploading = false;
      paintQueue();
      pump();
    });
    xhr.send(item.file);
  }

  function bindUpload() {
    var drop = document.getElementById("collect-drop");
    var input = document.getElementById("collect-files");
    drop.addEventListener("click", function () { input.click(); });
    drop.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); input.click(); }
    });
    input.addEventListener("change", function () {
      if (input.files && input.files.length) enqueue(input.files);
      input.value = "";
    });
    ["dragenter", "dragover"].forEach(function (name) {
      drop.addEventListener(name, function (event) {
        event.preventDefault();
        drop.classList.add("is-drag");
      });
    });
    ["dragleave", "drop"].forEach(function (name) {
      drop.addEventListener(name, function (event) {
        event.preventDefault();
        drop.classList.remove("is-drag");
      });
    });
    drop.addEventListener("drop", function (event) {
      var files = event.dataTransfer && event.dataTransfer.files;
      if (files && files.length) enqueue(files);
    });
    var uploadBtn = document.getElementById("collect-upload-btn");
    if (uploadBtn) uploadBtn.addEventListener("click", startUpload);
  }

  if (!token) {
    showError("收集链接不存在");
    return;
  }
  fetch("/api/collect/" + token, { headers: { accept: "application/json" } })
    .then(function (r) { return r.json().then(function (data) { return { status: r.status, data: data }; }); })
    .then(function (result) {
      if (result.data && result.data.ok) {
        meta = result.data.collection;
        document.title = meta.title + " · 文件收集";
        paint();
      } else {
        showError((result.data && result.data.error) || "收集链接不存在");
      }
    })
    .catch(function () { showError("网络异常，请刷新重试"); });
})();
