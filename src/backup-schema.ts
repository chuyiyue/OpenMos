// 导出和恢复共用列白名单。依赖项放在引用它们的板块之前。
import { CRON_TASKS } from "./settings";

export type BackupValue = string | number | null;
export type BackupRow = Record<string, BackupValue>;

export interface BackupBoard {
  key: string;
  label: string;
  table: string;
  dir: string;
  pk: string[];
  columns: string[];
  legacy: string[];
  skip?: string;
}

function board(key: string, label: string, table: string, dir: string, pk: string, columns: string, legacy = "", skip?: string): BackupBoard {
  return { key, label, table, dir, pk: pk.split(" "), columns: columns.split(" "), legacy: legacy ? legacy.split(" ") : [], skip };
}

export const SYSTEM_KEYS = [
  "sidebar_pin_limit", "sidebar_widgets", "cron_interval_hours", "tokens_ci_user",
  "backup_auto_enabled", "backup_target", "avatar_data", "profile_username", "misub_connections",
  ...CRON_TASKS.map(({ key }) => `cron_task_${key}_hours`),
];
export const AGENDA_KEYS = ["p0d_enabled", "display_timezone", "default_local_time", "mcp_agent_sources", "ssrf_trusted_domains"];

export const SETTINGS = board("settings", "系统设置", "schema_meta", "settings", "key", "key value");
export const BACKUP_BOARDS = [
  board("groups", "分组", "groups", "groups", "id", "id scope name created_at sort_order"),
  board("vault_groups", "保险库分组", "vault_groups", "vault/groups", "id", "id name created_at sort_order"),
  board("memory_groups", "记忆分组", "memory_groups", "memories/groups", "id", "id name created_at updated_at"),
  board("agents", "Agent", "agents", "agents", "id", "id name status group_id permissions pinned_at last_seen_at avatar_icon avatar_url call_count token_enc created_at vault_guide_enabled"),
  board("connections", "云主机连接", "provider_connections", "machines/connections", "id", "id provider name config_enc created_at updated_at", "last_test_at last_test_ok last_error"),
  board("agenda_accounts", "聚合账户", "agenda_accounts", "agenda/accounts", "id", "id provider label remote_account_id credential_ref enabled auth_status created_at updated_at"),
  board("souls", "Soul", "souls", "soul", "id", "id agent_name version ai_status ai_summary created_at updated_at content"),
  board("vault_guide_provider", "凭据指引来源", "vault_guide_provider", "vault/guide-providers", "id", "id name type connect_guide note enabled created_at updated_at"),
  board("vault_guide_entry", "凭据指引条目", "vault_guide_entry", "vault/guide-entries", "id", "id provider_id name ref purpose inject_hint allowed_hosts tags enabled created_at updated_at"),
  board("cloudmail_connections", "云邮箱连接", "cloudmail_connections", "cloudmail/connections", "id", "id alias name base email credential_enc accounts enabled max_rate max_concurrent created_at"),
  board("agenda_collections", "聚合集合", "agenda_collections", "agenda/collections", "id", "id account_id remote_id kind name color timezone enabled visible reminder_enabled created_at updated_at", "last_success_at"),
  board("mcp_servers", "MCP", "mcp_servers", "mcp/servers", "id", "id name title description endpoint_url transport auth_type tags_json category summary summary_source status version ttl_seconds ai_status group_id created_at updated_at", "launch_config_json config_json snapshot_status snapshot_at"),
  board("skills", "Skills", "skills", "mcp/skills", "id", "id name description source content status version used_by group_id created_at updated_at"),
  board("apis", "API", "apis", "mcp/apis", "id", "id name base_url auth_note note status group_id created_at updated_at"),
  board("memories", "记忆", "memories", "memories", "id", "id title scope content source tags_json version ai_summary group_id pinned_at weight ai_state created_at updated_at deleted_at kind agent_name expires_at supersedes_id invalidated"),
  board("soul_versions", "Soul历史", "soul_versions", "soul", "id", "id soul_id version source actor created_at label sort_order content status"),
  board("agenda_events", "聚合日程", "agenda_events", "agenda/events", "id", "id collection_id remote_id remote_key uid recurrence_id recurrence_of title description location starts_at ends_at all_day start_date end_date tzid rrule extras_json status remote_url remote_updated_at generation deleted_at created_at updated_at"),
  board("agenda_todos", "聚合待办", "agenda_todos", "agenda/todos", "id", "id collection_id remote_id title note status due_at due_date completed_at parent_remote_id remote_url remote_updated_at extras_json generation deleted_at created_at updated_at"),
  board("agenda_pins", "重要日期", "agenda_pins", "agenda/pins", "id", "id item_kind item_id display_label countdown_mode pinned_at created_at"),
  board("agenda_reminder_rules", "提醒规则", "agenda_reminder_rules", "agenda/reminder-rules", "id", "id scope_kind scope_id offset_minutes local_time timezone channels_json enabled updated_at created_at"),
  board("agenda_reminder_jobs", "提醒任务", "agenda_reminder_jobs", "agenda/reminder-jobs", "id", "id rule_id item_id occurrence_key scheduled_at status attempts next_attempt_at lease_until lease_token payload_version created_at updated_at", "", "待调度任务由系统重新生成"),
  board("agenda_delivery_log", "投递记录", "agenda_delivery_log", "agenda/deliveries", "id", "id job_id channel status attempt idempotency_key delivered_at error_code", "", "历史投递日志保留在原库"),
  board("agenda_feeds", "聚合订阅", "agenda_feeds", "agenda/feeds", "id", "id label mode collections_json include_todos revoked_at last_used_at created_at updated_at", "", "缺少订阅令牌摘要，请重新创建订阅"),
  board("agenda_notify_channels", "提醒渠道", "agenda_notify_channels", "agenda/channels", "id", "id type target_ref enabled created_at updated_at"),
  board("agenda_notifications", "站内提醒", "agenda_notifications", "agenda/notifications", "id", "id job_id title body item_kind item_id created_at read_at", "", "历史通知保留在原库"),
  board("agenda_oauth_apps", "日程OAuth应用", "agenda_oauth_apps", "agenda/oauth-apps", "provider", "provider client_id client_secret_ref extra_json created_at updated_at"),
  board("machines", "云主机", "machines", "machines", "id", "id kind name region spec description version status binding last_heartbeat_at ai_summary ai_tags note hostname os ip ssh_host ssh_port ssh_user auth_type ssh_secret_enc vendor access_note cf_account_id api_token_enc connection_id remote_id remote_name remote_state last_sync_at probe_status probe_at probe_error kernel arch host_fingerprint platform team_id icon icon_manual group_id created_at updated_at"),
  board("machine_keepalive", "保活设置", "machine_keepalive", "machines/keepalive", "machine_id", "machine_id mode timezone windows_json updated_at", "last_checked_at last_result"),
  board("vault_entries", "保险库条目", "vault_entries", "vault/entries", "id", "id name url username password_enc note group_id created_at updated_at"),
  board("vault_gateways", "保险库网关", "gateways", "vault/gateways", "id", "id name kind account base_url key_enc status group_id created_at updated_at"),
  board("vault_totp", "验证码", "vault_totp", "vault/totp", "id", "id issuer account secret_enc algorithm digits period icon note group_id ai_read created_at updated_at"),
  board("backup_targets", "备份目标", "backup_targets", "settings/backup-targets", "id", "id enabled owner repo branch path_prefix token_enc base_url username password_enc remote_dir created_at updated_at", "last_test_at last_test_ok last_test_detail last_error"),
  board("agent_avatars", "Agent 头像", "agent_avatars", "agents/avatars", "agent_id", "agent_id content_type data updated_at"),
  board("cloudmail_grants", "云邮箱授权", "cloudmail_grants", "cloudmail/grants", "connection_id agent_id operation", "connection_id agent_id operation"),
  board("vault_auth", "Auth 连接", "vault_auth", "vault/auth", "id", "id endpoint token_enc"),
  board("vault_guide_grant", "凭据指引授权", "vault_guide_grant", "vault/guide-grants", "id", "id entry_id agent_id expires_at enabled created_at"),
  board("repo_storage_config", "仓库存储", "repo_storage_config", "settings/repo-storage", "id", "id app_id app_slug private_key_enc installation_id repo_id repo_full_name default_branch status created_at updated_at client_id client_secret_enc"),
  board("agenda_meta", "日程设置", "agenda_meta", "agenda/settings", "key", "key value_json updated_at"),
  board("soul_sections", "Soul 分段", "soul_sections", "soul/sections", "soul_id section", "soul_id section content updated_at"),
  board("soul_section_drafts", "Soul 草稿", "soul_section_drafts", "soul/drafts", "soul_id version", "soul_id version sections_json created_at"),
  SETTINGS,
];

