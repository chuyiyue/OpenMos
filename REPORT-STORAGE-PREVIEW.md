# OpenMos 存储预览修复报告

分支：`feat/storage-preview`（基线 `8a1531b`，`v27.01.02.2`；本提交哈希见提交记录与终端 `DONE` 输出）

## 根因（代码层）

经复核基线 `8a1531b` 与历史提交（`9979d09`、`3394e3c`、`8fa640f`、`a17ec43`、`23d9c5e`），确认共有四层问题叠加导致存储空间「只能切换布局、无法正常预览（尤其是 XLSX 与直开页面）」：

1. **后端与前端类型白名单缺失 XLSX 与音视频/常见文本格式**
   - 基线 `src/storage-http.ts`（`handleStorageRequest` 的 `/api/storage/files/:id/preview` 分支）：内嵌白名单仅放行 `image/*`、`application/pdf` 与 `text/*` + `txt/md/log/csv/json/xml/yml/yaml`，其余（含 `xlsx`）一律走 `downloadResponse` 强制下载，且缺少 PDF 魔数校验与 MIME 缺失按扩展名回退。
   - 基线 `public/storage.js`（`previewKind` / `openPreview`）：同样仅识别图片、PDF 与纯文本，`xlsx` 直接落入 `other`，弹窗只显示「暂不支持预览」，`md` 只按纯文本 `<pre>` 显示、`csv` 也无表格解析。
2. **公开分享页 `/s/:token` 无内嵌预览**
   - 基线 `src/storage-http.ts`（`sharePreviewPage` / `handleStorageShare`）：仅展示文件类型插画、文件名与「复制链接/下载文件」两按钮，无 `?preview=1` 接口与内嵌预览容器。
3. **布局切换与页签图标混淆 + 卡片点击委托未统一**
   - 基线 `public/storage.html`（`#storage-layout` 与 `#storage-filters [data-filter="all"]`）：布局切换按钮文案仅「宫格布局」，且与「全部」筛选页签共用 `icon-grid`，视觉语义混淆。
   - 基线 `public/storage.js`：存储列表（`bindRows`）与分享侧边面板（`bindShare`）各自重复绑定点击与操作逻辑，且仅绑在 `.storage-file[data-manage]` 内层区域，宫格卡片留白处点击无反应。
4. **直开 `/storage` 整页空白（本次复核新定位的结构性缺陷）**
   - 基线 `public/storage.html` 第 64 行残留多余闭合标签 `</div>`（源自提交 `a17ec43` 移除 `<div class="topbar-tabs" data-topbar-tabs>` 开标签时漏删闭标签）。浏览器按 HTML5 规则解析时该 `</div>` 会提前闭合 `.main`（隐式关闭 `<header>`），把 `<div class="page" id="page">` 挤出 `.main` 落到 `.app-layout` 下方（`y = 900px`，完全在视口外），导致直接访问或刷新 `/storage` 时文件区整片空白。

## 全站文件入口盘点

| 入口 | 位置 / 组件 | 基线现状 | 修复后 |
| --- | --- | --- | --- |
| 存储空间文件列表 / 宫格 | `public/storage.html`、`public/storage.js`、`[data-storage-body]` | 直开页面因残留 `</div>` 整区掉出视口；仅图片/PDF/纯文本可预览，`xlsx` 只显示不支持；卡片空白处点击无反应；与「全部」页签撞 `icon-grid` | 修复 `storage.html` 结构闭合；复用 `OpenMosPreview.renderFileRow` + `bindFileList`；整行/整卡空白区与眼睛图标均可打开统一预览；布局按钮改明确 `aria-label` 与「全部」改用 `icon-folder` |
| 存储空间 · 文件分享侧边面板 | `public/storage.js`（`openSharePanel` / `bindShare`） | 独立复制一份渲染与点击绑定逻辑，`xlsx` 等类型无法预览 | 复用 `OpenMosPreview.renderFileRow(..., { mode: "share" })` 与 `bindFileList`，与主列表共用预览弹窗 |
| 公开分享页 `/s/:token` | `src/storage-http.ts`（`sharePreviewPage` / `handleStorageShare`） | 仅静态文件插画 + 复制链接 + 下载，无在线预览 | 新增 `?preview=1` 共用 `inlinePreviewResponse`，页面挂载 `/file-preview.js` 复用 `OpenMosPreview.renderInline` |
| 存储空间 · 文件收集管理面板 | `public/storage.js`（`openCollectPanel` / `bindCollect`） | 管理的是收集任务而非文件，点行打开编辑弹窗 | 保持任务语义不变；收集到的文件进存储空间「收集」筛选统一走文件预览 |
| 公开收集上传页 `/collect/:token` | `public/collect.html`、`public/collect.js` | 仅访客免登录上传队列，按安全设计无列文件/下载/预览接口 | 保持不变（不放宽权限） |
| 密码管理器眼睛图标 | `public/password-managers.js`（`data-pm-detail`） | 连接详情按钮，非文件入口 | 保持不变 |
| 对接 Skill 文本预览 | `public/auto-skill-settings.js` | 生成的 `SKILL.md` 只读 `<pre class="file-preview-text">` + 浏览器本地下载 | 复用既有 `.file-preview-text` 样式，保持不变 |
| 备份与恢复 | `public/settings.js`、`src/backup-http.ts` | 备份包不进存储空间，接口仅管理员导入/导出/试跑 | 保持不变 |

