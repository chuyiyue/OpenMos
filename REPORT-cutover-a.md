# REPORT — 线 A：仓库读层核心（task/cutover-read-core）

基底 main 789f17f。只改了 `src/repo-storage.ts` 与 `scripts/repo-storage-vectors.mjs`，
外加这份报告。没部署、没碰生产、没动 D1 与仓库数据。

## 1. 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/repo-storage.ts` | 新增并导出 `repoCutoverOn` / `repoListEntities` / `repoGetEntity` / `decodeEntity`；treat tree 读取兼容 GitHub 分享式编码 |
| `scripts/repo-storage-vectors.mjs` | 追加 14 条回归用例（52 → 66）；假仓库的 tree 响应改成 GitHub 的 path/sha 形态 + 分享式编码 |
| `REPORT-cutover-a.md` | 本报告 |

## 2. 读/写路径盘点（切读开时）

| 域 | 仓库路径 | 解码 | D1 旧表 |
| --- | --- | --- | --- |
| memory | `memory/<safeId>.md` | frontmatter + 正文 content | `memories`（已删空） |
| soul | `soul/<safeId>/index.md` | frontmatter + 正文 content | `souls` |
| skill | `skills/<safeId>.md` | frontmatter + 正文 content | `skills` |
| mcp | `mcp/<safeId>.json` | JSON 全集 | `mcp_servers` |

写路径不变：`repoWrite` / `repoDelete` 仍是唯一写口，写影子索引；本线没有新增写口。

## 3. 实现要点（契约签名全部照做）

- `repoCutoverOn(env, d)`：`cutover_domains_json` 含 d 即 true，不看 status。解析在纯函数
  `cutoverOn` 里，同时认 `["memory"]` 数组、`{memory:true}` 对象和 `memories/souls/skills/
  mcp_servers` 这些旧别名（前端 `normalizeCutover` 就是两样都认，线上真实值是哪一种都不该
  让读路径静默退回 D1）。
- `decodeEntity(d, path, text)`：纯函数。frontmatter 每行 `key: JSON值`；坏行、缺收尾 `---`、
  JSON 坏、空 id 全部返回 null。id 优先 frontmatter/JSON，缺失才从 path 的 safeId 段推
  （`soul/<safeId>/index.md` 取目录名，不是 `index`）。参数顺序两种都认——契约写
  `(domain, path, text)`，仓库内调用点自然写 `(path, domain, text)`，两个 overload 就位。
- `repoListEntities(env, d)`：cutover 关返回 null；开但 status 不是 ready 或没有
  repo_full_name 时抛 `repoError()` 同款 code/status（`repository_not_installed` 409 /
  `repository_readonly` 409），和 `repoWrite` 完全一致。开且 ready：一次 `readTree` 快照，
  按域前缀过滤 blob（soul 只认 `*/index.md`，mcp 只认 `*.json`），逐个取 blob 解码，坏文件
  跳过。排序 memory 按 `updated_at` 降序（缺失排最后、同值按 id），其余按 id 升序。
- 缓存：模块级 `Map`，key = `repo_full_name|domain|commit sha`，只存解码后的行（从不存
  token/私钥），LRU 上限 32。`repoWrite` 后 commit 变了自然失效。另外影子索引的 commit 若
  与该域全部行的 commit 一致，就先查缓存，省掉一次 readTree（3 个请求）；读影子索引失败
  只吞掉自己，退回全量读取。
- `repoGetEntity(env, d, id)`：走 `repoListEntities` 的同一份快照再按 id 比对（优先精确
  匹配，其次 safeId 归一后匹配）。**选它的理由**：仓库被直接改过时以仓库为准，影子索引只是
  D1 辅助表、可能落后；按 id 直取 blob 只省掉第一次遍历，却要多一条「索引与仓库不一致」的
  路径。同一 commit 上第二次 get 就是纯内存。cutover 关返回 undefined，没找到返回 null。
- 429：`gh()` 对读请求本来就重试 2 次，这里再按 `retry-after`（封顶 5 秒）等一次；仍失败
  就抛原错误——一次列表是几十个 blob，不能因为一个 429 让整张表消失。

## 4. 字段补齐清单（先看了调用方，再定）

| 域 | 调用方实际读的 | 补齐 |
| --- | --- | --- |
| memory | `memoryPublic()` 无条件读 id/title/scope/content/source/tags_json/group_id/pinned_at/weight/ai_state/ai_summary/kind/agent_name/expires_at/invalidated/supersedes_id/last_accessed_at/access_count/ai_pending_at/version/created_at/updated_at，`deleted_at` 存在才输出 | `deleted_at:null`、`invalidated:0`（frontmatter 有则归一成数字，`true/false` 也认）、`tags_json:"[]"`、`version:1` |
| soul | `soulSummary()`/`soulDetail()` 读 id/agent_name/version/created_at/updated_at + content | content 取正文；`version:1` |
| skill | `skillSummary()` 读 id/name/description/**source**/status/version/used_by/group_id/updated_at | `source:null`、`tags_json:"[]"` |
| mcp | `registry.toPublic()` 读 status/tags_json 等 | `status:"active"`（JSON 无 status 时）、`tags_json:"[]"`；不加 content |

