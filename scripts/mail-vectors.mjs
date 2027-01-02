import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register("data:text/javascript," + encodeURIComponent(`
  export async function resolve(specifier, context, next) {
    if (specifier === "cloudflare:sockets") return {
      shortCircuit: true, url: "data:text/javascript,export function connect(){ throw Error('unexpected network') }"
    };
    // ssh-probe 用了 node strip 模式不支持的参数属性；本脚本不走 SSH 探活路径。
    if (specifier.endsWith("ssh-probe") || specifier.endsWith("ssh-probe.ts")) return {
      shortCircuit: true,
      url: "data:text/javascript,export class SshProbeError extends Error {} export async function sshProbe(){ throw new Error('ssh probe unavailable in vectors') }",
    };
    try { return await next(specifier, context); } catch (error) {
      if (specifier.startsWith(".") || specifier.startsWith("/")) {
        for (const suffix of [".ts", "/index.ts"]) {
          try { return await next(specifier + suffix, context); } catch {}
        }
      }
      throw error;
    }
  }`));

const {mailHttp}=await import("../src/mail/http.ts");
const {sync,persist,eligible,estimate,SOURCE_CAP,WRITE_CAP,failure}=await import("../src/mail/sync.ts");
const {normalize,WINDOW,MAX_MESSAGES,DELTA}=await import("../src/mail/providers.ts");
const {sealCredential}=await import("../src/agenda/credentials.ts");
const {handleAgendaRequest}=await import("../src/agenda/agenda-http.ts");
const {handleOAuthCallback}=await import("../src/agenda/oauth.ts");
const {handleCloudMailAdmin}=await import("../src/cloudmail/admin.ts");
const {cloudMailTools}=await import("../src/cloudmail/service.ts");
const {operationNames,permissionClassNames}=await import("../src/cloudmail/template.ts");
const {parsePermissions}=await import("../src/permissions.ts");
const worker=(await import("../src/index.ts")).default;
const sql=new DatabaseSync(":memory:");
for (const f of ["0079_agenda","0080_agenda_oauth","0084_cloudmail","0086_cloudmail_created_at","0109_cloudmail_excluded_accounts","0113_mail"])
  sql.exec(readFileSync(new URL("../migrations/"+f+".sql",import.meta.url),"utf8"));
