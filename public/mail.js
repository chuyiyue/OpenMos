(function () {
  const C = window.HiveCommon, page = document.getElementById("page"), esc = C.escapeHtml;
  const icon = id => C.iconSvg(id).replace("icon record-icon", "icon");
  function avatar(m) {
    const name = m.sender || m.sender_address || "?";
    const colors = ["moss", "dusty-blue", "terracotta", "muted-purple", "ochre"];
    return `<span aria-hidden="true" class="mail-avatar" style="--ink:var(--calendar-${colors[name.codePointAt(0) % colors.length]})">${esc(Array.from(name)[0])}</span>`;
  }
  function provider(s) {
    const outlook = s?.kind === "outlook";
    return `<span class="mail-provider" title="${outlook ? "Outlook" : "CloudMail"}">${icon(outlook ? "os-windows" : "cloud")}</span>`;
  }
  const states = {
    pending: "待同步", unauthorized: "未授权", reauth: "需重新授权", cooldown: "冷却中",
    limit: "已达上限", ok: "已同步", ready: "已授权", error: "同步失败",
    stopped: "已停损", reset: "游标失效"
  };
  const TABS = [
    ["mail", "邮件"],
    ["agenda", "日程"],
    ["sources", "数据源"],
  ];

  function readTab() {
    const params = new URLSearchParams(location.search);
    const tab = params.get("tab");
    const hash = (location.hash || "").replace(/^#/, "");
    if (tab === "sources" || hash === "cloudmail" || (tab === "agenda" && hash === "sources")) return "sources";
    if (tab === "agenda") return "agenda";
    return "mail";
  }

  function readAgendaView() {
    const view = new URLSearchParams(location.search).get("view");
    if (view && ["overview", "calendar", "todos", "sources"].includes(view)) return view;
    const hash = (location.hash || "").replace(/^#/, "");
    if (["overview", "calendar", "todos"].includes(hash)) return hash;
    return "overview";
  }

  function tabUrl(tab, view) {
    if (tab === "mail") return "/mail";
    if (tab === "sources") return "/mail?tab=sources";
    return view && view !== "overview" ? "/mail?tab=agenda&view=" + encodeURIComponent(view) : "/mail?tab=agenda";
  }

  function time(t) {
    if (!t) return "";
    const mins = Math.floor((Date.now() - t) / 60000);
    return mins < 1 ? "刚刚" : mins < 60 ? mins + " 分钟前" : mins < 1440 ? Math.floor(mins / 60) + " 小时前" : new Date(t).toLocaleDateString("zh-CN");
  }

  C.mount(page, `<div class="page-head"><div class="page-tabs" role="tablist" aria-label="邮件板块">` +
    TABS.map(t => `<button type="button" class="page-tab" role="tab" data-mail-tab="${t[0]}" aria-selected="false">${icon({mail:"mail",agenda:"calendar",sources:"plug"}[t[0]])}${t[1]}</button>`).join("") +
    `</div></div>
    <section class="mail" data-mail-panel="mail">
      <div class="mail-tools">
        <label>${icon("search")}<input type="search" maxlength="128" placeholder="搜索主题、发件人或摘要" aria-label="搜索邮件"></label>
        <button class="ghost icon-btn" aria-label="刷新邮件" title="刷新邮件" data-refresh>${icon("refresh")}</button>
        <select aria-label="筛选邮箱"><option value="">全部邮箱</option></select>
        <button class="ghost" aria-pressed="false" data-filter="unread">${icon("mail")}未读</button>
        <button class="ghost" aria-pressed="false" data-filter="attachments">${icon("clip")}有附件</button>
      </div>
      <div class="mail-panes">
        <aside class="mail-sources"></aside>
        <section class="mail-list"><div class="mail-loading is-loading"></div></section>
        <article class="mail-reader"></article>
      </div>
    </section>
    <section class="mail-agenda-panel" data-mail-panel="agenda" hidden><div data-agenda-host></div></section>
    <section class="mail-sources-panel" data-mail-panel="sources" hidden>
      <div class="stack mail-sources-stack">
        <div class="stack" data-cloudmail id="cloudmail"></div>
        <div class="stack" data-agenda-config id="agenda"></div>
      </div>
    </section>`);

  const el = s => page.querySelector(s);
  const root = el('[data-mail-panel="mail"]');
  const reader = el(".mail-reader"), list = el(".mail-list"), select = el("select");
  const agendaHost = el("[data-agenda-host]"), cmHost = el("[data-cloudmail]"), agConfigHost = el("[data-agenda-config]");
  let activeTab = readTab(), mailInitialized = false, agendaMounted = false, sourcesMounted = false;
  let source = "", account = "", offset = 0, seq = 0, detailSeq = 0, timer, selected = 0, busy = false;

  async function api(path, body) {
    const { data } = await C.api(body ? "POST" : "GET", "/api/mail" + path, body);
    if (!data.ok) throw Error(data.error || "邮件请求失败");
    return data;
  }
  function warn(e) { C.toast(e.message || "请求失败", "danger"); }

  function mountSourcesPanel() {
    if (window.CloudMailSection && cmHost) {
      window.CloudMailSection.render(cmHost);
      window.CloudMailSection.load().then(() => {
        if (cmHost.isConnected) window.CloudMailSection.render(cmHost);
        if (location.hash === "#cloudmail" && cmHost.scrollIntoView) cmHost.scrollIntoView({ block: "start" });
      });
    }
    if (window.AgendaConfig && agConfigHost) {
      window.AgendaConfig.mount(agConfigHost);
    }
    sourcesMounted = true;
  }

  function mountAgendaPanel() {
    if (!window.AgendaPage || !agendaHost) return;
    const view = readAgendaView();
    if (!agendaMounted) {
      agendaMounted = true;
      window.AgendaPage.mount(agendaHost, {
        embedded: true,
        view,
        onViewChange: nextView => history.pushState(null, "", tabUrl("agenda", nextView)),
      });
    } else {
      window.AgendaPage.setView(view);
    }
  }

  function setTab(tab, push) {
    activeTab = tab;
    document.querySelectorAll("[data-mail-tab]").forEach(btn => {
      btn.setAttribute("aria-selected", String(btn.getAttribute("data-mail-tab") === tab));
    });
    page.querySelectorAll("[data-mail-panel]").forEach(panel => {
      panel.hidden = panel.getAttribute("data-mail-panel") !== tab;
    });
    if (push) history.pushState(null, "", tabUrl(tab, tab === "agenda" ? readAgendaView() : ""));
    if (tab === "mail") {
      if (!mailInitialized) {
        mailInitialized = true;
        load().then(() => refresh(false)).catch(warn);
      } else {
        load().catch(warn);
      }
    } else if (tab === "agenda") {
      mountAgendaPanel();
    } else if (tab === "sources") {
      api("/sources").then(data => {
        if (cmHost.isConnected) window.CloudMailSection?.setSync(data.sources);
      }).catch(warn);
      if (!sourcesMounted) mountSourcesPanel();
      else {
        if (window.CloudMailSection && cmHost) window.CloudMailSection.load().then(() => window.CloudMailSection.render(cmHost));
        if (window.AgendaConfig && window.AgendaConfig.refresh) window.AgendaConfig.refresh();
      }
      if (location.hash === "#cloudmail" && cmHost && cmHost.scrollIntoView) {
        setTimeout(() => cmHost.scrollIntoView({ block: "start" }), 0);
      }
    }
  }

  async function open(m, origin) {
    const n = ++detailSeq;
    selected = m.id;
    root.classList.add("reading");
    list.querySelectorAll("[data-message]").forEach(b => b.setAttribute("aria-current", String(+b.dataset.message === selected)));
    reader.innerHTML = `<div class="mail-line"><button class="ghost mail-back" aria-label="返回列表" title="返回列表">${icon("chevron-left")}返回列表</button>
      <span class="badge">${provider(origin)}${esc(origin?.label || m.address)}</span></div>
      <h2>${esc(m.subject || "无主题")}</h2>
      <div class="mail-line">${avatar(m)}<div><b>${esc(m.sender || m.sender_address)}</b>
      <div class="mail-route">${esc(m.sender_address)} → ${esc(m.recipients || m.address)}</div></div>
      <time>${new Date(m.received).toLocaleString("zh-CN")}</time></div><div class="mail-body mail-loading is-loading"></div>`;
    el(".mail-back").onclick = () => {
      ++detailSeq;
      root.classList.remove("reading");
      list.querySelector('[aria-current=true]')?.focus();
    };
    el(".mail-back").focus();
    list.querySelector('[aria-current=true]')?.scrollIntoView({ block: "nearest" });
    reader.scrollTop = 0;
    try {
      const d = await api("/" + m.id);
      if (n !== detailSeq) return;
      const body = el(".mail-body");
      body.classList.remove("mail-loading", "is-loading");
      body.innerHTML = d.attachments.map((a, i) => `<a download title="${esc(a.type)}" href="/api/mail/${m.id}/attachments/${i}">${icon(a.type?.startsWith("image/") ? "camera" : /zip|tar|compressed/.test(a.type) ? "archive" : "log")}<span>${esc(a.name)}</span><small>${Math.ceil(a.size / 1024)} KB</small>${icon("download")}</a>`).join("");
      if (d.html) {
        const frame = document.createElement("iframe");
        frame.title = "邮件正文";
        frame.setAttribute("sandbox", "");
        frame.referrerPolicy = "no-referrer";
        frame.srcdoc = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>body{margin:12px;overflow-wrap:anywhere;font:15px/1.7 system-ui}img{max-width:100%}</style>` + d.html;
        body.append(frame);
      } else {
        const pre = document.createElement("pre");
        pre.textContent = d.text;
        body.append(pre);
      }
    } catch (e) { if (n === detailSeq) { el(".mail-body").remove(); warn(e); load(); } }
  }

  async function load() {
    const n = ++seq, params = new URLSearchParams({ source, account, offset, q: el("input").value });
    root.querySelectorAll('[data-filter][aria-pressed="true"]').forEach(b => params.set(b.dataset.filter, "1"));
    const data = await api("?" + params);
    if (n !== seq || !root.isConnected) return;
    const { sources, accounts, messages } = data;
    const origins = new Map(sources.map(s => [s.id, s]));
    el(".mail-sources").innerHTML = `<button data-source="" class="ghost">${icon("inbox")}统一收件箱</button>` + sources.map(s => {
      const label = s.mail_scope_missing ? "需补齐邮件权限" : (states[s.status] || "待同步");
      const until = s.cooldown > Date.now() ? " · " + new Date(s.cooldown).toLocaleTimeString("zh-CN") + " 后重试" : "";
      const tone = s.status === "ok" ? "ok" : s.failures || s.status === "error" ? "danger" : "warn";
      return `<button class="ghost" data-source="${esc(s.id)}" title="${label} ${time(s.last_sync)}${until}">${provider(s)}<span>${esc(s.label)}</span><span class="status-indicator" data-status="${tone}" aria-label="${label}">${label}</span></button>`;
    }).join("") + `<button class="ghost icon-btn" title="管理数据源" aria-label="管理数据源" data-mail-goto="sources">${icon("settings")}</button>`;
    root.querySelectorAll("[data-source]").forEach(b => {
      b.setAttribute("aria-pressed", String(source === b.dataset.source && !account));
      b.onclick = () => { source = b.dataset.source; account = ""; reset(); };
    });
    select.innerHTML = '<option value="">全部邮箱</option>' + accounts.map((a, i) => `<option value="${i}" ${account === a.account_id && source === a.source_id ? "selected" : ""}>${esc(a.address)}</option>`).join("");
    select.onchange = () => { const a = accounts[select.value]; source = a?.source_id || ""; account = a?.account_id || ""; reset(); };
    list.innerHTML = messages.map(m => `<button class="mail-row ${m.is_read ? "" : "unread"}" data-message="${m.id}" aria-current="${selected === m.id}">
      ${avatar(m)}<strong>${m.is_read ? "" : '<i aria-label="未读"></i>'}${esc(m.sender || m.sender_address)}</strong>
      <span class="mail-address" title="${esc(m.address)}">${provider(origins.get(m.source_id))}${esc(m.address)}</span>
      <span class="mail-subject">${esc(m.subject || "无主题")}</span>
      <small>${esc(m.snippet || m.sender_address)}</small>
      <time>${m.attachments ? icon("clip") : ""}${time(m.received)}</time></button>`).join("") ||
      C.emptyState("暂无邮件", "", `<button data-mail-goto="sources">${icon("plug")}配置数据源</button>`);
    list.querySelectorAll("[data-message]").forEach((b, i) => b.onclick = () => open(messages[i], origins.get(messages[i].source_id)));
    for (const dir of [-1, 1]) if (dir === 1 ? data.more : offset > 0) {
      const b = document.createElement("button"); b.className = "ghost"; b.textContent = dir === 1 ? "下一页" : "上一页";
      b.onclick = () => { offset += dir * 30; list.scrollTop = 0; load().catch(warn); }; list.append(b);
    }
  }

  function reset() { offset = 0; list.scrollTop = 0; load().catch(warn); }

  async function refresh(manual) {
    if (busy || !root.isConnected) return;
    busy = el("[data-refresh]").disabled = true;
    try {
      const d = await api("/sync", { manual, source: manual ? source : "" });
      if (d.limited) C.toast("已达本轮来源上限，刷新继续");
      await load();
    } catch (e) { warn(e); } finally { busy = false; root.querySelector("[data-refresh]").disabled = false; }
  }

  document.querySelectorAll("[data-mail-tab]").forEach(btn => {
    btn.onclick = () => {
      if (btn.dataset.mailTab !== activeTab) setTab(btn.dataset.mailTab, true);
    };
  });

  page.addEventListener("click", event => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const gotoLink = target.closest("[data-mail-goto]");
    if (gotoLink) {
      event.preventDefault();
      const next = gotoLink.getAttribute("data-mail-goto");
      if (next) setTab(next, true);
    }
  });

  window.addEventListener("popstate", () => {
    if (!page.isConnected || location.pathname !== "/mail") return;
    setTab(readTab(), false);
  });

  el("input").oninput = () => { clearTimeout(timer); timer = setTimeout(reset, 250); };
  el("[data-refresh]").onclick = () => refresh(true);
  root.querySelectorAll("[data-filter]").forEach(b => b.onclick = () => {
    b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
    reset();
  });

  setTab(activeTab, false);
})();
