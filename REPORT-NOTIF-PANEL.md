# 通知中心、AI 助手与存储页交付报告

基线 `origin/main` 的 `930ba9b`，分支 `task/notif-settings-panel-20261227`。独立工作树位于 `/data/workspace/openmos-notif-panel`。未改后端、生产数据或接口，未合并、未部署。

## 改动和文件

1. `public/notifications.js`、`public/css/pages.css` 将刷新、全部已读、设置交给共用顶栏。主体保留通知列表和未读信息。事件开关、OnPush、接收推送使用共享右侧抽屉。抽屉单独处理事件，重绘保留输入、焦点和选区。复制改用共用剪贴板和反馈，保存失败显示错误。
2. `public/ai-assistant.js`、`public/css/ai.css`、`public/logo-old.png` 在 44px 浮标内显示陶土色点阵。与 `d363721^:public/logo-mark-128.png` 的 Git 对象一致，其他品牌入口未改。
3. 同一助手脚本与样式增加三点错峰呼吸和可读状态，减少动态效果时静止，成功或失败后移除。
4. `public/storage.js`、`public/css/pages.css` 将上传来源胶囊放在上传文件左侧。等共用顶栏转发点击结束再定位菜单，保持附件、产物、七天分享及上传队列语义。`public/common.js`、`public/css/components.css` 为共享菜单增加可选的单选语义和右侧勾选。
5. 新增 `scripts/notif-panel-acceptance.mjs`、`acceptance-notif-panel/` 和本报告。

## 验证

- `node scripts/check.mjs` 通过
- `node scripts/ai-assistant-vectors.mjs` 38/38，`node scripts/storage-vectors.mjs` 13/13，`node scripts/repo-storage-vectors.mjs` 70/70
- `node scripts/notif-panel-acceptance.mjs` 四组通过。可用 `npm i --prefix /tmp/layout-harness playwright-core` 安装外部依赖，默认浏览器为 `/usr/bin/chromium`
- Chromium 拦截本地规范路径 `/notifications`、`/storage` 和模拟接口。覆盖列表与抽屉隔离、全部已读、开关、链接、拉取、选区恢复、勾选、测试、接收密钥生成与轮换确认、接收开关、断开确认、新旧标、思考动效与减少动态效果、成功与失败清理、菜单方向与勾选位置、产物上传参数、标题和页面宽度。额外检查 1280 存储按钮组与筛选条同排且筛选条靠右

## 截图

`acceptance-notif-panel/{1280,390}-{light,dark}-{list,settings,fab,thinking,storage}.png` 共 20 张，依次为通知列表、设置抽屉、浮标特写、助手思考、存储菜单展开。

## 未尽事项

- `node scripts/repo-storage-ui-vectors.mjs` 通过 8 项、失败 15 项。在原始 930ba9b 工作树复跑，对比失败条目完全一致。14 项提示 infoHint 未定义，另 1 项为 repository_conflict 中文提示断言。未改动该仓库设置模块
- 验收使用模拟数据，未向真实 OnPush 或 AI 服务发送请求。剪贴板实际写入和拖放手势未单独自动化验证

## 追加交付 ⑤ 至 ⑩

从本分支的 `33df1f5` 续做，保留前四项及原验收。改动限前端、验收脚本、截图和报告，未合并或部署。

### ⑤ 存储空间

- 继续使用共享顶栏。功能组依次为刷新、布局、文件收集、上传来源、上传文件，右侧为来源选择条。1280 与 390 浅暗四组分别比较存储、日程、保险库的选择条右边缘与行中心，容差 1px。桌面同排，移动端功能组在第二行，六项筛选无需横滑
- 文件收集为唯一实色主按钮，上传为次按钮。布局按钮以 `aria-pressed` 表示是否启用宫格，图标提示下一布局。`openmos-storage-layout` 保存本地偏好，存储不可用时仍可在当前页切换
- 310px 卡片按容器自动排布，窄于卡宽时缩至容器宽度。共用同一组文件信息及预览、下载、分享、撤销分享、删除操作，保留上传来源菜单和队列

