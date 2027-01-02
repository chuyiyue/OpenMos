import type { Env } from "./env";
import { json, readJsonBody, rejectsSensitiveWrite } from "./http";
import { autoRegenerateSkills } from "./auto-skill";
import { logOp } from "./oplog";
import { InfoError, field, listInfo, save, view, type Row } from "./shared-info-store";

export { InfoError, listInfo };

async function changed(env: Env, actor: string, action: string, id: string, title: string) {
  await logOp(env.DB, { actor, module: "共享信息", action, targetId: id, targetName: title, text: action + "共享信息「" + title + "」" });
  await autoRegenerateSkills(env, { actor, reason: "共享信息已变化" });
}

export async function sharedTool(env: Env, name: string, args: Record<string, unknown>, actor: string) {
  const db = env.DB;
  if (name === "shared_info_list") return { items: await listInfo(db, args) };
  if (name === "shared_info_upsert") {
    const item = await save(db, args, actor);
    await changed(env, actor, args.id === undefined ? "新增" : "修改", item.id, item.title);
    return { item };
  }
  const id = field(args.id, "条目标识", 100);
  if (name === "shared_info_get") {
    return { item: view(await db.prepare("SELECT * FROM shared_info WHERE id=?").bind(id).first<Row>()) };
  }
  if (name !== "shared_info_delete") throw new InfoError("未知操作");
  const result = await db.prepare("DELETE FROM shared_info WHERE id=? RETURNING title").bind(id).first<{ title: string }>();
  if (!result) throw new InfoError("条目不存在", 404);
  await changed(env, actor, "删除", id, result.title);
  return { deleted: true };
}

// index.ts authenticates the admin before dispatch.
export async function handleSharedInfo(req: Request, env: Env, path: string, actor: string) {
  const match = /^\/api\/shared-info(?:\/([\w-]+))?$/.exec(path);
  if (!match) return null;
  const id = match[1];
  if (req.method !== "GET" && rejectsSensitiveWrite(req)) return json({ ok: false, error: "跨站请求被拒绝" }, 403);
  try {
    let result;
    if (req.method === "GET") {
      result = id ? await sharedTool(env, "shared_info_get", { id }, actor)
        : { items: await listInfo(env.DB, Object.fromEntries(new URL(req.url).searchParams)) };
    } else if (id && req.method === "DELETE") {
      result = await sharedTool(env, "shared_info_delete", { id }, actor);
    } else if (id ? ["PATCH", "PUT"].includes(req.method) : req.method === "POST") {
      const body = await readJsonBody(req, 256 * 1024);
      if (!body.ok) return body.response;
      result = await sharedTool(env, "shared_info_upsert", { ...body.value, id }, actor);
    } else return json({ ok: false, error: "不支持此操作" }, 405);
    return json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof InfoError) return json({ ok: false, error: error.message }, error.status);
    throw error;
  }
}
