# ADD-E 面板 AI 助手

分支 `task/addendum-e-ai-assistant`，基线 `ae51687`（task/cloudmail-mcp-move-accent）。未合 main、未部署。迁移 `0105_ai_assistant.sql`（0100–0104 已被并行线占用）。

## 做了什么

- **统一 AI 配置层 `src/ai-config.ts`**：全项目聊天类 AI 共用一份配置（`ai_config` 单行）。来源二选一：Workers AI（现有 `env.AI`，模型缺省 `AI_MODEL` 变量/内置默认）或自定义 OpenAI 兼容 API（地址/密钥/模型）。无配置行时按「启用 + Workers AI + 原模型」读，升级前行为不变。密钥 `enc1` 密封落库（VAULT_KEY），管理员读回全量可复制不打码；未配 VAULT_KEY 时拒绝存自定义密钥（不落明文）。保存当场试调用校验，通不过不落库、旧配置不变。出站纪律：只许公网 HTTPS（拒私网/回环/链路本地/`.local`/`.internal` 主机名与 IP 字面量、拒带账号密码的 URL）、单次超时、重定向不跟随、失败不重试。每日 token 上限（0 不限）与按天×用途用量累计（上游 usage 优先，缺失按字符估算）。
- **系统设置「AI 功能」页**（`/settings/system/ai`）：启用开关、来源、模型；自定义时地址+密钥（全量显示+复制）；温度/输出上限/每日上限折「高级」；近 14 天用量表（日期/用途/次数/Token）。
- **面板 AI 助手**：全站悬浮入口 + 抽屉对话（`public/ai-assistant.js`，shell 加载，登录页无 shell 不出现）。工具白名单服务端强制：只读 `panel_overview`/`memory_search`/`memory_recent`/`mcp_list`/`settings_read` 直接执行；写 `memory_create`/`cron_interval_set` 只生成确认卡，管理员点确认才执行，确认时重新校验参数，卡片一次性、10 分钟过期。删除/轮换/权限类操作不在白名单，模型点名即拒。工具协议为 JSON `{reply, tool}`，Workers AI 与自定义来源同一套，不依赖各家 function-calling。限速每分钟 10 条、单条 4000 字、上下文最近 20 条、工具轮次上限 3。审计走 `user_ops`，只记工具名与参数键名，内容/密钥不入日志。对话历史落库，可看历史/新对话/清空，cron 清 90 天前对话与过期确认卡。
- **UI**：共用令牌与组件（switch/segmented 口径、按钮），中性灰强调，移动抽屉全宽可用，文案最短。

## AI 用途盘点（整合结果）

| 用途 | 原位置 | 原配置 | 现在 |
|---|---|---|---|
| 记忆拆分+打标（pending 补全） | `src/memory-ai.ts` splitAndTag | env.AI + AI_MODEL | 统一层，purpose=`memory_split`，温度固定 0 |
| 记忆单条/批量补标 | `src/memory-ai.ts` suggestTags | 同上 | 统一层，purpose=`memory_tag` |
| 记忆摘要提案（cron） | `src/memory-ai.ts` summarizeMemory | 同上 | 统一层，purpose=`memory_summary` |
| 记忆 ai_summary 旁路 | `src/memory.ts` generateMemorySummary | 同上 | 统一层，purpose=`memory_summary` |
| 标签合并/收敛 | `src/memory-ai.ts` askMergeMapping | 同上 | 统一层，purpose=`tag_merge` |
| MCP 服务打标+摘要 | `src/registry.ts` runTagJob/considerAi | 同上 | 统一层，purpose=`mcp_tag`；停用时 ai_status=skipped |
| 记忆向量嵌入+语义检索 | `src/memory-vector.ts` embedTexts（bge-m3 + Vectorize） | env.AI 固定模型 | 仍固定 Workers AI bge-m3（索引 1024 维，换嵌入模型存量向量失效），只受统一总开关管 |
| 面板 AI 助手 | 新增 | — | 统一层，purpose=`assistant`，温度跟配置 |

旧分散配置已删：各调用点不再直连 `env.AI.run(resolveAiModel(env))`；`AI_MODEL` 变量降为未保存配置时的缺省模型。后台结构化任务温度固定 0（不跟助手温度），max_tokens/超时保持各用途原值。停用总开关后：聊天类调用返回 null 走既有降级（pending 保留、打标 skipped、摘要放弃），嵌入一并停、检索退纯词法。

未发现其它 AI 用途：日程/收集/通知/网关（模型网关是转发与用量统计，不调用模型）均无模型调用。

## 顺手小项

- Agent 轮换文案统一「轮换令牌」：`public/common.js` 高级管理确认按钮、`public/agents.js` 卡片菜单/确认标题与按钮（原「轮换密钥」/「轮换」）。
- 移动顶栏统一：第一行网格 菜单+标题+切换条最右（切换条横滚不换行），顶栏定高 64px，有无切换条同高同位；第二行 `.page-head` 搜索+功能按钮成组同行不换行（`public/css/shell.css`、`public/css/pages.css`）。
- 小部件 Token 用量不展示数据：根因是前端字段路径错。接口返回 `{stats:{data:{stats:{totalTokens}}}}`，`public/shell.js` 读的是 `usage.data.stats.totalTokens`（恒 undefined → 显示 —）。tokens.ci 账号 chuyiyue 接口实查有数据（totalTokens 约 5.1B），账号/缓存/接口均正常。已改正确路径。

## 验收

- `node scripts/check.mjs` 通过。
- `node scripts/ai-assistant-vectors.mjs` 33/33：配置校验（私网/回环/HTTP 拒）、enc1 落库且全量读回、保存当场校验失败不落库、工具白名单（删除/轮换不在表）、写确认卡（未确认不执行/确认执行/不可重放/拒绝不执行）、只读直执行、表外工具被拒、用量记录、旧用途回归（打标/拆分/嵌入）、总开关停用降级、90 天历史清理。
- `node scripts/memory-vectors.mjs` 37/37、`node scripts/gateway-usage-vectors.mjs` 54/54，无回归。
- 截图 `shots-add-e/` 8 张：AI 设置页 + 助手抽屉（含确认卡），桌面/390 × 浅/暗；几何断言面板可见、用量 3 行、确认卡存在、横向溢出 0。截图为本地静态服务 + mock API 真渲染（未连生产）。

## 注意

- 部署时需应用迁移 0105；未应用前配置读缺省、助手接口会因表不存在报错，但既有 AI 用途不受影响（配置读失败回缺省）。
- 自定义来源下后台任务也走自定义 API；嵌入仍走 Workers AI，账号需保留 AI 绑定与 Vectorize。
- 助手写工具目前只有新建记忆与定时频率两项；扩工具时往 `AI_TOOLS` 白名单加并标 write，确认卡流程自动适用。
