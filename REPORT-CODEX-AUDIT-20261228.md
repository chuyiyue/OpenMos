# OpenMos 普通缺陷检查与修复复核

基线 ab14da0。已读 REPORT-SWEEP-20261227.md 和 REPORT-DEPRECATED-CLEANUP.md。范围为全量 src TypeScript 严格检查、前端编译检查、相关功能代码复读及本地回归。未执行安全漏洞挖掘、攻击复现或全项目安全复审。下列数字仅计普通缺陷，按根因归组，位置为基线行号。

|严重度|位置|触发条件、证据与处置|状态|
|---|---|---|---|
|中|src/repo-storage.ts:519–523|到期核验后引用未定义的 fresh，TS2304，对账中断。改用本轮 verify 返回值，仅 ready 时进入对账。新增到期及随后跳过测试。|已修|
|中|src/agenda/countdown.ts:72–88|重复事件实例写入主 ID 后按实例 ID 回读，可能返回 500。统一查询、写入和回读 ID，测试实例与主事件复用同一记录。|已修|
|中|src/agenda/countdown.ts:106–112,230–237|重复事件从当前时刻前 24 小时选取实例，可能选中昨天，远期已结束系列还可能回落到首日。需明确当天已过时段、全天事件和已结束系列的展示规则，尚未验证全部情形。|待确认|
|低|src/memory-ai.ts:362–376|待处理记忆拆分只传四个参数，TS2554。补传 env，验证拆分和原文软删除。未验证外部 AI 服务。|已修|
|低|src/repo-storage.ts:219,248|D1 适配器直接返回数组时读取 results 会丢行。改用 rowsOf 兼容两种形态。|已修|
|低|src/agenda/countdown.ts:55–61,157–160|平年 2 月 29 日被日期函数顺延，空值还会被当作今天。校验日期往返，无效时不显示天数。测试平年、闰年和最终状态。|已修|
|低|src/agenda/reminders.ts:152|新增后回读可能为空，非空断言只作用于 Promise。等待后显式处理记录不存在，返回 404。未模拟并发删除。|已修|
|低|public/sidebar-boot.js:176–181|首帧倒序拼接且取浏览器本地星期，与正式图表相反。统一为 UTC+8 且今日在末尾。测试日界两侧，不涉及样式。|已修|
|低|src/agenda/countdown.ts:12、p0c-http.ts:151、providers/google.ts:144、src/ai-config.ts:178、avatar.ts:73、memory.ts:10、repo-storage.ts:258、settings-http.ts:118、soul-http.ts:72、env.ts:8、backup-zip.ts:55、backup-webdav.ts:116、registry-http.ts:409|严格编译发现重复或缺失声明、参数与返回结构不匹配。修正类型和参数构造，区分普通缓冲区与共享缓冲区，后者在头像响应时复制。|已修|

共 9 组，高 0、中 3、低 6，已修 8、待确认 1。安全风险未评级。

## 验证

- TypeScript 5.9.3 在仓库外安装。运行 `tsc --noEmit --target es2022 --module esnext --moduleResolution bundler --strict --skipLibCheck $(git ls-files 'src/*.ts')`，105 个文件，基线 33 条诊断，复查 0 条。
- Node 22.23.3 下 `node scripts/check.mjs` 与 `git diff --check` 通过。
- `node --experimental-transform-types scripts/<名称>-vectors.mjs` 共 11 组 603 项通过，失败 0。agenda-p0a 77、agenda-p0b 92、agenda-p0c 110、memory 37、repo-storage 70、repo-storage-ui 23、backup-restore 33、ai-assistant 38、vault-auth 72、usage-format 49、sidebar-days 2。
- 复读倒数日调用链后补修空值回退，重跑 agenda-p0c、严格编译与前端检查。侧栏测试在 VM 运行首帧标签逻辑，未实测浏览器。仓库使用模拟 GitHub 和内存 SQLite，未验证线上对账、真实云服务或生产迁移。未部署，未操作生产数据。

## 安全审计与修复（2026-12-28 追加）

Codex 完成普通缺陷部分后拒绝漏洞挖掘；安全审查由协调员三线只读审计完成，发现高危含登录限速空白变体绕过、跨源重定向凭据外泄、CloudMail 删邮箱越权、收集限速非原子、备份恢复预览不透明、Agenda OAuth 令牌先落库等，中低危含 CSRF 弱档、明文批量回显、出站无超时、前端 href 协议与属性未转义等。已知问题清单交 Codex @box3 落实防御性修复，执行中 workspace 额度耗尽，协调员接手验证：check 通过，cloudmail 256、collect 71、mcp-oauth 40、vault-auth 72、password-managers 67、ai-assistant 38、backup-restore 33、repo-storage 70、agenda p0a 77 p0b 92 p0c 110 p1 66 p2 41 dida365 75 全过。残留待确认：基础读放行既定策略、Soul 仓库直写待审草稿、PBKDF2 强度、DNS rebinding 可达性、备份预览字段级 diff 完整度需生产实测。
