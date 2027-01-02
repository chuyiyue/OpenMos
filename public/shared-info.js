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
      ${C.pageSearch({ label: "搜索标题、正文或标签", placeholder: "搜索标题、正文或标签", dataAttr: "data-info-search" })}
      <div class="page-head-actions">
        <span class="info-filter">${icon("folder")}<select aria-label="分类"></select></span>
        <span class="info-filter">${icon("tag")}<select aria-label="标签"></select></span>
        <button type="button" class="add-button" data-new>添加共享信息</button>
      </div>
    </div>
    <div class="info-list" aria-live="polite">${C.emptyState("正在读取")}</div>`);
  const search = page.querySelector("[data-info-search]");
  const [category, tag] = page.querySelectorAll("select");
  const list = page.querySelector(".info-list");
  let items = [];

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
          items.length ? "" : '<button type="button" class="add-button" data-new>添加共享信息</button>');
  }

  async function api(method, path, body) {
    const result = await C.api(method, path, body);
    if (!result.data?.ok) throw new Error(result.data?.error || "请求失败");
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

  search.oninput = category.onchange = tag.onchange = render;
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
    const row = items.find(item => "shared-info:" + item.id === zone.dataset.manage);
    if (row) { event.preventDefault(); edit(row); }
  });
  load();
})();
