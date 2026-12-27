// 面板 AI 助手抽屉：全站悬浮入口（shell.js 加载本脚本）。
// 只读工具服务端直接执行；写操作回确认卡，点确认才执行。
(function () {
  if (window.__openmosAiAssistant) return;
  window.__openmosAiAssistant = true;
  var C = window.HiveCommon;
  if (!C) return;

  var conversationId = null;
  var sending = false;

  var fab = document.createElement("button");
  fab.type = "button";
  fab.className = "ai-fab";
  fab.innerHTML = '<img src="/logo-old.png" width="36" height="36" alt="" />';
  fab.setAttribute("aria-label", "AI 助手");
  fab.title = "AI 助手";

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
    "</div>";

  // 悬浮球开关（系统设置 AI 功能页，默认开）：先藏，服务端确认显示
  // 再露出，关掉时刷新不闪现；设置页保存后经事件即时生效。
  fab.hidden = true;
  document.body.appendChild(fab);
  document.body.appendChild(drawer);
  function syncVisibility() {
    C.api("GET", "/api/ai/assistant-state").then(
      function (result) {
        var visible = !(result.data && result.data.ok) || result.data.visible !== false;
        fab.hidden = !visible;
        if (!visible) closeDrawer();
      },
      function () { fab.hidden = false; },
    );
  }
  syncVisibility();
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
    text.textContent = action.summary;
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
            addMessage("assistant", (result.data && result.data.error) || "操作失败");
          }
          card.remove();
        },
        function () {
          addMessage("assistant", "操作失败，请重试");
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

  var fabLogo = fab.innerHTML;
  function openDrawer() {
    drawer.hidden = false;
    requestAnimationFrame(function () { drawer.classList.add("is-open"); });
    fab.classList.add("is-send");
    fab.innerHTML = '<svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-send"/></svg>';
    fab.setAttribute("aria-label", "发送");
    fab.title = "发送";
    inputEl.focus();
  }
  function closeDrawer() {
    drawer.classList.remove("is-open");
    drawer.hidden = true;
    fab.classList.remove("is-send");
    fab.innerHTML = fabLogo;
    fab.setAttribute("aria-label", "AI 助手");
    fab.title = "AI 助手";
  }
  fab.addEventListener("click", function () {
    if (drawer.hidden) openDrawer();
    else send();
  });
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
