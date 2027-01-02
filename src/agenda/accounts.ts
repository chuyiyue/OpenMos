// Agenda 账户与集合管理（方案 §10）：账户 CRUD、发现集合并落库、同步健康状态、
// SSRF 可信域白名单读写。列表接口永不返回 credential_ref；凭据只走密封/引用。

import type { D1Database, Env } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import { revealCredential, sealCredential } from "./credentials";
import { deleteAccountOAuthData, hasMailReadScope, readAccountTokenScope } from "./oauth";
import { getProvider } from "./providers/registry";
import { assertSafeHttpsUrl } from "./http";
import { AgendaError, type AgendaAccountRow, type AgendaCollectionRow, type ProviderContext } from "./types";

// ---- 防循环：聚合 feed 令牌不允许登记为输入源 ------------------------------
// OpenMos 自己的只读订阅输出（/agenda/feed/:token.ics 与旧 /cal/:token.ics）
// 不能再作为 ICS 订阅或 CalDAV 服务器地址登记，否则同步引擎会把自己的输出
// 当输入，造成循环同步。路径形态命中即拒绝，令牌是否在库不区分。

const AGGREGATE_FEED_PATH_RE = /^\/(?:agenda\/feed|cal)\/([A-Za-z0-9_-]+)\.ics$/;

export function isAggregateFeedUrl(rawUrl: string): boolean {
  try {
    return AGGREGATE_FEED_PATH_RE.test(new URL(rawUrl).pathname);
  } catch {
    return false;
  }
}

export function assertNotAggregateFeedInput(rawUrl: string): void {
  if (isAggregateFeedUrl(rawUrl)) {
    throw new AgendaError(400, "parse", "OpenMos 的聚合订阅输出不能登记为输入源，这会造成循环同步");
  }
}

// ---- 账户 ------------------------------------------------------------------

export interface PublicAccount {
  id: string;
  provider: string;
  label: string;
  remote_account_id: string;
  enabled: number;
  auth_status: string;
  mail_scope_status?: "ok" | "needs_reauth" | "pending";
  created_at: number;
  updated_at: number;
  collection_count: number;
}

export async function listAccounts(db: D1Database, env?: Env): Promise<PublicAccount[]> {
  const list = rowsOf(
    await prepare(
      db,
      `SELECT a.id, a.provider, a.label, a.remote_account_id, a.enabled, a.auth_status, a.created_at, a.updated_at,
              (SELECT COUNT(*) FROM agenda_collections c WHERE c.account_id = a.id) AS collection_count
       FROM agenda_accounts a ORDER BY a.created_at ASC`,
    ).all<PublicAccount>(),
  );
  if (env) {
    for (const account of list) {
      if (account.provider !== "microsoft") continue;
      if (account.auth_status === "pending") {
        account.mail_scope_status = "pending";
      } else {
        const scope = await readAccountTokenScope(db, env, account.id).catch(() => null);
        account.mail_scope_status = hasMailReadScope(scope) ? "ok" : "needs_reauth";
      }
    }
  }
  return list;
}

export async function getAccount(db: D1Database, id: string): Promise<AgendaAccountRow | null> {
  return prepare(db, "SELECT * FROM agenda_accounts WHERE id = ?", [id]).first<AgendaAccountRow>();
}

