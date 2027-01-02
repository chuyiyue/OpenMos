# DONE：去掉 Soul，记忆迭代为共享信息库（2027-01-02）

实施：Codex @ box3（额度在收尾前耗尽，协调员接手验证/提交/合并/部署）
基线：main a9b052f（生产 27.01.02.7）

## 归档（协调员，删除前完成）
- 配置仓 chuyiyue/openmos-config（HEAD 64de769）：memory 24 文件、soul 2 文件，打包 hwsg /root/backups/openmos-memory-soul-archive-20270102.tar.gz（16 KB，sha256 dc61ddd23e07a73f58228175ff666ad0aee07a626d4b19cba1f6df2d4d4e6cee，双端校验一致，包内计数 24/2）
- 生产 D1 hivemos 整库导出（83 表，排除 FTS 影子表）：hwsg /root/backups/hivemos-pre-shared-info-20270102.sql（1.2 MB，600，sha256 710c70d0d408976afecd1934d13cab3912ebe08d09c7f58de03493bba64f3274，含 memories 24 行、souls 2 行）
- openmos-config 仓库文件未删，留作归档；同步逻辑停写 memory/soul 两域，Skill 同步不变。GitHub 存储/App 绑定去留未定，未动。

## 删除
- Soul 整功能：src/soul.ts、src/soul-http.ts、MCP soul_* 工具、权限域 soul 与 advanced soul_other、自动生成 Skill 的 Soul 段、repo-storage soul 域、备份 soul 部分、侧栏/页面入口
- 记忆旧功能：src/memory.ts、memory-http.ts、memory-ai.ts、memory-jobs.ts、memory-vector.ts、public/memory-soul.html/js、MCP memory_* 工具、wrangler.jsonc 的 MEMORY_VECTORS 绑定、记忆 cron、repo-storage memory 域、备份 memory 部分
- 迁移 0114：DROP memories、memories_fts（及触发器）、memory_vectors、memory_proposals、memory_audit、memory_groups、souls、soul_sections、soul_section_drafts、soul_versions、soul_audit
- grep -rniE "soul|memory_" src public scripts 无残留（历史 migrations 不改）

## 共享信息库
- D1 表 shared_info（迁移 0114）：id、title、body、tags（JSON 数组）、category、pinned、updated_by、created_at、updated_at；索引 (pinned DESC, updated_at DESC)
- 面板：侧栏「共享信息库」单入口；增删改查、搜索（标题/正文/标签）、分类/标签筛选、置顶切换；置顶在前、更新时间倒序；条目展示标题、正文、标签徽章、更新者、更新时间。页面无解释性注释、无面包屑副标题，删除走统一确认弹窗
- 面板 API：/api/shared-info CRUD + 搜索，管理员会话鉴权，updated_by 记面板用户名
- MCP 工具：shared_info_list / shared_info_get / shared_info_upsert / shared_info_delete，updated_by 记 Agent 名
- 权限：新域 shared_info；读进 BASIC_READ_DOMAINS（joined Agent 默认放行）；写走 shared_info.write。旧 memory 授权在解析时映射为 shared_info（permissions.ts applyObject），已授权 Agent 不丢权限、不扩大范围
- 自动注入：置顶全文（单条截断）+ 其余摘要（标题+标签+一句）注入自动生成 Skill「共享信息」段与 MCP initialize.instructions；注入段总量 ≤2000 字符，超限保置顶、摘要截断并注明余量可用 shared_info_list 查；Skill 指纹含共享信息内容哈希，条目增删改后自动重生成，握手现读
- 备份导出/恢复纳入 shared_info，移出 memory/soul

## 验证（协调员复跑）
- node scripts/check.mjs 通过
- shared-info-vectors 通过（CRUD/搜索/置顶/权限/注入限长/握手含共享信息/Skill 指纹变化）
- auto-skill 103、repo-storage 58、backup-restore 33、ai-assistant 33、addendum-b、vault-2fa 19 全部通过
- 截图 acceptance-shared-info/：1280/390 × 浅/深 4 张（有数据态，含置顶），侧栏无 Soul/记忆入口

## 残留/未决
- Cloudflare Vectorize 索引 openmos-memories 本身未删（绑定已移除），去留待定
- openmos-config 仓 memory/、soul/ 文件与 GitHub App 绑定保留归档，去留待定
