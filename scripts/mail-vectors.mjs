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
const sql=new DatabaseSync(":memory:");
for (const f of ["0079_agenda","0080_agenda_oauth","0084_cloudmail","0109_cloudmail_excluded_accounts","0113_mail"])
  sql.exec(readFileSync(new URL("../migrations/"+f+".sql",import.meta.url),"utf8"));
sql.exec("CREATE TABLE agents(id TEXT PRIMARY KEY,status TEXT)");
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
const req=new Request(url+path,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({provider:"outlook",label:"测试"})});
const start=await (await handleAgendaRequest(req,env,{},path,admin)).json();
assert(start.authorize_url,JSON.stringify(start));
const params=new URL(start.authorize_url).searchParams;
assert.equal(params.get("scope"),"User.Read Mail.Read offline_access");
const callback=new Request(params.get("redirect_uri")+"?code=fixture&state="+params.get("state"),{headers:{cookie:"openmos_session=fixture"}});
const mock=async u=>Response.json(new URL(u).hostname==="graph.microsoft.com"?{id:"fixture",userPrincipalName:"fixture@example.test"}:{scope:"Mail.Read User.Read",access_token:"fixture",refresh_token:"fixture"});
const {accountId}=await handleOAuthCallback(DB,env,callback,"microsoft",mock,now);
await assert.rejects(handleOAuthCallback(DB,env,callback,"microsoft",mock,now));
assert(get("SELECT token_ref FROM agenda_oauth_tokens").token_ref.startsWith("enc1:"));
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
console.log("mail vectors passed");
