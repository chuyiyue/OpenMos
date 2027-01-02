(function () {
  const C = window.HiveCommon;
  const esc = C.escapeHtml;
  const page = document.getElementById("page");
  const url = "/api/shared-info";
  const icon = name => '<svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-' + name + '"/></svg>';
  // 全站列表页形态：搜索进上方条胶囊（page-head-search 由 shell 提升），
  // 筛选与添加进 page-head-actions（shell 提升到标题行右），正文直接落卡片网格。
  C.mount(page, `
    <div class="page-head">
      <div class="page-tabs" role="tablist" aria-label="共享信息库">
        <button type="button" class="page-tab" role="tab" data-shared-tab="info" aria-selected="true" aria-label="共享信息" title="共享信息" data-tab-decorated="1">${icon("shared-info")}<span class="page-tab-label">共享信息</span></button>
        <button type="button" class="page-tab" role="tab" data-shared-tab="docs" aria-selected="false" aria-label="共享文档" title="共享文档" data-tab-decorated="1">${icon("doc")}<span class="page-tab-label">共享文档</span></button>
      </div>
      ${C.pageSearch({ label: "搜索标题、正文或标签", placeholder: "搜索标题、正文或标签", dataAttr: "data-info-search" })}
      <div class="page-head-actions" data-info-actions>
        <span class="info-filter">${icon("folder")}<select aria-label="分类"></select></span>
        <span class="info-filter">${icon("tag")}<select aria-label="标签"></select></span>
        <button type="button" class="add-button" data-new aria-label="添加共享信息" title="添加共享信息">${icon("plus")}添加</button>
      </div>
      <div class="page-head-actions" data-docs-actions hidden>
        <button type="button" class="secondary" data-docs-refresh>${icon("refresh")}刷新</button>
        <a class="secondary doc-vault-link" href="/vault">${icon("key")}InkStone 密钥</a>
      </div>
    </div>
    <section data-info-panel>
      <div class="info-list" aria-live="polite">${C.emptyState("正在读取")}</div>
    </section>
    <section data-docs-panel hidden>
      <div class="info-list doc-list" aria-live="polite">${C.emptyState("正在读取")}</div>
    </section>`);
  const search = page.querySelector("[data-info-search]");
  // shell 会把页签/操作区提升到顶栏（移出 #page），切换时必须用挂载时
  // 捕获的节点引用，不能再按 page 子树查找，否则查不到操作区、切换中断。
  const infoPanel = page.querySelector("[data-info-panel]");
  const docsPanel = page.querySelector("[data-docs-panel]");
  const infoActions = page.querySelector("[data-info-actions]");
  const docsActions = page.querySelector("[data-docs-actions]");
  const [category, tag] = page.querySelectorAll("select");
  const list = page.querySelector("[data-info-panel] .info-list");
  const docList = page.querySelector(".doc-list");
  let items = [];
  let activeTab = location.pathname.endsWith("/shared-info/docs") ? "docs" : "info";

  function options(select, label, values) {
    const current = select.value;
    select.replaceChildren(new Option(label, ""));
    for (const value of new Set(values.filter(Boolean))) select.add(new Option(value, value));
    if (values.includes(current)) select.value = current;
    select.dispatchEvent(new Event("change"));
  }

  function card(row) {
    const tags = row.tags.map(value =>
      `<span class="badge info-tag">${icon("tag")}${esc(value)}</span>`).join("");
    return C.record({
      id: row.id,
      className: "info-item",
      icon: "shared-info",
      title: row.title,
      pillHtml: row.category ? `${icon("folder")}${esc(row.category)}` : "",
      corner: `<button type="button" class="pin-btn${row.pinned ? " is-pinned" : ""}" data-op="pin" aria-pressed="${row.pinned ? "true" : "false"}" title="${row.pinned ? "取消置顶" : "置顶"}" aria-label="${row.pinned ? "取消置顶" : "置顶"}">${icon(row.pinned ? "pin-filled" : "pin")}</button>`,
      extra: `<p class="info-body">${esc(row.body)}</p>
        <div class="info-meta">
          ${tags}
          <span class="info-meta-item">${icon("user")}${esc(row.updated_by)}</span>
          <span class="info-meta-item">${icon("clock")}${C.formatMinute(row.updated_at)}</span>
        </div>`,
      actions: `<button type="button" class="secondary" data-op="edit">${icon("edit")}编辑</button>
        <button type="button" class="secondary" data-op="delete">${icon("trash")}删除</button>`,
      manage: "shared-info:" + row.id,
    });
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const rows = items.filter(row =>
      (!category.value || category.value === row.category) &&
      (!tag.value || row.tags.includes(tag.value)) &&
      [row.title, row.body, ...row.tags].some(value => value.toLowerCase().includes(query)));
    list.innerHTML = rows.length
      ? C.cardList(rows.map(card).join(""))
      : C.emptyState(
          items.length ? "没有匹配的条目" : "暂无共享信息",
          "",
          items.length ? "" : '<button type="button" class="add-button" data-new aria-label="添加共享信息" title="添加共享信息">' + icon("plus") + '添加</button>');
  }

  async function api(method, path, body) {
    const result = await C.api(method, path, body);
    if (!result.data?.ok) {
      const error = new Error(result.data?.error || "请求失败");
      error.code = result.data?.code || "";
      throw error;
    }
    return result.data;
  }

  async function load() {
    try {
      items = (await api("GET", url)).items;
      options(category, "全部分类", items.map(row => row.category));
      options(tag, "全部标签", items.flatMap(row => row.tags));
      render();
    } catch (error) {
      list.innerHTML = C.emptyState(error.message);
    }
  }

  function field(symbol, label, control) {
    return `<label><span class="info-field-label">${icon(symbol)}${label}</span>${control}</label>`;
  }

  function edit(row) {
    C.openFormDialog({
      title: row ? "编辑共享信息" : "添加共享信息",
      size: "md",
      bodyHtml: [
        field("edit", "标题", `<input name="title" required maxlength="160" value="${esc(row?.title)}">`),
        field("shared-info", "正文", `<textarea name="body" required rows="6" maxlength="32000">${esc(row?.body)}</textarea>`),
        field("folder", "分类", `<input name="category" maxlength="60" value="${esc(row?.category)}">`),
        field("tag", "标签", `<input name="tags" placeholder="用逗号分隔" value="${esc(row?.tags.join("，"))}">`),
        `<label class="info-pin-field"><span class="info-field-label">${icon("pin")}置顶</span><input type="checkbox" name="pinned" ${row?.pinned ? "checked" : ""}></label>`,
      ].join(""),
      submitLabel: "保存",
      async onSubmit(ctrl) {
        const data = Object.fromEntries(new FormData(ctrl.form));
        data.pinned = !!data.pinned;
        data.tags = data.tags.split(/[,，]/).map(s => s.trim().replace(/^#+/, "")).filter(Boolean);
        ctrl.setBusy(true);
        try {
          await api(row ? "PATCH" : "POST", row ? url + "/" + row.id : url, data);
          ctrl.close();
          search.value = category.value = tag.value = "";
          await load();
        } catch (error) {
          ctrl.setBusy(false);
          ctrl.setError(error.message);
        }
      },
    });
  }

  category.onchange = tag.onchange = render;
  let docTimer = 0;
  search.oninput = () => {
    if (activeTab !== "docs") return render();
    clearTimeout(docTimer);
    docTimer = setTimeout(() => loadDocs(true), 350);
  };

  // ---- 共享文档（InkStone 只读聚合） ----
  let docs = [];
  let docCursor = null;
  let docsLoaded = false;
  let docSeq = 0;

  function docCard(row) {
    const tags = (row.tags || []).map(value =>
      `<span class="badge info-tag">${icon("tag")}${esc(value)}</span>`).join("");
    return C.record({
      id: "doc-" + row.id,
      className: "info-item doc-item",
      icon: "doc",
      title: row.title,
      pillHtml: row.starred ? `${icon("star")}星标` : "",
      extra: `${row.excerpt ? `<p class="info-body doc-excerpt">${esc(row.excerpt)}</p>` : ""}
        <div class="info-meta">
          ${tags}
          ${row.updated_at ? `<span class="info-meta-item">${icon("clock")}${C.formatMinute(row.updated_at)}</span>` : ""}
        </div>`,
      actions: `<button type="button" class="secondary" data-doc-open="${esc(row.id)}">${icon("eye")}阅读</button>`,
      manage: "shared-doc:" + row.id,
    });
  }

  function renderDocs() {
    docList.innerHTML = docs.length
      ? C.cardList(docs.map(docCard).join("")) +
        (docCursor ? `<div class="doc-more"><button type="button" class="secondary" data-docs-more>${icon("chevron-left")}加载更多</button></div>` : "")
      : C.emptyState(search.value.trim() ? "没有匹配的文档" : "暂无文档");
  }

  async function loadDocs(reset) {
    const seq = ++docSeq;
    if (reset) { docs = []; docCursor = null; }
    if (!docs.length) docList.innerHTML = C.emptyState("正在读取");
    const query = search.value.trim();
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    else if (docCursor) params.set("cursor", docCursor);
    try {
      const data = await api("GET", "/api/shared-docs" + (params.size ? "?" + params : ""));
      if (seq !== docSeq) return;
      docs = reset || query ? data.items : docs.concat(data.items);
      docCursor = data.next_cursor || null;
      docsLoaded = true;
      renderDocs();
    } catch (error) {
      if (seq !== docSeq) return;
      docsLoaded = true;
      docList.innerHTML = C.emptyState(
        error.message,
        "",
        error.code === "unconfigured"
          ? `<a class="add-button doc-vault-link" href="/vault">${icon("key")}配置密钥</a>`
          : `<button type="button" class="secondary" data-docs-refresh>${icon("refresh")}重试</button>`);
    }
  }

  async function openDoc(id) {
    const ctrl = C.openFormDialog({
      title: (docs.find(row => row.id === id) || {}).title || "共享文档",
      size: "lg",
      bodyHtml: C.emptyState("正在读取"),
      cancelLabel: "关闭",
      submitLabel: "关闭",
      onSubmit(c) { c.close(); },
    });
    try {
      const data = await api("GET", "/api/shared-docs/" + encodeURIComponent(id));
      const host = document.createElement("div");
      host.className = "doc-reader";
      if (window.OpenMosPreview?.renderMarkdown) {
        window.OpenMosPreview.renderMarkdown(host, data.doc.body || "");
      } else {
        host.textContent = data.doc.body || "";
      }
      ctrl.showResult(
        (data.doc.url ? `<div class="doc-reader-bar"><a class="secondary doc-vault-link" href="${esc(data.doc.url)}" target="_blank" rel="noopener">${icon("link")}在 InkStone 打开</a></div>` : "") +
        `<div class="doc-reader-host"></div>`,
        "关闭");
      ctrl.dialog.querySelector(".doc-reader-host")?.append(host);
    } catch (error) {
      ctrl.showResult(C.emptyState(error.message), "关闭");
    }
  }

  function setTab(tab, push) {
    activeTab = tab;
    page.querySelectorAll("[data-shared-tab]").forEach(button =>
      button.setAttribute("aria-selected", button.dataset.sharedTab === tab ? "true" : "false"));
    infoPanel.hidden = tab !== "info";
    docsPanel.hidden = tab !== "docs";
    infoActions.hidden = tab !== "info";
    docsActions.hidden = tab !== "docs";
    search.placeholder = tab === "docs" ? "搜索文档" : "搜索标题、正文或标签";
    search.setAttribute("aria-label", search.placeholder);
    if (push) history.replaceState(null, "", tab === "docs" ? "/shared-info/docs" : "/shared-info");
    if (tab === "docs" && !docsLoaded) loadDocs(true);
    if (tab === "info") render();
  }
  page.addEventListener("click", event => {
    const tabButton = event.target.closest("[data-shared-tab]");
    if (tabButton) { search.value = ""; return setTab(tabButton.dataset.sharedTab, true); }
    if (event.target.closest("[data-docs-refresh]")) return loadDocs(true);
    if (event.target.closest("[data-docs-more]")) return loadDocs(false);
    const open = event.target.closest("[data-doc-open]");
    if (open) return openDoc(open.dataset.docOpen);
    const article = event.target.closest("article.doc-item");
    if (article) return openDoc(article.id.replace(/^doc-/, ""));
  });
  page.addEventListener("click", async event => {
    if (event.target.closest("[data-new]")) return edit();
    const article = event.target.closest("article.info-item");
    if (!article) return;
    const row = items.find(item => item.id === article.id);
    if (!row) return;
    const button = event.target.closest("[data-op]");
    if (!button) return edit(row);
    const op = button.dataset.op;
    if (op === "edit") return edit(row);
    if (op === "delete" && !await C.askConfirm({
      anchor: button, title: "删除共享信息", text: "删除「" + row.title + "」后不可恢复", confirmLabel: "删除", danger: true,
    })) return;
    button.disabled = true;
    try {
      await api(op === "pin" ? "PATCH" : "DELETE", url + "/" + row.id, op === "pin" ? { pinned: !row.pinned } : undefined);
      await load();
    } catch (error) {
      button.disabled = false;
      C.toast(error.message, "danger");
    }
  });
  page.addEventListener("keydown", event => {
    const zone = event.target.closest?.("[data-manage]");
    if (!zone || (event.key !== "Enter" && event.key !== " ")) return;
    if (zone.dataset.manage.startsWith("shared-doc:")) {
      event.preventDefault();
      return openDoc(zone.dataset.manage.slice("shared-doc:".length));
    }
    const row = items.find(item => "shared-info:" + item.id === zone.dataset.manage);
    if (row) { event.preventDefault(); edit(row); }
  });
  load();
  if (activeTab === "docs") setTab("docs", false);
})();
