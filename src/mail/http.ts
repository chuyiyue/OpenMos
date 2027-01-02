import type { Env } from "../env";
import type { ActiveUser } from "../session";
import { json, mutationGate, readJsonBody } from "../http";
import { authorizeMail } from "../agenda/agenda-http";
import { rows } from "../cloudmail/service";
import { hasMailReadScope, readAccountTokenScope } from "../agenda/oauth";
import { readMessage, WINDOW, type Source } from "./providers";
import { sync, failure } from "./sync";

const JOIN = ` FROM mail_account a JOIN mail_source s ON s.id=a.source_id
 LEFT JOIN cloudmail_connections c ON s.connection_id=c.id
 LEFT JOIN agenda_accounts oa ON s.oauth_id=oa.id`;
const VISIBLE = `a.enabled=1 AND ((s.kind='outlook' AND oa.enabled=1) OR (c.enabled=1 AND
 (json_array_length(c.excluded_accounts)=0 OR (a.account_id NOT GLOB '*[^0-9]*' AND CAST(a.account_id AS INTEGER)>0 AND
 NOT EXISTS(SELECT 1 FROM json_each(c.excluded_accounts) WHERE value=CAST(a.account_id AS INTEGER))))))`;
const MESSAGES=JOIN+" JOIN mail_message m ON m.source_id=a.source_id AND m.account_id=a.account_id WHERE "+VISIBLE+
  " AND m.deleted_at IS NULL AND m.received>=?";
export const SEARCH="(m.subject LIKE ? OR m.sender LIKE ? OR m.sender_address LIKE ? OR m.snippet LIKE ?)";

