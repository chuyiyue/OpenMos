# 用量统计独立页

仓库：`/data/workspace/openmos-usage-page`
分支：`task/usage-page`
基线：`542294b`（`chuyiyue/OpenMos` main）

只加了用量统计页和一份共享数字格式。后端接口、存储、授权都没动。没有合 main，没有部署。

侧栏里的模型网关板块，以及 `gateway.html` 上指向本页的入口，由并行线 A 负责。本线没有改 `gateway.html`、`gateway.js`、`vault.html`、`vault.js`、导航 `registry.js`。

## 盘点

模型用量现在画在保险库页的「模型网关」页签里，代码都在 `public/vault.js`，没有单独的共享渲染文件。

格式函数夹在 `// usage-format:start` 和 `// usage-format:end` 之间：

- `formatUsageTokens`、`usageFigure`、`renderUsageFigures`、`renderUsageRow`
- 费用美元，固定两位小数，悬停最多 8 位
- Token 按百万、一位小数、千分位，后缀 M。正好 0 是 `0.0M`。大于 0 且不到 5 万显示 `<0.1M`，`50,000` 仍是 `0.1M`
- 总 Token、估算费用、活跃天数走汇总卡。输入、输出、缓存读取、缓存写入、推理走明细行。每日和按模型也走同一套
- 活跃天数是整数，不加悬停

页面其余部分也在 `vault.js`：周期 `全部` / `近 30 天` / `近 7 天`，来源行，日期范围与更新时间，失败时显示上次数据，每日按日期倒序，按模型按 Token 倒序。

数据接口没变：`GET /api/vault/gateway-usage?period=all|week|month`。返回 `username`、`period`，以及 `stats`、`daily`、`models` 三节。每节是 `{ data, stale }`。汇总数字在 `stats.data.stats`，行在 `data.rows` 的 `label` / `tokens` / `cost`。浏览器不直连 tokens.ci。

窄屏样式已在 `public/css/pages.css`：767px 及以下，普通统计卡两列，带 `usage-stats` 的用量汇总卡一列。本页继续用这个类。

## 改动文件

- `public/usage.html`：独立页，外壳与其它内容页相同（顶栏、侧栏由 `registry.js`、`sidebar-boot.js`、`shell.js` 注入）。标题「用量统计」
- `public/usage.js`：周期、来源、汇总、输入输出缓存推理、每日、按模型。数据项与保险库里的模型用量相同，没有增删
- `public/usage-format.js`：从 `vault.js` 原样拷出标记内的格式函数，挂到 `OpenMosUsageFormat`
- `scripts/usage-format-vectors.mjs`：原有保险库断言保留，并核对共享片段与保险库副本一致、用量页走共享函数

没有改 `vault.js`。共享文件要被保险库页引用，还得在 `vault.html` 里加脚本，而这两个文件都是线 A 的。改它们会和线 A 抢同一处。所以格式函数两份并存，向量脚本锁定两段正文相同。保险库页行为不变，因为它的文件没动。线 A 落地后，可以把保险库改成引用 `usage-format.js`，再删掉内联副本。

## 验证

- `node scripts/check.mjs`：通过
- `node scripts/usage-format-vectors.mjs`：46 通过
- `node scripts/gateway-usage-vectors.mjs`：49 通过，0 失败

本地用假数据打开用量页。汇总周期在全部与近 7 天之间切换后，数字和标题跟着换。展开后每日、按模型行可见，小用量是 `<0.1M`。悬停是精确值：总 Token `3,477,974,969 Token`，费用 `$1,023.1344`。活跃天数 `37` 没有悬停。页面文案没有句号。

390 宽三张汇总卡同一列，数字完整。1280 是三列，768 是两列再折一行。三种宽度都没有横向溢出。

假数据：总 Token `3,477,974,969`，费用 `1023.1344`，活跃天数 37，输入 `88,513,233`，推理 `49,999`。账号名用的是 `demo`。

## 截图

`/data/workspace/openmos-usage-page-shots/`

- `usage-1280-light.png`
- `usage-1280-dark.png`
- `usage-768-light.png`
- `usage-768-dark.png`
- `usage-390-light.png`
- `usage-390-dark.png`

## 遗留

- 导航里还没有用量统计。入口要等线 A 在模型网关页放上 `usage.html`。本页可以直接打开
- 保险库的模型网关页签仍保留原来的用量区块，等线 A 把网关挪走。两处在合并前会同时存在
- `vault.js` 里的格式函数还没改成引用共享文件，原因见上。两段现在一致，之后若只改一边，`usage-format-vectors.mjs` 会失败