// 创建接入账户：ics 走订阅地址凭据（密封）；oauth 先建 pending 账户，授权成功后
// 由回调写入远端身份与令牌引用；credentials（P1：CalDAV 应用密码、Todoist
// API 令牌）按适配器声明的表单字段收齐后整体密封成一份 JSON。
export async function createAccount(
  db: D1Database,
  env: Env,
  input: { provider: string; label: string; source_url?: string; config?: Record<string, string> },
  now: number,
): Promise<AgendaAccountRow> {
  const provider = getProvider(input.provider);
  if (!provider) throw new AgendaError(400, "unknown_provider", "未知数据源：" + input.provider);
  const label = input.label.trim();
  if (!label || label.length > 128) throw new AgendaError(400, "parse", "账户名称无效");

  let credentialRef: string | null = null;
  let remoteAccountId: string;
  if (provider.auth.method === "ics_url") {
    const sourceUrl = input.source_url?.trim();
    if (!sourceUrl) throw new AgendaError(400, "no_credential", "ICS 数据源需要订阅地址");
    // 防循环：聚合 feed 令牌不允许登记为输入源。
    assertNotAggregateFeedInput(sourceUrl);
    credentialRef = await sealCredential(env, sourceUrl);
    if (credentialRef == null) throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法密封订阅地址");
    remoteAccountId = "ics:" + newId("");
  } else if (provider.auth.method === "oauth") {
    remoteAccountId = "pending:" + newId("");
  } else if (provider.auth.method === "credentials") {
    // 只收适配器声明的字段；secret 字段与普通字段一起密封，永不落明文。
    const config: Record<string, string> = {};
    for (const field of provider.configFields) {
      const raw = input.config?.[field.key];
      const value = typeof raw === "string" ? raw.trim() : "";
      if (field.required && !value) throw new AgendaError(400, "parse", "请填写" + field.label);
      if (value.length > 2000) throw new AgendaError(400, "parse", field.label + "过长");
      config[field.key] = value;
    }
    if (config.server_url) {
      assertSafeHttpsUrl(config.server_url, await loadTrustedDomains(db));
      assertNotAggregateFeedInput(config.server_url);
    }
    const sealedPayload = JSON.stringify(config);
    credentialRef = await sealCredential(env, sealedPayload);
    if (credentialRef == null) throw new AgendaError(503, "no_credential", "VAULT_KEY 未配置，无法密封凭据");
    remoteAccountId = provider.id + ":" + newId("");
  } else {
    throw new AgendaError(400, "unknown_provider", "该数据源暂不支持面板创建");
  }

  const id = newId("agac_");
  await prepare(
    db,
    `INSERT INTO agenda_accounts (id, provider, label, remote_account_id, credential_ref, enabled, auth_status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 'pending', ?, ?)`,
    [id, input.provider, label, remoteAccountId, credentialRef, now, now],
  ).run();
  const account = await getAccount(db, id);
  if (!account) throw new AgendaError(500, "unknown", "账户创建失败");
  return account;
}

export async function updateAccount(
  db: D1Database,
  id: string,
  patch: { label?: unknown; enabled?: unknown },
  now: number,
): Promise<AgendaAccountRow | null> {
  const account = await getAccount(db, id);
  if (!account) return null;
  const sets: string[] = ["updated_at = ?"];
  const values: Array<string | number> = [now];
  if (typeof patch.label === "string") {
    const label = patch.label.trim();
    if (!label || label.length > 128) throw new AgendaError(400, "parse", "账户名称无效");
    sets.push("label = ?");
    values.push(label);
  }
  if (typeof patch.enabled === "boolean") {
    sets.push("enabled = ?");
    values.push(patch.enabled ? 1 : 0);
  }
  if (sets.length === 1) return account;
  await prepare(db, `UPDATE agenda_accounts SET ${sets.join(", ")} WHERE id = ?`, [...values, id]).run();
  return getAccount(db, id);
}

// 断开账户：删令牌、state、同步状态；默认连集合与缓存一起删，keep_cache=1
// 保留集合与事项作为历史只读（列表接口 join 账户，不再出现）。
export async function deleteAccount(db: D1Database, id: string, keepCache: boolean): Promise<boolean> {
  const account = await getAccount(db, id);
  if (!account) return false;
  await deleteAccountOAuthData(db, id);
  const collections = rowsOf(
    await prepare(db, "SELECT id FROM agenda_collections WHERE account_id = ?", [id]).all<{ id: string }>(),
  );
  for (const collection of collections) {
    await prepare(db, "DELETE FROM agenda_sync_state WHERE collection_id = ?", [collection.id]).run();
    if (!keepCache) {
      await prepare(db, "DELETE FROM agenda_events WHERE collection_id = ?", [collection.id]).run();
      await prepare(db, "DELETE FROM agenda_todos WHERE collection_id = ?", [collection.id]).run();
      await prepare(db, "DELETE FROM agenda_collections WHERE id = ?", [collection.id]).run();
    }
  }
  if (!keepCache) {
    const hasMailTable = !!(await prepare(db, "SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='mail_source'").first());
    if (hasMailTable) {
      await prepare(db, "DELETE FROM mail_message WHERE source_id IN (SELECT id FROM mail_source WHERE oauth_id = ?)", [id]).run();
      await prepare(db, "DELETE FROM mail_account WHERE source_id IN (SELECT id FROM mail_source WHERE oauth_id = ?)", [id]).run();
      await prepare(db, "DELETE FROM mail_source WHERE oauth_id = ?", [id]).run();
    }
  }
  await prepare(db, "DELETE FROM agenda_accounts WHERE id = ?", [id]).run();
  return true;
}

