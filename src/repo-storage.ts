import type { Env, D1PreparedStatement } from "./env";
import { json, readJsonLimited } from "./http";
import { decryptString, sealString, vaultKeyOf } from "./crypto";
import { DerKeyError, rsaKeyPkcs8 } from "./der-key";

const API = "https://api.github.com";
const HEAD = { accept:"application/vnd.github+json", "x-github-api-version":"2022-11-28", "user-agent":"OpenMos-repo-storage" };
export const REPO_DOMAINS = ["memory","soul","skill","mcp","agents","groups","memory_groups","apis"] as const;
export type RepoDomain = typeof REPO_DOMAINS[number];
type Config = { app_id:string|null; app_slug:string|null; private_key_enc:string|null; installation_id:string|null; repo_id:string|null; repo_full_name:string|null; default_branch:string; status:string; shared_count:number; shared_names_json:string; last_checked_at:string|null; last_error:string|null; cutover_domains_json:string };
const cache=new Map<string,{token:string;expires:number}>(), flights=new Map<string,Promise<string>>();
const bad=(m:string,s=500,c?:string)=>Object.assign(new Error(m),{status:s,code:c});
export function safeId(id:string){return id.toLowerCase().replace(/[^a-z0-9._-]+/g,"-").replace(/^-+|-+$/g,"")||"id";}
export function containsSecret(v:unknown){const s=typeof v==="string"?v:JSON.stringify(v);return /-----BEGIN [A-Z ]*(?:PRIVATE KEY|OPENSSH PRIVATE KEY)-----|\b(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{12,}|(?:password|secret|token|private_key)\s*["']?\s*[:=]\s*["']?[^\s,}"']{3,}/i.test(s);}
export function repoError(status:string){return status==="shared_readonly"?{code:"repository_readonly",status:409}:{code:"repository_not_installed",status:409};}
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
const ub64=(s:string)=>Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").replace(/\s/g,"")),x=>x.charCodeAt(0));
async function sha(s:string){const b=new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)));return [...b].map(x=>x.toString(16).padStart(2,"0")).join("");}
// Git 的对象 id 是对 "blob <字节数>\0<内容>" 取 SHA-1，和 GitHub 返回的 tree 条目
// 完全一致。本地算出当前内容应有的 blob sha，才能在不发任何写请求的前提下判断
// 「内容没变」。
async function blobSha(s:string){const body=new TextEncoder().encode(s),head=new TextEncoder().encode("blob "+body.length+"\0"),all=new Uint8Array(head.length+body.length);all.set(head);all.set(body,head.length);const d=new Uint8Array(await crypto.subtle.digest("SHA-1",all));return [...d].map(x=>x.toString(16).padStart(2,"0")).join("");}
// A repository full name is "owner/name"; the owner is the account the repo lives
// under. It is the one collaborator that is not a share: /repos/{full_name}/collaborators
// always lists the owner first, so counting every row made a privately owned repo
// look shared and dropped it to shared_readonly (write/export gated). Compare the
// owner part case-insensitively, lowercased, so it can be compared to logins directly.
export function repoOwner(fullName:string){const s=String(fullName||"").trim();const i=s.indexOf("/");return (i<0?s:s.slice(0,i)).toLowerCase();}
async function cfg(env:Env){return env.DB.prepare("SELECT * FROM repo_storage_config WHERE id=1").first<Config>();}
async function auditLog(env:Env,actor:string,action:string,result:string,domain:string|null=null,id:string|null=null,commit:string|null=null){await env.DB.prepare("INSERT INTO repo_storage_audit(actor,action,domain,entity_id,commit_sha,result) VALUES(?,?,?,?,?,?)").bind(actor,action,domain,id,commit,result).run();}
// 审计失败不能掩盖原错误：写日志的地方统一走这里，失败只吞掉自己。
async function log(env:Env,actor:string,action:string,result:string,domain:string|null=null,id:string|null=null,commit:string|null=null){try{await auditLog(env,actor,action,result,domain,id,commit);}catch{}}
// 审计的 result 只记结果与错误码，绝不写记忆正文或机密原文。
async function logFailure(env:Env,actor:string,action:string,domain:string|null,code:string|null){await log(env,actor,action,"error:"+(code||"repository_error"),domain);}

