# API 页签改卡片（task/api-cards）

按 `BRIEF-api-cards.md` 执行。只改前端展示。后端数据、授权、Worker 配置都没动。没有合 main，没有部署。

基线 `162905a`。截图来自本地布局夹具的假数据，不是生产环境。

## 结果

API 页签的登记接口和 CloudMail 连接都改用其他页同一张 `article.record`，放进已有的 `.card-grid`。卡片等高。每张有状态点、名称、平台、类型、最后活动相对时间、三点菜单。菜单动作与改前相同。

登记接口菜单：设置、复制、删除。CloudMail 菜单：设置、测试、停用或启用、删除。菜单向下打开。范围勾选仍在右侧，沿用 CloudMail 表单里已有的排列，没有改全局下拉。

登记接口没有最后活动字段，卡片写「无记录」。`created_at` 不当作最后活动。CloudMail 用 `last_activity_at`，夹具里 EdgeMail、WarpMail 是「2 天前」，长名称那条是「3 小时前」。

暗色沿用 DESIGN.md 的本征灰，`--bg #16161D`、`--surface #1E1E28`、`--bg-sunken #101017`。这次没有改色板。

## 添加入口

两个「添加」做的是两件不同的事，所以都留着，只把重复的文案拆开。

- 页头按钮改成「添加 API」。它登记一条 API，并保留「分组管理」。文案与「添加 MCP」「添加 Skill」对齐。
- CloudMail 分区右上角的「添加」留着。它在这个分区里新建连接，带分组上下文。

有登记内容时不再叠一行「暂无内容」。登记表既没有条目也没有分组时，整块登记区不画，由 CloudMail 分区自己说「还没有连接」。某个分组存在但没有成员时，仍用共享空组文案「还没有成员」。加载文案是「正在读取」。这些句子末尾都没有句号。

## 改动

- `public/common.js`：`apiConnectionRow` 改为拼一张 `record` 卡片（类名 `api-card`）。相对时间：无记录、刚刚、N 分钟前、N 小时前、N 天前。菜单按钮仍是调用方传入的 data 属性。
- `public/mcp-skills.js`：API 页签打开 `cardGrid`。页头按钮改为「添加 API」。登记表全空时不渲染「暂无内容」。MCP、Skills 的空状态文案仍是「暂无内容」。
- `public/mcp-skills-cloudmail.js`：连接列表改用 `C.cardList`。空态与加载文案收短。菜单项未改。
- `public/css/pages.css`：状态点与三点菜单对齐名称首行；名称换行后仍留在首行。打开或按下三点按钮时用 `background-color: var(--bg-sunken)`，压过幽灵按钮的透明底。旧的整行 `.api-connection` 规则还在，页面不再输出那种标记。
- `scripts/layout-harness.mjs`：API 假数据里前两条归入「官方注册表」。补上 CloudMail 三条连接（EdgeMail、WarpMail、一条停用的长名称），让截图能看到分组下的卡片。

768 宽是一列，因为共享网格在 640–1023px 用 `minmax(400px, 1fr)`，加上侧栏后一张卡片排不下两列。1024px 起两列。这是现成网格，不是 API 页单独的列数。

长名称和长主机名在卡片内换行。卡片 `min-width: 0`，事实值沿用已有的换行。

## 验证

`node scripts/check.mjs`：退出码 0，末行 `check passed`。样式表与 `public/` 脚本均为 ok，暗色两份声明一致。

`node --experimental-transform-types scripts/cloudmail-vectors.mjs`：`260 checks, 0 failures`。Node 的 `NO_COLOR`/`FORCE_COLOR`、实验性 SQLite、Transform Types，以及 `src/mcp.ts` 的模块类型警告是原有输出，不是失败。

`node scripts/layout-harness.mjs --core /tmp/shot-tools/node_modules/playwright-core --pages mcp-apis --out /data/workspace/openmos-api-cards-shots`：6 张图，`problems.json` 里 `problems` 为空。视口 1280、768、390，浅色与暗色各一张。系统 Chromium，未新装依赖。仓库没有 `package.json`。

同一工作树上另测过交互：CloudMail 三张卡片，启用为苔绿点、停用为灰褐点；有内容时没有「暂无内容」；1280 同行卡片等高；长标题的状态点与菜单落在首行；CloudMail 菜单为设置、测试、停用、删除，API 菜单为设置、复制、删除，均向下打开。按钮滚进视口后再点，菜单保持打开，按钮底色为 `rgb(230, 223, 208)`（浅色 `--bg-sunken`）。登记表被路由成空时，CloudMail 卡片仍在，没有「暂无内容」。连接也清空时，分区文案是「还没有连接」。1280、768、390 均无横向溢出，「添加 API」未被裁切。

## 截图

目录 `/data/workspace/openmos-api-cards-shots/`，未纳入仓库：

- `mcp-apis-1280-light.png`
- `mcp-apis-1280-dark.png`
- `mcp-apis-768-light.png`
- `mcp-apis-768-dark.png`
- `mcp-apis-390-light.png`
- `mcp-apis-390-dark.png`
- `problems.json`

本地假数据，不是生产。

## 没做的事

没有改 D1、KV、授权、Worker 名、域名或生产配置。没有合 main，没有部署。
