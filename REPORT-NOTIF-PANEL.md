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
