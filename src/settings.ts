// System settings stored as key-value rows in schema_meta. This is the same
// store the sidebar pin limit has always used, so the settings panel, the
// sidebar assembly, and the cron gate all read one source of truth.
//
// Two settings live here for now:
//   sidebar_pin_limit    how many agents the rail shows in total
//   cron_interval_hours  how often the scheduled sweep actually runs
//
// Cron is physically triggered every hour (wrangler.jsonc). The interval is
// logical: the scheduled handler compares it with cron_last_run_at and skips
// the sweep when it is not due yet.

import type { D1Database } from "./env";
import { isMissingSchemaMeta } from "./util";

export const HOUR_MS = 60 * 60 * 1000;

export const SIDEBAR_PIN_LIMIT_DEFAULT = 5;
export const SIDEBAR_PIN_LIMIT_MIN = 1;
export const SIDEBAR_PIN_LIMIT_MAX = 20;

export const CRON_INTERVAL_HOURS_DEFAULT = 6;
export const CRON_INTERVAL_OPTIONS = [0, 1, 3, 6, 12, 24] as const;

// tokens.ci 用量账号：系统设置里可填，缺省 chuyiyue。不按管理员 GitHub
// 用户名推导，也不写死在用量代码里。
export const TOKENS_CI_USER_DEFAULT = "chuyiyue";
export const TOKENS_CI_USER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

// 定时任务逐项间隔。全局 cron_interval_hours 是默认值兼总开关（0 = 全停）；
// 每项可单独设 -1 跟随全局，或 0 关闭该项，或具体小时数。
export const CRON_TASKS = [
  { key: "snapshots", label: "MCP 快照刷新" },
  { key: "agenda", label: "日程聚合与提醒" },
  { key: "connections", label: "连接同步与保活" },
  { key: "backup", label: "自动备份" },
  { key: "memory", label: "记忆后台整理" },
] as const;
export type CronTaskKey = (typeof CRON_TASKS)[number]["key"];
export const CRON_TASK_FOLLOW = -1;

const SIDEBAR_PIN_LIMIT_KEY = "sidebar_pin_limit";
const CRON_INTERVAL_HOURS_KEY = "cron_interval_hours";
const TOKENS_CI_USER_KEY = "tokens_ci_user";
const SIDEBAR_WIDGETS_KEY = "sidebar_widgets";

// 侧边栏小部件：标题下方固定 2x2 区域，最多两页。一页要么 4 个小
// 部件（空位 null），要么 1 个大卡片占满整页（存 [大卡片 id, null,
// null, null]，与旧配置同形，存量配置无损迁移）。
// 目录是固定清单（新小部件往这里加 id，前端 registry.js 同步标签）；
// 配置存 JSON {pages: [[id...], [id...]]}。
export const SIDEBAR_WIDGET_IDS = [
  "mcp", "calls", "agents", "memories", "souls",
  "machines", "vault", "todos", "events7d", "tokens",
  "pulse",
] as const;
// 大卡片：占满一页 4 格，不与小部件混排。
export const SIDEBAR_WIDGET_LARGE_IDS = ["pulse"] as const;
export function isLargeSidebarWidget(id: string): boolean {
  return (SIDEBAR_WIDGET_LARGE_IDS as readonly string[]).includes(id);
}
export type SidebarWidgetId = (typeof SIDEBAR_WIDGET_IDS)[number];
// rows: 小部件区行数，1 行每页 2 格、2 行每页 4 格；大卡片占满整页。
// 存量配置没有 rows 时按 2 行读，无损迁移。
export type SidebarWidgets = { rows: 1 | 2; pages: Array<Array<SidebarWidgetId | null>> };
export const SIDEBAR_WIDGETS_DEFAULT: SidebarWidgets = {
  rows: 2,
  pages: [
    ["mcp", "calls", "agents", "memories"],
    ["tokens", "todos", "events7d", "machines"],
  ],
};

