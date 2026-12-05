# Agent 接入地址完整显示报告（task/agent-endpoint-full）

按 `BRIEF.md` 执行完毕。只改「接入地址」的可见文本与换行；没动 D1 / KV、生产配置、部署、main，也没动取 key 与复制逻辑本身（只把可见文本接上同一份数据），设置页 TOTP 的 `data-1p-ignore` 未动。

## 改动（3 个文件，+24 / −3）

- `public/common.js`
  - 新增 `endpointDisplayText(url)`（第 799–805 行）：去掉 `https://` / `http://` 协议头，仅供显示用。
  - `agentManageBody` 接入地址一行（第 879–884 行）：可见文本由 `"…" + endpoint.slice(-16)` 改为完整地址 `endpointDisplayText(endpoint)`；`data-copy` 仍是带协议头的完整地址。
  - `applyEndpointToken`（第 1103–1108 行）：取到 key 后 `textContent` 由 `"…" + url.slice(-16)` 改为完整地址 `endpointDisplayText(url)`；`data-copy` 不变（带协议头 + token）。
- `public/css/components.css`（第 821–831 行）：新增 `.copy-text[data-agent-endpoint]`，`white-space: normal; overflow: visible; text-overflow: clip; word-break: break-all; overflow-wrap: anywhere;`，让完整地址换行、桌面与 390px 都不溢出。
- `DESIGN.md`（§8.13，第 625 行）：同步写入接入地址显示口径（完整、去协议头、换行、复制值仍带协议头与令牌）。

复制逻辑（`copyText` / `data-copy` 读取）**未改**；`data-copy` 始终是带协议头的完整可用地址。

## 截图对照（均在工作树内）

改前（main `30d4d66` 资产）：
- 桌面：`shots/before/muse-1280.png`、`shots/before/legacy-1280.png`
- 390px：`shots/before/muse-390.png`、`shots/before/legacy-390.png`

改后：
- 桌面：`shots/after/muse-1280.png`、`shots/after/legacy-1280.png`
- 390px：`shots/after/muse-390.png`、`shots/after/legacy-390.png`

机器可读指标：`shots/before/results.json`、`shots/after/results.json`。

改前 Muse 可见文本 `…SV0Y1ztiMXvSvgio`（后 16 个字，域名/key 都看不见）；改后 `127.0.0.1:8813/mcp?token=hvm_agt_B_zW9JISK_rDIi5fe-ZRwhkUBdsSV0Y1ztiMXvSvgio`（完整，无协议头）。改前 LegacyBot `…7.0.0.1:8813/mcp`；改后 `127.0.0.1:8813/mcp`（完整 plain，不截断）。

390px 下 Muse 地址自动折成 4 行（元素高 88.6px），页面 `scrollWidth == clientWidth == 390`，无横向溢出。

## 复制值核对

用 Playwright 授予 clipboard 权限，点击 `.copy-text[data-agent-endpoint]` 后用 `navigator.clipboard.readText()` 读取剪贴板：

- Muse：`http://127.0.0.1:8813/mcp?token=hvm_agt_B_zW9JISK_rDIi5fe-ZRwhkUBdsSV0Y1ztiMXvSvgio`（与 `data-copy` 一致，带协议头 + 完整 token）
- LegacyBot：`http://127.0.0.1:8813/mcp`（带协议头的 plain 地址）

只改显示、复制值仍是带协议头的完整可用地址。注意：本地服务是 http，所以显示里去的是 `http://`，与线上 `https://` 走同一个正则（`/^https?:\/\//i`）。

## 两种情形验证方式

本地 Worker（`wrangler dev 4.166.0`，`--local`，隔离 `--persist-to`，临时配置只保留 assets + D1，已删除、未提交；`VAULT_KEY` 走本地 `.dev.vars`，已删除、被 gitignore），D1 本地迁移到位：

- **有 key**：`POST /api/agents` 创建 `Muse`，服务端用 `VAULT_KEY` 把 token seal 进 `token_enc`；`POST /api/agents/agt_f7c699628d43/reveal-token` 返回 `{"ok":true,"token":"hvm_agt_…"}`，弹窗打开后显示完整带 key 地址。
- **无 key 兜底**：直接向本地 D1 插入 `LegacyBot`（`token_enc` 为 NULL）；`reveal-token` 返回 409「旧令牌只存了摘要、无法取出」，弹窗保持完整 plain 地址。

Playwright + 已装 Chromium：`POST /api/auth/login` 登录（本地管理员），进 `/agents`，点 Agent 卡片打开详情弹窗，等取 key 往返完成（1.2s），读可见文本 / `data-copy` / 剪贴板并截图。桌面 1280×900、移动 390×844 各一遍。

## `node scripts/check.mjs`

通过，退出码 0，末行 `check passed`（全部 CSS ok / JS ok，暗色两份声明一致）。

## 提交与推送

- 分支：`task/agent-endpoint-full`（基底 main `30d4d66`）。
- 代码 + 截图 + 本报告：`2adbde4`（`2adbde4` 之后的报告提交仅补本行提交号，不改产品代码）。
- 推送：`GIT_SSH_COMMAND="ssh -i ~/.ssh/subpanel-deploy -o IdentitiesOnly=yes" git push origin task/agent-endpoint-full`。
- 远端 `git@github.com:chuyiyue/OpenMos.git` 已核对；只推分支，没有合 main、没有部署。

## 没做的事

没有合 main、没有部署、没有改 D1 / KV、生产配置或 `wrangler.jsonc`；没有改取 key 与复制逻辑；`data-1p-ignore` 保持原样。

DONE-ENDPOINT
