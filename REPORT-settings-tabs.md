# 设置页顶部标签 + 模型网关密钥回保险库

本地假数据验收，不是生产。截图里的网关密钥是编造值 `sk-fake-demo-openmos-screenshot-key-0000-not-real`，仓库和截图里没有真实密钥。

基线 `162905a`。分支 `task/settings-tabs-gateway-key`。只改前端展示和对应文档、向量，没有改存储、没有迁数据、没有改授权，也没有改 `mcp-skills` 相关文件。

## 密钥回到保险库弹窗

模型网关卡片仍然只显示名称、端点和状态，不出现密钥。点开卡片后，弹窗标题用渠道名（没有名称时用「模型网关」，新建时用「添加网关」）。已有密钥时，弹窗里有一行「密钥」：`POST /api/vault/reveal`，请求体 `{kind:"gateway", id}`，明文放进 `C.copyLine`，按钮文案是「复制密钥」。同页再次打开同一渠道会用这次读到的值，避免重复写访问记录；成功替换密钥后清掉这份缓存，下次打开会再读。另有「替换密钥」，留空表示不修改。读取失败时显示「读取失败」和「重试」。

设置页删掉了「模型网关密钥」分区，以及 `gatewayPanel`、`gatewayKeyValue`、`ensureGatewayKey`、`loadGateways` 和对应点击处理。`load()` 不再请求网关列表。

## 设置页顶部标签

左侧 `.settings-nav` 换成与 MCP 与 Skills 相同的 `.page-tabs` / `.page-tab`。五个分区：管理员账号、会话管理、功能设置、同步与备份、系统信息。一次只显示当前分区。`.settings-section[hidden]` 强制 `display:none`，避免 `.stack { display:grid }` 盖过 `hidden`。

深链：

- `#account-panel`、`#sessions-panel`、`#features-panel`、`#backup-panel`、`#system-panel` 选中对应标签，并用 `history.replaceState` 在切换时写回 hash。
- `#repo-storage-panel` 仍选中同步与备份，并滚到仓库存储卡片。记忆与 Soul、MCP 与 Skills 里的这个链接没有改。
- 旧 `#gateway-panel` 用 `location.replace("/vault.html#gateway")` 去保险库的模型网关页签，避免后退又跳回来。密钥现在在那里，所以不落回设置页默认标签。

窄屏沿用同一组件，但设置页标签是 `flex: 0 0 auto`、`min-width: max-content`，轨道横向滚动，不把字挤进按钮。分区锚点会让浏览器把分区滚到顶、把标签栏顶出画面；分区深链会在加载后短时钉回页顶。分区内部的锚点（如仓库存储）不受这下钉顶影响。

下拉仍是共享的自定义选择：向下打开，勾在选项右侧。按钮按压沿用现有 `:active`。新增文案末尾没有句号，界面不出现代码标识。暗色沿用 `tokens.css` 的本征灰阶梯。

## 残留字符串

界面、现行文档和断言旧位置的向量里已经没有「模型网关密钥」这个设置分区。全库还剩下这些，都不是设置页入口：

- `public/settings.js` 里的 `gateway-panel` 只用于上面的旧锚点跳转。
- `migrations/0011_vault.sql` 和 `scripts/backup-dryrun.mjs` 里的「模型网关密钥」是一条示例保险库条目的名称，不是设置分区。存储和备份夹具没有改。
- `REPORT-MODEL-GATEWAY.md` 是上一次把密钥放到设置页的历史记录。现行说明在 `DESIGN.md` 和 `docs/UI_ARCHITECTURE.md`。

## 验证

- `node scripts/check.mjs`：check passed
- `node scripts/repo-storage-ui-vectors.mjs`：23 passed, 0 failed
- `node scripts/gateway-usage-vectors.mjs`：49 passed, 0 failed（含公开视图只有 `has_key`）
- `node scripts/repo-storage-vectors.mjs`：66 passed, 0 failed
- 本地 Playwright 走查（假接口，Chromium）：通过。六个设置视口的 hash、单一可见分区、标签不挤压、390 标签可横滑、选中标签在视口内、主题与截图名一致；`#repo-storage-panel` 保持 hash 并选中备份；点击标签写入 `#features-panel`；`#gateway-panel` 转到 `/vault.html#gateway`；弹窗标题为「演示网关」，密钥全文与「复制密钥」可见，卡片不含密钥；状态下拉向下打开且勾在右侧；截图时弹窗仍开着。无页面错误。

浅色页面底抽样约 `250,249,245`，暗色页面底抽样约 `22,22,29`。

## 截图

目录 `/data/workspace/openmos-settings-tabs-shots/`（不进仓库）：

- `settings-1280-light.png`（管理员账号）
- `settings-1280-dark.png`（同步与备份）
- `settings-768-light.png`（功能设置）
- `settings-768-dark.png`（会话管理）
- `settings-390-light.png`（系统信息，标签滚到末项）
- `settings-390-dark.png`（同步与备份）
- `vault-gateway-1280-light.png`
- `vault-gateway-1280-dark.png`
- `vault-gateway-390-light.png`
