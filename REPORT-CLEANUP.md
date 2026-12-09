# OpenMos 深度 Code Review 与简化重构报告

- 分支：`chore/deep-cleanup`（本地提交，未推送）
- 基线：`origin/main` @ `3b9a36e`（2026-12-09 查，已 fetch 确认最新）
- 范围：整个项目代码（main 无未提交代码、无在途分支需单独清理）
- 原则：零回归；不改 Worker 名/路由/域名/API/MCP 工具名/D1 表/迁移/cron；不新增依赖；不碰生产；文案含义与末尾句号规则不变

## 1. 扫描诊断：问题清单（按优先级）

1. **跨模块重复定义的工具函数（最高优先级，已处理）**：`rowsOf()` 在 16 个 `src/*.ts` 中逐字重复；hex 编码循环在 10+ 处重复；`newId()` 的 16 字节 hex 版在 6 个模块中逐字重复；`methodNotAllowed()` 在 13 个 `*-http.ts` 中逐字重复；`readBody()` 包装在 10 个 http 模块中重复（两种形态）；`mutationGate()` 在 5 个 http 模块中重复；`isMissingSchemaMeta()` 在 3 个模块中重复；`passwordCheckResponse()`、`diffTitle()`/`quoted()` 各两份；`VAULT_KEY` 读取逻辑在 5 处重复；6 个模块各自定义了完全相同的 `status` Error 子类。
2. **前端重复样板（已处理）**：`api()` fetch 包装在 8 个 `public/*.js` 中逐字重复（`common.js` 内部已有完全一致的 `agentApi` 却未导出）；`val(ctrl, name)` 在 4 个页面中逐字重复。
3. **死代码（已清理）**：见 §2.3。
4. **路由层标准流水线**（`method` 判断 + `mutationGate` + `readJsonBody` 三段式）在多个 `*-http.ts` 中重复出现——进一步抽象会增加间接层、降低可读性，**保留**，列入"建议后续再定"。
5. **长文件**：`src/mcp.ts`（2318 行）为 MCP 协议单一职责实现，`public/machines.js`（3839 行）为单页逻辑，均未发现职责混杂，**不拆分**（拆分收益低、引入 import 循环风险）。
6. **隐式状态机**：前端散落的 loading/error 布尔组合经核查均为局部、短生命周期，未发现非法状态组合；不动（改动风险高于收益）。
7. **防御性分支**：按红线区分——安全必需分支（跨站拒绝、会话门、权限门、凭据审计、2FA）全部保留，一处未动。

## 2. 实际做的精简

### 2.1 新建公共层（消融重复定义的归宿）

- 新建 `src/util.ts`（59 行）：`rowsOf`、`bytesToHex`、`newIdHex`、`isMissingSchemaMeta`、`StatusError`（6 个模块 Error 子类的公共基类）、`diffTitle`、`quoted`。
- `src/http.ts` 增加：`methodNotAllowed`、`readJsonBody`（统一 JSON 请求体包装，可选 `badFormatError` 参数以保留 vault/memory 原有"请求体格式不正确"文案）、`mutationGate`、`passwordCheckResponse`、`wrap(handler, fallback)`。
- `src/crypto.ts` 增加：`vaultKeyOf(env)`（VAULT_KEY 唯一读取入口，采用带 `?.` 的防御写法，覆盖原 5 处实现）。

### 2.2 逐模块替换本地重复为 import

- 16 个文件的 `rowsOf` → `import { rowsOf } from "./util"`。
- 10+ 处的 hex 循环 → `bytesToHex(bytes)`；6 个模块的 hex 版 `newId` → `newIdHex as newId`（**uuid 版 newId 保留原样**——ID 格式持久化在 D1，合并会改变行为）。
- 13 个 http 模块的 `methodNotAllowed` → `http.ts` 导出。
- 10 个 http 模块的本地 `readBody` 删除，统一调用 `readJsonBody(request, MAX_BODY_BYTES[, 文案])`；`backup-http`/`vault-http`/`memory-http` 的 `instanceof Response` 形态改为判别联合 `!parsed.ok`，局部变量名保持 `body` 指向 `parsed.value`，调用点其余代码零改动。`src/mcp.ts` 的 JSON-RPC 专属 readBody **未动**（协议契约，允许非 object、返回 JSON-RPC 错误码）。
- 5 个模块的 `mutationGate`、3 个模块的 `isMissingSchemaMeta`、4 个模块的 `wrap()`（61 个调用点补齐各自兜底文案，逐字不变）、2+2 处的 `passwordCheckResponse`/`diffTitle`/`quoted`、5 处 `VAULT_KEY` 读取全部收敛。
- 6 个模块的 Error 子类（CalError/ExtraError/MachineError/MisubError/SoulError/TaskError）改为 `extends StatusError {}` 一行空壳——**保留各自类名**，`instanceof` 关系与原先完全一致（未做跨类合并，避免 mcp.ts 错误归一化分支串味）。
- 前端：`common.js` 导出 `api`（内部 `agentApi` 重命名为 `api`）与 `val`；8 个页面删除本地 `api()`（共 188 处调用改为 `C.api(`），4 个页面删除本地 `val()`（91 处改为 `C.val(`)。`settings.js` 原版 `data && typeof data === "object" ? data : {}` 与公共版 `data || {}` 的差异：后端 `json()` 始终返回对象，实际无行为变化。