// Every GitHub call is bounded: a request that never answers used to hang the
// whole export forever. 10s per request is well above GitHub's p99 for these
// endpoints (blob/tree/commit writes answer in ~100-400ms) and still leaves
// room for the ~7 requests one export makes inside one Worker request budget.
// Tests pass their own short AbortSignal instead of waiting 10s; the default
// never changes.
export const GH_TIMEOUT_MS = 10000;
export function ghTimeoutError(ms=GH_TIMEOUT_MS){return bad("GitHub 请求超时（"+Math.round(ms/1000)+" 秒未响应），请稍后重试",504,"repository_timeout");}
const sleep=(ms:number)=>new Promise<void>(ok=>setTimeout(ok,ms));
export const timeoutOf=(init:RequestInit)=>init.signal instanceof AbortSignal && init.signal!==null?init.signal:AbortSignal.timeout(GH_TIMEOUT_MS);
// gh() 的失败纪律：超时与 429 立刻停（不重试，429 带 retryAfter），只对可安全重试的
// GET 5xx / 网络错误重试，最多 2 次退避后放手，绝不无限转。
export async function gh(url:string,token?:string,init:RequestInit={}):Promise<any>{const method=String(init.method||"GET").toUpperCase(),retriable=method==="GET";let last:Error=bad("GitHub request failed"),lastCode:string|undefined;for(let n=0;n<3;n++){let r:Response;try{r=await fetch(url,{...init,signal:timeoutOf(init),headers:{...HEAD,...(token?{authorization:"Bearer "+token}:{}),...(init.headers||{})}});}catch(e:any){if(e?.name==="TimeoutError"||e?.name==="AbortError")throw ghTimeoutError();if(!retriable)throw bad("GitHub "+(method+" ")+"请求失败（"+e?.message+"）",502,"repository_network_error");last=bad("GitHub 请求失败（"+e?.message+"）",502);lastCode="repository_network_error";if(n<2)await sleep(300*2**n+Math.floor(Math.random()*200));continue;}if(r.ok)return r.status===204?{}:r.json();const body=(await r.text().catch(()=>"")).slice(0,300);if(r.status===429)throw Object.assign(bad("GitHub 限流，请等 "+((Number(r.headers.get("retry-after"))||0))+" 秒后再试",429,"repository_rate_limited"),{retryAfter:Number(r.headers.get("retry-after"))*1000||0});last=bad("GitHub "+r.status+"："+body,r.status);if(!retriable||r.status<500)throw last;lastCode="repository_"+r.status;if(n<2)await sleep(300*2**n+Math.floor(Math.random()*200));}throw Object.assign(last,lastCode?{code:lastCode}:{});}
// GitHub App keys come as PKCS#1 ("BEGIN RSA PRIVATE KEY") by default; Workers
// WebCrypto only imports PKCS#8, so the PKCS#1 body is wrapped into a PKCS#8
// DER envelope (pure JS, src/der-key.ts). Stored PKCS#8 keys pass through.
async function appKey(pem:string){try{return await crypto.subtle.importKey("pkcs8",rsaKeyPkcs8(pem).pkcs8 as BufferSource,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["sign"])}catch(e:any){throw bad(e instanceof DerKeyError?"App 私钥无法读取："+e.message:"App 私钥无法读取，请重新填写或生成新私钥",400)}}
async function jwt(c:Config,env:Env){const vk=vaultKeyOf(env),pem=c.private_key_enc&&vk.state==="on"?await decryptString(vk.raw,c.private_key_enc):null;if(!pem)throw bad("VAULT_KEY unavailable or app key unreadable");const k=await appKey(pem),now=Math.floor(Date.now()/1000),e=(x:unknown)=>b64(new TextEncoder().encode(JSON.stringify(x))),h=e({alg:"RS256",typ:"JWT"}),p=e({iss:c.app_id,iat:now-60,exp:now+540}),sig=await crypto.subtle.sign("RSASSA-PKCS1-v1_5",k,new TextEncoder().encode(h+"."+p));return h+"."+p+"."+b64(new Uint8Array(sig));}
// scope null means "every repository this installation was granted", which is
// what listing the dropdown needs; a scope is the selected repository id, and
// then the token is narrowed to that one repository.
async function token(c:Config,env:Env,scope:string|null=c.repo_id):Promise<string>{if(!c.installation_id)throw bad("repository_not_installed",409,"repository_not_installed");const key=c.installation_id+":"+(scope||""),old=cache.get(key);if(old&&old.expires>Date.now()+300000)return old.token;let p=flights.get(key);if(!p){p=(async()=>{const j=await jwt(c,env),x=await gh(API+"/app/installations/"+c.installation_id+"/access_tokens",undefined,{method:"POST",headers:{authorization:"Bearer "+j,"content-type":"application/json"},body:JSON.stringify(scope?{repository_ids:[Number(scope)]}:{})});cache.set(key,{token:x.token,expires:Date.parse(x.expires_at)});return x.token})();flights.set(key,p);}try{return await p}finally{flights.delete(key);}}
async function verify(c:Config,env:Env){try{const t=await token(c,env),r=await gh(API+"/repositories/"+c.repo_id,t);if(!r.private){await env.DB.prepare("UPDATE repo_storage_config SET status='public_blocked',last_error='repository must be private',last_checked_at=CURRENT_TIMESTAMP WHERE id=1").run();return "public_blocked";}let xs:any[];try{xs=await gh(API+"/repos/"+r.full_name+"/collaborators?per_page=100",t)}catch(e:any){throw bad("collaborator verification failed: "+e.message,502)}const owner=repoOwner(r.full_name),names=xs.map(x=>String(x.login||"")).filter(x=>x&&x.toLowerCase()!==owner),status=names.length?"shared_readonly":"ready";await env.DB.prepare("UPDATE repo_storage_config SET repo_full_name=?,default_branch=?,status=?,shared_count=?,shared_names_json=?,last_checked_at=CURRENT_TIMESTAMP,last_error=NULL WHERE id=1").bind(r.full_name,r.default_branch||"main",status,names.length,JSON.stringify(names)).run();return status;}catch(e:any){await env.DB.prepare("UPDATE repo_storage_config SET status='error',last_error=?,last_checked_at=CURRENT_TIMESTAMP WHERE id=1").bind(String(e.message||e).slice(0,500)).run();return "error";}}
// One read of the branch head: ref → commit → recursive tree, 3 requests. Every
// caller that needs more than one file shares this one snapshot instead of
// walking the chain again.
type RepoTree={t:string;commit:any;tr:any};
async function readTree(c:Config,env:Env):Promise<RepoTree>{const t=await token(c,env),ref=await gh(API+"/repos/"+c.repo_full_name+"/git/ref/heads/"+c.default_branch,t),commit=await gh(API+"/repos/"+c.repo_full_name+"/git/commits/"+ref.object.sha,t),tr=await gh(API+"/repos/"+c.repo_full_name+"/git/trees/"+commit.tree.sha+"?recursive=1",t);return{t,commit,tr};}
// 路径 → blob sha。tree 里的 blob 条目自带 sha，正好拿来和本地算出的比对。
function treeBlobs(tr:any):Map<string,string>{const m=new Map<string,string>();for(const a of Array.isArray(tr?.tree)?tr.tree:[])if(a?.type==="blob"&&typeof a.path==="string"&&typeof a.sha==="string")m.set(a.path,a.sha);return m;}
async function readDataBlob(c:Config,x:RepoTree,path:string){const f=(x.tr.tree as any[]).find(a=>a.type==="blob"&&a.path===path);if(!f)return null;const b=await gh(API+"/repos/"+c.repo_full_name+"/git/blobs/"+f.sha,x.t);return new TextDecoder().decode(ub64(b.content));}
export async function readRepoFile(env:Env,path:string){const c=await cfg(env);if(!c||c.status!=="ready"||!c.repo_full_name)return null;return readDataBlob(c,await readTree(c,env),path);}
// Writes never POST a blob per file: the tree API accepts inline `content`, so a
// whole domain lands in one create-tree + one commit + one ref PATCH, on top of
// the single head read. 43 memories are 6 requests (token + ref + commit + tree
// + create-tree + commit + PATCH, minus the cached token), not 54.
//   - secret scan runs over every file before the first write request,
//   - unchanged content (same git blob sha as the branch tip) produces no commit,
//   - only a branch-moved-once conflict is retried, and only twice.
type WriteResult={commit:string;unchanged:boolean};
type Written={path:string;content:string|null;sha:string};
// known 是调用方已经读到的分支头快照：manifest 合并和 commit 共用同一次读取，
// 否则一次导出要读两遍 tree 链（6 个请求）。只有重试才重新读。
async function commit(c:Config,env:Env,files:Record<string,string|null>,message:string,known?:RepoTree):Promise<WriteResult>{
  const local:Written[]=[];
  for(const[path,content]of Object.entries(files)){
    if(content===null){local.push({path,content:null,sha:""});continue}
    if(containsSecret(content))throw bad("检测到疑似机密内容，已停止导出："+path,400,"repository_secret_blocked");
    local.push({path,content,sha:await blobSha(content)});
  }
  for(let n=0;n<3;n++){
    const x=n===0&&known?known:await readTree(c,env),tip=treeBlobs(x.tr);
    const items:any[]=[];
    for(const f of local){
      if(f.content===null){items.push({path:f.path,mode:"100644",type:"blob",sha:null});continue}
      if(tip.get(f.path)===f.sha)continue;
      items.push({path:f.path,mode:"100644",type:"blob",content:f.content});
    }
    if(!items.length)return{commit:x.commit.sha,unchanged:true};
    const nt=await gh(API+"/repos/"+c.repo_full_name+"/git/trees",x.t,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({base_tree:x.commit.tree.sha,tree:items})}),nc=await gh(API+"/repos/"+c.repo_full_name+"/git/commits",x.t,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({message,tree:nt.sha,parents:[x.commit.sha]})});
    try{await gh(API+"/repos/"+c.repo_full_name+"/git/refs/heads/"+c.default_branch,x.t,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({sha:nc.sha,force:false})});return{commit:nc.sha,unchanged:false};}catch(e:any){if(e.status!==422||n===2)throw Object.assign(e,{status:409,code:"repository_conflict"});}
  }
  throw bad("仓库在写入期间被改动，请重试",409,"repository_conflict");
}
function pick(r:any,ks:string[]){const o:Record<string,unknown>={};for(const k of ks)if(r[k]!==undefined)o[k]=r[k];return o}
function fm(data:Record<string,unknown>,body:string){return "---\n"+Object.entries(data).map(([k,v])=>k+": "+JSON.stringify(v??null)).join("\n")+"\n---\n"+body;}
export function encodeEntity(domain:RepoDomain,r:any){const id=String(r.id??r.agent_name??domain),s=safeId(id);if(domain==="memory")return{id,path:"memory/"+s+".md",version:Number(r.version||1),content:fm(pick(r,["id","title","scope","source","tags_json","version","created_at","updated_at","group_id","kind","agent_name","expires_at","supersedes_id","invalidated"]),String(r.content||""))};if(domain==="skill")return{id,path:"skills/"+s+".md",version:Number(r.version||1),content:fm(pick(r,["id","name","description","status","version","used_by","group_id","created_at","updated_at"]),String(r.content||""))};if(domain==="soul")return{id,path:"soul/"+s+"/index.md",version:Number(r.version||1),content:fm(pick(r,["id","agent_name","version","created_at","updated_at"]),String(r.content||r.soul||""))};if(domain==="mcp")return{id,path:"mcp/"+s+".json",version:1,content:JSON.stringify(pick(r,["id","name","title","description","endpoint_url","transport","tags_json","category","summary","group_id","auth_type"]),null,2)+"\n"};if(domain==="agents")return{id,path:"agents/"+s+".json",version:1,content:JSON.stringify(pick(r,["id","name","description","note","status","group_id"]),null,2)+"\n"};throw bad("aggregate catalog domain",400)}
// 合并 manifest：读一次现有 manifest（和 commit 用同一个 tree 快照），只改这一域
// 的条目，其余原样保留。
// generated_at 只在时间戳真的缺失时才补：每次都刷新会让内容永远"变了"，unchanged
// 判断（按 blob sha 比对）就永远命中不了。
async function mergeManifest(c:Config,x:RepoTree,domain:string,add:Record<string,unknown>,del:string[]=[]){let m:any={schema_version:1,generated_at:new Date().toISOString(),entities:{}};try{const t=await readDataBlob(c,x,"manifest.json");if(t)m=JSON.parse(t)}catch{}m.schema_version=1;m.generated_at=m.generated_at||new Date().toISOString();m.entities=m.entities||{};m.entities[domain]={...(m.entities[domain]||{}),...add};for(const id of del)delete m.entities[domain][id];return JSON.stringify(m,null,2)+"\n";}
async function shadow(env:Env,d:string,id:string,path:string,content:string,commitSha:string,version:number){await env.DB.prepare("INSERT INTO repo_shadow_index(domain,entity_id,path,sha256,version,commit_sha,updated_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(domain,entity_id) DO UPDATE SET path=excluded.path,sha256=excluded.sha256,version=excluded.version,commit_sha=excluded.commit_sha,updated_at=CURRENT_TIMESTAMP").bind(d,id,path,await sha(content),version,commitSha).run();}
// 一次批量写完影子索引。上次可能 commit 成功而 shadow 没写完，所以即使 unchanged
// 也要补齐；DB.batch 不存在（本地/测试替身）时退回串行。
const SHADOW_UPSERT="INSERT INTO repo_shadow_index(domain,entity_id,path,sha256,version,commit_sha,updated_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(domain,entity_id) DO UPDATE SET path=excluded.path,sha256=excluded.sha256,version=excluded.version,commit_sha=excluded.commit_sha,updated_at=CURRENT_TIMESTAMP";
async function shadowMany(env:Env,d:string,rows:Array<{id:string;path:string;content:string;version:number}>,commitSha:string){if(!rows.length)return;const stmts:D1PreparedStatement[]=[];for(const r of rows)stmts.push(env.DB.prepare(SHADOW_UPSERT).bind(d,r.id,r.path,await sha(r.content),r.version,commitSha));try{if(typeof env.DB.batch==="function"){await env.DB.batch(stmts);return}}catch{}for(const s of stmts)await s.run();}
export async function repoWrite(env:Env,d:RepoDomain,row:any,actor="system"){const c=await cfg(env);if(!c||c.status!=="ready"||!c.repo_full_name){const x=repoError(c?.status||"");throw bad(x.code,x.status,x.code)}const x=encodeEntity(d,row),t=await readTree(c,env),m=await mergeManifest(c,t,d,{[x.id]:{path:x.path,sha256:await sha(x.content),version:x.version}}),w=await commit(c,env,{[x.path]:x.content,"manifest.json":m},"openmos("+d+"): update "+x.id+" actor="+actor,t);await shadow(env,d,x.id,x.path,x.content,w.commit,x.version);await log(env,actor,"write","ok",d,x.id,w.commit);return w.commit;}
export async function repoDelete(env:Env,d:RepoDomain,id:string,actor="system"){const c=await cfg(env);if(!c||c.status!=="ready"||!c.repo_full_name){const x=repoError(c?.status||"");throw bad(x.code,x.status,x.code)}const old=(await env.DB.prepare("SELECT path FROM repo_shadow_index WHERE domain=? AND entity_id=?").bind(d,id).first<{path:string}>())?.path||(d==="memory"?"memory/"+safeId(id)+".md":d+"/"+safeId(id)+".json"),tomb="trash/"+d+"/"+safeId(id)+"-"+Date.now()+".json",text=JSON.stringify({id,domain:d,deleted_at:new Date().toISOString()},null,2)+"\n",t=await readTree(c,env),m=await mergeManifest(c,t,d,{},[id]),w=await commit(c,env,{[old]:null,[tomb]:text,"manifest.json":m},"openmos("+d+"): delete "+id+" actor="+actor,t);await env.DB.prepare("DELETE FROM repo_shadow_index WHERE domain=? AND entity_id=?").bind(d,id).run();await log(env,actor,"delete","ok",d,id,w.commit);return w.commit;}
// 记忆导出只搬还没失效、没删除的行。deleted_at 软删除行留着墓碑，不必再导一次；
// invalidated 是被取代的历史版本。两者都留在 D1，导出文件与 manifest 结构不变。
// souls/skills 表没有 deleted_at 列（迁移 0010/0012），不能给它们加这个过滤，
// 否则 Soul/Skill 导出会在生产直接报 no such column。
const MIGRATE_TABLES:Record<string,string>={memory:"memories",soul:"souls",skill:"skills",mcp:"mcp_servers",agents:"agents",groups:"groups",memory_groups:"memory_groups",apis:"apis"};
function migrateRows(env:Env,d:string){const table=MIGRATE_TABLES[d];const where=d==="memory"?" WHERE deleted_at IS NULL AND invalidated=0":"";return env.DB.prepare("SELECT * FROM "+table+where).all<any>();}
// 一次导出的全部工作：1 次读分支头（3 个请求）＋ 1 次读旧 manifest（1）＋
// 必要时 3 个写请求（create tree / commit / PATCH ref）。上限 7 个请求，与条数无关。
// 失败时写一条 error 审计，审计自己失败也不覆盖原错误；成功审计与返回结构保持原样。
export async function migrateRepo(env:Env,d:string,actor:string){const c=await cfg(env);if(!c||c.status!=="ready"||!c.repo_full_name){const x=repoError(c?.status||"");throw bad(x.code,x.status,x.code)}if(!REPO_DOMAINS.includes(d as RepoDomain))throw bad("未知的记忆域，无法导出",400,"repository_unknown_domain");try{const rows=((await migrateRows(env,d))as any).results||[],files:Record<string,string|null>={},entries:Record<string,any>={},index:Array<{id:string;path:string;content:string;version:number}>=[];if(["groups","memory_groups","apis"].includes(d)){const path=d==="memory_groups"?"catalog/memory-groups.json":"catalog/"+d+".json",content=JSON.stringify(rows.map((r:any)=>pick(r,["id","name","description","note","status","group_id"])),null,2)+"\n";files[path]=content;entries[d]={path,sha256:await sha(content),version:1}}else for(const r of rows){const x=encodeEntity(d as RepoDomain,r);files[x.path]=x.content;entries[x.id]={path:x.path,sha256:await sha(x.content),version:x.version};index.push({id:x.id,path:x.path,content:x.content,version:x.version})}if(!rows.length)return{domain:d,count:0,files:0,commit_sha:null,unchanged:true};const t=await readTree(c,env);files["manifest.json"]=await mergeManifest(c,t,d,entries);const w=await commit(c,env,files,"openmos("+d+"): migrate "+rows.length+" entities actor="+actor,t);await shadowMany(env,d,index.length?index:Object.entries(entries).map(([id,e]:any)=>({id,path:e.path,content:files[e.path]!,version:e.version})),w.commit);await log(env,actor,"migrate","ok",d,null,w.commit);return{domain:d,count:rows.length,files:Object.keys(files).length,commit_sha:w.commit,unchanged:w.unchanged};}catch(e:any){await logFailure(env,actor,"migrate",d,String(e?.code||"repository_error"));throw e;}}
export async function repoWriteGate(env:Env):Promise<Response|null>{const c=await cfg(env);if(c?.status==="ready")return null;const x=repoError(c?.status||"");return json({ok:false,error:x.code,code:x.code},x.status)}
export async function cutoverDomains(env:Env):Promise<string[]>{const c=await cfg(env);try{return JSON.parse(c?.cutover_domains_json||"[]")}catch{return[]}}
export async function dailyRepoCheck(env:Env,now=Date.now()){const c=await cfg(env);if(c?.repo_id&&(!c.last_checked_at||now-Date.parse(c.last_checked_at)>=86400000))await verify(c,env);}
// The dropdown list is built from the installation itself: an installation
// token without repository_ids is granted every repository the App was
// installed on, and GET /installation/repositories is the endpoint that lists
// them. /app/installations only describes installations, so it never carries
// a repository list and must not be used for this.
export const REPO_LIST_PAGES=3;
export async function installationRepos(installationId:string,c:Config,env:Env):Promise<any[]>{const t=await token({...c,installation_id:installationId},env,null),out:any[]=[];for(let page=1;page<=REPO_LIST_PAGES;page++){const r=await gh(API+"/installation/repositories?per_page=100&page="+page,t),rows=Array.isArray(r?.repositories)?r.repositories:[];out.push(...rows);const total=Number(r?.total_count);if(!rows.length||!Number.isFinite(total)||out.length>=total)break}return out.filter((x:any)=>x&&typeof x==="object"&&x.id!=null&&typeof x.full_name==="string"&&x.full_name).map((x:any)=>({repo_id:x.id,full_name:x.full_name,private:x.private===true,default_branch:x.default_branch||null,owner:x.owner?.login||null}))}
// 导出失败的响应体：code 与 HTTP 状态一一对应（超时 504、限流 429、机密 400、
// 冲突 409），error 是中文原文，code 单独给出供前端分支。
export function migrateFailure(e:any){return{status:e?.status||500,body:{ok:false,error:e?.message||"导出失败，请稍后重试",code:e?.code||undefined}};}
export async function handleRepoStorage(req:Request,env:Env,path:string,actor:string):Promise<Response|null>{if(!path.startsWith("/api/repo-storage"))return null;const c=await cfg(env);if(!c)return json({ok:false,error:"storage unavailable"},500);const m=req.method.toUpperCase(),read=async(n=4096)=>{const x=await readJsonLimited(req,n);return x.ok?x.value:null},put=(q:string,...v:(string|number|null)[])=>env.DB.prepare(q).bind(...v).run();if(path==="/api/repo-storage/status"&&m==="GET")return json({ok:true,status:c.status,repo_full_name:c.repo_full_name,shared_count:c.shared_count,shared_names:JSON.parse(c.shared_names_json||"[]"),last_checked_at:c.last_checked_at,last_error:c.last_error,install_url:c.app_slug?"https://github.com/apps/"+c.app_slug+"/installations/new":null,app_id:c.app_id,app_slug:c.app_slug,installation_id:c.installation_id,default_branch:c.default_branch,cutover_domains:await cutoverDomains(env)});if(path==="/api/repo-storage/app"&&m==="PUT"){const b:any=await read(16384),appId=b?.app_id==null?"":String(b.app_id).trim(),slug=b?.app_slug==null?null:String(b.app_slug).trim()||null,pem=typeof b?.private_key==="string"?b.private_key.trim():"";if(!/^\d{1,20}$/.test(appId))return json({ok:false,error:"请填写 GitHub App 的数字 App ID"},400);if(!pem){if(!c.private_key_enc)return json({ok:false,error:"请填写 App 私钥"},400);await put("UPDATE repo_storage_config SET app_id=?,app_slug=?,status=CASE WHEN status='unconfigured' THEN 'app_configured' ELSE status END,last_error=NULL WHERE id=1",appId,slug);return json({ok:true,status:"app_configured",private_key_kept:true})}try{await appKey(pem)}catch(e:any){return json({ok:false,error:e.message},400)}const sealed=await sealString(vaultKeyOf(env),pem);if(!sealed)return json({ok:false,error:"VAULT_KEY unavailable"},500);await put("UPDATE repo_storage_config SET app_id=?,app_slug=?,private_key_enc=?,status='app_configured',last_error=NULL WHERE id=1",appId,slug,sealed);return json({ok:true,status:"app_configured",private_key_kept:false})}if(path==="/api/repo-storage/installations/refresh"&&m==="POST"){try{const xs=await gh(API+"/app/installations?per_page=100",undefined,{headers:{authorization:"Bearer "+await jwt(c,env)}}),installs:any[]=[];for(const x of Array.isArray(xs)?xs:[]){try{installs.push({id:x.id,installation_id:String(x.id),account:x.account?.login||null,account_type:x.target_type||null,repositories_url:x.repositories_url||null,repositories:await installationRepos(String(x.id),c,env)})}catch(e:any){installs.push({id:x.id,installation_id:String(x.id),account:x.account?.login||null,account_type:x.target_type||null,repositories_url:x.repositories_url||null,repositories:[],list_error:"这个安装下的仓库暂时读不到，请稍后再点「刷新」"})}}if(installs.length)await put("UPDATE repo_storage_config SET status='installed_unselected' WHERE id=1");return json({ok:true,installations:installs})}catch(e:any){return json({ok:false,error:"读取 GitHub 安装失败，请稍后重试"},502)}}if(path==="/api/repo-storage/repository"&&m==="PUT"){const b:any=await read();if(!b?.installation_id||!b?.repo_id)return json({ok:false,error:"请选择要绑定的仓库"},400);await put("UPDATE repo_storage_config SET installation_id=?,repo_id=?,repo_full_name=NULL,status='installed_unselected' WHERE id=1",String(b.installation_id),String(b.repo_id));const status=await verify({...c,installation_id:String(b.installation_id),repo_id:String(b.repo_id)},env);return json({ok:status==="ready",status,...(status==="error"?{error:"绑定未完成，请确认仓库是私人仓库、应用已获得授权后重试"}:{})},status==="error"?502:200)}if(path==="/api/repo-storage/check"&&m==="POST"){if(!c.repo_id)return json({ok:false,error:"尚未绑定仓库"},409);const status=await verify(c,env);return json({ok:status==="ready",status,...(status==="error"?{error:"复检未通过，请确认应用授权与仓库可见性后重试"}:{})})}if(path==="/api/repo-storage/repository"&&m==="DELETE"){await put("UPDATE repo_storage_config SET installation_id=NULL,repo_id=NULL,repo_full_name=NULL,status=CASE WHEN app_id IS NULL THEN 'unconfigured' ELSE 'app_configured' END,shared_count=0,shared_names_json='[]',cutover_domains_json='[]' WHERE id=1");return json({ok:true})}if(path==="/api/repo-storage/cutover"&&m==="PUT"){const b:any=await read();if(!REPO_DOMAINS.includes(b?.domain))return json({ok:false,error:"unknown domain"},400);const old=await cutoverDomains(env),next=b.enabled?[...new Set([...old,b.domain])]:old.filter(x=>x!==b.domain);await put("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1",JSON.stringify(next));return json({ok:true,cutover_domains:next})}if(path==="/api/repo-storage/migrate"&&m==="POST"){const b:any=await read();try{return json({ok:true,...await migrateRepo(env,String(b?.domain),actor)})}catch(e:any){const f=migrateFailure(e);return json(f.body,f.status)}}return json({ok:false,error:"not found"},404)}
