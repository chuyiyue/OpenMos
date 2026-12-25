# 模型网关独立页（导航线 A）

基线 `542294b`，分支 `task/gateway-nav`。只动前端导航和页面，没有改后端、存储、授权，没有合 main，没有部署。未创建或修改 `usage.html` / `usage.js`。

## 盘点

侧栏唯一登记处是 `public/registry.js` 的 `window.OPENMOS_MODULES`。`sidebar-boot.js` 在首帧画出导航，`shell.js` 在引导未完成时再画一遍。改登记表即可，两处渲染不用各写一条。原列表在保险库之后没有模型网关。图标库里已有 `icon-gateway`。

`public/gateway.html` 原先只做 `location.replace("/vault.html#gateway")`。

模型网关的全部界面在 `public/vault.js` 的 `#gateway` 页签：

- 页签按钮「模型网关」。页头是「分组管理」和「添加网关」，分组走既有 `/api/vault/groups`。
- 渠道卡片用 `C.record` 和 `C.groupedSections`（`cardGrid`）。卡片只有名称、端点、状态，没有密钥。
- 点卡片打开添加/编辑弹窗：名称、端点、状态、分组。已有密钥时经 `POST /api/vault/reveal`（`kind: gateway`）取回全文，放进 `C.copyLine`，按钮是「复制密钥」。同页缓存这一次读取，替换成功后清缓存。替换输入留空表示不改。
- 用量区在渠道列表下面：周期下拉、汇总、每日、按模型，请求 `GET /api/vault/gateway-usage`。格式化函数夹在 `usage-format:start` / `usage-format:end` 之间，`scripts/usage-format-vectors.mjs` 从 `vault.js` 抽取。
- 设置页旧锚点 `#gateway-panel` 在 `settings.js` 里跳到 `/vault.html#gateway`。

## 改动

侧栏在保险库后面增加「模型网关」，图标 `icon-gateway`，指向 `/gateway.html`。

`gateway.html` 改成与其它业务页相同的外壳。`gateway.js` 承接渠道列表、分组、添加/编辑、删除和密钥全文复制，仍用共享卡片、弹窗、下拉和既有接口。页头放「用量统计」，链接 `/usage.html`。本页不请求、不渲染用量。

保险库去掉模型网关页签、渠道列表和弹窗。`vault.html#gateway` 在页头和 `vault.js` 里都 `location.replace("/gateway.html")`，页内再改到这个 hash 也会跳。设置页 `#gateway-panel` 同样跳到 `/gateway.html`。

用量渲染函数留在 `vault.js`，页面不再调用。删掉会让 `usage-format-vectors.mjs` 找不到标记和两处调用。网关页没有把这段代码搬过去。

窄屏上「用量统计」和另外两个页头按钮一样分栏，避免 390 宽被挤出。

## 改动文件

- `public/registry.js`
- `public/gateway.html`
- `public/gateway.js`
- `public/vault.html`
- `public/vault.js`
- `public/settings.html`
- `public/settings.js`
- `public/css/pages.css`
- `scripts/layout-harness.mjs`
- `DESIGN.md`
- `docs/UI_ARCHITECTURE.md`
- `README.md`
- `REPORT.md`

## 验证

- `node scripts/check.mjs`：通过。
- `node scripts/usage-format-vectors.mjs`：37 通过，0 失败。
- 本地静态服务加假接口，无生产数据。Chromium 走查：侧栏顺序是保险库然后模型网关，当前页高亮；渠道卡片不含密钥；弹窗标题为渠道名，密钥为全量明文（长度 45，不是打码，也不是后四位），复制按钮先是「复制密钥」，点击后变成「请手动复制」（无头环境没有剪贴板权限，共享复制逻辑的成功文案仍是「已复制」）；状态下拉向下打开，勾在右侧，选项是「启用」；空表单提示「请填写名称」；保险库页签只剩保险库和验证码，且不请求网关列表或用量接口；`/vault.html#gateway` 与 `/settings.html#gateway-panel` 都落到 `/gateway.html`。网关页不出现用量区和周期选择，也不请求用量接口。六个视口都没有横向溢出。

## 截图

假数据，画面里没有密钥。路径在 worktree 外：

- `/data/workspace/openmos-gateway-nav-shots/gateway-1280-light.png`
- `/data/workspace/openmos-gateway-nav-shots/gateway-1280-dark.png`
- `/data/workspace/openmos-gateway-nav-shots/gateway-768-light.png`
- `/data/workspace/openmos-gateway-nav-shots/gateway-768-dark.png`
- `/data/workspace/openmos-gateway-nav-shots/gateway-390-light.png`
- `/data/workspace/openmos-gateway-nav-shots/gateway-390-dark.png`

## 遗留

- `usage.html` / `usage.js` 属于线 B，本分支没有这两个文件。「用量统计」在线 B 合入前会落到 404。
- 用量函数仍在 `vault.js`，只是没有挂到任何页面。和线 B 改同一文件时，这段可能冲突。
- 卡片状态沿用全站状态词：表单里是「启用 / 暂停」，卡片上启用显示「进行中」、暂停显示「已暂停」。这次没有改这张对照表。
- 分组仍是保险库与网关共用的同一套接口。删分组会让两边的成员回到未分组，存储行为没变。
