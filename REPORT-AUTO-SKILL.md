# OpenMos 自动生成对接 Skill 报告

2027-01-01。Roye 令用 Gemini（agy Pro @box1）实施，agy 额度在后端大半完成后耗尽（box3 agy 同样耗尽），收尾协调员审查 WIP、补齐前端与向量后集成部署。五项决策按推荐项：全局 + 每 Agent 各一份、状态变化自动重生成、规则层先放草稿、面板 AI 提示词工具清单换生成器输出、一期只做 instructions + 落库。

## 改动

- 后端（Gemini WIP，分支 task/auto-skill-gemini）：迁移 0110（skills.trigger、skill_generations、skill_rules 草稿初始）；生成器 src/auto-skill.ts（读 TOOLS + tool-permissions + D1 注册表/API/CloudMail/Skills，纯读派生、零出站、不写令牌）；initialize.instructions 按 Agent 权限现生成摘要（≤2000 字，无 skills 读权限不含索引，失败降级固定说明）；产物落 skills 表 source=auto 并经 repoWrite 同步仓库 skills/<id>.md（frontmatter 含 trigger，仓库不可用降级只写 D1）；过期指纹（BUILD_ID/工具/权限/资源/规则/Skill 索引）与自动重生成钩子（规则、权限、注册表、API、CloudMail、Skill 增删改）；skills_get 过期带 stale 标记；失效工具引用扫描只标不改文；面板 AI 提示词工具段换生成器输出；备份清单加 skill_generations 与 skill_rules；管理端接口 /api/auto-skill/status、/agent/:id、/generate、/rules。
- 前端（收尾补齐）：Skills 页签顶部对接 Skill 面板（状态徽章、上次生成时间、份数、过期原因、失效引用红条、各 Agent 行预览/复制、生成对接 Skill 主按钮、预览全局版、编辑规则层）；详情预览弹窗（全文、复制、下载 SKILL.md、重新生成）；规则层编辑弹窗（保存自动重生成、恢复草稿、清空带确认）；生成产物卡片带「自动生成」标签与触发条件，详情只读预览可复制/下载/重新生成/删除；手写 Skill 编辑表单加触发条件字段，卡片与详情显示失效引用；Agent 高级区一行对接 Skill 状态与生成/复制入口（与接入地址并列）。
- 向量与验收脚本：新增 scripts/auto-skill-vectors.mjs（37 条）；layout-harness 加对接 Skill mock（状态接口、Agent 状态、自动生成卡片种子）；顺手修 cloudmail-vectors 夹具漏 0109 迁移（存量失败，非本线回归，补后 269 条全过）。

## 验证

- node scripts/check.mjs 通过。
- auto-skill-vectors 37/37：生成落库三份、生成工具名与同 Agent tools/list 逐名相等、instructions 注入与裁剪、规则层自动重生成、权限/注册表/版本过期原因、skills_get stale 标记、失效引用扫描、frontmatter trigger、删除产物不复活。
- 相关向量：perm 213/213、cloudmail 269/269、mcp-oauth 40/40、repo-storage 70/70（均 --experimental-transform-types，mcp.ts 依赖链含参数属性语法）。
- 截图：layout-harness mcp-skills + agents，1280/390 × 浅/深，问题 0 条；另截 Agent 高级区、预览弹窗、规则层弹窗人工核对无溢出。
- 生产核实见集成部署记录（BUILD_ID、两域名 health/登录页、MCP initialize instructions 实测）。

## 残留

- 二期 prompts/resources 按决策未做。
- 生成产物删除后自动重生成不复活，须手动点「生成对接 Skill」重建（有意设计）。
- 保险库重复条目按令未清理。
