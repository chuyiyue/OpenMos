# PKCS#1 私钥与仓库存储「重新配置」报告

分支 `task/repo-storage-pkcs1`，基线 `main@10daba9`。两件事都在同一个分支完成：
让面板与后端直接接受 GitHub App 原生的 PKCS#1 私钥，以及给已配置的仓库存储卡补
「重新配置」入口。

## 1. 盘点：私钥解析代码原来在哪

| 位置 | 现状 |
| --- | --- |
| `src/repo-storage.ts` `jwt()` | 唯一的仓库存储私钥入口。先解 `enc1:` 密文，再 `crypto.subtle.importKey("pkcs8", …)`。**遇到 `BEGIN RSA PRIVATE KEY` 直接抛错**（`PKCS#1 PEM unsupported`），这就是刷新绑定报错的来源 |
| `src/ssh-probe.ts` `loadPrivateKey()` | 已经支持四种封装：OpenSSH、PKCS#8、PKCS#1、SEC1 EC，内部有一套 `DerReader` |
| `src/ssh-probe.ts` `loadPkcs8()` | 已经会把内层 PKCS#1 转成 JWK 再导入，但走的是 JWK，不是 PKCS#8 包装 |

所以仓库里本来就有 DER 读取和 PKCS#1 解析，只是被锁在 SSH 探测里、而且导出的是 JWK
不是 PKCS#8。这次**没有另起一套解析**：把 `DerReader` 与 OID 常量原样搬到
`src/der-key.ts`，`ssh-probe.ts` 改为复用并保留原有报错类型（`SshProbeError`
在边界处转换），`repo-storage.ts` 走同一份代码。

## 2. 服务端：PKCS#1 转 PKCS#8

新增 `src/der-key.ts`：

- `derReader()`：从 `ssh-probe.ts` 平移的 DER 读取器，逻辑逐行一致。
- `rsaKeyPkcs8(pem)`：按 PEM 头分派。`BEGIN PRIVATE KEY` 原样返回（PKCS#8 兼容）；
  `BEGIN RSA PRIVATE KEY` 由 `pkcs1ToPkcs8()` 包成 PKCS#8。
- `pkcs1ToPkcs8()`：纯 JS 的 DER 包装，
  `SEQ { int 0, SEQ { OID rsaEncryption, NULL }, octetstring RSAPrivateKey }`。
  包装前先按 `version,n,e,d,p,q,dp,dq,qi` 校验结构，截断的私钥在这里就报错，
  不会拖到 `importKey`。

`src/repo-storage.ts`：

- `jwt()` 里删掉 PKCS#1 的抛错分支，改走 `appKey(pem)`（`rsaKeyPkcs8` + `importKey('pkcs8')`）。
  Workers 的 WebCrypto 只认 PKCS#8，转换在服务端完成，前端与存储格式都不用变。
- **生产数据零改动**：`private_key_enc` 里存的还是原来那段 PEM 文本，只是读取时
  多走一层转换。已经躺在库里的 PKCS#1 私钥无需重填，刷新绑定即可通过。
- `PUT /api/repo-storage/app` 现在按同一套解析校验私钥，坏私钥在**保存时**就被拒绝，
  不会等到复检才报错。

## 3. 重新配置入口

已配置状态（`status != unconfigured`）下，卡片原先只显示仓库绑定那一排按钮，App 表单
整个消失，保存错了就没法替换。现在：

- 已配置时用 `C.facts` 列出当前 App ID 与 App slug，下面一个「重新配置」次按钮。
- 点开后在原位展开与初次配置**同一张**表单（`repoAppForm(reconfigure)`，一个组件两种用法），
  预填当前 App ID/slug。
- **私钥永不回显**：输入框始终为空，占位文字写「留空表示不修改私钥」，下方
  `.field-hint` 写明「留空表示不改私钥；粘贴新私钥会替换已保存的那份」。
- 留空时前端**根本不把 `private_key` 放进请求体**，后端看到空值就保留原密文并回
  `private_key_kept: true`，提示文案变成「应用已保存，私钥未改动」；填了内容才替换。
- 保存成功后表单自动收起，接着刷新一次状态，可直接点「复检」刷新绑定。
- 「取消」为幽灵按钮，回到收起态。
- 按钮都有反馈：保存中按钮 `disabled + aria-busy` 文案变「保存中…」，结果走 toast。
- 文案末尾不加句号；错误文案中文、不露代码标识（后端错误从
  `PKCS#1 PEM unsupported; convert App key to PKCS#8` 改成「私钥设置了口令，暂不支持」
  「私钥格式无法识别，请用 GitHub App 生成的 PEM 私钥」这类）。
