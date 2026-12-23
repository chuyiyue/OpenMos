# 切读修复线 B：MCP 工具读/写路径

分支 `task/cutover-read-mcp`（基底 `main` 789f17f）。只改了 `src/mcp.ts`
（+1360 / −20），`src/repo-storage.ts` 一行没动：四个 cutover 函数按
`CONTRACT.md` 的签名 import，本地验证时用临时 stub（`/tmp/emit` 外的
harness 注入，未提交）。

## 1. 盘点清单

23 个工具，全部盘点；它们调用的 domain 函数（`memory.ts` / `soul.ts` /
`extras.ts` / `registry.ts`）只读不改。

| 域 | 工具 | 读/写 | 改造 |
| --- | --- | --- | --- |
| memory | `memory_list` | 读 | cutover 开走仓库行（scope / since / 分页 / live 过滤） |
| memory | `memory_search` | 读 | 仓库行上词法匹配 title / content / tags（见降级） |
| memory | `memory_get` | 读 | `repoListEntities` 定位 + 读审计 |
| memory | `memory_remember` | 写 | `repoWrite` 新建行 |
| memory | `memory_upsert` | 写 | id → 标题 + 作用域 → 新建，三段定位后 `repoWrite` |
| memory | `memory_delete` | 写 | `repoDelete`（trash 墓碑）+ since 增量回放 |
| soul | `soul_list` | 读 | 仓库行 + `soul_other` 过滤，`soulSummary` 同构 |
| soul | `soul_get` | 读 | 当前生效版全文；历史版本明确报不可用 |
| soul | `soul_update` | 写 | `repoWrite`，版本递增，409 冲突线形不变 |
| soul | `soul_patch` | 写 | 明确报错（仓库无分段数据） |
| soul | `soul_diff` | 读 | 明确报错（仓库无历史版本） |
| skills | `skills_list` / `skills_get` | 读 | 仓库行，id / name 定位，取用审计照旧写 `mcp_fetch_audit` |
| skills | `skills_create` / `update` / `delete` | 写 | `repoWrite` / `repoDelete` + `logOp` |
| mcp | `mcp_search` / `mcp_list` | 读 | 仓库公开字段，query / tag 过滤等价移植 |
| mcp | `mcp_get` | 读 | 公开字段取仓库，密钥字段按 id 从 D1 合并 |
| mcp | `mcp_create` / `update` / `delete` | 写 | 只写公开字段；`config_json` / `launch_config_json` 拒收 |
| 其他 12 个域 | agents / api / vault / calendar / tasks / machines / logs … | — | 不涉及仓库，未改 |

## 2. 每域做法

### 入口

`repoRowsOrNull(env, domain)` 是唯一入口：先 `repoCutoverOn`，关就返回
`null`（D1 路径一字不改），开就 `repoListEntities`；抛出的错误包成
`ToolError`，`handleMcp` 的 catch 转成 `toolResult(..., isError: true)`。

**修掉一个真实漏洞**：`handleMcp` 原来写的是 `return callTool(...)`，
在 `try` 里 `return` 一个 Promise 只是把它交出去、不 await，之后 reject 的
仓库错误会绕过 catch 直接抛给调用方（HTTP 500，而不是工具错误）。改成
`return await callTool(...)`，`tools/list` 同理。这是「仓库未 ready 时读
工具必须回工具错误」这条硬要求的实际落点，`scripts/cutover-mcp-vectors.mjs`
里 ``repo error surfaces as a tool error`` 一条正是抓它的。

### memory

- 行映射 `memoryRowFromRepo`：仓库列 + 缺失列按 D1 默认补（`ai_summary` /
  `pinned_at` / `weight` → `null`），`deleted_at` 由进程内墓碑覆盖层
  `repoMemoryTombstones` 提供（`repoDelete` 后 `since` 增量要能回放出墓碑，
  仓库里没有对应列）。
- `memory_list`：`DEFAULT_SCOPE` 缺省、`expires_at` 过期剔除、失效剔除、
  `since` 比较 `updated_at`（含墓碑 `deleted_at`）、排序键与 `MEMORY_READ_ORDER`
  一致、游标仍是 base64 偏移。响应仍走 `memoryPageResult` /
  `memoryBrief` / `memoryPublic`。
- `memory_search`：词法匹配 title / content / tags，大小写不敏感，其余分页
  与响应形状同 `memory_list`。**降级**：D1 的 FTS + 向量混合检索在仓库里没有
  对应物（向量索引绑的是 D1 记忆 id），所以只做文本匹配。
- `memory_remember`：id `mem_` + 24 hex（与 `createMemory` 同规则）、
  `source: "mcp"`、`version: 1`、标题按内容截断、同名重试最多 20 次加
  「（n）」后缀，成功后写 `memory_audit`。
- `memory_upsert`：按 id → 标题 + 作用域（自己 → 全局）→ 新建。更新时
  `version + 1`、`created_at` 保留、软删行复活并记 `upsert_revive`。
  **取舍**：`weight` / `pinned` 是 D1 的列表列，仓库格式没有，请求里给出就
  明确报 `MemError`，不静默丢弃。
- `memory_delete`：`repoDelete` 落 trash 墓碑，返回删除前行并补 `deleted_at`。

### soul

- `soul_list`：`soulSummary` 同构；`soul_other` 读权限缺失时只返回自己名下
  那一份（与 D1 口径一致）。
- `soul_get`：当前生效版返回 `content` + `sections: null` + `core_memories`
  （`listCoreMemories` 仍读 D1，仓库没有核心记忆导出）；`version` 参数指向
  历史版本时明确报「仓库模式下只能读取当前生效版本」。
