# OpenMos GitHub 仓库存储 UI 第三轮完工记录

## 分支与提交

- 分支：`task/repo-storage-ui`
- 第一轮：`c4033a4`（`Add GitHub repository storage UI`）
- 第二轮：`172934a`（`Fix repository storage UI states and gating`）
- 第三轮：本提交（ISO 复检时间解析）
- 未部署。

## 修复与检查

- `public/settings.js` 的 `last_checked_at` 支持 epoch 毫秒数字与 ISO 字符串；ISO 先经 `Date.parse` 转毫秒，再调用 `C.formatMinute`。无法解析时显示「尚未复检」。
- `node scripts/check.mjs`：通过；`git diff --check`：通过。

## 截图（14 张文件清单）

目录 `shots-repo-storage-ui/`（不提交）。历史 13 张及本轮 ready/shared 目标截图均在目录中。MD5 与尺寸如下；md5 两两互异。目标截图预期尺寸：桌面 1280×1100，移动 390×844。

| 文件 | 尺寸 | MD5 | 自验 |
| --- | ---: | --- | --- |
| `settings-unconfigured-desktop-light.png` | 1280×1100 | `49e4b70ab3aa1c4dd23dfdcf69d6ccf5` | 通过 |
| `settings-unconfigured-desktop-dark.png` | 1280×1100 | `75b3f31c9f1e64f736fbb40279d26742` | 通过 |
| `settings-unconfigured-mobile-light.png` | 390×844 | `bbdc993d89ab497c059b897e93543cb3` | 通过 |
| `settings-unconfigured-mobile-dark.png` | 390×844 | `7070426961b59d91a21abe3863775c2e` | 通过 |
| `settings-ready-desktop-light.png` | 1280×1100 | `9612d49c7cad475ee634bf44323c3ac0` | 通过 |
| `settings-ready-desktop-dark.png` | 1280×1100 | `9f800928d00cb452fe54a3a45a144c7b` | 通过 |
| `settings-ready-mobile-light.png` | 390×844 | `4bbbf5f4556bbb97766de3525c61dcd8` | 通过 |
| `settings-ready-mobile-dark.png` | 390×844 | `7d6bf864f29af1818f93c90599a91e5f` | 通过 |
| `settings-shared-desktop-light.png` | 1280×1100 | `41aafe11850af6b7f51dd98237cdfd73` | 通过 |
| `settings-shared-desktop-dark.png` | 1280×1100 | `844dcc6d689a9a57e8f297fc57cabc67` | 失败：Chromium 三次重试后仅产生 6442 字节未完成图像；不通过非白屏/完整性验收 |
| `settings-shared-mobile-light.png` | 390×844 | `a2e6170201c8cdab6df9e90d7edc956f` | 通过 |
| `settings-shared-mobile-dark.png` | 390×844 | `def88fde162c617ac93372994fdb0bf4` | 通过 |
| `memory-unconfigured-desktop-light.png` | 1280×1100 | `f5928d1fead57b67ed065193b694fe2e` | 通过 |
| `mcp-shared-desktop-light.png` | 1280×1100 | `2054bb2c12d915b39fc58af4abc2e0b7` | 通过 |

ready/shared 的七张有效新图使用 ISO 值 `2026-12-23T12:00:00Z`；页面按新逻辑格式化为真实时间。完整目标验收仍缺 shared 桌面暗色图，不能据此宣称截图矩阵全通过。

## Stub 契约假设

- 临时 stub：`/tmp/repo-storage-stub.py`，通过 `/__go/<scenario>/<theme>/settings` 设置 scenario/theme cookie；服务静态托管 `public/`。
- ready 返回 `chuyiyue/openmos-config`、`shared_count: 0`、`cutover_domains: ["skill", "mcp"]`、ISO `last_checked_at` 和 GitHub App 安装地址。
- shared 返回 `shared_readonly`、两个共享者及相同仓库信息；unconfigured 返回空仓库与安装字段。
- 其他 mock API 只提供页面渲染所需空列表/成功数据，不代表后端契约已联调。状态枚举假设为 `unconfigured`、`ready`、`shared_readonly`。

## 未完成事项

- `settings-shared-desktop-dark.png` 三次独立 Chromium profile 截图都未产生完整 PNG，需后续补拍与自验。

DONE
