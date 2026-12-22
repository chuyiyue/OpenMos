# CloudMail 审批移除与 API 页验收

基底为 `origin/main@407adce`，工作分支为 `task/cloudmail-no-approval`。验收使用本地 SQLite、模拟 CloudMail 上游和浏览器模拟数据。生产 CloudMail 与生产数据均未访问，未部署或合并。

## API 页改前盘点

对照根目录 `DESIGN.md`、Agents 的分组列表和设置页的表单、菜单样式，改前存在以下偏离。

| 区域 | 改前 | 调整 |
| --- | --- | --- |
| API 页签及周边 | 页签旁按钮重复写 API，未分组条目套通用分区标题，空状态重复说明如何添加 | 页签沿用共享样式，缩短按钮，未分组连接和 Agent 条目直接平铺，保留真实分组 |
| 普通 API 连接 | 卡片横排端点、鉴权、说明和复制按钮，没有统一行列 | 共用等高列表和三点菜单；设置保留原字段与创建时间，复制和删除在菜单内 |
| CloudMail 连接 | 卡片罗列地址、账户、范围和授权对象，最后活动靠测试后临时赋值 | 名称前放带提示的状态点，同行显示平台、渠道和相对活动时间；设置显示创建时间 |
| 添加与设置 | 启用和审批并列，部分解释重复，邮箱候选显示内部编号 | 移除审批开关，压缩文案，必要解释折入紧贴标签的 ⓘ，邮箱选择勾选在右 |
| 授权矩阵 | 两端 Agent 列宽不同，分类说明在矩阵下重复 | 四分类与正文说明保留在对应标签，Agent 列宽与行高固定，右侧对齐勾选，窄屏矩阵横向滚动 |
| 菜单与主题 | 普通 API 与 CloudMail 的操作入口不同，暗色说明使用反转底色 | 共用向下打开的三点菜单和向下打开、右侧打勾的下拉组件，沿用本征灰背景、叶子卡、浮层和悬浮色阶 |

普通 API 是登记项，现有数据源不记录执行活动，列表显示「无记录」。CloudMail 从已有的执行审计读取最后活动，排除历史待审批行。迁移 `0086_cloudmail_created_at.sql` 仅新增可空创建时间列。新连接记录真实创建时间，旧连接显示「无记录」。

## 审批与审计

- CloudMail 写入和破坏性工具在原有授权通过后直接执行。保留 external 域授权、连接四分类授权、正文随对应只读类授权、邮箱范围、OAuth 绑定、限流、并发与执行审计。
- 删除待审批分区、提示摘要、审批开关、管理端审批路由和队列字段、`cloudmail_approval_status`、工具 schema 的 `approval_id`、审批载荷及消费逻辑，以及只供审批预览使用的邮箱地址缓存读写。旧参数由严格参数校验拒绝。
- 保留 `cloudmail_approvals`、旧连接的审批列、审计表及其历史关联字段。应用代码已停止读写审批表，历史请求不会自动执行。现有表结构保留了原有的连接删除级联，审计表与历史关联字段继续保留。
- 生产待审批数量未知。迁移未盘点或清理生产记录。本地向量造了一条历史待审批记录和关联审计，确认常规更新及读取后两条记录仍可关联。

## 验证

- CloudMail 向量 **250 项，0 失败**。覆盖授权写入直通、审批状态工具与参数移除、旧参数拒绝、审计新增、历史关联保留、管理面板无审批队列。
- 全量向量 **20 套，1,312 项，0 失败**，其中包含 CloudMail 的 250 项。另用支持仓库兼容日期的本地 Wrangler 运行 OAuth 端到端验收，共 91 项、0 失败，其中 58 项为额外端到端检查。
- `node scripts/check.mjs`、CloudMail 模块 TypeScript 检查和 `git diff --check` 通过。
- Chromium 使用相同模拟数据画出基线与改后页面。改后另检查无审批及未分组标题、列表等高、页面无横向溢出、两类设置可打开、四分类矩阵可勾选。

## 截图

`shots-no-approval/` 收录 16 张 JPEG。每种尺寸与主题均有列表和 CloudMail 设置对照。桌面 1280 × 940，移动 390 × 844。

