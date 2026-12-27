# CloudMail 真实 TLS 黑盒验收

基线为 origin/main `a17ec43`，分支为 `task/cloudmail-tls-e2e`。旧 cloudmail-vectors 把 HTTPS 改写为回环 HTTP，因此业务断言无法证明 TLS 握手、证书链、主机名校验、SNI 和握手失败分类正确。

## 复现与实测

环境为 Node v22.23.3、OpenSSL CLI 3.5.7。新脚本使用 Node 内置 TypeScript 转换钩子。旧 CloudMail 向量在此版本默认 strip 模式下无法加载 src/vault-auth.ts:31 的参数属性，运行时需为该命令启用内置转换。

```sh
node scripts/cloudmail-tls-e2e.mjs && node scripts/cloudmail-tls-e2e.mjs
NODE_OPTIONS=--experimental-transform-types node scripts/cloudmail-vectors.mjs
node scripts/check.mjs
node scripts/backup-restore-vectors.mjs
node scripts/backup-dryrun.mjs
```

| 验收 | 实测输出摘要 |
| --- | --- |
| TLS 第一次 | cloudmail-tls-e2e: 23/23 passed |
| TLS 第二次 | cloudmail-tls-e2e: 23/23 passed |
| CloudMail 原向量 | 256 checks, 0 failures |
| 前端检查 | 36 条 ok，check passed |
| 备份恢复 | backup-restore vectors: 33 passed, 0 failed |
| 备份导出 | 27 个文件，源 6945 字节，ZIP 10903 字节。机密字段均为 enc1 密文，无明文泄漏，JSON 全部可解析 |

两轮均协商出 `TLSv1.3 / TLS_AES_256_GCM_SHA384`。从 handleCloudMailAdmin 和 handleMcp 进入，使用内存 SQLite 模拟 D1。仅 fetch 适配层把连接映射到 127.0.0.1 随机端口，每次独立握手，仅信任临时测试 CA，开启证书校验。服务端检查加密、SNI 和 Host 均符合预期。临时证书和私钥在 finally 清理。另测 PATH 中无 openssl 时明确报错，退出码 1。备份导出临时目录已清理。

## 23 项覆盖

| 项数 | 断言 |
| ---: | --- |
| 3 | 裸域名落为 https://fixture.example.com/api，管理员 TLS 登录并读取身份，MCP 发现工具 |
| 4 | 无 grant 和无正文授权分别返回 tool_denied、body_denied，均零出站。读账号和授权正文返回夹具数据，复用一次登录所得 JWT |
| 2 | 401 读请求按读取、登录、读取执行，写请求只发一次 |
| 5 | 同主机 HTTPS 第二跳成功。mail.internal、10.0.0.1、localhost、8443 端口均在第二跳前拒绝 |
| 3 | 403 单次停止，慢响应两轮均在 6508 ms 由客户端中止，429 按 120 秒冷却且立即再调零出站 |
| 4 | 非信任 CA、主机名不匹配、过期、明文 HTTP 分别触发 UNABLE_TO_VERIFY_LEAF_SIGNATURE、ERR_TLS_CERT_ALTNAME_INVALID、CERT_HAS_EXPIRED、EPROTO。管理员入口均返回 network，每例一次 fetch、一次 TCP、零应用请求 |
| 2 | user_ops 和 cloudmail_audit 均有记录且不含明文密码或 JWT |

## 发现与修复

修复前 120 秒冷却窗口断言失败。agendaFetchRaw 在 retry 关闭时仍将 429 转成 rate_limited，CloudMail 捕获后采用固定 60 秒，读取响应头的分支无法执行。提交 `aa32b3f` 在 src/cloudmail/transport.ts 开启已有 returnHttpErrors，交回 CloudMail 分类并解析 Retry-After。保留逐跳校验、禁重试和 6500 ms 超时。两轮均核对 blocked_until 位于请求前后时间戳各加 120 秒所界定的区间，且下次调用返回 unavailable_or_limited。原向量的旧检查仅相对先前 blocked_until 比较，初值为零时无法区分 60 和 120 秒。

## 备份恢复入口核对

```sh
git grep -nE 'backup/restore|restore-(dry-run|snapshot|apply)' origin/main -- src/backup-http.ts public/settings.js
git show origin/main:src/backup-http.ts | sed -n '57,60p'
```

- src/backup-http.ts:57–59 列出 /api/backup/restore/dry-run、/api/backup/restore/snapshot、/api/backup/restore/apply，限制 POST 后调用 restore。
- public/settings.js:1252–1255 含三步按钮，1278 拼接恢复请求路径，2517–2519 分派三个 runBackupRestore 操作。与协调员盘点一致。

## 范围边界

真实 CloudMail 账号联调仍需 Roye 提供凭据并勾选授权。Node https 适配层验证本机 TLS 行为，未覆盖 Workers fetch 的 DNS、信任库、连接复用及边缘网络差异。未连接生产 D1 或真实 CloudMail，未修改备份代码、执行真实恢复、部署或合并 main。