- 遵循 DESIGN.md §8.3（一格一个主按钮，编辑入口用 secondary）、§8.4（`.field-hint`）、
  §8.12（凭据字段留空语义）。桌面与移动共用同一份渲染代码。

## 4. 验证

全部在本机跑，无部署、无生产操作。

- `node scripts/check.mjs`：**passed**（CSS 括号、全部 public JS 语法、暗色 token 一致）。
- `node --experimental-transform-types scripts/repo-storage-vectors.mjs`：
  **18 passed, 0 failed**（原 10 条 + 新增 8 条）。
- 全量回归 23 个 vectors 脚本：**23/23 exit 0**，与基线
  （同样 23/23 exit 0）逐条对比，退出码完全一致，唯一计数变化是
  `repo-storage vectors: 10 → 18 passed`。
- `npx wrangler deploy --dry-run`：打包成功（1308.34 KiB / gzip 274.72 KiB），
  新模块在产物里，产物里没有测试密钥材料。

新增的 8 条向量（都用自生成的测试密钥，源码里没有任何真实私钥）：

1. PKCS#1 PEM 被包装成 PKCS#8 后能导入并签名，且签名可被公钥验证。
2. PKCS#1 包装结果与用 OpenSSL 转过的那份 PKCS#8 **逐字节相同**。
3. 口令私钥 / OpenSSH 私钥 / 非 PEM 被拒，且错误信息含中文、不含
   `PKCS#` `ASN` `DER` `openssl` 之类内部标识。
4. 保存 PKCS#1 应用私钥成功，库里存的是 `enc1:` 密文，`/status` 不回吐私钥。
5. 存在库里的 PKCS#1 能签出结构合法、验签通过的 App JWT（拉 installations，
   GitHub 用 stub）。
6. 重新配置时私钥留空 → 密文原样不动，App ID/slug 更新，`private_key_kept: true`。
7. 重新配置时粘新私钥 → 密文被替换。
8. 非数字 App ID / 口令私钥 / 坏 PKCS#8 / 乱文本都返回 400 + 中文文案。

### 重新配置入口的等价验证

`/data/workspace/pkcs1-shots.cjs` 直接加载仓库里的 `public/settings.html` 与真实的
`settings.js` / `common.js` / `shell.js`，只把后端请求换成假数据，不碰真实接口。
截图在 `/data/workspace/pkcs1-shots/`：

| 截图 | 内容 |
| --- | --- |
| `repo-store-unconfigured-desktop.png` | 未配置：与改动前一致的初次配置表单 |
| `repo-store-configured-desktop.png` | 已配置：App ID 424242 / slug openmos-demo + 「重新配置」次按钮 |
| `repo-store-configured-mobile.png` | 同上，390×844 |
| `repo-store-form-open-desktop.png` | 展开后：ID/slug 已预填，私钥框为空，提示写清留空语义，保存主按钮 + 取消幽灵按钮 |
| `repo-store-saved-keep-key-desktop.png` | 留空保存后收起，toast「应用已保存，私钥未改动」 |
| `repo-store-saved-replace-key-desktop.png` | 粘新私钥保存，toast「应用已保存」 |
| `repo-store-cancelled-desktop.png` | 取消后回到收起态，表单消失 |

脚本同时断言：留空保存时请求体是 `{"app_id":424242,"app_slug":"openmos-demo-v2"}`，
**没有 `private_key` 字段**；粘贴私钥时请求体里才有该字段；每张截图的卡片文本里都没有
`PRIVATE KEY`；全程 `pageerror` 与控制台 error 为空。

## 5. 改动文件

| 文件 | 说明 |
| --- | --- |
| `src/der-key.ts` | 新增，共享 DER 读取 + PKCS#1→PKCS#8 包装 |
| `src/ssh-probe.ts` | 删除本地 `DerReader`，改用 `src/der-key.ts`，OID 改用共享常量，报错类型不变 |
| `src/repo-storage.ts` | 去掉 PKCS#1 拒绝，改走 `appKey()`；保存接口支持留空保留私钥、保存时校验、中文错误 |
| `public/settings.js` | 抽出 `repoAppForm()`；已配置态加 App 信息 + 「重新配置」入口；留空不改私钥 |
| `scripts/repo-storage-vectors.mjs` | 接入真实 `repo-storage.ts` + 内存 D1 + stub GitHub，新增 8 条用例 |

## 6. 已知边界

- 私钥口令（`ENCRYPTED PRIVATE KEY`）仍然不支持，但现在是保存时就给出中文提示，
  而不是等到复检失败。
- 留空保留私钥的分支依赖 `repo_storage_config` 单行（`id=1`）的存在；行不存在时
  接口返回「存储不可用」，与改动前一致。
- 本报告与提交里不含任何私钥内容；验证全部使用运行时生成的测试密钥。
