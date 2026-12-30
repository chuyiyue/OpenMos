/* mock: 记忆与 Soul 合并板块。记忆为占位摘要（接入后 GET /api/memories），Soul 走 /api/soul 真实接口，全量版本与历史都在服务端。记忆添加先在页内生效 */
(function () {
  var C = window.HiveCommon;
  var ownerPage = document.getElementById("page");
  var mountPage = C.mount.bind(null, ownerPage);
  var activeTab = location.pathname === "/memory-soul/soul" || location.hash === "#soul" ? "soul" : "memory";
  if (location.hash === "#soul" || location.hash === "#memory") {
    history.replaceState(null, "", activeTab === "soul" ? "/memory-soul/soul" : "/memory-soul");
  }
  var repoGateStatus = null;
  var repoGateKnown = false;
  var repoGateTimer = 0;
  function repoGateBlocked() { return repoGateKnown && repoGateStatus !== "ready"; }
  function repoGateReason() { return repoGateStatus === "shared_readonly" ? "仓库有共享者，当前为只读" : "请先完成 GitHub 仓库存储安装与绑定"; }
  function repoGateHtml() {
    if (!repoGateBlocked()) return "";
    var shared = repoGateStatus === "shared_readonly";
    return '<div class="callout ' + (shared ? "warn" : "info") + '" role="status">' + (shared ? "仓库有共享者，当前只读" : '记忆与 Soul 数据存于 GitHub 仓库，请先完成安装与绑定 <a class="secondary button" href="/settings/system/storage">去设置</a>') + '</div>';
  }
  function applyRepoGate() {
    if (!ownerPage.isConnected) return;
    if (!repoGateBlocked()) return;
    var selectors = '[data-add], [data-card-act="edit"], [data-card-act="delete"], [data-mem-act="tag-all"], [data-mem-act="merge-tags"], [data-prop-act="approve"], [data-prop-act="reject"], [data-ver-act="edit"], [data-ver-act="rename"], [data-ver-act="rename-save"], [data-ver-act="rollback"], [data-ver-act="delete"], [data-ver-act="approve"], [data-ver-act="reject"], [data-ver-act="up"], [data-ver-act="down"]';
    document.querySelectorAll(selectors).forEach(function (button) {
      if (button.disabled && button.getAttribute("data-repo-gated") === "true") return;
      button.disabled = true; button.title = repoGateReason(); button.setAttribute("data-repo-gated", "true");
    });
  }
  function watchRepoGate() {
    if (!window.MutationObserver) return;
    var observer = new MutationObserver(function () {
      if (repoGateTimer) clearTimeout(repoGateTimer);
      repoGateTimer = window.setTimeout(function () { repoGateTimer = 0; applyRepoGate(); }, 40);
    });
    observer.observe(document.getElementById("page") || document.body, { childList: true, subtree: true });
  }
  function now() {
    var d = new Date();
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  // Soul 页签的接口助手（记忆页签仍是页内数据，不走这里）
  function soulApi(method, url, body) {
    return C.api(method, url, body);
  }
  // 与其它板块同一套卡片菜单入口：record 的 extra 里放「高级」按钮
  // 记忆走真后端 /api/memory；加改删后一律以服务端返回为准重新拉取
  // 标签总量上限：与服务端 src/memory.ts 的 MAX_MEMORY_TAGS 同值，改动时同步。
  var MAX_MEMORY_TAGS = 30;
  var MEMORIES = [];
  var memoryLoaded = false;
  var memoryError = "";
  var memTagFilter = "";
  var memNotice = "";
  var memNoticeKind = "ok";
  // 后台整理提案：只展示 pending，批准后才由服务端执行动作。
  var PROPOSALS = [];
  var proposalsLoaded = false;
  var proposalsError = "";


  function fmtTime(ms) {
    if (!ms) return "";
    var d = new Date(ms);
    function p(n) { return (n < 10 ? "0" : "") + n; }
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function excerptOf(content) {
    var text = String(content || "");
    return text.length > 140 ? text.slice(0, 140) + "…" : text;
  }

  function loadMemories() {
    C.api("GET", "/api/memory")
      .then(function (result) {
        memoryLoaded = true;
        if (result.data && result.data.ok && Array.isArray(result.data.memories)) {
          MEMORIES = result.data.memories;
          memoryError = "";
        } else {
          memoryError = (result.data && result.data.error) || "记忆加载失败";
        }
        render();
      })
      .catch(function () {
        memoryLoaded = true;
        memoryError = "记忆加载失败";
        render();
      });
  }
  function refreshMemories() {
    loadMemories();
  }

  function loadProposals() {
    C.api("GET", "/api/memory/proposals")
      .then(function (result) {
        proposalsLoaded = true;
        if (result.data && result.data.ok && Array.isArray(result.data.proposals)) {
          PROPOSALS = result.data.proposals;
          proposalsError = "";
        } else {
          proposalsError = (result.data && result.data.error) || "提案加载失败";
        }
        render();
      })
      .catch(function () {
        proposalsLoaded = true;
        proposalsError = "提案加载失败";
        render();
      });
  }

  function setMemNotice(text, kind) {
    if (text) C.toast(text, kind === "danger" ? "danger" : "ok");
  }

  var SOULS = [];
  var soulsLoaded = false;

  // ---- 管理弹窗（点卡片信息区打开） ----

  function openManage(key) {
    if (!key) return;
    var sep = key.indexOf(":");
    var kind = key.slice(0, sep);
    var id = key.slice(sep + 1);
    var pool = kind === "memory" ? MEMORIES : SOULS;
    var found = null;
    pool.forEach(function (entry) {
      if (entry.id === id) found = entry;
    });
    if (!found) return;
    if (kind === "memory") openMemoryManage(found);
    else openSoulManage(found);
  }

  function openMemoryManage(item) {
    var id = C.escapeHtml(item.id);
    var ctrl = C.openManageDialog({
      title: item.title,
      bodyHtml:
        C.manageInfoHead({ icon: "memory", title: item.title, sub: (item.scope || "未注明作用域") + " · 记忆" }) +
        "<dl class=\"kv\">" +
        "<div><dt>作用域</dt><dd>" + C.escapeHtml(item.scope || "未注明") + "</dd></div>" +
        "<div><dt>来源</dt><dd>" + C.escapeHtml(item.source || "未注明") + "</dd></div>" +
        "<div><dt>置顶</dt><dd>" + (item.pinned ? "已置顶" : "未置顶") + "</dd></div>" +
        "<div><dt>更新时间</dt><dd>" + C.escapeHtml(C.formatMinute(item.updated_at) || "未知") + "</dd></div>" +
        "</dl>" +
        "<h3 class=\"manage-subhead\">内容</h3>" +
        "<p class=\"prose\">" + C.escapeHtml(excerptOf(item.content)) + "</p>" +
        "<h3 class=\"manage-subhead\">权重</h3>" +
        "<label>权重（0–100，组内高权重排前面，不改变置顶）<input name=\"mem-weight\" type=\"number\" min=\"0\" max=\"100\" step=\"1\" value=\"" + (item.weight || 0) + "\" /></label>" +
        "<div class=\"manage-actions\">" +
        "<button type=\"button\" class=\"secondary\" data-card-act=\"weight\" data-kind=\"memory\" data-id=\"" + id + "\">保存权重</button>" +
        "</div>" +
        "<h3 class=\"manage-subhead\">置顶</h3>" +
        "<p class=\"subtle\">只切换置顶标记，不修改权重。置顶的记忆优先读取。</p>" +
        "<div class=\"manage-actions\">" +
        "<button type=\"button\" class=\"secondary\" data-card-act=\"pin\" data-kind=\"memory\" data-id=\"" + id + "\">" + (item.pinned ? "取消置顶" : "置顶") + "</button>" +
        "</div>" +
        "<div class=\"manage-actions\">" +
        "<button type=\"button\" class=\"secondary\" data-card-act=\"ai-tag\" data-kind=\"memory\" data-id=\"" + id + "\">AI 打标签</button>" +
        "<button type=\"button\" class=\"secondary\" data-card-act=\"edit\" data-kind=\"memory\" data-id=\"" + id + "\">编辑</button>" +
        "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-label=\"删除记忆\" data-card-act=\"delete\" data-kind=\"memory\" data-id=\"" + id + "\">删除</button>" +
        "</div>",
    });
    ctrl.dialog.addEventListener("click", handleClick);
  }

  function openSoulManage(item) {
    var id = C.escapeHtml(item.id);
    var ctrl = C.openManageDialog({
      title: item.agent_name,
      bodyHtml:
        C.manageInfoHead({ icon: "soul", title: item.agent_name, sub: "v" + String(item.version) + " · Soul" }) +
        "<dl class=\"kv\">" +
        "<div><dt>版本</dt><dd>v" + C.escapeHtml(String(item.version)) + "</dd></div>" +
        "<div><dt>更新时间</dt><dd>" + C.escapeHtml(C.formatMinute(item.updated_at) || "未知") + "</dd></div>" +
        "</dl>" +
        "<div class=\"manage-actions\">" +
        "<button type=\"button\" class=\"secondary\" data-card-act=\"edit\" data-kind=\"soul\" data-id=\"" + id + "\">编辑</button>" +
        "<button type=\"button\" class=\"danger\" data-confirm-delete data-delete-label=\"删除 Soul\" data-card-act=\"delete\" data-kind=\"soul\" data-id=\"" + id + "\">删除</button>" +
        "</div>"
    });
    ctrl.dialog.addEventListener("click", handleClick);
  }

  function memPinCorner(item) {
    var pinned = !!item.pinned;
    return (
      "<button type=\"button\" class=\"pin-btn\" data-mem-pin=\"" +
      C.escapeHtml(item.id) +
      "\" aria-pressed=\"" +
      (pinned ? "true" : "false") +
      "\" title=\"" +
      (pinned ? "取消置顶，不改权重" : "置顶，不改权重") +
      "\" aria-label=\"" +
      (pinned ? "取消置顶" : "置顶") +
      "\"><svg class=\"icon\" viewBox=\"0 0 24 24\" aria-hidden=\"true\"><use href=\"/icons.svg#icon-pin\"/></svg></button>"
    );
  }

  
  function sentenceOf(content) {
    var text = String(content || "").trim();
    if (!text) return "";
    var match = text.match(/^[^。！？.!?\n]+[。！？.!?]?/);
    return (match ? match[0] : text).trim();
  }

  function memoryCard(item) {
    var sentence = sentenceOf(item.ai_summary || item.content) || item.title || "";
    return (
      '<article class="record mem-card">' +
      '<div class="record-info" data-manage="memory:' +
      C.escapeHtml(item.id) +
      '" tabindex="0" role="button" aria-haspopup="dialog" aria-label="查看记忆">' +
      '<p class="lede mem-one-line">' +
      C.escapeHtml(sentence) +
      "</p>" +
      "</div>" +
      memPinCorner(item) +
      "</article>"
    );
  }

  function allMemTags() {
    var seen = {};
    var list = [];
    MEMORIES.forEach(function (m) {
      (m.tags || []).forEach(function (t) {
        if (!seen[t]) {
          seen[t] = 1;
          list.push(t);
        }
      });
    });
    return list;
  }

  function filterChip(attr, value, label, active) {
    return (
      "<button type=\"button\" class=\"tag" + (active ? " is-accent" : "") + "\" " + attr + "=\"" +
      C.escapeHtml(value) + "\">" + C.escapeHtml(label) + "</button>"
    );
  }

  function memoryToolbar() {
    var tags = allMemTags();
    if (!tags.length) return "";
    return (
      "<div class=\"tag-row\"><span class=\"subtle\">标签</span>" +
      tags
        .map(function (t) {
          return filterChip("data-mem-tag", t, t, memTagFilter === t);
        })
        .join("") +
      "</div>"
    );
  }

  // 组内顺序，与列表接口同一口径：权重降序，再更新时间降序。置顶不参与这条比较。
  function compareWithinGroup(a, b) {
    var byWeight = (Number(b.weight) || 0) - (Number(a.weight) || 0);
    if (byWeight) return byWeight;
    return (Number(b.updated_at) || 0) - (Number(a.updated_at) || 0);
  }

  function memoryCardsHtml(rows) {
    return C.cardList(rows.map(memoryCard).join(""));
  }

  function countHint(n) {
    return String(n) + " 条";
  }

  // 未置顶库存。加载失败时列表不清空，空态旁的条数仍按这份数据、但不把置顶算进去。
  function regularStock() {
    var n = 0;
    MEMORIES.forEach(function (item) {
      if (!item.pinned) n++;
    });
    return n;
  }

  // 置顶和普通记忆各一张卡，上下排列，置顶在上；标签云在记忆卡内顶部。组内按权重降序，再按更新时间降序。
  // 条数只数这张卡里列出的记忆，标签筛选同时收窄两边，不再并回同一张卡。
  // 没有可列的置顶时不渲染置顶卡。加载、失败、全空、筛选无命中仍只留记忆卡和原来的空态。
  function memorySectionsHtml() {
    var toolbar = memoryToolbar();
    if (memoryError) return C.section("记忆", countHint(regularStock()), toolbar + C.emptyState("记忆加载失败", memoryError));
    if (!memoryLoaded) return C.section("记忆", countHint(regularStock()), C.emptyState("正在加载记忆", ""));
    if (!MEMORIES.length) return C.section("记忆", countHint(0), C.emptyState("还没有记忆", "", '<button type="button" class="button" data-add="memory">添加记忆</button>'));
    var rows = MEMORIES.filter(function (item) {
      if (memTagFilter && (item.tags || []).indexOf(memTagFilter) === -1) return false;
      return true;
    });
    if (!rows.length) return C.section("记忆", countHint(0), toolbar + C.emptyState("没有符合筛选的记忆", "换个标签看看"));
    var pinned = [];
    var rest = [];
    rows.forEach(function (item) {
      if (item.pinned) pinned.push(item);
      else rest.push(item);
    });
    pinned.sort(compareWithinGroup);
    rest.sort(compareWithinGroup);
    var html = "";
    if (pinned.length) html += C.section("置顶", countHint(pinned.length), memoryCardsHtml(pinned));
    var restBody;
    if (rest.length) restBody = memoryCardsHtml(rest);
    else if (memTagFilter) restBody = C.emptyState("没有符合筛选的记忆", "换个标签看看");
    else restBody = C.emptyState("没有未置顶的记忆", "");
    html += C.section("记忆", countHint(rest.length), toolbar + restBody);
    return html;
  }

  var PROPOSAL_TYPE_LABELS = { merge: "合并", expire: "过期", supersede: "取代", summarize: "摘要" };

  function proposalTypeLabel(item) {
    if (item.type === "merge" && item.payload && item.payload.kind === "tags") return "标签整理";
    return PROPOSAL_TYPE_LABELS[item.type] || item.type;
  }

  function proposalCard(item) {
    var id = C.escapeHtml(item.id);
    var titles = (item.memories || [])
      .map(function (memory) { return memory.title; })
      .filter(function (title) { return !!title; })
      .join("、");
    var facts = [["类型", proposalTypeLabel(item)]];
    if (titles) facts.push(["涉及记忆", titles]);
    else if (item.payload && item.payload.kind === "tags") {
      facts.push(["涉及", "标签库" + (item.payload.mapping ? "（" + Object.keys(item.payload.mapping).length + " 项改写）" : "")]);
    }
    return C.record({
      id: "proposal-" + item.id,
      className: "prop-card",
      title: proposalTypeLabel(item),
      lede: item.reason || "后台整理生成的待确认提案",
      facts: facts,
      actions:
        "<button type=\"button\" class=\"secondary\" data-prop-act=\"approve\" data-prop-id=\"" + id + "\">批准</button>" +
        "<button type=\"button\" class=\"secondary\" data-prop-act=\"reject\" data-prop-id=\"" + id + "\">拒绝</button>",
    });
  }

  // 待确认提案区：标题带 pending 数量；没有提案时给出与其它卡片一致的空态。
  function proposalsSectionHtml() {
    var title = "待确认提案" + (PROPOSALS.length ? "（" + PROPOSALS.length + "）" : "");
    if (proposalsError) return C.section(title, "", C.emptyState("提案加载失败", proposalsError));
    if (!proposalsLoaded) return C.section(title, "", C.emptyState("正在加载提案", ""));
    if (!PROPOSALS.length) return C.section(title, "", C.emptyState("没有待确认的提案", "后台检查发现可整理的内容时会显示在这里"));
    return C.section(title, "", C.cardList(PROPOSALS.map(proposalCard).join("")));
  }

  function render() {
    var memoryHtml =
      "<div class=\"stack\">" +
      memorySectionsHtml() +
      proposalsSectionHtml() +
      "<div id=\"memory-confirm\"></div>" +
      "</div>";
    var soulCards = SOULS.map(function (item) {
      return C.record({
        id: item.id,
        className: "soul-card",
        icon: "soul",
        title: item.agent_name,
        facts: [
          ["版本", "v" + item.version],
          ["更新时间", C.escapeHtml(C.formatMinute(item.updated_at) || "—")],
        ],
        actions:
          "<button type=\"button\" class=\"secondary\" data-card-act=\"edit\" data-kind=\"soul\" data-id=\"" + C.escapeHtml(item.id) + "\">编辑</button>" +
          "<button type=\"button\" class=\"secondary\" data-card-act=\"history\" data-kind=\"soul\" data-id=\"" + C.escapeHtml(item.id) + "\">历史版本</button>" +
          "<button type=\"button\" class=\"secondary\" data-confirm-delete data-delete-label=\"删除 Soul\" data-card-act=\"delete\" data-kind=\"soul\" data-id=\"" + C.escapeHtml(item.id) + "\">删除</button>",
        manage: "soul:" + item.id,
      });
    }).join("");
    var soulBody = !soulsLoaded
      ? C.emptyState("正在加载 Soul", "")
      : SOULS.length
        ? C.cardList(soulCards)
        : C.emptyState("还没有 Soul", "给 Agent 添加人格定义后会列在这里");
    var soulHtml =
      "<div class=\"stack\">" +
      C.section("Soul", String(SOULS.length) + " 份", soulBody) +
      "</div>";
    var head =
      '<div class="page-head"><div class="page-tabs" role="tablist">' +
      '<button class="page-tab" type="button" role="tab" data-tab="memory" aria-selected="' +
      (activeTab === "memory" ? "true" : "false") +
      '">记忆</button>' +
      '<button class="page-tab" type="button" role="tab" data-tab="soul" aria-selected="' +
      (activeTab === "soul" ? "true" : "false") +
      '">Soul</button>' +
      "</div>" +
      '<div class="page-head-actions">' +
      (activeTab === "memory"
        ? '<button type="button" class="secondary" data-mem-act=\"tag-all\">补全</button>' +
          '<button type="button" class="secondary" data-mem-act=\"merge-tags\">合并</button>' +
          '<button type="button" class="add-button" data-add="memory">添加记忆</button>'
        : '<button type="button" class="add-button" data-add="soul">添加 Soul</button>') +
      "</div></div>";
    mountPage(
      C.layout(
        repoGateHtml() + head +
          "<div data-panel=\"memory\"" + (activeTab === "memory" ? "" : " hidden") + ">" + memoryHtml + "</div>" +
          "<div data-panel=\"soul\"" + (activeTab === "soul" ? "" : " hidden") + ">" + soulHtml + "</div>"
      )
    );
  }

  function tagFieldHtml(initialTags) {
    return (
      "<div class=\"tag-field\" data-tag-field>" +
      "<span>标签</span>" +
      "<div class=\"perm-tags\" data-tag-selected></div>" +
      "<input type=\"text\" data-tag-search autocomplete=\"off\" placeholder=\"#新标签，空格或回车创建；或从下方标签云点选\" />" +
      "<div class=\"perm-menu\" data-tag-cloud></div>" +
      "<input type=\"hidden\" name=\"tags\" value=\"" + C.escapeHtml((initialTags || []).join(",")) + "\" />" +
      "</div>"
    );
  }

  function wireTagField(form, initialTags) {
    var field = form.querySelector("[data-tag-field]");
    if (!field) return;
    var selected = (initialTags || []).slice();
    var selectedEl = field.querySelector("[data-tag-selected]");
    var cloudEl = field.querySelector("[data-tag-cloud]");
    var searchEl = field.querySelector("[data-tag-search]");
    var hiddenEl = field.querySelector("[name=\"tags\"]");
    function cleanTag(raw) {
      return String(raw || "").replace(/^#+/, "").replace(/[,，、]/g, "").trim();
    }
    function render() {
      hiddenEl.value = selected.join(",");
      selectedEl.innerHTML = selected.length
        ? selected
            .map(function (t) {
              return (
                "<span class=\"perm-tag\">" +
                C.escapeHtml(t) +
                "<button type=\"button\" class=\"perm-tag-x\" data-tag-remove=\"" +
                C.escapeHtml(t) +
                "\" aria-label=\"移除标签\">×</button></span>"
              );
            })
            .join("")
        : "<span class=\"subtle\">还没有标签</span>";
      var q = cleanTag(searchEl.value).toLowerCase();
      var candidates = allMemTags().filter(function (t) {
        return selected.indexOf(t) === -1 && (!q || t.toLowerCase().indexOf(q) !== -1);
      });
      cloudEl.innerHTML = candidates.length
        ? candidates
            .map(function (t) {
              return "<button type=\"button\" class=\"perm-item\" data-tag-add=\"" + C.escapeHtml(t) + "\">" + C.escapeHtml(t) + "</button>";
            })
            .join("")
        : "<p class=\"perm-menu-empty\">" +
          (allMemTags().length ? "没有更多可点选的标签" : "暂无已有标签，在上方输入 #新标签 创建") +
          "</p>";
    }
    function commit(raw) {
      String(raw || "")
        .split(/\s+/)
        .forEach(function (piece) {
          var t = cleanTag(piece);
          if (t && selected.indexOf(t) === -1) selected.push(t);
        });
      searchEl.value = "";
      render();
    }
    field.addEventListener("click", function (event) {
      var add = event.target.closest ? event.target.closest("[data-tag-add]") : null;
      if (add) {
        var t = add.getAttribute("data-tag-add");
        if (selected.indexOf(t) === -1) selected.push(t);
        render();
        return;
      }
      var rm = event.target.closest ? event.target.closest("[data-tag-remove]") : null;
      if (rm) {
        var v = rm.getAttribute("data-tag-remove");
        selected = selected.filter(function (x) { return x !== v; });
        render();
      }
    });
    searchEl.addEventListener("input", render);
    searchEl.addEventListener("keydown", function (event) {
      if (event.isComposing) return;
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        commit(searchEl.value);
      }
    });
    searchEl.addEventListener("blur", function () {
      if (searchEl.value.trim()) commit(searchEl.value);
    });
    render();
  }

  // 添加与编辑共用同一套字段构建；item 为空是添加，传入条目是编辑并预填
  function memoryFields(item) {
    var v = item || { title: "", scope: "", content: "", tags: [], weight: 0 };
    return (
      "<label>标题<input name=\"title\" maxlength=\"80\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.title) + "\" /></label>" +
      "<label>作用域<input name=\"scope\" maxlength=\"40\" autocomplete=\"off\" placeholder=\"例如 全局、工作区或某个 Agent\" value=\"" + C.escapeHtml(v.scope) + "\" /></label>" +
      "<label>内容<textarea name=\"content\" rows=\"4\" maxlength=\"2000\">" + C.escapeHtml(v.content) + "</textarea></label>" +
      "<label>权重（0–100，不改变置顶）<input name=\"weight\" type=\"number\" min=\"0\" max=\"100\" step=\"1\" value=\"" + (v.weight || 0) + "\" /></label>" +
      tagFieldHtml(v.tags || [])
    );
  }

  // 添加记忆走自然语言 ingest：整段交给服务端，Workers AI 拆成记忆点并打标；
  // AI 不可用时服务端整段存一条，这里如实把结果告诉用户。
  function openIngestDialog() {
    var done = false;
    var ctrl = C.openFormDialog({
      title: "添加记忆",
      bodyHtml:
        "<label>内容<textarea name=\"text\" rows=\"6\" maxlength=\"20000\" placeholder=\"用自然语言写下要记住的事，一段里可以包含多个事实，保存时 AI 会拆成一条条记忆点并打上标签\"></textarea></label>" +
        "<label>作用域<input name=\"scope\" maxlength=\"40\" autocomplete=\"off\" placeholder=\"例如 全局、工作区或某个 Agent，可留空\"></label>" +
        tagFieldHtml([]),
      submitLabel: "添加记忆",
      onSubmit: function (ctrl) {
        if (done) {
          ctrl.close();
          return;
        }
        var text = C.val(ctrl, "text");
        if (!text) {
          ctrl.setError("请填写要保存的内容");
          return;
        }
        var payload = { text: text };
        var tagsEl = ctrl.form.querySelector("[name=\"tags\"]");
        if (tagsEl && tagsEl.value) payload.tags = tagsEl.value.split(",").filter(function (t) { return !!t; });
        var scope = C.val(ctrl, "scope");
        if (scope) payload.scope = scope;
        if (ctrl.setBusy) ctrl.setBusy(true);
        C.api("POST", "/api/memory/ingest", payload)
          .then(function (result) {
            if (ctrl.setBusy) ctrl.setBusy(false);
            if (result.data && result.data.ok) {
              done = true;
              var titles = (result.data.memories || [])
                .map(function (m) {
                  return "<li>" + C.escapeHtml(m.title) + "</li>";
                })
                .join("");
              var head = result.data.pending
                ? "已保存，AI 会在后台拆分与打标；稍后刷新即可看到整理结果"
                : result.data.split
                  ? "已保存，AI 拆成了 " + result.data.count + " 条记忆"
                  : "AI 暂不可用，已把整段保存为一条记忆，之后可用「AI 打标签」补标";
              ctrl.showResult("<p>" + head + "</p>" + (titles ? "<ul>" + titles + "</ul>" : ""), "完成");
              refreshMemories();
            } else {
              ctrl.setError((result.data && result.data.error) || "保存失败，请重试");
            }
          })
          .catch(function () {
            if (ctrl.setBusy) ctrl.setBusy(false);
            ctrl.setError("保存失败，请重试");
          });
      },
    });
    wireTagField(ctrl.form, []);
  }
  function openMemoryDialog(item) {
    var editing = !!item;
    var ctrl = C.openFormDialog({
      title: editing ? "编辑记忆" : "添加记忆",
      bodyHtml: memoryFields(item),
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var title = C.val(ctrl, "title");
        if (!title) { ctrl.setError("请填写标题"); return; }
        var weightEl = ctrl.form.querySelector("[name=\"weight\"]");
        var weight = weightEl ? Number(weightEl.value) : 0;
        if (!isFinite(weight) || weight < 0 || weight > 100) {
          ctrl.setError("权重需在 0 到 100 之间");
          return;
        }
        var tags = C.val(ctrl, "tags")
          .split(/[,，、]/)
          .map(function (t) { return t.trim(); })
          .filter(function (t) { return !!t; });
        var payload = {
          title: title,
          scope: C.val(ctrl, "scope") || "全局",
          content: C.val(ctrl, "content"),
          weight: Math.floor(weight),
          tags: tags,
        };
        if (ctrl.setBusy) ctrl.setBusy(true);
        var request = editing
          ? C.api("PATCH", "/api/memory/" + encodeURIComponent(item.id), payload)
          : C.api("POST", "/api/memory", payload);
        request
          .then(function (result) {
            if (result.data && result.data.ok) {
              ctrl.close();
              loadMemories();
            } else {
              if (ctrl.setBusy) ctrl.setBusy(false);
              ctrl.setError((result.data && result.data.error) || "保存失败，请重试");
            }
          })
          .catch(function () {
            if (ctrl.setBusy) ctrl.setBusy(false);
            ctrl.setError("保存失败，请重试");
          });
      },
    });
    wireTagField(ctrl.form, editing ? item.tags || [] : []);
  }

  function soulFields(item) {
    var v = item || { agent_name: "", content: "" };
    return (
      "<label>Agent<input name=\"agent\" maxlength=\"80\" autocomplete=\"off\" value=\"" + C.escapeHtml(v.agent_name) + "\" /></label>" +
      "<label>内容<textarea name=\"content\" rows=\"12\" placeholder=\"这个 Agent 的人格与行为定义全文\">" + C.escapeHtml(v.content) + "</textarea></label>"
    );
  }

  function loadSouls() {
    return soulApi("GET", "/api/soul")
      .then(function (res) {
        if (res.status === 200 && res.data.souls) {
          SOULS = res.data.souls;
          soulsLoaded = true;
          render();
        }
      })
      .catch(function () {
        // 加载失败时保持未加载状态，下一次成功写入后会重新拉取
      });
  }

  function openSoulDialog(item) {
    if (item && item.content === undefined) {
      // 列表只带摘要，编辑前先取回全文再打开弹窗
      soulApi("GET", "/api/soul/" + encodeURIComponent(item.id)).then(function (res) {
        if (res.status === 200 && res.data.soul) openSoulDialog(res.data.soul);
      });
      return;
    }
    var editing = !!item;
    C.openFormDialog({
      title: editing ? "编辑 Soul" : "添加 Soul",
      size: "md",
      bodyHtml: soulFields(item),
      submitLabel: editing ? "保存" : "添加",
      onSubmit: function (ctrl) {
        var agent = C.val(ctrl, "agent");
        if (!agent) { ctrl.setError("请填写 Agent"); return; }
        var contentEl = ctrl.form.querySelector("[name=\"content\"]");
        var content = contentEl ? contentEl.value : "";
        ctrl.setBusy(true);
        var request = editing
          ? soulApi("PATCH", "/api/soul/" + encodeURIComponent(item.id), { agent_name: agent, content: content })
          : soulApi("POST", "/api/soul", { agent_name: agent, content: content });
        request
          .then(function (res) {
            ctrl.setBusy(false);
            if ((res.status === 200 || res.status === 201) && res.data.soul) {
              ctrl.close();
              loadSouls();
            } else {
              ctrl.setError(C.explain(res.data.error, "保存失败，请稍后重试"));
            }
          })
          .catch(function () {
            ctrl.setBusy(false);
            ctrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function patchMemory(item, payload, okText) {
    return C.api("PATCH", "/api/memory/" + encodeURIComponent(item.id), payload).then(function (result) {
      if (result.data && result.data.ok) {
        if (okText) setMemNotice(okText, "ok");
        refreshMemories();
        return true;
      }
      setMemNotice((result.data && result.data.error) || "保存失败，请重试", "danger");
      render();
      return false;
    });
  }

  function toggleMemPin(item) {
    patchMemory(item, { pinned: !item.pinned }, item.pinned ? "已取消置顶" : "已置顶");
  }

  function saveMemWeight(item, srcEl) {
    var dlg = srcEl && srcEl.closest ? srcEl.closest("[data-manage-dialog]") : null;
    var wEl = dlg ? dlg.querySelector("[name=\"mem-weight\"]") : null;
    var weight = wEl ? Number(wEl.value) : item.weight || 0;
    if (!isFinite(weight) || weight < 0 || weight > 100) {
      setMemNotice("权重需在 0 到 100 之间", "danger");
      C.closeCurrentOverlay();
      render();
      return;
    }
    var payload = {
      weight: Math.floor(weight),
    };
    patchMemory(item, payload, "权重已保存").then(function () {
      C.closeCurrentOverlay();
    });
  }

  function tagMemory(item, srcEl) {
    if (srcEl) srcEl.disabled = true;
    C.api("POST", "/api/memory/" + encodeURIComponent(item.id) + "/tag")
      .then(function (result) {
        C.closeCurrentOverlay();
        if (result.data && result.data.ok) {
          var tags = (result.data.memory && result.data.memory.tags) || [];
          setMemNotice(tags.length ? "已打上标签：" + tags.join("、") : "已完成打标", "ok");
          refreshMemories();
        } else {
          setMemNotice((result.data && result.data.error) || "打标签失败，请重试", "danger");
          render();
        }
      })
      .catch(function () {
        C.closeCurrentOverlay();
        setMemNotice("打标签失败，请重试", "danger");
        render();
      });
  }

  function tagAllMemories(srcEl) {
    if (srcEl) srcEl.disabled = true;
    C.api("POST", "/api/memory/tag-untagged", {})
      .then(function (result) {
        if (result.data && result.data.ok) {
          if (result.data.scanned === 0) setMemNotice("没有待打标的记忆", "ok");
          else setMemNotice("补标完成：成功 " + result.data.tagged + " 条，失败 " + result.data.failed + " 条", result.data.failed ? "danger" : "ok");
          refreshMemories();
        } else {
          setMemNotice((result.data && result.data.error) || "补标失败，请重试", "danger");
          render();
        }
      })
      .catch(function () {
        setMemNotice("补标失败，请重试", "danger");
        render();
      });
  }

  function mergeMemoryTags(srcEl) {
    if (srcEl) srcEl.disabled = true;
    var anchor = srcEl && srcEl.closest ? srcEl.closest(".page-head-actions") : null;
    var overCap = allMemTags().length > MAX_MEMORY_TAGS;
    C.askConfirm({
      anchor: anchor || srcEl,
      title: "合并近义标签",
      text: overCap
        ? "当前标签已超过 " + MAX_MEMORY_TAGS + " 个上限，AI 会把全库收敛成不超过 " + MAX_MEMORY_TAGS + " 个大分类，所有记忆的标签都会被改写；完整映射会记入系统日志"
        : "AI 会把意思相近的标签合并成一个，所有记忆的标签都会被改写；完整映射会记入系统日志",
      confirmLabel: "合并标签",
    }).then(function (yes) {
      if (srcEl) srcEl.disabled = false;
      if (!yes) return;
      C.api("POST", "/api/memory/tags/merge", {})
        .then(function (result) {
          if (result.data && result.data.ok) {
            var merged = Object.keys(result.data.mapping || {}).length;
            var updated = result.data.updated || 0;
            setMemNotice(
              merged ? "已合并 " + merged + " 个标签，更新 " + updated + " 条记忆" : "没有需要合并的标签",
              "ok"
            );
            refreshMemories();
          } else {
            setMemNotice((result.data && result.data.error) || "合并失败，请重试", "danger");
            render();
          }
        })
        .catch(function () {
          setMemNotice("合并失败，请重试", "danger");
          render();
        });
    });
  }

  function removeMemory(item, srcEl) {
    var dlg = srcEl && srcEl.closest ? srcEl.closest("[data-manage-dialog]") : null;
    
      C.api("DELETE", "/api/memory/" + encodeURIComponent(item.id)).then(function (result) {
        if (result.data && result.data.ok) { C.closeCurrentOverlay(); loadMemories(); }
      });
    
  }

  // 打开过的版本列表先留着，再次打开用它立刻渲染，请求回来再换
  var soulHistoryCache = {};

  function versionPath(id, version) {
    return "/api/soul/" + encodeURIComponent(id) + "/versions/" + encodeURIComponent(String(version));
  }

  function versionTitle(v) {
    var label = v && typeof v.label === "string" ? v.label.trim() : "";
    return label || "v" + v.version;
  }

  function versionSourceLabel(source) {
    if (source === "mcp") return "Agent 写入";
    if (source === "rollback") return "回滚生成";
    if (source === "panel") return "面板编辑";
    return "";
  }

  function versionExcerpt(content) {
    var text = String(content || "");
    return text.length > 120 ? text.slice(0, 120) + "…" : text;
  }

  // 老接口回包没有 status 时按已生效处理
  function versionStatusOf(v) {
    return v && typeof v.status === "string" && v.status ? v.status : "active";
  }

  function versionStatusHtml(v) {
    var status = versionStatusOf(v);
    if (status === "pending") return C.badge("待批准", "warn");
    if (status === "rejected") return C.badge("已拒绝", "danger");
    return "";
  }

  function rememberHistory(state) {
    soulHistoryCache[state.item.id] = {
      versions: (state.versions || []).map(function (v) { return Object.assign({}, v); }),
      currentVersion: state.currentVersion,
    };
  }

  function historyStatusHtml(state) {
    return (
      '<p class="manage-status' +
      (state.status.error ? " is-error" : "") +
      '" data-ver-status role="status">' +
      C.escapeHtml(state.status.text || "") +
      "</p>"
    );
  }

  function setHistoryStatus(ctrl, state, text, isError) {
    state.status = { text: text || "", error: !!isError };
    if (!ctrl.dialog.open) return;
    var el = ctrl.bodyEl.querySelector("[data-ver-status]");
    if (!el) {
      paintHistory(ctrl, state);
      return;
    }
    el.textContent = state.status.text;
    el.classList.toggle("is-error", state.status.error);
  }

  function versionActions(v, ctx) {
    if (ctx.seed) return "";
    var version = String(v.version);
    var current = v.version === ctx.currentVersion;
    var only = ctx.total <= 1;
    var live = versionStatusOf(v) === "active";
    var html = "";
    if (ctx.renaming === v.version) {
      html +=
        '<div class="ver-rename">' +
        '<label>显示名称<input data-ver-label="' +
        version +
        '" maxlength="80" autocomplete="off" value="' +
        C.escapeHtml(v.label || "") +
        '" placeholder="留空则恢复默认名称" /></label>' +
        '<div class="manage-actions">' +
        '<button type="button" data-ver-act="rename-save" data-version="' +
        version +
        '">保存</button>' +
        '<button type="button" class="secondary" data-ver-act="rename-cancel" data-version="' +
        version +
        '">取消</button>' +
        "</div></div>";
    }
    var buttons = "";
    if (versionStatusOf(v) === "pending") {
      buttons += '<button type="button" class="secondary" data-ver-act="approve" data-version="' + version + '">批准</button>';
      buttons += '<button type="button" class="secondary" data-ver-act="reject" data-version="' + version + '">拒绝</button>';
    }
    if (ctx.renaming !== v.version) {
      buttons += '<button type="button" class="secondary" data-ver-act="rename" data-version="' + version + '">改名</button>';
    }
    buttons += '<button type="button" class="secondary" data-ver-act="edit" data-version="' + version + '">编辑</button>';
    buttons +=
      '<button type="button" class="secondary" data-ver-act="up" data-version="' +
      version +
      '"' +
      (ctx.index === 0 ? " disabled" : "") +
      ">上移</button>";
    buttons +=
      '<button type="button" class="secondary" data-ver-act="down" data-version="' +
      version +
      '"' +
      (ctx.index === ctx.total - 1 ? " disabled" : "") +
      ">下移</button>";
    if (!current && live) {
      buttons += '<button type="button" class="secondary" data-ver-act="rollback" data-version="' + version + '">回滚到此版</button>';
    }
    if (current || only) {
      buttons += '<button type="button" class="danger" data-ver-act="delete" data-version="' + version + '">删除</button>';
    } else {
      buttons +=
        '<button type="button" class="danger" data-confirm-delete data-delete-label="删除版本" data-delete-effect="删除后无法回滚到这个版本" data-ver-act="delete" data-version="' +
        version +
        '">删除</button>';
    }
    return html + buttons;
  }

  function historyVersionRow(v, ctx) {
    var source = versionSourceLabel(v.source);
    var named = !!(v.label && String(v.label).trim());
    var facts = [];
    if (named) facts.push(["版本", "v" + v.version]);
    if (source) facts.push(["来源", source]);
    facts.push(["时间", C.escapeHtml(C.formatMinute(v.created_at) || "—")]);
    var current = v.version === ctx.currentVersion;
    return C.record({
      className: "soul-version",
      title: versionTitle(v),
      pill: current ? "当前版本" : "",
      statusHtml: versionStatusHtml(v),
      lede: versionExcerpt(v.content),
      facts: facts,
      actions: versionActions(v, ctx),
    });
  }

  function seedVersion(state) {
    return {
      version: state.item.version,
      content: state.item.content || "",
      source: "",
      created_at: state.item.updated_at || state.item.created_at || 0,
      label: null,
    };
  }

  function historyBody(state) {
    var status = historyStatusHtml(state);
    if (!state.versions) {
      var seed = historyVersionRow(seedVersion(state), {
        currentVersion: state.currentVersion,
        index: 0,
        total: 1,
        seed: true,
        renaming: null,
      });
      var pending = state.pending ? '<p class="subtle">其余历史版本读取中</p>' : "";
      return status + C.list(seed) + pending;
    }
    if (!state.versions.length) return status + C.emptyState("没有历史版本", "");
    var rows = state.versions
      .map(function (v, index) {
        return historyVersionRow(v, {
          currentVersion: state.currentVersion,
          index: index,
          total: state.versions.length,
          seed: false,
          renaming: state.renaming,
        });
      })
      .join("");
    return status + C.list(rows);
  }

  function paintHistory(ctrl, state) {
    if (!ctrl.dialog.open) return;
    ctrl.setBody(historyBody(state));
    if (state.renaming == null) return;
    var input = ctrl.bodyEl.querySelector("[data-ver-label]");
    if (!input) return;
    input.focus();
    var len = input.value.length;
    if (input.setSelectionRange) input.setSelectionRange(len, len);
  }

  function fetchHistory(ctrl, state) {
    var seq = ++state.seq;
    return soulApi("GET", "/api/soul/" + encodeURIComponent(state.item.id) + "/versions")
      .then(function (res) {
        if (!ctrl.dialog.open || seq !== state.seq) return false;
        if (res.status === 200 && res.data && Array.isArray(res.data.versions)) {
          state.versions = res.data.versions;
          state.pending = false;
          if (typeof res.data.current_version === "number") state.currentVersion = res.data.current_version;
          rememberHistory(state);
          if (state.renaming == null) paintHistory(ctrl, state);
          return true;
        }
        state.pending = false;
        state.status = { text: C.explain(res.data && res.data.error, "历史版本读取失败"), error: true };
        if (state.renaming == null) paintHistory(ctrl, state);
        else setHistoryStatus(ctrl, state, state.status.text, true);
        return false;
      })
      .catch(function () {
        if (!ctrl.dialog.open || seq !== state.seq) return false;
        state.pending = false;
        state.status = { text: "历史版本读取失败", error: true };
        if (state.renaming == null) paintHistory(ctrl, state);
        else setHistoryStatus(ctrl, state, state.status.text, true);
        return false;
      });
  }

  function applyVersionList(ctrl, state, data) {
    if (!data || !Array.isArray(data.versions)) return false;
    state.versions = data.versions;
    state.pending = false;
    if (typeof data.current_version === "number") state.currentVersion = data.current_version;
    rememberHistory(state);
    if (state.renaming == null) paintHistory(ctrl, state);
    return true;
  }

  function saveVersionLabel(ctrl, state, version) {
    if (state.busy) return;
    var input = ctrl.bodyEl.querySelector('[data-ver-label="' + version + '"]');
    var label = input ? input.value : "";
    state.busy = true;
    if (input) input.disabled = true;
    soulApi("PATCH", versionPath(state.item.id, version), { label: label })
      .then(function (res) {
        state.busy = false;
        if (!ctrl.dialog.open) return;
        if (res.status === 200 && res.data && res.data.ok) {
          state.renaming = null;
          state.status = { text: "已改名", error: false };
          fetchHistory(ctrl, state);
        } else {
          if (input && input.isConnected) input.disabled = false;
          setHistoryStatus(ctrl, state, C.explain(res.data && res.data.error, "改名失败，请重试"), true);
        }
      })
      .catch(function () {
        state.busy = false;
        if (input && input.isConnected) input.disabled = false;
        setHistoryStatus(ctrl, state, "网络异常，请重试", true);
      });
  }

  function openVersionEditor(ctrl, state, version) {
    var found = null;
    (state.versions || []).forEach(function (v) {
      if (v.version === version) found = v;
    });
    if (!found) return;
    var wasCurrent = version === state.currentVersion;
    C.openFormDialog({
      title: "编辑 " + versionTitle(found),
      size: "md",
      bodyHtml:
        '<label>内容<textarea name="content" rows="12">' + C.escapeHtml(found.content || "") + "</textarea></label>",
      submitLabel: "保存",
      onSubmit: function (formCtrl) {
        var el = formCtrl.form.querySelector('[name="content"]');
        var content = el ? el.value : "";
        formCtrl.setBusy(true);
        soulApi("PATCH", versionPath(state.item.id, version), { content: content })
          .then(function (res) {
            formCtrl.setBusy(false);
            if (res.status === 200 && res.data && res.data.ok) {
              formCtrl.close();
              state.status = { text: "已保存", error: false };
              if (wasCurrent) loadSouls();
              fetchHistory(ctrl, state);
            } else {
              formCtrl.setError(C.explain(res.data && res.data.error, "保存失败，请重试"));
            }
          })
          .catch(function () {
            formCtrl.setBusy(false);
            formCtrl.setError("网络异常，请重试");
          });
      },
    });
  }

  function moveVersion(ctrl, state, version, direction) {
    if (state.busy) return;
    state.busy = true;
    soulApi("POST", versionPath(state.item.id, version) + "/move", { direction: direction })
      .then(function (res) {
        state.busy = false;
        if (!ctrl.dialog.open) return;
        if (res.status === 200 && res.data && res.data.ok) {
          state.status = { text: "", error: false };
          if (applyVersionList(ctrl, state, res.data)) return;
        }
        setHistoryStatus(ctrl, state, C.explain(res.data && res.data.error, "排序失败，请重试"), true);
      })
      .catch(function () {
        state.busy = false;
        setHistoryStatus(ctrl, state, "网络异常，请重试", true);
      });
  }

  function rollbackVersion(ctrl, state, version) {
    if (state.busy) return;
    state.busy = true;
    soulApi("POST", "/api/soul/" + encodeURIComponent(state.item.id) + "/rollback", { version: version })
      .then(function (res) {
        state.busy = false;
        if (res.status === 200 && res.data && res.data.soul) {
          state.currentVersion = res.data.soul.version;
          state.item = Object.assign({}, state.item, {
            version: res.data.soul.version,
            content: res.data.soul.content,
            updated_at: res.data.soul.updated_at,
          });
          state.renaming = null;
          state.status = { text: "已回滚，新版本已生成", error: false };
          loadSouls();
          if (ctrl.dialog.open) fetchHistory(ctrl, state);
          return;
        }
        setHistoryStatus(ctrl, state, C.explain(res.data && res.data.error, "回滚失败，请重试"), true);
      })
      .catch(function () {
        state.busy = false;
        setHistoryStatus(ctrl, state, "网络异常，请重试", true);
      });
  }

  function approveVersion(ctrl, state, version) {
    if (state.busy) return;
    state.busy = true;
    soulApi("POST", versionPath(state.item.id, version) + "/approve")
      .then(function (res) {
        state.busy = false;
        if (!ctrl.dialog.open) return;
        if (res.status === 200 && res.data && res.data.soul) {
          state.currentVersion = res.data.soul.version;
          state.item = Object.assign({}, state.item, {
            version: res.data.soul.version,
            content: res.data.soul.content,
            updated_at: res.data.soul.updated_at,
          });
          state.renaming = null;
          state.status = { text: "已批准，当前版本是 v" + res.data.soul.version, error: false };
          C.toast("已批准 v" + version);
          loadSouls();
          fetchHistory(ctrl, state);
          return;
        }
        setHistoryStatus(ctrl, state, C.explain(res.data && res.data.error, "批准失败，请重试"), true);
      })
      .catch(function () {
        state.busy = false;
        setHistoryStatus(ctrl, state, "网络异常，请重试", true);
      });
  }

  function rejectVersion(ctrl, state, version) {
    if (state.busy) return;
    state.busy = true;
    soulApi("POST", versionPath(state.item.id, version) + "/reject")
      .then(function (res) {
        state.busy = false;
        if (!ctrl.dialog.open) return;
        if (res.status === 200 && res.data && res.data.ok) {
          state.status = { text: "已拒绝 v" + version, error: false };
          C.toast("已拒绝 v" + version);
          fetchHistory(ctrl, state);
          return;
        }
        setHistoryStatus(ctrl, state, C.explain(res.data && res.data.error, "拒绝失败，请重试"), true);
      })
      .catch(function () {
        state.busy = false;
        setHistoryStatus(ctrl, state, "网络异常，请重试", true);
      });
  }

  function deleteVersion(ctrl, state, version) {
    if (state.busy) return;
    if (state.versions && state.versions.length <= 1) {
      setHistoryStatus(ctrl, state, "至少保留一个版本", true);
      return;
    }
    if (version === state.currentVersion) {
      setHistoryStatus(ctrl, state, "当前生效版本不能删除，请先回滚到其他版本再删", true);
      return;
    }
    state.busy = true;
    soulApi("DELETE", versionPath(state.item.id, version))
      .then(function (res) {
        state.busy = false;
        if (!ctrl.dialog.open) return;
        if (res.status === 200 && res.data && res.data.ok) {
          if (state.renaming === version) state.renaming = null;
          state.status = { text: "已删除", error: false };
          fetchHistory(ctrl, state);
          return;
        }
        setHistoryStatus(ctrl, state, C.explain(res.data && res.data.error, "删除失败，请重试"), true);
      })
      .catch(function () {
        state.busy = false;
        setHistoryStatus(ctrl, state, "网络异常，请重试", true);
      });
  }

  function onHistoryClick(event, ctrl, state) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var btn = target.closest("[data-ver-act]");
    if (!btn || btn.disabled) return;
    var act = btn.getAttribute("data-ver-act");
    var version = Number(btn.getAttribute("data-version"));
    if (!version) return;
    if (act === "rename") {
      state.renaming = version;
      state.status = { text: "", error: false };
      paintHistory(ctrl, state);
      return;
    }
    if (act === "rename-cancel") {
      state.renaming = null;
      paintHistory(ctrl, state);
      return;
    }
    if (act === "rename-save") {
      saveVersionLabel(ctrl, state, version);
      return;
    }
    if (state.busy) return;
    if (act === "edit") openVersionEditor(ctrl, state, version);
    else if (act === "up") moveVersion(ctrl, state, version, "up");
    else if (act === "down") moveVersion(ctrl, state, version, "down");
    else if (act === "rollback") rollbackVersion(ctrl, state, version);
    else if (act === "delete") deleteVersion(ctrl, state, version);
    else if (act === "approve") approveVersion(ctrl, state, version);
    else if (act === "reject") rejectVersion(ctrl, state, version);
  }

  function openSoulHistory(item) {
    var cached = soulHistoryCache[item.id];
    var state = {
      item: item,
      versions: cached && Array.isArray(cached.versions) ? cached.versions.map(function (v) { return Object.assign({}, v); }) : null,
      currentVersion: cached && typeof cached.currentVersion === "number" ? cached.currentVersion : item.version,
      renaming: null,
      busy: false,
      pending: !(cached && Array.isArray(cached.versions)),
      seq: 0,
      status: { text: "", error: false },
    };
    var ctrl = C.openManageDialog({
      title: item.agent_name + " 的历史版本",
      size: "md",
      bodyHtml: historyBody(state),
    });
    ctrl.dialog.addEventListener("click", function (event) {
      onHistoryClick(event, ctrl, state);
    });
    ctrl.dialog.addEventListener("keydown", function (event) {
      if (event.key !== "Enter") return;
      var node = event.target;
      if (!(node instanceof Element) || !node.matches("[data-ver-label]")) return;
      event.preventDefault();
      saveVersionLabel(ctrl, state, Number(node.getAttribute("data-ver-label")));
    });
    fetchHistory(ctrl, state);
  }

  function deleteSoul(item) {
    
      soulApi("DELETE", "/api/soul/" + encodeURIComponent(item.id)).then(function (res) {
        if (res.status === 200) { C.closeCurrentOverlay(); loadSouls(); }
      });
    
  }

  function decideProposal(id, action, srcEl) {
    if (srcEl) srcEl.disabled = true;
    C.api("POST", "/api/memory/proposals/" + encodeURIComponent(id) + "/" + action)
      .then(function (result) {
        if (result.data && result.data.ok) {
          setMemNotice(action === "approve" ? "已批准提案，改动已保存" : "已拒绝提案", "ok");
          loadProposals();
          if (action === "approve") refreshMemories();
        } else {
          setMemNotice((result.data && result.data.error) || (action === "approve" ? "批准失败，提案未改变，请重试" : "拒绝失败，提案未改变，请重试"), "danger");
          render();
        }
      })
      .catch(function () {
        setMemNotice((action === "approve" ? "批准" : "拒绝") + "失败：网络异常，提案未改变", "danger");
        render();
      });
  }

  window.addEventListener("popstate", function () {
    if (!ownerPage.isConnected || !location.pathname.startsWith("/memory-soul")) return;
    var next = location.pathname === "/memory-soul/soul" ? "soul" : "memory";
    if (activeTab === next) return;
    activeTab = next;
    render();
  });

  var page = ownerPage;
  page.addEventListener("click", handleClick);

  function handleClick(event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var tab = target.closest(".page-tab");
    if (tab) {
      activeTab = tab.getAttribute("data-tab");
      history.pushState(null, "", activeTab === "soul" ? "/memory-soul/soul" : "/memory-soul");
      render();
      return;
    }
    var add = target.closest("[data-add]");
    if (add) {
      if (add.getAttribute("data-add") === "memory") openIngestDialog();
      else openSoulDialog(null);
      return;
    }
    var memPin = target.closest("[data-mem-pin]");
    if (memPin) {
      var pinId = memPin.getAttribute("data-mem-pin");
      var pinItem = null;
      MEMORIES.forEach(function (entry) { if (entry.id === pinId) pinItem = entry; });
      if (pinItem) toggleMemPin(pinItem);
      return;
    }
    var tagChip = target.closest("[data-mem-tag]");
    if (tagChip) {
      var tagValue = tagChip.getAttribute("data-mem-tag") || "";
      memTagFilter = memTagFilter === tagValue ? "" : tagValue;
      render();
      return;
    }
    var memAct = target.closest("[data-mem-act]");
    if (memAct) {
      if (memAct.getAttribute("data-mem-act") === "tag-all") tagAllMemories(memAct);
      else if (memAct.getAttribute("data-mem-act") === "merge-tags") mergeMemoryTags(memAct);
      return;
    }
    var propAct = target.closest("[data-prop-act]");
    if (propAct) {
      decideProposal(propAct.getAttribute("data-prop-id") || "", propAct.getAttribute("data-prop-act") || "", propAct);
      return;
    }
    var zone = target.closest("[data-manage]");
    if (zone && !target.closest("button, a, input, select, textarea, .copy-text, [data-copy], .cm-dot, .perm-badge")) {
      openManage(zone.getAttribute("data-manage"));
      return;
    }
    var cardAct = target.closest("[data-card-act]");
    if (cardAct) {
      var akind = cardAct.getAttribute("data-kind");
      var aid = cardAct.getAttribute("data-id");
      var apool = akind === "memory" ? MEMORIES : SOULS;
      var afound = null;
      apool.forEach(function (entry) { if (entry.id === aid) afound = entry; });
      if (afound) {
        var act = cardAct.getAttribute("data-card-act");
        if (act === "edit") { if (akind === "memory") openMemoryDialog(afound); else openSoulDialog(afound); }
        else if (act === "history") openSoulHistory(afound);
        else if (act === "delete") { if (akind === "memory") removeMemory(afound, cardAct); else deleteSoul(afound); }
        else if (akind === "memory" && act === "pin") { C.closeCurrentOverlay(); toggleMemPin(afound); }
        else if (akind === "memory" && act === "weight") saveMemWeight(afound, cardAct);
        else if (akind === "memory" && act === "ai-tag") tagMemory(afound, cardAct);
      }
    }
  }
  render();
  watchRepoGate();
  C.api("GET", "/api/repo-storage/status").then(function (result) {
    if (!result.data || !result.data.status) return;
    repoGateStatus = result.data.status; repoGateKnown = true; render(); applyRepoGate();
  }).catch(function () {});
  loadMemories();
  loadProposals();
  loadSouls();
})();
