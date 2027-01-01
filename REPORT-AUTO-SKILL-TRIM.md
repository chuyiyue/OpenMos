# OpenMos 对接 Skill 精简、面板用户名动态注入与 Agent 概览入口迁移报告

2027-01-01。基线 `origin/main` `edb7a9f`，分支 `task/auto-skill-trim-overview`，无新数据库迁移（现行最大迁移仍为 `0111_groups_scope_skills_api.sql`）。按令不部署生产、不动保险库重复 InstaBox Key。

## 一、改动文件

- `src/auto-skill.ts`：精简全文与 `initialize.instructions` 摘要渲染模板；移除写死 `Roye`、双域名清单、生成时间戳、`BUILD_ID`/版本号、工具总数与各域计数、逐工具必填参数展开；接入 `accounts.ts` 动态解析面板用户名并兼容已落库旧草稿；精简面板 AI 提示词 `generateMcpCapabilitiesBrief` 去工具计数；指纹保留内部 `build_id` 与用户名/规则摘要。
- `src/account-http.ts`：管理员更新显示名称（`/api/account/profile`）保存 `profile_username` 后自动触发 `autoRegenerateSkills`，已生成全文即刻跟随新名字。
- `src/mcp.ts`：`skills_get` 过期提示文案同步指向面板 Agent 概览或系统设置「对接 Skill」。
- `public/common.js`：Agent 管理弹窗中将「对接 Skill」状态与生成/复制胶囊按钮从「高级」页签整块迁移到「概览」页签，删除高级区旧入口；长说明收进 `ⓘ` 气泡（无句号尾缀、无卡套卡、无板块标题、生成过程原地更新不顶移顶部状态行）；保存权限后同步刷新概览对接 Skill 状态；修复共享 `ⓘ` 气泡在原生顶层 `<dialog open>` 内挂载到当前弹窗，确保窄屏与桌面弹窗内气泡正常浮现且不越界。
- `public/auto-skill-settings.js`：系统设置「对接 Skill」页说明文案从「高级区」同步改为「概览」，长背景说明收进 `ⓘ` 气泡。
- `scripts/auto-skill-vectors.mjs`：由 41 条扩展至 99 条断言，全量覆盖文本精简、去易变值、动态用户名三级回退与改名跟随、旧草稿定点替换不改手写规则、触发索引优先截断（`a8d757f` 语义）、工具名与 `tools/list` 逐名一致及 Agent 概览/高级区入口结构。
- `shots-skill-trim/`：Agent 概览新入口与高级区无旧入口 1280/390 × 浅/深共 8 张截图。

## 二、精简前后字数对比（同一标准夹具：全静态工具 + 2 个 Agent + 1 条带触发条件外部 Skill）

| 产物 / 片段 | 精简前（字） | 精简后（字） | 缩减幅度 | 说明 |
| --- | ---: | ---: | ---: | --- |
| 全局版全文（`openmos-对接`） | 5,534 | 2,125 | -61.6% | 去版本/时间/双域名/计数/参数展开，保留触发条件、规则层、工具读写名、权限裁剪、资源、Skills 索引、过期声明 |
| 全权限 Agent 全文（`openmos-对接-Full`） | 5,799 | 2,325 | -59.9% | 与同 Agent `tools/list` 工具名集合逐名相等 |
| 受限 Agent 全文（`openmos-对接-Limited`） | 2,830 | 1,290 | -54.4% | 合并展示已授权域与无权限域（不要尝试调用），消除逐行重复套话 |
| 全权限 Agent 握手摘要（`initialize.instructions`） | 1,598 | 919 | -42.5% | 预算上限由 2,000 字收紧至 1,200 字；保留 `规则 → Skills 索引 → 可用工具` 优先截断顺序与未生成提示 |
| 受限 Agent 握手摘要（`initialize.instructions`） | 847 | 576 | -32.0% | 无 `skills.read` 不含 Skills 索引，仅列已授权域代表工具 |
| 规则层默认草稿（`DEFAULT_SKILL_RULES`） | 303 | 184 | -39.3% | 去写死 `Roye`，保留查记忆、高危确认、最小读凭据、完整句汇报 |
| 面板 AI 助手 MCP 能力简报 | 143 | 86 | -39.9% | 动态列出覆盖功能域与 CloudMail，移除「共 N 个 / 某域 N 个」计数 |

## 三、用户名来源与已落库旧规则层处理

1. **用户名动态来源（零平行存储，直接复用 `src/accounts.ts`）**：
   - `resolveOwnerName(db)` 按优先级读取：
     1. `getProfileUsername(db)`（`schema_meta` 表 `key = 'profile_username'`，非空优先）；
     2. `listUserRecords(db)` 中未停用管理员账号的 `users.username`；
     3. 两者皆空时回退中性称呼 `面板管理员`。
   - `initialize.instructions` 每次握手现读 D1，管理员改名后下一次握手立即跟随；全文生成（手动生成或通过 `/api/account/profile` 修改显示名触发 `autoRegenerateSkills`）同步更新，且 `ownerName` 纳入规则指纹，改名未重生成时状态会准确标为过期。

