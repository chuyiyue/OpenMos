// 凭据密封（方案 §12）：agenda 账户的凭据（ICS 订阅地址、OAuth 令牌、
// CalDAV 应用密码）只以 VAULT_KEY 的 enc1: AES-GCM 信封落库，或存未来
// OAuth 模块的安全引用。任何接口不得把 credential_ref 原文返回前端。

import { decryptString, sealString, vaultKeyOf, ENCRYPTED_PREFIX } from "../crypto";

// 密封失败返回 null：VAULT_KEY 未配置时调用方必须拒绝创建带凭据的账户，
// 而不是退化成明文存储。
export async function sealCredential(env: unknown, plaintext: string): Promise<string | null> {
  const key = vaultKeyOf(env);
  if (key.state !== "on") return null;
  return sealString(key, plaintext);
}

// 读取侧：信封不可解（密钥轮换、密文损坏）与未配置密钥同样按不可读处理，
// 引擎将其归类为需重新授权，绝不影响已缓存数据。
export async function revealCredential(env: unknown, stored: string | null): Promise<string | null> {
  if (!stored || !stored.startsWith(ENCRYPTED_PREFIX)) return null;
  const key = vaultKeyOf(env);
  if (key.state !== "on") return null;
  return decryptString(key.raw, stored);
}

// credential_ref 是否是加密信封（排除未来 OAuth 模块的安全引用形态）。
export function isSealedCredential(stored: string | null): boolean {
  return stored != null && stored.startsWith(ENCRYPTED_PREFIX);
}
