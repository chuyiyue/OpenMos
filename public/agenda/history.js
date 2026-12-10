// 历史数据（只读区，P0-D）：旧原生日历/任务在此只读展示，提供 ICS / JSON / CSV
// 导出入口。无任何编辑、完成、删除按钮；导出只是本地下载，不会自动上传到
// 任何第三方服务——要迁移到哪个服务、怎么导入，由管理员自行操作。
/* eslint-disable */
(function () {
  var C = window.HiveCommon;
  var A = window.AgendaCore;

  var state = { summary: null, events: [], tasks: [], loaded: false, error: "" };

  function load() {
    return Promise.all([
      A.api("GET", "/api/agenda/legacy"),
      A.api("GET", "/api/agenda/legacy/events?limit=20"),
      A.api("GET", "/api/agenda/legacy/tasks"),
    ]).then(function (results) {
      state.error = "";
      var summary = results[0];
      if (summary.data && summary.data.ok) state.summary = summary.data.legacy;
      else state.error = (summary.data && summary.data.error) || "历史数据摘要读取失败";
      var events = results[1];
      state.events = events.data && events.data.ok ? events.data.events || [] : [];
      var tasks = results[2];
      state.tasks = tasks.data && tasks.data.ok ? tasks.data.tasks || [] : [];
      state.loaded = true;
    });
  }

  function fmtTime(ms) {
    return C.formatMinute(ms) || "";
  }

  function view() {
    if (!state.loaded) return C.emptyState("读取中", "正在加载历史数据");
    var legacy = state.summary || { calendars: 0, events: 0, tasks: 0 };
    var exportBar =
      '<div class="card-actions">' +
      '<a class="button secondary" href="/api/agenda/legacy/export/calendar.ics">导出日历 ICS</a> ' +
      '<a class="button secondary" href="/api/agenda/legacy/export/tasks.json">导出任务 JSON</a> ' +
      '<a class="button secondary" href="/api/agenda/legacy/export/tasks.csv">导出任务 CSV</a>' +
      "</div>";
    var notice =
      '<p class="callout info" role="note">历史数据只读展示，不参与新聚合与提醒，也不会被删除' + A.infoIcon("旧原生事项保留在旧表中，本阶段不归档、不清理；导出文件仅本地下载，OpenMos 不会自动上传你的私人数据，要导入 Google / Outlook 等服务请自行操作") + "</p>" +
      '<p class="subtle">导出后可在所选第三方服务里手动导入（各服务导入入口不同：Google Calendar 支持导入 ICS，Outlook 支持导入 ICS/CSV，具体以各服务界面为准）</p>';
    var eventRows = state.events.map(function (event) {
      return (
        "<li><span>" + C.escapeHtml(event.title) + "</span> <span class=\"subtle\">" +
        C.escapeHtml(fmtTime(event.starts_at)) + (event.all_day ? " · 全天" : "") + "</span></li>"
      );
    }).join("");
    var taskRows = state.tasks.slice(0, 20).map(function (task) {
      return (
        "<li><span>" + C.escapeHtml(task.title) + "</span> <span class=\"subtle\">" +
        C.escapeHtml(task.status === "done" ? "已完成" : "未完成") + "</span></li>"
      );
    }).join("");
    return (
      C.section("历史数据（只读）", legacy.events + " 条日程 · " + legacy.tasks + " 条任务 · " + legacy.calendars + " 个旧日历", notice + exportBar) +
      C.section("历史日程", "最近 20 条", state.events.length ? "<ol class=\"feed\">" + eventRows + "</ol>" : C.emptyState("没有历史日程", "")) +
      C.section("历史任务", "最近 20 条", state.tasks.length ? "<ol class=\"feed\">" + taskRows + "</ol>" : C.emptyState("没有历史任务", ""))
    );
  }

  window.AgendaViews = window.AgendaViews || {};
  window.AgendaViews.history = view;
  window.AgendaHistory = { load: load, state: state };
})();
