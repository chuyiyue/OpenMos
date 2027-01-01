# 日期版本号（feat/date-version）

按 `BRIEF-datever-openmos.md` 做完。只加了发布身份 `YY.MM.DD.x`。没有合 main，没有部署，没有打 tag，没有改 `CI_DEPLOY_ENABLED`，没有新建 `package.json`。

基底是 `origin/main` `32b64e8`。本报告与实现在同一提交。

## 改了什么

- `scripts/release-version.mjs`：算下一个日期版本。新加坡日历日用 `Intl` 的 `timeZone: "Asia/Singapore"`，不看机器时区。`computeNextVersion(dateParts, tagNames)` 读当天 `vYY.MM.DD.*` 的最大 x 再加 1；没有合格 tag 时 x 为 1。月日补零，x 不补零。他日 tag、零填充的 x、`.0`、带后缀的名字都忽略。直接运行才读 `git tag -l` 并打印。`RELEASE_DATE=YY.MM.DD` 可覆盖日期。
- `scripts/deploy.sh`：`RELEASE_VERSION`、`BUILD_ID`、`DEPLOYED_AT` 三个环境变量优先。否则分别用算号脚本、git 短哈希、`TZ=Asia/Singapore date -Iseconds`。没有 git 时 `BUILD_ID` 回退 `dev` 并警告，算号失败不让脚本崩（git 读不到就当当天没有 tag）。有 git 时工作树不干净，或没有任何远端分支包含 HEAD，就拒绝部署；`ALLOW_DIRTY_DEPLOY=1` 同时放开这两条。无 git 的 tarball 跳过守卫。
  部署命令是 `npx wrangler deploy --var BUILD_ID --var APP_VERSION --var DEPLOYED_AT --tag v$RELEASE_VERSION "$@"`。`"$@"` 里若再带 `--tag`，两个 tag 会冲突，由调用方负责。`BUILD_ID` 仍是资源缓存键，没有改成日期版。
  wrangler 与 sync-admin 都成功之后才占号：有 git 且未设 `SKIP_RELEASE_TAG=1` 时，`git tag v$RELEASE_VERSION HEAD`（已指向 HEAD 则跳过创建，指向别处则报错退出，不移动 tag），再 `git push origin` 该 tag。推送失败大声报错并以非零退出。无 git 或 `SKIP_RELEASE_TAG=1` 时打印提示并跳过。`check.mjs` 与 sync-admin 的原逻辑还在。
- `src/version.ts`：`APP_VERSION` 常量仍是空字符串，作本地兜底，避免冒充生产号。`resolveAppVersion(env)` 是唯一入口：Worker 变量非空就用它，否则用常量，常量也空则 `dev`。`resolveDeployedAt` 没有值时返回 `null`。
- `src/env.ts`：`Env` 增加 `APP_VERSION?`、`DEPLOYED_AT?`。
- `/api/version`：`{ version, build, commit, deployedAt }`。`build` 保留，`commit` 与 `build` 相同。`deployedAt` 无注入时为 `null`，字段仍在，不省略。
- `/api/health`：保留 `ok`、`service`，并加上 `version`、`commit`、`deployedAt`。
- `/api/system/info`：`version` 走 `resolveAppVersion`，新增 `deployed_at`（snake_case）。`build_commit` 仍是 `BUILD_ID`，没有 `BUILD_ID` 时仍回退 `BUILD_COMMIT`。
- 状态页 `public/settings.js`：版本行显示日期版（不带 `v`）和 commit，形如 `27.01.01.4 · <commit>`。值为空时显示 `dev`，不再显示「未知」。带 `v` 前缀且符合日期版的值会去掉前缀。文案没有加句号。
- `src/ai-assistant.ts`：当前状态带日期版本和 `BUILD_ID`。板块说明里的状态页也写上这两项。
- `.github/workflows/deploy.yml`：checkout `fetch-depth: 0`，`permissions.contents` 改为 `write`。其余不动，包括 `CI_DEPLOY_ENABLED` 门闩。

## 机制落在哪

