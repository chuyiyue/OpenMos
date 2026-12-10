// Agenda P0-D 面板 API（方案 §13）：feature flag 管理、历史数据只读区、旧数据
// 导出（日历 ICS / 任务 JSON+CSV）。
//
// 口径：
//   - 全部挂在 index.ts 的管理员会话门之后，沿用既有会话与权限校验；写操作
//     （flag 切换）过 mutationGate；导出与列表一律记审计日志（模块「日程与待办」）。
//   - 历史数据只读：只提供 GET，无任何编辑/完成/删除入口；旧原生事项默认不
//     参与新聚合与提醒（聚合只读 agenda_* 表），本阶段不归档、不删除旧表。
//   - 导出只生成文件交给管理员下载，**不自动上传任何私人数据**到第三方。
//   - flag 关闭（回滚态）时除 flag 端点外整个 /api/agenda 返回 410，由
//     agenda-http.ts 统一拦截。

import type { Env, WaitCtx } from "../env";
import { json, methodNotAllowed, mutationGate, readJsonBody, wrap } from "../http";
import { logOp } from "../oplog";
import type { ActiveUser } from "../session";
import { prepare } from "../registry";
import { rowsOf } from "../util";
import { generateIcs, listCalendars } from "../calendar";
import type { CalendarRow, EventRow } from "../calendar";
import { listTasks, taskPublic } from "../tasks";
import type { TaskRow } from "../tasks";
import { agendaP0dEnabled, isP0dFlagPath, setAgendaP0dEnabled, agendaApiDisabledResponse } from "./p0d";

const MAX_BODY_BYTES = 4 * 1024;
const LIST_LIMIT = 100;

// 入口：agenda-http.ts 把未匹配的 /api/agenda/* 路由转到这里；flag 关闭时
// （除 flag 端点外）统一 410，保证回滚态下新聚合入口整体关闭。
export async function handleAgendaP0dRequest(
  request: Request,
  env: Env,
  ctx: WaitCtx,
  path: string,
  admin: ActiveUser,
): Promise<Response | null> {
  void ctx;
  if (!isP0dFlagPath(path) && !(await agendaP0dEnabled(env.DB))) return agendaApiDisabledResponse();

  if (path === "/api/agenda/p0d/flag") return flagRoute(request, env, admin);
  if (path === "/api/agenda/legacy") return legacySummary(request, env, admin);
  if (path === "/api/agenda/legacy/events") return legacyEvents(request, env);
  if (path === "/api/agenda/legacy/tasks") return legacyTasks(request, env);
  if (path === "/api/agenda/legacy/export/calendar.ics") return exportCalendarIcs(request, env, admin);
  if (path === "/api/agenda/legacy/export/tasks.json") return exportTasksJson(request, env, admin);
  if (path === "/api/agenda/legacy/export/tasks.csv") return exportTasksCsv(request, env, admin);
  return null;
}

async function flagRoute(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    return wrap(async () => json({ ok: true, enabled: await agendaP0dEnabled(env.DB) }), "暂时无法读取开关状态");
  }
  if (method === "PUT" || method === "POST") {
    const gate = await mutationGate(request);
    if (gate) return gate;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    if (typeof body.value.enabled !== "boolean") return json({ ok: false, error: "enabled 必须是布尔值" }, 400);
    return wrap(async () => {
      await setAgendaP0dEnabled(env.DB, body.value.enabled === true, Date.now());
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: body.value.enabled ? "启用" : "回滚",
        targetId: "p0d_enabled",
        text: body.value.enabled
          ? "开启日程与待办聚合入口（新导航/新页面/新调度器）"
          : "关闭聚合入口（回滚）：恢复旧页面与路由、停用新调度器，新旧表均保留",
      });
      return json({ ok: true, enabled: body.value.enabled === true });
    }, "暂时无法切换开关");
  }
  return methodNotAllowed("GET, PUT");
}

// 历史数据只读区摘要：旧表条数 + 明确标记「只读、不参与聚合与提醒」。
async function legacySummary(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  void admin;
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const count = async (sql: string): Promise<number> => {
      try {
        const row = await prepare(env.DB, sql).first<{ n: number }>();
        return row?.n ?? 0;
      } catch {
        return 0;
      }
    };
    return json({
      ok: true,
      legacy: {
        calendars: await count("SELECT COUNT(*) AS n FROM calendars"),
        events: await count("SELECT COUNT(*) AS n FROM events WHERE deleted_at IS NULL"),
        tasks: await count("SELECT COUNT(*) AS n FROM tasks"),
        read_only: true,
        note: "历史数据只读展示，不参与新聚合与提醒；可导出后自行导入所选第三方服务，不会自动上传",
      },
    });
  }, "暂时无法读取历史数据摘要");
}

