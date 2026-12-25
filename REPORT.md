# 侧栏头像行

分支 `task/avatar-row`，基线 `75390e9`。只动了前端。侧栏底部不再显示名字，外观三段占满剩余宽度；个人信息菜单向上展开，头像和名字贴在菜单底部，和侧栏头像对齐。

2026-12-25 追加：小列表补上既有图标，设置 / 外观 / 退出三组用发丝线分开，字号、字重和间距拉开层级。退出登录保持危险色。

## 改了哪些文件

- `public/css/shell.css`：展开侧栏和移动抽屉里隐藏账号名，账号按钮收成头像大小，外观三段平分剩余宽度。菜单改为上列操作、底部分隔线、最底一行头像加名字。这一轮给菜单项加图标列，三组之间用 1px `--border` 发丝线，名字 17px/600，设置项 15px/500，外观标注 12px/600，外观选项 13px/400（当前项 600），退出 15px/600。
- `public/shell.js`：菜单顺序是设置组、外观组、退出组，再到底部的头像和名字。弹出位置按侧栏头像对齐。按钮的 `title` 和 `aria-label` 保留名字（`ChuYiyue，个人信息` 这种形式）。图标只用 `icons.svg` 里已有的 symbol，没有新画路径。
- `public/settings.js`：设置页刷新侧栏时用同一套悬停和无障碍标签，并同步已打开菜单里的名字和头像。

图标对应：

| 项 | symbol |
| --- | --- |
| 个人设置 | `icon-edit` |
| 系统设置 | `icon-settings` |
| 浅色 | `icon-sun` |
| 深色 | `icon-moon` |
| 跟随系统 | `icon-monitor` |
| 退出登录 | `icon-log-out` |

精灵里没有人形符号，个人设置用已有的 `icon-edit`，不另做一只。系统设置和底栏外观三段用的是同一套 symbol。退出失败时只改文字为「退出失败，请重试」，图标留着。

外观切换、退出登录、设置跳转都没改。个人设置和系统设置仍指向 `/settings.html`。跟随系统仍写 `data-theme="system"`，并跟着系统配色生效。

## 截图

目录 `/data/workspace/openmos-avatar-row-shots/`。本地静态页加假登录 `ChuYiyue`，没有连生产数据。390 宽先打开抽屉，才能看到底部那一行；开合指个人信息小列表。视口 1280×900、390×844。

- `1280-light-closed.png`
- `1280-light-open.png`
- `1280-dark-closed.png`
- `1280-dark-open.png`
- `390-light-closed.png`
- `390-light-open.png`
- `390-dark-closed.png`
- `390-dark-open.png`

实测：名字视觉宽度 1px；页脚和侧栏横向溢出 0；菜单头像与侧栏头像左缘差 0；菜单底边在侧栏头像上方 8px；菜单宽 240，左缘 1、右缘 241，390 视口内不溢出。每组之间一条分隔线，连同名字上方共 3 条。退出登录浅色 `rgb(154, 46, 34)`、暗色 `rgb(240, 150, 139)`，图标同色，和普通菜单项不同。

## 验证

- `node scripts/check.mjs`：`check passed`。
- `node scripts/layout-harness.mjs --pages overview,settings --widths 1280,768,390 --themes light,dark --only-assert`：2 页 × 3 宽 × 2 主题，问题 0 条。
- 深色系统配色下点菜单「跟随系统」：`data-theme` 与 `localStorage["openmos-theme"]` 为 `system`，`data-os-scheme` 为 `dark`，页面背景为暗色 `rgb(22, 22, 29)`，该选项 `aria-checked="true"`，底栏对应段 `aria-pressed="true"`。再点侧栏浅色段：主题回到 `light`，背景 `rgb(250, 249, 245)`。
- 点菜单外关闭；Esc 关闭并把焦点还回头像按钮。390 宽按 Esc 只关列表，抽屉仍开着。
- 仓库 `scripts/*-vectors.mjs` 里没有脚本断言侧栏账号菜单或这段样式，没有对应向量要跑。

没有合并 `main`，没有部署。
# 模型网关默认用量，标题加载不再先粗后细

基线 `main` `75390e9`，分支 `task/gw-usage-font`。只改了前端。没有合 main，没有部署。侧栏底部的个人信息和外观控件没有改。

## 网关打开就是用量

侧栏「模型网关」仍指向 `/gateway.html`。打开后先看到用量统计。页标题保持「模型网关」，右上角是「用量统计 / 渠道」，和全站一级标签一样，由外壳抬到标题那一行。

渠道是同一页的另一个标签。分组、添加、编辑、删除还在。点开渠道后，密钥仍在弹窗里全文显示，带「复制密钥」。卡片上不出现密钥。

原来的「用量统计」按钮去掉了，避免和标签重复。`/usage.html` 不再做第二套页面，打开就 `location.replace("/gateway.html")`，落到用量视图，HTTP 仍是 200，不会 404。

旧深链按原来各自对应的内容走：

