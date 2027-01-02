import { readFileSync, readdirSync } from "node:fs";
import { register } from "node:module";
import { extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === "cloudflare:sockets") return {
    url: "data:text/javascript,export function connect(){ throw Error('Unexpected socket'); }",
    shortCircuit: true,
  };
  try { return await next(specifier, context); } catch (error) {
    if (specifier.startsWith(".")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}
`),
);

const worker = (await import("../src/index.ts")).default;
const { sha256Hex, SESSION_COOKIE } = await import("../src/auth.ts");
const { createSession } = await import("../src/accounts.ts");

function makeD1() {
  const raw = new DatabaseSync(":memory:");
  const files = readdirSync(new URL("../migrations/", import.meta.url))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of files) {
    raw.exec(readFileSync(new URL("../migrations/" + name, import.meta.url), "utf8"));
  }
  const wrap = (sql, params = []) => ({
    bind: (...next) => wrap(sql, next),
    first: async () => {
      const row = raw.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    all: async () => ({ results: raw.prepare(sql).all(...params) }),
    run: async () => {
      const result = raw.prepare(sql).run(...params);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
  });
  return {
    raw,
    prepare: (sql) => wrap(sql),
    batch: async (statements) => {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      return results;
    },
  };
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
  ".json": "application/json",
};

// 本地静态资源伺服，模拟 Workers Assets 的 auto-trailing-slash。
const publicDir = new URL("../public/", import.meta.url).pathname;
async function serveAsset(request) {
  const { pathname } = new URL(request.url);
  const candidates = pathname === "/"
    ? ["index.html"]
    : [pathname.slice(1), pathname.slice(1) + ".html", pathname.slice(1) + "/index.html"];
  for (const candidate of candidates) {
    if (candidate.includes("..")) continue;
    try {
      const bytes = readFileSync(join(publicDir, candidate));
      return new Response(bytes, {
        status: 200,
        headers: { "content-type": MIME[extname(candidate)] ?? "application/octet-stream" },
      });
    } catch {
      // 试下一个候选。
    }
  }
  return new Response("not found", { status: 404 });
}

const db = makeD1();
const env = { DB: db, ASSETS: { fetch: serveAsset } };
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} };

db.raw
  .prepare("INSERT INTO users (id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)")
  .run("u_admin", "admin", "unused", "admin", 1);
const SESSION_TOKEN = "oauth-handshake-session";
await createSession(db, {
  id: await sha256Hex(SESSION_TOKEN),
  userId: "u_admin",
  userAgent: null,
  ip: null,
  expiresAt: Date.now() + 3600_000,
  createdAt: Date.now(),
});
const COOKIE = SESSION_COOKIE + "=" + SESSION_TOKEN;
db.raw
  .prepare(
    "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
  )
  .run(
    "agt_existing",
    "已有 Agent",
    await sha256Hex("hvm_agt_handshake_legacy"),
    JSON.stringify({ mcp: { read: true, write: true }, shared_info: { read: true, write: true } }),
    1,
  );
db.raw
  .prepare(
    "INSERT INTO agents (id, name, token_hash, status, permissions, created_at) VALUES (?, ?, ?, 'active', ?, ?)",
  )
  .run("agt_second", "第二个 Agent", await sha256Hex("hvm_agt_handshake_second"), JSON.stringify({}), 2);

export { worker, env, ctx, COOKIE, db };
