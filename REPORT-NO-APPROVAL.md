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