sql.exec("CREATE TABLE agents(id TEXT PRIMARY KEY,name TEXT,status TEXT,permissions TEXT)");
const DB={
 prepare(query){
   const stmt=sql.prepare(query);
   let args=[];
   return {bind(...values){args=values;return this;},first(){return stmt.get(...args)||null;},
     all(){return stmt.all(...args);},run(){return {meta:stmt.run(...args)};}};
 },
 batch(batch){sql.exec("BEGIN");try{batch.forEach(s=>s.run());sql.exec("COMMIT");}catch(e){sql.exec("ROLLBACK");throw e;}}
};
const env={DB,VAULT_KEY:randomBytes(32).toString("base64url")};
const now=Date.now(),get=q=>sql.prepare(q).get();
const session_id=createHash("sha256").update("fixture").digest("hex");
const admin={session_id};
const url="https://panel.example.test";
async function read(path="") {
 const req=new Request(url+"/api/mail"+path);
 return mailHttp(req,env,admin,new URL(req.url).pathname);
}
const list=async(path="")=>(await (await read(path)).json());
sql.prepare("INSERT INTO cloudmail_connections(id,alias,name,base,email,credential_enc,accounts,enabled,edit_token) VALUES('a','test','测试','https://mail.example.test','user@example.test',?,'[]',1,'x')").run(await sealCredential(env,"fixture"));
const cloud={emailId:7,accountId:4,sendEmail:"from@example.test",name:"Sender",toEmail:"team@example.test",subject:"Subject",summary:"Preview",unread:0,createTime:now-10000};
const graph={id:"remote",receivedDateTime:new Date(now-3000).toISOString(),from:{emailAddress:{name:"User",address:"fixture@example.test"}},bodyPreview:"x".repeat(300),isRead:true,hasAttachments:true};
assert.equal(normalize(graph,true,"x","").snippet.length,256);
assert.equal(normalize(cloud,false,"x","").is_read,0);
let graphStatus=200,calls=0;
globalThis.fetch=async input=>{
 const u=new URL(input);
 if(u.origin==="https://graph.microsoft.com"){
   if(graphStatus!==200)return new Response("",{status:graphStatus,headers:{"retry-after":"120"}});
   return Response.json({value:[graph],"@odata.deltaLink":DELTA+"?token=fixture"});
 }
 assert.equal(u.hostname,"mail.example.test");
 const wrap=data=>Response.json({code:200,data});
 if(u.pathname==="/api/login")return wrap({token:"fixture"});
 if(u.pathname==="/api/allEmail/list"){calls++;return wrap({list:[cloud]});}
 if(u.pathname==="/api/allEmail/message")return wrap({...cloud,text:"fixture-only",attList:[{key:"attachments/test.bin",filename:"测试.bin",size:3}]});
 if(u.pathname==="/attachments/test.bin")return new Response("abc");
 throw Error("unexpected request");
};
assert.equal((await list()).sources.length,1);
assert.equal((await list()).sources.length,1);
await Promise.all([sync(env,"",false),sync(env,"",false)]);
assert.equal(calls,1);
assert.equal((await list()).sources[0].status,"ok");
await sync(env,"",false);assert.equal(calls,1);
await sync(env,"",true);
for(const q of ["Subject","Sender","Preview","from@"])assert.equal((await list("?q="+q)).messages.length,1);
assert.equal((await list("?q=fixture-only")).messages.length,0,"正文独有内容不参与索引搜索");
assert.equal((await list("/1")).text,"fixture-only");
assert.equal(await (await read("/1/attachments/0")).text(),"abc");
assert.equal((await list("?attachments=1&unread=1")).messages.length,1);
assert(!JSON.stringify(get("SELECT * FROM mail_message")).includes("fixture-only"));
sql.exec("UPDATE cloudmail_connections SET excluded_accounts='[4]'");
assert.equal((await list()).messages.length,0);
assert.equal((await read("/1")).status,404);
sql.exec("UPDATE cloudmail_connections SET excluded_accounts='[]'");
const source=()=>get("SELECT * FROM mail_source WHERE id='cm_a'");
function lease(){sql.exec("UPDATE mail_source SET lease_until=unixepoch()*1000+120000,lease_token=lease_token+1");return source();}
const item=normalize(cloud,false,"4","team@example.test");
const page={items:[item],removed:[],complete:true,full:false,cursor:{}};
const old=lease(),winner=lease();
await persist(env,old,{...page,items:[],removed:["7"]},now,WRITE_CAP);
assert.equal(get("SELECT deleted_at FROM mail_message").deleted_at,null);
await persist(env,winner,{...page,items:[],full:true},now,WRITE_CAP);
assert.equal(get("SELECT deleted_at FROM mail_message").deleted_at,now);
await persist(env,lease(),page,now,WRITE_CAP);
assert.equal((await list()).messages.length,0);
await persist(env,lease(),{...page,items:[{...item,modified:now+1}]},now,WRITE_CAP);
assert.equal((await list()).messages.length,1);
const stale=lease();sql.exec("UPDATE mail_source SET generation=generation+1");
await persist(env,stale,{...page,items:[],removed:["7"]},now,WRITE_CAP);
assert.equal((await list()).messages.length,1);
assert(eligible(now-WINDOW,now)&&!eligible(now-WINDOW-1,now));
assert(estimate(MAX_MESSAGES)*SOURCE_CAP<=WRITE_CAP);
await assert.rejects(persist(env,lease(),page,now,estimate(1)-1),/limit/);
await assert.rejects(persist(env,lease(),{...page,items:Array(MAX_MESSAGES+1).fill(item)},now,WRITE_CAP),/limit/);
assert.equal(failure(Error("limit"),1,now).status,"limit");
assert.equal(failure(Error(),5,now).status,"stopped");
sql.exec(`CREATE TABLE sessions(id,user_id,expires_at);CREATE TABLE users(id,username,role,disabled_at,totp_enabled_at);
 INSERT INTO users VALUES(1,'fixture','admin',NULL,NULL);
 INSERT INTO sessions VALUES('${session_id}',1,${now+600000});
 INSERT INTO agenda_oauth_apps VALUES('microsoft','fixture',NULL,NULL,0,0);`);
