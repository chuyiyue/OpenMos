/* 存储空间：R2 桶里的备份包、Agent 产物、配置文件附件与临时分享。
   用量按 R2 免费档 10 GB 展示；文件字节走 /api/storage/*，分享链接
   /s/:token 过期即失效。 */
(function () {
  var C = window.HiveCommon;
  var state = { files: [], used: 0, quota: 10 * 1024 * 1024 * 1024, filter: "all", error: "", busy: false };
  var CATS = { backup: "备份包", artifact: "产物", attachment: "附件", share: "分享" };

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

  function paint() {
    var host = page();
    if (!host) return;
    var pct = Math.min(100, state.quota ? (state.used / state.quota) * 100 : 0);
    var rows = state.files.filter(function (f) { return state.filter === "all" || f.category === state.filter; });
    var html = "";
    html += '<section class="storage-usage card"><div class="storage-usage-head"><strong>存储空间</strong>' +
      '<span class="subtle">' + fmtSize(state.used) + " / 10 GB</span></div>" +
      '<div class="storage-bar" role="progressbar" aria-valuenow="' + pct.toFixed(1) + '" aria-valuemin="0" aria-valuemax="100">' +
      '<span style="width:' + Math.max(pct, state.used ? 0.6 : 0) + '%"></span></div>' +
      '<p class="subtle storage-note">备份包、Agent 产物、配置文件附件与临时分享文件都存在这里</p></section>';

    html += '<div class="storage-actions">' +
      '<div class="segmented" role="tablist" aria-label="分类">' +
      [["all", "全部"], ["backup", "备份包"], ["artifact", "产物"], ["attachment", "附件"], ["share", "分享"]].map(function (item) {
        return '<button type="button" class="segment" data-filter="' + item[0] +
          '" aria-pressed="' + (state.filter === item[0]) + '">' + item[1] + "</button>";
      }).join("") + "</div>" +
      '<div class="storage-buttons">' +
      '<label class="storage-cat">上传为 <select id="storage-category">' +
      '<option value="artifact">产物</option><option value="attachment">附件</option><option value="share">分享（7 天过期）</option>' +
      "</select></label>" +
      '<button type="button" class="button secondary" id="storage-upload-btn"' + (state.busy ? " disabled" : "") + ">上传文件</button>" +
      '<input type="file" id="storage-file" hidden />' +
      '<button type="button" class="button" id="storage-backup-btn"' + (state.busy ? " disabled" : "") + ">生成备份包</button>" +
      "</div></div>";

    if (state.error) html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.error) + "</p>";
    if (!rows.length) {
      html += C.emptyState("还没有文件", "上传产物或附件，或生成一个备份包存到这里");
    } else {
      html += '<div class="storage-list">' + rows.map(function (f) {
        var meta = [CATS[f.category] || f.category, fmtSize(f.size), fmtTime(f.created_at)];
        if (f.expires_at) meta.push("过期 " + fmtTime(f.expires_at));
        if (f.shared) meta.push("已分享至 " + fmtTime(f.share_expires_at));
        return '<div class="storage-row" data-id="' + f.id + '">' +
          '<div class="storage-file"><span class="storage-name">' + C.escapeHtml(f.name) + "</span>" +
          '<span class="subtle">' + C.escapeHtml(meta.join(" · ")) + "</span></div>" +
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
  }

  function load() {
    return C.api("GET", "/api/storage").then(function (result) {
      if (result.data && result.data.ok) {
        state.files = result.data.files || [];
        state.used = result.data.used_bytes || 0;
        state.quota = result.data.quota_bytes || state.quota;
        state.error = "";
      } else {
        state.error = (result.data && result.data.error) || "存储空间加载失败";
      }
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

  function bind() {
    var host = page();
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
    host.querySelectorAll(".storage-row").forEach(function (row) {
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
