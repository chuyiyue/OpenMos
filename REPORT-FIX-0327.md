# OpenMos 2026-12-27 修复报告（标题 / AI 助手 / 通知中心）

原因：Roye 03:16-03:19 截图与追加令——移动端顶栏标题被切换条挤成「M…」、云计算资源页标题不见且切换条溢出右缘，并强调不止这几页、全站逐页 390 断言；AI 助手悬浮球要可开关；助手提示词太通用、什么都不知道，要具体化且可在系统设置 AI 页查看编辑恢复默认；通知中心已在侧边栏，要做独立页面、去掉系统设置里的通知页。

执行：逐个实查引擎——Codex box2/box3 工作版 workspace out of credits，Grok box1 免费额度上限、box2 402，agy box3 PONG 通但真实任务 429（约 55 小时后重置），cmd box3 额度不足、box1/box2 未登录，dl box3 周额度耗尽（周一 00:00 UTC 重置），Vibe 无密钥。全部引擎不可用，改由协调员亲自在本地实现、box3 验收提交。

改动：
- 顶栏（public/css/shell.css）：标题永不收缩截断，切换条让步内部横滑；移动端两行——菜单+标题第一行完整显示，切换条整行第二行不溢出右缘，功能按钮第三行。layout-harness 新增顶栏断言（标题截断/溢出、切换条左右溢出）逐页逐宽度查。
- AI 悬浮球开关：ai_config 加 assistant_visible（迁移 0106，缺省开），系统设置 AI 功能页开关，服务端持久化，/api/ai/assistant-state 供全站显隐，保存后事件即时生效，关后刷新不闪现。
- AI 提示词：默认提示词具体化（逐板块功能与路径、数据位置 D1 表、与外部 Agent 的区别）；工具清单、操作边界（只读直执、写确认、删除/轮换/权限不开放，服务端白名单强制）、当前状态（新加坡时间、当前页面、管理员、BUILD_ID、记忆/MCP/待办/未读/Agent 计数、AI 配置摘要）每次对话由代码自动附加；AI 页可查看编辑、恢复默认，自定义存 ai_config.assistant_prompt。新增只读工具 todos_open、notifications_recent、agents_list。
- 通知中心独立页：新建 /notifications（public/notifications.html/.js，整块自 settings.js 迁出，含 OnPush 配置与接收推送）；系统设置删通知页签与分区；侧栏铃铛全站改指 /notifications；旧深链 /settings/system/notifications 服务端重定向、#notifications-panel 前端重定向；shell 无刷新路由与 registry 同步。

验证：node scripts/check.mjs 通过；ai-assistant-vectors 38/38（含开关/提示词落库、assistant-state、默认提示词板块、新工具白名单）；layout-harness 32 页 × 1280/390 × 浅/暗共 134 张截图，顶栏断言零问题，仅既有 agents 页 390 权限 dd 文本被裁 6px 两条（与本次顶栏改动无关）。关键截图目检：machines-390 标题「云计算资源」完整、切换条第二行不溢出；notifications-390 独立页正常；settings-ai-390 无通知页签、悬浮球开关与提示词框在位；machines-1280 桌面同行布局不回归。
