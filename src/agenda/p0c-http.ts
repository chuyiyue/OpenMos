// Agenda P0-C 面板 API（方案 §10/§14）：只读聚合展示、倒数日、提醒规则、
// 订阅 feed、渠道与显示设置。全部沿用 index.ts 的管理员会话门与写操作
// mutationGate；分页统一 next_cursor，错误统一 AgendaError 的 (status, code)
// 口径；每个事项都带 source / last_synced_at / stale 数据来源字段。
// 只读订阅 feed 的令牌即凭据，路由在 index.ts 的会话门之前。

import type { Env, WaitCtx } from "../env";
import { json, methodNotAllowed, mutationGate, readJsonBody, wrap } from "../http";
import { logOp } from "../oplog";
import type { ActiveUser } from "../session";
import {
  decodeCursor,
  listSourceViews,
  pageLimitOf,
  queryEvents,
  queryTodos,
  getAgendaItem,
  AGENDA_PAGE_DEFAULT,
} from "./items";
import { createPin, deletePin, listCountdowns } from "./countdown";
import {
  createRule,
  deleteRule,
  listDeliveryLog,
  listRecentJobs,
  listRules,
  updateRule,
} from "./reminders";
import { buildAgendaIcs, createFeed, feedData, listFeeds, resolveFeed, revokeFeed } from "./feeds";
import { createWebhookChannel, deleteChannel, listChannels, listNotifications, setChannelEnabled } from "./notify";
import { loadAgendaSettings, saveAgendaSettings } from "./settings";
import { AgendaError } from "./types";

const MAX_BODY_BYTES = 16 * 1024;
const ID_RE = "[A-Za-z0-9_-]+";