| 尺寸与主题 | 改前 | 改后 |
| --- | --- | --- |
| 桌面浅色 | [列表](shots-no-approval/before-desktop-light.jpg) · [设置](shots-no-approval/before-desktop-light-settings.jpg) | [列表](shots-no-approval/after-desktop-light.jpg) · [设置](shots-no-approval/after-desktop-light-settings.jpg) |
| 桌面暗色 | [列表](shots-no-approval/before-desktop-dark.jpg) · [设置](shots-no-approval/before-desktop-dark-settings.jpg) | [列表](shots-no-approval/after-desktop-dark.jpg) · [设置](shots-no-approval/after-desktop-dark-settings.jpg) |
| 移动浅色 | [列表](shots-no-approval/before-mobile-light.jpg) · [设置](shots-no-approval/before-mobile-light-settings.jpg) | [列表](shots-no-approval/after-mobile-light.jpg) · [设置](shots-no-approval/after-mobile-light-settings.jpg) |
| 移动暗色 | [列表](shots-no-approval/before-mobile-dark.jpg) · [设置](shots-no-approval/before-mobile-dark-settings.jpg) | [列表](shots-no-approval/after-mobile-dark.jpg) · [设置](shots-no-approval/after-mobile-dark-settings.jpg) |

## 第二轮偏离清单

| 位置 | 问题 | 改法 |
| --- | --- | --- |
| 邮局设置 | 面板行与其他设置页样式不统一 | 复用设置标题、行、输入与保存反馈 |
| 保险库、云计算资源、连接管理 | 密钥尾号回退及列表凭据 | 设置内显示完整值并可复制，列表去掉凭据字段 |
| 权限矩阵 | 基础读取重复授权，保留位出现于设置 | 基础读取默认开放，保留敏感与写权限 |
| 删除入口 | 按钮原位二次确认、浏览器确认，反馈不一致 | 共享正式确认弹窗，处理状态和结果反馈 |
| 列表与分组 | 默认筐标题、重复信息、内部标识和解释文案 | 按实际页面逐项清理 |
| 审批与外部连接授权 | 审批残表和旧列 | 按读写盘点迁移，执行审计继续保留 |

需协调员评估的数据或功能口径包括历史审批记录的生产盘点、邮箱数据随功能删除的生产盘点，以及第二阶段模型网关功能改版。

### 任务四、七至九处理结果

- 邮局设置分为连接设置、邮箱范围和授权 Agent。连接沿用设置页的行、开关和保存反馈，邮箱选择勾选靠右，授权保留四分类。密码以密文保存，管理员设置内读取并一键复制，连接列表响应移除了密码打码占位。
- Agent 卡面移除内部标识和密钥复制入口，接入地址仍在管理面板可复制。保险库条目和模型网关在管理面板读取完整密码或密钥，列表去掉凭据入口和密钥字段。云计算资源移除凭据尾号回退及服务商连接卡内凭据。共享分组列表直接平铺无组条目。
- 直接 Agent 默认获得任务、日历、Agenda、记忆、技能、MCP 列表与搜索、API 注册条目的基础读取。权限页隐藏相应读开关和未实现的写开关。MCP 完整连接配置可能含凭据，因此继续授权。保险库、2FA、其他 Agent、其他 Soul、机器凭据和写操作继续按原授权校验。Agenda 提醒规则配置仍独立授权，事项读取仍受数据源级限制。Agent 可用 `logs_list` 读取任务、日历、Agenda、记忆、MCP 和 Skills 的操作时间、板块与动作。日志工具略过敏感板块、对象名、操作者与自由文本。
- Agent 原权限 JSON 无须改写。基础读取在服务端运行时生效，OAuth 应用继续按原范围授权，保存与批量开关只改权限页显示的项目。保留 `external` 域，因为它与逐连接授权共同限制 CloudMail 读写，尤其是 OAuth 应用及其绑定 Agent。直接删除会激活已有未启用的敏感授权。
- 共享删除确认改为原生模态弹窗。原位二次确认和浏览器确认统一进入该弹窗，危险动作使用危险色。删除期间按钮显示处理中，同一路径阻止重复请求，成功与失败均反馈。任务、日历、Agenda、Agent、MCP 与 Skills、保险库、Soul 和云计算资源复用该流程。

### 迁移与字段核对

