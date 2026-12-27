import { readBoundedText } from "../http";
// Todoist 适配器（方案 §4、§5、§7.1）：官方 Sync API v9（api.todoist.com/
// sync/v9），项目（projects）与待办（items）只读接入。
//
// 增量口径（按官方 API 实际能力，不假设 webhook / per-resource delta）：
//   - Sync API 的 sync_token 是官方文档化的账户级增量游标："*" 全量，之后
//     每轮只回变更与删除（item_deleted / project_deleted 等）。这是 Todoist
//     实际支持的增量能力；没有 webhook，也不假设存在。
//   - sync_token 是账户级（不按项目细分）：每个项目集合各存各的 token，
//     跨项目的重复变更靠幂等 upsert 与墓碑自然吸收，不产生重复行。
//
// 删除传播：增量响应的 item_deleted（以及防御性处理的 is_deleted 条目）按
// remote_id 墓碑。完成状态走 items 的 checked/completed_at，不虚构时间。
//
// 截止日期：due.datetime（精确时间）→ due_at；due.date（仅日期）→ due_date；
// 不为日期型虚构时间。API 令牌是 VAULT_KEY enc1: 信封里的 JSON，运行时解密。
//
// 分页与限额：Sync API 单响应全量返回，无分页；单轮条目数超上限直接拒绝
// 整轮（与服务端限流口径一致），出站重试上限由 http.ts 统一约束。

import { loadTrustedDomains } from "../accounts";
import {
  AgendaError,
  type NormalizedTodo,
  type ProviderContext,
  type RemoteCollection,
  type SyncInput,
  type SyncPage,
} from "../types";
import { agendaFetchRaw, assertSafeHttpsUrl } from "../http";
import type { AgendaProvider } from "./provider";

const SYNC_URL = "https://api.todoist.com/sync/v9/sync";
const REST_PROJECTS_URL = "https://api.todoist.com/rest/v2/projects";

// 单轮快照的条目上限：超出说明源异常，拒绝整轮而不是悄悄截断。
export const TODOIST_MAX_ITEMS_PER_SNAPSHOT = 5000;

export interface TodoistCredential {
  api_token: string;
}

export function parseTodoistCredential(raw: string | null): TodoistCredential {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw ?? "");
  } catch {
    throw new AgendaError(400, "no_credential", "Todoist API 令牌缺失，请重新配置");
  }
  const cred = parsed as Partial<TodoistCredential>;
  if (typeof cred.api_token !== "string" || !cred.api_token) {
    throw new AgendaError(400, "no_credential", "Todoist API 令牌缺失，请重新配置");
  }
  return { api_token: cred.api_token };
}

interface TodoistProject {
  id?: string;
  name?: string;
  color?: string;
  is_deleted?: boolean | number;
  is_archived?: boolean | number;
}

interface TodoistItem {
  id?: string;
  content?: string;
  description?: string;
  project_id?: string;
  parent_id?: string | null;
  checked?: boolean | number;
  is_deleted?: boolean | number;
  due?: { date?: string; datetime?: string } | null;
  added_at?: string;
  updated_at?: string;
  completed_at?: string;
}

const TODOIST_COLORS: Record<string, string> = {
  30: "#b8256f", 31: "#d40d24", 32: "#db4035", 33: "#ff1513", 34: "#ff7452",
  35: "#ffa928", 36: "#ffc300", 37: "#ffef15", 38: "#b0f000", 39: "#6dd401",
  40: "#299438", 41: "#1eaf39", 42: "#16c45f", 43: "#018e5c", 44: "#14aaf5",
  45: "#4186ff", 46: "#2259e3", 47: "#4073ff", 48: "#884dff", 49: "#af38eb",
  50: "#eb96eb", 51: "#e05194", 52: "#ff8d85", 53: "#807979", 54: "#ccad8a",
  55: "#fad58c", 56: "#a3b029", 57: "#d9b4ff", 58: "#7ecc49", 59: "#ffae2b",
};

function colorOf(project: TodoistProject): string | null {
  const key = typeof project.color === "string" ? project.color : String(project.color ?? "");
  return TODOIST_COLORS[key] ?? null;
}

function normalizedTodoOf(item: TodoistItem): NormalizedTodo | null {
  if (!item.id) return null;
  // 官方 Sync API 无稳定单条链接；app.todoist.com/app/task/:id 是网页端固定形态。
  const remoteUrl = "https://app.todoist.com/app/task/" + encodeURIComponent(item.id);
  const stamp = Date.parse(item.updated_at ?? item.added_at ?? "");
  const remoteUpdatedAt = Number.isFinite(stamp) ? stamp : null;
  // 官方字段 completed_at 存在则用；缺失时不虚构完成时间。
  const completedRaw = Date.parse(item.completed_at ?? "");
  const completedAt = Number.isFinite(completedRaw) ? completedRaw : null;
  let dueAt: number | null = null;
  let dueDate: string | null = null;
  if (item.due?.datetime) {
    const dueStamp = Date.parse(item.due.datetime);
    if (Number.isFinite(dueStamp)) dueAt = dueStamp;
  } else if (item.due?.date) {
    dueDate = item.due.date.slice(0, 10);
  }
  const completed = item.checked === true || item.checked === 1;
  return {
    kind: "todo",
    remoteId: item.id,
    remoteKey: item.id,
    title: (item.content ?? "").trim() || "(无标题)",
    note: item.description ? item.description : null,
    status: completed ? "completed" : "needs_action",
    dueAt,
    dueDate,
    completedAt: completed ? completedAt : null,
    parentRemoteId: item.parent_id ?? null,
    remoteUrl,
    remoteUpdatedAt,
  };
}