export function normalizeSidebarWidgets(value: unknown): SidebarWidgets {
  let raw: unknown = value;
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw); } catch { return structuredClone(SIDEBAR_WIDGETS_DEFAULT); }
  }
  const pagesIn = raw && typeof raw === "object" && Array.isArray((raw as { pages?: unknown }).pages)
    ? (raw as { pages: unknown[] }).pages
    : null;
  if (!pagesIn) return structuredClone(SIDEBAR_WIDGETS_DEFAULT);
  const rows: 1 | 2 = (raw as { rows?: unknown }).rows === 1 ? 1 : 2;
  const slots = rows * 2;
  const seen = new Set<string>();
  const pages: Array<Array<SidebarWidgetId | null>> = [];
  for (let p = 0; p < Math.min(2, pagesIn.length); p++) {
    const row = Array.isArray(pagesIn[p]) ? (pagesIn[p] as unknown[]) : [];
    // 大卡片占满整页：页内出现大卡片时整页只留它（归一到首位），
    // 同页小部件丢弃；重复的大卡片只保留第一次出现的那页。
    const large = row.find(
      (id): id is string =>
        typeof id === "string" && isLargeSidebarWidget(id) && !seen.has(id),
    );
    if (large) {
      seen.add(large);
      pages.push([large as SidebarWidgetId, ...new Array(slots - 1).fill(null)]);
      continue;
    }
    const page: Array<SidebarWidgetId | null> = [];
    for (let i = 0; i < slots; i++) {
      const id = row[i];
      if (typeof id === "string" && (SIDEBAR_WIDGET_IDS as readonly string[]).includes(id) && !seen.has(id)) {
        seen.add(id);
        page.push(id as SidebarWidgetId);
      } else {
        page.push(null);
      }
    }
    pages.push(page);
  }
  if (!pages.length) pages.push(new Array(slots).fill(null));
  return { rows, pages };
}

export function isSidebarWidgets(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const pages = (value as { pages?: unknown }).pages;
  const rows = (value as { rows?: unknown }).rows;
  if (rows !== undefined && rows !== 1 && rows !== 2) return false;
  if (!Array.isArray(pages) || pages.length < 1 || pages.length > 2) return false;
  const seen = new Set<string>();
  for (const page of pages) {
    if (!Array.isArray(page) || page.length > 4) return false;
    const filled = page.filter((id) => id !== null);
    // 大卡片必须独占一页：与任何小部件同页都算非法配置。
    if (filled.some((id) => typeof id === "string" && isLargeSidebarWidget(id)) && filled.length > 1) return false;
    for (const id of page) {
      if (id === null) continue;
      if (typeof id !== "string" || !(SIDEBAR_WIDGET_IDS as readonly string[]).includes(id)) return false;
      if (seen.has(id)) return false;
      seen.add(id);
    }
  }
  return true;
}

export async function getSidebarWidgets(db: D1Database): Promise<SidebarWidgets> {
  return normalizeSidebarWidgets(await readMetaValue(db, SIDEBAR_WIDGETS_KEY));
}

export async function setSidebarWidgets(db: D1Database, value: unknown): Promise<SidebarWidgets> {
  const widgets = normalizeSidebarWidgets(value);
  await writeMetaValue(db, SIDEBAR_WIDGETS_KEY, JSON.stringify(widgets));
  return widgets;
}
const cronTaskIntervalKey = (key: CronTaskKey) => `cron_task_${key}_hours`;
const cronTaskLastRunKey = (key: CronTaskKey) => `cron_task_${key}_last_run_at`;
export const CRON_LAST_RUN_KEY = "cron_last_run_at";
function toInteger(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? parsed : null;
  }
  return null;
}

