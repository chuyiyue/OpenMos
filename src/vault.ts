// vault_access_log 只是审计事实源：读取记录的展示已归入系统日志（oplog
// 的「保险库」board，见 revealSecret 里的 logOp 与 src/oplog.ts）。本表不再
// 有自己的前端视图，也不再对外提供查询接口。

import { decryptString, resolveContentKey, sealString, vaultKeyOf as vaultKey } from "./crypto";
import type { ContentKey } from "./crypto";
import { prepare } from "./registry";
import type { D1Database, Env } from "./env";
import { logOp } from "./oplog";
import { rowsOf } from "./util";
export { vaultKeyOf as vaultKey } from "./crypto";

export class VaultError extends Error {
  status: number;
  // Optional machine-readable fields merged into the JSON error body
  // (e.g. the duplicate entry's id/issuer on a 409, or a key-state code
  // the vault page uses to explain a whole-page failure).
  detail: Record<string, unknown> | undefined;
  constructor(message: string, status = 400, detail?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export function newId(prefix: string): string {
  return prefix + "_" + crypto.randomUUID().replace(/-/g, "").slice(0, 24);
}

export interface VaultEntryRow {
  id: string;
  name: string;
  url: string;
  username: string;
  password_enc: string;
  tail: string;
  note: string;
  group_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface GatewayRow {
  id: string;
  name: string;
  proto: string;
  base_url: string;
  models: string;
  key_enc: string;
  tail: string;
  status: string;
  group_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface VaultGroupRow {
  id: string;
  name: string;
  created_at: number;
  member_count: number;
  sort_order: number;
}

export const NAME_MAX = 60;
const URL_MAX = 300;
const USERNAME_MAX = 120;
const NOTE_MAX = 300;
const SECRET_MAX = 2000;
const PROTO_MAX = 128;
const MODELS_MAX = 60;
export function optText(body: Record<string, unknown>, key: string, max: number, label: string): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new VaultError(label + "格式不正确");
  const trimmed = value.trim();
  if (trimmed.length > max) throw new VaultError(label + "太长了");
  return trimmed;
}

export function reqText(body: Record<string, unknown>, key: string, max: number, label: string): string {
  const value = optText(body, key, max, label);
  if (!value) throw new VaultError("请填写" + label);
  return value;
}

// ---- secret sealing -------------------------------------------------------

// JS callers (totp-http, vault-totp) check the key state before sealing or
// opening; the value of VAULT_KEY decides whether a save/reveal is possible.
export async function sealSecret(env: Env, plaintext: string): Promise<string> {
  const key = vaultKey(env);
  if (key.state === "invalid") throw new VaultError("保险库密钥配置不正确，暂时不能保存值", 503);
  if (key.state !== "on") throw new VaultError("保险库密钥未配置，暂时不能保存值", 503);
  const sealed = await sealString(key, plaintext);
  if (sealed === null) throw new VaultError("保险库密钥未配置，暂时不能保存值", 503);
  return sealed;
}

// Exported so vault-totp.ts (codes, reveal, import) opens secrets through the
// exact same envelope and error language as entries/gateways.
export async function openSecret(env: Env, stored: string): Promise<string> {
  if (!stored) return "";
  const key = vaultKey(env);
  if (key.state === "invalid") throw new VaultError("保险库密钥配置不正确，无法查看", 503);
  if (key.state !== "on") throw new VaultError("保险库密钥未配置，无法查看", 503);
  const plain = await decryptString(key.raw, stored);
  if (plain === null) throw new VaultError("解密失败，保险库密钥可能不正确", 500);
  return plain;
}

function tailOf(secret: string): string {
  return secret.slice(-4);
}

// ---- groups (one pool shared by entries, gateways and TOTP entries) --------

// TOTP rows live in the table added by migration 0033. Counting them here
// keeps the group page honest without making the whole list fail on a database
// where that migration has not been applied yet (local dev, older deploy):
// the count just stays at what entries+gateways report.
async function totpGroupCounts(db: D1Database): Promise<Map<string, number>> {
  try {
    const rows = rowsOf(
      await prepare(
        db,
        "SELECT group_id, COUNT(*) AS total FROM vault_totp WHERE group_id IS NOT NULL GROUP BY group_id",
      ).all<{ group_id: string; total: number }>(),
    );
    return new Map(rows.map((row) => [row.group_id, Number(row.total) || 0]));
  } catch {
    return new Map();
  }
}

export function groupPublic(row: VaultGroupRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    created_at: row.created_at,
    member_count: row.member_count,
    sort_order: row.sort_order ?? 0,
  };
}

export async function getGroup(db: D1Database, id: string): Promise<VaultGroupRow | null> {
  const row = await prepare(
    db,
    "SELECT id, name, created_at, sort_order, " +
      "(SELECT COUNT(*) FROM vault_entries WHERE group_id = vault_groups.id) + " +
      "(SELECT COUNT(*) FROM gateways WHERE group_id = vault_groups.id) AS member_count " +
      "FROM vault_groups WHERE id = ?",
    [id],
  ).first<VaultGroupRow>();
  if (row) row.member_count = Number(row.member_count || 0) + ((await totpGroupCounts(db)).get(row.id) ?? 0);
  return row;
}

export async function listGroups(db: D1Database): Promise<VaultGroupRow[]> {
  const rows = rowsOf(
    await prepare(
      db,
      "SELECT id, name, created_at, sort_order, " +
        "(SELECT COUNT(*) FROM vault_entries WHERE group_id = vault_groups.id) + " +
        "(SELECT COUNT(*) FROM gateways WHERE group_id = vault_groups.id) AS member_count " +
        "FROM vault_groups ORDER BY sort_order ASC, created_at ASC, id ASC",
    ).all<VaultGroupRow>(),
  );
  const totpCounts = await totpGroupCounts(db);
  for (const row of rows) row.member_count = Number(row.member_count || 0) + (totpCounts.get(row.id) ?? 0);
  return rows;
}

export async function createGroup(db: D1Database, body: Record<string, unknown>, now: number): Promise<VaultGroupRow> {
  const tail = await prepare(db, "SELECT COALESCE(MAX(sort_order), 0) AS m FROM vault_groups").first<{ m: number | string }>();
  const row: VaultGroupRow = {
    id: newId("vg"),
    name: reqText(body, "name", NAME_MAX, "分组名"),
    created_at: now,
    member_count: 0,
    sort_order: (tail ? Number(tail.m) || 0 : 0) + 10,
  };
  await prepare(db, "INSERT INTO vault_groups (id, name, created_at, sort_order) VALUES (?, ?, ?, ?)", [row.id, row.name, row.created_at, row.sort_order]).run();
  return row;
}

// Reorder persists the panel's drag / arrow order: ids is the full new
// order for the vault pool; every id must exist. sort_order is rewritten
// densely (10, 20, 30…) so later inserts can still append.
export async function reorderGroups(db: D1Database, ids: unknown): Promise<void> {
  if (!Array.isArray(ids) || ids.length > 500 || ids.some((id) => typeof id !== "string" || !id)) {
    throw new VaultError("排序格式不正确");
  }
  const unique = [...new Set(ids as string[])];
  const rows = rowsOf(await prepare(db, "SELECT id FROM vault_groups").all<{ id: string }>());
  const known = new Set(rows.map((row) => row.id));
  if (unique.some((id) => !known.has(id))) throw new VaultError("分组不存在", 404);
  for (let i = 0; i < unique.length; i++) {
    await prepare(db, "UPDATE vault_groups SET sort_order = ? WHERE id = ?", [(i + 1) * 10, unique[i]]).run();
  }
}

export async function updateGroup(db: D1Database, id: string, body: Record<string, unknown>): Promise<VaultGroupRow> {
  const row = await getGroup(db, id);
  if (!row) throw new VaultError("分组不存在", 404);
  const name = optText(body, "name", NAME_MAX, "分组名");
  if (name !== undefined) {
    if (!name) throw new VaultError("请填写分组名");
    row.name = name;
  }
  await prepare(db, "UPDATE vault_groups SET name = ? WHERE id = ?", [row.name, row.id]).run();
  return row;
}

export async function deleteGroup(db: D1Database, id: string): Promise<VaultGroupRow> {
  const row = await getGroup(db, id);
  if (!row) throw new VaultError("分组不存在", 404);
  await prepare(db, "UPDATE vault_entries SET group_id = NULL WHERE group_id = ?", [id]).run();
  await prepare(db, "UPDATE gateways SET group_id = NULL WHERE group_id = ?", [id]).run();
  // Same delete semantics as entries/gateways: TOTP rows fall back to
  // ungrouped, they are never deleted along with the group.
  try {
    await prepare(db, "UPDATE vault_totp SET group_id = NULL WHERE group_id = ?", [id]).run();
  } catch {
    // Migration 0033 not applied yet: nothing to ungroup.
  }
  await prepare(db, "DELETE FROM vault_groups WHERE id = ?", [id]).run();
  return row;
}

// Resolves an optional group reference for entries/gateways/TOTP entries.
// Absent means "leave unchanged" for updates; null or blank means ungrouped;
// a present id must exist in the vault pool.
export async function optGroupId(db: D1Database, body: Record<string, unknown>): Promise<string | null | undefined> {
  const value = body["group_id"];
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new VaultError("分组不正确");
  const group = await getGroup(db, value);
  if (!group) throw new VaultError("分组不存在");
  return value;
}

// ---- entries --------------------------------------------------------------

export function entryPublic(row: VaultEntryRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    url: row.url,
    username: row.username,
    tail: row.tail,
    note: row.note,
    group_id: row.group_id ?? null,
    has_password: row.password_enc !== "",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function getEntry(db: D1Database, id: string): Promise<VaultEntryRow | null> {
  return prepare(db, "SELECT * FROM vault_entries WHERE id = ?", [id]).first<VaultEntryRow>();
}

export async function listEntries(db: D1Database): Promise<VaultEntryRow[]> {
  return rowsOf(await prepare(db, "SELECT * FROM vault_entries ORDER BY updated_at DESC, id DESC").all<VaultEntryRow>());
}

export async function createEntry(db: D1Database, env: Env, body: Record<string, unknown>, now: number): Promise<VaultEntryRow> {
  const name = reqText(body, "name", NAME_MAX, "名称");
  const url = optText(body, "url", URL_MAX, "网址") ?? "";
  const username = optText(body, "username", USERNAME_MAX, "账号") ?? "";
  const note = optText(body, "note", NOTE_MAX, "备注") ?? "";
  const groupId = (await optGroupId(db, body)) ?? null;
  const password = body["password"];
  if (typeof password !== "string" || !password) throw new VaultError("请填写密码");
  if (password.length > SECRET_MAX) throw new VaultError("密码太长了");
  const row: VaultEntryRow = {
    id: newId("sec"),
    name,
    url,
    username,
    password_enc: await sealSecret(env, password),
    tail: tailOf(password),
    note,
    group_id: groupId,
    created_at: now,
    updated_at: now,
  };
  await prepare(
    db,
    "INSERT INTO vault_entries (id, name, url, username, password_enc, tail, note, group_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [row.id, row.name, row.url, row.username, row.password_enc, row.tail, row.note, row.group_id, row.created_at, row.updated_at],
  ).run();
  return row;
}

export async function updateEntry(db: D1Database, env: Env, id: string, body: Record<string, unknown>, now: number): Promise<VaultEntryRow> {
  const row = await getEntry(db, id);
  if (!row) throw new VaultError("条目不存在", 404);
  const name = optText(body, "name", NAME_MAX, "名称");
  if (name !== undefined) {
    if (!name) throw new VaultError("请填写名称");
    row.name = name;
  }
  const url = optText(body, "url", URL_MAX, "网址");
  if (url !== undefined) row.url = url;
  const username = optText(body, "username", USERNAME_MAX, "账号");
  if (username !== undefined) row.username = username;
  const note = optText(body, "note", NOTE_MAX, "备注");
  if (note !== undefined) row.note = note;
  const groupId = await optGroupId(db, body);
  if (groupId !== undefined) row.group_id = groupId;
  const password = body["password"];
  if (typeof password === "string" && password !== "") {
    if (password.length > SECRET_MAX) throw new VaultError("密码太长了");
    row.password_enc = await sealSecret(env, password);
    row.tail = tailOf(password);
  }
  row.updated_at = now;
  await prepare(
    db,
    "UPDATE vault_entries SET name = ?, url = ?, username = ?, password_enc = ?, tail = ?, note = ?, group_id = ?, updated_at = ? WHERE id = ?",
    [row.name, row.url, row.username, row.password_enc, row.tail, row.note, row.group_id, row.updated_at, row.id],
  ).run();
  return row;
}

export async function deleteEntry(db: D1Database, id: string): Promise<VaultEntryRow> {
  const row = await getEntry(db, id);
  if (!row) throw new VaultError("条目不存在", 404);
  await prepare(db, "DELETE FROM vault_entries WHERE id = ?", [id]).run();
  return row;
}

// ---- gateways -------------------------------------------------------------

export function gatewayPublic(row: GatewayRow): Record<string, unknown> {
  return {
    id: row.id,
    name: row.name,
    proto: row.proto,
    base_url: row.base_url,
    models: row.models,
    tail: row.tail,
    status: row.status,
    group_id: row.group_id ?? null,
    has_key: row.key_enc !== "",
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function getGateway(db: D1Database, id: string): Promise<GatewayRow | null> {
  return prepare(db, "SELECT * FROM gateways WHERE id = ?", [id]).first<GatewayRow>();
}

export async function listGateways(db: D1Database): Promise<GatewayRow[]> {
  return rowsOf(await prepare(db, "SELECT * FROM gateways ORDER BY created_at ASC, id ASC").all<GatewayRow>());
}

function cleanStatus(value: unknown, fallback: string): string {
  return value === "active" || value === "paused" ? value : fallback;
}

export async function createGateway(db: D1Database, env: Env, body: Record<string, unknown>, now: number): Promise<GatewayRow> {
  const name = reqText(body, "name", NAME_MAX, "名称");
  const proto = optText(body, "proto", PROTO_MAX, "协议") ?? "";
  const baseUrl = optText(body, "base_url", URL_MAX, "地址") ?? "";
  const models = optText(body, "models", MODELS_MAX, "模型") ?? "";
  const groupId = (await optGroupId(db, body)) ?? null;
  const key = body["key"];
  if (typeof key !== "string" || !key) throw new VaultError("请填写密钥");
  if (key.length > SECRET_MAX) throw new VaultError("密钥太长了");
  const row: GatewayRow = {
    id: newId("gw"),
    name,
    proto,
    base_url: baseUrl,
    models,
    key_enc: await sealSecret(env, key),
    tail: tailOf(key),
    status: cleanStatus(body["status"], "paused"),
    group_id: groupId,
    created_at: now,
    updated_at: now,
  };
  await prepare(
    db,
    "INSERT INTO gateways (id, name, proto, base_url, models, key_enc, tail, status, group_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [row.id, row.name, row.proto, row.base_url, row.models, row.key_enc, row.tail, row.status, row.group_id, row.created_at, row.updated_at],
  ).run();
  return row;
}

export async function updateGateway(db: D1Database, env: Env, id: string, body: Record<string, unknown>, now: number): Promise<GatewayRow> {
  const row = await getGateway(db, id);
  if (!row) throw new VaultError("网关不存在", 404);
  const name = optText(body, "name", NAME_MAX, "名称");
  if (name !== undefined) {
    if (!name) throw new VaultError("请填写名称");
    row.name = name;
  }
  const proto = optText(body, "proto", PROTO_MAX, "协议");
  if (proto !== undefined) row.proto = proto;
  const baseUrl = optText(body, "base_url", URL_MAX, "地址");
  if (baseUrl !== undefined) row.base_url = baseUrl;
  const models = optText(body, "models", MODELS_MAX, "模型");
  if (models !== undefined) row.models = models;
  if (body["status"] !== undefined) row.status = cleanStatus(body["status"], row.status);
  const groupId = await optGroupId(db, body);
  if (groupId !== undefined) row.group_id = groupId;
  const key = body["key"];
  if (typeof key === "string" && key !== "") {
    if (key.length > SECRET_MAX) throw new VaultError("密钥太长了");
    row.key_enc = await sealSecret(env, key);
    row.tail = tailOf(key);
  }
  row.updated_at = now;
  await prepare(
    db,
    "UPDATE gateways SET name = ?, proto = ?, base_url = ?, models = ?, key_enc = ?, tail = ?, status = ?, group_id = ?, updated_at = ? WHERE id = ?",
    [row.name, row.proto, row.base_url, row.models, row.key_enc, row.tail, row.status, row.group_id, row.updated_at, row.id],
  ).run();
  return row;
}

export async function deleteGateway(db: D1Database, id: string): Promise<GatewayRow> {
  const row = await getGateway(db, id);
  if (!row) throw new VaultError("网关不存在", 404);
  await prepare(db, "DELETE FROM gateways WHERE id = ?", [id]).run();
  return row;
}

// ---- reveal + access log ----------------------------------------------------

// 一次读取的归属口径：审计事实源（vault_access_log）与展示面（oplog）用
// 同一份信息，两者分开写。
export interface RevealActor {
  // 面板请求的管理员名（panelActor 的口径），只用于 oplog。
  panel: string;
  // vault_access_log.actor：面板路径为 null；阶段 6 的 MCP/Agent 调用填
  // Agent 名。非空时同一个名字也进 oplog 的 actor 与文案。
  agent: string | null;
}

const REVEAL_LABELS = {
  entry: "查看条目密码",
  gateway: "查看网关密钥",
  totp: "查看验证码密钥",
} as const;

function revealLogText(kind: keyof typeof REVEAL_LABELS, name: string, agent: string | null): string {
  const base = `${REVEAL_LABELS[kind]} · ${name}`;
  return agent ? `${base}（Agent ${agent}）` : base;
}

export async function revealSecret(
  db: D1Database,
  env: Env,
  body: Record<string, unknown>,
  now: number,
  actor: RevealActor = { panel: "管理员", agent: null },
): Promise<{ kind: string; id: string; name: string; value: string }> {
  const kind = body["kind"];
  const id = body["id"];
  if (kind !== "entry" && kind !== "gateway" && kind !== "totp") throw new VaultError("类型不正确");
  if (typeof id !== "string" || !id) throw new VaultError("缺少 id");
  let name = "";
  let stored = "";
  if (kind === "entry") {
    const row = await getEntry(db, id);
    if (!row) throw new VaultError("条目不存在", 404);
    name = row.name;
    stored = row.password_enc;
  } else if (kind === "gateway") {
    const row = await getGateway(db, id);
    if (!row) throw new VaultError("网关不存在", 404);
    name = row.name;
    stored = row.key_enc;
  } else if (kind === "totp") {
    // The vault TOTP secret leaves as the canonical base32 string it was
    // saved in. Name mirrors the panel label (issuer, plus account if set).
    const row = await prepare(db, "SELECT id, issuer, account, secret_enc FROM vault_totp WHERE id = ?", [id]).first<{
      id: string;
      issuer: string;
      account: string;
      secret_enc: string;
    }>();
    if (!row) throw new VaultError("验证码条目不存在", 404);
    name = row.account ? `${row.issuer}（${row.account}）` : row.issuer;
    stored = row.secret_enc;
  }
  // Audit before plaintext is produced. A failed insert fails the reveal,
  // so the secret never leaves this function without a vault_access_log row.
  // actor stays NULL for panel reads; stage 6 (MCP) passes the agent name.
  // 空串/空白当作「没有 Agent」，与审计表「actor 非空才算 Agent」一致。
  const agentName = actor.agent?.trim() || null;
  try {
    await prepare(
      db,
      "INSERT INTO vault_access_log (id, target_kind, target_id, action, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [newId("va"), kind, id, "reveal", agentName, now],
    ).run();
  } catch {
    // 与 MCP 取码（getTotpCodeForAgent）同一口径：审计写不进就明确以
    // VaultError 失败，绝不解密、绝不返回明文；不让底层存储错误裸奔。
    throw new VaultError("访问记录写入失败，未返回明文", 500);
  }
  // 顺序与失败语义：审计门在上，写不进就不返回明文；oplog 写在门之后，
  // 只是统一展示面（系统日志的「保险库」board），logOp 自己吞掉失败，
  // 写不进也不阻断本次 reveal。审计事实源始终是 vault_access_log。
  // 目标名直接复用上面查到的行，不再为日志多查一次库。
  await logOp(db, {
    actor: agentName ?? actor.panel,
    module: "保险库",
    action: "查看",
    targetId: id,
    targetName: name,
    text: revealLogText(kind, name, agentName),
  });
  const value = await openSecret(env, stored);
  return { kind, id, name, value };
}