### ⑥ 刷新

`HiveCommon.refreshButton` 统一使用 `icon-refresh`。各处无可见文字，保留 title 和 aria-label。请求期间禁用和旋转，减少动态效果时禁用但不旋转。八个位置都用模拟接口暂停响应，断言点击、禁用、动画、降级和恢复。

| 页面 | 无障碍名称 | 位置 |
|---|---|---|
| 通知、存储 | 刷新 | 各自顶栏 |
| 网关用量 | 刷新 | 周期选择旁 |
| 个人设置 | 刷新列表 | 会话操作区 |
| 系统设置 | 刷新仓库列表 | 仓库绑定区 |
| MCP | 刷新快照 | 每台服务自己的卡片 |
| 机器代理 | 让 MiSub 刷新 | 机场订阅、订阅组各自卡片 |

同一操作组没有两个刷新入口。MCP、MiSub 的重复按钮由卡片标题区分。更新仓库、快照和用量的提示文字。保留通知抽屉“拉取渠道”和 MiSub“同步”的原操作名称。

### ⑦、⑩ 选择条逐项核对

`shell.js` 优先精确标签表，再用正则，未匹配时保留文字。覆盖顶栏、页内和对话框。下面每行已核对，截图位于 `acceptance-notif-panel/1280-light-tabs-<名称>.png`。脚本逐条检查可见项有对应 SVG symbol、无 `icon-layout`、同条无重复，无豁免。

| 页面或选择条 | 截图名称 | 标签与图标 ID | 图意或品牌（同序） |
|---|---|---|---|
| ✓ 首页 | home | 总览 icon-overview、调用 icon-calls、日志 icon-log | 总览块、往返箭头、文档 |
| ✓ 日程 | agenda | 概览 icon-overview、日历 icon-calendar、待办 icon-tasks、数据源 icon-storage | 总览块、日历、清单、数据库 |
| ✓ 网关 | gateway | 用量 icon-chart、渠道 icon-gateway、CLI icon-terminal | 柱图、路由、终端 |
| ✓ 机器 | machines | 服务器 icon-monitor、云主机 icon-cloud、边缘计算 icon-bolt、代理 icon-gateway | 主机、云、闪电、路由 |
| ✓ 服务器认证 | auth | 密码 icon-lock、密钥 icon-key | 锁、钥匙 |
| ✓ 边缘平台 | platform | Workers icon-cloudflare、Vercel icon-vercel | Cloudflare、Vercel |
| ✓ 云主机厂商 | provider | InstaBox icon-instabox、更多厂商（即将支持） icon-more | InstaBox、省略号 |
| ✓ 保活模式 | keepalive | 关闭 icon-power、全天 icon-sun、时段 icon-clock | 电源、太阳、时钟 |
| ✓ 工具 | mcp-skills | MCP icon-mcp、Skills icon-puzzle、API icon-code | MCP、拼图、代码 |
| ✓ MCP 管理 | mcp-manage | 概览 icon-overview、快照 icon-camera、设置 icon-settings | 总览块、相机、设置 |
| ✓ 记忆 | memory-soul | 记忆 icon-memory、Soul icon-soul | 存储、星光 |
| ✓ 保险库 | vault | 保险库 icon-lock、验证码 icon-clock、密码管理器 icon-key | 锁、限时验证码、钥匙 |
| ✓ 密码管理器 | vault-password-managers | 保险库 icon-lock、验证码 icon-clock、密码管理器 icon-key | 同一导航的独立渲染 |
| ✓ 保险库指引 | guide | 服务商 icon-cloud、条目 icon-list、授权 icon-shield、审计 icon-log | 云服务、列表、盾牌、日志 |
| ✓ 个人设置 | settings-personal-sessions | 账号 icon-user、会话 icon-monitor | 个人、登录设备 |
| ✓ 系统设置 | settings-system-sources | 功能 icon-sliders、数据源 icon-storage、仓库 icon-branch、备份 icon-archive、AI 功能 icon-bot、状态 icon-pulse | 调节、数据库、分支、归档、助手、脉搏 |
| ✓ 备份目标 | backup | GitHub 仓库 brand-github、WebDAV 网盘 icon-cloud | GitHub、云盘 |
| ✓ 存储 | storage | 全部 icon-grid、产物 icon-box、附件 icon-clip、备份 icon-archive、收集 icon-inbox、分享 icon-share | 网格、包裹、回形针、归档、收件箱、分享节点 |
| ✓ Agent 管理 | agent | 概览 icon-overview、权限 icon-shield、记录 icon-log、分组 icon-folder、高级 icon-settings | 总览块、盾牌、日志、文件夹、设置 |
| ✓ 头像来源 | avatar | 图标库 icon-grid、上传图片 icon-upload、图片链接 icon-link | 网格、上传、链接 |