`ai_state`/`ai_summary`/`weight` 等**不补**：`memoryPublic` 对它们本来就有 `??`/`||` 兜底，
凭空补 0 或 "none" 反而会改响应形状。

## 5. 超出简报的三处发现（都在本线文件内，请协调员确认）

1. **GitHub tree 的分享式编码**：较大仓库的 `GET /git/trees?recursive=1` 不再给
   `tree[].path`，而是顶层 `dirs[]`/`names[]` + `bulk[]`。原 `treeBlobs` / `readDataBlob` 只读
   `tree[].path`，这种响应会解析出**零个文件**——正好是「切读开着但读到空表」的同一种形态。
   新增 `treeEntries()` 两种都认，`treeBlobs` / `readDataBlob` / 列表都改走它。纯增量，对
   非编码响应行为不变。
2. **记忆墓碑的 deleted_at 从没被编码进文件**：`encodeEntity` 的 memory 字段表没有
   `deleted_at`（导出 SQL 过滤了墓碑，所以导出侧不炸），但 `repoDelete` 是物理删除，于是切读
   后一部被删/被取代的记忆就是"活的"。现在 `repoWrite`/`migrateRepo` 先把记忆行过一层
   `memoryEntityRow`（补 `deleted_at:null`、`invalidated:0`），`encodeEntity` 仅在
   `deleted_at` 有值（墓碑）时追加这一个键。活记忆文件逐字不变（既有导出用例照过）。
3. **切读后列表不再有 D1 的 WHERE 兜底**：记忆列表在 D1 老路只看活记忆（未删除、未失效、
   未过期）。`repoListEntities("memory")` 现在按 `listMemories` 默认视图同样过滤，否则墓碑、
   失效版本、过期记忆会借切读复活。代价是列表里只有活记忆——如果线 B/C 有「增量同步/墓碑」
   路径需要看墓碑，请经 `decodeEntity`/`readRepoFile` 直读，不要放开列表过滤。

## 6. 验证

```
$ node --experimental-transform-types scripts/repo-storage-vectors.mjs
repo-storage vectors: 66 passed, 0 failed

$ node scripts/check.mjs
check passed
```

新增用例覆盖（全部用既有 `fakeRepo` + 内存 D1 harness）：

- 切读四域 + 旧表全空/不建 → 四域条数与字段正确，含正文 content，并直接喂
  `memoryPublic`/`soulDetail`/`skillSummary` 不崩、mcp 无 content 键；
- 切读关 → list 返回 null、get 返回 undefined，且一个 GitHub 请求都不发；
- cutover 开但 `app_configured`/`installed_unselected`/`shared_readonly`/`error`/无
  repo_full_name → 抛 `repository_not_installed`/`repository_readonly` 409，不是空数组；
- `repoGetEntity` 命中/未命中/safeId 归一；
- 记忆列表口径（墓碑、失效、过期不出现）；
- 坏文件跳过（无 frontmatter、坏行、裸 JSON 值、缺收尾、重复键、坏 JSON、非 JSON 数组、
  错前缀、子目录）不整表失败；
- 同一 commit 第二次 list 不重复取 blob，`repoWrite` 后 commit 变了自己重取；影子索引与
  分支头一致时连 tree 链都不读；
- cutover 判定认数组/对象/旧别名/坏值；
- encode→decode 四域往返、id 优先 frontmatter、两种参数顺序、各种坏格式返回 null；
- 墓碑文件带 deleted_at，活记忆文件不变（`repoWrite` 同路径）。

## 7. 遗留与风险

- 模块级缓存是每 isolate 一份，`repoWrite` 之后同一 isolate 的下一次读自然失效；**别的
  isolate** 最多在缓存预热里多留一会儿旧 commit 数据（影子索引 commit 已更新时不会命中）。
  Workers isolate 生命周期短，接受。
- 一次列表的请求数 = 4 + 命中文件数。记忆 24 条约 28 个请求，仍在单次 Worker 预算内，但没有
  分页；仓库涨到几百条时应改成分批/按需。
- 本线只做读路径；四个 MCP list / 面板 list 的**接线**在线 B/C，本线未改调用方。
- 未执行真实 GitHub 联网验证（只跑假仓库），也未部署。`tsc` 在本仓库无配置（wrangler 打包时
  才做类型检查），静态验证靠 `node --experimental-transform-types` 实际加载模块。
