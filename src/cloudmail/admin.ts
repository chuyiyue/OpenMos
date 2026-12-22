import { revealCredential, sealCredential } from "../agenda/credentials";
import type { Env } from "../env";
import { json, methodNotAllowed, mutationGate, readJsonBody } from "../http";
import { toolPermissionOf } from "../tool-permissions";
import { panelActor } from "../oplog";
import { cleanCloudMail, listCloudMailAddresses, rows, testCloudMail, type Connection } from "./service";
import { asRecord, operationNames, operations } from "./template";
import { cloudMailBase, CloudMailError } from "./transport";

const invalid = () => json({ ok: false, error: "配置无效或已更新" }, 400);
type Config = Record<string, unknown>;
const inRange = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const grantNames = new Set<string>([...operationNames, "list_email:full", "list_all_email:full"]);
const ALIAS = /^[a-z][a-z0-9-]{0,23}$/;

// 连接别名是工具名 cloudmail_<alias>_<operation> 的区分段，管理员不再填它：
// 新建时从名称派生，编辑时沿用旧值。派生规则只求稳定可读，不求可逆。
function deriveAlias(name: string): string {
  const ascii = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  let base = ascii.replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "");
  if (!/^[a-z]/.test(base)) base = base ? "mail-" + base : "";
  // 中文名等派生不出可用 ASCII 时给一个稳定标识：mail-xxxx
  if (!base) base = "mail-" + Math.random().toString(36).slice(2, 6);
  return base.slice(0, 24).replace(/-+$/, "");
}

// 重名不打扰管理员：冲突就加 -2、-3…，仍然只在 24 位以内。
async function uniqueAlias(db: Env["DB"], wanted: string): Promise<string> {
  const taken = new Set((await rows<{ alias: string }>(db, "SELECT alias FROM cloudmail_connections"))
    .map((row) => row.alias));
  let candidate = wanted;
  for (let index = 2; taken.has(candidate) || operationNames.some((op) => toolPermissionOf(candidate + "_" + op)); index++) {
    const suffix = "-" + index;
    candidate = wanted.slice(0, 24 - suffix.length).replace(/-+$/, "") + suffix;
    if (index > 999) candidate = "mail-" + Math.random().toString(36).slice(2, 6);
  }
  return ALIAS.test(candidate) ? candidate : "mail-" + Math.random().toString(36).slice(2, 6);
}

