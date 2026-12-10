// ICS / WebCal 适配器（方案 §4 ICS 行、§5、§12）：HTTPS 拉取只读日历，
// ETag / Last-Modified 协商；解析、重复规则、时区能力复用 src/calendar.ts。
// 地址即凭据，由引擎解密后传入 ctx.credential。SSRF 与重试统一走
// src/agenda/http.ts。

import { parseIcs, type ParsedEvent } from "../../calendar";
import { loadTrustedDomains } from "../accounts";
import { AgendaError, type NormalizedEvent, type ProviderContext, type RemoteCollection, type SyncInput, type SyncPage } from "../types";
import { agendaFetchSafe, assertSafeHttpsUrl, readBoundedText } from "../http";
import type { AgendaProvider } from "./provider";

// 单个 ICS 文件一个集合；ID 是账户内簿记用，适配器不解释它。
const REMOTE_ID = "ics:default";

// 单轮快照的事项上限：超出说明源异常，拒绝整轮而不是悄悄截断。
export const ICS_MAX_ITEMS_PER_SNAPSHOT = 5000;

const ICS_HEADERS: Record<string, string> = {
  "user-agent": "OpenMos/0.1 agenda-sync",
  accept: "text/calendar, text/plain, */*",
};

function isoDateOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
}

// ParsedEvent → 标准化事件。remoteKey = remoteId + '|' + ('m' | RECURRENCE-ID
// 毫秒)，是幂等 upsert 的稳定键；缺 UID 的条目用内容指纹兜底。
export function normalizedEventOf(parsed: ParsedEvent): NormalizedEvent {
  const uid = parsed.uid.trim();
  const remoteId = uid || `no-uid:${parsed.startsAt}:${parsed.title}`;
  return {
    kind: "event",
    remoteId,
    remoteKey: `${remoteId}|${parsed.recurrenceId == null ? "m" : String(parsed.recurrenceId)}`,
    uid: uid || remoteId,
    recurrenceId: parsed.recurrenceId,
    title: parsed.title,
    description: parsed.description,
    location: parsed.location,
    startsAt: parsed.startsAt,
    endsAt: parsed.endsAt,
    allDay: parsed.allDay,
    startDate: parsed.allDay ? isoDateOf(parsed.startsAt) : null,
    endDate: parsed.allDay ? isoDateOf(parsed.endsAt) : null,
    tzid: parsed.tzid,
    rrule: parsed.rrule,
    exdates: parsed.exdates,
    rdates: parsed.rdates,
    status: parsed.status === "cancelled" ? "cancelled" : "confirmed",
    // ICS 条目没有稳定的单条链接；来源链接在账户级，不落到条目上。
    remoteUrl: null,
    remoteUpdatedAt: null,
  };
}

// 同步时间窗过滤（方案 §7.2）：窗口外的一件次丢弃，但带重复规则或额外
// 日期的主事件保留，避免长期周期事件被窗口截断。
function inWindow(item: NormalizedEvent, windowFromMs: number, windowToMs: number): boolean {
  if (item.rrule || item.rdates.length > 0) return item.startsAt <= windowToMs;
  return item.endsAt >= windowFromMs && item.startsAt <= windowToMs;
}

async function fetchSource(ctx: ProviderContext, headers: Record<string, string>): Promise<Response> {
  if (!ctx.credential) throw new AgendaError(400, "no_credential", "订阅地址缺失，请重新配置");
  // 管理员可配的可信域白名单（默认不启用），逐跳生效。
  const trustedDomains = await loadTrustedDomains(ctx.db);
  const { response } = await agendaFetchSafe(ctx.credential, { headers }, { fetchImpl: ctx.fetchImpl, trustedDomains });
  if (!response.ok) throw new AgendaError(502, "server", "订阅源返回 HTTP " + response.status);
  return response;
}

export const icsProvider: AgendaProvider = {
  id: "ics",
  label: "ICS 订阅",
  auth: {
    method: "ics_url",
    note: "地址即凭据，加密保存；仅支持 https://，内网与元数据地址会被拒绝。",
  },
  capabilities: { calendar: true, todos: false, incremental: false, webhook: false },
  configFields: [
    {
      key: "source_url",
      label: "订阅地址",
      type: "url",
      secret: true,
      required: true,
      help: "https:// 开头的 ICS 订阅链接；带令牌的链接会加密保存，接口不回显。",
    },
  ],

  // ICS 一个地址一个日历：发现即验证地址可达并尽量取 X-WR-CALNAME。
  async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
    assertSafeHttpsUrl(ctx.credential ?? "", await loadTrustedDomains(ctx.db));
    const response = await fetchSource(ctx, ICS_HEADERS);
    const text = await readBoundedText(response);
    const name = /^X-WR-CALNAME:(.+)$/m.exec(text)?.[1]?.trim();
    return [
      {
        remoteId: REMOTE_ID,
        kind: "calendar",
        name: name || ctx.account.label || "ICS 日历",
      },
    ];
  },

  async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
    const trustedDomains = await loadTrustedDomains(ctx.db);
    assertSafeHttpsUrl(ctx.credential ?? "", trustedDomains);
    const headers: Record<string, string> = { ...ICS_HEADERS };
    if (input.etag) headers["if-none-match"] = input.etag;
    if (input.lastModified) headers["if-modified-since"] = input.lastModified;
    const { response } = await agendaFetchSafe(ctx.credential ?? "", { headers }, { fetchImpl: ctx.fetchImpl, trustedDomains });

    // 未变更：不算新快照，不改 generation，也不触发缺失删除。
    if (response.status === 304) {
      return {
        upserts: [],
        deletedRemoteKeys: [],
        nextPageToken: null,
        nextCursor: input.cursor,
        snapshotComplete: true,
        unchanged: true,
        etag: input.etag,
        lastModified: input.lastModified,
      };
    }
    if (!response.ok) throw new AgendaError(502, "server", "订阅源返回 HTTP " + response.status);

    const text = await readBoundedText(response);
    const parsed = parseIcs(text, input.collection.timezone);
    if (parsed.length > ICS_MAX_ITEMS_PER_SNAPSHOT) {
      throw new AgendaError(413, "parse", "订阅条目数超出单轮上限（" + ICS_MAX_ITEMS_PER_SNAPSHOT + "）");
    }
    const items = parsed
      .map(normalizedEventOf)
      .filter((item) => inWindow(item, input.windowFromMs, input.windowToMs));
    return {
      upserts: items,
      deletedRemoteKeys: [],
      // ICS 是整文件快照，一页交付；引擎按本地批次分块落库。
      nextPageToken: null,
      nextCursor: input.cursor,
      snapshotComplete: true,
      unchanged: false,
      etag: response.headers.get("etag"),
      lastModified: response.headers.get("last-modified"),
    };
  },

  async checkConnection(ctx: ProviderContext) {
    try {
      const response = await fetchSource(ctx, ICS_HEADERS);
      return { ok: response.ok, message: "HTTP " + response.status };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
    }
  },
};
