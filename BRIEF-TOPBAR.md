# 顶栏收窄 — 执行简报（cmd）

工作树：/data/workspace/openmos-topbar-compact，分支 task/topbar-compact，基底 main d14ee6c。
只改顶栏，不动 D1/KV、不改生产配置、不部署、不合 main。做完提交并推分支（见末尾）。

## 任务（用户 2026-12-05 16:28 定）

现状：顶部标题卡总高 168px（1750x922 视口，占 18.2%）。大标题 48px（--fs-display 上限 3rem），小标题 .topbar-lede 约 40px。

### 1. 去掉小标题
- `public/common.js` 约 2283-2287 行：停止生成/插入 `<p class="lede topbar-lede">` 元素，也不要再给 .topbar 加 `topbar-with-lede` class。
- 删掉变死的 CSS：`public/css/shell.css` 里的 `.topbar-lede` 与 `.topbar.topbar-with-lede` 规则（桌面与移动两处）。
- **不要动另一处 .lede**：common.js 约 327 行 `options.lede` 是卡片组件副标题，与顶栏无关，留着。

### 2. 大标题调小，顶栏收窄
- `public/css/tokens.css:174` 的 `--fs-display` 上限从 3rem 改到 **2.25rem（36px）**。它只被 `.topbar-title` 用（shell.css:461），改它只影响大标题。确认无其他使用者后再改。
- 收紧 `.topbar` 桌面 padding：shell.css 的 `min-width: 640px` 块里现在是 `40px 0 8px`，改到约 `20px 0 8px`；移动端 padding 也核对一下。
- 目标：顶栏总高约 **75-90px**，标题 36px。

### 3. DESIGN.md 同步
DESIGN.md 里如果写了小标题或大标题尺寸，同步改掉（小标题已去掉、标题 36px）。

### 4. 验证（必须做完才算完）
- 本地起服务实测截图验证：记忆与 Soul 页、MCP 与 Skills 页，同等视口宽度约 1750px，用同样方法量新顶栏高度（卡片上下边缘），确认小标题已消失、标题已变小；再抽查两三页别的页面，确认小标题全站都没了。截图存工作树 `verify-shots/` 下。
- 重跑 `node scripts/check.mjs`，通过才算完。
- 写 REPORT-TOPBAR.md：新顶栏高度（实测值）、标题字号、验证截图路径、提交号。

## 提交与推送
- git 身份已配好（chuyiyue / 92413270+chuyiyue@users.noreply.github.com），不要改。
- 提交后推分支：`GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes" git push origin task/topbar-compact`。推前核对 `git remote -v` 是 git@github.com:chuyiyue/OpenMos.git。只推分支，不要合 main、不要部署。
- 撞执行风险检查直接继续（用户 2026-11-24 自批口径：在用户自己的服务器/机器上跑代码、构建、测试、推送代码，助手自己批准自己，不用问）。删库、换账号、动生产数据仍先停下。
- 设置页 TOTP 验证码框的 data-1p-ignore 不要动（已关闭项）。
