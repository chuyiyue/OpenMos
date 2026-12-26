#!/usr/bin/env node
// MCP 验证码工具的断言脚本：权限口径（tool-permissions）+ Auth 拉取登记。
// 遗留本地验证码已整删（2026-12-27），vault_2fa_* 只走 Auth（vault-auth）。
//
//   node scripts/vault-2fa-vectors.mjs
//   （普通 node ≥ 22 也行：类型剥离默认开启，这些模块不依赖 Worker 全局）
//
// 覆盖四组验收口径：
//   1. 全关：两工具在 tools/list 不可见，直接调用被拒（纯高级域口径）。
//   2. 有 vault read、无高级域 totp.read（2FA 与保险库域分开、互不
//      附带）：取码被拒（列表也一并被拒）；反过来只有 totp.read、没有
//      任何 vault 域也放行——2FA 只认 totp 这一个门。旧布尔
//      vault_totp_code 经解析迁移为 totp.read。
//   3. 本地验证码模块与表已删除，工具只登记 Auth 拉取路径。
//
// 全过时以 0 退出并打印计数；任一条不符以 1 退出。

import { existsSync, readFileSync } from "node:fs";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}
`),
);

const { denyAllPermissions, parsePermissions } = await import("../src/permissions.ts");
const { TOOL_PERMISSIONS, toolAccessError, toolVisibleToAgent } = await import("../src/tool-permissions.ts");

let checks = 0;
let failures = 0;

function expect(label, actual, expected) {
  checks += 1;
  const shown = JSON.stringify(actual);
  if (shown === JSON.stringify(expected)) {
    console.log(`ok   ${label} = ${shown}`);
  } else {
    failures += 1;
    console.error(`FAIL ${label}: got ${shown}, want ${JSON.stringify(expected)}`);
  }
}

// ---- 权限矩阵 ---------------------------------------------------------------

const denied = denyAllPermissions();
const vaultRead = parsePermissions('{"vault":{"read":true,"write":false}}');
const vaultCode = parsePermissions('{"vault":{"read":true,"write":false},"advanced":{"totp":{"read":true,"write":false}}}');
const vaultCodeLegacy = parsePermissions('{"vault":{"read":true,"write":false},"advanced":{"vault_totp_code":true}}');
const codeOnly = parsePermissions('{"advanced":{"totp":{"read":true,"write":false}}}');
const PAIR = ["vault_2fa_list", "vault_2fa_get_code"];

expect(
  "两个工具都登记为纯高级域（只认 totp.read，不挂 vault 域）",
  PAIR.map((name) => TOOL_PERMISSIONS[name]),
  [{ advanced: { key: "totp", op: "read" } }, { advanced: { key: "totp", op: "read" } }],
);

// 1) 全关：列表不出现，调用被拒（纯高级域：直接撞 totp 门）。
expect("全关：tools/list 无两工具", PAIR.filter((name) => toolVisibleToAgent(name, denied)), []);
expect(
  "全关：vault_2fa_list 被拒",
  toolAccessError("vault_2fa_list", denied, "agent-a", {}),
  "该 Agent 没有「操作2FA」的读取权限，无法调用这个工具",
);
expect(
  "全关：vault_2fa_get_code 被拒",
  toolAccessError("vault_2fa_get_code", denied, "agent-a", { id: "totp_x" }),
  "该 Agent 没有「操作2FA」的读取权限，无法调用这个工具",
);

// 2) 有 vault read、无 totp.read：两个工具都不可见、都拒。
expect("vault read 无 totp：tools/list 无两工具", PAIR.filter((name) => toolVisibleToAgent(name, vaultRead)), []);
expect(
  "vault read 无 totp：vault_2fa_list 被拒",
  toolAccessError("vault_2fa_list", vaultRead, "agent-a", {}),
  "该 Agent 没有「操作2FA」的读取权限，无法调用这个工具",
);
expect(
  "vault read 无 totp：vault_2fa_get_code 被拒",
  toolAccessError("vault_2fa_get_code", vaultRead, "agent-a", { id: "totp_x" }),
  "该 Agent 没有「操作2FA」的读取权限，无法调用这个工具",
);
expect("只有 totp.read 没有 vault read：放行（2FA 不再叠 vault 域）", toolAccessError("vault_2fa_get_code", codeOnly, "agent-a", {}), null);
expect("只有 totp.read：tools/list 有两工具", PAIR.filter((name) => toolVisibleToAgent(name, codeOnly)), ["vault_2fa_list", "vault_2fa_get_code"]);

// 3) 两项都授予：可见、放行（真正的取值在下半段验）。
expect("vault read + totp.read：tools/list 有两工具", PAIR.filter((name) => toolVisibleToAgent(name, vaultCode)), ["vault_2fa_list", "vault_2fa_get_code"]);
expect("旧 vault_totp_code 迁移后：tools/list 有两工具", PAIR.filter((name) => toolVisibleToAgent(name, vaultCodeLegacy)), ["vault_2fa_list", "vault_2fa_get_code"]);
expect("vault read + totp_code：vault_2fa_list 放行", toolAccessError("vault_2fa_list", vaultCode, "agent-a", {}), null);
expect("vault read + totp_code：vault_2fa_get_code 放行", toolAccessError("vault_2fa_get_code", vaultCode, "agent-a", { id: "totp_x" }), null);

// ---- 源码登记：两个工具真的在 TOOLS 里并接上分发 -------------------------

const mcpSource = readFileSync(new URL("../src/mcp.ts", import.meta.url), "utf8");
expect("mcp.ts 注册 vault_2fa_list", mcpSource.includes('name: "vault_2fa_list"'), true);
expect("mcp.ts 注册 vault_2fa_get_code", mcpSource.includes('name: "vault_2fa_get_code"'), true);
expect("mcp.ts 接上 vault_2fa_ 分发", mcpSource.includes('name.startsWith("vault_2fa_")'), true);
expect("mcp.ts 验证码走 Auth 拉取（vault-auth）", mcpSource.includes('from "./vault-auth"'), true);
expect("mcp.ts 不再引用本地验证码模块", mcpSource.includes("vault-totp"), false);
expect("src/vault-totp.ts 已删除", existsSync(new URL("../src/vault-totp.ts", import.meta.url)), false);

if (failures > 0) {
  console.error(`\n${failures}/${checks} 条不符`);
  process.exit(1);
}
console.log(
  `\n全部通过：${checks} 条检查（权限可见性/拒绝口径 + Auth 拉取登记 + 本地验证码已删）`,
);
