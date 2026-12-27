import { checkCurrentPassword } from "./account-http";
import { requireAdminUser } from "./session";
import { passwordCheckResponse } from "./http";
import { auditReveal } from "./oplog";
// 同步与备份面板 REST：
//   GET    /api/backup                     目标状态 + 定时设置 + 频率
//   PATCH  /api/backup/settings            自动备份开关与目标
//   POST   /api/backup/test                用表单值（或已存凭据）做活体测试，不落库
//   POST   /api/backup/run                 立即备份（或 dry_run 只产包）
//   PUT    /api/backup/targets/:id         先测活再保存
//   DELETE /api/backup/targets/:id         清空该目标（停用并抹掉凭据）
//   POST   /api/backup/targets/:id/reveal  读已存凭据明文（需当前密码，记操作日志）
//
// index.ts 已做过管理员会话校验；写操作在这里补跨站检查，口径与其它模块一致。

import type { Env } from "./env";
import { isCrossSite, json, methodNotAllowed, mutationGate, readJsonBody, readLimitedBytes } from "./http";
import { BackupError } from "./backup-net";
import { applyRestore, dryRunRestore, snapshotBeforeRestore } from "./backup-restore";
import { MAX_BACKUP_BYTES, readStoredZip, zipStore } from "./backup-zip";
import {
  backupDue,
  clearTarget,
  dryRunPackage,
  getTargetRow,
  isTargetId,
  readBackupSchedule,
  readPublicTargets,
  revealTargetSecret,
  runBackup,
  saveGithubTarget,
  saveWebdavTarget,
  targetLabel,
  testGithubTarget,
  testWebdavTarget,
  writeBackupSchedule,
} from "./backup";
import type { BackupRunResult, TargetId } from "./backup";
import { cronIntervalMs, getEffectiveCronTaskHours } from "./settings";
import { logOp, panelActor } from "./oplog";

const MAX_BODY_BYTES = 16 * 1024;

export async function handleBackupRequest(request: Request, env: Env, path: string): Promise<Response | null> {
  if (path === "/api/backup") {
    if (request.method.toUpperCase() !== "GET") return methodNotAllowed("GET");
    return readState(env);
  }
  if (path === "/api/backup/settings") {
    if (request.method.toUpperCase() !== "PATCH") return methodNotAllowed("PATCH");
    return updateSettings(request, env);
  }
  if (path === "/api/backup/test") {
    if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
    return testTarget(request, env);
  }
  if (path === "/api/backup/run") {
    if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
    return startRun(request, env);
  }
  if (["/api/backup/restore/dry-run", "/api/backup/restore/snapshot", "/api/backup/restore/apply"].includes(path)) {
    if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
    return restore(request, env, path);
  }
  const reveal = /^\/api\/backup\/targets\/([A-Za-z0-9_-]+)\/reveal$/.exec(path);
  if (reveal && reveal[1]) {
    if (request.method.toUpperCase() !== "POST") return methodNotAllowed("POST");
    return revealTarget(request, env, reveal[1]);
  }
  const target = /^\/api\/backup\/targets\/([A-Za-z0-9_-]+)$/.exec(path);
  if (target && target[1]) {
    const method = request.method.toUpperCase();
    if (method === "PUT") return saveTarget(request, env, target[1]);
    if (method === "DELETE") return removeTarget(request, env, target[1]);
    return methodNotAllowed("PUT, DELETE");
  }
  return null;
}

function nextDueAt(
  schedule: { last_success_at: number | null; next_attempt_at: number | null; auto_stopped_at: number | null },
  intervalHours: number,
): number | null {
  if (schedule.auto_stopped_at !== null) return null;
  const intervalDue = schedule.last_success_at === null ? null : schedule.last_success_at + cronIntervalMs(intervalHours);
  if (schedule.next_attempt_at === null) return intervalDue;
  return intervalDue === null ? schedule.next_attempt_at : Math.max(intervalDue, schedule.next_attempt_at);
}

function fail(error: unknown): Response {
  if (error instanceof BackupError) return json({ ok: false, error: error.message }, error.status);
  return json({ ok: false, error: "同步与备份暂时不可用，请确认已经应用数据库迁移" }, 503);
}
async function readState(env: Env): Promise<Response> {
  try {
    const [targets, schedule, intervalHours] = await Promise.all([
      readPublicTargets(env.DB),
      readBackupSchedule(env.DB),
      getEffectiveCronTaskHours(env.DB, "backup"),
    ]);
    const gate = await backupDue(env.DB, schedule, Date.now());
    return json({
      ok: true,
      backup: {
        targets,
        schedule,
        interval_hours: intervalHours,
        next_due_at: nextDueAt(schedule, intervalHours),
        due: gate.due,
      },
    });
  } catch {
    return json({ ok: false, error: "暂时无法读取同步与备份状态" }, 503);
  }
}

async function updateSettings(request: Request, env: Env): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  try {
    const saved = await writeBackupSchedule(env.DB, body);
    const actor = await panelActor(request, env);
    const changes: string[] = [];
    if (Object.prototype.hasOwnProperty.call(body, "auto_enabled")) {
      changes.push(saved.auto_enabled ? "开启自动备份" : "关闭自动备份");
    }
    if (Object.prototype.hasOwnProperty.call(body, "target")) {
      changes.push(saved.target ? `备份目标改为${targetLabel(saved.target)}` : "清空备份目标");
    }
    if (changes.length > 0) {
      await logOp(env.DB, {
        actor,
        module: "设置",
        action: "修改",
        targetId: "backup",
        targetName: "同步与备份",
        text: changes.join("，"),
      });
    }
    const intervalHours = await getEffectiveCronTaskHours(env.DB, "backup");
    return json({
      ok: true,
      schedule: saved,
      interval_hours: intervalHours,
      next_due_at: nextDueAt(saved, intervalHours),
    });
  } catch (error) {
    return fail(error);
  }
}

