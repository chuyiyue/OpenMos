# 线 C：面板读写切仓库（memory / soul / skill / mcp）

分支 `task/cutover-read-panel`，基线 main `789f17f`。本文件记录四处盘点、每条路由的
切读做法、明确报错清单、取舍与验证结果。

## 1. 改动范围

只改了面板 HTTP 层这五个文件（域模块、`src/repo-storage.ts` 一行未动）：

| 文件 | 改动 |
| --- | --- |
| `src/memory-http.ts` | +497 −… 记忆列表/搜索/详情/新建/编辑/删除走仓库，其余路由明确报不支持或按仓库行补齐 |
| `src/soul-http.ts` | +202 Soul 列表/详情/新建/保存/删除走仓库，版本操作全部明确报不支持 |
| `src/registry-http.ts` | +378 MCP 列表/详情/新建/编辑/删除走仓库，快照相关明确报不支持 |
| `src/extras-http.ts` | +196 Skill 列表/新建/编辑/删除走仓库 |
| `src/overview-http.ts` | +47 概览计数在有仓库行时按仓库行统计，`buildOverviewStats(db, now)` 签名与 D1 口径保持 |
| `scripts/cutover-panel-vectors.mjs` | 新增，切读关/开两态的端到端向量（42 条断言） |

切读关闭时所有分支都退回原来的 D1 代码：`repoListEntities` 返回 `null`、`repoGetEntity`
返回 `undefined`，调用方据此走老路径，响应形状一个字节不变。

## 2. 路由盘点与做法

### memory（`src/memory-http.ts`）

读路径。仓库行缺少 D1 的若干列（`ai_state`、`pinned_at`、`weight`、`access_count`、
`ai_pending_at`、`last_accessed_at`、`ai_summary`），这些列 `memoryPublic()` 都有默认值，
所以仓库行直接喂给同一个 shaping 函数即得到同构响应。

| 路由 | 切读开时的做法 |
| --- | --- |
| `GET /api/memory` | 读仓库行 → 作用域/关键词过滤 → 面板读序 → 切 500 条 |
| `GET /api/memory?q=` | 没有 FTS，退化为子串匹配（标题/正文/标签 JSON，不分大小写，`%`/`_` 当空白），即 D1 路 `searchMemoriesLike` 的回退口径 |
| `GET /api/memory/:id` | 仓库行或 404；切读关时保持原来的 405（这条 GET 以前就没有实现，面板靠列表拿正文） |
| `POST /api/memory` | 校验 → 精确去重（标题+作用域+正文）→ 同名 409 → 写 `repoWrite` |
| `PATCH/PUT /api/memory/:id` | 读仓库行 → 冲突/标签容量校验 → 版本 +1 → `repoWrite` |
| `DELETE /api/memory/:id` | `repoDelete` 写 `trash/` 墓碑，响应仍是软删除形状 |
| `GET /api/memory/groups` | 分组集合仍来自 D1（`memory_groups` 未切读），但 `count` 改成按仓库行 `group_id` 统计 |
| `DELETE /api/memory/groups/:id` | 先把该组的记忆 `group_id` 逐条清空并 +1 版本（写仓库），再删分组 |
| `POST /api/memory/:id/tag` | AI 打标照旧（`suggestTags`/`normalizeAiTags`），落库换成 `repoWrite` |
| `GET /api/memory/proposals` | 提案行仍在 D1，关联记忆标题改从仓库行回填 |

明确报不支持（409 `repository_mode_unsupported`）：`POST /api/memory/ingest`、
`POST /api/memory/tag-untagged`、`POST /api/memory/tags/merge`、
`POST /api/memory/proposals/:id/approve`。它们依赖 D1 行做批处理/AI 队列
（`memory-jobs` 扫 `memories` 表），切读后对着空表跑只会静默丢内容，所以宁可明确报错。
`reject` 不写记忆行，仍走 D1。

读序口径。D1 的 `MEMORY_READ_ORDER` 是 `(pinned_at IS NULL) ASC, weight DESC,
updated_at DESC`。仓库文件没有 `pinned_at`、`weight`，所有行在这两项上相等，等价于只按
`updated_at` 降序、同时间按 id 升序——`memoryReadOrder()` 就是这三段的同构实现。

### soul（`src/soul-http.ts`）

列表、详情、新建、保存、删除走仓库；`soulSummary`/`soulDetail` 只读 frontmatter 的 5 个
字段加正文，仓库行完全够用。保存时改名保持版本，正文变了才 +1。

明确报不支持：`GET/PATCH/DELETE /api/soul/:id/versions…`（含单版本）、`move`、`approve`、
`reject`、`rollback`——这些是 `soul_versions` 表上的版本历史与审核流，仓库文件里没有等价
结构。`GET /api/soul/:id/versions` 改成只返回一条「当前版本」（形状不变、长度为 1），
其余版本操作 409。

