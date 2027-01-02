import type { Env } from "../env";
import { currentAccessToken, hasMailReadScope, readAccountTokenScope } from "../agenda/oauth";
import { agendaFetchSafe, readBoundedText } from "../agenda/http";
import { inboxRead, type Connection } from "../cloudmail/service";
import { CloudMailError, cloudMailBase, retryAtOf } from "../cloudmail/transport";

export const WINDOW = 90 * 86400000;
export const MAX_MESSAGES = 40;
export const GRAPH = "https://graph.microsoft.com/v1.0/me/";
export const DELTA = GRAPH + "mailFolders/inbox/messages/delta";
export interface Source {
  id:string; connection_id:string|null; oauth_id?:string|null; cursor:string|null; generation:number;
  lease_token:number; failures:number; status:string;
}
export interface Cursor {
  link?:string; snapshot?:boolean; before?:number; since?:number; newest?:number;
  sweep?:boolean; version?:number; checked?:number;
}
type Native = Record<string,any>;
const str = (v:unknown,n=320) => String(v ?? "").slice(0,n);
function timestamp(v:unknown) {
  if (typeof v === "number") return v < 1e12 ? v*1000 : v;
  const raw = str(v);
  return Date.parse(/^\d{4}-\d\d-\d\d /.test(raw) ? raw.replace(" ","T")+"Z" : raw);
}
export function normalize(m:Native, graph:boolean, account:string, address:string) {
  const received = timestamp(graph ? m.receivedDateTime : m.createTime ?? m.receiveTime);
  const from = m.from?.emailAddress || m.sender?.emailAddress;
  const id = graph ? m.id : m.emailId ?? m.id;
  if (!id || !Number.isFinite(received)) throw Error("invalid metadata");
  return {
    account_id: account, remote_id:String(id), message_id:str(m.internetMessageId ?? m.messageId),
    thread_key:str(m.conversationId ?? m.threadId), sender:str(graph ? from?.name : m.name),
    sender_address:str(graph ? from?.address : m.sendEmail ?? m.senderEmail),
    recipients:str(graph ? m.toRecipients?.map((t:Native)=>t.emailAddress?.address).join(", ") : m.toEmail || address),
    subject:str(m.subject,512), snippet:str(graph ? m.bodyPreview : m.summary ?? m.preview,256),
    received, modified:timestamp(m.lastModifiedDateTime ?? m.updateTime) || received,
    is_read:Number(graph ? m.isRead === true : Number(m.unread)===1),
    attachments:graph ? (m.attachments?.length || (m.hasAttachments ? 1 : 0)) : m.attList?.length ?? m.attCount ?? (m.hasAttachments ? 1 : null),
  };
}
export async function connection(env:Env,id:string) {
  const c = await env.DB.prepare("SELECT * FROM cloudmail_connections WHERE id=? AND enabled=1").bind(id).first<Connection>();
  if (!c) throw Error("disabled");
  return c;
}
async function upstream(url:string, origin:string, token?:string) {
  const {response} = await agendaFetchSafe(url,{
    headers:token ? {Authorization:"Bearer "+token,Prefer:"odata.maxpagesize=40"} : {},
    signal:AbortSignal.timeout(20000)
  },{retry:false,returnHttpErrors:true,validateTarget(target){
    if (target.origin!==origin) throw Error("origin");
  }});
  if (response.ok) return response;
  await response.body?.cancel();
  if (response.status===429) throw new CloudMailError("upstream_rate",retryAtOf(response));
  if ([401,403].includes(response.status)) throw new CloudMailError("unauthorized");
  if (response.status===410 || response.status===400) throw Error("reset");
  throw Error("upstream");
}
async function graphRequest(env:Env,oauthId:string,url:string) {
  if (!url.startsWith(GRAPH)) throw Error("target");
  const scope = await readAccountTokenScope(env.DB,env,oauthId);
  if (!hasMailReadScope(scope)) throw new CloudMailError("unauthorized");
  const token = await currentAccessToken(env.DB,env,oauthId,fetch,Date.now());
  if (!token) throw new CloudMailError("unauthorized");
  return upstream(url,"https://graph.microsoft.com",token);
}
async function graphJson(env:Env,oauthId:string,url:string) {
  return JSON.parse(await readBoundedText(await graphRequest(env,oauthId,url)));
}
export type Page = { items:ReturnType<typeof normalize>[]; removed:string[]; hidden?:string[]; cursor:Cursor; complete:boolean; full:boolean };
export async function graphPage(env:Env,s:Source,c:Cursor,now:number):Promise<Page> {
  const oauthId = s.oauth_id || s.id;
  const account = await env.DB.prepare("SELECT account_id,address FROM mail_account WHERE source_id=?").bind(s.id)
    .first<{account_id:string,address:string}>();
  if (!account) throw new CloudMailError("unauthorized");
  const url = c.link || DELTA+"?"+new URLSearchParams({
    $select:"id,internetMessageId,conversationId,from,toRecipients,subject,bodyPreview,receivedDateTime,lastModifiedDateTime,isRead,hasAttachments",
    $expand:"attachments($select=id)",$top:String(MAX_MESSAGES),
    $filter:"receivedDateTime ge "+new Date(now-WINDOW).toISOString(),$orderby:"receivedDateTime desc"
  });
  const result = await graphJson(env,oauthId,url);
  const next = result["@odata.nextLink"];
  const link = next || result["@odata.deltaLink"];
  if (!Array.isArray(result.value) || !link?.startsWith(GRAPH) || link===c.link && !!next) throw Error("invalid page");
  if (result.value.length>MAX_MESSAGES) throw Error("limit");
  const full = !c.link || !!c.snapshot;
  const page:Page = {items:[],removed:[],complete:!next,full,cursor:{link,snapshot:full && !!next}};
  for (const m of result.value) {
    if (m["@removed"]) page.removed.push(m.id);
    else page.items.push(normalize(m,true,account.account_id,account.address));
  }
  return page;
}