## 改动文件清单

| 文件 | 变更 |
| --- | --- |
| `public/file-preview.js`（新增） | 零依赖预览共享层：流式限额读取、ZIP/XLSX 解析（含多工作表、共享字符串、内联字符串、布尔值、行列上限提示）、RFC 4180 CSV/TSV 解析、纯 DOM 安全 Markdown 渲染（排版/源码切换）、图片/PDF/音视频/纯文本只读预览、不支持类型提示下载、统一 `renderFileRow` 与 `bindFileList` 点击委托 |
| `public/storage.html` | 引入 `/file-preview.js`；修正 `#storage-layout` 初始文案为「切换为宫格视图」与 `aria-pressed="false"`；「全部」页签图标由 `icon-grid` 改为 `icon-folder`；删除第 64 行残留多余 `</div>` |
| `public/storage.js` | 移除重复的本地 `previewKind` / `openPreview` / `bindRows` / `bindShare`，统一委托 `window.OpenMosPreview`；同步更新布局切换按钮 `title` 与 `aria-label` |
| `public/css/pages.css` | 补齐 `.file-preview-*`（表格、工作表页签、Markdown、提示条、音视频、右对齐操作条）、`.file-type-badge`、整卡悬停反馈与 `.share-card.has-preview` 样式；修复表格行号 `white-space: nowrap` 防纵向折行并收紧预览区最大高度确保下载键完整可见 |
| `src/storage-http.ts` | 抽取共享 `previewContentType` / `inlinePreviewResponse`，补齐 `xlsx`、扩展名回退图片/音视频、更多代码/文本扩展名；PDF 校验 `%PDF-` 魔数并用 `frame-ancestors 'self'` CSP；HTML/文本强制 `text/plain; charset=utf-8` + `sandbox`；公开分享 `/s/:token` 支持 `?preview=1` 并挂载共享预览层 |
| `src/index.ts` | `PUBLIC_ASSETS` 放行 `/file-preview.js`（供公开分享页免登录加载） |
| `scripts/storage-vectors.mjs` | 补齐 `/s/:token?preview=1`、XLSX 内嵌预览、真实/伪造 PDF、无 MIME 图片、HTML 强制纯文本、无扩展名不误判、旧版 `xls` 回落下载及过期分享预览 404 断言 |
| `scripts/storage-preview-verify.mjs`（新增） | 基于合成样本的 Playwright 端到端验证与截图脚本（含视口内可见断言、宫格空白点击、多工作表与行数截断、行号不折行与下载键完整可见、XSS 防护、分享面板共用、公开分享页内嵌预览） |
| `shots-storage-preview/*.png`（新增） | 18 张合成样本验证截图 |
| `REPORT-STORAGE-PREVIEW.md`（新增） | 本报告 |

## 预览支持矩阵