const path="/api/agenda/accounts";
// 共用连接：只建一条 microsoft 账户（无 mail_* / outlook 隔离账户）
const req=new Request(url+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({provider:"microsoft",label:"微软共用"})});
const created=await (await handleAgendaRequest(req,env,{},path,admin)).json();
assert.equal(created.ok,true);
const msId=created.account.id;
assert(!msId.startsWith("mail_"));
const authPath=`/api/agenda/accounts/${msId}/authorize`;
const startNoMail=await (await handleAgendaRequest(new Request(url+authPath,{method:"POST"}),env,{},authPath,admin)).json();
assert(startNoMail.authorize_url,JSON.stringify(startNoMail));
const params1=new URL(startNoMail.authorize_url).searchParams;
// 合并 scope：同时请求日历、待办与 Mail.Read 只读
assert.equal(params1.get("scope"),"User.Read Calendars.Read Tasks.Read Mail.Read offline_access");
// 模拟旧连接授权回调缺 Mail.Read：日程账户仍成功，mail_source 不建，列表状态为需重新授权
const cb1=new Request(params1.get("redirect_uri")+"?code=fixture1&state="+params1.get("state"),{headers:{cookie:"openmos_session=fixture"}});
const mockNoMail=async u=>Response.json(new URL(u).hostname==="graph.microsoft.com"?{id:"ms-user-1",userPrincipalName:"fixture@example.test"}:{scope:"User.Read Calendars.Read Tasks.Read",access_token:"fixture",refresh_token:"fixture"});
await handleOAuthCallback(DB,env,cb1,"microsoft",mockNoMail,now);
await assert.rejects(handleOAuthCallback(DB,env,cb1,"microsoft",mockNoMail,now));
assert.equal(get("SELECT COUNT(*) AS n FROM mail_source WHERE kind='outlook'").n,0);
const accsBefore=(await (await handleAgendaRequest(new Request(url+path),env,{},path,admin)).json()).accounts;
assert.equal(accsBefore.length,1);
assert.equal(accsBefore[0].mail_scope_status,"needs_reauth");
const srcBefore=(await list("/sources")).sources.find(s=>s.kind==="outlook");
assert.equal(srcBefore.status,"reauth");
assert.equal(srcBefore.mail_scope_missing,true);
// 对同一连接重新授权补齐 Mail.Read：建立 mail_source 且日程账户不重复
const startMerged=await (await handleAgendaRequest(new Request(url+authPath,{method:"POST"}),env,{},authPath,admin)).json();
const params2=new URL(startMerged.authorize_url).searchParams;
const cb2=new Request(params2.get("redirect_uri")+"?code=fixture2&state="+params2.get("state"),{headers:{cookie:"openmos_session=fixture"}});
const mockMerged=async u=>Response.json(new URL(u).hostname==="graph.microsoft.com"?{id:"ms-user-1",userPrincipalName:"fixture@example.test"}:{scope:"User.Read Calendars.Read Tasks.Read Mail.Read",access_token:"fixture2",refresh_token:"fixture2"});
const {accountId}=await handleOAuthCallback(DB,env,cb2,"microsoft",mockMerged,now);
assert.equal(accountId,msId);
assert.equal(get("SELECT COUNT(*) AS n FROM agenda_accounts WHERE provider='microsoft'").n,1);
assert.equal(get("SELECT COUNT(*) AS n FROM mail_source WHERE kind='outlook'").n,1);
assert.equal(get("SELECT oauth_id FROM mail_source WHERE kind='outlook'").oauth_id,msId);
assert.equal(get("SELECT remote_account_id FROM agenda_accounts WHERE id=?",msId)?.remote_account_id || get("SELECT remote_account_id FROM agenda_accounts WHERE provider='microsoft'").remote_account_id,"ms-user-1");
assert(get("SELECT token_ref FROM agenda_oauth_tokens").token_ref.startsWith("enc1:"));
// 幂等：再次打开列表不产生重复 mail_source
assert.equal((await list("/sources")).sources.filter(s=>s.kind==="outlook").length,1);
const accsAfter=(await (await handleAgendaRequest(new Request(url+path),env,{},path,admin)).json()).accounts;
assert.equal(accsAfter.length,1);
assert.equal(accsAfter[0].mail_scope_status,"ok");
const outlook=()=>get("SELECT * FROM mail_source WHERE kind='outlook'");
await sync(env,accountId,true);
assert.equal(outlook().status,"ok");
assert.equal(JSON.parse(outlook().cursor).link,DELTA+"?token=fixture");
assert.equal((await list()).messages.length,2);
graphStatus=410;await sync(env,accountId,true);
assert.equal(outlook().cursor,null);
graphStatus=429;await sync(env,accountId,true);
assert.equal(outlook().status,"cooldown");assert(outlook().cooldown>=now+120000);
graphStatus=401;await sync(env,accountId,true);assert.equal(outlook().status,"cooldown");
sql.exec("UPDATE mail_source SET cooldown=0");
await sync(env,accountId,true);assert.equal(outlook().status,"reauth");
graphStatus=200;await sync(env,accountId,true);assert.equal(outlook().status,"reauth");
// 确认删除了旧 provider:"outlook" 隔离创建路径
const legacyReq=new Request(url+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({provider:"outlook",label:"旧隔离"})});
const legacyRes=await handleAgendaRequest(legacyReq,env,{},path,admin);
assert.equal(legacyRes.status,400);
// 确认 Google 不申请未使用的 Gmail scope
sql.exec("INSERT INTO agenda_oauth_apps VALUES('google','g-fixture',NULL,NULL,0,0)");
const gCreate=await (await handleAgendaRequest(new Request(url+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({provider:"google",label:"Google共用"})}),env,{},path,admin)).json();
const gAuthPath=`/api/agenda/accounts/${gCreate.account.id}/authorize`;
const gStart=await (await handleAgendaRequest(new Request(url+gAuthPath,{method:"POST"}),env,{},gAuthPath,admin)).json();
assert(!new URL(gStart.authorize_url).searchParams.get("scope").includes("gmail"));

