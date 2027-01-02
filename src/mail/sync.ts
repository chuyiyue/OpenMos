import type { Env } from "../env";
import { rows } from "../cloudmail/service";
import { CloudMailError } from "../cloudmail/transport";
import { cloudPage, graphPage, MAX_MESSAGES, WINDOW, type Page, type Cursor, type Source } from "./providers";

export const MAIL_CRON = false;
export const WRITE_CAP = 2000, SOURCE_CAP = 3;
// Reserve 120 for lease, OAuth rotation, relay audit, cleanup and completion.
// Message + unique/time/source/subject/sender index changes + account.
export function estimate(count:number) { return 120+count*13; }
export const FENCE = "EXISTS(SELECT 1 FROM mail_source WHERE id=? AND lease_token=? AND generation=? AND lease_until>unixepoch()*1000)";
export function upsertSql(fields:string[]) {
  return `INSERT INTO mail_message(source_id,generation,${fields.join(",")})
    SELECT ?,?,${fields.map(()=>"?").join(",")} WHERE ${FENCE}
    ON CONFLICT(source_id,remote_id) DO UPDATE SET
    ${fields.map(k=>k==="attachments"?"attachments=coalesce(excluded.attachments,mail_message.attachments)":k+"=excluded."+k).join(",")},
    generation=excluded.generation,deleted_at=NULL
    WHERE excluded.generation>=mail_message.generation AND
    ((mail_message.deleted_at IS NULL AND excluded.modified>=mail_message.modified)
      OR (mail_message.deleted_at IS NOT NULL AND excluded.modified>max(mail_message.modified,mail_message.deleted_at)))`;
}
export function failure(e:unknown,n:number,now:number) {
  if (e instanceof CloudMailError) {
    if (e.state==="unauthorized") return {status:"reauth",until:0};
    if (e.state==="upstream_rate") return {status:"cooldown",until:Math.max(now+1000,e.retryAt||now+60000)};
  }
  if (e instanceof Error && e.message==="limit") return {status:"limit",until:now+60000};
  return {status:n>=5?"stopped":"error",until:now+Math.min(86400000,60000*2**Math.min(n,10))};
}
export function eligible(received:number,now:number) {return received>=now-WINDOW;}
export async function persist(env:Env,s:Source,page:Page,now:number,budget:number) {
  const count=page.items.length+page.removed.length+(page.hidden?.length||0);
  if (count>MAX_MESSAGES || estimate(count)>budget) throw Error("limit");
  const db=env.DB;
  const fence=[s.id,s.lease_token,s.generation];
  const old:Cursor=JSON.parse(s.cursor||"{}");
  const generation=s.generation+Number(page.full && !old.sweep && (!old.snapshot || old.version!==page.cursor.version));
  const batch=[];
  const accounts=new Set<string>();
  for (const item of page.items) {
    if (!eligible(item.received,now)) continue;
    if (s.connection_id && !accounts.has(item.account_id)) {
      accounts.add(item.account_id);
      batch.push(db.prepare(`INSERT INTO mail_account(source_id,account_id,address,display_name)
        SELECT ?,?,?,? WHERE ${FENCE} ON CONFLICT(source_id,account_id)
        DO UPDATE SET address=excluded.address,display_name=excluded.display_name`)
        .bind(s.id,item.account_id,item.recipients,item.recipients,...fence));
    }
    batch.push(db.prepare(upsertSql(Object.keys(item))).bind(s.id,generation,...Object.values(item),...fence));
  }
  // Exclusion is local policy, not evidence that the remote deleted this ID.
  for (const key of page.hidden||[]) batch.push(db.prepare(`UPDATE mail_message SET generation=?
    WHERE source_id=? AND remote_id=? AND deleted_at IS NULL AND ${FENCE}`).bind(generation,s.id,key,...fence));
  for (const key of page.removed) batch.push(db.prepare(`UPDATE mail_message SET deleted_at=?
    WHERE source_id=? AND remote_id=? AND deleted_at IS NULL AND ${FENCE}`).bind(now,s.id,key,...fence));
  // Sweep in bounded chunks only after the terminal snapshot page.
  if (page.full && page.complete) {
    const stale=await rows<{id:number}>(db,`SELECT id FROM mail_message WHERE source_id=? AND generation<?
      AND deleted_at IS NULL AND received>=? LIMIT 41`,s.id,generation,now-WINDOW);
    // The pre-batch read includes final-page rows. Recheck generation in the UPDATE.
    if (stale.length) batch.push(db.prepare(`UPDATE mail_message SET deleted_at=? WHERE id IN
      (SELECT id FROM mail_message WHERE source_id=? AND generation<? AND deleted_at IS NULL AND received>=? LIMIT 40)
      AND ${FENCE}`).bind(now,s.id,generation,now-WINDOW,...fence));
    page.cursor.sweep=stale.length>40;
  }
  const done=page.complete && !page.cursor.sweep;
  batch.push(db.prepare(`UPDATE mail_source SET generation=?,cursor=?,updated_at=?,lease_until=0,status=?,
    failures=0,cooldown=0,last_sync=CASE WHEN ? THEN ? ELSE last_sync END WHERE id=? AND ${FENCE}`)
    .bind(generation,JSON.stringify(page.cursor),now,done?"ok":"limit",Number(done),now,s.id,...fence));
  await db.batch(batch);
}

