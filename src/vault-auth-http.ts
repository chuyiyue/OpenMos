import { panelActor } from "./oplog";
import { auditReveal } from "./oplog";
import { sealCredential } from "./agenda/credentials";
import type { Env } from "./env";
import { json, readJsonBody, rejectsSensitiveWrite } from "./http";
import { authConnection, authEndpoint, authToken, codeFromAuth, listAuth, testAuth, VaultAuthError } from "./vault-auth";

export async function handleVaultAuth(request: Request, env: Env, path: string): Promise<Response | null> {
  const operation = path.slice("/api/vault/auth/".length);
  const method = request.method;
  if (method !== "GET" && rejectsSensitiveWrite(request)) return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  try {
    if ((operation === "settings" && method === "GET") || (operation === "reveal" && method === "POST")) {
      const connection = await authConnection(env);
      if (!connection) return json({ ok: true, configured: false });
      if (method === "GET") return json({ ok: true, configured: true, endpoint: connection.endpoint });
      await auditReveal(env.DB, { actor: await panelActor(request, env), module: "保险库", action: "查看", text: "查看 Auth 令牌" });
      // Keep the address and disconnect action available after a key rotation.
      const token = await authToken(env, connection).catch((error) => {
        if (error instanceof VaultAuthError && error.state === "credential") return null;
        throw error;
      });
      return json({ ok: true, configured: true, endpoint: connection.endpoint, token });
    }
    if (operation === "settings" && method === "DELETE") {
      const result = await env.DB.prepare("DELETE FROM vault_auth WHERE id=1 AND lease_until<=?")
        .bind(Date.now()).run();
      if (!result.meta.changes && await authConnection(env)) throw new VaultAuthError("busy");
      return json({ ok: true });
    }
    if (operation === "settings" && method === "PUT") {
      const parsed = await readJsonBody(request, 8192, "请求体格式不正确");
      if (!parsed.ok) return parsed.response;
      const { address, token } = parsed.value;
      if (typeof address !== "string") throw new VaultAuthError("invalid_address");
      if (typeof token !== "string" || token.length > 4096 || !/^[\x21-\x7e]+$/.test(token.trim())) {
        throw new VaultAuthError("invalid_params");
      }
      const endpoint = authEndpoint(address);
      const tokenEnc = await sealCredential(env, token.trim());
      if (!tokenEnc) throw new VaultAuthError("credential");
      const result = await env.DB.prepare(`INSERT INTO vault_auth (id, endpoint, token_enc) VALUES (1, ?, ?)
        ON CONFLICT(id) DO UPDATE SET endpoint=excluded.endpoint, token_enc=excluded.token_enc, blocked_until=0, blocked_reason=''
        WHERE vault_auth.lease_until<=?`).bind(endpoint, tokenEnc, Date.now()).run();
      if (!result.meta.changes) throw new VaultAuthError("busy");
      return json({ ok: true, endpoint });
    }
    if (operation === "entries" && method === "GET") {
      const query = new URL(request.url).searchParams;
      const args = Object.fromEntries(query);
      return json({ ok: true, ...await listAuth(env, { ...args, limit: query.has("limit") ? Number(args.limit) : undefined }, true) });
    }
    if (operation === "test" && method === "POST") return json({ ok: true, ...await testAuth(env) });
    if (operation === "code" && method === "POST") {
      const parsed = await readJsonBody(request, 8192, "请求体格式不正确");
      if (!parsed.ok) return parsed.response;
      return json({ ok: true, ...await codeFromAuth(env, parsed.value, null) });
    }
    return null;
  } catch (error) {
    if (!(error instanceof VaultAuthError)) throw error;
    const status = {
      invalid_address: 400, invalid_params: 400, not_configured: 409, credential: 503,
      unauthorized: 502, forbidden: 503, rate: 429, busy: 409, not_found: 404,
      unsupported_entry: 422, audit: 500, timeout: 504, response: 502, network: 502, unavailable: 503,
    }[error.state];
    return json({ ok: false, state: error.state, error: error.message }, status);
  }
}