2. **旧规则层草稿兼容（不新建迁移、不篡改用户手写原文）**：
   - **未手改过的 `0110` 初始种子**（`skill_rules.updated_at === 0` 且内容与 `0110_auto_skill.sql` 初始草稿一致）：`readSkillRules` 在读取层自动映射为精简后的中性 `DEFAULT_SKILL_RULES`，设置页打开「编辑规则层」亦直接呈现无 `Roye` 的新草稿。
   - **用户曾保存过的规则行**（`updated_at > 0`，例如在旧草稿基础上增改过自定义条款）：数据库原样保留不回写篡改；生成全文与握手摘要时经 `sanitizeLegacyRulesOwner(content, ownerName)` 仅将残留的词边界 `\bRoye\b` 定点替换为当前动态用户名（或 `面板管理员`），用户手写的其余所有规则语句一字不改。

## 四、每 Agent 入口迁移与界面规范

- **单一入口归位**：每个 Agent 专属对接 Skill 从 Agent 弹窗「高级」页签整块移入「概览」页签 `<dl class="kv">` 底部空白处，配同排全胶囊按钮（`生成对接 Skill` / `重新生成`、`复制对接 Skill`）；「高级」页签旧状态行与旧按钮组彻底移除，仅留 `停用`/`启用`、`令牌`、`删除`。
- **全局与板块边界保持**：系统设置 `/settings/system/auto-skill` 全局管理与规则层入口保留；面板 Skills 板块（`/api/extras/skills`）仍排除 `source='auto'` 生成产物；MCP `skills_list`、`skills_get`、`initialize.instructions` 行为保持不变。
- **全站视觉规范**：无卡套卡（`nestedCards = 0`）、无额外板块标题（`sectionHeadings = 0`）、状态文案简洁单行且末尾不加句号、长说明全部收进 `ⓘ` 气泡、生成操作原地更新状态与 Toast 提示而不撑开顶部状态条挤压布局。

## 五、验证结果

- **前端静态与暗色令牌校验**：`node scripts/check.mjs` 通过（7 个 CSS + 暗色令牌一致性 + 29 个 JS 编译全绿）。
- **对接 Skill 专项向量**：`node --experimental-transform-types scripts/auto-skill-vectors.mjs` **99/99 全部通过**（覆盖：默认草稿与生成全文/摘要不含写死 `Roye`、`users.username` 回退、`profile_username` 优先与改名动态跟随、旧草稿 `Roye` 替换且保留手写规则原文、不含 `BUILD_ID`/生成时间/工具计数/写死双域名、含触发条件/权限裁剪/过期声明/`skills_get` 路径、工具名集合与同 Agent `tools/list` 逐名一致、摘要 `≤ 1200` 字上限与超长时触发索引优先于工具名截断、Agent 概览含入口且高级区无旧入口、面板 Skills 排除 `auto` 而 MCP `skills_list` 保留、删产物不自动复活）。
- **相关回归向量**（均带 `--experimental-transform-types` 运行真实源码 + `node:sqlite`）：
  - `scripts/perm-vectors.mjs`：**213/213 通过**
  - `scripts/mcp-oauth-vectors.mjs`：**40/40 通过**
  - `scripts/cloudmail-vectors.mjs`：**269/269 通过**（0 failures）
  - `scripts/repo-storage-vectors.mjs`：**70/70 通过**（0 failed）
  - `scripts/cutover-panel-vectors.mjs`：**40/40 通过**（0 failed）
  - `scripts/ai-assistant-vectors.mjs`：**38/38 通过**
- **截图与几何校验**：
  - `layout-harness.mjs` 跑 `agents,settings-auto-skill,mcp-skills` × `1280/390` × `light/dark`：**问题 0 条**。
  - 专项截图与几何断言落盘 `shots-skill-trim/`（8 张：`agent-overview-{1280,390}-{light,dark}.png` 与 `agent-advanced-{1280,390}-{light,dark}.png`），逐张核验横向溢出 `0px`、弹窗与顶层 `ⓘ` 气泡均在视口内、胶囊圆角与同行按钮等高、无元素重叠或文字裁切、高级区 `auto-skill` 节点数为 `0`。

## 六、残留与说明

- 按指令未执行生产部署（集成与部署交协调员统一执行）。
- 按指令未清理保险库内重复 InstaBox Key。
- 未回退任何基线特性（`edb7a9f` 分组 `scope` 约束、云主机密钥返回、邮箱范围、全站卡片点击与胶囊按钮规则均完好保留）。
