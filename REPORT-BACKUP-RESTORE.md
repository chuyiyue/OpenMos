# OpenMos 备份恢复线报告（2026-12-26）

分支 task/backup-restore，基线 main a688d91。只合 main 不部署，部署等 Roye 点头。
执行：box2 Codex 工作版完成盘点/恢复核心/入口三提交后额度耗尽；box2 Grok 402、
box1 免费 Grok 撞 build 上限，退避停损、演练向量与本报告由协调员在 box1 收尾。

## 盘点结论

- 导出原有：`buildBackupPackage`（format `openmos.backup` v1，一实体一 JSON，
  机密只出 `enc1:` 密文）、GitHub/WebDAV(zip) 两目标、手动+定时执行、状态落
  `schema_meta` + `user_ops`。恢复入口为零；定时失败后每小时无限重试，无退避停损。
- 全部 70 条 migrations 应用后共 70 张表。导出/恢复共用列白名单
  `src/backup-schema.ts`（41 个板块，含 2026-12-22 后新域：CloudMail 连接与授权、
  Auth 连接、repo-storage 配置、凭据指引、Agent 头像、cron task 设置等），
  导出与恢复同源，不再两处维护列清单。
- 不导出（明示理由）：管理员 `users`（password_hash 不可逆，单独管理）、
  `sessions`/TOTP 票据与恢复码（会话类）、各 `*_audit`/`user_ops`/`vault_access_log`
  （日志）、`memories_fts*`/`memory_vectors`/`repo_shadow_index`（派生索引）、
  `agenda_oauth_tokens`/`agenda_oauth_states`/`agenda_sync_state`（OAuth 会话与同步状态，
  恢复后重新授权）、`rate_limits`/`misub_snapshots`/`memory_proposals`（运行态）。
- 导出但恢复跳过（计划里逐板块给理由）：提醒任务/投递记录/站内提醒（系统重新生成或
  历史日志）、日程订阅（缺令牌摘要，重新创建）。

## 恢复设计

- 入口：设置 → 同步与备份 → 恢复备份，上传未压缩 ZIP（WebDAV 包格式）。
  `POST /api/backup/restore/dry-run|snapshot|apply`，管理员会话 + 跨站检查沿用现有门。
- 校验：manifest format/version、file_count 与板块 counts 对账、每文件 JSON 可解析、
  机密字段必须 `enc1:` 或空、未知板块/字段/路径拒绝、路径穿越拒绝、文件数与大小上限
  （4000 文件 / 8 MB）。校验不过整体拒绝，零写入。
- dry-run：只读比对，逐板块 insert/update/unchanged/skip/unreadable 计数与理由；
  逐个试解 `enc1:` 字段验 VAULT_KEY 匹配（明文不落日志不回面板），不可解的记录跳过并警告。
- 确认门：apply 必须带 dry-run 的确认码（包内容+目标库状态+计划的 SHA-256），
  包或库变了确认码失效（409）。面板强制先下载恢复前快照才可确认恢复。
- apply：合并语义按主键 upsert，目标库独有行保留（删除式恢复不在本线）；
  单次 `db.batch` 原子提交，事务内状态守卫复核目标库未被并发改动，失败整体回滚；
  恢复前快照摘要与结果落 `schema_meta` + `user_ops`。回滚 = 把快照当新备份再恢复。
- 必填摘要重建：`agents.token_hash` 由 token_enc 解密后 SHA-256 重建，
  `vault_totp.secret_hash` 由 secret_enc 重建；无可用凭据的记录跳过并明示。
  日程 OAuth 账户身份变更拒绝套用旧令牌，新增账户置为待重新授权。

## 自动备份退避/停损

- 定时失败记连续失败次数与下次可尝试时间（`schema_meta`），退避 1h→2h→4h→8h→16h
  （封顶 24h）；连续失败 5 次自动停损，不再每小时敲目标，操作日志明示。
- 手动备份成功、改自动备份设置、保存备份目标都会清零恢复；手动 run 不受退避限制。
- 状态进 `GET /api/backup`（consecutive_failures/next_attempt_at/auto_stopped_at，
  next_due_at 含退避），面板「下次自动备份」显示退避/停损原因。

## 演练结果

`node scripts/backup-restore-vectors.mjs`：node:sqlite 内存库应用全部 70 条
migrations，种夹具 → 导出 → zip 往返 → 改坏副本（删条目/改 Agent/加独有行/改设置）
→ dry-run 零写入 → 错确认码拒绝 → apply 恢复逐项比对（含 token_hash 重建、
独有行保留、快照生成、操作日志）→ 再导出幂等零变更；负例五项
（版本/counts/明文机密/路径穿越/错 VAULT_KEY）全拒绝或警告；
退避向量（序列/到期门控/停损/手动清零/改配置清零）。**30 passed, 0 failed**。
回归：`node scripts/check.mjs` passed；`node scripts/backup-dryrun.mjs` 自查通过。
演练只在本地内存库，未连生产 D1，未部署。

## 未做事项

- GitHub 目标目录树直接恢复未做：恢复只支持 ZIP 上传（GitHub 备份需先下载为 ZIP，
  或用 WebDAV 包）。需要时再加拉取入口，须带超时与停损。
- WebDAV 旧包保留清理未做（GitHub 靠 git 历史）。
- 删除式（全量替换）恢复未做，合并语义已在面板与包 README 明示。