export async function sync(env:Env,id:string,manual:boolean) {
  const db=env.DB, now=Date.now();
  const sources=await rows<{id:string}>(db,`SELECT id FROM mail_source WHERE (?='' OR id=?)
    AND status NOT IN ('reauth','unauthorized') AND (status!='stopped' OR ?)
    AND lease_until<=? AND cooldown<=? AND (? OR coalesce(last_sync,0)<=?)
    AND (connection_id IS NULL OR EXISTS(SELECT 1 FROM cloudmail_connections WHERE id=connection_id AND enabled=1))
    AND (oauth_id IS NULL OR EXISTS(SELECT 1 FROM agenda_accounts WHERE id=oauth_id AND enabled=1))
    ORDER BY updated_at,id LIMIT ?`,id,id,+manual,now,now,+manual,now-60000,SOURCE_CAP+1);
  let budget=WRITE_CAP;
  for (const candidate of sources.slice(0,SOURCE_CAP)) {
    const s=await db.prepare(`UPDATE mail_source SET lease_token=lease_token+1,lease_until=?,updated_at=?
      WHERE id=? AND lease_until<=? AND cooldown<=? AND status NOT IN ('reauth','unauthorized')
      AND (? OR coalesce(last_sync,0)<=?) RETURNING *`)
      .bind(now+120000,now,candidate.id,now,now,+manual,now-60000).first<Source>();
    if (!s) continue;
    try {
      const cursor:Cursor=JSON.parse(s.cursor||"{}");
      const page:Page=cursor.sweep ? {items:[],removed:[],full:true,complete:true,cursor}
        : s.connection_id ? await cloudPage(env,s,cursor,now) : await graphPage(env,s,cursor,now);
      await persist(env,s,page,now,budget);
    } catch (e) {
      const reset=!s.connection_id && e instanceof Error && e.message==="reset" && !!s.cursor;
      const {status,until}=failure(s.connection_id && e instanceof CloudMailError && e.state==="unauthorized" ? Error("connection") : e,s.failures+1,Date.now());
      await db.prepare(`UPDATE mail_source SET status=?,failures=failures+1,lease_until=0,cooldown=?,
        cursor=CASE WHEN ? THEN NULL ELSE cursor END WHERE id=? AND ${FENCE}`)
        .bind(reset?"reset":status,reset?0:until,+reset,s.id,s.id,s.lease_token,s.generation).run();
    }
    budget-=estimate(MAX_MESSAGES);
  }
  return sources.length>SOURCE_CAP;
}
