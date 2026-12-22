# CloudMail 直连改造报告（task/cloudmail-direct）

基底 `origin/main` a42680c。Roye 2026-12-22 22:53 决定出站中继不用了：CloudMail
接口本身要凭据、base 由管理员自己填，中继那一层多余。本分支去掉中继强制要求，
Worker 直接 fetch 管理员填写的 base，出站防护复用 Agenda 既有实现。

## 改了什么

- `src/cloudmail/transport.ts`
  - 删除 `cloudMailEgress()`（中继 fetcher）与 `egress_unavailable` 分支。
  - `cloudMailRequest()` 改为直连：出站走 `src/agenda/http.ts` 的
    `agendaFetchSafe()`（地址校验 + 手动逐跳跟随重定向），响应体走新增的
    `readBoundedBytes()`（1 MiB 上限），自带 6.5 s 请求超时。
  - 新增 `retry: false` 口径：CloudMail 不重试 429 / 5xx / 网络错误，由
    `cloudmail_audit` 的限速、并发与连续失败冷却决定后续行为（与改造前一致）。
  - `CloudMailError` 去掉参数属性写法，改成普通字段赋值（细节见"顺手修掉的"）。
- `src/cloudmail/service.ts`：删掉 `egress(env)` 包装，`testCloudMail` /
  `listCloudMailAddresses` / `callCloudMail` 的默认 `request` 直接是 `cloudMailRequest`。
- `src/env.ts`：删除 `CLOUDMAIL_EGRESS_URL` / `CLOUDMAIL_EGRESS_TOKEN` 两个绑定声明。
- `src/agenda/http.ts`（复用不是另写一套）
  - 新增 `readBoundedBytes(response, maximum)`；`readBoundedText()` 变成它的一层薄包装，
    Agenda 的订阅/CalDAV 行为不变（上限仍是 8 MiB）。
  - `AgendaFetchOptions` 加一个 `retry?: boolean`（默认开启）。`retry: false` 时
    "重试上限"就是 1：429 / 5xx / 网络错误当场按分类抛出，交给调用方自己处理。
- `public/mcp-skills-cloudmail.js`：新增 `ERRORS` 状态码 → 人话的翻译表，所有
  会显示 `data.error` 的地方改走它；出站失败现在说的是"连不上这个地址，检查域名和网络"，
  不再把 `network` / `timeout` 这类内部状态码直接甩给管理员。
- `scripts/cloudmail-vectors.mjs`：见下方"向量"。

## 删了什么

- `scripts/cloudmail-egress.mjs`（Node 出站中继，120 行）整文件删除。
- `src/cloudmail/transport.ts` 里的 `cloudMailEgress()` 与它的
  `x-cloudmail-destination` / `x-cloudmail-method` / `x-cloudmail-token` 转发头。
- `src/cloudmail/service.ts` 里的 `egress()` 包装函数。
- `src/env.ts` 里的两个中继绑定。
- 向量里对中继的断言（`publicIPv4` / `destination` / "中继拒绝私有地址" /
  "固定中继方法与路径"），以及 `CLOUDMAIL_EGRESS_URL/TOKEN` 的 fixture 配置。

全仓 `grep -i "egress\|中继\|relay"` 现在只剩：注释里说明"直连、不再需要中继"的
几句、向量里"未配中继仍可直连"的断言，以及 `machines.ts` / `providers.ts` 里
与本功能无关的 InstaBox egress IP 探活。管理员界面里原本就没有"需配置中继"类
提示文案（中继只是 Worker 绑定，界面上从来没露过），所以没有需要改的提示；
本次只把出站失败的说辞从状态码改成句子。

## 防护逐项核对（直连路径）

复用点：`src/agenda/http.ts` 的 `assertSafeHttpsUrl()` + `agendaFetchSafe()` +
`readBoundedBytes()`；CloudMail 侧另有 `cloudmail_audit` 的限速/并发/冷却与
`projection()` 的脱敏。