// ---- 发现与集合 -------------------------------------------------------------

// 授权成功/手动同步时跑发现：把远端日历/清单幂等落成集合（默认启用），并建
// 同步状态行让下一轮立即拉全量。已存在的集合不动用户偏好。
export async function discoverAndPersist(
  db: D1Database,
  env: Env,
  account: AgendaAccountRow,
  fetchImpl: typeof fetch,
  now: number,
): Promise<number> {
  const provider = getProvider(account.provider);
  if (!provider) throw new AgendaError(400, "unknown_provider", "未知数据源：" + account.provider);
  const credential = await revealCredential(env, account.credential_ref);
  const ctx: ProviderContext = { db, env, account, credential, now, fetchImpl };
  const remotes = await provider.discover(ctx);
  let created = 0;
  for (const remote of remotes) {
    const result = await prepare(
      db,
      `INSERT INTO agenda_collections (id, account_id, remote_id, kind, name, color, timezone, enabled, visible, reminder_enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1, ?, ?)
       ON CONFLICT(account_id, kind, remote_id) DO NOTHING`,
      [
        newId("agcl_"),
        account.id,
        remote.remoteId,
        remote.kind,
        remote.name.slice(0, 128),
        remote.color && COLLECTION_COLOR_RE.test(remote.color) ? remote.color : "#CC785C",
        remote.timezone ?? "Asia/Shanghai",
        now,
        now,
      ],
    ).run();
    const meta = (result as { meta?: { changes?: unknown } })?.meta;
    if (typeof meta?.changes === "number" && meta.changes === 1) {
      created += 1;
      const row = await prepare(
        db,
        "SELECT id FROM agenda_collections WHERE account_id = ? AND kind = ? AND remote_id = ?",
        [account.id, remote.kind, remote.remoteId],
      ).first<{ id: string }>();
      if (row) {
        await prepare(
          db,
          "INSERT INTO agenda_sync_state (collection_id, next_sync_at) VALUES (?, ?) ON CONFLICT(collection_id) DO NOTHING",
          [row.id, now],
        ).run();
      }
    }
  }
  return created;
}

// 凭据型数据源（P1：CalDAV / Todoist）的验证 + 发现：面板「验证」按钮与
// 授权按钮同一端点（POST /api/agenda/accounts/:id/authorize）。验证失败置
// auth_status=error，不动已缓存数据；成功置 ok 并立即发现集合。
export async function verifyAccountCredentials(
  db: D1Database,
  env: Env,
  accountId: string,
  fetchImpl: typeof fetch,
  now: number,
): Promise<{ ok: boolean; discovered: number; message: string }> {
  const account = await getAccount(db, accountId);
  if (!account) throw new AgendaError(404, "unknown", "账户不存在");
  const provider = getProvider(account.provider);
  if (!provider || provider.auth.method !== "credentials") {
    throw new AgendaError(400, "unknown_provider", "该数据源不使用凭据验证");
  }
  const credential = await revealCredential(env, account.credential_ref);
  const ctx: ProviderContext = { db, env, account, credential, now, fetchImpl };
  const result = await provider.checkConnection(ctx);
  if (!result.ok) {
    await prepare(db, "UPDATE agenda_accounts SET auth_status = 'error', updated_at = ? WHERE id = ?", [now, account.id]).run();
    return { ok: false, discovered: 0, message: result.message ?? "连接失败" };
  }
  await prepare(db, "UPDATE agenda_accounts SET auth_status = 'ok', updated_at = ? WHERE id = ?", [now, account.id]).run();
  const discovered = await discoverAndPersist(db, env, account, fetchImpl, now);
  return { ok: true, discovered, message: result.message ?? "连接成功" };
}

export async function listCollections(db: D1Database): Promise<Array<AgendaCollectionRow & { account_label: string; provider: string }>> {  return rowsOf(
    await prepare(
      db,
      `SELECT c.*, a.label AS account_label, a.provider
       FROM agenda_collections c JOIN agenda_accounts a ON a.id = c.account_id
       ORDER BY a.created_at ASC, c.created_at ASC`,
    ).all<AgendaCollectionRow & { account_label: string; provider: string }>(),
  );
}

export async function getCollection(db: D1Database, id: string): Promise<AgendaCollectionRow | null> {
  return prepare(db, "SELECT * FROM agenda_collections WHERE id = ?", [id]).first<AgendaCollectionRow>();
}

const COLLECTION_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TZ_RE = /^[A-Za-z0-9_+\-/]{1,64}$/;

