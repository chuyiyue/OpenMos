// PKCE 纯工具（Agenda OAuth 客户端用）。不碰数据库、不引 Worker 专属模块。

import { base64UrlToBytes, bytesToBase64Url, secretsEqual } from "./auth";

export async function sha256Base64Url(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return bytesToBase64Url(new Uint8Array(digest));
}

// PKCE S256：challenge = BASE64URL(SHA256(verifier))。
export async function pkceChallengeFor(verifier: string): Promise<string> {
  return sha256Base64Url(verifier);
}

// RFC 7636：verifier 是 43–128 个非保留字符。格式不对直接判负，不进比对。
export function isValidCodeVerifier(value: string): boolean {
  return /^[A-Za-z0-9._~-]{43,128}$/.test(value);
}

export function isValidCodeChallenge(value: string): boolean {
  // SHA-256 的 base64url 恒为 43 字符。
  return /^[A-Za-z0-9_-]{43}$/.test(value) && base64UrlToBytes(value) !== null;
}

export async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!isValidCodeVerifier(verifier) || !isValidCodeChallenge(challenge)) return false;
  const computed = await pkceChallengeFor(verifier);
  return secretsEqual(computed, challenge);
}