- `/usage.html` → 用量（网关默认视图）
- `/vault.html#gateway`，以及直接打开 `/gateway.html#gateway` → 渠道
- 设置页旧锚点 `#gateway-panel` → 同样到渠道
- `/gateway.html#channels` 也是渠道，`#usage` 是用量

数字口径没变。来源仍是 tokens.ci，费用两位小数，Token 按百万、一位小数，大于 0 且不到 5 万显示 `<0.1M`。接口还是 `GET /api/vault/gateway-usage`。

## 标题为什么加载时是粗的

页面标题用两套自托管字体：Newsreader 只画拉丁字母，Noto Serif SC 画中文。两套都是 `font-display: swap`，文件没到之前先用后面的字体顶上。

字体列表里，系统的「Noto Serif CJK SC」排在 Georgia 前面。中文标题就会先用这份没缩小的系统字体。网页字体到达后，换成已经 `size-adjust: 88%` 的 Noto Serif SC。同一套笔画被缩小，看起来细了一圈。

英文标题更明显。Noto Serif CJK 自己带拉丁字母，那套拉丁笔画很粗。所以「Agents」「OpenMos」在字体到达前是粗的，到达后换成 Newsreader 的常规体，粗的样子就没了。

样式里的 `font-weight` 一直是 400，不是写成了 bold。浏览器默认还会做字体合成（`font-synthesis` 含 weight），缺字重时可以再描粗。Newsreader 的 `@font-face` 写的是 200–800 的可变范围，标题其实只要 400。范围太宽时，有的浏览器会在回退阶段去配更重的字重。这次在 Chromium 154 上卡住字体文件实测，配到的是 Regular，不是 Bold。跳变主要是回退字体本身更粗、中文还没按 88% 缩小，不是样式把字重改成了 700。

## 怎么修的

标题单独用字重 400 的 `Newsreader Title`，不再走 200–800 那条范围。正文衬线仍用原来的可变字体。

拉丁回退限定在和 Newsreader 相同的 `unicode-range`，用本机的 Times、Liberation Serif、Nimbus Roman、Georgia、DejaVu Serif 这类常规衬线，并按 Newsreader 的字高做了 `size-adjust`（Nimbus Roman 字高 66.2%，Newsreader 16pt 是 67%）。英文不会再掉进中文字体。

中文回退用和标题网页字体同一套 88% 以及同样的 ascent / descent。系统里的 Noto Serif CJK 在文件到达前就已经是常规字重、同样大小。

标题关掉 `font-synthesis`，避免再合成粗体。全站标题都走 `--font-serif-title`，总览、Agents、登录、空态标题是同一口径。

每个页面在 `theme-boot.js` 里、样式表之前预加载 `newsreader-latin-wght-normal.woff2` 和 `noto-serif-sc-400.woff2`，缩短回退露脸的时间。

`font-display` 仍用 swap。改成 optional 的话，冷启动会整页停在回退字体上，要等下一次打开才看得到 Newsreader。回退已经和标题同一字重，swap 不会再从粗跳到细。

卡住字体再放行，Chromium 154 实测：

- 「模型网关」「总览」前后都是 Noto 的 Regular，字重 400，合成关闭
- 「Agents」之前是 Nimbus Roman Regular，之后是 Newsreader Regular，字重都是 400
- 不再出现 Noto Serif CJK 那套粗拉丁

拉丁从 Nimbus Roman 换到 Newsreader 时，字形仍会略轻一点，因为 Newsreader 的展示光学校细。字重不再从粗体掉到常规。中文前后是同一套笔画、同一套度量。

## 验证

- `node scripts/check.mjs`：`check passed`
- `node scripts/usage-format-vectors.mjs`：53 passed
- `node --experimental-strip-types scripts/gateway-usage-vectors.mjs`：49 passed，0 failed（后端没改，作回归）

本地假数据，无生产数据。截图在 `/data/workspace/openmos-gw-usage-font-shots/`：

- 默认用量：`usage-1280-light.png`、`usage-1280-dark.png`、`usage-390-light.png`、`usage-390-dark.png`
- 渠道：`channels-1280-light.png`、`channels-1280-dark.png`、`channels-390-light.png`、`channels-390-dark.png`，密钥弹窗 `channels-key-1280-light.png`（全文 `sk-demo-…`，按钮「复制密钥」）
- 标题加载前 / 后：`font-zh-before.png` / `font-zh-after.png`（模型网关），`font-overview-before.png` / `font-overview-after.png`（总览），`font-latin-before.png` / `font-latin-after.png`（Agents）

走查：侧栏点模型网关就是用量，标签是「用量统计」；点「渠道」切过去，再点回来；`/usage.html` 返回 200 后落到用量；`/vault.html#gateway` 和 `/settings.html#gateway-panel` 落到渠道。1280 和 390 没有横向溢出。

## 没做

没改后端、接口和存储。没合 main，没部署。没改侧栏底部。`README.md`、`DESIGN.md`、`docs/UI_ARCHITECTURE.md` 里「用量是单独一页」的句子还是旧的。
