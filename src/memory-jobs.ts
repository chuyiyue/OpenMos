// 记忆后台任务：挂在现有 hourly cron 的 scheduled() 门控里（跟随功能设置
// 里的频率，不新增触发器）。两件事：
//   1. 补全 ai_state=pending 的记忆（拆分/打标）。
//   2. 向量回填（每批 ≤50）。
// 任何一步失败都吞掉，下一轮继续；已完成的部分保留。

import type { Env } from "./env";
import { processPendingMemories } from "./memory-ai";
import type { PendingProcessResult, PendingSplitFn } from "./memory-ai";
import { backfillMemoryVectors } from "./memory-vector";
import type { BackfillResult } from "./memory-vector";

export const PENDING_AI_BATCH = 5; // 每轮最多补 5 条 pending（拆分/打标各约 30 秒）

export interface MaintenanceResult {
  pending: PendingProcessResult;
  backfill: BackfillResult;
}

// cron 入口。传入 ctx 只用于可选的 waitUntil 扩展，本身不依赖它。
export async function runMemoryMaintenance(
  env: Env,
  now: number,
  deps: {
    split?: PendingSplitFn;
  } = {},
): Promise<MaintenanceResult> {
  let pending: PendingProcessResult = { scanned: 0, split: 0, tagged: 0, failed: 0 };
  let backfill: BackfillResult = { removed: 0, embedded: 0, pending: 0 };
  try {
    pending = await processPendingMemories(env, now, PENDING_AI_BATCH, deps.split);
  } catch {
    // 下轮重试
  }
  try {
    backfill = await backfillMemoryVectors(env, now);
  } catch {
    // 下轮重试
  }
  return { pending, backfill };
}