export async function cloudPage(env:Env,s:Source,c:Cursor,now:number):Promise<Page> {
  const conn = await connection(env,s.connection_id!);
  const excluded:number[] = JSON.parse(conn.excluded_accounts || "[]");
  if (c.version !== conn.version) c = {};
  const full = !!c.snapshot || !c.since || (!c.before && now-(c.checked||0)>=86400000);
  const raw = await inboxRead(env,conn,"list_all_email",{type:"receive",size:MAX_MESSAGES,timeSort:0,full:0,
    ...(c.before ? {emailId:c.before} : {})}) as Native;
  if (!Array.isArray(raw?.list)) throw Error("invalid page");
  if (raw.list.length>MAX_MESSAGES) throw Error("limit");
  const map = new Map<string,number>();
  if (excluded.length && raw.list.some((m:Native)=>!m.accountId)) {
    let lastSort:number|undefined;
    for (let i=0;i<4;i++) {
      const accounts = await inboxRead(env,conn,"list_accounts",{size:30,...(lastSort==null?{}:{lastSort})}) as Native[];
      for (const a of accounts) map.set(str(a.email).toLowerCase(),a.accountId ?? a.id);
      if (accounts.length<30 || accounts.at(-1)?.sort==null) break;
      lastSort=accounts.at(-1)?.sort;
    }
  }
  const page:Page = {items:[],removed:[],complete:raw.list.length<MAX_MESSAGES,full,cursor:{}};
  let newest=c.newest||c.since||0, before=c.before;
  for (const m of raw.list) {
    const id=Number(m.emailId ?? m.id);
    if (!Number.isSafeInteger(id) || id<1 || (before && id>=before)) throw Error("order");
    before=id;
    const address=str(m.accountEmail || m.toEmail || m.receiveEmail || m.userEmail).toLowerCase();
    const account=Number(m.accountId || map.get(address)) || 0;
    const item=normalize(m,false,String(account || address),address);
    newest=Math.max(newest,item.received);
    if (item.received<now-WINDOW || (!full && item.received<(c.since||0))) {page.complete=true;break;}
    if (Number(m.isDel)>0) page.removed.push(String(id));
    else if (address && (!excluded.length || (account && !excluded.includes(account)))) {
      item.recipients=address;
      page.items.push(item);
    } else (page.hidden ||= []).push(String(id));
  }
  page.cursor=page.complete ? {since:newest||now,checked:full?now:c.checked,version:conn.version}
    : {...c,before,newest,snapshot:full,version:conn.version};
  return page;
}

export async function readMessage(env:Env,s:Source,m:{remote_id:string;account_id:string;address:string},index:number|null) {
  let html="",text="", files:Native[]=[];
  let download:()=>Promise<Response>;
  if (s.connection_id) {
    const conn=await connection(env,s.connection_id);
    const data=await inboxRead(env,conn,"list_all_email",{full:1},
      {emailId:Number(m.remote_id),toEmail:m.address,type:0}) as Native;
    const detail=data.list[0];
    if (!detail) throw Error("missing");
    if (detail.accountId && (JSON.parse(conn.excluded_accounts||"[]").includes(Number(detail.accountId)) ||
        (/^\d+$/.test(m.account_id) && String(detail.accountId)!==m.account_id))) throw Error("excluded");
    html=typeof detail.html==="string" ? detail.html : detail.content || "";
    text=detail.text || "";
    if (!html && !text && !detail.attList) throw Error("missing");
    files=detail.attList || [];
    download=()=>{
      const key=files[index!].key;
      const name=typeof key==="string" ? key.slice("attachments/".length) : "";
      if (typeof key!=="string" || !/^attachments\/[a-zA-Z0-9_.-]+$/.test(key) || name==="." || name==="..") throw Error("key");
      const origin=new URL(cloudMailBase(conn.base)).origin;
      return upstream(origin+"/"+key,origin);
    };
  } else {
    const oauthId = s.oauth_id || s.id;
    const url=GRAPH+"messages/"+encodeURIComponent(m.remote_id);
    const detail=await graphJson(env,oauthId,url+"?$select=body&$expand=attachments($select=id,name,size,contentType)");
    if (detail.body.contentType.toLowerCase()==="html") html=detail.body.content;
    else text=detail.body.content;
    files=detail.attachments || [];
    download=()=>graphRequest(env,oauthId,url+"/attachments/"+encodeURIComponent(files[index!].id)+"/$value");
  }
  const attachments=files.map(f=>({name:str(f.filename||f.name||"附件"),size:Number(f.size)||0,type:str(f.mimeType||f.contentType)}));
  if (index===null) return {html,text,attachments};
  const file=attachments[index], max=25*1024*1024;
  if (!file || file.size>max) throw Error("size");
  const response=await download();
  if (!response.body || Number(response.headers.get("content-length"))>max) {
    await response.body?.cancel(); throw Error("size");
  }
  let bytes=0;
  const stream=response.body.pipeThrough(new TransformStream<Uint8Array,Uint8Array>({
    transform(chunk,ctrl) {
      if ((bytes+=chunk.byteLength)>max) throw Error("size");
      ctrl.enqueue(chunk);
    }
  }));
  return new Response(stream,{headers:{
    "Content-Disposition":"attachment; filename*=UTF-8''"+encodeURIComponent(file.name.replace(/[\\/\r\n]/g,"_")).replace(/'/g,"%27"),
    "Content-Type":"application/octet-stream","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"
  }});
}