export async function mailHttp(request:Request,env:Env,admin:ActiveUser,path:string) {
  const db=env.DB,now=Date.now(),q=new URL(request.url).searchParams;
  if (request.method==="POST") {
    const gate=await mutationGate(request);
    if (gate) return gate;
    const body=await readJsonBody(request,2048);
    if (!body.ok) return body.response;
    const id=String(body.value.source||"");
    if (path==="/api/mail/authorize") return authorizeMail(request,env,admin,id)
      .catch(()=>json({ok:false,error:"请在数据源设置中检查 Microsoft 应用登记与密钥"},400));
    if (path==="/api/mail/sync") return json({ok:true,limited:await sync(env,id,body.value.manual===true)});
  }
  if (request.method==="GET" && ["/api/mail","/api/mail/sources"].includes(path)) {
    await db.prepare(`INSERT OR IGNORE INTO mail_source(id,kind,label,connection_id,created_at,updated_at)
      SELECT 'cm_'||id,'cloudmail',name,id,?,? FROM cloudmail_connections WHERE enabled=1
      AND NOT EXISTS(SELECT 1 FROM mail_source WHERE connection_id=cloudmail_connections.id)`).bind(now,now).run();
    const msAccounts = await rows<{ id: string; label: string; remote_account_id: string; auth_status: string; enabled: number }>(
      db,
      "SELECT id,label,remote_account_id,auth_status,enabled FROM agenda_accounts WHERE provider='microsoft' AND enabled=1 ORDER BY created_at",
    );
    const msScopeMissing = new Set<string>();
    const msPending = new Set<string>();
    const msReauth = new Set<string>();
    for (const acc of msAccounts) {
      if (acc.auth_status === "pending") {
        msPending.add(acc.id);
        continue;
      }
      const scope = await readAccountTokenScope(db, env, acc.id).catch(() => null);
      if (!hasMailReadScope(scope)) {
        msScopeMissing.add(acc.id);
        await db.prepare(`UPDATE mail_source SET status='reauth',updated_at=? WHERE oauth_id=? AND status NOT IN ('reauth','unauthorized')`).bind(now, acc.id).run();
        continue;
      }
      if (acc.auth_status !== "ok") {
        msReauth.add(acc.id);
        await db.prepare(`UPDATE mail_source SET status='reauth',updated_at=? WHERE oauth_id=? AND status NOT IN ('reauth','unauthorized')`).bind(now, acc.id).run();
        continue;
      }
      const fallbackAddress = acc.remote_account_id.includes("@") ? acc.remote_account_id : acc.label;
      await db.prepare(`INSERT OR IGNORE INTO mail_source(id,kind,label,oauth_id,status,created_at,updated_at)
        VALUES(?,'outlook',?,?,'ready',?,?)`).bind(acc.id, acc.label, acc.id, now, now).run();
      await db.prepare(`INSERT OR IGNORE INTO mail_account(source_id,account_id,address,display_name)
        SELECT id,?,?,? FROM mail_source WHERE oauth_id=?`).bind(acc.remote_account_id, fallbackAddress, acc.label, acc.id).run();
    }
    const rawSources = await rows<{ id:string; kind:string; label:string; oauth_id:string|null; last_sync:number|null; cooldown:number; failures:number; status:string }>(db,`SELECT s.id,s.kind,coalesce(c.name,oa.label,s.label) label,s.oauth_id,s.last_sync,s.cooldown,s.failures,
      CASE WHEN s.kind='outlook' AND s.status='pending' THEN 'unauthorized' ELSE s.status END status
      FROM mail_source s LEFT JOIN cloudmail_connections c ON c.id=s.connection_id
      LEFT JOIN agenda_accounts oa ON oa.id=s.oauth_id
      WHERE (s.kind='outlook' AND oa.enabled=1) OR c.enabled=1 ORDER BY label`);
    const seenOauth = new Set<string>();
    const sources: Array<Record<string, unknown>> = rawSources.map((s) => {
      if (s.oauth_id) seenOauth.add(s.oauth_id);
      const missing = !!(s.oauth_id && msScopeMissing.has(s.oauth_id));
      const broken = !!(s.oauth_id && msReauth.has(s.oauth_id));
      return {
        ...s,
        status: missing || broken ? "reauth" : s.oauth_id && msPending.has(s.oauth_id) ? "unauthorized" : s.status,
        mail_scope_missing: missing,
      };
    });
    for (const acc of msAccounts) {
      if (seenOauth.has(acc.id)) continue;
      const missing = msScopeMissing.has(acc.id);
      const broken = msReauth.has(acc.id);
      sources.push({
        id: acc.id,
        kind: "outlook",
        label: acc.label,
        oauth_id: acc.id,
        last_sync: null,
        cooldown: 0,
        failures: 0,
        status: missing || broken ? "reauth" : "unauthorized",
        mail_scope_missing: missing,
      });
    }
    const accounts=await rows(db,"SELECT a.source_id,a.account_id,a.address"+JOIN+" WHERE "+VISIBLE+" ORDER BY a.address");
    if (path.endsWith("sources")) return json({ok:true,sources,accounts});
    const args:(number|string)[]=[now-WINDOW];
    let where="";
    for (const [param,column] of [["source","s.id"],["account","a.account_id"]]) {
      if (q.get(param)) {where+=" AND "+column+"=?";args.push(q.get(param)!);}
    }
    if (q.has("unread")) where+=" AND m.is_read=0";
    if (q.has("attachments")) where+=" AND m.attachments>0";
    if (q.get("q")) {
      where+=" AND "+SEARCH;
      args.push(...Array(4).fill("%"+q.get("q")!.slice(0,128)+"%"));
    }
    const offset=Math.max(0,Number(q.get("offset"))|0);
    const messages=await rows(db,`SELECT m.id,m.source_id,m.sender,m.sender_address,m.subject,m.snippet,
      m.recipients,m.received,m.is_read,m.attachments,a.address`+MESSAGES+where+
      " ORDER BY m.received DESC,m.id DESC LIMIT 31 OFFSET ?",...args,offset);
    return json({ok:true,sources,accounts,messages:messages.slice(0,30),more:messages.length>30});
  }
  const route=/^\/api\/mail\/(\d+)(?:\/attachments\/(\d+))?$/.exec(path);
  if (request.method==="GET" && route) {
    const m=await db.prepare("SELECT s.*,m.remote_id,m.account_id,a.address"+MESSAGES+" AND m.id=?")
      .bind(now-WINDOW,route[1]).first<Source & {remote_id:string;account_id:string;address:string;cooldown:number}>();
    if (!m) return json({ok:false,error:"邮件不存在"},404);
    if (m.cooldown>now || m.status==="reauth") return json({ok:false,error:"来源暂不可用"},409);
    try {
      const result=await readMessage(env,m,m,route[2]?Number(route[2]):null);
      if (result instanceof Response) return result;
      await db.prepare("UPDATE mail_message SET attachments=? WHERE id=? AND deleted_at IS NULL AND (attachments IS NULL OR attachments!=?)")
        .bind(result.attachments.length,route[1],result.attachments.length).run();
      return json({ok:true,...result});
    } catch (e) {
      const {status,until}=failure(e,1,now);
      if (status==="cooldown" || (!m.connection_id && status==="reauth")) await db.prepare(`UPDATE mail_source SET status=?,cooldown=?,
        lease_token=lease_token+1,lease_until=0 WHERE id=? AND lease_token=?`).bind(status,until,m.id,m.lease_token).run();
      return json({ok:false,error:"读取失败，请检查来源状态或文件大小"},502);
    }
  }
  return json({ok:false,error:"未找到"},404);
}