| 防护项 | 直连路径上的实现 | 核对方式 |
| --- | --- | --- |
| 仅 HTTPS | `assertSafeHttpsUrl` 拒绝非 `https:` | 向量：`http://fixture.example.com/api` 被拒；重定向跳到 http 被拒 |
| 仅默认端口 | `url.port && url.port !== "443"` 拒绝 | 向量：`:8443` 的 base 被拒；重定向跳到 `:8443` 被拒 |
| 无 userinfo | `url.username \|\| url.password` 拒绝 | 向量：`user:pass@` 的 base 与重定向都被拒 |
| 拒绝 IP 字面量 | `checkHost`：十进制、IPv4、IPv6、十六进制与点分编码 | 向量：`10.0.0.1` / `127.0.0.1` / `[::1]` / `2130706433` / `0x7f000001` 全拒 |
| 拒绝 localhost | `BLOCKED_HOSTNAMES` + `.localhost` / `.local` / `.internal` 后缀 | 向量：`localhost` / `mail.localhost` / `mail.internal` / `printer.local` 全拒 |
| 拒绝云元数据地址 | `metadata.google.internal` / `metadata.goog` / `instance-data`，169.254.0.0/16 由 IPv4 字面量规则拦下 | 向量：四个主机名 + `169.254.169.254` 全拒 |
| 重定向手动跟随、逐跳校验 | `agendaFetchSafe`：`redirect: "manual"`，每一跳重新 `assertSafeHttpsUrl`，上限 3 跳 | 向量：5 类恶意 Location 全被拦（且只出站首跳，没打到目标）；合法同站跳转被跟随，出站恰好 2 次 |
| 请求超时 | CloudMail 侧 `AbortController` + 6.5 s | 向量：读超时 → `timeout`，写超时 → `outcome_unknown`，事件循环未被拖死 |
| 响应字节上限 | `readBoundedBytes(response, 1 MiB)`：先看 content-length，再按实读字节封顶，超限立刻中止 | 向量：无声明长度的 2 MiB 响应 → `invalid_size` 且只出站 1 次；声明长度的超限响应同样被拒 |
| 按连接限速与并发 | `cloudmail_connections.max_rate` / `max_concurrent`，在 `begin()` 的准入 SQL 里判 | 向量：并发上限、每分钟次数上限各一组 |
| 连续失败冷却 | `failures >= 3` 后 `blocked_until = now + 60s` 且并发降到 1 | 向量：连续 503 三次后第五次 `unavailable_or_limited`，只出站 3 次 |
| 401 最多协调一次重登录，且只重放读 | `execute()` 里 `method !== "GET" \|\| admin` 直接抛；否则 `login(stale)` 一次后重放 | 向量：读请求重放序列 `my/loginUserInfo → login → my/loginUserInfo`；写请求 401 只出站 1 次 |
| 403 / 429 立即停止 | 403 → `forbidden`；429 → `upstream_rate` 并尊重 Retry-After 进入冷却 | 向量：403 立即停；429 立即停、下一次 `unavailable_or_limited`、`blocked_until` 按 120 s 前移 |
| 审计日志脱敏 | `cloudmail_audit` 只存 actor / operation / 状态 / 计数；`projection()` 剥掉密码与 JWT | 向量：库内不含密码、`fixture.jwt` 前缀、正文、收件地址 |

## DNS rebinding 残留风险（与 Agenda 一致）

Workers 的 `fetch` 在取到响应前拿不到 DNS 解析结果，所以直连路径**无法**像被删掉的
Node 中继那样"先 `lookup` 再钉住 IP 去连"。能保证的只有：主机名字形合法（非 IP
字面量、非 localhost/内网/元数据域名）、每一跳重定向都重新校验、协议与端口受限。
剩下的风险是：一个合法域名在管理员填它的那一刻解析到公网、在 Worker 真去连的时候
解析到内网地址（DNS rebinding）。这与 `src/agenda/http.ts` 头部注释里写明的 Agenda
局限**完全同款**，本次按指示不为它恢复中继。实际出口在 Cloudflare 边缘，触达不到
自建内网；真正敏感的目标（`169.254.169.254`、`metadata.*`、环回、内网字面量）已在
字形层面拒绝。

