import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:sockets") return { shortCircuit: true, url: "data:text/javascript,export function connect(){}" };
  if (specifier.endsWith("ssh-probe")) return { shortCircuit: true, url: "data:text/javascript,export class SshProbeError extends Error {} export function sshProbe(){}" };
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

const { handleVaultRequest } = await import("../src/vault-http.ts");
const { revealSecret, VaultError } = await import("../src/vault.ts");
const { toolPermissionOf } = await import("../src/tool-permissions.ts");
const sqlite = new DatabaseSync(":memory:");
const migration = (name) => readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8");
sqlite.exec(migration("0011_vault.sql"));
sqlite.exec(migration("0078_email_types.sql"));
sqlite.exec("INSERT INTO emails (id,address,created_at,updated_at) VALUES ('old','fixture@example.test',1,1)");
sqlite.exec(migration("0088_remove_vault_emails.sql"));
assert.throws(() => sqlite.prepare("SELECT * FROM emails"), /no such table/);
for (const name of ["list_emails", "get_email", "create_email", "update_email", "delete_email"]) {
  assert.equal(toolPermissionOf("vault_" + name), null);
}
for (const path of ["/api/vault/emails", "/api/vault/emails/old"]) {
  const request = new Request("https://fixture.example" + path);
  assert.equal(await handleVaultRequest(request, {}, {}, path), null);
}
await assert.rejects(revealSecret({}, {}, { kind: "email", id: "old" }, 0), VaultError);
console.log("vault email removal vectors passed (9 checks)");
