// 旧镜像订阅迁移（方案 §13 第 3 步）：把 calendars 表里 kind='mirror' 的
// 订阅映射为 agenda 账户与集合。幂等：已迁移过的（agenda_meta 有标记）直接
// 跳过；迁移只读旧表，不写 calendars/events 一行，旧镜像同步继续独立运行，
// 直到 P0-B/C 切换页面时下线。
//
// 标记的作用：管理员将来删除聚合账户后，下一轮 cron 不会把旧镜像复活。
// 数据不搬运：第一次聚合同步会从源地址拉全量并幂等 upsert，避免重复导入。

import type { D1Database, Env } from "../env";
import { prepare } from "../registry";
import { newIdHex as newId, rowsOf } from "../util";
import { sealCredential } from "./credentials";
import { isAggregateFeedUrl } from "./accounts";

export interface MigrationReport {
  migrated: number;
  skipped: number;
  // VAULT_KEY 未配置等无法密封凭据的条目：不写标记，留待密钥配置后迁移。
  pending: number;
}

interface LegacyCalendarRow {
  id: string;
  name: string;
  color: string;
  kind: string;
  source_url: string | null;
  timezone: string;
}

function metaKey(calendarId: string): string {
  return "legacy_mirror:" + calendarId;
}

async function metaExists(db: D1Database, key: string): Promise<boolean> {
  const row = await prepare(db, "SELECT key FROM agenda_meta WHERE key = ?", [key]).first<{ key: string }>();
  return row != null;
}

export async function migrateLegacyAgenda(env: Env, now: number): Promise<MigrationReport> {
  const db = env.DB;
  const report: MigrationReport = { migrated: 0, skipped: 0, pending: 0 };

  let mirrors: LegacyCalendarRow[] = [];
  try {
    mirrors = rowsOf(
      await prepare(
        db,
        "SELECT id, name, color, kind, source_url, timezone FROM calendars WHERE kind = 'mirror' AND source_url IS NOT NULL",
      ).all<LegacyCalendarRow>(),
    );
  } catch {
    // 0006 迁移未执行的部署没有 calendars 表：没有可迁移的旧订阅。
    return report;
  }
  if (!mirrors.length) return report;

  for (const cal of mirrors) {
    const key = metaKey(cal.id);
    if (await metaExists(db, key)) {
      report.skipped += 1;
      continue;
    }
    if (!cal.source_url) {
      report.skipped += 1;
      continue;
    }
    // 防循环（P1）：旧镜像若指向 OpenMos 自己的聚合订阅输出，跳过不迁移，
    // 写上标记避免每轮重复判定。
    if (isAggregateFeedUrl(cal.source_url)) {
      await prepare(db, "INSERT INTO agenda_meta (key, value_json, updated_at) VALUES (?, '\"skipped_loop\"', ?) ON CONFLICT(key) DO NOTHING", [key, now]).run();
      report.skipped += 1;
      continue;
    }
    // 凭据只存密文：VAULT_KEY 不可用时不迁移也不写标记，密钥配好后下一轮补。
    const sealed = await sealCredential(env, cal.source_url);
    if (sealed == null) {
      report.pending += 1;
      continue;
    }

    const remoteAccountId = "legacy-mirror:" + cal.id;
    const accountId = newId("agac_");
    await prepare(
      db,
      `INSERT INTO agenda_accounts (id, provider, label, remote_account_id, credential_ref, enabled, auth_status, created_at, updated_at)
       VALUES (?, 'ics', ?, ?, ?, 1, 'pending', ?, ?)
       ON CONFLICT(provider, remote_account_id) DO NOTHING`,
      [accountId, cal.name, remoteAccountId, sealed, now, now],
    ).run();
    const account = await prepare(
      db,
      "SELECT id FROM agenda_accounts WHERE provider = 'ics' AND remote_account_id = ?",
      [remoteAccountId],
    ).first<{ id: string }>();
    if (!account) continue; // 理论不可达：唯一键冲突也能查回

    const collectionId = newId("agcl_");
    await prepare(
      db,
      `INSERT INTO agenda_collections (id, account_id, remote_id, kind, name, color, timezone, enabled, visible, reminder_enabled, created_at, updated_at)
       VALUES (?, ?, ?, 'calendar', ?, ?, ?, 1, 1, 1, ?, ?)
       ON CONFLICT(account_id, kind, remote_id) DO NOTHING`,
      [collectionId, account.id, "legacy:" + cal.id, cal.name, cal.color, cal.timezone, now, now],
    ).run();
    const collection = await prepare(
      db,
      "SELECT id FROM agenda_collections WHERE account_id = ? AND kind = 'calendar' AND remote_id = ?",
      [account.id, "legacy:" + cal.id],
    ).first<{ id: string }>();
    if (!collection) continue;

    // 建同步状态行并让它立即到期：下一轮聚合同步拉全量。幂等重复执行
    // 只会落一次唯一键，不会重复导入。
    await prepare(
      db,
      "INSERT INTO agenda_sync_state (collection_id, next_sync_at) VALUES (?, ?) ON CONFLICT(collection_id) DO NOTHING",
      [collection.id, now],
    ).run();

    await prepare(
      db,
      "INSERT INTO agenda_meta (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING",
      [key, JSON.stringify({ calendar_id: cal.id, account_id: account.id, collection_id: collection.id }), now],
    ).run();
    report.migrated += 1;
  }
  return report;
}