async function legacyEvents(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const url = new URL(request.url);
    const limit = Math.min(Number(url.searchParams.get("limit")) || 50, LIST_LIMIT);
    const offset = Math.max(Number(url.searchParams.get("offset")) || 0, 0);
    let rows: EventRow[] = [];
    try {
      rows = rowsOf(
        await prepare(
          env.DB,
          "SELECT * FROM events WHERE deleted_at IS NULL ORDER BY starts_at DESC, id DESC LIMIT ? OFFSET ?",
          [limit, offset],
        ).all<EventRow>(),
      );
    } catch {
      // 旧迁移未应用时降级为空列表，不让整个接口炸掉。
    }
    return json({
      ok: true,
      events: rows.map((row) => ({
        id: row.id,
        calendar_id: row.calendar_id,
        title: row.title,
        starts_at: row.starts_at,
        ends_at: row.ends_at,
        all_day: row.all_day === 1,
        status: row.status,
      })),
      limit,
      offset,
    });
  }, "暂时无法读取历史日程");
}

async function legacyTasks(request: Request, env: Env): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const url = new URL(request.url);
    const tasks = await listTasks(env.DB, {
      status: url.searchParams.get("status"),
      assignee: url.searchParams.get("assignee"),
    });
    return json({ ok: true, tasks: tasks.map(taskPublic) });
  }, "暂时无法读取历史任务");
}

// 旧日历整库导出为 ICS（含全部未删除事件，复用既有 generateIcs）。
async function exportCalendarIcs(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const now = Date.now();
    const calendars = await listCalendars(env.DB);
    let events: EventRow[] = [];
    try {
      events = rowsOf(await prepare(env.DB, "SELECT * FROM events WHERE deleted_at IS NULL ORDER BY starts_at ASC, id ASC").all<EventRow>());
    } catch {
      // 无旧表 = 无历史数据，导出空日历。
    }
    await logOp(env.DB, {
      actor: admin.username,
      module: "日程与待办",
      action: "导出",
      targetId: "legacy_calendar_ics",
      text: `导出历史日历 ICS（${calendars.length} 个日历、${events.length} 条日程），仅本地下载不自动上传`,
    });
    const body = generateIcs(calendars as CalendarRow[], events, now);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "cache-control": "no-store",
        "content-disposition": 'attachment; filename="openmos-legacy-calendar.ics"',
      },
    });
  }, "暂时无法导出历史日历");
}

async function allLegacyTasks(env: Env): Promise<TaskRow[]> {
  return listTasks(env.DB, { status: null, assignee: null });
}

async function exportTasksJson(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const now = Date.now();
    const tasks = await allLegacyTasks(env);
    await logOp(env.DB, {
      actor: admin.username,
      module: "日程与待办",
      action: "导出",
      targetId: "legacy_tasks_json",
      text: `导出历史任务 JSON（${tasks.length} 条），仅本地下载不自动上传`,
    });
    return new Response(JSON.stringify({ exported_at: new Date(now).toISOString(), count: tasks.length, tasks: tasks.map(taskPublic) }, null, 2), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "content-disposition": 'attachment; filename="openmos-legacy-tasks.json"',
      },
    });
  }, "暂时无法导出历史任务");
}

function csvCell(value: unknown): string {
  if (value == null) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

async function exportTasksCsv(request: Request, env: Env, admin: ActiveUser): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
  return wrap(async () => {
    const tasks = (await allLegacyTasks(env)).map(taskPublic);
    await logOp(env.DB, {
      actor: admin.username,
      module: "日程与待办",
      action: "导出",
      targetId: "legacy_tasks_csv",
      text: `导出历史任务 CSV（${tasks.length} 条），仅本地下载不自动上传`,
    });
    const header = ["id", "title", "note", "status", "assignee", "from", "source", "created_at", "updated_at", "completed_at"];
    const lines = [header.join(",")];
    for (const task of tasks) {
      lines.push(header.map((key) => csvCell((task as unknown as Record<string, unknown>)[key])).join(","));
    }
    return new Response(lines.join("\r\n") + "\r\n", {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "cache-control": "no-store",
        "content-disposition": 'attachment; filename="openmos-legacy-tasks.csv"',
      },
    });
  }, "暂时无法导出历史任务");
}