复用现有 Cloudflare、Vercel、GitHub 路径。新增 [InstaBox 官网标志](https://instabox.sh/assets/fe02b02107b5793a/favicon.svg) 与 [MCP 标志](https://cdn.jsdelivr.net/npm/@lobehub/icons-static-svg@latest/icons/mcp.svg)，路径内置，无运行时外链。OnPush、CloudMail、tokens.ci 在当前页面是配置内容，未作为独立 .page-tabs 标签。指引模块当前未由 vault.html 引入，验收单独挂载原模块截图，未新增生产入口。

### ⑧ 凭据显隐

原保险库手动密码栏是无 type 的 data-secret-input，原 common.js 只设置自动填充保护，未生成眼睛，旧 .secret-eye 无调用。登录页单独使用固定 icon-eye。干净 Chromium 下原手动密码框没有站内显隐字形，无法仅凭仓库确认截图里的标记来源。另查到保险库列表的箭头字符与 CSS 边框叠绘，已去掉多余字符。

- 在 common.js 统一处理 password 和 data-secret-input，登录和公开收集页同样使用。隐藏时 icon-eye，显示时 icon-eye-off，更新 aria-label、aria-pressed 和 title。保留生成强密码后的显示行为，保留输入焦点、选区及永久只读字段，复制按钮独立
- 覆盖保险库、验证码服务令牌、密码管理器、账号密码、GitHub App、备份、AI 密钥、收集访问密码、日程、机器、网关、CloudMail、OnPush 与接收密钥。多行私钥或令牌使用 textarea 和 CSS 文本掩码，显隐不改内容。多行掩码依赖浏览器支持 -webkit-text-security
- 盘点覆盖源码中的凭据字段。自动化在登录、通知、保险库、收集、机器和设置等实际渲染场景检查显隐，不包含每种外部服务的真实配置流程

### ⑨ 保险库

沿用分组列表和管理弹窗，限定保险库条目列表使用自适应网格。列最小宽度 340px，最多两列，窄容器一列，等高无内阴影。用四条同组及一条未分组数据验证 1280 两列、390 一列，保留单个条目的列宽。

### 追加验收与截图

- `node scripts/check.mjs` 通过。存储、AI 助手、仓库存储向量分别通过 13/13、38/38、70/70。另跑仓储 UI 向量仍为 8 通过、15 失败，错误与上文记录一致
- `node scripts/notif-panel-acceptance.mjs` 四组全部通过，使用 Chromium 和本地模拟接口，未调用生产服务。截图共 70 张，保留原 20 个场景文件，新增四组 `{1280,390}-{light,dark}-{storage-list,storage-grid,refresh,vault,eye,eye-off,tabs-storage,tabs-vault}.png` 和其余 18 张选择条特写
