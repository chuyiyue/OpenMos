// Agenda 出站层（方案 §7.2 / §12）：所有适配器的远端请求都走这里。
//
// 重试必须带上限（Cloudflare 配额是硬约束）：
//   - 每次同步的远端请求最多 AGENDA_FETCH_MAX_ATTEMPTS 次。
//   - 429 读取并尊重 Retry-After（封顶 AGENDA_RETRY_AFTER_MAX_MS，避免把
//     单次 Workers 调用拖死在服务器指定的超长等待上）。
//   - 网络错误与 5xx 指数退避加抖动，封顶 AGENDA_FETCH_BACKOFF_MAX_MS。
//   - 401 先给适配器一次刷新令牌的机会（onUnauthorized），刷新不了就按
//     auth 失败提示重新授权；403 直接按权限不足结束，不重试。
//
// SSRF：仅允许 HTTPS，且订阅地址一律要求域名——环回/内网/链路本地/CGNAT/
// 云元数据、十进制与十六进制等非域名 IP 编码、IPv4/IPv6 字面量全部拒绝；
// 重定向手动跟随，每一跳重新校验，最多 AGENDA_MAX_REDIRECTS 跳。Workers
// 无法在 fetch 前拿到 DNS 解析结果做逐 IP 校验，这里按方案 §12 的口径做
// 域名与重定向校验，并把该局限如实写进报告；生产实际出口在 Cloudflare
// 边缘，无法触达自内网。

import { AgendaError } from "./types";

// 管理员可配的可信域白名单（默认不启用）：命中（含子域名）即放行该主机，
// 否则走下方默认的域名校验。白名单只补强信任，不能拿来绕过 https 协议约束。
export function trustedDomainAllows(trusted: string[] | null | undefined, hostname: string): boolean {
  if (!trusted || trusted.length === 0) return false;
  const host = hostname.toLowerCase().trim().replace(/\.$/, "");
  return trusted.some((domain) => host === domain || host.endsWith("." + domain));
}

export const AGENDA_FETCH_MAX_ATTEMPTS = 3;
export const AGENDA_FETCH_BACKOFF_BASE_MS = 400;
export const AGENDA_FETCH_BACKOFF_MAX_MS = 8_000;
export const AGENDA_RETRY_AFTER_MAX_MS = 20_000;
export const AGENDA_MAX_REDIRECTS = 3;
// 与旧镜像同步一致的响应上限：超过直接拒绝，不读完。
export const AGENDA_MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

export interface AgendaFetchOptions {
  // 401 时的一次性令牌刷新钩子（P0-B OAuth 适配器提供）；返回 true 表示
  // 凭据已刷新、可以重试原请求。
  onUnauthorized?: () => Promise<boolean>;
  fetchImpl?: typeof fetch;
  // 管理员可配的可信域白名单（默认 null = 不启用）；重定向每一跳都适用。
  trustedDomains?: string[] | null;
  // 429 / 5xx / 网络错误的重试（默认开启）。关掉的调用方自己决定重试口径。
  retry?: boolean;
  // Callers that classify HTTP failures themselves can inspect the original response.
  returnHttpErrors?: boolean;
  validateTarget?: (url: URL) => void;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomJitter(spread: number): number {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return (bytes[0]! % (spread + 1));
}

function backoffDelay(attempt: number): number {
  const delay = Math.min(AGENDA_FETCH_BACKOFF_BASE_MS * 2 ** (attempt - 1), AGENDA_FETCH_BACKOFF_MAX_MS);
  return delay + randomJitter(Math.floor(delay / 2));
}

function retryAfterMs(response: Response): number {
  const raw = response.headers.get("retry-after");
  if (!raw) return AGENDA_FETCH_BACKOFF_MAX_MS;
  const seconds = Number(raw.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, AGENDA_RETRY_AFTER_MAX_MS);
  const at = Date.parse(raw.trim());
  if (Number.isFinite(at)) return Math.min(Math.max(0, at - Date.now()), AGENDA_RETRY_AFTER_MAX_MS);
  return AGENDA_RETRY_AFTER_MAX_MS;
}

// ---- SSRF 校验 -------------------------------------------------------------

interface HostVerdict {
  ok: boolean;
  reason?: string;
}

function ipv4ToNumber(host: string): number | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

// 订阅地址一律要求域名：IP 字面量（十进制/十六进制/IPv4/IPv6，含映射与
// 等价编码）全部拒绝。真实订阅都是域名；IP 直连既绕不开 DNS 侧的风险，
// 也没有理由放行。
function checkHost(hostname: string): HostVerdict {
  let host = hostname.toLowerCase().trim();
  while (host.endsWith(".")) host = host.slice(0, -1);
  if (!host) return { ok: false, reason: "主机名为空" };
  if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, reason: "内网/本地域名被拒绝" };
  }
  if (BLOCKED_HOSTNAMES.has(host)) return { ok: false, reason: "本地/元数据主机名被拒绝" };
  if (/^\d+$/.test(host)) return { ok: false, reason: "十进制形式 IP 被拒绝" };
  if (ipv4ToNumber(host) != null) return { ok: false, reason: "IPv4 字面量地址被拒绝，请使用域名" };
  if (host.includes(":")) return { ok: false, reason: "IPv6 字面量地址被拒绝，请使用域名" };
  // 点分但无字母 g-z：十六进制/点分整数等非域名编码。
  if (!/[g-z]/.test(host) && host.includes(".")) return { ok: false, reason: "非域名编码地址被拒绝" };
  return { ok: true };
}

