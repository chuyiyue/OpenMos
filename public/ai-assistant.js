// 面板 AI 助手：顶栏右上角页面组件入口（shell.js 加载本脚本），面板从右上角展开。
// 只读工具服务端直接执行；写操作回确认卡，点确认才执行。
(function () {
  if (window.__openmosAiAssistant) return;
  window.__openmosAiAssistant = true;
  var C = window.HiveCommon;
  if (!C) return;

  var conversationId = null;
  var sending = false;

  var fab = document.querySelector("[data-ai-entry]");
  if (!fab) {
    fab = document.createElement("button");
    fab.type = "button";
    fab.className = "ai-entry";
    fab.innerHTML = '<img src="/logo-old.png" width="22" height="22" alt="" /><span>AI 助手</span>';
    fab.setAttribute("aria-label", "AI 助手");
    fab.setAttribute("aria-expanded", "false");
    fab.title = "AI 助手";
  }

  var drawer = document.createElement("section");
  drawer.className = "ai-drawer";
  drawer.hidden = true;
  drawer.setAttribute("aria-label", "AI 助手");
  drawer.innerHTML =
    '<div class="ai-drawer-head">' +
    '<span class="ai-drawer-title">AI 助手</span>' +
    '<button type="button" class="ghost icon-action" data-ai-history title="历史" aria-label="历史"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-clock"/></svg></button>' +
    '<button type="button" class="ghost icon-action" data-ai-new title="新对话" aria-label="新对话"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-edit"/></svg></button>' +
    '<button type="button" class="ghost icon-action" data-ai-close title="关闭" aria-label="关闭"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-x"/></svg></button>' +
    "</div>" +
    '<div class="ai-history" data-ai-history-list hidden></div>' +
    '<div class="ai-messages" data-ai-messages></div>' +
    '<div class="ai-input-row">' +
    '<textarea data-ai-input rows="1" placeholder="问面板，或让它操作"></textarea>' +
    '<button type="button" class="ai-send" data-ai-send aria-label="发送" title="发送"><svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-send"/></svg></button>' +
    "</div>";

  // 入口开关（系统设置 AI 功能页，默认开）：先藏，服务端确认显示
  // 再露出，关掉时刷新不闪现；设置页保存后经事件即时生效。
  // 入口是主面板外上方条页面组件，固定最右（切换条左侧），不是浮标。
  var strip = document.querySelector("[data-top-strip]");
  if (strip) strip.appendChild(fab); else document.body.appendChild(fab);
  document.body.appendChild(drawer);
  var visibleState = null;
  function applyVisibility() {
    if (!visibleState) return;
    var mobile = window.matchMedia("(max-width: 639px)").matches;
    var visible = mobile ? visibleState.mobile : visibleState.desktop;
    fab.hidden = !visible;
    if (!visible) closeDrawer();
  }
  function syncVisibility() {
    C.api("GET", "/api/ai/assistant-state").then(
      function (result) {
        var data = result.data && result.data.ok ? result.data : {};
        visibleState = {
          desktop: (data.visible_desktop === undefined ? data.visible : data.visible_desktop) !== false,
          mobile: (data.visible_mobile === undefined ? data.visible : data.visible_mobile) !== false,
        };
        try { localStorage.setItem("openmos-ai-visible", JSON.stringify(visibleState)); } catch (e) {}
        document.documentElement.removeAttribute("data-ai-off");
        applyVisibility();
      },
      function () { visibleState = { desktop: true, mobile: true }; document.documentElement.removeAttribute("data-ai-off"); applyVisibility(); },
    );
  }
  syncVisibility();
  window.addEventListener("resize", applyVisibility);
  window.addEventListener("openmos:ai-assistant-changed", syncVisibility);

  var messagesEl = drawer.querySelector("[data-ai-messages]");
  var inputEl = drawer.querySelector("[data-ai-input]");
  var historyEl = drawer.querySelector("[data-ai-history-list]");

  function scrollDown() {
    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  function addMessage(role, text) {
    var el = document.createElement("div");
    el.className = "ai-msg " + (role === "user" ? "ai-msg-user" : "ai-msg-assistant");
    el.textContent = text;
    messagesEl.appendChild(el);
    scrollDown();
    return el;
  }

  function addConfirm(action) {
    var card = document.createElement("div");
    card.className = "ai-confirm";
    var text = document.createElement("div");
    text.textContent = action.summary + "\n" + JSON.stringify(action.args, null, 2);
    text.style.whiteSpace = "pre-wrap";
    text.style.overflowWrap = "anywhere";
    var actions = document.createElement("div");
    actions.className = "ai-confirm-actions";
    var ok = document.createElement("button");
    ok.type = "button";
    ok.textContent = "确认执行";
    var no = document.createElement("button");
    no.type = "button";
    no.className = "secondary";
    no.textContent = "取消";
    actions.appendChild(ok);
    actions.appendChild(no);
    card.appendChild(text);
    card.appendChild(actions);
    messagesEl.appendChild(card);
    scrollDown();
    function resolve(confirm) {
      ok.disabled = true;
      no.disabled = true;
      C.api("POST", "/api/ai/actions/" + action.id + "/" + (confirm ? "confirm" : "reject"), {}).then(
        function (result) {
          if (result.data && result.data.ok) {
            addMessage("assistant", confirm ? "已执行：" + action.summary : "已取消");
          } else {
            addMessage("assistant", (result.data && result.data.error) || (confirm ? "没有执行成功，请重试" : "没有取消成功，请重试"));
          }
          card.remove();
        },
        function () {
          addMessage("assistant", (confirm ? "执行" : "取消") + "失败：网络异常，请重试");
          ok.disabled = false;
          no.disabled = false;
        },
      );
    }
    ok.addEventListener("click", function () { resolve(true); });
    no.addEventListener("click", function () { resolve(false); });
  }

  function send() {
    var text = inputEl.value.trim();
    if (!text || sending) return;
    sending = true;
    inputEl.value = "";
    addMessage("user", text);
    var waiting = addMessage("assistant", "");
    waiting.classList.add("ai-thinking");
    waiting.setAttribute("role", "status");
    waiting.setAttribute("aria-label", "思考中");
    waiting.innerHTML = "<span></span><span></span><span></span>";
    scrollDown();
    C.api("POST", "/api/ai/chat", { conversation_id: conversationId, message: text, page: location.pathname }, { timeoutMs: 90000 }).then(
      function (result) {
        sending = false;
        waiting.remove();
        if (!result.data || !result.data.ok) {
          addMessage("assistant", (result.data && result.data.error) || "发送失败");
          return;
        }
        conversationId = result.data.conversation_id;
        addMessage("assistant", result.data.reply || "");
        if (result.data.pending_action) addConfirm(result.data.pending_action);
      },
      function () {
        sending = false;
        waiting.remove();
        addMessage("assistant", "发送失败，请重试");
      },
    );
  }

  function loadHistory() {
    C.api("GET", "/api/ai/conversations").then(function (result) {
      historyEl.innerHTML = "";
      var rows = (result.data && result.data.conversations) || [];
      if (!rows.length) {
        var empty = document.createElement("div");
        empty.className = "subtle";
        empty.textContent = "暂无历史";
        historyEl.appendChild(empty);
      }
      rows.forEach(function (row) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ghost";
        btn.textContent = row.title || "对话";
        btn.addEventListener("click", function () {
          conversationId = row.id;
          historyEl.hidden = true;
          C.api("GET", "/api/ai/conversations/" + row.id).then(function (detail) {
            messagesEl.innerHTML = "";
            ((detail.data && detail.data.messages) || []).forEach(function (msg) {
              addMessage(msg.role, msg.content);
            });
          });
        });
        historyEl.appendChild(btn);
      });
      var clear = document.createElement("button");
      clear.type = "button";
      clear.className = "ghost";
      clear.textContent = "清空历史";
      clear.addEventListener("click", function () {
        C.api("DELETE", "/api/ai/conversations").then(function () {
          conversationId = null;
          messagesEl.innerHTML = "";
          historyEl.hidden = true;
          C.toast("已清空");
        });
      });
      historyEl.appendChild(clear);
    });
  }

  function openDrawer() {
    drawer.hidden = false;
    requestAnimationFrame(function () { drawer.classList.add("is-open"); });
    fab.setAttribute("aria-expanded", "true");
    inputEl.focus();
  }
  function closeDrawer() {
    drawer.classList.remove("is-open");
    drawer.hidden = true;
    fab.setAttribute("aria-expanded", "false");
  }
  fab.addEventListener("click", function () {
    if (drawer.hidden) openDrawer();
    else closeDrawer();
  });
  drawer.querySelector("[data-ai-send]").addEventListener("click", send);
  drawer.querySelector("[data-ai-close]").addEventListener("click", closeDrawer);
  drawer.querySelector("[data-ai-new]").addEventListener("click", function () {
    conversationId = null;
    messagesEl.innerHTML = "";
    historyEl.hidden = true;
    inputEl.focus();
  });
  drawer.querySelector("[data-ai-history]").addEventListener("click", function () {
    historyEl.hidden = !historyEl.hidden;
    if (!historyEl.hidden) loadHistory();
  });
  inputEl.addEventListener("keydown", function (event) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
})();