### skill（`src/extras-http.ts`）

列表、新建、编辑、删除走仓库。`skills` 表有 `source` 列，仓库文件没有，解码时补 `null`，
响应形状不变。`/api/extras/skills` 的非 GET 请求加了一道 `repoWriteGate`：仓库不可写时
直接 409 `repository_not_installed`/`repository_readonly`，与写路径的报错一致。

### mcp（`src/registry-http.ts`）

列表、详情、新建、编辑、删除走仓库。按契约，MCP 文件只存公开字段
（`id`、`name`、`title`、`description`、`endpoint_url`、`transport`、`tags_json`、
`category`、`summary`、`group_id`、`auth_type`），**不存**机密、`launch_config_json`、
`config_json`、`snapshot_json`、`ttl_seconds`、`ai_status`、`version`。

明确报不支持：手动快照 `PUT /api/mcp-servers/:id`（带 `snapshot_json` 的那种）与
`POST /api/mcp-servers/:id/refresh-snapshot`——探活结果要落 `snapshot_*` 四列，仓库文件
没有。

## 3. 取舍与已知差异

- **MCP 版本恒为 1。** D1 路每次公开字段变化 +1，但仓库文件按契约不带 `version`，
  `encodeEntity(mcp)` 也不写它。与其「假装 +1 却写不进去」，不如让读到的就是真实的 1。
  响应里的 `version` 说明不了改动次数，这是切读后的真实损失。
- **MCP 的 `snapshot_status` 恒为 `none`、`ai_status` 恒为 `pending`**，因为文件里没有。
- **记忆的 `weight`/`pinned_at` 校验照旧、但不落盘。** 入参格式错仍然 400，写文件时丢掉
  这两列，读回来就是 0 / 未置顶——校验与读回口径一致，不保证能持久化置顶。
- **没有 `expires_at` 的记忆读回来是 `null`。** 这条踩过坑：`Number(null)` 是 0，早期实现
  把「没有过期时间」当成 1970 年到期，刚写进去的记忆立刻算已删除。现在写盘与读盘两侧都
  显式保住 `null`（`repoMemoryRow`、`memoryAlive`）。
- **搜索没有相关度。** 切读后没有 FTS，`?q=` 是子串过滤，排序仍按 `updated_at`。
- **标签容量上限按仓库行重算。** `memory.ts` 的 `listMemoryTagStats` 没导出，所以在
  `memory-http.ts` 里按同样口径（归一 key、去重、累计条数）重算一遍。
- **`buildOverviewStats(db, now)` 签名不变。** `src/system-http.ts` 与
  `scripts/agenda-p0d-vectors.mjs` 都按 `(db, now)` 调用，内部委托给 `overviewStatsFor()`；
  传 db 时仍是纯 D1 口径，切读计数只发生在 HTTP 入口 `buildOverview(env, now)`。
- **skill/apigroup 的存在性校验跳过。** 仓库文件里没有分组表，写入时不校验 `group_id`
  是否真实存在。
- **`GET /api/memory/:id` 在切读关闭时仍是 405。** 这是既有行为，本次不改关闭态。

## 4. 验证

- `node scripts/check.mjs` → **check passed**。
- 新增向量 `node scripts/cutover-panel-vectors.mjs` → **42 passed, 0 failed**。覆盖切读关
  （列表/详情/概览仍读 D1）与切读开（四域的列表、详情、新建、编辑、删除、明确报错、概览
  计数、`buildOverviewStats` 旧签名）。假 GitHub 仓库的语义（blob/tree/commit 对象 id、
  提交指向自己的树、写入要刷新到新提交才可见）与 `scripts/repo-storage-vectors.mjs` 里
  那套一致。
- 存量 25 个向量脚本全跑一遍并与 main `789f17f` 对照：19 个两边都过；6 个
  （`cloudmail`、`cred-reveal`、`cred-reveal2`、`system-version`、`vault-auth`、
  `vault-email`）在两边都以同样方式失败（既有问题，与本次无关）。
  `agenda-p0d-vectors.mjs` 在把线 A 的 `src/repo-storage.ts` 叠进来后通过——它在 base 上
  失败只是因为本分支的 `repo-storage.ts` 还没有 `repoListEntities` 等导出，属于集成顺序问题。
- 类型检查：`tsc --strict false` 下五个文件在 HEAD 与本分支各 50 条报错，逐条相同（全部是
  `RequestJson` 联合类型未收窄等既有噪音），**没有新增类型错误**。

## 5. 未做

- 没有改动 `src/repo-storage.ts`，也没有碰 `memory.ts`/`soul.ts`/`registry.ts`/`extras.ts`
  域模块，全部搬运逻辑留在 HTTP 层。
- 没有部署、没有动生产。