- `soul_update`：`repoWrite` 写全文，`version + 1`、`created_at` 保留；
  `expected_version` 不匹配与并发 UNIQUE 冲突仍走 `SoulError(409)` →
  `rpcError(-32002)`，线形与 D1 完全相同。首次写入以 `soul_` + 32 hex 建行。
- `soul_patch` / `soul_diff`：**明确报错**。仓库没有 `soul_sections` 导出，
  也没有版本历史内容；拿空基底拼全文、拿空文本算 diff 都会给出错误结果，
  所以宁可报错：patch 提示改用 `soul_update`，diff 说明历史版本不可用。
  D1 路径的 `soul_patch` / `soul_diff` 行为不变。

### skills

- `skills_list` / `skills_get` 用仓库行 + `skillSummary`，id / name 定位，
  `used_by` 语义照旧；取用审计仍写 `mcp_fetch_audit`（`server_id` = 技能 id）。
- `skills_create` 走名字唯一校验后 `repoWrite`；`skills_update` 支持局部
  更新（改名需给 `skill_id`）、`skills_delete` 用 `repoDelete`；两者保留
  `logOp`。

### mcp

- `mcp_search` / `mcp_list`：仓库行转 `ServerRow` 后复用
  `searchRepoMcp`（query / tag 口径照 `searchServers` 移植）。
  **降级**：`matched_tools` 恒为 `[]`——快照里的工具名不在仓库导出字段里。
- `mcp_get`：公开字段取仓库行，`config_json` / `launch_config_json` 按 id 从
  D1 `mcp_servers` 合并（`getServer`），合并后仍走 `registry.toPublic` 的
  等价实现与 `mcp_fetch_audit` 审计写入；D1 里查不到密钥时只返回公开字段，
  与现有错误口径一致。**密钥永不写仓库**。
- `mcp_create` / `mcp_update`：校验复用 `readServerInput` 的等价实现（该函数
  未导出），分组存在性、名字唯一性与 D1 路径同口径；写仓库的 `repoMcpRow`
  只取 `encodeEntity` 认的公开列。请求里给出 `config_json` /
  `launch_config_json` 时明确报错，不做静默丢弃。`mcp_delete` 用
  `repoDelete` + `logOp`。

### 写入门与审计

`repoWriteGate` 拦截保留：所有写工具在 `callTool` 入口照旧先过一次 gate，
未 ready 时回 409 `-32009`。`logOp` / `memory_audit` / `mcp_fetch_audit`
的调用点全部保留。

## 3. 降级与取舍

| 项 | 现状 | 理由 |
| --- | --- | --- |
| `memory_search` 检索 | 只做词法匹配 | 向量索引与 FTS 绑 D1 记忆 id，仓库无对应物 |
| `mcp_search` 的 `matched_tools` | 恒 `[]` | 工具快照不在仓库导出字段里 |
| `memory_upsert` 的 `weight` / `pinned` | 明确报错 | 仓库格式无这两列，不静默丢 |
| `soul_patch` | 明确报错 | 仓库无 `soul_sections`，空基底拼全文会丢段落 |
| `soul_diff` | 明确报错 | 仓库无历史版本内容，空文本算 diff 是假数据 |
| `soul_get` 历史版本 | 明确报错 | 同上 |
| `memory_list` 墓碑 | 进程内覆盖层 | `repoDelete` 后 `since` 增量需回放 `deleted_at` |
| `mcp_get` 密钥 | 仍读 D1 合并 | 密钥不进仓库；仓库行只存公开字段 |
| 缺列（`ai_summary` / `pinned_at` 等） | 补 D1 默认值 | 不猜，与 D1 默认一致 |

## 4. 验证

在 box3 工作树跑：

- `node scripts/check.mjs` → **check passed**。
- 本次针对 cutover 的向量脚本（`scripts/cutover-mcp-vectors.mjs` 同款，
  在 `/tmp` 下运行，未提交）：**26 passed, 0 failed**。覆盖 cutover 关时
  D1 路径不变、四个域的仓库读写、权限门（`soul_other`）、审计写入、
  `repoWriteGate`、仓库未 ready 时的错误转工具错误、`tools/list` 不变。
- `node scripts/repo-storage-vectors.mjs` → **52 passed, 0 failed**。
- `node scripts/vault-2fa-vectors.mjs` → 40 条检查全过。
- `node scripts/agenda-p0c-vectors.mjs` → 105 checks, 0 failure。
- `node scripts/agenda-p0d-vectors.mjs` → 63 checks, 0 failure。

既有脚本里 `cloudmail-vectors` / `system-version-vectors` /
`vault-auth-vectors` 在 Node 22 上直接跑 `src/*.ts` 会报
`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`（参数属性在 strip-only 模式不支持）。
stash 掉本次改动、回到 `main` 789f17f 后三条报错完全相同——**既有问题，
与本次改动无关**。

类型检查：用 `tsc 5.6` 对 `src/` 全量编译，`src/mcp.ts` 只报
`repo-storage` 三个尚未合入的导出（线 A 的 `repoCutoverOn` /
`repoListEntities` / `repoGetEntity`，签名以 `CONTRACT.md` 为准），
另有 `callCalendarTool` / `callTasksTool` 两处 6 参 vs 5 参的**既有**报错，
同样存在于 `main`。没有新增类型错误。

## 5. 遗留

- 线 A 的四个导出合入后，`src/mcp.ts` 的三个 import 报错会消失，无需改动
  本文件的调用方。
- `repoMemoryTombstones` 是进程内 Map，仅在单次 isolate 生命周期内回放
  墓碑；跨 isolate 的 `since` 增量若需要墓碑，得等仓库侧提供墓碑读取接口。
- `skills_get` 的取用审计依赖 `mcp_fetch_audit` 表结构，沿用现有表未新建。