const SECRET_REFS = ["credential_ref", "target_ref", "client_secret_ref"];
export const OAUTH_ACCOUNT_REF = "ref:agenda_oauth_tokens";

export function isSecretColumn(key: string): boolean {
  return key.endsWith("_enc") || SECRET_REFS.includes(key);
}

export function sealedOrEmpty(value: unknown): boolean {
  return value === null || value === "" || (typeof value === "string" && value.startsWith("enc1:"));
}

function segment(value: BackupValue, legacy: boolean): string {
  const raw = String(value);
  if (/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(raw)) return raw;
  if (legacy) return raw.trim().replace(/[^A-Za-z0-9_.-]/g, "_").replace(/^\.+/, "_");
  return "~" + Array.from(new TextEncoder().encode(raw), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function backupPath(board: BackupBoard, row: BackupRow, legacy = false): string {
  if (board.key === "souls") return `soul/${segment(row.id!, legacy)}/meta.json`;
  if (board.key === "soul_versions") {
    return `soul/${segment(row.soul_id!, legacy)}/versions/${segment(row.version!, legacy)}.json`;
  }
  const key = board.pk.map((column) => segment(row[column]!, legacy)).join("+");
  return `${board.dir}/${key}.json`;
}

export function soulBodyPath(path: string): string {
  return path.endsWith("/meta.json") ? path.replace(/meta\.json$/, "current.md") : path.replace(/\.json$/, ".md");
}

export function backupFilter(board: BackupBoard): string {
  const keys = board === SETTINGS ? SYSTEM_KEYS : board.key === "agenda_meta" ? AGENDA_KEYS : null;
  return keys ? ` WHERE key IN (${keys.map((key) => `'${key}'`).join(", ")})` : "";
}

export function backupColumn(board: BackupBoard, column: string): string {
  return board.key === "agent_avatars" && column === "data" ? "hex(data)" : `"${column}"`;
}

export function boardStateColumns(board: BackupBoard): string[] {
  if (board.key === "agents") return [...board.columns, "token_hash"];
  if (board.key === "vault_totp") return [...board.columns, "secret_hash"];
  if (board.key === "cloudmail_connections") return [...board.columns, "edit_token", "version"];
  if (board.key === "repo_storage_config") return [...board.columns, "cutover_domains_json"];
  return board.columns;
}

// MiSub is the sole system setting storing nested credentials. Project only
// fields used by the current connection reader and validate each token.
export function parseMisub(value: string): { active_id: string; connections: Array<Record<string, string | number | boolean>> } {
  const raw = JSON.parse(value);
  if (!raw || typeof raw.active_id !== "string" || !Array.isArray(raw.connections)) throw new Error();
  const fields = {
    id: "string", name: "string", base_url: "string", token_enc: "string",
    refresh_enabled: "boolean", auto_interval_hours: "number", last_test_at: "number",
    last_test_ok: "boolean", last_error: "string", created_at: "number", updated_at: "number",
  };
  return {
    active_id: raw.active_id,
    connections: raw.connections.map((row: Record<string, unknown>) => {
      if (!row || typeof row !== "object" || Object.keys(row).some((key) => !Object.hasOwn(fields, key)) ||
          !row.token_enc || !sealedOrEmpty(row.token_enc)) throw new Error();
      for (const [key, kind] of Object.entries(fields)) {
        if (row[key] !== undefined && typeof row[key] !== kind) throw new Error();
      }
      if (!row.id || !row.name || !row.base_url || typeof row.refresh_enabled !== "boolean" ||
          typeof row.created_at !== "number" || typeof row.updated_at !== "number") throw new Error();
      return row;
    }),
  };
}
