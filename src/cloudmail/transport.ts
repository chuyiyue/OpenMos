import { assertSafeHttpsUrl } from "../agenda/http";
import { asRecord } from "./template";

export const MAX_REQUEST = 512 * 1024;
const MAX_RESPONSE = 1024 * 1024;
export const LEASE_MS = 30_000;

export class CloudMailError extends Error {
  constructor(readonly state: string, readonly retryAt = 0) { super(state); }
}

export function cloudMailBase(raw: string): string {
  const url = assertSafeHttpsUrl(raw);
  if (!url.hostname.includes(".") || /[?#]/.test(raw) || !/^\/(?:[A-Za-z0-9_-]+\/?)*$/.test(url.pathname)) {
    throw new CloudMailError("invalid_base");
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.slice(0, -1).includes("api")) throw new CloudMailError("invalid_base");
  if (parts.at(-1) !== "api") parts.push("api");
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

export async function cloudMailRequest(
  base: string, method: string, route: string, args: Record<string, unknown>, token: string | null,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  const url = new URL(cloudMailBase(base) + "/" + route);
  const headers = new Headers({ accept: "application/json" });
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
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const response = await fetcher(url, { method, headers, body, redirect: "manual", signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new CloudMailError("unauthorized");
      if (response.status === 403) throw new CloudMailError("forbidden");
      if (response.status === 429) {
        const retry = response.headers.get("retry-after");
        const now = Date.now();
        const seconds = Number(retry);
        const retryAt = retry && Number.isFinite(seconds) && seconds >= 0 ? now + seconds * 1000 : Date.parse(retry ?? "");
        throw new CloudMailError("upstream_rate", Number.isSafeInteger(retryAt) ? Math.max(now, retryAt) : now + 60_000);
      }
      throw new CloudMailError(response.status >= 500 ? "upstream_server" : "upstream_http");
    }
    const result = asRecord(await boundedJson(response, MAX_RESPONSE));
    if (result?.code !== 200 || !Object.hasOwn(result, "data")) throw new CloudMailError("upstream_business");
    return result.data;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new CloudMailError(method !== "GET" && route !== "login" ? "outcome_unknown" : "timeout");
    }
    if (error instanceof CloudMailError) throw error;
    if (error instanceof SyntaxError) throw new CloudMailError("upstream_business");
    throw new CloudMailError(method !== "GET" && route !== "login" ? "outcome_unknown" : "network");
  } finally {
    clearTimeout(timer);
  }
}

// The Worker fetch API cannot pin arbitrary DNS answers to a TLS connection.
// Use the authenticated egress relay, which resolves and pins the destination.
export function cloudMailEgress(env: { CLOUDMAIL_EGRESS_URL?: string; CLOUDMAIL_EGRESS_TOKEN?: string }): typeof fetch {
  return async (input, init) => {
    const { CLOUDMAIL_EGRESS_URL: relay, CLOUDMAIL_EGRESS_TOKEN: secret } = env;
    if (!relay || !secret || secret.length < 32) throw new CloudMailError("egress_unavailable");
    const endpoint = assertSafeHttpsUrl(relay);
    const headers = new Headers(init?.headers);
    const jwt = headers.get("authorization");
    headers.set("authorization", "Bearer " + secret);
    headers.set("x-cloudmail-destination", String(input));
    headers.set("x-cloudmail-method", init?.method ?? "GET");
    if (jwt) headers.set("x-cloudmail-token", jwt);
    return fetch(endpoint, { ...init, headers, method: "POST", redirect: "error" });
  };
}