| 表 | 核对和处理 |
| --- | --- |
| `cloudmail_connections` | `0087` 删除 `approval`。保留 `id, alias, name, base, email, credential_enc, accounts, enabled, max_rate, max_concurrent, version, edit_token, failures, blocked_until, created_at`，分别用于连接标识、访问、限额、并发、安全更新、冷却及显示 |
| `cloudmail_grants` | 保留 `connection_id, agent_id, operation`，四分类保存时展开到操作授权 |
| `cloudmail_approvals` | `0087` 整表删除，含 `id, connection_id, agent_id, operation, version, digest, payload_enc, state, reviewed_by, reviewed_at, expires` 及过期索引 |
| `cloudmail_audit` | `0087` 删除历史关联字段 `approval_id`。保留执行审计行和 `id, connection_id, actor, operation, started, elapsed, state, count, lease_until` |
| `cloudmail_mail_scope` | 保留 `connection_id, version, email_id, account_id, expires`，用于校验邮件归属及过期清理 |
| `cloudmail_oauth_links` | 保留 `connection_id, app_id, agent_id`，用于 OAuth 绑定 |
| `cloudmail_addresses` | `0087` 整表删除，含 `connection_id, account_id, address`。现行设置从上游读取地址候选，实际范围保存在连接记录 |
| `emails` | `0088` 整表删除，含 `id, address, purpose, portal, note, smtp_host, smtp_port, smtp_security, smtp_user, smtp_secret, created_at, updated_at, type` |
| `agents`、`oauth_apps`、`vault_access_log` | 保留授权、绑定目标及历史访问审计 |

协调员在部署前需只读盘点生产审批表、已有审批审计关联和保险库邮箱表行数。历史审批详情及审计关联 ID 会随迁移删除，审计行自身的时间、主体、操作与状态保留。Soul 草稿和记忆整理提案涉及数据审核口径，留给协调员裁定。模型网关路由、用量和凭据之外的功能调整留第二阶段。

### 保险库邮箱删除范围

删除保险库邮箱页签、表单、配置与凭据读取前端逻辑，移除 `/api/vault/emails` 集合与条目路由、`/api/vault/reveal` 的 `email` 类型、备份邮箱导出和对应的权限注册。删除五个 MCP 工具 `vault_list_emails`、`vault_get_email`、`vault_create_email`、`vault_update_email`、`vault_delete_email`。保险库条目、模型网关、2FA 及其历史日志继续保留。

### 本地验证

- CloudMail 向量 260 项，0 失败。迁移对五张保留表逐行比较所有保留字段，覆盖连接密文、逐操作授权、OAuth 绑定、范围和审计。另验证列表无明文、设置可取原值、授权写入直接执行及 MCP 邮箱工具消失。
- 保险库邮箱删除向量 9 项、权限向量 220 项、OAuth 逻辑向量 33 项，均为 0 失败。全量 20 套向量共 1,309 项、0 失败。备份干跑和 `node scripts/check.mjs` 均通过。隔离的本地 Wrangler D1 从空库应用迁移后，OAuth 端到端验收 91 项、0 失败，其中 58 项为额外端到端检查。另在内存 SQLite 从空库验证全部 62 份迁移。
- 截图使用本地模拟数据。26 张对照图位于 `shots-no-approval/round2-*`，覆盖桌面与移动端的浅色和暗色邮局设置、Agent 权限及删除弹窗，另附保险库页签改前改后各一张。四种组合均检查了删除取消、处理中状态、失败反馈及成功反馈。所有验证均在本地完成。

## 任务十 · 接入地址完整拼接

Agent 管理弹窗原先先渲染并允许复制通用 `域名/mcp`，获取令牌成功后才替换。读取返回错误时直接退出，轮换成功又主动清空地址中的令牌，所以这两条路径都会停留在通用地址。用模拟的旧令牌 409 响应和轮换成功响应分别复现。旧记录只有摘要时，服务端要求轮换才能获得可用令牌。令牌读取继续走现有审计路径。

| 核查位置 | 证据与处理 |
| --- | --- |
| Agent 页面与全站侧栏 Agent 入口 | `public/agents.js` 和 `public/shell.js` 均调用 `openAgentManage`。`public/common.js` 的接入地址行位于页签区上方，概览、权限、记录、高级共用。原有成功读取路径已经显示完整域名和完整令牌，省略协议、完整复制并提示成功。现统一在读取中或失败时显示状态，拿到令牌后才提供复制。轮换成功立即从响应拼接新地址，迟到的读取结果不会覆盖新令牌。 |
| MCP 与 Skills → MCP 管理面板 | `public/mcp-skills.js` 的「端点」原先展示原始 URL，另设复制按钮。现按完整域名、路径和原有查询参数换行展示，HTTP(S) 地址仅在可见文本省略协议，点击或键盘激活复制原值，成功或失败均有提示。注册表使用该外部服务保存的端点。 |
| MCP 注册表卡片与编辑字段 | 卡片原有「复制地址」传入完整 `endpoint_url`，共享 `data-copy` 处理器提供成功或失败反馈，卡片没有展示 URL。编辑字段保存实际配置，HTTP(S) 输入保留协议，stdio 输入可填启动命令。 |
| MCP `agents_get` 与健康元数据 | `src/mcp.ts` 在审计后已返回当前请求完整 origin、`/mcp?token=` 和目标 Agent 的完整令牌，保留协议供客户端直接使用。`src/system-http.ts` 的 `mcp_endpoint` 是机器读取的路由元数据，前端没有把它渲染成 Agent 接入地址。 |

