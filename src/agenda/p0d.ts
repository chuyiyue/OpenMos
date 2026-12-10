// Agenda P0-D 核心：feature flag、页面路由切换、旧写入退役守卫、调度器门控。
//
// 总闸是 agenda_meta.p0d_enabled（"on"/"off"，迁移 0082 种默认 "on"；键缺失
// 按 "on"——P0-D 发布后的默认态）。flag 关闭 = 回滚：
//   - 旧页面/路由恢复（/tasks-calendar.html 直接可访问，/agenda.html 跳回旧页）；
//   - 新同步/提醒调度器停用（index.ts 的 scheduled 不再跑 agenda 三件套）；
//   - 旧 API/MCP 写入恢复原行为；
//   - 新旧表一律保留，不删任何数据。

import type { D1Database } from "../env";
import { json } from "../http";
import { prepare } from "../registry";

export const P0D_FLAG_KEY = "p0d_enabled";

export async function agendaP0dEnabled(db: D1Database): Promise<boolean> {
  try {
    const row = await prepare(db, "SELECT value_json FROM agenda_meta WHERE key = ?", [P0D_FLAG_KEY]).first<{
      value_json: string | null;
    }>();
    if (!row || row.value_json == null) return true;
    return JSON.parse(row.value_json) !== "off";
  } catch {
    // 表不存在等异常一律按「启用」处理，不让读故障把新入口关死。
    return true;
  }
}

export async function setAgendaP0dEnabled(db: D1Database, enabled: boolean, now: number): Promise<void> {
  await prepare(
    db,
    "INSERT INTO agenda_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
    [P0D_FLAG_KEY, JSON.stringify(enabled ? "on" : "off"), now],
  ).run();
}

// 页面路由决策（index.ts 在 ASSETS 兜底前调用）。返回重定向目标，null 表示
// 按原路径直接服务。hash 由调用方自行保留。
export function agendaPageRedirect(path: string, enabled: boolean): string | null {
  if (enabled && path === "/tasks-calendar.html") return "/agenda.html";
  if (!enabled && path === "/agenda.html") return "/tasks-calendar.html";
  return null;
}

// 调度器门控：flag 关闭时新同步/提醒扫描整体不跑（旧镜像同步不受影响）。
export async function agendaSchedulerEnabled(db: D1Database): Promise<boolean> {
  return agendaP0dEnabled(db);
}

// 旧写入退役文案（面板 API 与 MCP 工具共用，保证口径一致）。最后一句不带句号。
export const LEGACY_WRITE_RETIRED =
  "原生新建/修改已退役：请到原服务（Google Calendar/Tasks、Outlook 日历/To Do、CalDAV 等）创建或修改，由「日程与待办」聚合同步后在此只读展示；旧数据可在「历史数据」页签导出，不会自动上传";

// flag 开启时返回 410 响应（明确错误 + 迁移说明），关闭时返回 null（回滚态恢复旧行为）。
export async function legacyWriteBlocked(db: D1Database): Promise<Response | null> {
  if (!(await agendaP0dEnabled(db))) return null;
  return json(
    { ok: false, error: LEGACY_WRITE_RETIRED, code: "legacy_write_retired", migration: "请改用原服务写入，聚合后经 /api/agenda 只读展示" },
    410,
  );
}

// /api/agenda/* 在 flag 关闭时的整体口径（flag 管理端点除外，否则关了就回不来了）。
export function agendaApiDisabledResponse(): Response {
  return json({ ok: false, error: "日程与待办聚合已通过 feature flag 关闭（回滚态），旧页面与路由已恢复", code: "agenda_disabled" }, 410);
}

export function isP0dFlagPath(path: string): boolean {
  return path === "/api/agenda/p0d/flag";
}
