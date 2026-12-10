// Panel REST for the tasks board. Routes sit behind the admin session gate
// (the caller in index.ts has already authenticated); non-GET requests also
// pass the cross-site check, same as the registry and calendar panels.

import { isCrossSite, json, methodNotAllowed, readJsonBody, readJsonLimited, wrap } from "./http";
import type { Env, WaitCtx } from "./env";
import {
  TaskError,
  completeTask,
  createTask,
  deleteTask,
  listTasks,
  taskPublic,
  updateTask,
} from "./tasks";
import { logOp, panelActor } from "./oplog";
import { legacyWriteBlocked } from "./agenda/p0d";

const MAX_BODY_BYTES = 64 * 1024;
const ACTOR = "user";

// P0-D：原生任务写入退役。feature flag 开启时所有写操作返回 410 + 迁移说明，
// 不偷偷创建本地记录；flag 关闭（回滚态）恢复原行为。读接口不受影响。
async function retiredWrite(request: Request, env: Env): Promise<Response | null> {
  const blocked = await legacyWriteBlocked(env.DB);
  if (!blocked) return null;
  await logOp(env.DB, {
    actor: await panelActor(request, env),
    module: "日程与待办",
    action: "拒绝",
    targetId: "legacy_tasks_write",
    text: "旧原生任务写入已退役，返回 410 与迁移说明（未写入任何本地记录）",
  });
  return blocked;
}

export async function handleTasksRequest(request: Request, env: Env, ctx: WaitCtx, path: string): Promise<Response | null> {
  void ctx;
  if (request.method.toUpperCase() !== "GET" && isCrossSite(request)) {
    return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  }
  if (path === "/api/tasks") return collection(request, env);
  const complete = /^\/api\/tasks\/([A-Za-z0-9_-]+)\/complete$/.exec(path);
  if (complete && complete[1]) return completeOne(request, env, complete[1]);
  const one = /^\/api\/tasks\/([A-Za-z0-9_-]+)$/.exec(path);
  if (one && one[1]) return taskOne(request, env, one[1]);
  return null;
}


async function collection(request: Request, env: Env): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "GET") {
    const url = new URL(request.url);
    const status = url.searchParams.get("status");
    const assignee = url.searchParams.get("assignee");
    return wrap(async () => {
      const tasks = await listTasks(env.DB, { status, assignee });
      return json({ ok: true, tasks: tasks.map(taskPublic) });
    }, "暂时无法读写任务。请确认已经创建 D1 并应用迁移");
  }
  if (method === "POST") {
    const retired = await retiredWrite(request, env);
    if (retired) return retired;
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const created = await createTask(env.DB, body.value, ACTOR, "panel", Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "任务",
        action: "添加",
        targetId: created.id,
        targetName: created.title,
        text: `添加了任务「${created.title}」`,
      });
      return json({ ok: true, task: taskPublic(created) }, 201);
    }, "暂时无法读写任务。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("GET, POST");
}

async function taskOne(request: Request, env: Env, id: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === "PATCH" || method === "DELETE") {
    const retired = await retiredWrite(request, env);
    if (retired) return retired;
  }
  if (method === "PATCH") {
    const body = await readJsonBody(request, MAX_BODY_BYTES);
    if (!body.ok) return body.response;
    return wrap(async () => {
      const updated = await updateTask(env.DB, id, body.value, ACTOR, Date.now());
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "任务",
        action: "修改",
        targetId: id,
        targetName: updated.title,
        text: `修改了任务「${updated.title}」`,
      });
      return json({ ok: true, task: taskPublic(updated) });
    }, "暂时无法读写任务。请确认已经创建 D1 并应用迁移");
  }
  if (method === "DELETE") {
    return wrap(async () => {
      const before = (await listTasks(env.DB, { status: null, assignee: null })).find((task) => task.id === id);
      await deleteTask(env.DB, id, ACTOR, Date.now());
      const name = before?.title ?? id;
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "任务",
        action: "删除",
        targetId: id,
        targetName: name,
        text: `删除了任务「${name}」`,
      });
      return json({ ok: true });
    }, "暂时无法读写任务。请确认已经创建 D1 并应用迁移");
  }
  return methodNotAllowed("PATCH, DELETE");
}

async function completeOne(request: Request, env: Env, id: string): Promise<Response> {
  if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
  const retired = await retiredWrite(request, env);
  if (retired) return retired;
  return wrap(async () => {
    const completed = await completeTask(env.DB, id, ACTOR, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "任务",
      action: "完成",
      targetId: id,
      targetName: completed.title,
      text: `完成了任务「${completed.title}」`,
    });
    return json({ ok: true, task: taskPublic(completed) });
  }, "暂时无法读写任务。请确认已经创建 D1 并应用迁移");
}