function readTarget(value: unknown): TargetId {
  if (!isTargetId(value)) throw new BackupError("备份目标不正确", 400);
  return value;
}

async function testTarget(request: Request, env: Env): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  try {
    const target = readTarget(body["target"]);
    const result =
      target === "github"
        ? await testGithubTarget(env, body, Date.now())
        : await testWebdavTarget(env, body, Date.now());
    return json({ ok: true, target, result });
  } catch (error) {
    return fail(error);
  }
}

async function saveTarget(request: Request, env: Env, id: string): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  if (!isTargetId(id)) return json({ ok: false, error: "备份目标不正确" }, 400);
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  const now = Date.now();
  try {
    if (id === "github") {
      const row = await saveGithubTarget(env, body, now);
      await logOp(env.DB, {
        actor: await panelActor(request, env),
        module: "设置",
        action: "修改",
        targetId: "backup",
        targetName: "同步与备份",
        text: `保存 GitHub 备份目标 ${row.owner}/${row.repo}（${row.branch}）`,
      });
      const targets = await readPublicTargets(env.DB);
      return json({ ok: true, target: targets.github });
    }
    const row = await saveWebdavTarget(env, body, now);
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "设置",
      action: "修改",
      targetId: "backup",
      targetName: "同步与备份",
      text: `保存 WebDAV 备份目标 ${row.base_url}（${row.remote_dir || "/"}）`,
    });
    const targets = await readPublicTargets(env.DB);
    return json({ ok: true, target: targets.webdav });
  } catch (error) {
    return fail(error);
  }
}

async function revealTarget(request: Request, env: Env, id: string): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  if (!isTargetId(id)) return json({ ok: false, error: "备份目标不存在" }, 404);
  try {
    const user = await requireAdminUser(request, env);
    if (user instanceof Response) return user;
    const parsed = await readJsonBody(request, 4096);
    if (!parsed.ok) return parsed.response;
    const password = parsed.value.current_password;
    if (typeof password !== "string" || !password) return json({ ok: false, error: "请输入当前密码" }, 400);
    const check = await checkCurrentPassword(env, user.id, password);
    if (check.status !== "ok") return passwordCheckResponse(check.status);
    const value = await revealTargetSecret(env, id);
    await auditReveal(env.DB, {
      actor: await panelActor(request, env),
      module: "设置",
      action: "查看",
      targetId: "backup",
      targetName: "同步与备份",
      text: `查看了${targetLabel(id)}备份目标的凭据`,
    });
    return json({ ok: true, secret: value });
  } catch (error) {
    return fail(error);
  }
}

async function removeTarget(request: Request, env: Env, id: string): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  if (!isTargetId(id)) return json({ ok: false, error: "备份目标不正确" }, 400);
  try {
    await clearTarget(env.DB, id, Date.now());
    await logOp(env.DB, {
      actor: await panelActor(request, env),
      module: "设置",
      action: "删除",
      targetId: "backup",
      targetName: "同步与备份",
      text: `停用${targetLabel(id)}备份目标`,
    });
    const targets = await readPublicTargets(env.DB);
    return json({ ok: true, target: targets[id] });
  } catch (error) {
    return fail(error);
  }
}

async function startRun(request: Request, env: Env): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  const parsed = await readJsonBody(request, MAX_BODY_BYTES);
  if (!parsed.ok) return parsed.response;
  const body = parsed.value;
  const now = Date.now();
  try {
    if (body["dry_run"] === true) {
      const preview = await dryRunPackage(env.DB, now);
      return json({ ok: true, dry_run: true, preview });
    }
    const target = readTarget(body["target"]);
    const row = await getTargetRow(env.DB, target);
    if (!row || row.enabled !== 1) {
      throw new BackupError(`${targetLabel(target)}还没有保存为启用状态`, 400);
    }
    const result: BackupRunResult = await runBackup(
      env,
      target,
      "manual",
      await panelActor(request, env),
      now,
    );
    return json({ ok: true, target, result });
  } catch (error) {
    return fail(error);
  }
}


async function restore(request: Request, env: Env, path: string): Promise<Response> {
  const gate = await mutationGate(request);
  if (gate) return gate;
  if (request.headers.get("content-type") !== "application/zip") {
    return json({ ok: false, error: "请选择 ZIP 备份文件" }, 415);
  }
  try {
    const bytes = await readLimitedBytes(request, MAX_BACKUP_BYTES);
    if (!bytes) throw new BackupError("备份大小超限", 413);
    const files = readStoredZip(bytes);
    if (path.endsWith("/dry-run")) return json({ ok: true, preview: await dryRunRestore(env.DB, files, env) });
    const code = request.headers.get("x-backup-confirmation") ?? "";
    if (!/^[a-f0-9]{64}$/.test(code)) throw new BackupError("请先预览备份并确认", 409);
    const now = Date.now();
    if (path.endsWith("/snapshot")) {
      const snapshot = await snapshotBeforeRestore(env.DB, files, env, code, now);
      return new Response(zipStore(snapshot.files, new Date(now)), {
        headers: {
          "content-type": "application/zip",
          "content-disposition": `attachment; filename="openmos-before-restore-${now}.zip"`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        },
      });
    }
    const { result } = await applyRestore(env.DB, files, env, code, await panelActor(request, env), now);
    return json({ ok: true, result });
  } catch (error) {
    return fail(error);
  }
}
