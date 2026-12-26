/* 管理员账号、两步验证、会话管理、功能设置、数据源、仓库存储、备份、
   系统信息。分区是路径 /settings/<personal|system>/<分区>，顶部页签切换
   同步改路径；旧 ?scope= 与 #connections-* 深链在 normalizeSettingsUrl
   里映射到新路径。「数据源」只放给面板提供外部数据的来源（日程数据源、
   Auth 验证码、tokens.ci 用量账号）；系统自身功能回原位：CloudMail 在
   MCP 与 Skills 的 API 页签，模型网关渠道在模型网关页，仓库存储与备份
   是系统设置自己的分区。 */
(function () {
  var C = window.HiveCommon;
  var restore = { file: null, preview: null, snapshot: false, message: "", error: false, busy: false };
  var state = {
    accountError: "",
    accountPending: true,
    accountLoadError: "",
    sessionsPending: true,
    featuresPending: true,
    backupPending: true,
    notifyPending: true,
    notifyError: "",
    notifications: [],
    notifyUnread: 0,
    notifyEvents: [],
    onpush: null,
    onpushBase: "https://push.outtw.com",
    onpushKey: "",
    onpushChannels: null,
    onpushError: "",
    onpushStatus: "",
    onpushBusy: false,
    inbound: null,
    repoStatus: null,
    repoError: "",
    repoBusy: false,
    repoInstallations: [],
    repoSelected: "",
    repoResults: {},
    repoExport: { domain: "", since: 0 },
    repoCutover: {},
    repoSecret: "",
    repoAppId: "",
    repoClientId: "",
    repoAppSlug: "",
    repoAppEdit: false,
    accountStatus: "",
    system: null,
    systemError: "",
    profile: null,
    profileInput: "",
    profileError: "",
    avatarError: "",
    currentPassword: "",
    newPassword: "",
    confirmPassword: "",
    passwordError: "",
    revealPassword: false,
    totp: null,
    totpError: "",
    totpPanel: "",
    totpSecret: "",
    totpUri: "",
    totpCode: "",
    totpPassword: "",
    github: null,
    githubError: "",
    bindPassword: "",
    githubRebindOpen: false,
    githubConfirmUnbind: false,
    recoveryCodes: [],
    sessions: [],
    sessionsError: "",
    pinLimitInput: "",
    cronInterval: 6,
    savedCronInterval: 6,
    savedPinLimit: 5,
    tokensCiUserInput: "chuyiyue",
    savedTokensCiUser: "chuyiyue",
    tokensError: "",
    authConn: null,
    authConnError: "",
    cronTaskHours: {},
    savedCronTaskHours: {},
    sidebarWidgets: { rows: 2, pages: [[null, null, null, null], [null, null, null, null]] },
    savedSidebarWidgets: { rows: 2, pages: [[null, null, null, null], [null, null, null, null]] },
    featuresError: "",
    backup: null,
    backupError: "",
    backupSeeded: false,
    backupTab: "github",
    ghOwner: "",
    ghRepo: "",
    ghBranch: "",
    ghPath: "",
    ghToken: "",
    wdBase: "",
    wdUser: "",
    wdDir: "",
    wdPass: "",
    backupAuto: false,
    savedBackupAuto: false,
    backupTarget: "",
    savedBackupTarget: "",
    backupScheduleError: "",
    backupTest: {
      github: { ok: false, message: "", visibility: "", signature: "" },
      webdav: { ok: false, message: "", visibility: "", signature: "" },
    },
    // 备份凭据 reveal 预填的拉取标记：每个目标每次加载只拉一次，
    // 保存成功后清掉标记，让刷新时按新值再拉一次。
    backupSecretState: {
      github: { loading: false, loaded: false },
      webdav: { loading: false, loaded: false },
    },
    busy: false,
    focus: "",
    focusSelect: false,
  };
  var loadToken = 0;
  var totpToken = 0;
  var bound = false;

  var CRON_INTERVAL_OPTIONS = [
    { hours: 0, label: "关闭" },
    { hours: 1, label: "1h" },
    { hours: 3, label: "3h" },
    { hours: 6, label: "6h" },
    { hours: 12, label: "12h" },
    { hours: 24, label: "24h" },
  ];

  var CRON_TASKS = [
    ["snapshots", "MCP 快照刷新"],
    ["agenda", "日程聚合与提醒"],
    ["connections", "连接同步与保活"],
    ["backup", "自动备份"],
    ["memory", "记忆后台整理"],
  ];

  function cronIntervalLabel(hours) {
    var value = Number(hours);
    for (var i = 0; i < CRON_INTERVAL_OPTIONS.length; i += 1) {
      if (CRON_INTERVAL_OPTIONS[i].hours === value) return CRON_INTERVAL_OPTIONS[i].label;
    }
    return "6h";
  }

  function passwordScore(password) {
    var value = String(password || "");
    var score = 0;
    if (value.length >= 8) score += 1;
    if (value.length >= 12) score += 1;
    if (/[a-z]/.test(value) && /[A-Z]/.test(value)) score += 1;
    if (/\d/.test(value) && /[^A-Za-z0-9]/.test(value)) score += 1;
    return Math.min(4, score);
  }

  function strengthText(value, score) {
    if (!value) return "";
    if (score <= 0) return "太短";
    if (score === 1) return "较弱";
    if (score === 2) return "一般";
    if (score === 3) return "较强";
    return "很强";
  }

  function generatePassword() {
    var alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
    var bytes = new Uint8Array(20);
    crypto.getRandomValues(bytes);
    var value = "";
    for (var i = 0; i < bytes.length; i += 1) value += alphabet[bytes[i] % alphabet.length];
    return value;
  }

  function renderSecret(secret) {
    return String(secret || "").replace(/(.{4})/g, "$1 ").trim();
  }


  function loggedOut(result) {
    if (!result || result.status !== 401) return false;
    var message = result.data && typeof result.data.error === "string" ? result.data.error : "";
    if (message && message !== "未登录") return false;
    location.assign("/login");
    return true;
  }

  function fieldValue(name) {
    var node = document.querySelector('[data-field="' + name + '"]');
    if (node && "value" in node) state[name] = node.value;
    return state[name] || "";
  }

  function button(label, action, variant, disabled) {
    var cls = variant ? ' class="' + variant + '"' : "";
    return (
      '<button type="button"' +
      cls +
      ' data-action="' +
      action +
      '"' +
      (disabled || state.busy ? " disabled" : "") +
      ">" +
      C.escapeHtml(label) +
      "</button>"
    );
  }

  function fieldError(id, message, cls) {
    var className = cls || "field-error";
    if (!message) return '<p id="' + id + '" class="' + className + '" hidden></p>';
    return '<p id="' + id + '" class="' + className + '" role="alert">' + C.escapeHtml(message) + "</p>";
  }

  function roleText(role) {
    if (role === "member") return "成员";
    return "管理员";
  }

  function displayName(profileUsername, loginName) {
    var nick = String(profileUsername || "").trim();
    if (nick) return nick;
    var login = String(loginName || "").trim();
    return login || "管理员";
  }

  function paintSidebar(name) {
    var nameEl = document.querySelector(".account-name");
    var avatar = document.querySelector(".account-avatar");
    var accountBtn = document.querySelector(".account-btn");
    if (nameEl) nameEl.textContent = name;
    if (avatar) {
      if (typeof C.paintAccountAvatar === "function") {
        C.paintAccountAvatar(avatar, avatarMe());
      } else {
        var value = String(name || "").trim();
        avatar.textContent = value ? Array.from(value)[0].toUpperCase() : "管";
      }
    }
    if (accountBtn) {
      var label = name + "，个人信息";
      accountBtn.title = label;
      accountBtn.setAttribute("aria-label", label);
    }
  }

  function toast(message) {
    var text = String(message || "").trim();
    if (!text) return;
    var root = document.getElementById("toasts");
    if (!root) {
      root = document.createElement("div");
      root.id = "toasts";
      root.className = "toasts";
      document.body.append(root);
    }
    while (root.children.length >= 3) root.removeChild(root.firstChild);
    var item = document.createElement("div");
    item.className = "toast";
    item.setAttribute("role", "status");
    item.textContent = text;
    root.append(item);
    window.setTimeout(function () {
      item.remove();
    }, 2800);
  }

  function accountCallouts() {
    var html = "";
    if (state.accountError) {
      html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.accountError) + "</p>";
    }
    if (state.accountStatus) {
      html += '<p class="callout ok">' + C.escapeHtml(state.accountStatus) + "</p>";
    }
    return html;
  }

  function accountPanel() {
    if (state.accountPending) {
      return '<p class="subtle">正在读取账号信息</p>';
    }
    if (state.accountLoadError) {
      return (
        '<p class="callout danger" role="alert">' +
          C.escapeHtml(state.accountLoadError) +
          "</p>" +
          '<div class="row-actions"><button type="button" data-action="reload-account">重试</button></div>'
      );
    }
    var profile = state.profile || {};
    var created = C.formatMinute(profile.created_at) || "未知";
    var profileForm =
      '<form id="profile-form" class="stack" novalidate><h3>昵称</h3>' +
      "<label>GitHub 昵称" +
      '<input data-field="profileInput" name="username" type="text" maxlength="39" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="例如 octocat，可留空" value="' +
      C.escapeHtml(state.profileInput) +
      '" />' +
      '<p class="subtle field-hint">仅用于显示，不用于登录；留空则清除</p></label>' +
      fieldError("profile-error", state.profileError) +
      '<div class="row-actions"><button type="submit"' +
      (state.busy ? " disabled" : "") +
      ">保存昵称</button></div></form>" +
      avatarBlock() +
      C.facts([
        ["登录用户名", C.escapeHtml(profile.username || "未知")],
        ["角色", C.escapeHtml(roleText(profile.role))],
        ["创建时间", C.escapeHtml(created)],
      ]);
    return (
      accountCallouts() +
        '<div class="account-cols"><div class="stack account-col">' +
        profileForm +
        '</div><div class="stack account-col">' +
        totpPanel() +
        githubPanel() +
        passwordForm() +
        "</div></div>"
    );
  }

  function githubPanel() {
    if (!state.github) return "";
    if (state.github.configured !== true) {
      return (
        '<div class="stack" id="github-panel"><h3>GitHub 登录' + infoHint("和仓库存储共用同一个 GitHub App，在仓库存储里填上 App 的 Client ID 与 Client secret 即可启用") + "</h3>" +
        '<div class="row-actions"><a class="button secondary" href="/settings/system/storage">去仓库存储配置</a></div></div>'
      );
    }
    var gh = state.github;
    var body = "";
    if (gh.bound) {
      body += C.facts([
        ["状态", "已绑定"],
        ["GitHub 账号", C.escapeHtml(gh.login || "")],
      ]);
      if (state.githubRebindOpen) {
        body +=
          '<form id="github-rebind-form" class="stack" novalidate><label>当前密码' +
          '<input data-field="bindPassword" name="bindPassword" type="password" maxlength="256" autocomplete="current-password" value="' +
          C.escapeHtml(state.bindPassword) +
          '" /></label>' +
          fieldError("github-error", state.githubError) +
          '<div class="row-actions"><button type="submit"' +
          (state.busy ? " disabled" : "") +
          ">验证并换绑</button>" +
          button("取消", "github-rebind-cancel", "ghost") +
          "</div></form>";
      } else {
        body +=
          '<div class="row-actions">' +
          button("换绑", "github-rebind-open", "secondary") +
          (state.githubConfirmUnbind
            ? button("确认解绑", "github-unbind", "danger")
            : button("解绑", "github-unbind", "ghost")) +
          "</div>";
      }
    } else {
      body +=
        '<div class="row-actions">' +
        button("绑定 GitHub", "github-bind", "secondary") +
        "</div>";
    }
    return '<div class="stack" id="github-panel"><h3>GitHub 登录</h3>' + body + "</div>";
  }

  function passwordForm() {
    var score = passwordScore(state.newPassword);
    var type = state.revealPassword ? "text" : "password";
    return (
      '<form id="password-form" class="stack" novalidate hidden><h3>改密码</h3>' +
      "<label>当前密码" +
      '<input data-field="currentPassword" name="currentPassword" type="password" maxlength="256" autocomplete="current-password" value="' +
      C.escapeHtml(state.currentPassword) +
      '" /></label>' +
      "<label>新密码" +
      '<input data-field="newPassword" name="newPassword" data-secret-input type="' +
      type +
      '" maxlength="256" autocomplete="new-password" value="' +
      C.escapeHtml(state.newPassword) +
      '" /></label>' +
      '<div id="password-strength" class="strength" data-score="' +
      score +
      '" aria-hidden="true"><i></i><i></i><i></i><i></i></div>' +
      '<p id="password-strength-label" class="strength-label">' +
      C.escapeHtml(strengthText(state.newPassword, score)) +
      "</p>" +
      "<label>确认新密码" +
      '<input data-field="confirmPassword" name="confirmPassword" data-secret-input type="' +
      type +
      '" maxlength="256" autocomplete="new-password" value="' +
      C.escapeHtml(state.confirmPassword) +
      '" /></label>' +
      '<div class="row-actions">' +
      button("生成强密码", "generate-password", "ghost") +
      "</div>" +
      '<p class="subtle">8–256 位；保存后需重新登录</p>' +
      fieldError("password-error", state.passwordError) +
      '<div class="row-actions"><button type="submit"' +
      (state.busy ? " disabled" : "") +
      ">保存密码</button>" +
      button("退出登录", "logout", "secondary") +
      "</div></form>"
    );
  }

  function totpStateText(status) {
    if (!status) return "正在读取两步验证状态";
    if (status.enabled) {
      var since = Number(status.enabled_at);
      var when = Number.isFinite(since) && since > 0 ? C.formatMinute(since) : "";
      if (when) return "已启用，" + when + "开始生效。登录时需要验证器上的 6 位码或一个恢复码";
      return "已启用。登录时需要验证器上的 6 位码或一个恢复码";
    }
    if (status.pending) return "上一次绑定还没确认，请重新开始并输入验证器上的验证码";
    return "未启用。启用后，登录还需要验证器上的一次性验证码";
  }

  function totpExtra(status) {
    if (!status) return null;
    if (status.enabled) {
      var remaining = Number(status.recovery_codes_remaining) || 0;
      if (remaining > 0) return { text: "剩余恢复码 " + remaining + " 个，每个只能用一次", warn: false };
      return { text: "恢复码已用完，请重新生成，或关闭两步验证后重新绑定", warn: true };
    }
    if (status.pending && Number(status.pending_expires_at) > Date.now()) {
      var when = C.formatMinute(status.pending_expires_at);
      if (when) return { text: "待确认的绑定会在 " + when + " 过期", warn: false };
    }
    return null;
  }

  function secretLine(secret) {
    return (
      '<div class="copy-line"><code>' +
      C.escapeHtml(renderSecret(secret)) +
      '</code><button type="button" class="copy-btn" data-copy="' +
      C.escapeHtml(secret) +
      '" data-label="复制密钥">复制密钥</button></div>'
    );
  }

  function codesBlock() {
    return (
      '<div class="inline-panel"><h3>保存恢复码</h3>' +
      '<p class="callout warn">恢复码只显示这一次。请保存到安全的地方；每个码只能用一次</p>' +
      '<pre class="recovery-codes">' +
      C.escapeHtml(state.recoveryCodes.join("\n")) +
      "</pre>" +
      '<div class="row-actions"><button type="button" class="ghost copy-btn" data-copy="' +
      C.escapeHtml(state.recoveryCodes.join("\n")) +
      '" data-label="复制恢复码">复制恢复码</button>' +
      button("完成", "totp-done") +
      "</div></div>"
    );
  }

  function factorPanel(title, text, confirmLabel) {
    return (
      '<div class="inline-panel"><h3>' +
      C.escapeHtml(title) +
      "</h3>" +
      (text ? '<p class="subtle">' + C.escapeHtml(text) + "</p>" : "") +
      "<label>当前密码" +
      '<input data-field="totpPassword" type="password" autocomplete="current-password" maxlength="256" value="' +
      C.escapeHtml(state.totpPassword) +
      '" /></label>' +
      "<label>验证码或恢复码" +
      '<input data-field="totpCode" autocomplete="one-time-code" maxlength="24" value="' +
      C.escapeHtml(state.totpCode) +
      '" /></label>' +
      fieldError("totp-error", state.totpError) +
      '<div class="row-actions">' +
      button(confirmLabel, "totp-submit") +
      button("取消", "totp-cancel", "secondary") +
      "</div></div>"
    );
  }

  function totpPanelBody() {
    if (state.totpPanel === "codes") return codesBlock();
    if (state.totpPanel === "setup") {
      return (
        '<div class="inline-panel"><p class="subtle">在身份验证器里添加账户，然后输入它显示的 6 位验证码</p>' +
        '<p class="subtle">密钥</p>' +
        secretLine(state.totpSecret) +
        '<p class="subtle">或使用这个链接添加账户</p>' +
        C.copyLine(state.totpUri, "复制链接") +
        "<label>验证码" +
        '<input data-field="totpCode" inputmode="numeric" autocomplete="one-time-code" maxlength="24" value="' +
        C.escapeHtml(state.totpCode) +
        '" /></label>' +
        fieldError("totp-error", state.totpError) +
        '<div class="row-actions">' +
        button("确认并启用", "totp-enable") +
        button("取消", "totp-cancel", "secondary") +
        "</div></div>"
      );
    }
    if (state.totpPanel === "disable") {
      return factorPanel("关闭两步验证", "", "关闭两步验证");
    }
    if (state.totpPanel === "recovery") {
      return factorPanel(
        "重新生成恢复码",
        "旧恢复码会立即作废",
        "生成新的恢复码",
      );
    }
    return "";
  }

  function totpPanel() {
    var status = state.totp;
    var extra = totpExtra(status);
    var actions = "";
    if (status && state.totpPanel !== "codes") {
      if (status.enabled) {
        actions = button("重新生成恢复码", "totp-recovery", "secondary") + button("关闭两步验证", "totp-disable", "secondary");
      } else {
        actions = button(status.pending ? "重新开始绑定" : "启用两步验证", "totp-setup");
      }
    }
    var error = state.totpPanel ? "" : fieldError("totp-error", state.totpError, "callout danger");
    var body =
      '<p class="subtle">' +
      C.escapeHtml(totpStateText(status)) +
      "</p>" +
      (extra ? '<p class="' + (extra.warn ? "callout warn" : "subtle") + '">' + C.escapeHtml(extra.text) + "</p>" : "") +
      error +
      (actions ? '<div class="row-actions">' + actions + "</div>" : "") +
      totpPanelBody();
    return '<div class="stack" id="totp-panel"><h3>两步验证</h3>' + body + "</div>";
  }

  
  function parseDevice(value) {
    if (typeof value !== "string" || !value.trim()) {
      return { os: "未知", browser: "未知浏览器", type: "未知" };
    }
    var ua = value;
    var isTool = !/^Mozilla\//.test(ua);
    var os = /Windows NT/.test(ua)
      ? "Windows"
      : /Android/.test(ua)
        ? "Android"
        : /iPhone|iPad|iPod/.test(ua)
          ? "iOS"
          : /Mac OS X/.test(ua)
            ? "macOS"
            : /Linux/.test(ua)
              ? "Linux"
              : "未知";
    var m = ua.match(/Edg\/(\d+)/);
    var browser = m ? "Edge " + m[1] : "";
    if (!browser) {
      m = ua.match(/Chrome\/(\d+)/);
      if (m) browser = "Chrome " + m[1];
    }
    if (!browser) {
      m = ua.match(/Firefox\/(\d+)/);
      if (m) browser = "Firefox " + m[1];
    }
    if (!browser && /Safari\//.test(ua)) {
      m = ua.match(/Version\/(\d+)/);
      browser = "Safari" + (m ? " " + m[1] : "");
    }
    if (!browser) {
      m = ua.match(/^([A-Za-z][\w-]*)\//);
      browser = m ? m[1] : "未知浏览器";
    }
    var type = isTool
      ? "工具"
      : /iPad|Tablet/.test(ua)
        ? "平板"
        : /Android|iPhone|iPod|Mobile/.test(ua)
          ? "手机"
          : os === "未知"
            ? "未知"
            : "桌面设备";
    if (isTool) os = "未知";
    return { os: os, browser: browser, type: type };
  }

  function sessionMeta(session) {
    var d = parseDevice(session.user_agent);
    return [sessionWhen(session), d.browser, d.os, d.type, "IP " + (session.ip || "未记录")].join(" · ");
  }

  function sessionWhen(session) {
    var created = C.formatMinute(session.created_at);
    return created ? "登录于 " + created : "会话时间未知";
  }

  function sessionRow(session) {
    var current = session.current === true;
    var id = String(session.id || "");
    return (
      '<article class="session-row' +
      (current ? " is-current" : "") +
      '"><div class="session-main"><div class="session-title"><h3>登录会话</h3>' +
      (current ? C.badge("当前会话", "accent") : "") +
      '</div><p class="subtle">' +
      C.escapeHtml(sessionMeta(session)) +
      "</p></div>" +
      '<button type="button" class="' +
      (current ? "secondary" : "ghost") +
      '" data-action="revoke-session" data-id="' +
      C.escapeHtml(id) +
      '">' +
      (current ? "退出此会话" : "撤销") +
      '</button><div class="confirm-slot" data-confirm-for="' +
      C.escapeHtml(id) +
      '"></div></article>'
    );
  }

  function sessionsPanel() {
    if (state.sessionsPending) {
      return '<p class="subtle">正在读取会话列表</p>';
    }
    var others = state.sessions.some(function (item) {
      return !item.current;
    });
    var list = state.sessions.length
      ? C.list(state.sessions.map(sessionRow).join(""))
      : C.emptyState("没有有效的登录会话", "登录后的会话会列在这里");
    var error = state.sessionsError
      ? '<p class="callout danger" role="alert">' + C.escapeHtml(state.sessionsError) + "</p>"
      : "";
    var actions =
      '<div class="row-actions">' +
      '<button type="button" class="secondary" data-action="revoke-others"' +
      (!others || state.busy ? " disabled" : "") +
      ">撤销其它会话</button>" +
      '<button type="button" class="ghost" data-action="refresh-sessions"' +
      (state.busy ? " disabled" : "") +
      ">刷新列表</button></div>";
    return (
      '<div class="confirm-slot" data-confirm-for="revoke-others"></div>' + error + list + actions
    );
  }

  function systemFactValue(render) {
    if (state.systemError) return "读取失败";
    if (!state.system) return "读取中…";
    return render(state.system);
  }

  var SERVICE_STATUS = {
    ok: ["ok", "已连接"], gap: ["danger", "缺口"], warn: ["warn", "待处理"], off: ["idle", "未启用"],
  };
  function systemPanel() {
    if (state.systemError) return '<p class="callout danger" role="alert">读取系统状态失败</p>';
    if (!state.system) return '<p class="subtle">正在读取</p>';
    var sys = state.system;
    var services = Array.isArray(sys.services) ? sys.services.slice() : [];
    // 备份卡补自动备份实况（计划状态在 /api/backup，前端已加载）
    services = services.map(function (svc) {
      if (svc.key !== "backup" || !state.backup || !state.backup.schedule) return svc;
      var sch = state.backup.schedule;
      var extra = sch.auto_enabled ? "自动备份已开启" : "自动备份已关闭";
      if (sch.last_success_at) extra += " · 上次成功 " + (C.formatMinute(sch.last_success_at) || "");
      return Object.assign({}, svc, { summary: svc.summary + " · " + extra });
    });
    var gaps = services.filter(function (svc) { return svc.status === "gap" || svc.status === "warn"; }).length;
    var cards = services.map(function (svc) {
      var meta = SERVICE_STATUS[svc.status] || SERVICE_STATUS.warn;
      var icons = { repo: "icon-memory", storage: "icon-storage", auth: "icon-lock", cloudmail: "icon-plug", onpush: "icon-tasks", agenda: "icon-calendar", gateway: "icon-gateway", backup: "icon-storage", tokens: "icon-overview" };
      return sourceCard("status-" + svc.key, icons[svc.key] || "icon-plug", svc.label,
        '<span class="status-indicator" data-status="' + meta[0] + '">' + meta[1] + "</span>",
        '<p class="subtle">' + C.escapeHtml(svc.summary || "") + "</p>",
        '<a class="button secondary small" href="' + C.escapeHtml(svc.href || "#") + '">配置</a>');
    }).join("");
    function count(key) {
      var value = sys.counts ? sys.counts[key] : null;
      return value === null || value === undefined ? "—" : String(value);
    }
    var cron = sys.cron || {};
    var cronText = cronIntervalLabel(cron.interval_hours) + "执行";
    if (cron.last_run_at) cronText += (cron.active ? " · 已生效" : " · 已超时") + " · 最近 " + (C.formatMinute(cron.last_run_at) || "");
    else cronText += " · 尚未观察到运行";
    var facts = [
      ["版本", C.escapeHtml(sys.version || "未知") + " · " + C.escapeHtml(sys.build_commit || "未知")],
      ["域名", C.escapeHtml(location.hostname)],
      ["MCP 工具", String(sys.mcp_tools == null ? "—" : sys.mcp_tools) + " 个"],
      ["Agent / MCP 服务", count("agents") + " / " + count("mcp_servers")],
      ["记忆 / Soul", count("memories") + " / " + count("souls")],
      ["日历 / 日程", count("calendars") + " / " + count("events")],
      ["云主机 / 保险库", count("machines") + " / " + count("vault_entries")],
      ["登录会话", String(state.sessions.length)],
      ["定时任务", C.escapeHtml(cronText)],
    ];
    return (
      '<p class="subtle">' + (gaps ? gaps + " 项待处理" : "全部服务已连接") + "</p>" +
      '<div class="source-cards">' + cards + "</div>" +
      '<dl class="system-facts">' +
      facts.map(function (row) { return "<div><dt>" + C.escapeHtml(row[0]) + "</dt><dd>" + row[1] + "</dd></div>"; }).join("") +
      "</dl>"
    );
  }

  function normalizeWidgetPages(widgets) {
    var pages = widgets && Array.isArray(widgets.pages) ? widgets.pages : [];
    var rows = widgets && widgets.rows === 1 ? 1 : 2;
    var slots = rows * 2;
    var out = [];
    for (var p = 0; p < 2; p++) {
      var row = Array.isArray(pages[p]) ? pages[p] : [];
      var page = [];
      for (var i = 0; i < slots; i++) page.push(typeof row[i] === "string" ? row[i] : null);
      out.push(page);
    }
    return { rows: rows, pages: out };
  }

  function featureDirty() {
    if (state.featuresPending) return false;
    if (JSON.stringify(state.sidebarWidgets) !== JSON.stringify(state.savedSidebarWidgets)) return true;
    if (state.cronInterval !== state.savedCronInterval) return true;
    return CRON_TASKS.some(function (task) {
      return Number(state.cronTaskHours[task[0]] ?? -1) !== Number(state.savedCronTaskHours[task[0]] ?? -1);
    });
  }

  function paintFeatureState() {
    var dirty = featureDirty();
    var save = document.querySelector('#features-form [type="submit"]');
    if (save) save.disabled = !dirty || state.busy;
    var hint = document.getElementById("features-dirty");
    if (hint) hint.hidden = !dirty;
  }

  // 长说明折进标题旁的 ⓘ，不写在界面正文里。
  function infoHint(text) {
    return '<span class="agenda-hint" tabindex="0" role="note" data-hint="' + C.escapeHtml(text) + '" aria-label="' + C.escapeHtml(text) + '">i</span>';
  }

  function cronSegment() {
    return (
      '<div class="segmented" role="group" aria-label="定时任务频率">' +
      CRON_INTERVAL_OPTIONS.map(function (option) {
        return (
          '<button type="button" class="segment" data-action="set-cron-interval" data-hours="' +
          option.hours +
          '" aria-pressed="' +
          (state.cronInterval === option.hours ? "true" : "false") +
          '">' +
          C.escapeHtml(option.label) +
          "</button>"
        );
      }).join("") +
      "</div>"
    );
  }

  function featuresPanel() {
    if (state.featuresPending) {
      return '<p class="subtle">正在读取功能设置</p>';
    }
    var dirty = featureDirty();
    var body =
      '<form id="features-form" class="stack" novalidate>' +
      '<div class="feature-cols">' +
      '<div class="stack feature-item"><h3>定时任务频率' + infoHint("全局默认值兼总开关，系统每小时检查一次，未到间隔不执行") + "</h3>" +
      cronSegment() +
      "</div>" +
      "</div>" +
      '<div class="stack feature-item"><h3>逐任务间隔' + infoHint("上面的频率是默认值兼总开关，关闭后全部停；每项可单独改。仓库每天自动检查一次、MiSub 按连接各自设置，不在这里") + "</h3>" +
      '<div class="cron-task-rows">' +
      CRON_TASKS.map(function (task) {
        var value = Number(state.cronTaskHours[task[0]] ?? -1);
        var options = [{ hours: -1, label: "跟随全局" }].concat(CRON_INTERVAL_OPTIONS);
        return '<div class="cron-task-row"><span>' + C.escapeHtml(task[1]) + "</span>" +
          '<select data-cron-task="' + task[0] + '" aria-label="' + C.escapeHtml(task[1]) + '间隔">' +
          options.map(function (option) {
            return '<option value="' + option.hours + '"' + (value === option.hours ? " selected" : "") + ">" +
              C.escapeHtml(option.label) + "</option>";
          }).join("") + "</select></div>";
      }).join("") +
      "</div></div>" +
      widgetsEditor() +
      fieldError("features-error", state.featuresError, "callout danger") +
      '<div class="row-actions"><button type="submit"' +
      (!dirty || state.busy ? " disabled" : "") +
      ">保存功能设置</button><span id=\"features-dirty\" class=\"subtle\"" +
      (dirty ? "" : " hidden") +
      ">未保存</span></div>" +
      "</form>";
    return body;
  }

  // 侧边栏小部件：最多两页。一页要么 4 个小部件（2x2，空位选「无」），
  // 要么 1 个大卡片占满整页；形态切换即改配置形状，保存时统一校验。
  function widgetsEditor() {
    var catalog = window.OPENMOS_WIDGETS || [];
    var small = catalog.filter(function (w) { return w.size !== "large"; });
    var large = catalog.filter(function (w) { return w.size === "large"; });
    var pages = state.sidebarWidgets.pages;
    function isLargePage(page) {
      return page.some(function (id) {
        return large.some(function (w) { return w.id === id; });
      });
    }
    function slotSelect(pageIndex, slotIndex) {
      var current = pages[pageIndex][slotIndex] || "";
      var options = '<option value=""' + (current === "" ? " selected" : "") + ">无</option>" +
        small.map(function (w) {
          return '<option value="' + w.id + '"' + (current === w.id ? " selected" : "") + ">" +
            C.escapeHtml(w.label) + "</option>";
        }).join("");
      return '<label class="widget-slot">位置 ' + (slotIndex + 1) +
        '<select data-widget-slot="' + pageIndex + "-" + slotIndex + '" aria-label="第 ' +
        (pageIndex + 1) + " 页位置 " + (slotIndex + 1) + ' 的小部件">' + options + "</select></label>";
    }
    var rows = state.sidebarWidgets.rows === 1 ? 1 : 2;
    var slots = rows * 2;
    function pageEditor(pageIndex) {
      var page = pages[pageIndex];
      var largeMode = isLargePage(page);
      var head =
        '<div class="widget-editor-head"><h4>第 ' + (pageIndex + 1) + ' 页</h4>' +
        '<div class="segmented" role="group" aria-label="第 ' + (pageIndex + 1) + ' 页形态">' +
        '<button type="button" class="segment" data-widget-mode="' + pageIndex + '-small" aria-pressed="' + (largeMode ? "false" : "true") + '">小部件</button>' +
        '<button type="button" class="segment" data-widget-mode="' + pageIndex + '-large" aria-pressed="' + (largeMode ? "true" : "false") + '">大卡片</button>' +
        "</div></div>";
      if (largeMode) {
        var current = page.filter(Boolean)[0] || "";
        var options = large.map(function (w) {
          return '<option value="' + w.id + '"' + (current === w.id ? " selected" : "") + ">" +
            C.escapeHtml(w.label) + "</option>";
        }).join("");
        return '<div class="widget-editor-page">' + head +
          '<label class="widget-editor-large">大卡片' +
          '<select data-widget-large="' + pageIndex + '" aria-label="第 ' + (pageIndex + 1) + ' 页大卡片">' +
          options + "</select></label></div>";
      }
      return '<div class="widget-editor-page">' + head +
        '<div class="widget-editor-grid">' +
        Array.from({ length: slots }, function (_, slotIndex) { return slotSelect(pageIndex, slotIndex); }).join("") +
        "</div></div>";
    }
    return (
      '<div class="stack feature-item"><h3>侧边栏小部件' +
      infoHint("标题下方固定区域，最多两页，悬停底部指示器换页；一页小部件或 1 个大卡片，同一部件只能出现一次") +
      "</h3>" +
      '<div class="widget-editor-head"><h4>显示行数</h4>' +
      '<div class="segmented" role="group" aria-label="小部件显示行数">' +
      '<button type="button" class="segment" data-widget-rows="1" aria-pressed="' + (rows === 1 ? "true" : "false") + '">一行</button>' +
      '<button type="button" class="segment" data-widget-rows="2" aria-pressed="' + (rows === 2 ? "true" : "false") + '">两行</button>' +
      "</div></div>" +
      [0, 1].map(pageEditor).join("") +
      "</div>"
    );
  }

  function setCronInterval(control) {
    var hours = Number(control.getAttribute("data-hours"));
    var known = CRON_INTERVAL_OPTIONS.some(function (option) {
      return option.hours === hours;
    });
    if (!known) return;
    state.cronInterval = hours;
    state.featuresError = "";
    state.focus = '[data-action="set-cron-interval"][data-hours="' + hours + '"]';
    render();
  }

  function submitFeatures() {
    state.featuresError = "";
    var seenWidgets = {};
    var duplicateWidget = false;
    state.sidebarWidgets.pages.forEach(function (page) {
      page.forEach(function (id) {
        if (!id) return;
        if (seenWidgets[id]) duplicateWidget = true;
        seenWidgets[id] = true;
      });
    });
    if (duplicateWidget) {
      state.featuresError = "同一小部件只能出现一次，请调整后再保存";
      render();
      return;
    }
    state.busy = true;
    render();
    C.api("PATCH", "/api/settings", {
      sidebar_pin_limit: state.savedPinLimit,
      cron_interval_hours: state.cronInterval,
      cron_task_hours: state.cronTaskHours,
      sidebar_widgets: state.sidebarWidgets,
    }).then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      var saved = result.data && result.data.settings;
      if (!result.data || result.data.ok !== true || !saved) {
        fail("", "featuresError", result, "保存失败，请重试");
        return;
      }
      state.savedPinLimit = Number(saved.sidebar_pin_limit);
      state.pinLimitInput = String(saved.sidebar_pin_limit);
      state.savedCronInterval = Number(saved.cron_interval_hours);
      state.cronInterval = state.savedCronInterval;
      if (saved.cron_task_hours) {
        state.savedCronTaskHours = Object.assign({}, saved.cron_task_hours);
        state.cronTaskHours = Object.assign({}, saved.cron_task_hours);
      }
      if (saved.sidebar_widgets) {
        state.savedSidebarWidgets = normalizeWidgetPages(saved.sidebar_widgets);
        state.sidebarWidgets = normalizeWidgetPages(saved.sidebar_widgets);
      }
      state.featuresError = "";
      render();
      // 系统状态里的「定时任务」行按新间隔重算，否则刚存完还显示旧频率
      loadSystem();
      window.dispatchEvent(new CustomEvent("openmos:sidebar-refresh"));
      toast("功能设置已保存");
    });
  }

  // ---- 同步与备份 ----

  function backupTargetName(id) {
    if (id === "github") return "GitHub 仓库";
    if (id === "webdav") return "WebDAV 网盘";
    return "未选择";
  }

  function backupTargetOf(id) {
    var backup = state.backup;
    if (!backup || !backup.targets) return null;
    return backup.targets[id] || null;
  }

  function humanBytes(value) {
    var bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
    if (bytes < 1024) return Math.round(bytes) + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(1) + " MB";
  }

  function backupSignature(id) {
    if (id === "github") {
      return JSON.stringify([
        String(state.ghOwner).trim(),
        String(state.ghRepo).trim(),
        String(state.ghBranch).trim(),
        String(state.ghPath).trim(),
        String(state.ghToken),
      ]);
    }
    return JSON.stringify([
      String(state.wdBase).trim(),
      String(state.wdUser).trim(),
      String(state.wdDir).trim(),
      String(state.wdPass),
    ]);
  }

  function backupPayload(id) {
    if (id === "github") {
      return {
        target: "github",
        owner: String(state.ghOwner).trim(),
        repo: String(state.ghRepo).trim(),
        branch: String(state.ghBranch).trim(),
        path_prefix: String(state.ghPath).trim(),
        token: String(state.ghToken),
      };
    }
    return {
      target: "webdav",
      base_url: String(state.wdBase).trim(),
      username: String(state.wdUser).trim(),
      remote_dir: String(state.wdDir).trim(),
      password: String(state.wdPass),
    };
  }

  function backupTestPassed(id) {
    var test = state.backupTest[id];
    return !!(test && test.ok && test.signature === backupSignature(id));
  }

  function backupButton(label, action, id, variant, disabled) {
    return (
      '<button type="button"' +
      (variant ? ' class="' + variant + '"' : "") +
      ' data-action="' +
      action +
      '" data-target="' +
      id +
      '"' +
      (disabled || state.busy ? " disabled" : "") +
      ">" +
      C.escapeHtml(label) +
      "</button>"
    );
  }

  function backupNote(id) {
    var test = state.backupTest[id];
    if (test && test.ok) {
      return (
        '<p id="backup-' +
        id +
        '-note" class="callout ok" role="status">' +
        C.escapeHtml(test.message) +
        "</p>"
      );
    }
    if (test && test.message) {
      return (
        '<p id="backup-' +
        id +
        '-note" class="callout danger" role="alert">' +
        C.escapeHtml(test.message) +
        "</p>"
      );
    }
    return '<p id="backup-' + id + '-note" class="callout" hidden></p>';
  }

  function backupGithubIsPublic() {
    if (state.backupTest.github.ok && state.backupTest.github.visibility === "public") return true;
    var target = backupTargetOf("github");
    return !!(target && target.visibility === "public");
  }

  function backupSavedLine(id) {
    var target = backupTargetOf(id);
    if (!target) return '<p class="subtle">还没有保存这个目标</p>';
    if (!target.enabled) return '<p class="subtle">这个目标已停用</p>';
    if (id === "github") {
      var where = (target.owner || "?") + "/" + (target.repo || "?") + "（" + (target.branch || "?") + "）";
      if (target.path_prefix) where += "，路径 " + target.path_prefix;
      return '<p class="subtle">已保存：' + C.escapeHtml(where) + "</p>";
    }
    var place = target.base_url || "?";
    if (target.remote_dir) place += "，目录 " + target.remote_dir;
    return '<p class="subtle">已保存：' + C.escapeHtml(place) + "</p>";
  }

  function githubCard() {
    var target = backupTargetOf("github");
    var tokenHint = target && target.has_token ? "已保存现值" : "建议使用 repo 权限的细粒度令牌";
    var tokenPlaceholder = target && target.has_token ? "清空表示不修改" : "粘贴访问令牌";
    return (
      '<div class="stack feature-item">' +
      '<label>仓库 owner<input data-field="ghOwner" name="ghOwner" type="text" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="例如 octocat" value="' +
      C.escapeHtml(state.ghOwner) +
      '" /></label>' +
      '<label>仓库名<input data-field="ghRepo" name="ghRepo" type="text" maxlength="100" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="例如 openmos-backup" value="' +
      C.escapeHtml(state.ghRepo) +
      '" /></label>' +
      '<label>分支<input data-field="ghBranch" name="ghBranch" type="text" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="例如 main" value="' +
      C.escapeHtml(state.ghBranch) +
      '" /></label>' +
      '<label>路径前缀<input data-field="ghPath" name="ghPath" type="text" maxlength="300" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="可留空，例如 backups" value="' +
      C.escapeHtml(state.ghPath) +
      '" /></label>' +
      '<label>访问令牌<input data-field="ghToken" name="ghToken" type="text" data-secret-input maxlength="1000" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="' +
      C.escapeHtml(tokenPlaceholder) +
      '" value="' +
      C.escapeHtml(state.ghToken) +
      '" /><span class="subtle field-hint">' +
      C.escapeHtml(tokenHint) +
      "</span></label>" +
      '<p id="backup-github-visibility" class="callout warn"' +
      (backupGithubIsPublic() ? "" : " hidden") +
      ">这个 GitHub 目标看起来是公开仓库，备份内容可能被其他人看到</p>" +
      backupNote("github") +
      '<div class="row-actions">' +
      backupButton("测试连接", "backup-test", "github", "secondary", false) +
      backupButton("保存", "backup-save", "github", "", !backupTestPassed("github")) +
      (target && target.enabled ? backupButton("立即备份", "backup-run", "github", "ghost", false) : "") +
      "</div>" +
      backupSavedLine("github") +
      "</div>"
    );
  }

  function webdavCard() {
    var target = backupTargetOf("webdav");
    var passwordHint = target && target.has_password ? "已预填现值，清空表示不修改" : "可留空";
    var passwordPlaceholder = target && target.has_password ? "清空表示不修改" : "粘贴密码";
    return (
      '<div class="stack feature-item">' +
      '<label>服务器地址<input data-field="wdBase" name="wdBase" type="url" maxlength="400" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="https://example.com/dav" value="' +
      C.escapeHtml(state.wdBase) +
      '" /></label>' +
      '<label>用户名<input data-field="wdUser" name="wdUser" type="text" maxlength="200" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="可留空" value="' +
      C.escapeHtml(state.wdUser) +
      '" /></label>' +
      '<label>远程目录<input data-field="wdDir" name="wdDir" type="text" maxlength="300" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="可留空，例如 openmos" value="' +
      C.escapeHtml(state.wdDir) +
      '" /></label>' +
      '<label>密码<input data-field="wdPass" name="wdPass" type="text" data-secret-input maxlength="1000" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="' +
      C.escapeHtml(passwordPlaceholder) +
      '" value="' +
      C.escapeHtml(state.wdPass) +
      '" /><span class="subtle field-hint">' +
      C.escapeHtml(passwordHint) +
      "</span></label>" +
      backupNote("webdav") +
      '<div class="row-actions">' +
      backupButton("测试连接", "backup-test", "webdav", "secondary", false) +
      backupButton("保存", "backup-save", "webdav", "", !backupTestPassed("webdav")) +
      (target && target.enabled ? backupButton("立即备份", "backup-run", "webdav", "ghost", false) : "") +
      "</div>" +
      backupSavedLine("webdav") +
      "</div>"
    );
  }

  function backupTargetSegment() {
    var options = [
      { value: "", label: "未选择" },
      { value: "github", label: "GitHub" },
      { value: "webdav", label: "WebDAV" },
    ];
    return (
      '<div class="segmented" role="group" aria-label="自动备份目标">' +
      options
        .map(function (option) {
          return (
            '<button type="button" class="segment" data-action="set-backup-target" data-target="' +
            option.value +
            '" aria-pressed="' +
            (state.backupTarget === option.value ? "true" : "false") +
            '">' +
            C.escapeHtml(option.label) +
            "</button>"
          );
        })
        .join("") +
      "</div>"
    );
  }

  function backupStatusBlock() {
    if (state.backupError) {
      return '<p class="callout danger" role="alert">' + C.escapeHtml(state.backupError) + "</p>";
    }
    if (!state.backup) return '<p class="subtle">正在读取备份状态</p>';
    var schedule = state.backup.schedule || {};
    var summary = schedule.last_summary || null;
    var rows = [];
    rows.push([
      "自动备份",
      schedule.auto_enabled ? "已开启（" + C.escapeHtml(backupTargetName(schedule.target)) + "）" : "已关闭",
    ]);
    if (summary) {
      var when = C.formatMinute(summary.at) || "未知时间";
      var trigger = summary.trigger === "scheduled" ? "定时" : "手动";
      rows.push(["上次备份", C.escapeHtml(when + " · " + trigger + " · " + backupTargetName(summary.target))]);
      if (summary.ok) {
        rows.push([
          "上次结果",
          "成功，" +
            C.escapeHtml(String(summary.files || 0) + " 个文件，" + humanBytes(summary.bytes)) +
            "，耗时 " +
            C.escapeHtml(String(summary.duration_ms || 0) + " ms"),
        ]);
      } else {
        rows.push([
          "上次结果",
          "失败：" + C.escapeHtml(schedule.last_error || summary.error || "未知原因"),
        ]);
      }
    } else {
      rows.push(["上次备份", "还没有备份记录"]);
    }
    rows.push(["执行间隔", C.escapeHtml(cronIntervalLabel(state.backup.interval_hours || state.savedCronInterval))]);
    var next = "";
    if (!schedule.auto_enabled) next = "自动备份已关闭";
    else if (schedule.auto_stopped_at) next = "连续失败已停损，手动备份成功或改配置后恢复";
    else if (!schedule.target) next = "还没有选择备份目标";
    else if (schedule.next_attempt_at && schedule.next_attempt_at > Date.now())
      next = "上次失败后退避中，下次不早于 " + (C.formatMinute(schedule.next_attempt_at) || "未知时间");
    else if (schedule.last_success_at === null || schedule.last_success_at === undefined) next = "还没有成功备份，下次定时任务会执行";
    else if (state.backup.next_due_at) next = "下次不早于 " + (C.formatMinute(state.backup.next_due_at) || "未知时间");
    else next = "等待下次定时任务";
    rows.push(["下次自动备份", C.escapeHtml(next)]);
    return C.facts(rows);
  }

  function backupAutoPanel() {
    var dirty = state.backupAuto !== state.savedBackupAuto || state.backupTarget !== state.savedBackupTarget;
    return (
      '<form id="backup-auto-form" class="stack inline-panel" novalidate>' +
      "<h3>自动备份" + infoHint("跟随「定时任务频率」，达到间隔后在下一次定时任务里执行") + "</h3>" +
      '<div class="perm-row"><div class="perm-meta"><strong>自动备份</strong><span class="subtle">' +
      (state.backupAuto ? "已开启" : "已关闭") +
      '</span></div><button type="button" class="switch" role="switch" aria-checked="' +
      (state.backupAuto ? "true" : "false") +
      '" data-action="toggle-backup-auto" aria-label="自动备份"><span class="switch-knob"></span></button></div>' +
      '<div class="stack"><span>备份目标</span>' +
      backupTargetSegment() +
      "</div>" +
      (state.backupAuto && !state.backupTarget
        ? '<p class="callout warn">还没有选择备份目标，自动备份不会执行</p>'
        : "") +
      fieldError("backup-auto-error", state.backupScheduleError, "callout danger") +
      '<div class="row-actions"><button type="submit"' +
      (!dirty || state.busy ? " disabled" : "") +
      ">保存自动备份</button><span class=\"subtle\"" +
      (dirty ? "" : " hidden") +
      ">有改动尚未保存</span></div>" +
      "</form>"
    );
  }

  function currentBackupTab() {
    return state.backupTab === "webdav" ? "webdav" : "github";
  }

  function backupTabButton(id) {
    return (
      '<button type="button" class="page-tab" data-action="set-backup-tab" data-target="' +
      id +
      '" aria-selected="' +
      (currentBackupTab() === id ? "true" : "false") +
      '">' +
      C.escapeHtml(backupTargetName(id)) +
      "</button>"
    );
  }

  function backupTargets() {
    return (
      '<div><div class="page-tabs" role="tablist" aria-label="备份目标">' +
      backupTabButton("github") +
      backupTabButton("webdav") +
      "</div>" +
      (currentBackupTab() === "github" ? githubCard() : webdavCard()) +
      "</div>"
    );
  }

  function backupPanel() {
    if (state.backupPending) {
      return '<p class="subtle">正在读取备份状态</p>';
    }
    var github = backupTargetOf("github");
    var webdav = backupTargetOf("webdav");
    return (
      ((github && github.has_token) || (webdav && webdav.has_password) ? C.credentialNotice() : "") +
      '<div class="stack" id="backup-status"><h3>备份状态</h3>' +
        backupStatusBlock() +
        "</div>" +
        backupTargets() +
        backupAutoPanel() +
        backupRestorePanel()
    );
  }

  function backupRestorePanel() {
    var preview = restore.preview;
    var entries = preview ? Object.values(preview.plan) : [];
    var rows = entries.map(function (board) {
      var summary = "新增 " + board.insert + " · 更新 " + board.update + " · 相同 " + board.unchanged + " · 跳过 " + board.skip;
      if (board.unreadable) summary += " · 无法解密 " + board.unreadable;
      if (board.reasons.length) summary += " · " + board.reasons.join("；");
      return [C.escapeHtml(board.label), C.escapeHtml(summary)];
    });
    var busy = restore.busy || state.busy;
    var actions = '<button type="button" data-action="restore-dry-run"' + (busy || !restore.file ? " disabled" : "") + '>预览恢复</button>';
    if (preview) {
      actions += '<button type="button" data-action="restore-snapshot"' + (busy ? " disabled" : "") + '>下载恢复前快照</button>' +
        '<button type="button" data-action="restore-apply"' + (busy || !restore.snapshot ? " disabled" : "") + '>确认恢复</button>';
    }
    return '<section class="stack inline-panel" aria-labelledby="backup-restore-heading">' +
      '<h3 id="backup-restore-heading">恢复备份' + infoHint("上传 OpenMos 的未压缩 ZIP 备份。恢复按主键合并，库中其他记录会保留。请先保存恢复前快照") + '</h3>' +
      '<label for="backup-restore-file">选择 ZIP 备份</label><input id="backup-restore-file" type="file" accept=".zip,application/zip"' +
      (busy ? " disabled" : "") + '>' +
      (restore.file ? '<p class="subtle">' + C.escapeHtml(restore.file.name) + '</p>' : '') +
      (rows.length ? C.facts(rows) : preview ? '<p class="subtle">备份中没有可预览的记录</p>' : '') +
      '<div class="row-actions">' + actions + '</div>' +
      '<p role="status" class="' + (restore.error ? "callout danger" : "subtle") + '"' +
      (restore.message ? "" : " hidden") + '>' + C.escapeHtml(restore.message) + '</p></section>';
  }

  async function runBackupRestore(step) {
    if (restore.busy || state.busy || !restore.file || (step !== "dry-run" && !restore.preview) ||
        (step === "apply" && !restore.snapshot)) return;
    if (step === "dry-run") { restore.preview = null; restore.snapshot = false; }
    restore.busy = true;
    restore.error = false;
    restore.message = step === "apply" ? "正在恢复" : step === "snapshot" ? "正在生成快照" : "正在检查备份";
    render();
    var headers = { "content-type": "application/zip" };
    if (restore.preview) headers["x-backup-confirmation"] = restore.preview.confirmation_code;
    try {
      var response = await fetch("/api/backup/restore/" + step, {
        method: "POST", credentials: "same-origin", headers: headers, body: restore.file
      });
      if (response.ok && step === "snapshot") {
        var link = document.createElement("a");
        var url = URL.createObjectURL(await response.blob());
        link.href = url;
        link.download = "openmos-before-restore.zip";
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
        restore.snapshot = true;
        restore.message = "已开始下载快照，保存后可确认恢复";
      } else {
        var data = await response.json();
        if (loggedOut({ status: response.status, data: data })) return;
        if (!response.ok || !data.ok) {
          if (response.status === 409) { restore.preview = null; restore.snapshot = false; }
          throw new Error(C.explain(data.error, "操作失败，请重试"));
        }
        if (step === "dry-run") {
          restore.preview = data.preview;
          restore.message = "预览完成";
        } else {
          restore.preview = null;
          restore.snapshot = false;
          restore.file = null;
          restore.message = "恢复完成，共写入 " + data.result.changed + " 条记录";
          refreshBackup().catch(function () {});
        }
      }
    } catch (error) {
      restore.error = true;
      restore.message = error.message === "Failed to fetch" ? "网络异常，请重试" : error.message;
    } finally {
      restore.busy = false;
      render();
    }
  }

  // 仓库存储是记忆/Soul/Skill/MCP 端点的在线存储，面板直接读写仓库；
  // 备份是把整库导出一份副本到 GitHub 仓库或 WebDAV，两者不是一回事，
  // 在系统设置里各占一个分区，不混在一起。
  function repoPanel() {
    return repoStoragePanel();
  }

  // ---- 数据源 --------------------------------------------------------------
  // 只放给面板提供外部数据的来源；系统自身功能不在这里。

  function tokensDirty() {
    return String(state.tokensCiUserInput).trim() !== state.savedTokensCiUser;
  }

  function paintTokensState() {
    var save = document.querySelector('#tokens-ci-form [type="submit"]');
    if (save) save.disabled = !tokensDirty() || state.busy;
    var hint = document.getElementById("tokens-dirty");
    if (hint) hint.hidden = !tokensDirty();
  }

  function tokensPanel() {
    var dirty = tokensDirty();
    return (
      '<form id="tokens-ci-form" class="stack" novalidate>' +
      '<label><span>账号' + infoHint("tokens.ci 上的用户名，用量统计按这个账号拉取") + '</span><input data-field="tokensCiUserInput" name="tokensCiUserInput" type="text" maxlength="64" autocomplete="off" autocapitalize="none" spellcheck="false" value="' +
      C.escapeHtml(state.tokensCiUserInput) +
      '" /></label>' +
      fieldError("tokens-error", state.tokensError, "callout danger") +
      '<div class="row-actions"><button type="submit"' +
      (!dirty || state.busy ? " disabled" : "") +
      '>保存</button><span id="tokens-dirty" class="subtle"' +
      (dirty ? "" : " hidden") +
      ">有改动尚未保存</span></div></form>"
    );
  }

  function submitTokens() {
    var tokensUser = String(fieldValue("tokensCiUserInput")).trim();
    state.tokensCiUserInput = tokensUser;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(tokensUser)) {
      state.tokensError = "模型用量账号只能包含字母、数字、点、下划线和连字符";
      state.focus = '[data-field="tokensCiUserInput"]';
      render();
      return;
    }
    state.tokensError = "";
    state.busy = true;
    render();
    C.api("PATCH", "/api/settings", { tokens_ci_user: tokensUser }).then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      var saved = result.data && result.data.settings;
      if (!result.data || result.data.ok !== true || !saved) {
        fail('[data-field="tokensCiUserInput"]', "tokensError", result, "保存失败，请重试");
        return;
      }
      if (saved.tokens_ci_user) {
        state.savedTokensCiUser = String(saved.tokens_ci_user);
        state.tokensCiUserInput = state.savedTokensCiUser;
      }
      render();
      toast("用量账号已保存");
    });
  }

  function authPanel() {
    var body;
    if (state.authConnError) body = '<p class="callout danger" role="alert">' + C.escapeHtml(state.authConnError) + "</p>";
    else if (!state.authConn) body = '<p class="subtle">正在读取</p>';
    else if (state.authConn.configured) body = C.facts([["地址", C.escapeHtml(state.authConn.endpoint || "")]]);
    else body = '<p class="subtle">未连接</p>';
    return body;
  }

  function loadAuthConn() {
    C.api("GET", "/api/vault/auth/settings").then(function (result) {
      if (result.status === 401) return;
      if (result.data && result.data.ok) {
        state.authConn = result.data;
        state.authConnError = "";
      } else {
        state.authConnError = C.explain(result.data && result.data.error, "读取 Auth 连接失败");
      }
      render();
    }).catch(function () {
      state.authConnError = "读取 Auth 连接失败";
      render();
    });
  }

  function sourceCard(id, icon, title, badge, body, actions, wide) {
    return (
      '<section class="source-card' + (wide ? " is-wide" : "") + '" id="' + id + '">' +
      '<div class="source-card-head">' +
      '<span class="source-card-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><use href="/icons.svg#' + icon + '"/></svg></span>' +
      '<h3 class="source-card-title">' + C.escapeHtml(title) + "</h3>" +
      (badge ? '<span class="source-card-badge">' + badge + "</span>" : "") +
      (actions ? '<span class="source-card-actions">' + actions + "</span>" : "") +
      "</div>" +
      '<div class="source-card-body">' + body + "</div>" +
      "</section>"
    );
  }

  function sourcesPanel() {
    var authBadge = "";
    if (state.authConn) {
      authBadge = state.authConn.configured
        ? '<span class="status-indicator" data-status="ok">已连接</span>'
        : '<span class="status-indicator" data-status="idle">未连接</span>';
    }
    var tokensBadge = state.savedTokensCiUser
      ? '<span class="status-indicator" data-status="ok">' + C.escapeHtml(state.savedTokensCiUser) + "</span>"
      : "";
    return (
      '<div class="source-cards">' +
      sourceCard("sources-agenda", "icon-calendar", "日程", "", "<div data-agenda-config></div>", "", true) +
      sourceCard("sources-auth", "icon-lock", "Auth 验证码", authBadge, authPanel(),
        '<button type="button" class="secondary small" data-action="auth-settings">设置</button>') +
      sourceCard("sources-tokens", "icon-gateway", "模型用量 · tokens.ci", tokensBadge, tokensPanel()) +
      "</div>"
    );
  }

  // 日程数据源模块自己维护状态，这里只把宿主节点交给它挂载；设置页
  // 重渲染会重建宿主，模块按自己的状态重画，不丢数据。
  function mountSources() {
    var agendaHost = document.querySelector("[data-agenda-config]");
    if (agendaHost && window.AgendaConfig) window.AgendaConfig.mount(agendaHost);
  }

  var REPO_STATUS = {
    unconfigured: ["idle", "未配置"], app_configured: ["warn", "已配置应用"],
    installed_unselected: ["warn", "待选择仓库"], ready: ["ok", "已就绪"],
    shared_readonly: ["warn", "共享只读"], public_blocked: ["danger", "仓库已公开"], error: ["danger", "异常"],
  };
  var REPO_DOMAINS = [["skill", "Skill"], ["mcp", "MCP 端点"], ["soul", "Soul"], ["memory", "记忆"]];
  function repoReady() { return state.repoStatus && state.repoStatus.status === "ready"; }
  function repoErrorText(result, fallback) {
    var code = result && result.data && result.data.code;
    if (code === "repository_not_installed") return "请先完成仓库存储安装与绑定";
    if (code === "repository_readonly") return "仓库有共享者，当前为只读";
    if (code === "repository_timeout") return "GitHub 响应超时，可以稍后重试；重复导出不会产生重复文件";
    if (code === "repository_rate_limited") return "GitHub 接口限流，请过几分钟再试";
    if (code === "repository_secret_blocked") return "待导出的内容含敏感凭据，已被拦截；请先在对应条目里换掉明文密钥";
    if (code === "repository_conflict") return "仓库内容与本地不一致，请先重新检查后再导出";
    return C.explain(result && result.data && result.data.error, fallback);
  }
  // 导出比其它动作慢得多（后端要逐条写 GitHub），单独给一条超时线：60 秒。
  // 内存 43 条这类分片提交的正常耗时远在 60 秒以内，只有后端卡住才会踩到。
  var REPO_EXPORT_TIMEOUT_MS = 60000;
  var repoExportTimer = null;
  function repoExportSeconds() {
    return Math.max(0, Math.floor((Date.now() - state.repoExport.since) / 1000));
  }
  // 只改那一行按钮的文本与 aria，不整页重绘：整页重绘会重建 DOM、丢焦点与
  // 滚动位置，每秒一次根本不能用。
  function pumpRepoExport() {
    var node = document.querySelector('[data-action="repo-migrate"][data-domain="' + state.repoExport.domain + '"]');
    if (node) {
      node.textContent = "导出中… " + repoExportSeconds() + " 秒";
      node.setAttribute("aria-busy", "true");
    }
  }
  function stopRepoExportTimer() {
    if (repoExportTimer != null) clearInterval(repoExportTimer);
    repoExportTimer = null;
  }
  // 导出开始时先整页重绘一次（所有按钮进入禁用态），之后只由 pumpRepoExport
  // 更新被点那一行的文本。
  function startRepoExport(domain) {
    state.repoExport = { domain: domain, since: Date.now() };
    state.repoBusy = true;
    render();
    stopRepoExportTimer();
    repoExportTimer = setInterval(pumpRepoExport, 1000);
    pumpRepoExport();
  }
  function endRepoExport() {
    stopRepoExportTimer();
    state.repoBusy = false;
    state.repoExport = { domain: "", since: 0 };
  }
  function repoRowResultText(result) {
    var count = Number(result && result.count) || 0;
    var sha = String((result && result.commit_sha) || "").slice(0, 7);
    var head = result && result.unchanged ? "内容未变，已是最新" : "已导出 " + count + " 条";
    return sha ? head + " · " + sha : head;
  }
  function repoExportSucceeded(result) {
    return !!result && !(result.status >= 400) && !(result.data && result.data.ok === false);
  }
  function repoExportFailed(result) {
    endRepoExport();
    if (result && result.data && result.data.code) {
      toast(repoErrorText(result, "导出失败"));
    } else {
      // 没有 code 的失败沿用后端原文；后端连原文都没给时才用兜底文案。
      toast(C.explain(result && result.data && result.data.error, "导出失败"));
    }
    render();
  }
  // 导出成功：unchanged 与真导出分开说，行内结果两种情况都显示 commit 短 sha。
  function repoExportDone(domain, data) {
    endRepoExport();
    var payload = data || {};
    state.repoResults[domain] = payload;
    var name = "这一类数据";
    REPO_DOMAINS.forEach(function (entry) { if (entry[0] === domain) name = entry[1]; });
    toast(payload.unchanged
      ? name + "内容未变，已是最新 · commit " + (String(payload.commit_sha || "").slice(0, 7) || "—")
      : "已导出 " + (Number(payload.count) || 0) + " 条 · " + name);
    render();
  }
  function normalizeCutover(value) {
    var aliases = { skills: "skill", mcp_servers: "mcp", mcp_endpoints: "mcp", souls: "soul", memories: "memory" };
    var out = {};
    if (Array.isArray(value)) value.forEach(function (key) { out[aliases[key] || key] = true; });
    else if (value && typeof value === "object") Object.keys(value).forEach(function (key) { if (value[key]) out[aliases[key] || key] = true; });
    return out;
  }
  // 安装与仓库列表只在「刷新」时从 GitHub 取一次，取到后就留在 state 里：
  // 面板重绘、切换分区、重新进入设置页都不该把下拉清空。任何一项安装读不到
  // 仓库时保留安装分组，并在分组下方说明原因。
  function repoInstallationsOf(data) {
    var list = data && Array.isArray(data.installations) ? data.installations : [];
    return list.map(function (inst) {
      return {
        installation_id: String(inst.installation_id),
        account: inst.account || "GitHub",
        list_error: typeof inst.list_error === "string" ? inst.list_error : "",
        // 仓库行原样留下 repo_id/full_name/private/default_branch/owner，
        // 只丢掉连 id 或全名都没有、选了也绑不上的行。
        repositories: (Array.isArray(inst.repositories) ? inst.repositories : []).filter(function (repo) { return repo && repo.repo_id != null && repo.full_name; })
      };
    });
  }
  function repoPrivateCount() {
    var total = 0;
    state.repoInstallations.forEach(function (inst) { total += (inst.repositories || []).filter(function (repo) { return repo.private; }).length; });
    return total;
  }
  function repoOptionsHtml() {
    return state.repoInstallations.map(function (inst) {
      // 一个仓库都没读到的安装不留下空分组；原因单独占一行，不和仓库选项混在一起。
      var repos = inst.repositories || [];
      if (!repos.length) return inst.list_error ? '<option value="" disabled>' + C.escapeHtml(inst.list_error) + '</option>' : '';
      var rows = repos.map(function (repo) {
        var value = inst.installation_id + ":" + repo.repo_id;
        return '<option value="' + C.escapeHtml(value) + '"' + (repo.private ? '' : ' disabled') + (state.repoSelected === value ? ' selected' : '') + '>' + C.escapeHtml(repo.full_name) + (repo.private ? '' : ' · 公开仓库不可用') + '</option>';
      }).join("");
      return '<optgroup label="' + C.escapeHtml(inst.account || "GitHub") + '">' + rows + '</optgroup>';
    }).join("");
  }
  function repoPickerHint() {
    if (!state.repoInstallations.length) return '还没有读到安装；装好应用后点上面的「刷新」拉取仓库列表';
    if (!repoPrivateCount()) return '应用已安装，但读到的仓库里没有私人仓库；仓库存储只支持私人仓库，请把仓库设为私人或调整应用授权后再点「刷新」';
    return "";
  }
  function loadRepoStatus(silent) {
    if (!silent) { state.repoError = ""; render(); }
    return C.api("GET", "/api/repo-storage/status").then(function (result) {
      if (result.status >= 400 || !result.data || result.data.status == null) throw new Error("读取仓库存储状态失败");
      state.repoStatus = result.data;
      if (result.data.installation_id && result.data.repo_id) {
        state.repoSelected = String(result.data.installation_id) + ":" + String(result.data.repo_id);
      } else if (!result.data.repo_full_name) {
        state.repoSelected = "";
      }
      state.repoError = "";
      state.repoCutover = normalizeCutover(result.data.cutover_domains);
      render();
      return result.data;
    }).catch(function (error) {
      state.repoError = error.message || "读取仓库存储状态失败";
      render();
      throw error;
    });
  }
  // 初次配置与重新配置共用一张表单。私钥从不回显：重新配置时留空表示沿用
  // 已保存的私钥，只有填了新内容才会替换。
  function repoAppForm(reconfigure) {
    return '<form class="stack" id="repo-app-form">' +
      '<label>App ID<input name="app_id" autocomplete="off" inputmode="numeric" value="' + C.escapeHtml(state.repoAppId) + '"' + (reconfigure ? '' : ' required') + '></label>' +
      '<label>App slug<input name="app_slug" autocomplete="off" value="' + C.escapeHtml(state.repoAppSlug) + '"></label>' +
      '<label>Client ID<input name="client_id" autocomplete="off" value="' + C.escapeHtml(state.repoClientId) + '" placeholder="Iv23…"></label>' +
      '<label><span>Client secret' + infoHint("同一个 App 同时用于 GitHub 登录：Client ID 与 Client secret 在 App 设置页生成，回调 URL 填 " + location.origin + "/api/v1/auth/github/callback（两个域名各填一条）") + '</span><input name="client_secret" type="password" autocomplete="off" placeholder="' + (reconfigure ? '留空表示不修改' : '在 App 设置里生成') + '"></label>' +
      '<label><span>私钥' + infoHint(reconfigure
        ? "留空表示不改私钥；粘贴新私钥会替换已保存的那份；PKCS#1 与 PKCS#8 私钥都能直接用"
        : "GitHub App 生成的私钥原样粘贴即可，不必自己转换格式") + '</span><textarea name="private_key" rows="4" autocomplete="off" autocapitalize="off" spellcheck="false" style="-webkit-text-security:disc" placeholder="' + (reconfigure ? '留空表示不修改私钥' : '-----BEGIN RSA PRIVATE KEY-----') + '"' + (reconfigure ? '' : ' required') + '></textarea></label>' +
      '<div class="row-actions"><button type="submit"' + (state.repoBusy ? ' disabled aria-busy="true">保存中…' : '>保存') + '</button>' +
      (reconfigure ? button("取消", "repo-app-cancel", "ghost", state.repoBusy) : '') +
      '</div></form>';
  }
  function repoStoragePanel() {
    var s = state.repoStatus;
    var head =
      '<section class="source-card" id="repo-storage-panel" aria-labelledby="repo-storage-title">' +
      '<div class="source-card-head">' +
      '<span class="source-card-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><use href="/icons.svg#icon-memory"/></svg></span>' +
      '<h3 class="source-card-title" id="repo-storage-title">GitHub 仓库存储' +
      infoHint("记忆、Soul、Skill 与 MCP 端点直接读写绑定的私人仓库，改动即提交；这是在线存储，不是备份副本") +
      "</h3>";
    if (state.repoError) {
      return '<div class="source-cards">' + head + '</div><div class="source-card-body">' +
        '<p class="callout danger" role="alert">' + C.escapeHtml(state.repoError) + '</p>' +
        '<div class="row-actions"><button type="button" class="secondary" data-action="repo-retry">重试</button></div>' +
        "</div></section></div>";
    }
    if (!s) {
      return '<div class="source-cards">' + head + '</div><div class="source-card-body">' +
        '<p class="subtle">正在读取</p></div></section></div>';
    }
    var meta = REPO_STATUS[s.status] || REPO_STATUS.error;
    var statusCard = head +
      '<span class="source-card-badge"><span class="status-indicator" data-status="' + meta[0] + '">' + meta[1] + "</span></span></div>" +
      '<div class="source-card-body">';
    var statusFacts = [];
    if (s.repo_full_name) statusFacts.push(["仓库", C.escapeHtml(s.repo_full_name)]);
    if (Number(s.shared_count) > 0) {
      statusFacts.push(["共享者", Number(s.shared_count) + (Array.isArray(s.shared_names) && s.shared_names.length ? "（" + C.escapeHtml(s.shared_names.join("、")) + "）" : "")]);
    }
    var checkedText = "尚未检查";
    if (s.last_checked_at != null && s.last_checked_at !== "") {
      var checkedAt = typeof s.last_checked_at === "number" ? s.last_checked_at : Date.parse(s.last_checked_at);
      checkedText = Number.isFinite(checkedAt) ? (C.formatMinute(checkedAt) || "尚未检查") : "尚未检查";
    }
    statusFacts.push(["最近检查", C.escapeHtml(checkedText)]);
    statusCard += C.facts(statusFacts);
    if (s.last_error) statusCard += '<p class="callout danger" role="alert">' + C.escapeHtml(s.last_error) + "</p>";
    if (s.status !== "unconfigured") {
      statusCard += '<div class="row-actions">' +
        '<button type="button" class="secondary" data-action="repo-check"' + (!s.repo_full_name || state.repoBusy ? ' disabled title="请先绑定仓库"' : "") + ">重新检查</button>" +
        '<button type="button" class="danger" data-action="repo-unbind"' + (!s.repo_full_name || state.repoBusy ? ' disabled title="当前没有绑定仓库"' : "") + ">解绑</button>" +
        "</div>";
    }
    statusCard += "</div></section>";

    var bindCard =
      '<section class="source-card" aria-labelledby="repo-bind-title">' +
      '<div class="source-card-head">' +
      '<span class="source-card-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><use href="/icons.svg#icon-plug"/></svg></span>' +
      '<h3 class="source-card-title" id="repo-bind-title">绑定配置</h3></div>' +
      '<div class="source-card-body">';
    if (s.status === "unconfigured") {
      bindCard += repoAppForm(false);
    } else {
      var appFacts = [];
      if (s.app_id) appFacts.push(["App ID", C.escapeHtml(String(s.app_id))]);
      if (s.app_slug) appFacts.push(["App slug", C.escapeHtml(String(s.app_slug))]);
      if (s.client_id) appFacts.push(["Client ID", C.escapeHtml(String(s.client_id))]);
      appFacts.push(["GitHub 登录", s.github_login_configured ? "已配置" : "未配置"]);
      bindCard += C.facts(appFacts);
      if (state.repoAppEdit) bindCard += repoAppForm(true);
      else bindCard += '<div class="row-actions">' + button("重新配置", "repo-app-edit", "secondary", state.repoBusy) + "</div>";
      var boundOption = "";
      if (s.repo_full_name && state.repoSelected && !state.repoInstallations.length) {
        boundOption = '<option value="' + C.escapeHtml(state.repoSelected) + '" selected>' + C.escapeHtml(s.repo_full_name) + "</option>";
      }
      bindCard +=
        '<div class="repo-bind-row">' +
        '<label class="repo-bind-select">仓库<select data-repo-select><option value="">选择私人仓库</option>' + boundOption + repoOptionsHtml() + "</select></label>" +
        '<button type="button" data-action="repo-bind"' + (!state.repoSelected || state.repoBusy ? " disabled" : "") + ">绑定</button>" +
        "</div>" +
        '<div class="row-actions">' +
        '<a class="button secondary' + (s.install_url ? "" : " disabled") + '"' + (s.install_url ? ' href="' + C.escapeHtml(s.install_url) + '" target="_blank" rel="noopener"' : ' aria-disabled="true" title="安装地址暂不可用"') + ">安装 GitHub App</a>" +
        '<button type="button" class="secondary" data-action="repo-refresh-installs"' + (state.repoBusy ? " disabled" : "") + ">刷新仓库列表</button>" +
        "</div>";
      var pickerHint = s.repo_full_name ? "" : repoPickerHint();
      if (pickerHint) bindCard += '<p class="subtle field-hint">' + C.escapeHtml(pickerHint) + "</p>";
    }
    bindCard += "</div></section>";

    var migrateCard =
      '<section class="source-card" aria-labelledby="repo-migrate-title">' +
      '<div class="source-card-head">' +
      '<span class="source-card-icon" aria-hidden="true"><svg class="icon" viewBox="0 0 24 24"><use href="/icons.svg#icon-tasks"/></svg></span>' +
      '<h3 class="source-card-title" id="repo-migrate-title">迁移与读取' +
      infoHint("导出把这一类数据写进仓库；「从仓库读取」打开后，这一类数据直接从 GitHub 仓库读取和写入，关闭则读数据库") +
      "</h3></div>" +
      '<div class="source-card-body">' +
      REPO_DOMAINS.map(function (domain) {
        var ready = repoReady();
        var result = state.repoResults[domain[0]];
        var exporting = !!(state.repoExport && state.repoExport.domain === domain[0]);
        var migrateLabel = exporting ? "导出中… " + repoExportSeconds() + " 秒" : "导出";
        return '<div class="repo-domain-row">' +
          '<span class="repo-domain-name"><strong>' + domain[1] + "</strong>" +
          (result ? '<span class="subtle">' + C.escapeHtml(repoRowResultText(result)) + "</span>" : "") +
          "</span>" +
          '<span class="repo-domain-actions">' +
          '<button type="button" class="secondary" data-action="repo-migrate" data-domain="' + domain[0] + '"' + (exporting ? ' aria-busy="true"' : "") + (!ready || state.repoBusy ? ' disabled title="仓库需就绪且可写"' : "") + ">" + migrateLabel + "</button>" +
          '<span class="repo-cutover"><span class="subtle">从仓库读取</span>' +
          '<button type="button" class="switch" role="switch" aria-label="' + domain[1] + '从仓库读取" aria-checked="' + (!!state.repoCutover[domain[0]]) + '" data-action="repo-cutover" data-domain="' + domain[0] + '"' + (!ready || state.repoBusy ? ' disabled title="仓库需就绪且可写"' : "") + '><span class="switch-knob"></span></button>' +
          '<span class="subtle repo-cutover-state">' + (state.repoCutover[domain[0]] ? "已开启 · 读仓库" : "已关闭 · 读数据库") + "</span></span>" +
          "</span></div>";
      }).join("") +
      "</div></section>";

    return '<div class="source-cards">' + statusCard + bindCard + migrateCard + "</div>";
  }
  function repoAction(method, path, body, fallback) {
    if (state.repoBusy) return Promise.resolve();
    state.repoBusy = true; render();
    return C.api(method, path, body).then(function (result) {
      state.repoBusy = false;
      if (result.status >= 400 || (result.data && result.data.ok === false)) { toast(repoErrorText(result, fallback)); render(); return false; }
      return loadRepoStatus(true).catch(function () {}).then(function () { render(); toast("操作完成"); return true; });
    }).catch(function () { state.repoBusy = false; toast("网络异常，请重试"); render(); return false; });
  }
  function refreshRepoInstallations() {
    state.repoBusy = true; render();
    C.api("POST", "/api/repo-storage/installations/refresh", {}).then(function (result) {
      state.repoBusy = false;
      if (!result.status || result.status >= 400 || (result.data && result.data.ok === false)) { toast(repoErrorText(result, "刷新安装失败")); render(); return; }
      state.repoInstallations = repoInstallationsOf(result.data);
      if (!(state.repoStatus && state.repoStatus.repo_full_name)) state.repoSelected = "";
      if (!state.repoInstallations.length) toast("应用还没有安装到任何账号，请先点「安装」");
      else if (!repoPrivateCount()) toast("读到安装，但没有私人仓库可用");
      else toast("已刷新，共 " + repoPrivateCount() + " 个私人仓库");
      render();
    }).catch(function () { state.repoBusy = false; toast("网络异常，请重试"); render(); });
  }
  // 重新配置入口：把当前 App 资料填进表单再展开，私钥一栏永远留空。
  function openRepoAppEdit() {
    var s = state.repoStatus || {};
    state.repoAppId = s.app_id == null ? "" : String(s.app_id);
    state.repoAppSlug = s.app_slug == null ? "" : String(s.app_slug);
    state.repoClientId = s.client_id == null ? "" : String(s.client_id);
    state.repoAppEdit = true;
    state.focus = '#repo-app-form [name="private_key"]';
    render();
  }
  function closeRepoAppEdit() {
    state.repoAppEdit = false;
    state.repoAppId = "";
    state.repoAppSlug = "";
    state.repoClientId = "";
    state.focus = '[data-action="repo-app-edit"]';
    render();
  }
  function submitRepoApp(form) {
    var appId = form.elements.app_id.value.trim();
    var slug = form.elements.app_slug.value.trim();
    // 私钥不回显，留空就是沿用已保存的那份；只有填了内容才随请求一起发出去。
    var privateKey = form.elements.private_key.value;
    if (!/^\d+$/.test(appId)) { toast("请填写 GitHub App 的数字 App ID"); return; }
    var clientId = form.elements.client_id.value.trim();
    var clientSecret = form.elements.client_secret.value.trim();
    state.repoAppId = appId; state.repoAppSlug = slug; state.repoClientId = clientId;
    var payload = { app_id: Number(appId), app_slug: slug, client_id: clientId };
    if (privateKey.trim()) payload.private_key = privateKey;
    if (clientSecret) payload.client_secret = clientSecret;
    form.elements.private_key.value = ""; form.elements.client_secret.value = "";
    state.repoBusy = true; render();
    C.api("PUT", "/api/repo-storage/app", payload).then(function (result) {
      state.repoBusy = false; payload.private_key = ""; payload.client_secret = "";
      if (result.status >= 400) { toast(repoErrorText(result, "保存应用失败")); render(); return; }
      state.repoAppEdit = false;
      toast(result.data && result.data.private_key_kept ? "应用已保存，私钥未改动" : "应用已保存");
      loadRepoStatus(true).then(render).catch(function () {});
    }).catch(function () { state.repoBusy = false; payload.private_key = ""; payload.client_secret = ""; toast("网络异常，请重试"); render(); });
  }

  function resetBackupTest(id) {
    state.backupTest[id] = { ok: false, message: "", visibility: "", signature: "" };
    paintBackupTarget(id);
  }

  function paintBackupTarget(id) {
    var passed = backupTestPassed(id);
    var test = state.backupTest[id];
    var save = document.querySelector('[data-action="backup-save"][data-target="' + id + '"]');
    if (save) save.disabled = !passed || state.busy;
    var note = document.getElementById("backup-" + id + "-note");
    if (note) {
      if (passed && test.message) {
        note.className = "callout ok";
        note.textContent = test.message;
        note.hidden = false;
      } else if (test.message) {
        note.className = "callout danger";
        note.textContent = test.message;
        note.hidden = false;
      } else {
        note.className = "callout";
        note.textContent = "";
        note.hidden = true;
      }
    }
    if (id === "github") {
      var warn = document.getElementById("backup-github-visibility");
      if (warn) warn.hidden = !backupGithubIsPublic();
    }
  }

  // 备份凭据预填：目标存了凭据时经 reveal 拉一次明文填进表单 state，
  // 卡片渲染时带出来；用户已经在框里输入内容时不覆盖。
  function ensureBackupSecret(id) {
    var target = backupTargetOf(id);
    if (!target) return;
    var has = id === "github" ? target.has_token : target.has_password;
    if (!has) return;
    var mark = state.backupSecretState[id];
    if (!mark || mark.loading || mark.loaded) return;
    mark.loading = true;
    C.api("POST", "/api/backup/targets/" + id + "/reveal")
      .then(function (result) {
        mark.loading = false;
        mark.loaded = true;
        if (loggedOut(result)) return;
        var secret = result.data && result.data.ok && typeof result.data.secret === "string" ? result.data.secret : "";
        if (!secret) return;
        // 只回填 state 与当前 DOM 输入框，不整页重绘，免得打断正在填的别的字段。
        var field = id === "github" ? "ghToken" : "wdPass";
        if (state[field]) return;
        state[field] = secret;
        var node = document.querySelector('[data-field="' + field + '"]');
        if (node && !node.value) node.value = secret;
      })
      .catch(function () {
        mark.loading = false;
        mark.loaded = true;
      });
  }

  function applyBackupState(result) {
    if (!result.data || result.data.ok !== true || !result.data.backup) {
      state.backup = null;
      state.backupError =
        result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "暂时无法读取同步与备份状态");
      return;
    }
    var backup = result.data.backup;
    state.backup = backup;
    state.backupError = "";
    if (backup.schedule) {
      var autoEnabled = backup.schedule.auto_enabled === true;
      var autoTarget = backup.schedule.target || "";
      // 后台刷新不覆盖还没保存的改动
      if (state.backupAuto === state.savedBackupAuto) state.backupAuto = autoEnabled;
      if (state.backupTarget === state.savedBackupTarget) state.backupTarget = autoTarget;
      state.savedBackupAuto = autoEnabled;
      state.savedBackupTarget = autoTarget;
    }
    if (!state.backupSeeded && backup.targets) {
      var github = backup.targets.github;
      if (github) {
        state.ghOwner = github.owner || "";
        state.ghRepo = github.repo || "";
        state.ghBranch = github.branch || "";
        state.ghPath = github.path_prefix || "";
      }
      var webdav = backup.targets.webdav;
      if (webdav) {
        state.wdBase = webdav.base_url || "";
        state.wdUser = webdav.username || "";
        state.wdDir = webdav.remote_dir || "";
      }
      if (github) state.backupTab = "github";
      else if (webdav) state.backupTab = "webdav";
    }
    state.backupSeeded = true;
    ensureBackupSecret("github");
    ensureBackupSecret("webdav");
  }

  function refreshBackup() {
    return C.api("GET", "/api/backup").then(function (result) {
      if (loggedOut(result)) return;
      applyBackupState(result);
      state.backupPending = false;
      render();
    });
  }

  function toggleBackupAuto() {
    state.backupAuto = !state.backupAuto;
    state.backupScheduleError = "";
    render();
  }

  function setBackupTab(control) {
    var value = control.getAttribute("data-target") || "";
    if (value !== "github" && value !== "webdav") return;
    state.backupTab = value;
    render();
  }

  function setBackupTarget(control) {
    var value = control.getAttribute("data-target") || "";
    if (value !== "" && value !== "github" && value !== "webdav") return;
    state.backupTarget = value;
    state.backupScheduleError = "";
    render();
  }

  function testBackupTarget(id) {
    if (id !== "github" && id !== "webdav") return;
    state.backupTest[id] = { ok: false, message: "正在测试连接…", visibility: "", signature: "" };
    state.busy = true;
    render();
    C.api("POST", "/api/backup/test", backupPayload(id)).then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      if (!result.data || result.data.ok !== true) {
        state.backupTest[id] = {
          ok: false,
          message: result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "测试连接失败，请重试"),
          visibility: "",
          signature: "",
        };
        render();
        return;
      }
      var outcome = result.data.result || {};
      if (outcome.ok === true) {
        state.backupTest[id] = {
          ok: true,
          message: outcome.detail || "连接正常",
          visibility: typeof outcome.visibility === "string" ? outcome.visibility : "",
          signature: backupSignature(id),
        };
        toast("连接测试通过");
      } else {
        state.backupTest[id] = {
          ok: false,
          message: outcome.error || "测试连接失败",
          visibility: "",
          signature: "",
        };
      }
      render();
    });
  }

  function saveBackupTarget(id) {
    if (id !== "github" && id !== "webdav") return;
    if (!backupTestPassed(id)) {
      state.backupTest[id] = {
        ok: false,
        message: "请先测试连接，测试通过后才能保存",
        visibility: "",
        signature: "",
      };
      render();
      return;
    }
    state.busy = true;
    state.backupTest[id].message = "";
    render();
    C.api("PUT", "/api/backup/targets/" + id, backupPayload(id)).then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      if (!result.data || result.data.ok !== true) {
        state.backupTest[id] = {
          ok: false,
          message: result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "保存失败，请重试"),
          visibility: "",
          signature: "",
        };
        render();
        return;
      }
      state.backupTest[id] = { ok: false, message: "", visibility: "", signature: "" };
      if (id === "github") state.ghToken = "";
      else state.wdPass = "";
      // 让随后的刷新按保存后的值重新 reveal 预填一次。
      state.backupSecretState[id].loaded = false;
      toast(backupTargetName(id) + "备份目标已保存");
      refreshBackup();
    });
  }

  function runBackupNow(id) {
    if (id !== "github" && id !== "webdav") return;
    state.busy = true;
    render();
    C.api("POST", "/api/backup/run", { target: id }).then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      if (!result.data || result.data.ok !== true) {
        toast(
          result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "备份失败，请重试"),
          "danger",
        );
        render();
        return;
      }
      var run = result.data.result || {};
      if (run.ok === true) toast("备份完成，" + String(run.files || 0) + " 个文件");
      else toast("备份失败：" + (run.error || "未知原因"), "danger");
      refreshBackup();
    });
  }

  function submitBackupAuto() {
    state.busy = true;
    state.backupScheduleError = "";
    render();
    C.api("PATCH", "/api/backup/settings", {
      auto_enabled: state.backupAuto,
      target: state.backupTarget,
    }).then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      if (!result.data || result.data.ok !== true) {
        state.backupScheduleError =
          result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "保存自动备份设置失败，请重试");
        render();
        return;
      }
      var saved = result.data.schedule || {};
      state.backupAuto = saved.auto_enabled === true;
      state.savedBackupAuto = state.backupAuto;
      state.backupTarget = saved.target || "";
      state.savedBackupTarget = state.backupTarget;
      if (state.backup) {
        state.backup.schedule = saved;
        state.backup.interval_hours = Number(result.data.interval_hours) || state.backup.interval_hours;
        state.backup.next_due_at = result.data.next_due_at;
      }
      state.backupScheduleError = "";
      toast("自动备份设置已保存");
      refreshBackup();
    });
  }

  // ---- 通知中心 ---------------------------------------------------------
  // 站内通知列表 + 按事件类型开关 + OnPush 链接与渠道勾选。事件类型由
  // 服务端注册表下发，后续功能登记新类型后这里自动多一行开关。
  function fmtNotifyTime(ms) {
    var d = new Date(ms);
    function p(n) { return String(n).padStart(2, "0"); }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function notificationsPanel() {
    if (state.notifyPending) return '<p class="subtle">正在加载通知…</p>';
    var html = "";
    if (state.notifyError) html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.notifyError) + "</p>";
    html += '<div class="notify-head"><h3>通知' +
      (state.notifyUnread ? "（" + state.notifyUnread + " 条未读）" : "") + "</h3>" +
      '<div class="notify-actions">' +
      '<button type="button" class="button secondary small" data-action="notify-refresh">刷新</button>' +
      (state.notifyUnread
        ? '<button type="button" class="button secondary small" data-action="notify-read-all">全部已读</button>'
        : "") +
      "</div></div>";
    if (!state.notifications.length) {
      html += C.emptyState("还没有通知", "文件收集有人上传时，通知会出现在这里");
    } else {
      html += '<div class="notify-list">' + state.notifications.map(function (item) {
        var unread = !item.read_at;
        return '<div class="notify-row' + (unread ? " is-unread" : "") + '">' +
          '<div class="notify-main"><span class="notify-title">' +
          (unread ? '<span class="notify-dot" aria-label="未读"></span>' : "") +
          C.escapeHtml(item.title) + "</span>" +
          (item.body ? '<span class="subtle">' + C.escapeHtml(item.body) + "</span>" : "") +
          '<span class="subtle">' + C.escapeHtml(item.source || item.event_label || "") +
          " · " + fmtNotifyTime(item.created_at) + "</span></div>" +
          '<div class="notify-actions">' +
          (item.link ? '<a class="button secondary small" href="' + C.escapeHtml(item.link) +
            '" data-action="notify-open" data-id="' + item.id + '">查看</a>' : "") +
          (unread ? '<button type="button" class="button secondary small" data-action="notify-read" data-id="' +
            item.id + '">标为已读</button>' : "") +
          "</div></div>";
      }).join("") + "</div>";
    }

    html += '<div class="notify-section"><h3>事件开关</h3>' +
      state.notifyEvents.map(function (event) {
        return '<div class="notify-pref-row"><div class="notify-pref-main">' +
          "<strong>" + C.escapeHtml(event.label) + "</strong>" +
          '<span class="subtle">' + C.escapeHtml(event.source) + "</span></div>" +
          '<div class="notify-switches">' +
          '<label class="notify-switch"><input type="checkbox" data-notify-pref="' + event.key +
          '" data-pref-field="enabled"' + (event.enabled ? " checked" : "") + " /> 站内通知</label>" +
          (event.key === "onpush.inbound" ? "" :
          '<label class="notify-switch"><input type="checkbox" data-notify-pref="' + event.key +
          '" data-pref-field="channel_onpush"' + (event.channel_onpush ? " checked" : "") +
          (state.onpush ? "" : " disabled") + " /> OnPush 外发</label>") +
          "</div></div>";
      }).join("") + "</div>";

    html += '<div class="notify-section"><h3>OnPush</h3>';
    if (state.onpushError) html += '<p class="callout danger" role="alert">' + C.escapeHtml(state.onpushError) + "</p>";
    if (state.onpushStatus) html += '<p class="callout ok">' + C.escapeHtml(state.onpushStatus) + "</p>";
    html += '<div class="form-grid">' +
      '<label>OnPush 地址<input type="text" data-field="onpushBase" value="' + C.escapeHtml(state.onpushBase) +
      '" placeholder="https://push.outtw.com" /></label>' +
      '<label>OnPush MCP 密钥<input type="text" data-secret-input data-field="onpushKey" value="' +
      C.escapeHtml(state.onpushKey) + '" placeholder="在 OnPush 的 MCP 密钥页创建（推送档即可）" /></label>' +
      '<div class="notify-actions">' +
      '<button type="button" class="button" data-action="onpush-link"' + (state.onpushBusy ? " disabled" : "") + ">" +
      (state.onpush ? "保存并校验" : "链接 OnPush") + "</button>" +
      (state.onpush
        ? '<button type="button" class="button secondary" data-action="onpush-channels-refresh">拉取渠道</button>' +
          '<button type="button" class="button secondary" data-action="onpush-test">测试发送</button>' +
          '<button type="button" class="button secondary" data-action="onpush-unlink">断开链接</button>'
        : "") +
      "</div></div>";
    if (state.onpush) {
      if (state.onpushChannels === null) {
        html += '<p class="subtle">已链接，点「拉取渠道」选择要用的通知渠道</p>';
      } else if (!state.onpushChannels.length) {
        html += '<p class="subtle">OnPush 里还没有通知渠道，先去 OnPush 创建渠道再回来拉取</p>';
      } else {
        html += '<p class="subtle">勾选作为 OpenMos 通知渠道的 OnPush 渠道，可多选</p>' +
          '<div class="notify-channel-list">' + state.onpushChannels.map(function (channel) {
            var checked = state.onpush.channel_ids.indexOf(channel.id) >= 0;
            return '<label class="notify-channel"><input type="checkbox" data-notify-channel="' +
              C.escapeHtml(channel.id) + '"' + (checked ? " checked" : "") + " />" +
              '<span class="notify-channel-main"><strong>' + C.escapeHtml(channel.name) + "</strong>" +
              '<span class="subtle">' + C.escapeHtml(channel.type) +
              (channel.status === "active" ? "" : " · 已停用") + "</span></span></label>";
          }).join("") + "</div>";
      }
    }
    html += "</div>";

    var inbound = state.inbound || {};
    html += '<div class="notify-section"><h3>接收推送' + infoHint("把接收地址与密钥填进 OnPush 的 webhook，推送会进上面的通知列表") + "</h3>";
    if (!inbound.configured) {
      html += '<div class="notify-actions"><button type="button" class="button" data-action="inbound-rotate">生成密钥</button></div>';
    } else {
      html += '<div class="form-grid">' +
        '<label>接收地址<span class="copy-row"><input type="text" readonly value="' + C.escapeHtml(inbound.url || "") + '" />' +
        '<button type="button" class="button secondary small" data-action="inbound-copy" data-copy="' + C.escapeHtml(inbound.url || "") + '">复制</button></span></label>' +
        '<label>密钥<span class="copy-row"><input type="text" readonly data-secret-input value="' + C.escapeHtml(inbound.secret || "") + '" />' +
        '<button type="button" class="button secondary small" data-action="inbound-copy" data-copy="' + C.escapeHtml(inbound.secret || "") + '">复制</button></span></label>' +
        '<div class="notify-actions">' +
        '<label class="notify-switch"><input type="checkbox" data-inbound-enabled' + (inbound.enabled ? " checked" : "") + " /> 接收</label>" +
        '<button type="button" class="button secondary" data-action="inbound-rotate">轮换密钥</button>' +
        (inbound.last_received_at ? '<span class="subtle">最近收到 ' + fmtNotifyTime(inbound.last_received_at) + "</span>" : "") +
        "</div></div>";
    }
    html += "</div>";
    return html;
  }
  function paintNotifyTabBadge() {
    var tab = document.querySelector('#settings-tabs .page-tab[data-tab="notifications-panel"]');
    if (!tab) return;
    var badge = tab.querySelector(".notify-tab-badge");
    if (!state.notifyUnread) { if (badge) badge.remove(); return; }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "notify-tab-badge";
      tab.appendChild(badge);
    }
    badge.textContent = state.notifyUnread > 99 ? "99+" : String(state.notifyUnread);
  }
  function applyNotifyState(data) {
    state.notifications = Array.isArray(data.notifications) ? data.notifications : [];
    state.notifyUnread = Number(data.unread) || 0;
    state.notifyEvents = Array.isArray(data.events) ? data.events : [];
    state.onpush = data.onpush || null;
    state.inbound = data.inbound || null;
    if (state.onpush) {
      state.onpushBase = state.onpush.base_url || "";
      state.onpushKey = state.onpush.api_key || "";
    }
    paintNotifyTabBadge();
    window.dispatchEvent(new Event("openmos:notifications-changed"));
  }
  function loadNotifications() {
    return C.api("GET", "/api/notifications").then(function (result) {
      state.notifyPending = false;
      if (result.data && result.data.ok) {
        state.notifyError = "";
        applyNotifyState(result.data);
      } else {
        state.notifyError = (result.data && result.data.error) || "通知加载失败";
      }
      render();
    }).catch(function () {
      state.notifyPending = false;
      state.notifyError = "通知加载失败";
      render();
    });
  }
  function onNotifyAction(action, control) {
    if (action === "notify-refresh") { loadNotifications(); return true; }
    if (action === "notify-read-all") {
      C.api("POST", "/api/notifications/read-all", {}).then(function () { loadNotifications(); });
      return true;
    }
    if (action === "notify-read") {
      C.api("POST", "/api/notifications/read", { id: control.getAttribute("data-id") })
        .then(function () { loadNotifications(); });
      return true;
    }
    if (action === "notify-open") {
      // 查看即已读，但不拦跳转
      C.api("POST", "/api/notifications/read", { id: control.getAttribute("data-id") }).catch(function () {});
      return false;
    }
    if (action === "onpush-link") {
      state.onpushBusy = true;
      state.onpushError = "";
      state.onpushStatus = "";
      render();
      C.api("PUT", "/api/notifications/onpush", {
        base_url: state.onpushBase.trim(),
        api_key: state.onpushKey.trim(),
      }).then(function (result) {
        state.onpushBusy = false;
        if (result.data && result.data.ok) {
          state.onpush = result.data.onpush;
          state.onpushChannels = result.data.channels || [];
          state.onpushStatus = "已链接 OnPush，拉到 " + state.onpushChannels.length + " 个渠道，勾选要用的即可";
          loadNotifications();
        } else {
          state.onpushError = (result.data && result.data.error) || "链接失败";
          render();
        }
      }).catch(function () {
        state.onpushBusy = false;
        state.onpushError = "链接失败";
        render();
      });
      return true;
    }
    if (action === "onpush-channels-refresh") {
      C.api("GET", "/api/notifications/onpush/channels").then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushChannels = result.data.channels || [];
          if (state.onpush) state.onpush.channel_ids = result.data.channel_ids || [];
          state.onpushError = "";
        } else {
          state.onpushError = (result.data && result.data.error) || "渠道拉取失败";
        }
        render();
      });
      return true;
    }
    if (action === "onpush-test") {
      C.api("POST", "/api/notifications/onpush/test", {}).then(function (result) {
        if (result.data && result.data.ok) {
          state.onpushStatus = "测试通知已发送，看看勾选渠道收到没有";
          state.onpushError = "";
        } else {
          state.onpushError = (result.data && result.data.error) || "测试发送失败";
          state.onpushStatus = "";
        }
        render();
      });
      return true;
    }
    if (action === "inbound-rotate") {
      var rotate = function () {
        C.api("POST", "/api/notifications/inbound/rotate", {}).then(function (result) {
          if (result.data && result.data.ok) {
            state.inbound = result.data.inbound;
            state.onpushStatus = "接收密钥已生成，旧密钥已失效";
            state.onpushError = "";
          } else state.onpushError = (result.data && result.data.error) || "生成失败";
          render();
        });
      };
      if (state.inbound && state.inbound.configured) {
        C.askConfirm({
          title: "轮换接收密钥",
          text: "旧密钥立即失效，OnPush 那边要换新密钥",
          confirmLabel: "轮换",
          onConfirm: rotate,
        });
      } else rotate();
      return true;
    }
    if (action === "inbound-copy") {
      var text = control.getAttribute("data-copy") || "";
      if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(function () { toast("已复制"); }, function () {});
      }
      return true;
    }
    if (action === "onpush-unlink") {
      C.askConfirm({
        title: "断开 OnPush 链接",
        text: "断开后通知只留站内，不再经 OnPush 外发",
        confirmLabel: "断开",
        danger: true,
        onConfirm: function () {
          C.api("DELETE", "/api/notifications/onpush").then(function () {
            state.onpush = null;
            state.onpushChannels = null;
            state.onpushKey = "";
            state.onpushStatus = "";
            loadNotifications();
          });
        },
      });
      return true;
    }
    return false;
  }

  // 分区与规范路径一一对应；scope 由路径决定，不再用 ?scope=。
  var SETTINGS_ROUTES = [
    { panel: "account-panel", scope: "personal", path: "/settings/personal/account" },
    { panel: "sessions-panel", scope: "personal", path: "/settings/personal/sessions" },
    { panel: "features-panel", scope: "system", path: "/settings/system/features" },
    { panel: "sources-panel", scope: "system", path: "/settings/system/sources" },
    { panel: "storage-panel", scope: "system", path: "/settings/system/storage" },
    { panel: "backup-panel", scope: "system", path: "/settings/system/backup" },
    { panel: "notifications-panel", scope: "system", path: "/settings/system/notifications" },
    { panel: "ai-panel", scope: "system", path: "/settings/system/ai" },
    { panel: "system-panel", scope: "system", path: "/settings/system/info" },
  ];
  var SETTINGS_TABS = SETTINGS_ROUTES.map(function (route) { return route.panel; });
  // 个人设置只管当前登录者本人（账号、会话），系统设置管整个实例
  // （功能、数据源、仓库存储、备份、系统信息），两个入口是两个页面。
  var SETTINGS_SCOPES = {
    personal: { title: "个人设置", tabs: ["account-panel", "sessions-panel"] },
    system: { title: "系统设置", tabs: ["features-panel", "sources-panel", "storage-panel", "backup-panel", "notifications-panel", "ai-panel", "system-panel"] }
  };
  function routeForPanel(panelId) {
    for (var i = 0; i < SETTINGS_ROUTES.length; i++) {
      if (SETTINGS_ROUTES[i].panel === panelId) return SETTINGS_ROUTES[i];
    }
    return SETTINGS_ROUTES[0];
  }
  function routeForPath(pathname) {
    for (var i = 0; i < SETTINGS_ROUTES.length; i++) {
      if (SETTINGS_ROUTES[i].path === pathname) return SETTINGS_ROUTES[i];
    }
    return null;
  }
  function settingsScope() {
    var route = routeForPath(location.pathname);
    if (route) return route.scope;
    var q = new URLSearchParams(location.search).get("scope");
    if (q === "personal" || q === "system") return q;
    return "personal";
  }
  // 旧深链映射：?scope=、#<分区>-panel、#connections-* 全部落到新路径，
  // 数据源内部锚点保留为 #agenda / #auth / #tokens；已移出的系统功能
  // （CloudMail、网关渠道）跳回各自功能页。返回 true 表示已整页跳转。
  function normalizeSettingsUrl() {
    var id = hashId(location.hash);
    if (id === "gateway-panel" || id === "connections-gateway") {
      location.replace("/gateway/channels");
      return true;
    }
    if (id === "connections-cloudmail" || id === "cloudmail") {
      location.replace("/mcp-skills/api#cloudmail");
      return true;
    }
    var anchor = { "connections-agenda": "agenda", "connections-auth": "auth", "connections-tokens": "tokens" }[id] || "";
    var panelByHash = {
      "account-panel": "account-panel", "sessions-panel": "sessions-panel",
      "features-panel": "features-panel", "system-panel": "system-panel",
      "connections-panel": "sources-panel", "sources-panel": "sources-panel",
      "connections-agenda": "sources-panel", "connections-auth": "sources-panel",
      "connections-tokens": "sources-panel",
      "storage-panel": "storage-panel", "connections-repo": "storage-panel",
      "repo-storage-panel": "storage-panel", "repo-panel": "storage-panel",
      "backup-panel": "backup-panel", "connections-backup": "backup-panel",
      "notifications-panel": "notifications-panel", "ai-panel": "ai-panel",
    }[id] || "";
    var route = routeForPath(location.pathname);
    var params = new URLSearchParams(location.search);
    if (!route) {
      var scope = params.get("scope");
      var panel = panelByHash || (scope === "system" ? "features-panel" : "account-panel");
      route = routeForPanel(panel);
      var keep = params.get("github") ? "?github=" + encodeURIComponent(params.get("github")) : "";
      history.replaceState(null, "", route.path + keep + (anchor ? "#" + anchor : ""));
      return false;
    }
    if (panelByHash && panelByHash !== route.panel) {
      history.replaceState(null, "", routeForPanel(panelByHash).path + (anchor ? "#" + anchor : ""));
    } else if (anchor && location.hash !== "#" + anchor) {
      history.replaceState(null, "", route.path + "#" + anchor);
    } else if (params.has("scope")) {
      params.delete("scope");
      var rest = params.toString();
      history.replaceState(null, "", route.path + (rest ? "?" + rest : "") + location.hash);
    }
    return false;
  }
  function applySettingsScope() {
    var scopeName = settingsScope();
    var scope = SETTINGS_SCOPES[scopeName];
    // 与 settings.html 首帧脚本、shell.js 无刷新换页共用同一对属性，
    // CSS 按它决定标签/分区显隐，任何入口首帧都不闪错误分区。
    document.documentElement.setAttribute("data-settings-scope", scopeName);
    var title = document.getElementById("settings-title");
    if (title) title.textContent = scope.title;
    document.title = scope.title + " · OpenMos";
    document.querySelectorAll("#settings-tabs .page-tab").forEach(function (tab) {
      tab.hidden = scope.tabs.indexOf(tab.getAttribute("data-tab")) < 0;
    });
    return scope;
  }
  // 数据源内部锚点：滚到对应来源分区。
  var SETTINGS_HASH_SCROLL = {
    "agenda": "sources-agenda",
    "auth": "sources-auth",
    "tokens": "sources-tokens",
  };
  var settingsSections = SETTINGS_TABS.map(function (id) {
    return document.getElementById(id);
  });
  var lastScrolledHash = "";
  var deepLinkAt = 0;
  var pinToken = 0;
  if (history.scrollRestoration) history.scrollRestoration = "manual";

  // 分区锚点会让浏览器在 load 之后把分区滚到顶，顶部标签跟着被顶出画面。
  // 分区深链只选中标签并回到页顶；分区内部的锚点仍滚到那个节点。
  function pinSettingsTop() {
    if (hashId(location.hash)) return;
    var scroller = document.getElementById("page");
    if (scroller) scroller.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  // 浏览器的锚点滚动晚于脚本，短时反复钉回页顶，盖过那一次滚动。
  function holdSettingsTop() {
    var token = (pinToken += 1);
    var started = Date.now();
    function beat() {
      if (token !== pinToken) return;
      pinSettingsTop();
      if (Date.now() - started < 800) window.requestAnimationFrame(beat);
    }
    beat();
  }

  function hashId(hash) {
    var raw = String(hash || "").replace(/^#/, "");
    if (!raw) return "";
    try { return decodeURIComponent(raw); } catch (error) { return raw; }
  }

  function currentPanelId() {
    var route = routeForPath(location.pathname);
    return route ? route.panel : SETTINGS_SCOPES[settingsScope()].tabs[0];
  }

  function revealSettingsTab(tab) {
    var nav = document.getElementById("settings-tabs");
    if (!nav || !tab || typeof nav.getBoundingClientRect !== "function") return;
    if (nav.scrollWidth <= nav.clientWidth + 1) return;
    var navRect = nav.getBoundingClientRect();
    var tabRect = tab.getBoundingClientRect();
    if (tabRect.left < navRect.left) nav.scrollLeft += tabRect.left - navRect.left - 8;
    else if (tabRect.right > navRect.right) nav.scrollLeft += tabRect.right - navRect.right + 8;
  }

  function applySettingsTab(panelId, scrollTab) {
    document.documentElement.setAttribute("data-settings-panel", panelId);
    var tabs = document.querySelectorAll("#settings-tabs .page-tab");
    var activeTab = null;
    Array.prototype.forEach.call(tabs, function (tab) {
      var on = tab.getAttribute("data-tab") === panelId;
      tab.setAttribute("aria-selected", on ? "true" : "false");
      if (on) activeTab = tab;
    });
    settingsSections.forEach(function (section) {
      if (!section) return;
      if (section.id === panelId) section.removeAttribute("hidden");
      else section.setAttribute("hidden", "");
    });
    if (scrollTab) revealSettingsTab(activeTab);
  }

  function scrollDeepLink() {
    var hash = location.hash;
    if (!hash) return;
    // 深链落地后各连接模块异步加载会把目标分区往下撑，3 秒内重渲染时
    // 若目标已掉出视口就再滚一次；过了窗口不再抢用户滚动。
    if (hash === lastScrolledHash && Date.now() - deepLinkAt > 3000) return;
    var id = hashId(hash);
    if (!id) {
      lastScrolledHash = hash;
      pinSettingsTop();
      return;
    }
    var node = document.getElementById(SETTINGS_HASH_SCROLL[id] || id);
    if (!node || typeof node.scrollIntoView !== "function") return;
    if (hash === lastScrolledHash) {
      var rect = node.getBoundingClientRect();
      if (rect.top >= -8 && rect.top < window.innerHeight) return;
    } else {
      deepLinkAt = Date.now();
    }
    lastScrolledHash = hash;
    window.setTimeout(function () {
      node.scrollIntoView({ block: "start" });
    }, 0);
  }

  function onSettingsHash() {
    // 无刷新换页离开设置页后本处理仍挂在 window 上，非设置路径不干预。
    if (location.pathname.indexOf("/settings") !== 0) return;
    if (normalizeSettingsUrl()) return;
    lastScrolledHash = "";
    applySettingsScope();
    applySettingsTab(currentPanelId(), true);
    scrollDeepLink();
    if (!hashId(location.hash)) holdSettingsTop();
  }

  function render() {
    var active = document.activeElement;
    var activeField = active && active.getAttribute ? active.getAttribute("data-field") : "";
    var selectionStart = active && typeof active.selectionStart === "number" ? active.selectionStart : null;
    applySettingsScope();
    var panelId = currentPanelId() || SETTINGS_SCOPES[settingsScope()].tabs[0];
    if (SETTINGS_SCOPES[settingsScope()].tabs.indexOf(panelId) < 0) panelId = SETTINGS_SCOPES[settingsScope()].tabs[0];
    [accountPanel, sessionsPanel, featuresPanel, sourcesPanel, repoPanel, backupPanel, notificationsPanel, null, systemPanel].forEach(function (renderPanel, index) {
      var section = settingsSections[index];
      if (!section || !renderPanel) return;
      var slot = section.querySelector(".settings-section-content");
      if (slot) slot.innerHTML = renderPanel();
    });
    applySettingsTab(panelId, false);
    paintNotifyTabBadge();
    mountSources();
    scrollDeepLink();
    bind();
    paintAvatarBits();
    var focusSelector = state.focus;
    state.focus = "";
    if (focusSelector) {
      var chosen = document.querySelector(focusSelector);
      if (chosen && chosen.focus) {
        chosen.focus();
        if (state.focusSelect && chosen.select) chosen.select();
      }
      state.focusSelect = false;
      return;
    }
    state.focusSelect = false;
    if (!activeField) return;
    var again = document.querySelector('[data-field="' + activeField + '"]');
    if (!again || !again.focus) return;
    again.focus();
    if (selectionStart != null && again.setSelectionRange) {
      var pos = Math.min(selectionStart, again.value.length);
      again.setSelectionRange(pos, pos);
    }
  }

  function bind() {
    var page = document.getElementById("page");
    if (!page || bound) return;
    bound = true;
    page.addEventListener("input", onInput);
    page.addEventListener("click", onClick);
    page.addEventListener("submit", onSubmit);
    page.addEventListener("change", onAvatarFileChange);
    page.addEventListener("change", function (event) {
      if (event.target.id !== "backup-restore-file") return;
      restore.file = event.target.files[0] || null;
      restore.preview = null;
      restore.snapshot = false;
      restore.message = "";
      restore.error = false;
      render();
    });
    page.addEventListener("change", function (event) {
      var taskSelect = event.target.closest ? event.target.closest("[data-cron-task]") : null;
      if (taskSelect) {
        state.cronTaskHours[taskSelect.getAttribute("data-cron-task")] = Number(taskSelect.value);
        paintFeatureState();
      }
      var widgetSelect = event.target.closest ? event.target.closest("[data-widget-slot]") : null;
      if (widgetSelect) {
        var parts = widgetSelect.getAttribute("data-widget-slot").split("-");
        state.sidebarWidgets.pages[Number(parts[0])][Number(parts[1])] = widgetSelect.value || null;
        state.featuresError = "";
        paintFeatureState();
      }
      var widgetLarge = event.target.closest ? event.target.closest("[data-widget-large]") : null;
      if (widgetLarge) {
        var largePage = Number(widgetLarge.getAttribute("data-widget-large"));
        var largeSlots = (state.sidebarWidgets.rows === 1 ? 1 : 2) * 2;
        state.sidebarWidgets.pages[largePage] = [widgetLarge.value || null].concat(new Array(largeSlots - 1).fill(null));
        state.featuresError = "";
        paintFeatureState();
      }
    });
    page.addEventListener("change", function (event) {
      var pref = event.target.closest ? event.target.closest("[data-notify-pref]") : null;
      if (pref) {
        var payload = { event_type: pref.getAttribute("data-notify-pref") };
        payload[pref.getAttribute("data-pref-field")] = pref.checked;
        C.api("PUT", "/api/notifications/prefs", payload).then(function (result) {
          if (!(result.data && result.data.ok)) {
            state.notifyError = (result.data && result.data.error) || "开关保存失败";
          }
          loadNotifications();
        });
        return;
      }
      var inboundToggle = event.target.closest ? event.target.closest("[data-inbound-enabled]") : null;
      if (inboundToggle) {
        C.api("PUT", "/api/notifications/inbound", { enabled: inboundToggle.checked }).then(function (result) {
          if (result.data && result.data.ok) state.inbound = result.data.inbound;
          else state.notifyError = (result.data && result.data.error) || "开关保存失败";
          render();
        });
        return;
      }
      var channel = event.target.closest ? event.target.closest("[data-notify-channel]") : null;
      if (channel && state.onpush) {
        var ids = state.onpush.channel_ids.slice();
        var channelId = channel.getAttribute("data-notify-channel");
        if (channel.checked && ids.indexOf(channelId) < 0) ids.push(channelId);
        if (!channel.checked) ids = ids.filter(function (id) { return id !== channelId; });
        state.onpush.channel_ids = ids;
        C.api("PUT", "/api/notifications/onpush/channels", { channel_ids: ids }).then(function (result) {
          if (result.data && result.data.ok) {
            state.onpushStatus = ids.length ? "已选 " + ids.length + " 个通知渠道" : "未选渠道，通知只留站内";
            state.onpushError = "";
          } else {
            state.onpushError = (result.data && result.data.error) || "渠道保存失败";
          }
          render();
        });
      }
    });
    page.addEventListener("change", function (event) { if (event.target.matches("[data-repo-select]")) { state.repoSelected = event.target.value; var bind = event.target.closest("#repo-storage-panel").querySelector('[data-action="repo-bind"]'); if (bind) bind.disabled = !state.repoSelected || state.repoBusy; } });
  }

  function onInput(event) {
    var target = event.target;
    if (!(target instanceof HTMLElement)) return;
    var field = target.getAttribute("data-field");
    if (!field || !Object.prototype.hasOwnProperty.call(state, field)) return;
    state[field] = target.value;
    if (field === "newPassword") paintStrength(target.value);
    if (field === "profileInput") {
      clearNote("profile-error", "profileError");
      state.accountStatus = "";
    }
    if (field === "currentPassword" || field === "newPassword" || field === "confirmPassword") {
      clearNote("password-error", "passwordError");
      state.accountError = "";
    }
    if (field === "totpCode" || field === "totpPassword") clearNote("totp-error", "totpError");
    if (field === "bindPassword") clearNote("github-error", "githubError");
    if (field === "pinLimitInput") {
      clearNote("features-error", "featuresError");
      paintFeatureState();
    }
    if (field === "tokensCiUserInput") {
      clearNote("tokens-error", "tokensError");
      paintTokensState();
    }
    if (field.indexOf("gh") === 0) resetBackupTest("github");
    if (field.indexOf("wd") === 0) resetBackupTest("webdav");
  }

  function clearNote(id, key) {
    state[key] = "";
    var node = document.getElementById(id);
    if (!node) return;
    node.hidden = true;
    node.textContent = "";
  }

  function paintStrength(value) {
    var score = passwordScore(value);
    var bar = document.getElementById("password-strength");
    var label = document.getElementById("password-strength-label");
    if (bar) bar.setAttribute("data-score", String(score));
    if (label) label.textContent = strengthText(value, score);
  }

  function onClick(event) {
    var rowsBtn = event.target.closest ? event.target.closest("[data-widget-rows]") : null;
    if (rowsBtn) {
      var nextRows = Number(rowsBtn.getAttribute("data-widget-rows")) === 1 ? 1 : 2;
      var nextSlots = nextRows * 2;
      state.sidebarWidgets.rows = nextRows;
      state.sidebarWidgets.pages = state.sidebarWidgets.pages.map(function (page) {
        var filled = page.filter(Boolean);
        var catalog = window.OPENMOS_WIDGETS || [];
        var largeId = filled.filter(function (id) {
          return catalog.some(function (w) { return w.id === id && w.size === "large"; });
        })[0];
        if (largeId) return [largeId].concat(new Array(nextSlots - 1).fill(null));
        var next = page.slice(0, nextSlots);
        while (next.length < nextSlots) next.push(null);
        return next;
      });
      state.featuresError = "";
      render();
      return;
    }
    var modeBtn = event.target.closest ? event.target.closest("[data-widget-mode]") : null;
    if (modeBtn) {
      var modeParts = modeBtn.getAttribute("data-widget-mode").split("-");
      var modePage = Number(modeParts[0]);
      var catalog = window.OPENMOS_WIDGETS || [];
      var modeSlots = (state.sidebarWidgets.rows === 1 ? 1 : 2) * 2;
      if (modeParts[1] === "large") {
        var firstLarge = catalog.filter(function (w) { return w.size === "large"; })[0];
        // 大卡片已在另一页时先从那页摘掉，同一部件只出现一次。
        state.sidebarWidgets.pages = state.sidebarWidgets.pages.map(function (page) {
          return page.map(function (id) { return firstLarge && id === firstLarge.id ? null : id; });
        });
        state.sidebarWidgets.pages[modePage] = [firstLarge ? firstLarge.id : null].concat(new Array(modeSlots - 1).fill(null));
      } else {
        state.sidebarWidgets.pages[modePage] = new Array(modeSlots).fill(null);
      }
      state.featuresError = "";
      render();
      return;
    }
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(".confirm-panel") || target.closest("[data-copy]")) return;
    var settingsTab = target.closest("#settings-tabs [data-tab]");
    if (settingsTab) {
      var tabId = settingsTab.getAttribute("data-tab") || "";
      if (SETTINGS_TABS.indexOf(tabId) >= 0) {
        var route = routeForPanel(tabId);
        if (location.pathname !== route.path) history.pushState(null, "", route.path);
        lastScrolledHash = "";
        applySettingsScope();
        applySettingsTab(tabId, true);
        pinSettingsTop();
      }
      return;
    }
    var control = target.closest("[data-action]");
    if (!control || state.busy) return;
    var action = control.getAttribute("data-action");
    if (onNotifyAction(action, control)) return;
    if (action === "auth-settings") {
      if (window.HiveVaultTotp) window.HiveVaultTotp.openSettings(control, loadAuthConn);
      return;
    }
    if (action === "repo-retry") { loadRepoStatus(false).catch(function () {}); return; }
    if (action === "repo-app-edit") { openRepoAppEdit(); return; }
    if (action === "repo-app-cancel") { closeRepoAppEdit(); return; }
    if (action === "repo-refresh-installs") { refreshRepoInstallations(); return; }
    if (action === "repo-check") { repoAction("POST", "/api/repo-storage/check", {}, "重新检查失败"); return; }
    if (action === "repo-bind") {
      var selected = state.repoSelected.split(":");
      if (selected.length === 2) repoAction("PUT", "/api/repo-storage/repository", {
        installation_id: /^\d+$/.test(selected[0]) ? Number(selected[0]) : selected[0],
        repo_id: /^\d+$/.test(selected[1]) ? Number(selected[1]) : selected[1]
      }, "绑定失败");
      return;
    }
    if (action === "repo-unbind") {
      C.askConfirm({ title: "解绑仓库", text: "解绑后仓库存储停止使用，已导出的数据仍保留在 GitHub 仓库", confirmLabel: "解绑", danger: true, onConfirm: function () { return repoAction("DELETE", "/api/repo-storage/repository", undefined, "解绑失败"); } });
      return;
    }
    if (action === "repo-migrate") {
      var domain = control.getAttribute("data-domain");
      if (state.repoBusy) return;
      startRepoExport(domain);
      C.api("POST", "/api/repo-storage/migrate", { domain: domain }, { timeoutMs: REPO_EXPORT_TIMEOUT_MS }).then(function (result) {
        if (!repoExportSucceeded(result)) { repoExportFailed(result); return; }
        repoExportDone(domain, result.data);
      }).catch(function (error) {
        // 已等待秒数要在清状态之前取：endRepoExport 会把 since 归零。
        var waited = repoExportSeconds();
        endRepoExport();
        // 超时不是网络故障：后端可能已经在写，重试是安全的（不会产生重复文件）。
        toast(error && error.code === "request_timeout"
          ? "导出超时（已等 " + waited + " 秒），可以稍后重试；重复导出不会产生重复文件"
          : "网络异常，请重试");
        render();
      });
      return;
    }
    if (action === "repo-cutover") {
      var cutDomain = control.getAttribute("data-domain"); var enabled = control.getAttribute("aria-checked") !== "true";
      function saveCutover() { repoAction("PUT", "/api/repo-storage/cutover", { domain: cutDomain, enabled: enabled }, "切换读取来源失败").then(function (ok) { if (ok) state.repoCutover[cutDomain] = enabled; render(); }); }
      if (enabled) C.askConfirm({ title: "改从仓库读取", text: "开启后这一类数据改从 GitHub 仓库读取和写入，不再读数据库", confirmLabel: "开启", onConfirm: saveCutover }); else saveCutover();
      return;
    }
    if (action === "avatar-remove") removeAvatar();
    else if (action === "reload-account") reloadAccount();
    else if (action === "github-bind") bindGithub();
    else if (action === "github-rebind-open") openGithubRebind();
    else if (action === "github-rebind-cancel") closeGithubRebind();
    else if (action === "github-unbind") unbindGithub();
    else if (action === "logout") logout();
    else if (action === "generate-password") fillGenerated();
    else if (action === "totp-setup") beginSetup();
    else if (action === "totp-enable") enableTotp();
    else if (action === "totp-disable") openFactor("disable");
    else if (action === "totp-recovery") openFactor("recovery");
    else if (action === "totp-submit") submitFactor();
    else if (action === "totp-cancel" || action === "totp-done") closeTotpPanel();
    else if (action === "refresh-sessions") reloadSessions();
    else if (action === "revoke-session") revokeSession(control.getAttribute("data-id") || "");
    else if (action === "revoke-others") revokeOthers(control);
    else if (action === "set-cron-interval") setCronInterval(control);
    else if (action === "toggle-backup-auto") toggleBackupAuto();
    else if (action === "set-backup-target") setBackupTarget(control);
    else if (action === "set-backup-tab") setBackupTab(control);
    else if (action === "restore-dry-run") runBackupRestore("dry-run");
    else if (action === "restore-snapshot") runBackupRestore("snapshot");
    else if (action === "restore-apply") runBackupRestore("apply");
    else if (action === "backup-test") testBackupTarget(control.getAttribute("data-target") || "");
    else if (action === "backup-save") saveBackupTarget(control.getAttribute("data-target") || "");
    else if (action === "backup-run") runBackupNow(control.getAttribute("data-target") || "");
  }

  function onSubmit(event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    event.preventDefault();
    if (state.busy) return;
    if (form.id === "repo-app-form") submitRepoApp(form);
    else if (form.id === "profile-form") submitProfile();
    else if (form.id === "password-form") submitPassword();
    else if (form.id === "features-form") submitFeatures();
    else if (form.id === "tokens-ci-form") submitTokens();
    else if (form.id === "backup-auto-form") submitBackupAuto();
    else if (form.id === "github-rebind-form") submitGithubRebind();
  }

  function fail(slot, key, result, fallback) {
    state.busy = false;
    if (loggedOut(result)) return;
    var message = result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, fallback);
    state[key] = message;
    state.focus = slot;
    render();
  }

  function logout() {
    state.busy = true;
    C.api("POST", "/api/auth/logout", {}).then(function () {
      location.assign("/login");
    });
  }

  function submitProfile() {
    var username = fieldValue("profileInput").trim();
    state.profileInput = username;
    state.profileError = "";
    state.accountError = "";
    state.accountStatus = "";
    state.busy = true;
    render();
    C.api("POST", "/api/account/profile", { username: username }).then(function (result) {
      state.busy = false;
      if (!result.data || result.data.ok !== true) {
        fail('[data-field="profileInput"]', "profileError", result, "保存昵称失败，请重试");
        return;
      }
      var saved = typeof result.data.profile_username === "string" ? result.data.profile_username : username;
      state.profileInput = saved;
      if (!state.profile) state.profile = {};
      state.profile.profile_username = saved;
      state.profileError = "";
      state.accountStatus = saved ? "昵称已保存" : "昵称已清除";
      paintSidebar(displayName(saved, state.profile.username));
      toast(state.accountStatus);
      render();
    });
  }

  function avatarMe() {
    var profile = state.profile || {};
    return {
      avatar_data: typeof profile.avatar_data === "string" ? profile.avatar_data : null,
      github_avatar_url:
        (typeof profile.github_avatar_url === "string" && profile.github_avatar_url) ||
        (state.github && typeof state.github.avatar_url === "string" && state.github.avatar_url) ||
        null,
      profile_username: typeof profile.profile_username === "string" ? profile.profile_username : "",
      username: displayName(profile.profile_username, profile.username),
      user: { username: typeof profile.username === "string" ? profile.username : "" },
    };
  }

  function avatarBlock() {
    var profile = state.profile || {};
    var hasCustom = typeof profile.avatar_data === "string" && !!profile.avatar_data;
    return (
      '<div class="stack"><h3>头像</h3>' +
      '<div class="avatar-row"><span id="avatar-preview" class="avatar-preview" aria-hidden="true"></span>' +
      '<div class="row-actions">' +
      '<label class="button secondary" for="avatar-file">上传头像</label>' +
      '<input id="avatar-file" type="file" accept="image/*" hidden />' +
      (hasCustom
        ? '<button type="button" class="ghost" data-confirm-delete data-delete-name="自定义头像" data-delete-effect="移除后会显示默认头像" data-action="avatar-remove">移除自定义头像</button>'
        : "") +
      "</div></div>" +
      fieldError("avatar-error", state.avatarError) +
      "</div>"
    );
  }

  function paintAvatarBits() {
    if (!state.profile || typeof C.paintAccountAvatar !== "function") return;
    var preview = document.getElementById("avatar-preview");
    if (preview) C.paintAccountAvatar(preview, avatarMe());
  }

  var AVATAR_DATA_LIMIT = 400 * 1024;

  // Center-crop to a square and shrink to at most 128x128; if the exported
  // data URL is still too large, step down in size and quality until it fits.
  // Decoding prefers createImageBitmap: an <img> fed with a blob: URL is
  // subject to the page's CSP, the bitmap decoder is not.
  async function fileToAvatarDataUrl(file) {
    var source = null;
    var cleanup = function () {};
    try {
      if (typeof createImageBitmap === "function") {
        try {
          source = await createImageBitmap(file);
        } catch (error) {
          source = null;
        }
      }
      if (!source) {
        var url = URL.createObjectURL(file);
        cleanup = function () {
          URL.revokeObjectURL(url);
        };
        source = await new Promise(function (resolve, reject) {
          var image = new Image();
          image.onload = function () {
            resolve(image);
          };
          image.onerror = function () {
            reject(new Error("图片读取失败"));
          };
          image.src = url;
        });
      }
      var width = source.naturalWidth != null ? source.naturalWidth : source.width;
      var height = source.naturalHeight != null ? source.naturalHeight : source.height;
      var side = Math.min(width, height);
      if (!side) throw new Error("图片读取失败");
      var sx = (width - side) / 2;
      var sy = (height - side) / 2;
      var sizes = [128, 96, 64];
      var qualities = [0.85, 0.7, 0.55];
      for (var i = 0; i < sizes.length; i++) {
        var canvas = document.createElement("canvas");
        canvas.width = sizes[i];
        canvas.height = sizes[i];
        var ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, sizes[i], sizes[i]);
        ctx.drawImage(source, sx, sy, side, side, 0, 0, sizes[i], sizes[i]);
        for (var j = 0; j < qualities.length; j++) {
          var dataUrl = canvas.toDataURL("image/jpeg", qualities[j]);
          if (dataUrl.length <= AVATAR_DATA_LIMIT) return dataUrl;
        }
      }
      throw new Error("图片过大，请控制在 400KB 以内");
    } finally {
      cleanup();
      if (source && typeof source.close === "function") source.close();
    }
  }

  function onAvatarFileChange(event) {
    var target = event.target;
    if (!target || target.id !== "avatar-file") return;
    var file = target.files && target.files[0];
    target.value = "";
    if (file) uploadAvatar(file);
  }

  function uploadAvatar(file) {
    state.avatarError = "";
    if (!file.type || file.type.indexOf("image/") !== 0) {
      state.avatarError = "请选择图片文件";
      render();
      return;
    }
    fileToAvatarDataUrl(file)
      .then(function (dataUrl) {
        return C.api("POST", "/api/account/avatar", { image: dataUrl }).then(function (result) {
          if (!result.data || result.data.ok !== true) {
            state.avatarError = C.explain(result.data && result.data.error, "头像上传失败，请重试");
            render();
            return;
          }
          if (!state.profile) state.profile = {};
          state.profile.avatar_data =
            typeof result.data.avatar_data === "string" ? result.data.avatar_data : dataUrl;
          state.accountStatus = "头像已更新";
          paintSidebar(displayName(state.profile.profile_username, state.profile.username));
          toast("头像已更新");
          render();
        });
      })
      .catch(function (error) {
        state.avatarError = error && error.message ? error.message : "头像上传失败，请重试";
        render();
      });
  }

  function removeAvatar() {
    state.avatarError = "";
    C.api("DELETE", "/api/account/avatar").then(function (result) {
      if (!result.data || result.data.ok !== true) {
        state.avatarError = C.explain(result.data && result.data.error, "移除头像失败，请重试");
        render();
        return;
      }
      if (!state.profile) state.profile = {};
      state.profile.avatar_data = null;
      state.accountStatus = "自定义头像已移除";
      paintSidebar(displayName(state.profile.profile_username, state.profile.username));
      toast("自定义头像已移除");
      render();
    });
  }

  function submitPassword() {
    var current = fieldValue("currentPassword");
    var next = fieldValue("newPassword");
    var again = fieldValue("confirmPassword");
    state.passwordError = "";
    state.accountError = "";
    state.accountStatus = "";
    // 反馈位置照 /users：新密码本身的校验留在字段下，其余（缺当前密码、
    // 与当前密码相同、服务端拒绝）走账号面板顶部的提示条。
    var fieldMessage = "";
    var panelMessage = "";
    var focus = "";
    if (!current) {
      panelMessage = "请填写当前密码";
      focus = '[data-field="currentPassword"]';
    } else if (current.length > 256) {
      panelMessage = "当前密码需要 1 到 256 个字符";
      focus = '[data-field="currentPassword"]';
    } else if (!next) {
      fieldMessage = "请填写新密码";
      focus = '[data-field="newPassword"]';
    } else if (next.length < 8 || next.length > 256) {
      fieldMessage = "新密码需要 8 到 256 个字符";
      focus = '[data-field="newPassword"]';
    } else if (next !== again) {
      fieldMessage = "两次输入的新密码不一致";
      focus = '[data-field="confirmPassword"]';
    } else if (next === current) {
      panelMessage = "新密码不能与当前密码相同";
      focus = '[data-field="newPassword"]';
    }
    if (fieldMessage || panelMessage) {
      state.passwordError = fieldMessage;
      state.accountError = panelMessage;
      state.focus = focus;
      render();
      return;
    }
    state.busy = true;
    render();
    C.api("POST", "/api/account/password", { currentPassword: current, newPassword: next }).then(function (result) {
      if (result.data && result.data.ok === true) {
        toast("密码已更新，请用新密码重新登录");
        window.setTimeout(function () {
          location.assign("/login");
        }, 600);
        return;
      }
      fail('[data-field="currentPassword"]', "accountError", result, "改密码失败，请重试");
    });
  }

  function fillGenerated() {
    var value = generatePassword();
    state.newPassword = value;
    state.confirmPassword = value;
    state.revealPassword = true;
    state.passwordError = "";
    state.focus = '[data-field="newPassword"]';
    state.focusSelect = true;
    render();
  }

  function closeTotpPanel() {
    state.totpPanel = "";
    state.totpError = "";
    state.totpCode = "";
    state.totpPassword = "";
    state.totpSecret = "";
    state.totpUri = "";
    state.recoveryCodes = [];
    render();
  }

  function openFactor(mode) {
    state.totpPanel = mode;
    state.totpError = "";
    state.totpCode = "";
    state.totpPassword = "";
    state.totpSecret = "";
    state.totpUri = "";
    state.recoveryCodes = [];
    state.focus = '[data-field="totpPassword"]';
    render();
  }

  function beginSetup() {
    state.busy = true;
    state.totpError = "";
    render();
    C.api("POST", "/api/account/totp/setup", {}).then(function (result) {
      state.busy = false;
      if (!result.data || result.data.ok !== true) {
        fail("", "totpError", result, "无法开始绑定，请重试");
        return;
      }
      state.totpPanel = "setup";
      state.totpSecret = String(result.data.secret || "");
      state.totpUri = String(result.data.otpauth_uri || "");
      state.totpCode = "";
      state.totpPassword = "";
      state.recoveryCodes = [];
      state.totpError = "";
      state.focus = '[data-field="totpCode"]';
      if (state.totp) {
        state.totp.pending = true;
        if (result.data.pending_expires_at) state.totp.pending_expires_at = result.data.pending_expires_at;
      }
      render();
      refreshTotp();
    });
  }

  function enableTotp() {
    var code = fieldValue("totpCode").trim();
    state.totpCode = code;
    if (!code) {
      state.totpError = "请输入验证器上的 6 位验证码";
      state.focus = '[data-field="totpCode"]';
      render();
      return;
    }
    state.busy = true;
    state.totpError = "";
    render();
    C.api("POST", "/api/account/totp/enable", { code: code }).then(function (result) {
      state.busy = false;
      if (!result.data || result.data.ok !== true) {
        fail('[data-field="totpCode"]', "totpError", result, "无法启用两步验证，请重试");
        return;
      }
      showCodes(result.data.recovery_codes);
    });
  }

  function submitFactor() {
    var passwordValue = fieldValue("totpPassword");
    var code = fieldValue("totpCode").trim();
    state.totpCode = code;
    if (!passwordValue) {
      state.totpError = "请填写当前密码";
      state.focus = '[data-field="totpPassword"]';
      render();
      return;
    }
    if (!code) {
      state.totpError = "请输入验证码或恢复码";
      state.focus = '[data-field="totpCode"]';
      render();
      return;
    }
    var path = state.totpPanel === "disable" ? "/api/account/totp/disable" : "/api/account/totp/recovery";
    state.busy = true;
    state.totpError = "";
    render();
    C.api("POST", path, { password: passwordValue, code: code }).then(function (result) {
      state.busy = false;
      if (!result.data || result.data.ok !== true) {
        fail('[data-field="totpCode"]', "totpError", result, "操作失败，请重试");
        return;
      }
      if (state.totpPanel === "disable") {
        state.totpPanel = "";
        state.totpPassword = "";
        state.totpCode = "";
        state.totpError = "";
        if (state.totp) {
          state.totp.enabled = false;
          state.totp.pending = false;
          state.totp.recovery_codes_remaining = 0;
        }
        toast("两步验证已关闭");
        refreshTotp();
        return;
      }
      showCodes(result.data.recovery_codes);
    });
  }

  function showCodes(codes) {
    state.recoveryCodes = Array.isArray(codes) ? codes.map(function (item) { return String(item); }) : [];
    state.totpPanel = "codes";
    state.totpSecret = "";
    state.totpUri = "";
    state.totpCode = "";
    state.totpPassword = "";
    state.totpError = "";
    if (state.totp) state.totp.enabled = true;
    render();
    refreshTotp();
  }

  function refreshTotp() {
    var token = (totpToken += 1);
    C.api("GET", "/api/account/totp").then(function (result) {
      if (token !== totpToken) return;
      if (loggedOut(result)) return;
      if (result.data && result.data.ok === true) state.totp = result.data;
      render();
    });
  }

  function anchorFor(id) {
    var value = window.CSS && CSS.escape ? CSS.escape(id) : String(id).replace(/"/g, "");
    return document.querySelector('[data-confirm-for="' + value + '"]');
  }

  function revokeSession(id) {
    var session = null;
    for (var i = 0; i < state.sessions.length; i += 1) {
      if (state.sessions[i].id === id) session = state.sessions[i];
    }
    if (!session) return;
    var current = session.current === true;
    C.askConfirm({
      anchor: anchorFor(id),
      title: current ? "退出当前会话？" : "撤销这个会话？",
      text: current ? "退出当前会话？撤销后这个浏览器需要重新登录" : "撤销这个会话？撤销后，对应浏览器需要重新登录",
      confirmLabel: current ? "退出" : "撤销",
      danger: true,
    }).then(function (yes) {
      if (!yes) return;
      state.busy = true;
      render();
      C.api("DELETE", "/api/account/sessions/" + encodeURIComponent(id)).then(function (result) {
        if (result.data && result.data.ok === true) {
          if (current) {
            toast("当前会话已撤销，请重新登录");
            window.setTimeout(function () {
              location.assign("/login");
            }, 600);
            return;
          }
          toast("已撤销这个会话");
          reloadSessions();
          return;
        }
        state.busy = false;
        if (loggedOut(result)) return;
        state.sessionsError = result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "撤销会话失败，请重试");
        render();
      });
    });
  }

  function revokeOthers(control) {
    if (
      !state.sessions.some(function (item) {
        return !item.current;
      })
    ) {
      return;
    }
    C.askConfirm({
      anchor: anchorFor("revoke-others") || control.parentNode,
      title: "撤销其它会话？",
      text: "撤销其它会话？当前会话会保留，其它浏览器需要重新登录",
      confirmLabel: "撤销其它会话",
      danger: true,
    }).then(function (yes) {
      if (!yes) return;
      state.busy = true;
      state.sessionsError = "";
      render();
      C.api("POST", "/api/account/sessions/revoke-others", {}).then(function (result) {
        if (!result.data || result.data.ok !== true) {
          state.busy = false;
          if (loggedOut(result)) return;
          state.sessionsError = result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "撤销其它会话失败，请重试");
          render();
          return;
        }
        toast("已撤销其它会话");
        reloadSessions();
      });
    });
  }

  function reloadSessions() {
    state.busy = true;
    state.sessionsError = "";
    render();
    C.api("GET", "/api/account/sessions").then(function (result) {
      state.busy = false;
      if (result.status === 401) {
        location.assign("/login");
        return;
      }
      if (!result.data || result.data.ok !== true) {
        state.sessionsError = result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "加载会话失败，请重试");
        render();
        return;
      }
      state.sessions = Array.isArray(result.data.sessions) ? result.data.sessions : [];
      state.sessionsError = "";
      render();
    });
  }

  function loadSystem() {
    var token = loadToken;
    C.api("GET", "/api/system/info").then(function (result) {
      if (token !== loadToken) return;
      if (result.status === 401) return;
      if (!result.data || result.data.ok !== true) {
        state.systemError = "读取失败";
        state.system = null;
      } else {
        state.system = result.data;
        state.systemError = "";
      }
      render();
    });
  }

  function loadAccount(token) {
    Promise.all([
      C.api("GET", "/api/account/profile"),
      C.api("GET", "/api/account/totp"),
      C.api("GET", "/api/account/github"),
    ]).then(function (results) {
      if (token !== loadToken) return;
      var profile = results[0];
      var totp = results[1];
      var github = results[2];
      if (profile.status === 401 || totp.status === 401 || github.status === 401) {
        location.assign("/login");
        return;
      }
      state.accountPending = false;
      var failed = [profile, totp].filter(function (item) {
        return !item.data || item.data.ok !== true;
      })[0];
      if (failed) {
        state.accountLoadError =
          failed.status === 0 ? "网络异常，请重试" : C.explain(failed.data && failed.data.error, "没有读到账号，请重试");
        render();
        return;
      }
      if (github.data && github.data.ok === true) state.github = github.data;
      state.profile = profile.data;
      if (!state.profileInput) state.profileInput = profile.data.profile_username || "";
      state.totp = totp.data;
      state.accountLoadError = "";
      render();
    });
  }

  function bindGithub() {
    location.assign("/api/v1/auth/github/start?intent=bind");
  }

  function openGithubRebind() {
    state.githubRebindOpen = true;
    state.githubError = "";
    state.bindPassword = "";
    state.focus = '[data-field="bindPassword"]';
    render();
  }

  function closeGithubRebind() {
    state.githubRebindOpen = false;
    state.githubError = "";
    state.bindPassword = "";
    render();
  }

  function submitGithubRebind() {
    var password = fieldValue("bindPassword");
    if (!password) {
      state.githubError = "请填写当前密码";
      render();
      return;
    }
    state.githubError = "";
    state.busy = true;
    render();
    C.api("POST", "/api/v1/auth/github/rebind", { current_password: password }).then(function (result) {
      if (result.data && result.data.ok === true) {
        location.assign("/api/v1/auth/github/start?intent=bind");
        return;
      }
      fail('[data-field="bindPassword"]', "githubError", result, "验证失败，请重试");
    });
  }

  function unbindGithub() {
    if (!state.githubConfirmUnbind) {
      state.githubConfirmUnbind = true;
      render();
      window.setTimeout(function () {
        if (state.githubConfirmUnbind) {
          state.githubConfirmUnbind = false;
          render();
        }
      }, 3500);
      return;
    }
    state.githubConfirmUnbind = false;
    state.busy = true;
    render();
    C.api("POST", "/api/v1/auth/github/unbind").then(function (result) {
      state.busy = false;
      if (loggedOut(result)) return;
      if (!result.data || result.data.ok !== true) {
        state.accountError =
          result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "解绑失败，请重试");
        render();
        return;
      }
      state.github = { configured: true, bound: false, login: "", avatar_url: "" };
      state.githubRebindOpen = false;
      state.bindPassword = "";
      state.accountStatus = "GitHub 账号已解绑";
      render();
    });
  }

  function reloadAccount() {
    state.accountPending = true;
    state.accountLoadError = "";
    render();
    loadAccount(loadToken);
  }

  function loadSessions(token) {
    C.api("GET", "/api/account/sessions").then(function (result) {
      if (token !== loadToken) return;
      if (result.status === 401) {
        location.assign("/login");
        return;
      }
      state.sessionsPending = false;
      if (!result.data || result.data.ok !== true) {
        state.sessionsError =
          result.status === 0 ? "网络异常，请重试" : C.explain(result.data && result.data.error, "加载会话失败，请重试");
        render();
        return;
      }
      state.sessions = Array.isArray(result.data.sessions) ? result.data.sessions : [];
      state.sessionsError = "";
      render();
    });
  }

  function loadFeatures(token) {
    C.api("GET", "/api/settings").then(function (result) {
      if (token !== loadToken) return;
      if (result.status === 401) {
        location.assign("/login");
        return;
      }
      state.featuresPending = false;
      if (result.data && result.data.ok === true && result.data.settings) {
        var savedSettings = result.data.settings;
        state.savedPinLimit = Number(savedSettings.sidebar_pin_limit);
        state.pinLimitInput = String(savedSettings.sidebar_pin_limit);
        state.savedCronInterval = Number(savedSettings.cron_interval_hours);
        state.cronInterval = state.savedCronInterval;
        if (savedSettings.tokens_ci_user) {
          state.savedTokensCiUser = String(savedSettings.tokens_ci_user);
          state.tokensCiUserInput = state.savedTokensCiUser;
        }
        if (savedSettings.sidebar_widgets) {
          state.savedSidebarWidgets = normalizeWidgetPages(savedSettings.sidebar_widgets);
          state.sidebarWidgets = normalizeWidgetPages(savedSettings.sidebar_widgets);
        }
        if (savedSettings.cron_task_hours) {
          state.savedCronTaskHours = Object.assign({}, savedSettings.cron_task_hours);
          state.cronTaskHours = Object.assign({}, savedSettings.cron_task_hours);
        }
      }
      // 功能设置读不到不拦整页：面板回退到默认值，而保存按钮只有在真改过
      // （与默认值不同）时才会亮，不会把默认值误写回去。
      render();
    });
  }

  function loadBackup(token) {
    C.api("GET", "/api/backup").then(function (result) {
      if (token !== loadToken) return;
      if (result.status === 401) {
        location.assign("/login");
        return;
      }
      // 同步与备份读不到也不拦整页：面板显示提示，其它设置照常可用
      state.backupPending = false;
      applyBackupState(result);
      render();
    });
  }

  function load() {
    var token = (loadToken += 1);
    var ghResult = new URLSearchParams(location.search).get("github");
    if (ghResult === "bound") state.accountStatus = "GitHub 账号已绑定";
    if (ghResult === "error") state.accountError = "GitHub 绑定失败，请重试";
    if (ghResult) history.replaceState(null, "", location.pathname);
    state.accountPending = true;
    state.accountLoadError = "";
    state.sessionsPending = true;
    state.featuresPending = true;
    state.backupPending = true;
    render();
    loadSystem();
    loadAccount(token);
    loadSessions(token);
    loadFeatures(token);
    loadBackup(token);
    loadNotifications();
    loadAuthConn();
    loadRepoStatus(true).catch(function () {});
  }

  // 手动保存的同类设置：离开页面前提醒还没提交的改动。无刷新换页会
  // 重跑本脚本，window 监听先摘旧再挂新，避免双份处理。
  if (window.__openmosSettingsUnload) window.removeEventListener("beforeunload", window.__openmosSettingsUnload);
  window.__openmosSettingsUnload = function (event) {
    if (!featureDirty() && !tokensDirty()) return;
    event.preventDefault();
    event.returnValue = "";
  };
  window.addEventListener("beforeunload", window.__openmosSettingsUnload);

  if (!normalizeSettingsUrl()) {
    if (window.__openmosSettingsHash) {
      window.removeEventListener("hashchange", window.__openmosSettingsHash);
      window.removeEventListener("popstate", window.__openmosSettingsHash);
    }
    window.__openmosSettingsHash = onSettingsHash;
    window.addEventListener("hashchange", onSettingsHash);
    window.addEventListener("popstate", onSettingsHash);
    applySettingsScope();
    applySettingsTab(currentPanelId(), true);
    holdSettingsTop();
    window.addEventListener("load", holdSettingsTop);
    C.mount();
    load();
  }
})();
