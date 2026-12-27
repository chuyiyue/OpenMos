import { readBoundedText } from "../http";
// TickTick / 嘀嗒清单共用的 Open API v1 只读适配器。
// 两边官方文档是同一套协议的区域镜像（2026-12-14 对照
// developer.ticktick.com/docs/openapi.md 与 developer.dida365.com/docs/openapi.md），
// 差异只在域名和少数文档口径。映射、快照、墓碑、出站上限放在这里，
// 各区域用一份配置，避免复制第二份适配器。
//
// TickTick 配置必须保持 P2 行为：不带分页参数的一次 GET /project、
// checkConnection 打 /user、status 非 2 一律 needs_action、parentRemoteId 恒为 null。
// 嘀嗒清单按自己的文档走：项目列表在带 offset/limit 时分页（默认 200），
// 官方文档没有 /user，连接探测用 GET /project；status=-1 是 Abandoned。

import { AgendaError, type NormalizedTodo, type ProviderContext, type RemoteCollection, type SyncInput, type SyncPage } from "../types";
import { oauthFetch } from "../oauth";
import type { AgendaProvider } from "./provider";

// 单项目单轮快照条目上限：超出说明源异常，拒绝整轮而不是悄悄截断。
export const TICKTICK_MAX_TASKS_PER_SNAPSHOT = 5000;

// 嘀嗒清单 Get User Project：带上任一分页参数时，缺省 limit 为 200。
export const DIDA365_PROJECT_PAGE_SIZE = 200;
// 页数上限与单项目任务上限对齐（200 × 25 = 5000），避免清单发现无限翻页。
export const DIDA365_PROJECT_PAGE_CAP = 25;

export interface TaskOpenApiRegion {
  id: string;
  label: string;
  apiBase: string;
  serviceName: string;
  pingPath: string;
  paginateProjects: boolean;
  abandonedIsCancelled: boolean;
  linkParentId: boolean;
  authNote: string;
  completedCap: number;
  maxTasksPerSnapshot: number;
}

interface RemoteProject {
  id?: string;
  name?: string;
  color?: string;
  kind?: string;
  closed?: boolean;
}

interface RemoteTask {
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
  parentId?: string | null;
  items?: unknown[];
}

interface ProjectData {
  project?: RemoteProject;
  tasks?: RemoteTask[];
}

// 官方格式 yyyy-MM-dd'T'HH:mm:ssZ（如 2019-11-14T03:00:00+0000）；Date.parse
// 在部分运行时不认不带冒号的偏移，统一成 +00:00 再解析。
function parseOpenApiTime(raw: string): number | null {
  const normalized = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  const stamp = Date.parse(normalized);
  return Number.isFinite(stamp) ? stamp : null;
}

function normalizedTodoOf(task: RemoteTask, region: TaskOpenApiRegion): NormalizedTodo | null {
  if (!task.id) return null;
  let status: NormalizedTodo["status"] = "needs_action";
  if (task.status === 2) status = "completed";
  else if (region.abandonedIsCancelled && task.status === -1) status = "cancelled";
  let dueAt: number | null = null;
  let dueDate: string | null = null;
  if (task.dueDate) {
    const stamp = parseOpenApiTime(task.dueDate);
    if (stamp != null) {
      // 文档用 isAllDay 表示全天。只有明确为 true 才落 due_date，不把缺省字段当成仅日期。
      if (task.isAllDay === true) dueDate = task.dueDate.slice(0, 10);
      else dueAt = stamp;
    }
  }
  const completedStamp = task.completedTime ? parseOpenApiTime(task.completedTime) : null;
  const parent =
    region.linkParentId && typeof task.parentId === "string" && task.parentId ? task.parentId : null;
  return {
    kind: "todo",
    remoteId: task.id,
    remoteKey: task.id,
    title: (task.title ?? "").trim() || "(无标题)",
    note: task.content ? task.content : null,
    status,
    dueAt,
    dueDate,
    completedAt: status === "completed" ? completedStamp : null,
    parentRemoteId: parent,
    // 官方未文档化稳定的任务网页链接，不编造。
    remoteUrl: null,
    remoteUpdatedAt: null,
  };
}

