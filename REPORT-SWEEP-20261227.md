# OpenMos 全项目扫描与复扫 · 2026-12-27

在 ① 至 ⑭ 完成后，对 public 的 15 份 HTML、36 份 JS、8 份 CSS 和 src 的 107 份 TS 进行静态检索。再用 Chromium、模拟接口和本地向量复核。以下列出发现、处置与验证。静态检索覆盖源码，浏览器覆盖主要路由和指定操作，没有穷举所有外部服务配置与数据组合。

## 问题清单

| 问题 | 位置 | 处置 | 复扫依据 |
|---|---|---|---|
| 慢请求把服务器内容写到存储页，反向也有风险 | common.js、storage.js、machines.js 等页面脚本 | 已修。渲染函数绑定页面实例，已离开的页面只能更新自己的节点 | 双向延迟响应、往返切换后检查当前主体与页签 |
| 取下一页 HTML 时提前归还顶栏，脚本加载时标题更新偏晚 | shell.js | 已修。缓存和替换同步完成，替换后立即应用路由标题和顶栏 | 同一文档连续切页，检查控件锚点全部属于当前页 |
| 缓存页恢复时仍选中离开前的子页签 | machines.js、memory-soul.js、mcp-skills.js | 已修。恢复时按路径同步，避免重复写历史 | 先选云主机，转存储，再进服务器，检查服务器面板可见 |
| 后台页监听和回调可能改变当前标题、滚动、选项或按钮 | settings.js、agenda.js、gateway.js、usage.js、index.js、memory-soul.js、mcp-skills.js | 已修。设置页离开后推迟渲染、停止定位，回到页面补画。限制其他页回调作用范围 | 系统设置、总览、Agents、个人设置与存储连续跳转 |
| 筛选条首屏错位，收集数量改变按钮宽度 | storage.html、storage.js、shell.js | 已修。首屏直接输出正式控件，固定按钮文本，列表独立渲染 | 阻塞 shell 加载取 10 帧，另延迟接口取 15 帧，对照两组控件的四个尺寸和坐标值，偏差不超过 1px |
| 通知加载时顶栏操作消失，失败时同时出现空列表 | notifications.js | 已修。保留刷新和设置，失败时显示下一步。全部已读只在有未读项时显示 | 验收加载、刷新、全部已读和设置抽屉 |
| 未识别的云服务商使用通用布局图标 | machines.js | 已修。回退云图标 | 静态核查 sprite 与主要页签图标，注册表导航项均有图标 |
| 保险库重复添加入口、服务商空卡和过期指引 | vault.js、password-managers.js、vault-guide.js、common.js | 已修。合并五种表单入口，删除占位服务卡，只留简短指引 | 唯一可见添加按钮、五个选项及对应弹窗，检查无旧按钮标记 |
| 长凭据显示省略号 | css/pages.css、password-managers.js | 已修。详情换行并保留复制原值 | 随机长值断言文本、复制属性及容器宽度，不截图 |
| 通知列表随每次刷新返回完整推送密钥 | src/notify-http.ts、notifications.js | 已修。列表只带配置状态，管理员设置详情单独加载，关闭清理字段，支持复制 | collect 向量断言列表无密钥、详情值正确且 no-store |
| Bitwarden 单框无法适配原生凭据，换令牌成功未验证同步 | src/password-managers.ts、password-managers.js | 已修。分开密封，按账号类型只读校验，失败可重配。读取响应体也受超时和大小约束 | 66 项本地检查、官方假凭据负向检查和浏览器粘贴测试 |
| 备份恢复文件选择按钮沿用系统样式 | css/pages.css | 已修。统一文件按钮样式，保留文件选择器语义 | backup-control 截图，检查页面和指引表单无可见未增强 select |
| 仓库设置向量缺少依赖、断言仍使用旧结构与文案 | scripts/repo-storage-ui-vectors.mjs | 已修。加载真实 infoHint，补刷新按钮桩，按当前事实列表、同一导出行和“重新检查”核验 | 从 8/23 恢复至 23/23，保留禁用、结果、短提交号和错误提示检查 |
| 严格类型检查发现错误分类与声明不符 | src/password-managers.ts、env.ts、registry.ts、vault.ts、ssh-probe.ts | 已修。使用实际重定向错误分类，补齐二进制绑定类型，保留网关新增行类型推断，给两个字节数组显式标注类型 | 对两份改动的 HTTP 模块及传递依赖运行严格 tsc，零错误。未改 SSH 运行逻辑 |

## 复扫结果

- 静态检索共 166 个文件。未发现缺失的 HTML 脚本引用、旧的 data-pm-add 或 data-guide-add、待添加文案、业务代码 console 输出。图标静态引用核对时排除了运行时拼接的 icon- 与 avatar- 前缀。select 沿用 common.js 增强。文件、时间及日期时间输入保留浏览器原生选择能力。
- 浏览器使用 1280 与 390、浅色与暗色。覆盖总览、Agents、云计算资源、记忆与 Soul、MCP 与 Skills、日程、保险库、密码管理器、模型网关、通知、个人及系统设置、存储。核对标题完整、切换条靠右、页面无横向溢出、主体标记和顶栏归属。登录与公开收集页另查显隐。无选择条页面检查不残留上一页的选择条。
- 检查密码管理器、通知、保险库和凭据查看路径。密码管理器无原始响应正文落库，列表与日志不写入凭据字段。通知设置及密码管理器详情均在管理员会话门之后。其他模块用凭据查看向量和日志字段检索复核，未对生产日志取样。
- `node scripts/check.mjs`、`git diff --check`、`node scripts/notif-panel-acceptance.mjs` 通过。14 组本地向量共 553 项通过。按 `node --experimental-transform-types scripts/<名称>-vectors.mjs` 执行。独立联网负向验证见 [追加交付](REPORT-NOTIF-PANEL.md)。

| 向量 | 通过数 |
|---|---:|
| ai-assistant / storage / collect | 38 / 13 / 68 |
| repo-storage / repo-storage-ui | 70 / 23 |
| password-managers / vault-guide | 66 / 47 |
| cred-reveal / cred-reveal2 | 15 / 10 |
| vault-auth / vault-2fa / vault-email | 72 / 19 / 9 |
| usage-format / gateway-usage | 49 / 54 |

## 验证边界与截图

未实测真实 Bitwarden 成功同步，缺少真实账号凭据。尚不支持主密码解密，涉及独立客户端解锁与密钥生命周期设计，本批没有引入主密码输入或持久化。组织和机器账号只统计本次返回的集合或项目，不能据此推断明文条目总量。限额以上响应仍会被拒绝。未合并主分支，未部署。

[截图目录](acceptance-notif-panel/) 中按宽度和主题取 connections、vault-picker、bitwarden、bitwarden-split、bitwarden-error、storage-after-switch、machines-after-switch、backup-control。已有 vault、eye、refresh、list、settings 与 tabs 系列继续保留。