// Anything outside 1-20 or unparsable falls back to the default on read.
// Pinned agents are never dropped; the limit caps the auto-filled remainder.
export function normalizeSidebarPinLimit(value: unknown): number {
  const parsed = toInteger(value);
  if (parsed === null || parsed < SIDEBAR_PIN_LIMIT_MIN || parsed > SIDEBAR_PIN_LIMIT_MAX) {
    return SIDEBAR_PIN_LIMIT_DEFAULT;
  }
  return parsed;
}

export function normalizeCronIntervalHours(value: unknown): number {
  const parsed = toInteger(value);
  if (parsed === null || !(CRON_INTERVAL_OPTIONS as readonly number[]).includes(parsed)) {
    return CRON_INTERVAL_HOURS_DEFAULT;
  }
  return parsed;
}

// Writes validate strictly at the HTTP layer; these predicates are the
// single definition of "valid" shared by the endpoint and the normalizers.
export function isSidebarPinLimit(value: unknown): boolean {
  const parsed = toInteger(value);
  return parsed !== null && parsed >= SIDEBAR_PIN_LIMIT_MIN && parsed <= SIDEBAR_PIN_LIMIT_MAX;
}

export function isCronIntervalOption(value: unknown): boolean {
  const parsed = toInteger(value);
  return parsed !== null && (CRON_INTERVAL_OPTIONS as readonly number[]).includes(parsed);
}

export function cronIntervalLabel(hours: number): string {
  if (hours === 0) return "关闭";
  if (hours === 1) return "1h";
  if (hours === 24) return "24h";
  return `${hours}h`;
}

export function cronIntervalMs(hours: number): number {
  return hours * HOUR_MS;
}

async function readMetaValue(db: D1Database, key: string): Promise<string | null> {
  try {
    const row = await db.prepare("SELECT value FROM schema_meta WHERE key = ?").bind(key).first<{ value: string }>();
    return row ? row.value : null;
  } catch (error) {
    if (isMissingSchemaMeta(error)) return null;
    throw error;
  }
}

