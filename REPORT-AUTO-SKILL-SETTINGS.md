# 对接 Skill 入口迁移到系统设置

2027-01-01 Roye 纠正：面板对接 Skill 与 Skills 板块不是一个东西。对接 Skill 是面板按最新工具、权限与资源自动生成的接入说明；Skills 板块只存外部/手写 Skill 条目。

## 改动

- 系统设置新增「对接 Skill」分区（/settings/system/auto-skill，public/auto-skill-settings.js）：全局版状态与过期原因、生成/重新生成全部、预览全局版、复制全文、下载 SKILL.md、编辑规则层（保存/恢复草稿/清空）。每 Agent 专属版仍在该 Agent 高级区（public/common.js 原入口保留核对），设置页不重复每 Agent 完整管理。
- Skills 页签移除对接 Skill 管理区与生成入口，空状态文案不再提生成；生成产物（source=auto）不再出现在 Skills 列表、分组与计数：面板集合接口 /api/extras/skills 排除 auto（含仓库切读时 openmos-对接* 同步副本）、前端防御过滤、Skills 分组 member_count 排除 auto。数据不删，生成管线不变。手写 Skill 的失效引用标红保留。
- MCP 工具行为不变：skills_list 仍含对接 Skill（外部 AI 靠它发现、再 skills_get 取全文），skills_get 与 initialize.instructions 不受影响；仅过期提示与生成文案里的入口指向改到系统设置「对接 Skill」，skills_list 描述同步说明含对接 Skill。

## 验证

- node scripts/check.mjs 通过。
- auto-skill 向量 41 条全过（新增：面板集合不含生成产物、仍含外部 Skill、MCP skills_list 仍含对接 Skill）；cutover-panel 40、addendum-b、ai-assistant 38、perm 213、system-version 5 全过。
- layout-harness settings-auto-skill 与 mcp-skills 两页 1280/390 × 浅/深共 8 张截图，几何问题 0 条；移动端按钮行改 row-actions 换行后复验通过。