## 向量与回归

`node scripts/cloudmail-vectors.mjs`：**155 checks, 0 failures**（改造前该脚本在
Node 22 上根本跑不起来，见下）。新增/改写的断言：

- 直连口径：不配任何中继变量，完整调用照常成功；出站目标就是管理员填的 base；
  出站只带裸 JWT，不带任何中继头。
- 出站防护：16 个非法 base 全拒、5 类恶意重定向全拒且不打目标、合法跳转被跟随、
  响应体两种超限方式、读/写超时分类。
- 其余原有断言（17 操作、审批流、越权邮箱、限速并发、冷却、401/403/429、审计脱敏）
  全部保留。

全量回归（`node scripts/check.mjs` + 全部向量脚本）：

| 脚本 | 结果 |
| --- | --- |
| check.mjs（CSS 括号 + 全部 public JS 解析 + 暗色 token） | check passed |
| agenda-dida365 / p0a / p0b / p0c / p0d / p1 / p2 | 全绿 |
| cloudmail-vectors | 155 checks, 0 failures |
| cred-reveal / cred-reveal2 | 15 / 10 passed, 0 failed |
| memory / misub / misub-sweep / oauth / p2 / perm / totp / vault-2fa / vault-email / vault-guide | 全绿 |
| backup-dryrun / agenda-p0d-backup | 自查通过 |

**22 个脚本 + check.mjs，0 失败。**

## 顺手修掉的（维护者需要知道）

改造前在 Node 22.23.3 上，**四个**回归脚本根本加载不起来（不是本分支引入的，
是 `origin/main` 上就存在的）：

1. `cloudmail-vectors.mjs` —— 直接 import `src/cloudmail/transport.ts`，而它用了
   TypeScript 参数属性（`constructor(readonly state: string, …)`），strip-only 模式不支持。
   → `CloudMailError` 改成普通字段赋值（行为不变），这也让它能被 Worker 之外的
   脚本加载。
2. `cred-reveal-vectors.mjs` / `cred-reveal2-vectors.mjs` —— 它们加载整个
   `src/index.ts`，那条路径同样撞上参数属性；更隐蔽的是 `src/agenda/http.ts` 写着
   `import { StatusError } from "./types"`，但 `StatusError` 是 `src/util.ts` 的导出、
   strip 模式下 `import type` 也不会被擦掉，于是运行时缺导出。→ 两个脚本的 loader
   加了一段 `load` 钩子，把源码里的 `import type …;` 行删掉再交给解析器。
   （`src/agenda/http.ts` 里那行错误的 `import { StatusError } from "./types"` 是
   Agenda 的既有问题，**本次没动**，改了会影响 Agenda 的向量。）
3. `backup-dryrun.mjs` —— 直接 import `../src/backup-export.ts`，而 `src/` 里的相对
   导入都不写 `.ts` 扩展名。→ 补了一个带扩展名的解析钩子。

这三处只动了测试脚本，不改产品代码行为；它们在本分支现在是绿的。

另外：`cloudmail-vectors.mjs` 原来断言"上游 429 会让出站层自己重试"，
`blocked_until > now + 100s` 靠的正是那段重试时间。直连后 CloudMail 不再重试，
断言改成"相对 429 之前的 `blocked_until` 前移 100 s 以上"，照样验证
Retry-After 被尊重到冷却窗口里。

## 未做 / 未验证

- 没有访问生产 CloudMail（`mail.outtw.com`），全部用本地模拟服务端（`node:http`，
  `127.0.0.1`，由注入的 `globalThis.fetch` 落到本地）。
- 没有真实 Cloudflare 环境下的 `fetch` 行为验证（向量跑在 Node 上）；直连在
  Workers 里的实际连通性由协调员部署后确认。
- 没装任何依赖（box3 只剩约 1.3 GiB），也没 `npm install`；仓库本来就没有运行时依赖。

## 提交

- 分支：`task/cloudmail-direct`（自 `origin/main` a42680c）
- 提交号：见该分支 HEAD（`git log -1`）