async function save(env: Env, body: Config, current?: Connection) {
  const { name, base, email, password, accounts, enabled, approval, rate, concurrent, grants, links, version } = body;
  if (typeof name !== "string" || !name.trim() || name.length > 80 ||
    typeof base !== "string" || base.length > 1000 ||
    typeof email !== "string" || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ||
    typeof password !== "string" || password.length > 1024 ||
    !Array.isArray(accounts) || accounts.length > 100 || !accounts.every((id) => inRange(id, 1, Number.MAX_SAFE_INTEGER)) ||
    typeof enabled !== "boolean" || typeof approval !== "boolean" ||
    !inRange(rate, 1, 120) || !inRange(concurrent, 1, 8) ||
    !Array.isArray(grants) || grants.length > 200 || !Array.isArray(links) || links.length > 50 ||
    (current && version !== current.version)) return invalid();
  // 编辑沿用旧别名：已经授权出去的 cloudmail_<alias>_<operation> 不能随改名漂移。
  // 新建时调用方显式传了 alias 就用它（旧客户端兼容），否则从名称派生、重名自动加后缀。
  const explicit = typeof body.alias === "string" && body.alias !== "" ? body.alias : undefined;
  if (current && explicit !== undefined && explicit !== current.alias) return invalid();
  if (explicit !== undefined && !ALIAS.test(explicit)) return invalid();
  const alias = current ? current.alias : await uniqueAlias(env.DB, explicit ?? deriveAlias(name));
  let normalized: string;
  try { normalized = cloudMailBase(base); } catch { return invalid(); }
  if (!password && (!current || normalized !== current.base || email !== current.email)) return invalid();
  const secret = password ? await sealCredential(env, password) :
    current && await revealCredential(env, current.credential_enc) ? current.credential_enc : null;
  if (!secret) return json({ ok: false, error: "凭据密封不可用" }, 400);
  const agentIds = new Set((await rows<{ id: string }>(env.DB, "SELECT id FROM agents")).map((agent) => agent.id));
  const selected: { agent: string; operation: string }[] = [];
  for (const value of grants) {
    const row = asRecord(value);
    if (!row || typeof row.agent !== "string" || !agentIds.has(row.agent) ||
      typeof row.operation !== "string" || !grantNames.has(row.operation)) return invalid();
    if (!selected.some((grant) => grant.agent === row.agent && grant.operation === row.operation)) {
      selected.push({ agent: row.agent, operation: row.operation });
    }
  }
  const appIds = new Set((await rows<{ id: string }>(env.DB, "SELECT id FROM oauth_apps")).map((app) => app.id));
  const bindings = new Map<string, string>();
  for (const value of links) {
    const row = asRecord(value);
    if (!row || typeof row.app !== "string" || !appIds.has(row.app) || bindings.has(row.app) ||
      typeof row.agent !== "string" || !agentIds.has(row.agent)) return invalid();
    bindings.set(row.app, row.agent);
  }
  const db = env.DB;
  const id = current?.id ?? crypto.randomUUID();
  const nextVersion = (current?.version ?? 0) + 1;
  const values = [name.trim(), normalized, email, secret, JSON.stringify([...new Set(accounts)]),
    Number(enabled), Number(approval), rate, concurrent];
  // The random edit token gates grant replacement within the same D1 batch.
  const edit = crypto.randomUUID();
  const update = current
    ? db.prepare(`UPDATE cloudmail_connections SET name=?,base=?,email=?,credential_enc=?,accounts=?,enabled=?,approval=?,
      max_rate=?,max_concurrent=?,edit_token=?,version=version+1,failures=0,blocked_until=0 WHERE id=? AND version=?`)
      .bind(...values, edit, id, current.version)
    : db.prepare(`INSERT INTO cloudmail_connections
      (name,base,email,credential_enc,accounts,enabled,approval,max_rate,max_concurrent,edit_token,id,alias)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).bind(...values, edit, id, alias);
  await db.batch([
    update,
    db.prepare(`DELETE FROM cloudmail_grants WHERE connection_id=? AND EXISTS(
      SELECT 1 FROM cloudmail_connections WHERE id=? AND edit_token=?)`).bind(id, id, edit),
    db.prepare(`UPDATE cloudmail_approvals SET state='revoked', payload_enc=NULL WHERE connection_id=?
      AND state IN ('pending','approved') AND EXISTS(SELECT 1 FROM cloudmail_connections WHERE id=? AND edit_token=?)`).bind(id, id, edit),
    db.prepare(`DELETE FROM cloudmail_oauth_links WHERE connection_id=? AND EXISTS(
      SELECT 1 FROM cloudmail_connections WHERE id=? AND edit_token=?)`).bind(id, id, edit),
    ...(current && (normalized !== current.base || email !== current.email || password)
      ? [db.prepare(`DELETE FROM cloudmail_addresses WHERE connection_id=? AND EXISTS(
          SELECT 1 FROM cloudmail_connections WHERE id=? AND edit_token=?)`).bind(id, id, edit)] : []),
    ...[...bindings].map(([app, agent]) => db.prepare(`INSERT INTO cloudmail_oauth_links
      SELECT id, ?, ? FROM cloudmail_connections WHERE id=? AND edit_token=?`).bind(app, agent, id, edit)),
    ...selected.map(({ agent, operation }) => db.prepare(`INSERT INTO cloudmail_grants
      SELECT id, ?, ? FROM cloudmail_connections WHERE id=? AND edit_token=?`).bind(agent, operation, id, edit)),
  ]);
  const saved = await db.prepare("SELECT version FROM cloudmail_connections WHERE id=? AND edit_token=?").bind(id, edit).first();
  return saved ? json({ ok: true, id, version: nextVersion }) : invalid();
}

function preview(operation: string, value: Config, sender?: string) {
  if (operation === "send_email") return {
    sender, accountId: value.accountId, receiveEmail: value.receiveEmail, subject: value.subject,
    summary: String(value.text || value.content || "").slice(0, 320),
    attachments: Array.isArray(value.attachments) ? value.attachments.map((file) => asRecord(file)?.filename) : [],
  };
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "password" && key !== "token"));
}

export async function handleCloudMailAdmin(request: Request, env: Env, path: string): Promise<Response | null> {
  const match = /^\/api\/cloudmail(?:\/(connections|approvals)\/([a-f0-9-]{36})(\/(?:test|addresses))?)?$/.exec(path);
  if (!match) return null;
  const [, resource, id, test] = match;
  const method = request.method;
  const db = env.DB;
  if (method !== "GET") {
    const gate = await mutationGate(request);
    if (gate) return gate;
  }
  try {
    if (!resource && method === "GET") {
      await cleanCloudMail(db);
      const connections = await rows<Connection>(db, `SELECT id,alias,name,base,email,accounts,approval,enabled,
        version,max_rate,max_concurrent FROM cloudmail_connections ORDER BY name`);
      const grants = await rows(db, "SELECT connection_id, agent_id AS agent, operation FROM cloudmail_grants");
      const apps = await rows(db, "SELECT id, name FROM oauth_apps ORDER BY name");
      const links = await rows(db, "SELECT connection_id, app_id AS app, agent_id AS agent FROM cloudmail_oauth_links");
      const agents = await rows(db, "SELECT id, name FROM agents ORDER BY name");
      const pending = await rows<{ id: string; agent: string; connection: string; operation: string; payload_enc: string; expires: number }>(db,
        `SELECT p.id, coalesce(a.name,p.agent_id) AS agent, c.name AS connection, p.operation, p.payload_enc,p.expires
          FROM cloudmail_approvals p JOIN cloudmail_connections c ON c.id=p.connection_id
          LEFT JOIN agents a ON a.id=p.agent_id WHERE p.state='pending' AND p.expires>? ORDER BY p.expires LIMIT 100`, Date.now());
      const approvals = await Promise.all(pending.map(async ({ payload_enc, ...item }) => {
        const clear = await revealCredential(env, payload_enc);
        const parsed = clear ? asRecord(JSON.parse(clear)) : null;
        const args = asRecord(parsed?.args);
        return { ...item, details: args ? preview(item.operation, args, typeof parsed?.sender === "string" ? parsed.sender : undefined) : null };
      }));
      return json({ ok: true, connections: connections.map((row) => ({ ...row, credential: "••••••••", accounts: JSON.parse(row.accounts) })),
        grants, agents, apps, links, approvals, operations: operationNames.map((key) => ({ key, route: operations[key].route,
          write: operations[key].method !== "GET", admin: /^(allEmail|user|regKey)\//.test(operations[key].route) })) });
    }
    if (!resource && method === "POST") {
      const body = await readJsonBody(request, 64 * 1024);
      return body.ok ? await save(env, body.value) : body.response;
    }
    if (resource === "connections" && id) {
      const current = await db.prepare("SELECT * FROM cloudmail_connections WHERE id=?").bind(id).first<Connection>();
      if (!current) return json({ ok: false, error: "连接不存在" }, 404);
      if (test === "/test" && method === "POST") {
        return json({ ok: true, ...await testCloudMail(env, current, await panelActor(request, env)) });
      }
      if (test === "/addresses" && method === "POST") {
        const body = await readJsonBody(request, 1024);
        return body.ok ? json({ ok: true, ...await listCloudMailAddresses(env, current, await panelActor(request, env), body.value) }) : body.response;
      }
      if (!test && method === "PUT") {
        const body = await readJsonBody(request, 64 * 1024);
        return body.ok ? await save(env, body.value, current) : body.response;
      }
      if (!test && method === "DELETE") {
        await db.prepare("DELETE FROM cloudmail_connections WHERE id=?").bind(id).run();
        return json({ ok: true });
      }
    }
    if (resource === "approvals" && !test && id && method === "POST") {
      const body = await readJsonBody(request, 1024);
      if (!body.ok) return body.response;
      const state = body.value.decision;
      if (state !== "approved" && state !== "rejected") return invalid();
      const now = Date.now();
      const actor = await panelActor(request, env);
      const decided = await db.prepare(`UPDATE cloudmail_approvals SET state=?, reviewed_by=?, reviewed_at=?,
        payload_enc=NULL WHERE id=? AND state='pending' AND expires>? AND payload_enc IS NOT NULL AND EXISTS(
          SELECT 1 FROM cloudmail_connections c WHERE c.id=connection_id AND c.enabled=1 AND c.version=cloudmail_approvals.version
        ) RETURNING id`).bind(state, actor, now, id, now).first();
      return decided ? json({ ok: true }) : invalid();
    }
    return methodNotAllowed(resource === "connections" ? "POST, PUT, DELETE" : resource ? "POST" : "GET, POST");
  } catch (error) {
    const state = error instanceof CloudMailError ? error.state : "cloudmail_unavailable";
    return json({ ok: false, error: state }, 409);
  }
}