async function apiJson(ctx: ProviderContext, region: TaskOpenApiRegion, path: string, init?: RequestInit): Promise<unknown> {
  const response = await oauthFetch(ctx.db, ctx.env, ctx.account, region.apiBase + path, {
    ...init,
    headers: { accept: "application/json", ...(init?.headers ?? {}) },
  }, ctx.fetchImpl, ctx.now);
  if (!response.ok) throw new AgendaError(502, "server", region.serviceName + " API 返回 HTTP " + response.status);
  const text = await readBoundedText(response);
  if (text.length > 8 * 1024 * 1024) throw new AgendaError(413, "parse", region.serviceName + " 响应过大");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AgendaError(502, "parse", region.serviceName + " 响应无法解析");
  }
}

function capabilityOf(region: TaskOpenApiRegion): string {
  return JSON.stringify({
    provider: region.id,
    incremental: false,
    mode: "full-snapshot",
    webhook: false,
    completedCapPerProject: region.completedCap,
  });
}

function projectsOf(body: unknown): RemoteProject[] {
  return Array.isArray(body) ? (body as RemoteProject[]) : [];
}

async function listProjects(ctx: ProviderContext, region: TaskOpenApiRegion): Promise<RemoteProject[]> {
  if (!region.paginateProjects) {
    return projectsOf(await apiJson(ctx, region, "/project"));
  }
  const all: RemoteProject[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < DIDA365_PROJECT_PAGE_CAP; page += 1) {
    const offset = page * DIDA365_PROJECT_PAGE_SIZE;
    const batch = projectsOf(
      await apiJson(ctx, region, "/project?offset=" + offset + "&limit=" + DIDA365_PROJECT_PAGE_SIZE),
    );
    // 服务端忽略 limit、一次返回全表时，不要再翻页。
    if (page === 0 && batch.length > DIDA365_PROJECT_PAGE_SIZE) return batch;
    let fresh = 0;
    for (const project of batch) {
      if (!project.id || seen.has(project.id)) continue;
      seen.add(project.id);
      all.push(project);
      fresh += 1;
    }
    if (batch.length < DIDA365_PROJECT_PAGE_SIZE || fresh === 0) return all;
  }
  throw new AgendaError(413, "parse", region.serviceName + " 清单数超出单轮上限");
}

function collectionsOf(projects: RemoteProject[]): RemoteCollection[] {
  const out: RemoteCollection[] = [];
  for (const project of projects) {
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
}

export function createTaskOpenApiProvider(region: TaskOpenApiRegion): AgendaProvider {
  return {
    id: region.id,
    label: region.label,
    auth: { method: "oauth", note: region.authNote },
    capabilities: { calendar: false, todos: true, incremental: false, webhook: false },
    configFields: [],

    async discover(ctx: ProviderContext): Promise<RemoteCollection[]> {
      return collectionsOf(await listProjects(ctx, region));
    },

    async sync(ctx: ProviderContext, input: SyncInput): Promise<SyncPage> {
      const projectId = input.collection.remote_id;
      // 全量快照：项目数据（未完成任务）+ 已完成任务。已完成接口官方单次最多
      // completedCap 条，没有文档化的 offset，不循环翻页。
      const data = (await apiJson(ctx, region, "/project/" + encodeURIComponent(projectId) + "/data")) as ProjectData;
      const completedBody = (await apiJson(ctx, region, "/task/completed", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ projectIds: [projectId] }),
      })) as RemoteTask[];
      const merged = new Map<string, RemoteTask>();
      for (const task of [...(Array.isArray(data.tasks) ? data.tasks : []), ...(Array.isArray(completedBody) ? completedBody : [])]) {
        if (task.id) merged.set(task.id, task);
      }
      const upserts: NormalizedTodo[] = [];
      for (const task of merged.values()) {
        if (task.projectId && task.projectId !== projectId) continue;
        const todo = normalizedTodoOf(task, region);
        if (todo) upserts.push(todo);
      }
      if (upserts.length > region.maxTasksPerSnapshot) {
        throw new AgendaError(413, "parse", region.serviceName + " 任务数超出单轮上限（" + region.maxTasksPerSnapshot + "）");
      }
      return {
        upserts,
        deletedRemoteKeys: [],
        nextPageToken: null,
        nextCursor: null,
        snapshotComplete: true,
        capabilities: capabilityOf(region),
        etag: null,
        lastModified: null,
      };
    },

    async checkConnection(ctx: ProviderContext) {
      try {
        await apiJson(ctx, region, region.pingPath);
        return { ok: true, message: "连接成功" };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : "连接失败" };
      }
    },
  };
}
