// Agenda P0-C 面板设置（agenda_meta 键值）：显示时区、全天事件提醒的默认
// 当地时间、MCP 数据源级访问限制。全部是管理员可改的轻量 JSON，不建新表。

import type { D1Database } from "../env";
import { prepare } from "../registry";
import { AgendaError } from "./types";

const KEY_DISPLAY_TZ = "display_timezone";
const KEY_DEFAULT_LOCAL_TIME = "default_local_time";
const KEY_MCP_AGENT_SOURCES = "mcp_agent_sources";
export const DEFAULT_DISPLAY_TZ = "Asia/Shanghai";
export const DEFAULT_LOCAL_TIME = "09:00";

export interface AgendaSettings {
  display_timezone: string;
  default_local_time: string;
}

async function readMeta(db: D1Database, key: string): Promise<string | null> {
  const row = await prepare(db, "SELECT value_json FROM agenda_meta WHERE key = ?", [key]).first<{ value_json: string | null }>();
  return row?.value_json ?? null;
}

async function writeMeta(db: D1Database, key: string, value: string, now: number): Promise<void> {
  await prepare(
    db,
    "INSERT INTO agenda_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    [key, value, now],
  ).run();
}

export function validTimezone(tzid: string): boolean {
  if (!tzid) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tzid });
    return true;
  } catch {
    return false;
  }
}

const LOCAL_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function readMetaString(db: D1Database, key: string): Promise<string | null> {
  return readMeta(db, key).then((raw) => {
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as unknown;
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  });
}

export async function loadAgendaSettings(db: D1Database): Promise<AgendaSettings> {
  const tz = await readMetaString(db, KEY_DISPLAY_TZ);
  const localTime = await readMetaString(db, KEY_DEFAULT_LOCAL_TIME);
  return {
    display_timezone: tz && validTimezone(tz) ? tz : DEFAULT_DISPLAY_TZ,
    default_local_time: localTime && LOCAL_TIME_RE.test(localTime) ? localTime : DEFAULT_LOCAL_TIME,
  };
}

export async function saveAgendaSettings(
  db: D1Database,
  patch: { display_timezone?: unknown; default_local_time?: unknown },
  now: number,
): Promise<AgendaSettings> {
  if (typeof patch.display_timezone === "string" && patch.display_timezone.trim()) {
    if (!validTimezone(patch.display_timezone.trim())) throw new AgendaError(400, "parse", "时区不正确");
    await writeMeta(db, KEY_DISPLAY_TZ, JSON.stringify(patch.display_timezone.trim()), now);
  }
  if (typeof patch.default_local_time === "string" && patch.default_local_time.trim()) {
    if (!LOCAL_TIME_RE.test(patch.default_local_time.trim())) throw new AgendaError(400, "parse", "时间格式不正确，请用 HH:MM");
    await writeMeta(db, KEY_DEFAULT_LOCAL_TIME, JSON.stringify(patch.default_local_time.trim()), now);
  }
  return loadAgendaSettings(db);
}

// ---- MCP 数据源级访问限制（可选）-------------------------------------------
// agenda_meta.mcp_agent_sources 存 { agentId: [collectionId…] 或 ["*"] }。
// 缺省沿用既有权限。配置损坏或显式空列表时禁止访问。
function grantMap(raw: string | null): Record<string, string[]> {
  const map = JSON.parse(raw ?? "{}");
  if (!map || Array.isArray(map) || typeof map !== "object" ||
      Object.values(map).some(list => !Array.isArray(list) || list.some(id => typeof id !== "string" || !id.trim()) ||
        (list.includes("*") && list.length !== 1))) throw new AgendaError(400, "parse", "数据源授权配置无效");
  return Object.assign(Object.create(null), map);
}

export async function loadAgentSourceFilter(db: D1Database, agentId: string): Promise<string[] | null> {
  try {
    const ids = grantMap(await readMeta(db, KEY_MCP_AGENT_SOURCES))[agentId];
    return !ids || ids.includes("*") ? null : ids;
  } catch {
    return [];
  }
}

export async function saveAgentSourceGrant(db: D1Database, agentId: string, collectionIds: string[] | null, now: number): Promise<void> {
  if (!agentId || !/^[A-Za-z0-9_-]+$/.test(agentId)) throw new AgendaError(400, "parse", "Agent 标识无效");
  const raw = await readMeta(db, KEY_MCP_AGENT_SOURCES);
  const map = grantMap(raw);
  if (collectionIds?.includes("*") && collectionIds.length !== 1) throw new AgendaError(400, "parse", "授权范围无效");
  if (collectionIds == null || collectionIds.includes("*")) delete map[agentId];
  else map[agentId] = collectionIds;
  const keys = Object.keys(map);
  if (!keys.length) await prepare(db, "DELETE FROM agenda_meta WHERE key = ?", [KEY_MCP_AGENT_SOURCES]).run();
  else await writeMeta(db, KEY_MCP_AGENT_SOURCES, JSON.stringify(map), now);
}