- 全量 20 套向量通过，CloudMail 260 项、0 失败。使用 Node 22 的 `--experimental-strip-types` 运行。`node scripts/check.mjs` 与 `git diff --check` 通过。
- Chromium 使用相同模拟服务与令牌核验，改前代码来自 `7341b2b`。桌面和 390px 移动端断言旧令牌失败时没有可复制地址、读取成功和轮换后显示完整新地址、地址换行、剪贴板保留协议与令牌。鼠标和键盘复制均验证反馈，模拟剪贴板拒绝时提示失败并保留可见地址。截图中的域名和令牌均为测试数据。

| 场景 | 桌面 | 390px 移动端 |
| --- | --- | --- |
| Agent 高级页旧令牌只存摘要 | [改前](shots-no-approval/task10-before-desktop-legacy.jpg) · [改后](shots-no-approval/task10-after-desktop-legacy.jpg) | [改前](shots-no-approval/task10-before-mobile-legacy.jpg) · [改后](shots-no-approval/task10-after-mobile-legacy.jpg) |
| Agent 高级页轮换令牌后 | [改前](shots-no-approval/task10-before-desktop-rotation.jpg) · [改后](shots-no-approval/task10-after-desktop-rotation.jpg) | [改前](shots-no-approval/task10-before-mobile-rotation.jpg) · [改后](shots-no-approval/task10-after-mobile-rotation.jpg) |
| MCP 注册表端点 | [改前](shots-no-approval/task10-before-desktop-registry.jpg) · [改后](shots-no-approval/task10-after-desktop-registry.jpg) | [改前](shots-no-approval/task10-before-mobile-registry.jpg) · [改后](shots-no-approval/task10-after-mobile-registry.jpg) |

## 任务十一 · 图片链接预览布局

Agent 头像选择器与管理员账号设置共用了 `.avatar-preview`。账号设置的 56px 容器限制了弹窗预览的布局高度，96px 高的图溢出并遮住状态文字。给选择器的图片链接和上传页签使用独立样式，图片固定为 96 × 96px，预览容器随内容占位。

- 扫查了 Agent 列表与全站侧栏的头像入口、链接与上传预览、图标库、管理员自定义与 GitHub 头像，以及列表和侧栏的头像展示。两处 Agent 入口共用选择器。重叠出现在链接状态和上传按钮处。管理员预览使用自己的 56px 容器，提示及错误在后续行。图标库和头像展示各有独立布局。
- 用 Chromium 和本地模拟 API、宽幅测试图验证桌面 1280px 与移动端 390px。两种宽度下，图片与成功状态由重叠 54px 变为间隔 6px，与上传按钮由重叠 40px 变为间隔 20px。弹窗无横向溢出。验证了链接成功与上传选图后可保存，以及加载失败、协议无效和清空链接时隐藏预览并禁用保存。
- 全量 20 套向量通过，CloudMail 260 项、0 失败。`node scripts/check.mjs` 和 `git diff --check` 通过。

| 场景 | 桌面 | 390px 移动端 |
| --- | --- | --- |
| 图片链接加载成功 | [改前](shots-no-approval/task11-before-desktop-link.png) · [改后](shots-no-approval/task11-after-desktop-link.png) | [改前](shots-no-approval/task11-before-mobile-link.png) · [改后](shots-no-approval/task11-after-mobile-link.png) |
| 上传页签当前头像 | [改前](shots-no-approval/task11-before-desktop-upload.png) · [改后](shots-no-approval/task11-after-desktop-upload.png) | [改前](shots-no-approval/task11-before-mobile-upload.png) · [改后](shots-no-approval/task11-after-mobile-upload.png) |
