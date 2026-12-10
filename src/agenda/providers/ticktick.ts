// TickTick（滴答清单）适配器（方案 §4、§5；P2）。官方 Open API v1
// （developer.ticktick.com/api#/openapi，核验于 2026-12）：
//   - 授权：OAuth2 授权码流。授权页 https://ticktick.com/oauth/authorize
//     （client_id / scope / state / redirect_uri / response_type=code），
//     令牌 POST https://ticktick.com/oauth/token。官方文档只给
//     tasks:read、tasks:write 两个 scope，本适配器只读，只申请 tasks:read；
//     文档未写 PKCE，公共 OAuth 模块对 ticktick 关闭 code_challenge。
//   - 数据：Base URL https://api.ticktick.com/open/v1，Bearer token。
//     只读端点用到 GET /open/v1/project（全部清单，含收集箱）、
//     GET /open/v1/project/{projectId}/data（项目 + 任务快照）、
//     POST /open/v1/task/completed（已完成任务，单次最多 200 条，可按
//     projectIds 过滤）、GET /open/v1/user（账户身份）。
//   - 任务字段：id / projectId / title / content / dueDate
//     （yyyy-MM-dd'T'HH:mm:ssZ）/ isAllDay / timeZone / status（0=active,
//     2=completed）/ completedTime / priority / items（子任务）。
//
// 能力边界（只实现官方接口真实支持的，不假设）：
//   - 官方 Open API v1 不提供日历事件 → capabilities.calendar = false。
//   - v1 没有文档化的增量同步游标（checkpoint 属私有 v2）→ incremental =
//     false：每轮按项目全量快照（/data + /task/completed 合并），删除靠引擎
//     的 generation 墓碑传播，能力降级写进 agenda_sync_state.capability。
//   - 已完成任务单次上限 200 条/项目（官方限制），超出部分不拉取，降级说明
//     同样记入 capability。
//   - 无 webhook → webhook = false。
//
// 日期口径：isAllDay=true 的 dueDate 视为仅日期截止（dueDate），不虚构时间；
// 否则按精确时间截止（dueAt）。完成时间只用官方字段 completedTime，缺失不虚构。
// 子任务（items）不出独立待办行。remote_url 官方未文档化稳定形态，不编造，置空。

import { AgendaError, type NormalizedTodo, type ProviderContext, type RemoteCollection, type SyncInput, type SyncPage } from "../types";
import { oauthFetch } from "../oauth";
import type { AgendaProvider } from "./provider";

const API_BASE = "https://api.ticktick.com/open/v1";

// 单项目单轮快照条目上限：超出说明源异常，拒绝整轮而不是悄悄截断。
export const TICKTICK_MAX_TASKS_PER_SNAPSHOT = 5000;

interface TickTickProject {
  id?: string;
  name?: string;
  color?: string;
  kind?: string;
  closed?: boolean;
}

interface TickTickTask {
  id?: string;
  projectId?: string;
  title?: string;
  content?: string;
  dueDate?: string | null;
  isAllDay?: boolean;
  timeZone?: string;
  status?: number;
  completedTime?: string | null;
  priority?: number;
  sortOrder?: number;
  items?: unknown[];
}

interface ProjectData {
  project?: TickTickProject;
  tasks?: TickTickTask[];
}

// 官方格式 yyyy-MM-dd'T'HH:mm:ssZ（如 2019-11-14T03:00:00+0000）；Date.parse
// 在部分运行时不认不带冒号的偏移，统一成 +00:00 再解析。
function parseTickTickTime(raw: string): number | null {
  const normalized = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const stamp = Date.parse(normalized);
  return Number.isFinite(stamp) ? stamp : null;
}

function normalizedTodoOf(task: TickTickTask): NormalizedTodo | null {
  if (!task.id) return null;
  const completed = task.status === 2;
  let dueAt: number | null = null;
  let dueDate: string | null = null;
  if (task.dueDate) {
    const stamp = parseTickTickTime(task.dueDate);
    if (stamp != null) {
      if (task.isAllDay === true) dueDate = task.dueDate.slice(0, 10);
      else dueAt = stamp;
    }
  }
  const completedStamp = task.completedTime ? parseTickTickTime(task.completedTime) : null;
  return {
    kind: "todo",
    remoteId: task.id,
    remoteKey: task.id,
    title: (task.title ?? "").trim() || "(无标题)",
    note: task.content ? task.content : null,
    status: completed ? "completed" : "needs_action",
    dueAt,
    dueDate,
    completedAt: completed ? completedStamp : null,
    parentRemoteId: null,
    remoteUrl: null,
    remoteUpdatedAt: null,
  };
}

