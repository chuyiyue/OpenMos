import { agendaFetchSafe, assertSafeHttpsUrl, readBoundedBytes } from "../agenda/http";
import { AgendaError } from "../agenda/types";
import { asRecord } from "./template";

export const MAX_REQUEST = 512 * 1024;
// 响应上限 1 MiB：响应体读取复用 Agenda 的封顶读取（超限立刻中止，不读完）。
const MAX_RESPONSE = 1024 * 1024;
export const LEASE_MS = 30_000;
const TIMEOUT_MS = 6500;

export class CloudMailError extends Error {
  readonly state: string;
  readonly retryAt: number;
  constructor(state: string, retryAt = 0) {
    super(state);
    this.state = state;
    this.retryAt = retryAt;
  }
}

// 429 的等待窗口原样尊重上游（秒数或 HTTP 日期），缺省按 60 秒冷却。
export function retryAtOf(response: Response): number {
  const raw = response.headers.get("retry-after")?.trim();
  const now = Date.now();
  if (!raw) return now + 60_000;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return now + Math.min(900000, seconds * 1000);
  const date = Date.parse(raw);
  return Number.isNaN(date) ? now + 60_000 : Math.min(now + 900000, date);
}

// 管理员只需要填主地址。可接受的写法：mail.example.com、http://mail.example.com、
// https://mail.example.com/、.../api、.../api/，统一成 https://mail.example.com/api
// 存储和使用。子路径（反代挂在 /cloudmail 之类）保留，路径末段是 api 就不再追加。
// 填了别的路径也照常规范化，只是多一个 api 段；非法写法（带查询串、片段、返回上一级）
// 直接拒绝，不静默拼出一个错地址。
export function cloudMailBase(raw: string): string {
  let input = raw.trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = "https://" + input;
  if (/[?#]/.test(input)) throw new CloudMailError("invalid_base");
  // http:// 与裸域名一样只是写法：先换成 https 再交出站层做内网/元数据判定
  input = input.replace(/^http:\/\//i, "https://");
  let url: URL;
  try {
    url = assertSafeHttpsUrl(input);
  } catch {
    throw new CloudMailError("invalid_base");
  }
  if (!url.hostname.includes(".")) throw new CloudMailError("invalid_base");
  // 先看原文再看解析后的路径：URL 解析会把 /../ 折叠掉，只看解析结果就会静默
  // 拼出一个用户没填的地址。
  const rawPath = input.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "").split(/[?#]/)[0];
  if (rawPath.split("/").some((part) => part === "." || part === "..")) throw new CloudMailError("invalid_base");
  // 路径段按原大小写保留（反代可能大小写敏感），末段的 api 判定不分大小写
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.includes(".") || parts.includes("..") || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) {
    throw new CloudMailError("invalid_base");
  }
  if (parts.length && parts.at(-1)!.toLowerCase() === "api") parts[parts.length - 1] = "api";
  else parts.push("api");
  return url.origin + "/" + parts.join("/");
}

export async function boundedJson(message: Request | Response, maximum: number, onBytes?: (bytes: number) => void): Promise<unknown> {
  const reader = message.body?.getReader();
  if (!reader || Number(message.headers.get("content-length")) > maximum) {
    await reader?.cancel();
    throw new CloudMailError("invalid_size");
  }
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        onBytes?.(bytes);
        return JSON.parse(text + decoder.decode());
      }
      bytes += value.byteLength;
      if (bytes > maximum) throw new CloudMailError("invalid_size");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

// 出站：Worker 直接 fetch 管理员填写的 CloudMail base，防护与 Agenda 同一条路
// （src/agenda/http.ts）——仅 HTTPS、默认端口、无 userinfo、拒绝 IP 字面量 /
// localhost / 云元数据地址、重定向手动逐跳复检、请求超时。这里只补 CloudMail
// 自己的两条口径：响应体字节上限与错误分类。
export async function cloudMailRequest(
  base: string, method: string, route: string, args: Record<string, unknown>, token: string | null,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  const url = new URL(cloudMailBase(base) + "/" + route);
  const headers = new Headers({ accept: "application/json", "accept-encoding": "identity" });
  if (token) headers.set("authorization", token);
  let body: string | undefined;
  if (method === "GET" || method === "DELETE") {
    for (const [key, value] of Object.entries(args)) url.searchParams.set(key, String(value));
    if (url.href.length > 8000) throw new CloudMailError("invalid_size");
  } else {
    headers.set("content-type", "application/json");
    body = JSON.stringify(args);
    if (new TextEncoder().encode(body).length > MAX_REQUEST) throw new CloudMailError("invalid_size");
  }
  // GET / login 失败可以安全重放；写请求失败时上游可能已经执行，按结果未知处理。
  const replayable = method === "GET" || route === "login";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const { response } = await agendaFetchSafe(url.toString(), { method, headers, body, signal: controller.signal },
      { fetchImpl: fetcher, retry: false, returnHttpErrors: true, validateTarget(target) {
        if (target.origin !== url.origin) throw new CloudMailError("forbidden");
      } });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      if (response.status === 401) throw new CloudMailError("unauthorized");
      if (response.status === 403) throw new CloudMailError("forbidden");
      if (response.status === 429) throw new CloudMailError("upstream_rate", retryAtOf(response));
      throw new CloudMailError(response.status >= 500 ? "upstream_server" : "upstream_http");
    }
    const result = asRecord(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(
      await readBoundedBytes(response, MAX_RESPONSE))));
    if (result?.code !== 200 || !Object.hasOwn(result, "data")) throw new CloudMailError("upstream_business");
    return result.data;
  } catch (error) {
    if (error instanceof CloudMailError) throw error;
    if (controller.signal.aborted) throw new CloudMailError(replayable ? "timeout" : "outcome_unknown");
    if (error instanceof SyntaxError) throw new CloudMailError("upstream_business");
    if (error instanceof AgendaError) {
      if (error.code === "parse") throw new CloudMailError("invalid_size");
      if (error.code === "rate_limited") throw new CloudMailError("upstream_rate", Date.now() + 60_000);
      if (error.code === "forbidden") throw new CloudMailError("forbidden");
      if (error.code === "auth") throw new CloudMailError("unauthorized");
      if (error.code === "server") throw new CloudMailError("upstream_server");
    }
    // 其余（地址被拒、重定向超限、网络错误）按出站失败分类：读可重放，写结果未知。
    throw new CloudMailError(replayable ? "network" : "outcome_unknown");
  } finally {
    clearTimeout(timer);
  }
}