// 出站地址白名单校验：仅 HTTPS、默认端口、无 userinfo、主机合法。trusted 非空
// 且命中时放行该主机（管理员显式信任），否则走默认域名校验。
export function assertSafeHttpsUrl(raw: string, trusted?: string[] | null): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AgendaError(400, "ssrf", "订阅地址格式不正确");
  }
  if (url.protocol !== "https:") throw new AgendaError(400, "ssrf", "仅支持 https:// 的订阅地址");
  if (url.username || url.password) throw new AgendaError(400, "ssrf", "地址里不能带用户名密码");
  if (url.port && url.port !== "443") throw new AgendaError(400, "ssrf", "仅支持默认端口");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!trustedDomainAllows(trusted, host)) {
    const verdict = checkHost(host);
    if (!verdict.ok) throw new AgendaError(400, "ssrf", "订阅地址被拒绝：" + (verdict.reason ?? "不安全的主机"));
  }
  return url;
}

// ---- 带上限重试的请求 ---------------------------------------------------------

// 5xx / 网络错误时指数退避加抖动后重试；429 尊重 Retry-After；401 走一次
// 刷新钩子；403 不重试。attempts 耗尽按错误分类抛 AgendaError。
export async function agendaFetchRaw(url: URL, init: RequestInit, options: AgendaFetchOptions = {}): Promise<Response> {
  const doFetch = options.fetchImpl ?? fetch;
  // retry: false 时"重试上限"就是 1：429 / 5xx / 网络错误当场按分类抛出。
  const maxAttempts = options.retry === false || !/^(GET|HEAD|OPTIONS|PROPFIND|REPORT)$/i.test(init.method ?? "GET") ? 1 : AGENDA_FETCH_MAX_ATTEMPTS;
  let attempt = 0;
  let refreshed = false;
  for (;;) {
    attempt += 1;
    let response: Response;
    try {
      response = await doFetch(url.toString(), { redirect: "error", ...init, signal: init.signal ?? AbortSignal.timeout(15000) });
    } catch (error) {
      if (attempt >= maxAttempts) {
        throw new AgendaError(502, "network", "网络错误：" + (error instanceof Error ? error.message : "未知"));
      }
      await sleep(backoffDelay(attempt));
      continue;
    }
    if (options.returnHttpErrors) return response;
    if (response.status === 429) {
      if (attempt >= maxAttempts) {
        throw new AgendaError(429, "rate_limited", "对方限流，已按 Retry-After 重试仍被拒绝");
      }
      await response.body?.cancel().catch(() => undefined);
      await sleep(retryAfterMs(response));
      continue;
    }
    if (response.status === 401) {
      if (maxAttempts > 1 && !refreshed && options.onUnauthorized) {
        refreshed = true;
        const ok = await options.onUnauthorized();
        if (ok) continue;
      }
      throw new AgendaError(401, "auth", "授权已失效，请重新授权");
    }
    if (response.status === 403) {
      throw new AgendaError(403, "forbidden", "权限不足");
    }
    if (response.status >= 500) {
      if (attempt >= maxAttempts) {
        throw new AgendaError(502, "server", "对方服务错误：HTTP " + response.status);
      }
      await response.body?.cancel().catch(() => undefined);
      await sleep(backoffDelay(attempt));
      continue;
    }
    return response;
  }
}

// SSRF 安全的 GET：手动跟随重定向，每一跳重新校验目标地址。
export async function agendaFetchSafe(
  rawUrl: string,
  init: RequestInit,
  options: AgendaFetchOptions = {},
): Promise<{ response: Response; finalUrl: URL }> {
  let url = assertSafeHttpsUrl(rawUrl, options.trustedDomains);
  for (let hop = 0; hop <= AGENDA_MAX_REDIRECTS; hop += 1) {
    options.validateTarget?.(url);
    const response = await agendaFetchRaw(url, { ...init, redirect: "manual" }, options);
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) return { response, finalUrl: url };
      await response.body?.cancel().catch(() => undefined);
      if (hop === AGENDA_MAX_REDIRECTS) {
        throw new AgendaError(502, "ssrf", "重定向次数超出上限");
      }
      // 相对 Location 以当前地址为基准解析，再整体重新校验（白名单同样逐跳适用）。
      const next = assertSafeHttpsUrl(new URL(location, url).href, options.trustedDomains);
      const headers = new Headers(init.headers);
      if (next.origin !== url.origin) {
        const remove: string[] = [];
        headers.forEach((_, key) => {
          if (!["accept", "accept-language", "content-type"].includes(key)) remove.push(key);
        });
        for (const key of remove) headers.delete(key);
        init = { ...init, credentials: "omit" };
      }
      if ([301, 302, 303].includes(response.status)) {
        for (const key of ["content-type", "content-length", "content-encoding", "transfer-encoding"]) headers.delete(key);
        init = { ...init, method: "GET", body: null };
      }
      init = { ...init, headers };
      url = next;
      continue;
    }
    return { response, finalUrl: url };
  }
  throw new AgendaError(502, "ssrf", "重定向次数超出上限");
}

// 读取响应体的字节数上限：先看 content-length，再按实际读到的字节封顶，
// 超限立刻中止读取（不把整个响应读进内存）。
export async function readBoundedBytes(
  response: Response,
  maximum = AGENDA_MAX_RESPONSE_BYTES,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maximum) {
    await response.body?.cancel().catch(() => undefined);
    throw new AgendaError(413, "parse", "订阅内容过大");
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maximum) throw new AgendaError(413, "parse", "订阅内容过大");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const joined = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return joined;
}

// 读取响应体并限制大小：先看 content-length，再按实际字节数封顶。
export async function readBoundedText(response: Response, max?: number): Promise<string> {
  return new TextDecoder().decode(await readBoundedBytes(response, max));
}
