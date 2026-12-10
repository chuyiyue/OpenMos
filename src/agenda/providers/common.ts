// OAuth 适配器共用的小工具：Graph/Google 日期时间解析、时区墙钟换算、同步
// 时间窗过滤。不含任何凭据与端点配置。

// Graph 的 dateTime 形如 2026-06-01T09:00:00.0000000（7 位小数，JS Date.parse
// 只认 3 位），先截断到毫秒。带 Z 或显式偏移的直接交给 Date.parse。
export function trimFraction(dateTime: string): string {
  return dateTime.replace(/\.(\d{3})\d+/, ".$1");
}

function tzOffsetMs(timeZone: string, utcMs: number): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(new Date(utcMs));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  return asUtc - utcMs;
}

// 把「某 IANA 时区下的墙钟时间字符串」换算成 UTC 毫秒。无偏移的 dateTime 在
// Graph 里就是 timeZone 字段指定的本地时间，不能当 UTC 解析；两次迭代收敛。
export function zonedTimeToUtcMs(dateTime: string, timeZone: string | null | undefined): number {
  const trimmed = trimFraction(dateTime);
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)) return Date.parse(trimmed);
  const wallUtc = Date.parse(trimmed + "Z");
  if (!timeZone) return wallUtc;
  let utc = wallUtc;
  for (let i = 0; i < 2; i += 1) {
    utc = wallUtc - tzOffsetMs(timeZone, utc);
  }
  return utc;
}

export function dateOnlyOf(dateTime: string): string {
  return trimFraction(dateTime).slice(0, 10);
}

// 同步时间窗过滤（与 ICS 适配器同口径）：窗口外丢弃，但带重复规则的主事件
// 保留，避免长期周期事件被窗口截断。
export function eventInWindow(
  startsAt: number,
  endsAt: number,
  hasRecurrence: boolean,
  windowFromMs: number,
  windowToMs: number,
): boolean {
  if (hasRecurrence) return startsAt <= windowToMs;
  return endsAt >= windowFromMs && startsAt <= windowToMs;
}