async function apiJson(ctx: ProviderContext, path: string, init?: RequestInit): Promise<unknown> {
  const response = await oauthFetch(ctx.db, ctx.env, ctx.account, API_BASE + path, {
    ...init,
    headers: { accept: "application/json", ...(init?.headers ?? {}) },
  }, ctx.fetchImpl, ctx.now);
  if (!response.ok) throw new AgendaError(502, "server", "TickTick API 返回 HTTP " + response.status);
  const text = await response.text();
  if (text.length > 8 * 1024 * 1024) throw new AgendaError(413, "parse", "TickTick 响应过大");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AgendaError(502, "parse", "TickTick 响应无法解析");
  }
}

function capabilityOf(): string {
  // 官方 v1 无增量游标、无 webhook、已完成单次上限 200：如实记录降级。
  return JSON.stringify({
    provider: "ticktick",
    incremental: false,
    mode: "full-snapshot",
    webhook: false,
    completedCapPerProject: 200,
  });
}

export const ticktickProvider: AgendaProvider = {
  id: "ticktick",
  label: "TickTick（滴答清单）",
  auth: {
    method: "oauth",
    note: "OAuth 2.0 授权码流，只申请 tasks:read 只读授权；client_id/secret 在 developer.ticktick.com/manage 注册后由管理员在面板登记，代码不内置凭据",
  },
  capabilities: { calendar: false, todos: true, incremental: false, webhook: false },
  configFields: [],

  async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
    const body = await apiJson(ctx, "/project");
    const out: RemoteCollection[] = [];
    for (const project of Array.isArray(body) ? (body as TickTickProject[]) : []) {
      if (!project.id) continue;
      if (project.closed === true) continue;
      out.push({
        remoteId: project.id,
        kind: "todo",
        name: (project.name ?? project.id).slice(0, 128),
        color: typeof project.color === "string" && /^#[0-9a-fA-F]{6}$/.test(project.color) ? project.color : null,
      });
    }
    return out;
  },

  async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
    const projectId = input.collection.remote_id;
    // 全量快照：项目数据（/data）+ 已完成任务（/task/completed，官方单次上限 200）。
    const data = (await apiJson(ctx, "/project/" + encodeURIComponent(projectId) + "/data")) as ProjectData;
    const completedBody = (await apiJson(ctx, "/task/completed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ projectIds: [projectId] }),
    })) as TickTickTask[];
    const merged = new Map<string, TickTickTask>();
    for (const task of [...(Array.isArray(data.tasks) ? data.tasks : []), ...(Array.isArray(completedBody) ? completedBody : [])]) {
      if (task.id) merged.set(task.id, task);
    }
    const upserts: NormalizedTodo[] = [];
    for (const task of merged.values()) {
      if (task.projectId && task.projectId !== projectId) continue;
      const todo = normalizedTodoOf(task);
      if (todo) upserts.push(todo);
    }
    if (upserts.length > TICKTICK_MAX_TASKS_PER_SNAPSHOT) {
      throw new AgendaError(413, "parse", "TickTick 任务数超出单轮上限（" + TICKTICK_MAX_TASKS_PER_SNAPSHOT + "）");
    }
    return {
      upserts,
      // 删除靠完整快照的 generation 墓碑传播，这里不报墓碑。
      deletedRemoteKeys: [],
      nextPageToken: null,
      // v1 无增量游标：不提交服务游标，每轮都是完整快照。
      nextCursor: null,
      snapshotComplete: true,
      capabilities: capabilityOf(),
      etag: null,
      lastModified: null,
    };
  },

  async checkConnection(ctx: ProviderContext) {
    try {
      await apiJson(ctx, "/user");
      return { ok: true, message: "连接成功" };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
    }
  },
};