| 类型 | 预览方式 | 上限 / 限制 | 安全策略 |
| --- | --- | --- | --- |
| `xlsx` | 零依赖浏览器端 ZIP + XML 解析为表格渲染，支持多工作表切换（最多 24 个工作表） | 文件 ≤ 15 MB；单条目 ≤ 12 MB；共享字符串 ≤ 20 MB；总解压 ≤ 32 MB；每表 500 行 × 60 列，超限顶部提示下载 | 全程 `textContent` 渲染；防路径穿越与加密/解压炸弹；响应头 `nosniff` + `CSP: sandbox` |
| `csv` / `tsv` | RFC 4180 解析为表格渲染 | 读取 ≤ 512 KB / 20 万字符；500 行 × 60 列 | 服务端 `text/plain` + `CSP: sandbox`，前端纯 `textContent` |
| `md` / `markdown` | 纯 DOM 排版渲染（支持标题、表格、列表、引用、代码块、行内样式、安全链接），可切换源码模式 | 读取 ≤ 512 KB / 20 万字符 | 不使用原始 HTML 注入；过滤 `javascript:` 等危险协议；不自动拉取外链图片（无额外出站请求） |
| `txt` / `log` / `json` / `xml` / `yml` / `yaml` / 常见代码 / `html` / `htm` | 等宽只读文本展示 | 读取 ≤ 512 KB / 20 万字符 | 服务端强制 `text/plain; charset=utf-8` + `CSP: sandbox`，前端 `textContent` |
| `png` / `jpg` / `jpeg` / `gif` / `webp` / `svg` / `avif` / `bmp` / `ico` | `<img>` 内嵌预览 | 沿用存储上限 | `nosniff` + `CSP: sandbox`；缺 MIME 时按扩展名回退 |
| `pdf` | `<iframe>` 内嵌预览 + 底部「新标签页打开」与「下载文件」并排 | 沿用存储上限 | 校验 `%PDF-` 魔数（伪造则回落下载）；`CSP: default-src 'none'; base-uri 'none'; frame-ancestors 'self'` |
| `mp3` / `wav` / `m4a` / `ogg` / `flac` / `aac` | `<audio controls>` 内嵌播放 | 沿用浏览器解码能力 | `nosniff` + `CSP: sandbox` |
| `mp4` / `webm` / `mov` / `ogv` | `<video controls>` 内嵌播放 | 沿用浏览器解码能力 | `nosniff` + `CSP: sandbox` |
| `xls` / `doc` / `docx` / `ppt` / `pptx` / `zip` 等其他类型 | 明确提示暂不支持在线预览并提供「下载文件」 | 无反应已消除 | 服务端 `content-disposition: attachment`；界面仅显示可读类型角标，不暴露原始 MIME 字符串 |

## 测试命令与结果

- `node scripts/check.mjs`：通过（全部 CSS/JS 语法检查及 `tokens.css` 浅深主题声明一致）
- `node scripts/storage-vectors.mjs`：24 passed, 0 failed
- `node scripts/collect-vectors.mjs`：71 passed, 0 failed
- `node scripts/perm-vectors.mjs`：213 条检查全部通过
- `node scripts/backup-restore-vectors.mjs`：34 passed, 0 failed
- `node scripts/release-version-vectors.mjs`：passed
- `PLAYWRIGHT_CORE=/data/work-rin-loop1/node_modules/playwright-core node scripts/storage-preview-verify.mjs`：65 passed, 0 failed
- `public/storage.html` 标签配平 Python 检查：balanced

## 截图清单（`shots-storage-preview/`，均为合成样本）

- 列表态：`storage-list-1280-light.png`、`storage-list-1280-dark.png`、`storage-list-390-light.png`、`storage-list-390-dark.png`
- 宫格态：`storage-grid-1280-light.png`、`storage-grid-390-dark.png`
- XLSX 预览（含多工作表与 620 行截断提示）：`storage-preview-xlsx-1280-light.png`、`storage-preview-xlsx-1280-dark.png`、`storage-preview-xlsx-390-light.png`、`storage-preview-xlsx-390-dark.png`
- Markdown 预览：`storage-preview-md-1280-light.png`、`storage-preview-md-390-dark.png`
- 文本 / PDF / 图片 / 不支持类型预览：`storage-preview-txt-1280-light.png`、`storage-preview-pdf-1280-light.png`、`storage-preview-image-1280-light.png`、`storage-preview-unsupported-1280-light.png`
- 公开分享页 `/s/:token` 内嵌预览：`share-preview-xlsx-1280-light.png`、`share-preview-md-390-dark.png`

## 残留问题

- 无头 Chromium 在 `storage-preview-pdf-1280-light.png` 中不渲染内置 PDF 查看器（已对照有无 CSP 响应头结果完全一致，确认为无头浏览器限制）；弹窗底部已保留「新标签页打开」与「下载文件」供浏览器原生查看或下载。
- 旧版二进制 Office 格式（`.xls` / `.doc` / `.ppt`）及 `.docx` / `.pptx` 目前明确提示不支持在线预览并引导下载；如后续需要 `.docx` 内嵌预览可在 `public/file-preview.js` 复用同一 ZIP 读取器扩展。
- 仓库根目录无 `package.json` 且本机无 `tsc` / `wrangler` 二进制，未运行 TypeScript 全量编译检查（已通过 Node 22 原生 TypeScript strips 跑通 `storage-vectors.mjs` 等全部相关向量测试）。