interface SyncResponse {
  projects?: TodoistProject[];
  items?: TodoistItem[];
  // 增量删除事件（官方口径）。完成/取消完成不在此列：checked 状态变化会让
  // 条目本身重新出现在 items 里（upsert 覆盖），不能当删除处理。
  item_deleted?: Array<{ id?: string }>;
  project_deleted?: Array<{ id?: string }>;
  project_archived?: Array<{ id?: string }>;
  sync_token?: string;
}

// Sync API 是 POST 表单：sync_token 与 resource_types 一起编码。
async function todoistSync(
  ctx: ProviderContext,
  syncToken: string,
  resourceTypes: string[],
): Promise<SyncResponse> {
  const cred = parseTodoistCredential(ctx.credential);
  const trustedDomains = await loadTrustedDomains(ctx.db);
  const body = new URLSearchParams({
    sync_token: syncToken,
    resource_types: JSON.stringify(resourceTypes),
  });
  const response = await agendaFetchRaw(assertSafeHttpsUrl(SYNC_URL, trustedDomains), {
    method: "POST",
    headers: {
      authorization: "Bearer " + cred.api_token,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: body.toString(),
  }, { fetchImpl: ctx.fetchImpl, trustedDomains });
  if (!response.ok) {
    throw new AgendaError(502, "server", "Todoist API 返回 HTTP " + response.status);
  }
  const text = await readBoundedText(response);
  if (text.length > 8 * 1024 * 1024) throw new AgendaError(413, "parse", "Todoist 响应过大");
  try {
    return JSON.parse(text) as SyncResponse;
  } catch {
    throw new AgendaError(502, "parse", "Todoist 响应无法解析");
  }
}

function capabilityOf(): string {
  // Sync API 的 sync_token 增量是真实支持的官方能力；webhook 不存在，不假装。
  return JSON.stringify({ provider: "todoist", incremental: true, mode: "sync-token", webhook: false });
}

export const todoistProvider: AgendaProvider = {
  id: "todoist",
  label: "Todoist",
  auth: {
    method: "credentials",
    note: "在 Todoist 设置 → 集成里生成的 API 令牌；只加密保存，接口不回显",
  },
  capabilities: { calendar: false, todos: true, incremental: true, webhook: false },
  configFields: [
    {
      key: "api_token",
      label: "API 令牌",
      type: "password",
      secret: true,
      required: true,
      help: "在 app.todoist.com 设置页的集成区块生成，形如一串十六进制字符",
    },
  ],

  async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
    const body = await todoistSync(ctx, "*", ["projects"]);
    const out: RemoteCollection[] = [];
    for (const project of Array.isArray(body.projects) ? body.projects : []) {
      if (!project.id) continue;
      if (project.is_deleted === true || project.is_deleted === 1) continue;
      if (project.is_archived === true || project.is_archived === 1) continue;
      out.push({
        remoteId: project.id,
        kind: "todo",
        name: (project.name ?? project.id).slice(0, 128),
        color: colorOf(project),
      });
    }
    return out;
  },

  async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
    const token = input.cursor ?? "*";
    const body = await todoistSync(ctx, token, ["items"]);
    const upserts: NormalizedTodo[] = [];
    const deletedRemoteKeys: string[] = [];
    const projectId = input.collection.remote_id;

    for (const item of Array.isArray(body.items) ? body.items : []) {
      if (!item.id) continue;
      if (item.project_id !== projectId) continue;
      if (item.is_deleted === true || item.is_deleted === 1) {
        deletedRemoteKeys.push(item.id);
        continue;
      }
      const todo = normalizedTodoOf(item);
      if (todo) upserts.push(todo);
    }
    // 删除事件不带 project_id：跨项目的 id 在本集合里匹配不到行，幂等无害。
    for (const event of body.item_deleted ?? []) {
      if (event.id) deletedRemoteKeys.push(event.id);
    }
    if (upserts.length > TODOIST_MAX_ITEMS_PER_SNAPSHOT) {
      throw new AgendaError(413, "parse", "Todoist 条目数超出单轮上限（" + TODOIST_MAX_ITEMS_PER_SNAPSHOT + "）");
    }
    const nextCursor = typeof body.sync_token === "string" ? body.sync_token : input.cursor;
    return {
      upserts,
      deletedRemoteKeys,
      nextPageToken: null,
      // 首轮（sync_token "*"）是完整快照，缺失删除靠 generation 墓碑；增量页
      // 只含变更，必须 snapshotComplete=false。
      nextCursor,
      snapshotComplete: input.cursor == null,
      capabilities: capabilityOf(),
      etag: null,
      lastModified: null,
    };
  },

  async checkConnection(ctx: ProviderContext) {
    try {
      const cred = parseTodoistCredential(ctx.credential);
      const trustedDomains = await loadTrustedDomains(ctx.db);
      const response = await agendaFetchRaw(assertSafeHttpsUrl(REST_PROJECTS_URL, trustedDomains), {
        headers: { authorization: "Bearer " + cred.api_token },
      }, { fetchImpl: ctx.fetchImpl, trustedDomains });
      return { ok: response.ok, message: "HTTP " + response.status };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
    }
  },
};
