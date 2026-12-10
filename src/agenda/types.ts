// 日程与待办聚合（Agenda）的共享类型与错误口径（方案 §5–§7）。
// 只读接入：所有事项来自第三方，OpenMos 是聚合、缓存与提醒网关。

import type { D1Database, Env } from "../env";
import { StatusError } from "../util";

// 同步错误分类。错误码持久化在 agenda_sync_state.error_code，驱动引擎的
// 停损与提示口径：auth → 提示重新授权；forbidden → 显示权限不足；
// rate_limited → 已按 Retry-After 重试仍被限流时进入退避。
export type SyncErrorCode =
  | "auth"
  | "forbidden"
  | "rate_limited"
  | "network"
  | "server"
  | "parse"
  | "ssrf"
  | "unknown_provider"
  | "no_credential"
  | "unknown";

export class AgendaError extends StatusError {
  code: SyncErrorCode;
  constructor(status: number, code: SyncErrorCode, message: string) {
    super(status, message);
    this.code = code;
  }
}

export interface AgendaAccountRow {
  id: string;
  provider: string;
  label: string;
  remote_account_id: string;
  credential_ref: string | null;
  enabled: number;
  auth_status: string;
  created_at: number;
  updated_at: number;
}

export interface AgendaCollectionRow {
  id: string;
  account_id: string;
  remote_id: string;
  kind: string;
  name: string;
  color: string;
  timezone: string;
  enabled: number;
  visible: number;
  reminder_enabled: number;
  last_success_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface AgendaSyncStateRow {
  collection_id: string;
  cursor: string | null;
  etag: string | null;
  last_modified: string | null;
  last_attempt_at: number | null;
  last_success_at: number | null;
  next_sync_at: number | null;
  failure_count: number;
  error_code: string | null;
  error_message: string | null;
  generation: number;
  lease_until: number | null;
  lease_token: number | null;
  page_token: string | null;
  // P1：适配器探测到的实际服务能力（JSON 文本），显式记录降级，不假装支持。
  capability: string | null;
}

export interface AgendaEventRow {
  id: string;
  collection_id: string;
  remote_id: string;
  remote_key: string;
  uid: string;
  recurrence_id: number | null;
  recurrence_of: string | null;
  title: string;
  description: string | null;
  location: string | null;
  starts_at: number;
  ends_at: number;
  all_day: number;
  start_date: string | null;
  end_date: string | null;
  tzid: string;
  rrule: string | null;
  extras_json: string | null;
  status: string;
  remote_url: string | null;
  remote_updated_at: number | null;
  generation: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface AgendaTodoRow {
  id: string;
  collection_id: string;
  remote_id: string;
  title: string;
  note: string | null;
  status: string;
  due_at: number | null;
  due_date: string | null;
  completed_at: number | null;
  parent_remote_id: string | null;
  remote_url: string | null;
  remote_updated_at: number | null;
  extras_json: string | null;
  generation: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface AgendaReminderRuleRow {
  id: string;
  scope_kind: "global" | "collection" | "item";
  scope_id: string | null;
  offset_minutes: number | null;
  local_time: string | null;
  timezone: string;
  channels_json: string;
  enabled: number;
  created_at: number;
  updated_at: number;
}

// 发送前的聚合来源信息：面板与 MCP 共用的 source 块。
export type AgendaSourceStatus =
  | "not_connected"
  | "syncing"
  | "ok"
  | "stale"
  | "auth_failed"
  | "sync_failed"
  | "paused";

// 标准化事件。remoteKey 是适配器给出的稳定 remote identity（如
// "uid|master"、"uid|1735689600000"），非 NULL，作为幂等 upsert 的唯一键。
export interface NormalizedEvent {
  kind: "event";
  remoteId: string;
  remoteKey: string;
  uid: string;
  recurrenceId: number | null;
  title: string;
  description: string | null;
  location: string | null;
  startsAt: number;
  endsAt: number;
  allDay: boolean;
  startDate: string | null;
  endDate: string | null;
  tzid: string;
  rrule: string | null;
  exdates: number[];
  rdates: number[];
  status: "confirmed" | "cancelled" | "tentative";
  remoteUrl: string | null;
  remoteUpdatedAt: number | null;
}

// 标准化待办：无截止 / 仅日期截止（dueDate）/ 精确时间截止（dueAt）三选，
// 不为日期型虚构时间。
export interface NormalizedTodo {
  kind: "todo";
  remoteId: string;
  remoteKey: string;
  title: string;
  note: string | null;
  status: "needs_action" | "completed" | "cancelled";
  dueAt: number | null;
  dueDate: string | null;
  completedAt: number | null;
  parentRemoteId: string | null;
  remoteUrl: string | null;
  remoteUpdatedAt: number | null;
}

export type NormalizedItem = NormalizedEvent | NormalizedTodo;

// 发现阶段返回的远端集合。
export interface RemoteCollection {
  remoteId: string;
  kind: "calendar" | "todo";
  name: string;
  color?: string | null;
  timezone?: string | null;
}

export interface SyncInput {
  collection: AgendaCollectionRow;
  // 增量游标（服务商标 token）；null 表示尚未建立或需要全量。
  cursor: string | null;
  // 引擎内部续页标记（同一次快照的剩余批次）。
  pageToken: string | null;
  etag: string | null;
  lastModified: string | null;
  // 同步时间窗：过去 90 天至未来 365 天（方案 §7.2），重复规则主事件保留。
  windowFromMs: number;
  windowToMs: number;
}

export interface SyncPage {
  upserts: NormalizedItem[];
  // 需要墓碑的远端标识（remoteKey 值），供增量删除传播。
  deletedRemoteKeys: string[];
  nextPageToken: string | null;
  nextCursor: string | null;
  // 仅当本页收尾且完整快照已到手时为 true：引擎才会提交 generation 删除。
  // 注意：带服务游标（syncToken/deltaLink/updatedMin）的增量响应只含变更，
  // 不是完整快照，必须为 false——否则引擎会把未变更事项误墓碑。
  snapshotComplete: boolean;
  // 服务游标失效（如 Google 410 Gone）：引擎清空游标，下一轮安全全量重同步。
  cursorLost?: boolean;
  // 304 类未变更：提交成功但不提升 generation、不做缺失删除。
  unchanged?: boolean;
  // P1：适配器探测到的实际能力（JSON 文本），如 {"incremental":true,
  // "mode":"sync-token"}；引擎随游标一并提交到 agenda_sync_state.capability。
  // 不支持增量 / VTODO 的服务在这里显式记录降级，绝不假装支持。
  capabilities?: string | null;
  etag: string | null;
  lastModified: string | null;
}

export interface ConnectionResult {
  ok: boolean;
  message?: string;
}

// 适配器上下文。credential 是运行时解密出的凭据（如 ICS 订阅地址、OAuth
// access token），只在同步生命周期内存活，不落日志、不回传前端。
export interface ProviderContext {
  db: D1Database;
  env: Env;
  account: AgendaAccountRow;
  credential: string | null;
  now: number;
  // 测试注入用；生产走全局 fetch。
  fetchImpl: typeof fetch;
}
