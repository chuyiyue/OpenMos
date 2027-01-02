(function () {
  const C = window.HiveCommon;
  const esc = C.escapeHtml;
  const page = document.getElementById("page");
  const url = "/api/shared-info";
  const icon = name => '<svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-' + name + '"/></svg>';
  C.mount(page, `
    <div class="info-bar">
      <input type="search" aria-label="搜索共享信息" placeholder="搜索标题、正文或标签" maxlength="256">
      <button type="button" data-new>${icon("plus")}新增</button>
    </div>
    <div class="info-filters">
      <select aria-label="分类"></select>
      <select aria-label="标签"></select>
    </div>
    <div class="info-list" aria-live="polite">${C.emptyState("正在读取")}</div>`);
  const search = page.querySelector("input");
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

  function action(name, label, symbol) {
    return `<button class="ghost icon-btn" data-op="${name}" title="${label}" aria-label="${label}">${icon(symbol)}</button>`;
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const rows = items.filter(row =>
      (!category.value || category.value === row.category) &&
      (!tag.value || row.tags.includes(tag.value)) &&
      [row.title, row.body, ...row.tags].some(value => value.toLowerCase().includes(query)));
    list.innerHTML = rows.map(row => `
      <article class="card info-item" data-id="${esc(row.id)}">
        <header><h2>${esc(row.title)}</h2>
          ${action("pin", row.pinned ? "取消置顶" : "置顶", row.pinned ? "pin-filled" : "pin")}
          ${action("edit", "编辑", "edit")}${action("delete", "删除", "trash")}
        </header>
        <p>${esc(row.body)}</p>
        <footer>
          ${row.category ? C.badge(row.category, "ok") : ""}
          ${row.tags.map(value => C.badge(value)).join("")}
          <span class="subtle">${esc(row.updated_by)} · ${C.formatMinute(row.updated_at)}</span>
        </footer>
      </article>`).join("") || C.emptyState(items.length ? "没有匹配的条目" : "暂无共享信息");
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

  function edit(row) {
    C.openFormDialog({
      title: row ? "编辑共享信息" : "新增共享信息",
      size: "md",
      bodyHtml: `<div class="info-fields">
        <label>标题<input name="title" required maxlength="160" value="${esc(row?.title)}"></label>
        <label>正文<textarea name="body" required rows="6" maxlength="32000">${esc(row?.body)}</textarea></label>
        <label>分类<input name="category" maxlength="60" value="${esc(row?.category)}"></label>
        <label>标签<input name="tags" placeholder="用逗号分隔" value="${esc(row?.tags.join("，"))}"></label>
        <label>置顶<input type="checkbox" name="pinned" ${row?.pinned ? "checked" : ""}></label>
      </div>`,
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
  page.querySelector("[data-new]").onclick = () => edit();
  list.onclick = async event => {
    const button = event.target.closest("[data-op]");
    if (!button) return;
    const row = items.find(item => item.id === button.closest("article").dataset.id);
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
  };
  load();
})();
