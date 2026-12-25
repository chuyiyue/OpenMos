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