async function writeMetaValue(db: D1Database, key: string, value: string): Promise<void> {
  await db
    .prepare(
      "INSERT INTO schema_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key, value)
    .run();
}

export async function getSidebarPinLimit(db: D1Database): Promise<number> {
  return normalizeSidebarPinLimit(await readMetaValue(db, SIDEBAR_PIN_LIMIT_KEY));
}

export async function setSidebarPinLimit(db: D1Database, value: unknown): Promise<number> {
  const limit = normalizeSidebarPinLimit(value);
  await writeMetaValue(db, SIDEBAR_PIN_LIMIT_KEY, String(limit));
  return limit;
}

export async function getCronIntervalHours(db: D1Database): Promise<number> {
  return normalizeCronIntervalHours(await readMetaValue(db, CRON_INTERVAL_HOURS_KEY));
}

export async function setCronIntervalHours(db: D1Database, value: unknown): Promise<number> {
  const hours = normalizeCronIntervalHours(value);
  await writeMetaValue(db, CRON_INTERVAL_HOURS_KEY, String(hours));
  return hours;
}

export function normalizeTokensCiUser(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  return raw && TOKENS_CI_USER_PATTERN.test(raw) ? raw : TOKENS_CI_USER_DEFAULT;
}

export function isTokensCiUser(value: unknown): boolean {
  return typeof value === "string" && TOKENS_CI_USER_PATTERN.test(value.trim());
}

export async function getTokensCiUser(db: D1Database): Promise<string> {
  return normalizeTokensCiUser(await readMetaValue(db, TOKENS_CI_USER_KEY));
}

export async function setTokensCiUser(db: D1Database, value: unknown): Promise<string> {
  const user = normalizeTokensCiUser(value);
  await writeMetaValue(db, TOKENS_CI_USER_KEY, user);
  return user;
}

// -1 跟随全局；其余须是全局同款选项（含 0 关闭该项）。
export function normalizeCronTaskInterval(value: unknown): number {
  const parsed = toInteger(value);
  if (parsed === CRON_TASK_FOLLOW) return CRON_TASK_FOLLOW;
  if (parsed === null || !(CRON_INTERVAL_OPTIONS as readonly number[]).includes(parsed)) {
    return CRON_TASK_FOLLOW;
  }
  return parsed;
}

export function isCronTaskInterval(value: unknown): boolean {
  const parsed = toInteger(value);
  return parsed === CRON_TASK_FOLLOW ||
    (parsed !== null && (CRON_INTERVAL_OPTIONS as readonly number[]).includes(parsed));
}

export async function getCronTaskIntervals(db: D1Database): Promise<Record<CronTaskKey, number>> {
  const out = {} as Record<CronTaskKey, number>;
  for (const task of CRON_TASKS) {
    out[task.key] = normalizeCronTaskInterval(await readMetaValue(db, cronTaskIntervalKey(task.key)));
  }
  return out;
}

export async function setCronTaskInterval(db: D1Database, key: CronTaskKey, value: unknown): Promise<number> {
  const hours = normalizeCronTaskInterval(value);
  await writeMetaValue(db, cronTaskIntervalKey(key), String(hours));
  return hours;
}

// 单项有效间隔：全局 0 是总开关全停；跟随取全局；否则取该项自己的。
export function effectiveCronTaskHours(globalHours: number, taskHours: number): number {
  if (globalHours <= 0) return 0;
  return taskHours === CRON_TASK_FOLLOW ? globalHours : taskHours;
}

export async function getEffectiveCronTaskHours(db: D1Database, key: CronTaskKey): Promise<number> {
  const globalHours = await getCronIntervalHours(db);
  const taskHours = normalizeCronTaskInterval(await readMetaValue(db, cronTaskIntervalKey(key)));
  return effectiveCronTaskHours(globalHours, taskHours);
}

export async function cronTaskDue(db: D1Database, key: CronTaskKey, now: number): Promise<boolean> {
  const globalHours = await getCronIntervalHours(db);
  const taskHours = normalizeCronTaskInterval(await readMetaValue(db, cronTaskIntervalKey(key)));
  const hours = effectiveCronTaskHours(globalHours, taskHours);
  if (hours <= 0) return false;
  const raw = await readMetaValue(db, cronTaskLastRunKey(key));
  const last = raw === null ? null : Number(raw);
  if (last === null || !Number.isFinite(last) || last <= 0) {
    // 首次：回退全局上次运行时间，避免升级后六项同时齐发一轮。
    const globalLast = await readCronLastRun(db);
    if (globalLast === null) return true;
    return now - globalLast >= cronIntervalMs(hours);
  }
  return now - last >= cronIntervalMs(hours);
}

export async function recordCronTaskRun(db: D1Database, key: CronTaskKey, now: number): Promise<void> {
  await writeMetaValue(db, cronTaskLastRunKey(key), String(now));
}

export interface SystemSettings {
  sidebar_widgets: SidebarWidgets;
  sidebar_pin_limit: number;
  cron_interval_hours: number;
  tokens_ci_user: string;
  cron_task_hours: Record<CronTaskKey, number>;
}

export async function readSystemSettings(db: D1Database): Promise<SystemSettings> {
  return {
    sidebar_widgets: await getSidebarWidgets(db),
    sidebar_pin_limit: await getSidebarPinLimit(db),
    cron_interval_hours: await getCronIntervalHours(db),
    tokens_ci_user: await getTokensCiUser(db),
    cron_task_hours: await getCronTaskIntervals(db),
  };
}

async function readCronLastRun(db: D1Database): Promise<number | null> {
  const raw = await readMetaValue(db, CRON_LAST_RUN_KEY);
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export interface CronState {
  interval_hours: number;
  last_run_at: number | null;
}

export async function readCronState(db: D1Database): Promise<CronState> {
  return {
    interval_hours: await getCronIntervalHours(db),
    last_run_at: await readCronLastRun(db),
  };
}