function parseInstant(value: string | null): number | null {
  if (!value || !value.trim()) return null;
  const trimmed = value.trim();
  if (/^\d{12,}$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseList(value: string | null): string[] | null {
  if (!value || !value.trim()) return null;
  const ids = value.split(",").map((id) => id.trim()).filter((id) => id.length > 0);
  return ids.length ? ids : null;
}

function requireValidTz(value: string | null): string | null {
  if (!value || !value.trim()) return null;
  const tz = value.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    throw new AgendaError(400, "parse", "时区不正确：" + tz);
  }
}

export async function handleAgendaP0cRequest(
  request: Request,
  env: Env,
  ctx: WaitCtx,
  path: string,
  admin: ActiveUser,
): Promise<Response | null> {
  void ctx;
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const now = Date.now();

  if (path === "/api/agenda/events") {
    if (method !== "GET") return methodNotAllowed("GET");
    return wrap(async () => {
      const from = parseInstant(url.searchParams.get("from")) ?? now;
      const to = parseInstant(url.searchParams.get("to")) ?? from + 7 * 24 * 60 * 60 * 1000;
      const limit = pageLimitOf(url.searchParams.get("limit") ?? AGENDA_PAGE_DEFAULT);
      const offset = decodeCursor(url.searchParams.get("cursor"));
      if (offset == null) return json({ ok: false, error: "游标无效" }, 400);
      requireValidTz(url.searchParams.get("tz"));
      const page = await queryEvents(env.DB, {
        fromMs: from,
        toMs: to,
        collectionIds: parseList(url.searchParams.get("collections")),
        limit,
        offset,
        now,
      });
      return json({ ok: true, items: page.items, next_cursor: page.next_cursor });
    }, "暂时无法读取日程");
  }

  if (path === "/api/agenda/todos") {
    if (method !== "GET") return methodNotAllowed("GET");
    return wrap(async () => {
      const statusParam = url.searchParams.get("status");
      const status = statusParam === "completed" || statusParam === "all" ? statusParam : "open";
      const overdue = url.searchParams.get("overdue") === "1";
      const limit = pageLimitOf(url.searchParams.get("limit") ?? AGENDA_PAGE_DEFAULT);
      const offset = decodeCursor(url.searchParams.get("cursor"));
      if (offset == null) return json({ ok: false, error: "游标无效" }, 400);
      const page = await queryTodos(env.DB, {
        fromMs: 0,
        toMs: 0,
        query: null,
        dueFromMs: parseInstant(url.searchParams.get("due_from")),
        dueToMs: parseInstant(url.searchParams.get("due_to")),
        collectionIds: parseList(url.searchParams.get("collections")),
        status,
        overdue,
        limit,
        offset,
        now,
      });
      return json({ ok: true, items: page.items, next_cursor: page.next_cursor });
    }, "暂时无法读取待办");
  }

  const item = new RegExp(`^/api/agenda/items/(event|todo)/(${ID_RE})$`).exec(path);
  if (item && (item[1] === "event" || item[1] === "todo")) {
    if (method !== "GET") return methodNotAllowed("GET");
    return wrap(async () => {
      // 重复实例用 ?instance= 指定某次发生，避免路径里的 # 被 URL 语义吞掉。
      const anchorRaw = url.searchParams.get("instance");
      const anchor = anchorRaw && /^\d+$/.test(anchorRaw) ? Number(anchorRaw) : null;
      const view = await getAgendaItem(env.DB, item[1]!, item[2]!, anchor, now, null);
      if (!view) return json({ ok: false, error: "事项不存在或已删除" }, 404);
      return json({ ok: true, item: view });
    }, "暂时无法读取事项");
  }

  if (path === "/api/agenda/pins") {
    if (method === "GET") {
      return wrap(async () => {
        const tz = requireValidTz(url.searchParams.get("tz"));
        const pins = await listCountdowns(env.DB, { now, tzid: tz });
        return json({ ok: true, pins });
      }, "暂时无法读取重要日期");
    }
    if (method === "POST") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const pin = await createPin(env.DB, { ...body.value, item_id: body.value.item_id, item_kind: body.value.item_kind }, now);
        await logOp(env.DB, {
          actor: admin.username,
          module: "日程与待办",
          action: "置顶",
          targetId: pin.item_id,
          targetName: pin.display_label ?? undefined,
          text: `置顶了重要日期（${pin.item_kind}）`,
        });
        const tz = requireValidTz(url.searchParams.get("tz"));
        const pins = await listCountdowns(env.DB, { now, tzid: tz });
        return json({ ok: true, pin, pins }, 201);
      }, "暂时无法置顶");
    }
    return methodNotAllowed("GET, POST");
  }

  const pinOne = new RegExp(`^/api/agenda/pins/(${ID_RE})$`).exec(path);
  if (pinOne && pinOne[1]) {
    if (method !== "DELETE") return methodNotAllowed("DELETE");
    const gate = await mutationGate(request);
    if (gate) return gate;
    return wrap(async () => {
      const removed = await deletePin(env.DB, pinOne[1]);
      if (!removed) return json({ ok: false, error: "置顶不存在" }, 404);
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "取消置顶",
        targetId: pinOne[1],
        text: "取消了重要日期置顶",
      });
      const tz = requireValidTz(url.searchParams.get("tz"));
      return json({ ok: true, pins: await listCountdowns(env.DB, { now, tzid: tz }) });
    }, "暂时无法取消置顶");
  }

  if (path === "/api/agenda/reminders") {
    if (method === "GET") {
      return wrap(async () => {
        const [rules, jobs, deliveries, notifications, channels] = await Promise.all([
          listRules(env.DB),
          listRecentJobs(env.DB, 50),
          listDeliveryLog(env.DB, 50),
          listNotifications(env.DB, 50),
          listChannels(env.DB),
        ]);
        return json({
          ok: true,
          rules,
          jobs,
          deliveries,
          notifications,
          channels: channels.map((channel) => ({ id: channel.id, type: channel.type, enabled: channel.enabled === 1, created_at: channel.created_at })),
        });
      }, "暂时无法读取提醒配置");
    }
    if (method === "POST") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const rule = await createRule(env.DB, env, body.value, now);
        await logOp(env.DB, {
          actor: admin.username,
          module: "日程与待办",
          action: "配置",
          targetId: rule.id,
          text: `新增提醒规则（${rule.scope_kind === "global" ? "全局默认" : rule.scope_kind === "collection" ? "数据源" : "单事项"}）`,
        });
        return json({ ok: true, rule }, 201);
      }, "暂时无法创建提醒规则");
    }
    return methodNotAllowed("GET, POST");
  }

  const reminderOne = new RegExp(`^/api/agenda/reminders/(${ID_RE})$`).exec(path);
  if (reminderOne && reminderOne[1]) {
    if (method === "PATCH") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const rule = await updateRule(env.DB, env, reminderOne[1], body.value, now);
        if (!rule) return json({ ok: false, error: "规则不存在" }, 404);
        await logOp(env.DB, {
          actor: admin.username,
          module: "日程与待办",
          action: "修改",
          targetId: rule.id,
          text: "修改了提醒规则",
        });
        return json({ ok: true, rule });
      }, "暂时无法修改提醒规则");
    }
    if (method === "DELETE") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      return wrap(async () => {
        const removed = await deleteRule(env.DB, env, reminderOne[1], now);
        if (!removed) return json({ ok: false, error: "规则不存在" }, 404);
        await logOp(env.DB, {
          actor: admin.username,
          module: "日程与待办",
          action: "删除",
          targetId: reminderOne[1],
          text: "删除了提醒规则",
        });
        return json({ ok: true });
      }, "暂时无法删除提醒规则");
    }
    return methodNotAllowed("PATCH, DELETE");
  }

  if (path === "/api/agenda/feeds") {
    if (method === "GET") {
      return wrap(async () => {
        // 列表永不返回令牌（也不含哈希）；日志脱敏口径见 agenda-feeds 表注释。
        return json({ ok: true, feeds: await listFeeds(env.DB) });
      }, "暂时无法读取订阅列表");
    }
    if (method === "POST") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const created = await createFeed(env.DB, body.value, now);
        await logOp(env.DB, {
          actor: admin.username,
          module: "日程与待办",
          action: "添加",
          targetId: created.view.id,
          targetName: created.view.label,
          // 日志脱敏：绝不写令牌明文，只写名称。
          text: `创建了只读订阅「${created.view.label}」（令牌仅在本次响应显示）`,
        });
        // 明文令牌只在本响应出现一次。
        return json({ ok: true, feed: created.view, token: created.token }, 201);
      }, "暂时无法创建订阅");
    }
    return methodNotAllowed("GET, POST");
  }

  const feedOne = new RegExp(`^/api/agenda/feeds/(${ID_RE})$`).exec(path);
  if (feedOne && feedOne[1]) {
    if (method !== "DELETE") return methodNotAllowed("DELETE");
    const gate = await mutationGate(request);
    if (gate) return gate;
    return wrap(async () => {
      const revoked = await revokeFeed(env.DB, feedOne[1], now);
      if (!revoked) return json({ ok: false, error: "订阅不存在" }, 404);
      await logOp(env.DB, {
        actor: admin.username,
        module: "日程与待办",
        action: "吊销",
        targetId: feedOne[1],
        text: "吊销了只读订阅令牌",
      });
      return json({ ok: true });
    }, "暂时无法吊销订阅");
  }

  if (path === "/api/agenda/settings") {
    if (method === "GET") {
      return wrap(async () => {
        const settings = await loadAgendaSettings(env.DB);
        return json({ ok: true, settings });
      }, "暂时无法读取设置");
    }
    if (method === "PUT" || method === "POST") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const settings = await saveAgendaSettings(env.DB, body.value, now);
        return json({ ok: true, settings });
      }, "暂时无法保存设置");
    }
    return methodNotAllowed("GET, PUT, POST");
  }

  if (path === "/api/agenda/channels") {
    if (method === "GET") {
      return wrap(async () => {
        const channels = await listChannels(env.DB);
        return json({
          ok: true,
          channels: channels.map((channel) => ({ id: channel.id, type: channel.type, enabled: channel.enabled === 1, created_at: channel.created_at })),
        });
      }, "暂时无法读取渠道");
    }
    if (method === "POST") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const urlValue = typeof body.value.url === "string" ? body.value.url.trim() : "";
        if (!urlValue || !/^https:\/\//i.test(urlValue)) {
          return json({ ok: false, error: "Webhook 地址需要 https://" }, 400);
        }
        const created = await createWebhookChannel(env.DB, env, urlValue, null, now);
        await logOp(env.DB, {
          actor: admin.username,
          module: "日程与待办",
          action: "配置",
          targetId: created.row.id,
          text: "添加了提醒 Webhook 渠道（地址只存密文）",
        });
        return json({ ok: true, channel: { id: created.row.id, type: created.row.type, enabled: true, created_at: created.row.created_at } }, 201);
      }, "暂时无法添加渠道");
    }
    return methodNotAllowed("GET, POST");
  }

  const channelOne = new RegExp(`^/api/agenda/channels/(${ID_RE})$`).exec(path);
  if (channelOne && channelOne[1]) {
    if (method === "PATCH") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      const body = await readJsonBody(request, MAX_BODY_BYTES);
      if (!body.ok) return body.response;
      return wrap(async () => {
        const updated = await setChannelEnabled(env.DB, channelOne[1], body.value.enabled === true, now);
        if (!updated) return json({ ok: false, error: "渠道不存在" }, 404);
        return json({ ok: true, channel: { id: updated.id, type: updated.type, enabled: updated.enabled === 1, created_at: updated.created_at } });
      }, "暂时无法修改渠道");
    }
    if (method === "DELETE") {
      const gate = await mutationGate(request);
      if (gate) return gate;
      return wrap(async () => {
        const removed = await deleteChannel(env.DB, channelOne[1]);
        if (!removed) return json({ ok: false, error: "渠道不存在" }, 404);
        return json({ ok: true });
      }, "暂时无法删除渠道");
    }
    return methodNotAllowed("PATCH, DELETE");
  }

  if (path === "/api/agenda/sources") {
    if (method !== "GET") return methodNotAllowed("GET");
    return wrap(async () => {
      return json({ ok: true, sources: await listSourceViews(env.DB, now) });
    }, "暂时无法读取数据源");
  }

  return null;
}

// 只读订阅 feed：令牌即凭据，由 index.ts 在会话门之前直接调用。
// 任何日志/响应都不回显令牌；脱敏口径与旧 /cal/:token.ics 一致。
export async function handleAgendaFeed(request: Request, env: Env, token: string): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return new Response("方法不允许", { status: 405, headers: { allow: "GET" } });
  try {
    const now = Date.now();
    const row = await resolveFeed(env.DB, token, now);
    if (!row) return new Response("订阅链接无效或已吊销", { status: 404 });
    const data = await feedData(env.DB, row, now);
    const body = buildAgendaIcs(row, data, now);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "text/calendar; charset=utf-8",
        "cache-control": "private, max-age=300",
        "content-disposition": 'attachment; filename="openmos-agenda.ics"',
      },
    });
  } catch {
    return new Response("订阅生成失败", { status: 500 });
  }
}