// 共用 Microsoft 账户暂停/恢复与断开同步到邮件数据源
const msPatch=(enabled)=>handleAgendaRequest(new Request(url+`/api/agenda/accounts/${msId}`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({enabled})}),env,{},`/api/agenda/accounts/${msId}`,admin);
assert.equal((await (await msPatch(false)).json()).ok,true);
assert.equal((await list("/sources")).sources.filter(s=>s.kind==="outlook").length,0);
assert.equal((await (await msPatch(true)).json()).ok,true);
assert.equal((await list("/sources")).sources.filter(s=>s.kind==="outlook").length,1);
const msDel=await handleAgendaRequest(new Request(url+`/api/agenda/accounts/${msId}`,{method:"DELETE"}),env,{},`/api/agenda/accounts/${msId}`,admin);
assert.equal((await msDel.json()).ok,true);
assert.equal(get("SELECT COUNT(*) AS n FROM mail_source WHERE kind='outlook'").n,0);

// 旧深链 /agenda 重定向核验
for (const [from,to] of [
  ["/agenda","/mail?tab=agenda"],
  ["/agenda.html","/mail?tab=agenda"],
  ["/agenda/overview","/mail?tab=agenda"],
  ["/agenda/calendar","/mail?tab=agenda&view=calendar"],
  ["/agenda/todos?from=alert","/mail?tab=agenda&view=todos&from=alert"],
  ["/agenda/sources","/mail?tab=sources"],
]) {
  const r=await worker.fetch(new Request(url+from),env);
  assert.equal(r.status,301,from);
  assert.equal(r.headers.get("location"),to,from);
}

// CloudMail 管理接口（添加/编辑/excludedAccounts/四分类授权矩阵）与 MCP edgemail/warpmail 工具清单不变
const extPerms=JSON.stringify({external:{read:true,write:true}});
sql.prepare("INSERT INTO agents VALUES('agt_cm','助手','active',?)").run(extPerms);
const cmReq=(method,sub,body)=>handleCloudMailAdmin(new Request(url+"/api/cloudmail"+sub,{
  method,headers:body?{"content-type":"application/json"}:{},body:body?JSON.stringify(body):undefined
}),env,"/api/cloudmail"+sub);
const allClassGrants=permissionClassNames.map(operation=>({agent:"agt_cm",operation}));
const cmBase={accounts:[],excludedAccounts:[],enabled:true,rate:30,concurrent:2};
const edgeCreated=await (await cmReq("POST","",{...cmBase,alias:"edgemail",name:"EdgeMail",base:"edge.example.com",email:"edge@example.com",password:"pw1",grants:allClassGrants})).json();
const warpCreated=await (await cmReq("POST","",{...cmBase,alias:"warpmail",name:"WarpMail",base:"warp.example.com",email:"warp@example.com",password:"pw2",grants:[{agent:"agt_cm",operation:"read_account"},{agent:"agt_cm",operation:"read_admin_mail"}]})).json();
assert.equal(edgeCreated.ok && warpCreated.ok,true);
const warpEdited=await (await cmReq("PUT","/connections/"+warpCreated.id,{...cmBase,name:"WarpMail",base:"warp.example.com",email:"warp@example.com",password:"",excludedAccounts:[8],version:warpCreated.version,grants:allClassGrants})).json();
assert.equal(warpEdited.ok,true);
const cmState=await (await cmReq("GET","")).json();
assert.deepEqual(cmState.connections.find(c=>c.id===warpCreated.id).excludedAccounts,[8]);
const cmSources=(await list("/sources")).sources.map(s=>s.label);
assert(cmSources.includes("EdgeMail") && cmSources.includes("WarpMail"));
const tools=await cloudMailTools(DB,{agentId:"agt_cm",permissions:parsePermissions(extPerms)});
const edgeTools=tools.filter(t=>t.name.startsWith("edgemail_")).map(t=>t.name).sort();
const warpTools=tools.filter(t=>t.name.startsWith("warpmail_")).map(t=>t.name).sort();
assert.equal(operationNames.length,17);
assert.deepEqual(edgeTools,operationNames.map(op=>"edgemail_"+op).sort());
assert.deepEqual(warpTools,operationNames.map(op=>"warpmail_"+op).sort());
assert.equal(edgeTools.length+warpTools.length,34);
assert(!tools.some(t=>t.name.startsWith("mail_")));
console.log("mail vectors passed");
