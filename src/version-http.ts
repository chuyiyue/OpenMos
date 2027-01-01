import type { Env } from "./env";
import { json } from "./http";
import { resolveAppVersion, resolveDeployedAt } from "./version";

export function handleVersionRequest(request: Request, env: Env, path: string): Response | null {
  if (path !== "/api/version") return null;
  if (request.method.toUpperCase() !== "GET") {
    return json({ ok: false, error: "方法不允许" }, 405, { allow: "GET" });
  }
  // build stays the cache/poll identity (BUILD_ID). version is the date release.
  // deployedAt is null when the Worker var is absent, and the key is still sent.
  const build = env.BUILD_ID?.trim() || "dev";
  return json({
    version: resolveAppVersion(env),
    build,
    commit: build,
    deployedAt: resolveDeployedAt(env),
  });
}
