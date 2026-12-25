#!/usr/bin/env node
// 定时任务逐项间隔到期逻辑向量：全局默认/总开关、跟随、单项关闭、
// 单项间隔、首次回退全局时间戳、打戳后未到期不再跑。
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  try { return await next(specifier, context); } catch (error) {
    if (specifier.startsWith(".") || specifier.startsWith("/")) {
      for (const suffix of [".ts", "/index.ts"]) {
        try { return await next(specifier + suffix, context); } catch {}
      }
    }
    throw error;
  }
}`));
const settings = await import("../src/settings.ts");
let pass = 0, fail = 0;
function eq(label, actual, expected) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { pass++; console.log("ok   " + label); }
  else { fail++; console.error("FAIL " + label + " got " + actual + " expected " + expected); }
}
function fakeDb(meta) {
  return { prepare() { return { bind(key, value) { return {
    async first() { return key in meta ? { value: meta[key] } : null; },
    async run() { meta[key] = value; return {}; },
  }; } }; } };
}
const H = 3600_000, now = 1_800_000_000_000;
// 全局关闭 = 总开关全停，哪怕单项设了间隔
eq("全局关闭全停", await settings.cronTaskDue(fakeDb({ cron_interval_hours: "0", cron_task_agenda_hours: "1" }), "agenda", now), false);
// 跟随全局：上次全局运行 7 小时前、全局 6 小时 -> 到期
eq("跟随全局到期", await settings.cronTaskDue(fakeDb({ cron_interval_hours: "6", cron_last_run_at: String(now - 7 * H) }), "agenda", now), true);
// 跟随全局未到期
eq("跟随全局未到期", await settings.cronTaskDue(fakeDb({ cron_interval_hours: "6", cron_last_run_at: String(now - 2 * H) }), "agenda", now), false);
// 单项关闭
eq("单项关闭不跑", await settings.cronTaskDue(fakeDb({ cron_interval_hours: "6", cron_task_memory_hours: "0" }), "memory", now), false);
// 单项 1 小时、自己上次 2 小时前 -> 到期（不受全局 6 小时影响）
eq("单项短间隔到期", await settings.cronTaskDue(fakeDb({ cron_interval_hours: "6", cron_task_agenda_hours: "1", cron_task_agenda_last_run_at: String(now - 2 * H) }), "agenda", now), true);
// 单项 24 小时、自己上次 2 小时前 -> 未到期
eq("单项长间隔未到期", await settings.cronTaskDue(fakeDb({ cron_interval_hours: "6", cron_task_backup_hours: "24", cron_task_backup_last_run_at: String(now - 2 * H) }), "backup", now), false);
// 全新部署无任何时间戳 -> 到期
eq("首次到期", await settings.cronTaskDue(fakeDb({}), "snapshots", now), true);
// 打戳后立即再查 -> 未到期
{
  const meta = { cron_interval_hours: "6" };
  const db = fakeDb(meta);
  await settings.recordCronTaskRun(db, "mirrors", now);
  eq("打戳后未到期", await settings.cronTaskDue(db, "mirrors", now + H), false);
  eq("打戳 6 小时后再到期", await settings.cronTaskDue(db, "mirrors", now + 6 * H), true);
}
// 有效间隔：备份跟随/单项/总开关
eq("备份有效间隔跟随", await settings.getEffectiveCronTaskHours(fakeDb({ cron_interval_hours: "12" }), "backup"), 12);
eq("备份有效间隔单项", await settings.getEffectiveCronTaskHours(fakeDb({ cron_interval_hours: "12", cron_task_backup_hours: "24" }), "backup"), 24);
eq("备份有效间隔总开关", await settings.getEffectiveCronTaskHours(fakeDb({ cron_interval_hours: "0", cron_task_backup_hours: "24" }), "backup"), 0);
// 用量账号默认与设置
eq("用量账号默认", await settings.getTokensCiUser(fakeDb({})), "chuyiyue");
eq("用量账号设置", await settings.getTokensCiUser(fakeDb({ tokens_ci_user: "someone" })), "someone");
eq("用量账号非法回退", await settings.getTokensCiUser(fakeDb({ tokens_ci_user: "../x" })), "chuyiyue");
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