export async function updateCollection(
  db: D1Database,
  id: string,
  patch: Record<string, unknown>,
  now: number,
): Promise<AgendaCollectionRow | null> {
  const collection = await getCollection(db, id);
  if (!collection) return null;
  const sets: string[] = ["updated_at = ?"];
  const values: Array<string | number> = [now];
  const pushBool = (field: string, key: string) => {
    if (typeof patch[key] === "boolean") {
      sets.push(`${field} = ?`);
      values.push(patch[key] ? 1 : 0);
    }
  };
  if (typeof patch.name === "string") {
    const name = patch.name.trim();
    if (!name || name.length > 128) throw new AgendaError(400, "parse", "集合名称无效");
    sets.push("name = ?");
    values.push(name);
  }
  if (typeof patch.color === "string") {
    if (!COLLECTION_COLOR_RE.test(patch.color)) throw new AgendaError(400, "parse", "颜色格式无效");
    sets.push("color = ?");
    values.push(patch.color);
  }
  if (typeof patch.timezone === "string") {
    if (!TZ_RE.test(patch.timezone)) throw new AgendaError(400, "parse", "时区名无效");
    sets.push("timezone = ?");
    values.push(patch.timezone);
  }
  pushBool("enabled", "enabled");
  pushBool("visible", "visible");
  pushBool("reminder_enabled", "reminder_enabled");
  if (sets.length > 1) {
    await prepare(db, `UPDATE agenda_collections SET ${sets.join(", ")} WHERE id = ?`, [...values, id]).run();
  }
  return getCollection(db, id);
}

// ---- 同步健康状态 ------------------------------------------------------------

export interface SyncStatusItem {
  account: PublicAccount;
  collections: Array<{
    collection: AgendaCollectionRow;
    state: {
      cursor: string | null;
      last_attempt_at: number | null;
      last_success_at: number | null;
      next_sync_at: number | null;
      failure_count: number;
      error_code: string | null;
      error_message: string | null;
    } | null;
  }>;
}

export async function listSyncStatus(db: D1Database): Promise<SyncStatusItem[]> {
  const accounts = await listAccounts(db);
  const out: SyncStatusItem[] = [];
  for (const account of accounts) {
    const collections = rowsOf(
      await prepare(
        db,
        `SELECT c.* FROM agenda_collections c WHERE c.account_id = ? ORDER BY c.created_at ASC`,
        [account.id],
      ).all<AgendaCollectionRow>(),
    );
    const items = [] as SyncStatusItem["collections"];
    for (const collection of collections) {
      const state = await prepare(
        db,
        `SELECT cursor, last_attempt_at, last_success_at, next_sync_at, failure_count, error_code, error_message
         FROM agenda_sync_state WHERE collection_id = ?`,
        [collection.id],
      ).first<SyncStatusItem["collections"][number]["state"]>();
      items.push({ collection, state });
    }
    out.push({ account, collections: items });
  }
  return out;
}

// ---- SSRF 可信域白名单 ----------------------------------------------------------
// 管理员可配（默认不启用）：agenda_meta 的 ssrf_trusted_domains 存 JSON 数组；
// 未设置或为空数组都视为不启用，走 P0-A 的域名 + 逐跳校验口径。

const TRUSTED_DOMAINS_KEY = "ssrf_trusted_domains";
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export async function loadTrustedDomains(db: D1Database): Promise<string[] | null> {
  const row = await prepare(db, "SELECT value_json FROM agenda_meta WHERE key = ?", [TRUSTED_DOMAINS_KEY]).first<{ value_json: string | null }>();
  if (!row?.value_json) return null;
  try {
    const parsed = JSON.parse(row.value_json) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed.filter((d): d is string => typeof d === "string");
  } catch {
    return null;
  }
}

export async function saveTrustedDomains(db: D1Database, domains: string[], now: number): Promise<string[]> {
  const normalized: string[] = [];
  for (const raw of domains) {
    const domain = raw.trim().toLowerCase().replace(/\.$/, "");
    if (!DOMAIN_RE.test(domain)) throw new AgendaError(400, "parse", "白名单条目不是合法域名：" + raw);
    if (!normalized.includes(domain)) normalized.push(domain);
  }
  if (normalized.length > 100) throw new AgendaError(400, "parse", "白名单条目过多（上限 100）");
  await prepare(
    db,
    "INSERT INTO agenda_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    [TRUSTED_DOMAINS_KEY, JSON.stringify(normalized), now],
  ).run();
  return normalized;
}