### 2.3 删除的死代码（删前均确认零调用，含 scripts/ 与 html 内联引用核查）

- `src/accounts.ts`：`findUserByUsername`、`findUserById`、`insertUser`、`updateUsername`、`ensureAdmin`、`setUserRole`、`setUserDisabledAt`（7 个 export 未被任何文件/scripts 使用）
- `src/backup.ts`：`openStoredTargetSecret`；`src/calendar.ts`：`localPartsToUtc`；`src/memory.ts`：`searchMemoriesAudited`；`src/ssh-probe.ts`：`bigIntToFixedBytes`；`src/totp.ts`：`isSealedTotpSecret`
- 前端：`agents.js` 的 `cssEscape`、`findAppGroup`；`machines.js` 的 `heartbeatText`、`serverBadge`；`mcp-skills.js` 的 `findLocalGroup`、`deleteLocalGroup`；`memory-soul.js` 的 `memoryFacts`；`settings.js` 的 `deviceText`
- 保留未删：`normalizeBase32`、`setVaultGuideEnabled`（被 `scripts/totp-vectors.mjs`、`scripts/vault-guide-vectors.mjs` 使用）。

### 2.4 规模

- 55 个文件变更（+ 新增 `src/util.ts`），净减 **690 行**（+591 / -1281）。
- `src/` 1267706 → 1259766 字节（-7.7 KB）；`public/` 2380696 → 2373440 字节（-7.1 KB）。
- wrangler bundle：1050.44 KiB → 1046.75 KiB（gzip 211.10 → 209.24 KiB）。

## 3. UX / DX / AX 提升

- DX：新增/修改入口集中在 `util.ts`、`http.ts`、`crypto.ts` 三处，后续改一处即可，消除了 16 份 `rowsOf` 漂移风险。
- AX：模块错误类型统一有 `StatusError` 基类，路由兜底统一走 `wrap`，新写 http 模块的样板代码从 ~15 行降到 3 行 import。
- UX：无用户可见变化（零回归基线），间接收益是更少的重复代码 = 更少的分叉 bug 面。

## 4. 验证结果（全部通过）

- `node scripts/check.mjs` → `check passed`
- `npx wrangler deploy --dry-run` → bundle 成功，`Total Upload: 1046.75 KiB / gzip: 209.24 KiB`，未部署
- `node --check` → `public/` 下全部 18 个 JS 文件通过
- `npx tsc --noEmit --strict --target es2022 --module esnext --moduleResolution bundler --skipLibCheck src/index.ts` → 错误集合与基线逐行一致（仅行号偏移），**零新增类型错误**（基线自带 31 条环境性报错：缺 workers-types、`cloudflare:sockets` 模块声明等，与本次改动无关）
- 本仓库无测试套件、无端到端测试，真实浏览器走查未做（环境限制），以上为全部验证手段。

## 5. 未做的项与原因

- 长文件拆分（mcp.ts / machines.js 等）：单一职责、拆分收益低且有循环依赖风险，未拆。
- 路由流水线三段式进一步抽象：会增加间接层，建议后续再定。
- 前端隐式状态机（loading/error 布尔组合）：局部短生命周期，未发现非法组合，不动。
- `vault-http`/`memory-http` 的"请求体格式不正确"文案与其余模块"请求格式不正确"未统一——统一会改变用户可见文案，违反零回归，保留。
- uuid 版 `newId`（extras/memory/vault/memory-proposals）未与 hex 版合并——ID 格式持久化在 D1，合并属行为变更。
- 权限/凭据/2FA/OAuth/备份/日历同步等红线区域：只做了纯移动（如 `vaultKeyOf` 收敛），逻辑一字未改。

## 6. 等 Roye 点头后才能做的事

推送 `chore/deep-cleanup` 分支、建 PR、合入 main、部署到生产（均未做）。

DONE-CLEANUP