日期版只作发布和显示身份：状态页、`/api/version`、`/api/health`、git tag `vYY.MM.DD.x`、`wrangler deploy --tag`。前后端都不自己拼日期，都读 `resolveAppVersion`。本地和未注入时显示 `dev`。预览和分支构建不跑这条部署脚本，就不占号。部署失败或 sync-admin 失败不会打 tag，号码不被消耗。号码不复用：tag 已指向别的提交时脚本拒绝移动它。

生产 tarball 没有 `.git`。协调员用 `RELEASE_VERSION`（以及需要时的 `BUILD_ID`、`DEPLOYED_AT`）传入，部署成功后从有 git 的环境打 tag。脚本在这种情况下只提示跳过，不以非零退出。

## 测试

- `node scripts/release-version-vectors.mjs`：通过。覆盖无 tag → `.1`、`.1` 与 `.3` → `.4`、忽略他日和格式不符的 tag、月日补零、`.10` 之后是 `.11`（按数值而不是字符串）、新加坡时区跨日、`RELEASE_DATE` 非法时 CLI 退出码 1。CLI 在 `RELEASE_DATE=27.01.01` 下的输出与仓库里 `v27.01.01.*` 算出的结果一致。
- `node --experimental-transform-types scripts/system-version-vectors.mjs`：`11 passed, 0 failed`。覆盖注入后的 `/api/version` 与 system info、`dev` 兜底、`deployedAt` / `deployed_at` 为 `null` 且字段仍在、`build` 保留且 `commit` 等于 `build`、`/api/health` 保留 `ok` 与 `service`、状态页源码仍同时渲染版本和 commit。
- `node scripts/check.mjs`：`check passed`。
- `sh -n scripts/deploy.sh`：通过。
- 用假的 `npx` 跑了 `deploy.sh`，没有调用真 wrangler，没有打 tag，没有推远端：
  - 工作树不干净：退出 1，未调用 npx。
  - `RELEASE_VERSION=dev`：退出 1，未调用 npx。
  - `ALLOW_DIRTY_DEPLOY=1 SKIP_RELEASE_TAG=1` 且显式版本：参数为 `--var BUILD_ID:abc1234 --var APP_VERSION:27.01.01.4 --var DEPLOYED_AT:2027-01-01T08:00:00+08:00 --tag v27.01.01.4`，额外参数 `--keep-vars` 接在最后。
  - 无 git 的副本：`BUILD_ID` 警告并回退 `dev`，版本来自算号脚本，`DEPLOYED_AT` 带 `+08:00`，打印跳过 tag，退出 0。
  - 干净但没有任何远端分支包含 HEAD：退出 1，未调用 npx。
  - tag 已指向别的提交：报错且不移动 tag。
  - tag 已指向 HEAD 但 `git push` 失败：打印「deploy succeeded but pushing tag … failed」，退出 1。

浏览器（系统 chromium + playwright-core，布局 harness 的本地 mock，未连生产）：打开 `/settings/system/info`。

- 版本 `27.01.01.4`：1280 与 390 都显示 `版本` / `27.01.01.4 · 789f17f`，状态面板可见，无横向溢出，无页面错误。
- 传入 `v27.01.01.4`：页面显示 `27.01.01.4 · 789f17f`。
- 版本为空：页面显示 `dev · 789f17f`。

## 例外与未尽

- 没有部署，没有打 `v27.01.01.*`，没有推 tag，没有合 main。
- `CI_DEPLOY_ENABLED` 仍是关闭。CI 只有在这个变量被设成 `true` 之后才会走同一条 `deploy.sh`。
- `README.md` 里 `GET /api/health` 的例子仍是 `{"ok":true,"service":"openmos"}`。新字段是加在后面的，旧读法还能用，文档例子没有改。
- 无 git 且没有传 `RELEASE_VERSION` 时，算号脚本读不到 tag，会从当天 `.1` 起算并在 stderr 警告。tarball 生产部署应显式传入 `RELEASE_VERSION`，避免和远端已有 tag 撞号。
- sync-admin 失败时 worker 可能已经发布，但脚本按约定不打 tag，这次号码不占。下次成功部署会再次算出同一个号。
- 浏览器验证走的是本地 mock，不是登录生产后的真实接口。
