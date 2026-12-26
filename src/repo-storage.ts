import type { Env, D1PreparedStatement } from "./env";
import { json, readJsonLimited } from "./http";
import { decryptString, sealString, vaultKeyOf } from "./crypto";
import { DerKeyError, rsaKeyPkcs8 } from "./der-key";

const API = "https://api.github.com";
const HEAD = { accept:"application/vnd.github+json", "x-github-api-version":"2022-11-28", "user-agent":"OpenMos-repo-storage" };
export const REPO_DOMAINS = ["memory","soul","skill","agents","groups","memory_groups","apis"] as const;
export type RepoDomain = typeof REPO_DOMAINS[number];
type Config = { app_id:string|null; app_slug:string|null; private_key_enc:string|null; client_id:string|null; client_secret_enc:string|null; installation_id:string|null; repo_id:string|null; repo_full_name:string|null; default_branch:string; status:string; shared_count:number; shared_names_json:string; last_checked_at:string|null; last_error:string|null; cutover_domains_json:string };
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
// GitHub 登录与仓库存储共用同一个 GitHub App：登录用的 Client ID /
// Client secret 就存在这张配置表里（secret 加密保存），不再另设 OAuth App。
export async function githubAppClient(env:Env):Promise<{clientId:string;clientSecret:string}|null>{
  const c=await cfg(env).catch(()=>null);
  if(!c||!c.client_id||!c.client_secret_enc)return null;
  const vk=vaultKeyOf(env);
  if(vk.state!=="on")return null;
  const secret=await decryptString(vk.raw,c.client_secret_enc).catch(()=>null);
  if(!secret)return null;
  return {clientId:c.client_id,clientSecret:secret};
}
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
// 路径与 sha 两种来源都认：多数响应直接给 tree[].path/sha，GitHub 对较大的仓库
// 改成分享式编码（顶层 dirs[]/names[]，bulk[] 每行 [目录索引,文件名索引,模式,sha]），
// 这时 tree[] 里没有 path。不认这一种，编码仓库读出来就是零条。
function treeEntries(tr:any):Array<{path:string;sha:string}>{
  const out:Array<{path:string;sha:string}>=[];
  for(const a of Array.isArray(tr?.tree)?tr.tree:[])if(a?.type==="blob"&&typeof a.path==="string"&&typeof a.sha==="string")out.push({path:a.path,sha:a.sha});
  if(out.length)return out;
  const dirs=tr?.dirs,names=tr?.names;
  if(!Array.isArray(dirs)||!Array.isArray(names)||!Array.isArray(tr?.bulk))return out;
  for(const row of tr.bulk){if(!Array.isArray(row)||row.length<4)continue;const[di,ni,_,blobSha]=row;const dir=String(dirs[di]??""),name=String(names[ni]??"");if(!name||typeof blobSha!=="string"||!blobSha)continue;out.push({path:dir?dir+"/"+name:name,sha:blobSha})}
  return out;
}
function treeBlobs(tr:any):Map<string,string>{const m=new Map<string,string>();for(const e of treeEntries(tr))m.set(e.path,e.sha);return m;}
async function readDataBlob(c:Config,x:RepoTree,path:string){const f=treeEntries(x.tr).find(e=>e.path===path);if(!f)return null;const b=await gh(API+"/repos/"+c.repo_full_name+"/git/blobs/"+f.sha,x.t);return new TextDecoder().decode(ub64(b.content));}
export async function readRepoFile(env:Env,path:string){const c=await cfg(env);if(!c||c.status!=="ready"||!c.repo_full_name)return null;return readDataBlob(c,await readTree(c,env),path);}

// ---------------------------------------------------------------------------
// 双存读路径（2026-12-27 Roye 定）：记忆/Soul/Skill 仓库 + D1 双存，非机密
// 同步仓库，D1 保证系统独立可用。cutover 打开时优先读仓库，读到的行顺手
// 镜像回 D1（mirrorToD1）；仓库未就绪/读失败时返回 null，调用方回落 D1
// 老路，功能不报错。MCP 不在仓库域里，只存 D1。
//
// 一次列表就是一次 readTree 快照（3 个请求：token + ref + commit + tree）加
// 每个命中文件 1 个 blob 请求。解码结果按 仓库+域+commit sha 缓存在模块里：
// 同一 commit 上重复 list / get 不再取 blob，而 repoWrite 一旦提交 commit 就变了，
// 缓存自然失效，不需要显式清理。缓存只存解码后的行，从不存 installation token
// 或私钥——token 仍在 token() 自己的短命缓存里。
const ENTITY_CACHE_LIMIT=32;
const entityCache=new Map<string,any[]>();
function entityCacheGet(k:string){const v=entityCache.get(k);if(!v)return null;entityCache.delete(k);entityCache.set(k,v);return v;}
function entityCacheSet(k:string,v:any[]){entityCache.delete(k);entityCache.set(k,v);while(entityCache.size>ENTITY_CACHE_LIMIT)entityCache.delete(entityCache.keys().next().value as string);}

type Decoded={id:string;row:Record<string,any>};
// 域的前缀与文件形态（契约「仓库文件格式」）。soul 只认 soul/<safeId>/index.md：
// soul 目录下的其他文件（版本、附件）不是实体。MCP 已回撤为只存 D1，不再是仓库域。
const DOMAIN_PREFIX:Record<string,string>={memory:"memory/",soul:"soul/",skill:"skills/"};
function entityPathOf(d:RepoDomain,p:string):boolean{const pre=DOMAIN_PREFIX[d],rest=typeof p==="string"&&p.startsWith(pre)?p.slice(pre.length):null;if(!rest)return false;if(d==="soul")return /^[^/]+\/index\.md$/.test(rest);return /^([^/]+)\.md$/.test(rest)}
// path 里的 safeId 段就是 id 在文件系统里的写法：memory/<safeId>.md、
// skills/<safeId>.md、soul/<safeId>/index.md（文件名固定是
// index.md，id 在目录名上）。safeId 会把 "M 1" 压成 "m-1"，压不回去的实体仍以
// frontmatter/JSON 里的 id 为准，这里只是兜底。
function idFromPath(path:string){const seg=String(path||"").split("/").filter(Boolean);const last=seg.pop()||"";const base=/^index\.md$/i.test(last)?seg.pop()||"":last;return base.replace(/\.(?:md|json)$/i,"");}
const sameId=(a:string,b:string)=>safeId(a)===safeId(b);
function trimNum(v:unknown){const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?n:null;}
// frontmatter 里没写的字段是 undefined，补默认值时写成 null 的也可能读回 null；
// 两者都表示"没有值"，不能当成 0 / 空字符串。
const isEmptyValue=(v:unknown)=>v==null||v==="";
// souls 表的 version 是 INTEGER NOT NULL DEFAULT 1，skills 表的 version 是 TEXT：
// 这里按 D1 的口径归一成数字，坏值退回 1，避免让 NaN 传进响应。
function versionOf(v:unknown){if(isEmptyValue(v))return 1;const n=trimNum(v);return n==null?1:n}
function frontmatterOf(text:string):{head:Record<string,any>;body:string}|null{
  const s=String(text??"").replace(/^\uFEFF/,"").replace(/\r\n/g,"\n"),first=s.indexOf("\n");
  if(!s.startsWith("---")||first<0)return null;
  const lines=s.slice(first+1).split("\n"),head:Record<string,any>={},seen=new Set<string>();
  let i=0;
  for(;i<lines.length;i++){
    const line=lines[i];
    if(line.trim()==="---")break;
    if(line.trim()==="")continue; // 分隔行里的空行无害
    const m=/^([A-Za-z_][A-Za-z0-9_.-]*):(.*)$/.exec(line);
    if(!m)return null; // 坏行：整块 frontmatter 不可信
    const key=m[1];
    if(seen.has(key))return null; // 同一个键出现两次，不知道该信哪个
    seen.add(key);
    try{head[key]=JSON.parse(m[2].trim())}catch{return null} // 契约：每行 key: JSON 值
  }
  if(i>=lines.length)return null; // 没等到收尾的 ---
  return{head,body:lines.slice(i+1).join("\n")};
}
// 契约签名：decodeEntity(domain 在前)。仓库里的调用点是 (path, domain) 的
// 自然顺序，所以两种参数顺序都认，避免线 B/C 照着 path/domain 顺序调用时静默
// 传反、拿回一个 id 像域名的行。
function isDomain(v:unknown):v is RepoDomain{return typeof v==="string"&&(REPO_DOMAINS as readonly string[]).includes(v)}
export function decodeEntity(d:RepoDomain,path:string,text:string):any|null;
export function decodeEntity(path:string,d:RepoDomain,text:string):any|null;
export function decodeEntity(a:RepoDomain|string,b:RepoDomain|string,text:string):any|null{
  const domain=isDomain(a)?a:isDomain(b)?b:null;
  if(!domain)return null;
  const path=String(isDomain(a)?b:a||"");
  const decoded=decodeRaw(domain,path,String(text??""));
  return decoded?decoded.row:null;
}
function decodeRaw(d:RepoDomain,path:string,text:string):Decoded|null{
  if(!entityPathOf(d,path))return null;
  const guess=idFromPath(path);
  const fm=frontmatterOf(text);
  if(!fm)return null;
  const rawId=fm.head.id;
  const id=typeof rawId==="string"&&rawId.trim()?rawId:typeof rawId==="number"&&Number.isFinite(rawId)?String(rawId):guess;
  const row:Record<string,any>={...fm.head,id,content:fm.body};
  if(d==="memory"){
    // memoryPublic() 无条件读这些字段：少一个就是 undefined 穿透到 MCP 响应。
    if(row.deleted_at===undefined)row.deleted_at=null;
    if(row.invalidated===undefined||row.invalidated===null)row.invalidated=0;
    else row.invalidated=row.invalidated===true?1:row.invalidated===false?0:Number(row.invalidated)||0;
    if(typeof row.tags_json!=="string")row.tags_json="[]";
    row.version=versionOf(row.version);
  }
  if(d==="soul"){
    // soulSummary/soulDetail 只读 5 个 frontmatter 字段 + 正文；version 缺失时
    // 与 D1 默认一致取 1。
    row.version=versionOf(row.version);
  }
  if(d==="skill"){
    // skillSummary() 读 source：skills 表有这一列，仓库文件没有。
    if(row.source===undefined)row.source=null;
    if(typeof row.tags_json!=="string")row.tags_json="[]";
  }
  return{id,row};
}
// 顺序是契约的一部分：memory 按 updated_at 降序（缺失排最后），其余按 id 升序。
function sortRows(d:RepoDomain,rows:Decoded[]):Decoded[]{
  const byId=(a:Decoded,b:Decoded)=>(a.id<b.id?-1:a.id>b.id?1:0);
  if(d!=="memory")return rows.sort(byId);
  const at=(r:Decoded)=>trimNum(r.row.updated_at);
  return rows.sort((a,b)=>{const x=at(a),y=at(b);if(x==null&&y==null)return byId(a,b);if(x==null)return 1;if(y==null)return -1;if(x!==y)return y-x;return byId(a,b)});
}
// 记忆列表在 D1 老路上只看活记忆（未删除、未失效、未过期）。切读后没有 D1 的
// WHERE 兜底，所以由这里过滤，口径对齐 listMemories 的默认视图；否则一部被
// 取代/过期/删除的记忆会重新出现在列表里，只剩一个不存在的 id。
//   - deleted_at：D1 是墓碑时间戳，导出时没带这一列的旧行解码后是 null。
//   - invalidated：D1 是 0/1；frontmatter 里写成 false 也要算活，不能用 Number()
//     （Number(false) 是 0，但 Number(null) 也是 0，两种缺省得分开判断）。
function aliveMemory(row:Record<string,any>,now:number){
  if(!isEmptyValue(row.deleted_at))return false;
  const inv=isEmptyValue(row.invalidated)?0:row.invalidated;
  if(inv===true||Number(inv)!==0)return false;
  const exp=isEmptyValue(row.expires_at)?null:trimNum(row.expires_at);
  if(exp!=null&&exp<=now)return false;
  return true;
}
const sleepShort=(ms:number)=>new Promise<void>(ok=>setTimeout(ok,ms));
// 列表是读路径，写路径的 429 熔断不该在这里生效（一次列表就是几十个 blob）。
// gh() 已经识别了 retry-after 并留在错误上，这里按它等一次，再失败就交给调用方。
async function ghRead(url:string,t:string):Promise<any>{try{return await gh(url,t)}catch(e:any){if(e?.code!=="repository_rate_limited"||!(Number(e.retryAfter)>0))throw e;await sleepShort(Math.min(Number(e.retryAfter),5000));return gh(url,t)}}
async function readBlobBySha(c:Config,x:RepoTree,sha:string){const b=await ghRead(API+"/repos/"+c.repo_full_name+"/git/blobs/"+sha,x.t);return new TextDecoder().decode(ub64(b.content));}
// 双存合并：仓库行与 D1 行按 updated_at 取新（last-write-wins），D1 独有行
// （仓库不可用期间新建/含机密只存 D1 的）一并返回，功能不因仓库状态丢数据。
// 记忆的 D1 墓碑/失效行比仓库行新时，该条从列表消失，不会被仓库旧文件复活。
async function mergeD1Rows(env:Env,d:RepoDomain,repoRows:any[]):Promise<any[]>{
  if(d!=="memory"&&d!=="soul"&&d!=="skill")return repoRows;
  try{
    const table=d==="memory"?"memories":d==="soul"?"souls":"skills";
    const d1Rows=((await env.DB.prepare("SELECT * FROM "+table).all<any>()).results||[]) as any[];
    if(!d1Rows.length)return repoRows;
    const now=Date.now();
    const byId=new Map<string,any>();
    for(const row of repoRows)byId.set(String(row.id),row);
    for(const d1 of d1Rows){
      const id=String(d1.id);
      const repo=byId.get(id);
      const d1Newer=!repo||mirrorNum(d1.updated_at,0)>mirrorNum(repo.updated_at,0);
      if(!d1Newer)continue;
      if(d==="memory"&&!aliveMemory(d1,now)){byId.delete(id);continue;}
      byId.set(id,d==="skill"?{...d1,version:mirrorNum(d1.version,1)}:d1);
    }
    const merged=[...byId.values()];
    return sortRows(d,merged.map(row=>({id:String(row.id),row}))).map(r=>r.row);
  }catch{return repoRows;}
}
export async function repoListEntities(env:Env,d:RepoDomain):Promise<any[]|null>{
  if(!(await repoCutoverOn(env,d)))return null;
  const c=await cfg(env);
  // 双存降级：仓库未就绪时回落 D1（镜像保证 D1 有数据），不再整页报错。
  if(!c||c.status!=="ready"||!c.repo_full_name)return null;
  try{return await repoListEntitiesInner(env,d,c);}catch{return null;}
}
async function repoListEntitiesInner(env:Env,d:RepoDomain,c:Config):Promise<any[]|null>{
  const key=c.repo_full_name+"|"+d+"|";
  // 影子索引的 commit 只要都等于分支头，就是同一份快照，不必再读一次分支头
  // （一次 readTree 是 3 个请求）。读影子索引失败不能拖垮读路径，退回全量读取。
  try{
    const at=(await env.DB.prepare("SELECT commit_sha FROM repo_shadow_index WHERE domain=?").bind(d).all<{commit_sha:string|null}>()).results||[];
    const shas=at.map(r=>r.commit_sha).filter((v):v is string=>!!v);
    if(shas.length&&shas.length===at.length&&shas.every(v=>v===shas[0])){
      const hit=entityCacheGet(key+shas[0]);
      if(hit)return hit.map(r=>({...r}));
    }
  }catch{}
  const x=await readTree(c,env),commitSha=String(x.commit.sha||"");
  const cached=commitSha?entityCacheGet(key+commitSha):null;
  if(cached)return cached.map(r=>({...r}));
  const now=Date.now(),out:Decoded=[];
  const entries:[string,string][]=[];
  for(const e of treeEntries(x.tr))if(entityPathOf(d,e.path))entries.push([e.path,e.sha]);
  for(const[path,sha]of entries.sort((l,r)=>(l[0]<r[0]?-1:l[0]>r[0]?1:0))){
    let text:string;
    try{text=await readBlobBySha(c,x,sha)}catch(e:any){if(e?.status===404)continue;throw e}
    const row=decodeRaw(d,path,text);
    if(!row)continue; // 坏文件跳过，不整表失败
    if(d==="memory"&&!aliveMemory(row.row,now))continue;
    out.push(row);
  }
  const repoRows=sortRows(d,out).map(r=>r.row);
  await mirrorManyToD1(env,d,repoRows);
  const rows=await mergeD1Rows(env,d,repoRows);
  if(commitSha)entityCacheSet(key+commitSha,rows);
  return rows.map(r=>({...r}));
}
// get 走 list 的同一份快照（一次 tree + 缓存内命中）：仓库被直接改过时以仓库为准，
// 影子索引只是 D1 的辅助表，可能落后于仓库。代价是一次 list，但同一 commit 上
// 第二次取就是纯内存；按 id 直取 blob 只能省掉第一次的那次遍历，却要多维护一条
// 索引与仓库不一致的路径，不值得。
export async function repoGetEntity(env:Env,d:RepoDomain,id:string):Promise<any|null|undefined>{
  if(!(await repoCutoverOn(env,d)))return undefined;
  const want=String(id??"");
  if(!want)return null;
  const rows=await repoListEntities(env,d);
  // 仓库不可用（双存降级）：返回 undefined，调用方回落 D1 老路。
  if(rows===null)return undefined;
  for(const row of rows){if(row.id===want)return row;if(sameId(String(row.id),want))return row}
  return null;
}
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
const MEMORY_FM_FIELDS=["id","title","scope","source","tags_json","version","created_at","updated_at","group_id","kind","agent_name","expires_at","supersedes_id","invalidated"];
export function encodeEntity(domain:RepoDomain,r:any){const id=String(r.id??r.agent_name??domain),s=safeId(id);if(domain==="memory"){const d=r.deleted_at==null?null:r.deleted_at,body=String(r.content||""),fields=d?{...pick(r,MEMORY_FM_FIELDS),deleted_at:d}:pick(r,MEMORY_FM_FIELDS);return{id,path:"memory/"+s+".md",version:Number(r.version||1),content:fm(fields,body)}};if(domain==="skill")return{id,path:"skills/"+s+".md",version:Number(r.version||1),content:fm(pick(r,["id","name","description","status","version","used_by","group_id","created_at","updated_at"]),String(r.content||""))};if(domain==="soul")return{id,path:"soul/"+s+"/index.md",version:Number(r.version||1),content:fm(pick(r,["id","agent_name","version","created_at","updated_at"]),String(r.content||r.soul||""))};if(domain==="agents")return{id,path:"agents/"+s+".json",version:1,content:JSON.stringify(pick(r,["id","name","description","note","status","group_id"]),null,2)+"\n"};throw bad("aggregate catalog domain",400)}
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
// ---- 双存镜像：仓库行 <-> D1 行 -------------------------------------------
// 记忆/Soul/Skill 双存（Roye 02:26）：非机密同步仓库，D1 保证独立可用。
// repoWrite/repoDelete 先落 D1 镜像再同步仓库，仓库不可用/含机密被拦截时
// 降级为只存 D1 并记审计，功能不报错；repoListEntities 读到仓库行后镜像
// 回 D1，仓库直改的内容也能在 D1 独立读到。镜像是尽力而为：唯一键冲突等
// 失败只吞掉自己，绝不拖垮主路径。
function mirrorNum(v:unknown,fallback:number){const n=typeof v==="number"?v:Number(v);return Number.isFinite(n)?n:fallback;}
function mirrorText(v:unknown,fallback=""){return typeof v==="string"?v:v==null?fallback:String(v);}
async function mirrorToD1(env:Env,d:RepoDomain,row:any):Promise<void>{
  try{
    const now=Date.now();
    if(d==="memory"){
      await env.DB.prepare(
        "INSERT INTO memories(id,title,scope,content,source,tags_json,version,created_at,updated_at,deleted_at,group_id,kind,agent_name,expires_at,supersedes_id,invalidated) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) "+
        "ON CONFLICT(id) DO UPDATE SET title=excluded.title,scope=excluded.scope,content=excluded.content,source=excluded.source,tags_json=excluded.tags_json,version=excluded.version,updated_at=excluded.updated_at,deleted_at=excluded.deleted_at,group_id=excluded.group_id,kind=excluded.kind,agent_name=excluded.agent_name,expires_at=excluded.expires_at,supersedes_id=excluded.supersedes_id,invalidated=excluded.invalidated WHERE excluded.updated_at>=memories.updated_at"
      ).bind(String(row.id),mirrorText(row.title,"未命名")||"未命名",mirrorText(row.scope,"全局")||"全局",mirrorText(row.content),mirrorText(row.source,"panel")||"panel",
        typeof row.tags_json==="string"?row.tags_json:"[]",Math.max(1,mirrorNum(row.version,1)),mirrorNum(row.created_at,now),mirrorNum(row.updated_at,now),
        row.deleted_at==null?null:mirrorNum(row.deleted_at,now),row.group_id??null,row.kind??null,row.agent_name??null,
        row.expires_at==null?null:mirrorNum(row.expires_at,0),row.supersedes_id??null,row.invalidated===true?1:mirrorNum(row.invalidated,0)).run();
    }else if(d==="soul"){
      const version=Math.max(1,mirrorNum(row.version,1));
      await env.DB.prepare(
        "INSERT INTO souls(id,agent_name,content,version,created_at,updated_at) VALUES(?,?,?,?,?,?) "+
        "ON CONFLICT(id) DO UPDATE SET agent_name=excluded.agent_name,content=excluded.content,version=excluded.version,updated_at=excluded.updated_at WHERE excluded.updated_at>=souls.updated_at"
      ).bind(String(row.id),mirrorText(row.agent_name,String(row.id)),mirrorText(row.content??row.soul),version,mirrorNum(row.created_at,now),mirrorNum(row.updated_at,now)).run();
      await env.DB.prepare(
        "INSERT INTO soul_versions(id,soul_id,version,content,source,actor,created_at,sort_order,status) VALUES(?,?,?,?,?,?,?,?,?) "+
        "ON CONFLICT(soul_id,version) DO UPDATE SET content=excluded.content"
      ).bind("sver_mirror_"+safeId(String(row.id))+"_"+version,String(row.id),version,mirrorText(row.content??row.soul),"panel","repo-sync",mirrorNum(row.updated_at,now),version,"active").run();
    }else if(d==="skill"){
      await env.DB.prepare(
        "INSERT INTO skills(id,name,description,source,content,status,version,used_by,group_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) "+
        "ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,source=excluded.source,content=excluded.content,status=excluded.status,version=excluded.version,used_by=excluded.used_by,group_id=excluded.group_id,updated_at=excluded.updated_at WHERE excluded.updated_at>=skills.updated_at"
      ).bind(String(row.id),mirrorText(row.name,String(row.id)),mirrorText(row.description),mirrorText(row.source),mirrorText(row.content),
        mirrorText(row.status,"enabled")||"enabled",mirrorText(row.version),mirrorText(row.used_by),row.group_id??null,
        mirrorNum(row.created_at,now),mirrorNum(row.updated_at,now)).run();
    }
  }catch{}
}
async function mirrorManyToD1(env:Env,d:RepoDomain,rows:any[]):Promise<void>{
  if(d!=="memory"&&d!=="soul"&&d!=="skill")return;
  for(const row of rows)await mirrorToD1(env,d,row);
}
async function deleteMirrorFromD1(env:Env,d:RepoDomain,id:string):Promise<void>{
  try{
    if(d==="memory")await env.DB.prepare("UPDATE memories SET deleted_at=COALESCE(deleted_at,?) WHERE id=?").bind(Date.now(),id).run();
    else if(d==="soul"){await env.DB.prepare("DELETE FROM soul_versions WHERE soul_id=?").bind(id).run();await env.DB.prepare("DELETE FROM souls WHERE id=?").bind(id).run();}
    else if(d==="skill")await env.DB.prepare("DELETE FROM skills WHERE id=?").bind(id).run();
  }catch{}
}
export async function repoWrite(env:Env,d:RepoDomain,row:any,actor="system"){
  // 双存：先落 D1 镜像（独立可用），再同步仓库；仓库未就绪/只读/含机密/
  // 网络失败时降级为只存 D1 并记审计，不把功能打成报错。
  await mirrorToD1(env,d,row);
  const c=await cfg(env);
  if(!c||c.status!=="ready"||!c.repo_full_name){await log(env,actor,"write","d1_only:"+(c?.status||"unconfigured"),d,String(row?.id??""));return "d1-only";}
  try{
    const x=encodeEntity(d,d==="memory"?memoryEntityRow(row):row),t=await readTree(c,env),m=await mergeManifest(c,t,d,{[x.id]:{path:x.path,sha256:await sha(x.content),version:x.version}}),w=await commit(c,env,{[x.path]:x.content,"manifest.json":m},"openmos("+d+"): update "+x.id+" actor="+actor,t);
    await shadow(env,d,x.id,x.path,x.content,w.commit,x.version);
    await log(env,actor,"write","ok",d,x.id,w.commit);
    return w.commit;
  }catch(e:any){
    await log(env,actor,"write","d1_only:"+(e?.code||"repository_error"),d,String(row?.id??""));
    return "d1-only";
  }
}
export async function repoDelete(env:Env,d:RepoDomain,id:string,actor="system"){
  await deleteMirrorFromD1(env,d,id);
  const c=await cfg(env);
  if(!c||c.status!=="ready"||!c.repo_full_name){await log(env,actor,"delete","d1_only:"+(c?.status||"unconfigured"),d,id);return "d1-only";}
  try{
    const fallback=d==="memory"?"memory/"+safeId(id)+".md":d==="soul"?"soul/"+safeId(id)+"/index.md":d==="skill"?"skills/"+safeId(id)+".md":d+"/"+safeId(id)+".json";
    const old=(await env.DB.prepare("SELECT path FROM repo_shadow_index WHERE domain=? AND entity_id=?").bind(d,id).first<{path:string}>())?.path||fallback;
    const tomb="trash/"+d+"/"+safeId(id)+"-"+Date.now()+".json",text=JSON.stringify({id,domain:d,deleted_at:new Date().toISOString()},null,2)+"\n";
    const t=await readTree(c,env),m=await mergeManifest(c,t,d,{},[id]);
    const w=await commit(c,env,{[old]:null,[tomb]:text,"manifest.json":m},"openmos("+d+"): delete "+id+" actor="+actor,t);
    await env.DB.prepare("DELETE FROM repo_shadow_index WHERE domain=? AND entity_id=?").bind(d,id).run();
    await log(env,actor,"delete","ok",d,id,w.commit);
    return w.commit;
  }catch(e:any){
    await log(env,actor,"delete","d1_only:"+(e?.code||"repository_error"),d,id);
    return "d1-only";
  }
}
// 记忆导出只搬还没失效、没删除的行。deleted_at 软删除行留着墓碑，不必再导一次；
// invalidated 是被取代的历史版本。两者都留在 D1，导出文件与 manifest 结构不变。
// souls/skills 表没有 deleted_at 列（迁移 0010/0012），不能给它们加这个过滤，
// 否则 Soul/Skill 导出会在生产直接报 no such column。
//
// 写文件时补上 deleted_at / invalidated（memoryEntityRow）：编码是「行里有什么就
// 写什么」，这两列缺了，墓碑与失效行在切读后会解码成"活的"。导出与 repoWrite 都
// 走这一层，frontmatter 字段仍是原来那套、manifest 结构不变。
const MIGRATE_TABLES:Record<string,string>={memory:"memories",soul:"souls",skill:"skills",agents:"agents",groups:"groups",memory_groups:"memory_groups",apis:"apis"};
function migrateRows(env:Env,d:string){const table=MIGRATE_TABLES[d];const where=d==="memory"?" WHERE deleted_at IS NULL AND invalidated=0":"";return env.DB.prepare("SELECT * FROM "+table+where).all<any>();}
function memoryEntityRow(r:any){return{...r,deleted_at:r.deleted_at??null,invalidated:r.invalidated??0}}
// 一次导出的全部工作：1 次读分支头（3 个请求）＋ 1 次读旧 manifest（1）＋
// 必要时 3 个写请求（create tree / commit / PATCH ref）。上限 7 个请求，与条数无关。
// 失败时写一条 error 审计，审计自己失败也不覆盖原错误；成功审计与返回结构保持原样。
export async function migrateRepo(env:Env,d:string,actor:string,options:{prune?:boolean}={}){
  const c=await cfg(env);
  if(!c||c.status!=="ready"||!c.repo_full_name){const x=repoError(c?.status||"");throw bad(x.code,x.status,x.code)}
  if(!REPO_DOMAINS.includes(d as RepoDomain))throw bad("未知的记忆域，无法导出",400,"repository_unknown_domain");
  try{
    const rows=((await migrateRows(env,d))as any).results||[];
    const files:Record<string,string|null>={},entries:Record<string,any>={};
    const index:Array<{id:string;path:string;content:string;version:number}>=[];
    if(["groups","memory_groups","apis"].includes(d)){
      const path=d==="memory_groups"?"catalog/memory-groups.json":"catalog/"+d+".json";
      const content=JSON.stringify(rows.map((r:any)=>pick(r,["id","name","description","note","status","group_id"])),null,2)+"\n";
      files[path]=content;entries[d]={path,sha256:await sha(content),version:1};
    }else{
      for(const r of rows){
        const x=encodeEntity(d as RepoDomain,d==="memory"?memoryEntityRow(r):r);
        files[x.path]=x.content;
        entries[x.id]={path:x.path,sha256:await sha(x.content),version:x.version};
        index.push({id:x.id,path:x.path,content:x.content,version:x.version});
      }
    }
    const t=await readTree(c,env);
    // prune（双存同步专用）：D1 已删/失效的实体，仓库文件一并删，manifest
    // 同步摘除；普通导出不 prune，仓库直改内容不会被导出动作清掉。
    const prunedIds:string[]=[];
    if(options.prune&&(d==="memory"||d==="soul"||d==="skill")){
      const keep=new Set(Object.values(entries).map((e:any)=>e.path));
      for(const e of treeEntries(t.tr)){
        if(entityPathOf(d as RepoDomain,e.path)&&!keep.has(e.path))files[e.path]=null;
      }
      try{
        const manifestText=await readDataBlob(c,t,"manifest.json");
        const manifest=manifestText?JSON.parse(manifestText):null;
        for(const id of Object.keys(manifest?.entities?.[d]||{}))if(!(id in entries))prunedIds.push(id);
      }catch{}
    }
    if(!rows.length&&!prunedIds.length&&!Object.values(files).some(v=>v===null)){
      return{domain:d,count:0,files:0,commit_sha:null,unchanged:true};
    }
    files["manifest.json"]=await mergeManifest(c,t,d,entries,prunedIds);
    const w=await commit(c,env,files,"openmos("+d+"): migrate "+rows.length+" entities actor="+actor,t);
    await shadowMany(env,d,index.length?index:Object.entries(entries).map(([id,e]:any)=>({id,path:e.path,content:files[e.path]!,version:e.version})),w.commit);
    for(const id of prunedIds){
      try{await env.DB.prepare("DELETE FROM repo_shadow_index WHERE domain=? AND entity_id=?").bind(d,id).run();}catch{}
    }
    await log(env,actor,"migrate","ok",d,null,w.commit);
    return{domain:d,count:rows.length,files:Object.keys(files).length,commit_sha:w.commit,unchanged:w.unchanged,pruned:prunedIds.length};
  }catch(e:any){
    await logFailure(env,actor,"migrate",d,String(e?.code||"repository_error"));
    throw e;
  }
}
// 双存同步：D1 批量操作（智能录入/提案落地/批量打标/Soul 版本操作）之后把
// D1 现状同步到仓库（含删除剪枝）。仓库不可用时静默降级——D1 已保存，功能
// 不报错，下次同步或导出再补齐。
export async function syncDomainToRepo(env:Env,d:RepoDomain,actor:string):Promise<void>{
  if(!(await repoCutoverOn(env,d)))return;
  try{await migrateRepo(env,d,actor,{prune:true});}
  catch(e:any){await log(env,actor,"sync","d1_only:"+(e?.code||"repository_error"),d);}
}
// 双存后写路径不再被仓库状态整组拦下：repoWrite/repoDelete 自己降级为只写
// D1。保留导出兼容既有调用点，恒放行。
export async function repoWriteGate(_env:Env):Promise<Response|null>{return null;}
export async function cutoverDomains(env:Env):Promise<string[]>{
  const c=await cfg(env);
  try{
    const raw=JSON.parse(c?.cutover_domains_json||"[]");
    const names=Array.isArray(raw)?raw:Object.entries(raw||{}).filter(([,v])=>!!v).map(([k])=>k);
    // MCP 已回撤只存 D1：残留 mcp 标记一律过滤，不开启任何仓库域。
    return names.filter((d:unknown)=>d!=="mcp"&&d!=="mcp_servers"&&d!=="mcp_endpoints").map(String);
  }catch{return[]}
}
// 切读开关真正的判定在这个纯函数里：切读存成域名字符串数组是现在的写法，但面板
// 既读数组也读 {domain:true} 对象（还给 skills/souls 这类旧别名留了兜底）。
// MCP 已回撤为只存 D1（Roye 02:26），不再参与切读。
const CUTOVER_ALIASES:Record<string,RepoDomain>={memories:"memory",souls:"soul",skills:"skill"};
function cutoverOn(raw:unknown,d:RepoDomain):boolean{
  const has=(k:unknown)=>{const s=String(k??""),name=(CUTOVER_ALIASES[s]||s) as RepoDomain;return name===d};
  if(Array.isArray(raw))return raw.some(has);
  if(raw&&typeof raw==="object")return Object.entries(raw as Record<string,unknown>).some(([k,v])=>!!v&&has(k));
  return false;
}
export async function repoCutoverOn(env:Env,d:RepoDomain):Promise<boolean>{return cutoverOn(await cutoverDomains(env),d)}
// 一次性迁回（幂等）：仓库历史遗留 mcp/*.json 迁回 D1 mcp_servers。仓库文件
// 只有公开字段白名单（id/name/title/description/endpoint_url/transport/
// tags_json/category/summary/group_id/auth_type），密钥与运行态列本来就在
// D1、从未进仓库，迁回时不覆盖已有 D1 行（INSERT OR IGNORE 按 id/name 去重），
// 重复执行只会 skipped。触发：POST /api/repo-storage/restore-mcp，或每日检查
// 发现 cutover 残留 mcp 时自动跑一次并摘除标记。
export async function restoreMcpFromRepo(env:Env,actor="system"){
  const c=await cfg(env);
  if(!c||c.status!=="ready"||!c.repo_full_name){const x=repoError(c?.status||"");throw bad(x.code,x.status,x.code)}
  const x=await readTree(c,env);
  const entries=treeEntries(x.tr).filter(e=>/^mcp\/[^/]+\.json$/.test(e.path));
  let restored=0,skipped=0;const errors:string[]=[];const now=Date.now();
  for(const entry of entries){
    try{
      const text=await readBlobBySha(c,x,entry.sha);
      const row=JSON.parse(text.replace(/^\uFEFF/,""));
      if(!row||typeof row!=="object"||!row.name||!row.endpoint_url){skipped++;continue}
      const id=typeof row.id==="string"&&row.id.trim()?row.id.trim():"mcp_"+safeId(String(row.name));
      const transport=["http","sse","stdio"].includes(row.transport)?row.transport:"http";
      const authType=["none","bearer","oauth"].includes(row.auth_type)?row.auth_type:"none";
      const tagsJson=typeof row.tags_json==="string"?row.tags_json:Array.isArray(row.tags)?JSON.stringify(row.tags):"[]";
      const res=await env.DB.prepare(
        "INSERT OR IGNORE INTO mcp_servers (id,name,title,description,endpoint_url,transport,auth_type,tags_json,category,summary,summary_source,status,version,ttl_seconds,snapshot_status,content_hash,ai_status,created_at,updated_at,group_id) "+
        "VALUES (?,?,?,?,?,?,?,?,?,?,?,'active',1,86400,'none','','pending',?,?,?)"
      ).bind(
        id,String(row.name),String(row.title||row.name),String(row.description||""),String(row.endpoint_url),
        transport,authType,tagsJson,String(row.category||""),
        row.summary?String(row.summary):null,row.summary?"human":null,
        mirrorNum(row.created_at,now),mirrorNum(row.updated_at,now),row.group_id?String(row.group_id):null
      ).run();
      if((res.meta?.changes||0)>0)restored++;else skipped++;
    }catch(e:any){errors.push(entry.path+": "+(e?.message||String(e)))}
  }
  try{await env.DB.prepare("DELETE FROM repo_shadow_index WHERE domain='mcp'").run();}catch{}
  // 摘除 cutover 残留 mcp 项（数组与对象两种存法都处理）。
  try{
    const raw=JSON.parse(c.cutover_domains_json||"[]");
    let next:unknown=null;
    if(Array.isArray(raw)&&raw.some((d:unknown)=>d==="mcp"||d==="mcp_servers"||d==="mcp_endpoints")){
      next=raw.filter((d:unknown)=>d!=="mcp"&&d!=="mcp_servers"&&d!=="mcp_endpoints");
    }else if(raw&&typeof raw==="object"&&("mcp" in raw||"mcp_servers" in raw||"mcp_endpoints" in raw)){
      next={...raw};delete (next as any).mcp;delete (next as any).mcp_servers;delete (next as any).mcp_endpoints;
    }
    if(next!==null)await env.DB.prepare("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1").bind(JSON.stringify(next)).run();
  }catch{}
  await log(env,actor,"restore_mcp","ok","mcp",null,String(x.commit?.sha||""));
  return{found:entries.length,restored,skipped,errors};
}
function cutoverHasMcp(raw:string|null|undefined):boolean{
  try{
    const v=JSON.parse(raw||"[]");
    if(Array.isArray(v))return v.some(d=>d==="mcp"||d==="mcp_servers"||d==="mcp_endpoints");
    return !!(v&&typeof v==="object"&&(v.mcp||v.mcp_servers||v.mcp_endpoints));
  }catch{return false}
}
export async function dailyRepoCheck(env:Env,now=Date.now()){
  const c=await cfg(env);
  if(!c)return;
  const due=!!c.repo_id&&(!c.last_checked_at||now-Date.parse(c.last_checked_at)>=86400000);
  if(due)await verify(c,env);
  // MCP 回撤迁回兜底：cutover 残留 mcp 且仓库就绪时自动迁回一次（幂等，
  // 成功后标记被摘除，不再重复跑；失败只记审计，下次每日检查再试）。
  const fresh=await cfg(env);
  if(fresh?.status==="ready"&&cutoverHasMcp(fresh.cutover_domains_json)){
    try{await restoreMcpFromRepo(env,"system");}
    catch(e:any){await logFailure(env,"system","restore_mcp","mcp",String(e?.code||"repository_error"));}
  }
  // 双存每日对账（与 verify 同频，每日一次）：先读仓库镜像/合并到 D1，再把
  // D1 现状同步回仓库（含剪枝），仓库不可用期间的 D1 改动由此补齐。失败只
  // 记审计，不重试风暴。
  if(due&&fresh?.status==="ready"){
    for(const d of ["memory","soul","skill"] as RepoDomain[]){
      if(!(await repoCutoverOn(env,d)))continue;
      await repoListEntities(env,d).catch(()=>null);
      await syncDomainToRepo(env,d,"system");
    }
  }
}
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
export async function handleRepoStorage(req:Request,env:Env,path:string,actor:string):Promise<Response|null>{if(!path.startsWith("/api/repo-storage"))return null;const c=await cfg(env);if(!c)return json({ok:false,error:"storage unavailable"},500);const m=req.method.toUpperCase(),read=async(n=4096)=>{const x=await readJsonLimited(req,n);return x.ok?x.value:null},put=(q:string,...v:(string|number|null)[])=>env.DB.prepare(q).bind(...v).run();if(path==="/api/repo-storage/status"&&m==="GET")return json({ok:true,status:c.status,repo_full_name:c.repo_full_name,shared_count:c.shared_count,shared_names:JSON.parse(c.shared_names_json||"[]"),last_checked_at:c.last_checked_at,last_error:c.last_error,install_url:c.app_slug?"https://github.com/apps/"+c.app_slug+"/installations/new":null,app_id:c.app_id,app_slug:c.app_slug,client_id:c.client_id,has_client_secret:!!c.client_secret_enc,github_login_configured:!!(c.client_id&&c.client_secret_enc),installation_id:c.installation_id,repo_id:c.repo_id,default_branch:c.default_branch,cutover_domains:await cutoverDomains(env)});if(path==="/api/repo-storage/app"&&m==="PUT"){const b:any=await read(16384),appId=b?.app_id==null?"":String(b.app_id).trim(),slug=b?.app_slug==null?null:String(b.app_slug).trim()||null,pem=typeof b?.private_key==="string"?b.private_key.trim():"",clientId=b?.client_id==null?undefined:String(b.client_id).trim()||null,clientSecret=typeof b?.client_secret==="string"?b.client_secret.trim():"";if(!/^\d{1,20}$/.test(appId))return json({ok:false,error:"请填写 GitHub App 的数字 App ID"},400);if(clientId&&clientId.length>128)return json({ok:false,error:"Client ID 太长"},400);if(clientSecret.length>256)return json({ok:false,error:"Client secret 太长"},400);const nextClientId=clientId===undefined?c.client_id:clientId;let nextSecretEnc=c.client_secret_enc;if(clientSecret){const sealedSecret=await sealString(vaultKeyOf(env),clientSecret);if(!sealedSecret)return json({ok:false,error:"VAULT_KEY unavailable"},500);nextSecretEnc=sealedSecret}if(!pem){if(!c.private_key_enc)return json({ok:false,error:"请填写 App 私钥"},400);await put("UPDATE repo_storage_config SET app_id=?,app_slug=?,client_id=?,client_secret_enc=?,status=CASE WHEN status='unconfigured' THEN 'app_configured' ELSE status END,last_error=NULL WHERE id=1",appId,slug,nextClientId,nextSecretEnc);return json({ok:true,status:"app_configured",private_key_kept:true,github_login_configured:!!(nextClientId&&nextSecretEnc)})}try{await appKey(pem)}catch(e:any){return json({ok:false,error:e.message},400)}const sealed=await sealString(vaultKeyOf(env),pem);if(!sealed)return json({ok:false,error:"VAULT_KEY unavailable"},500);await put("UPDATE repo_storage_config SET app_id=?,app_slug=?,private_key_enc=?,client_id=?,client_secret_enc=?,status='app_configured',last_error=NULL WHERE id=1",appId,slug,sealed,nextClientId,nextSecretEnc);return json({ok:true,status:"app_configured",private_key_kept:false,github_login_configured:!!(nextClientId&&nextSecretEnc)})}if(path==="/api/repo-storage/installations/refresh"&&m==="POST"){try{const xs=await gh(API+"/app/installations?per_page=100",undefined,{headers:{authorization:"Bearer "+await jwt(c,env)}}),installs:any[]=[];for(const x of Array.isArray(xs)?xs:[]){try{installs.push({id:x.id,installation_id:String(x.id),account:x.account?.login||null,account_type:x.target_type||null,repositories_url:x.repositories_url||null,repositories:await installationRepos(String(x.id),c,env)})}catch(e:any){installs.push({id:x.id,installation_id:String(x.id),account:x.account?.login||null,account_type:x.target_type||null,repositories_url:x.repositories_url||null,repositories:[],list_error:"这个安装下的仓库暂时读不到，请稍后再点「刷新」"})}}if(installs.length&&!c.repo_id)await put("UPDATE repo_storage_config SET status='installed_unselected' WHERE id=1");return json({ok:true,installations:installs})}catch(e:any){return json({ok:false,error:"读取 GitHub 安装失败，请稍后重试"},502)}}if(path==="/api/repo-storage/repository"&&m==="PUT"){const b:any=await read();if(!b?.installation_id||!b?.repo_id)return json({ok:false,error:"请选择要绑定的仓库"},400);await put("UPDATE repo_storage_config SET installation_id=?,repo_id=?,repo_full_name=NULL,status='installed_unselected' WHERE id=1",String(b.installation_id),String(b.repo_id));const status=await verify({...c,installation_id:String(b.installation_id),repo_id:String(b.repo_id)},env);return json({ok:status==="ready",status,...(status==="error"?{error:"绑定未完成，请确认仓库是私人仓库、应用已获得授权后重试"}:{})},status==="error"?502:200)}if(path==="/api/repo-storage/check"&&m==="POST"){if(!c.repo_id)return json({ok:false,error:"尚未绑定仓库"},409);const status=await verify(c,env);return json({ok:status==="ready",status,...(status==="error"?{error:"复检未通过，请确认应用授权与仓库可见性后重试"}:{})})}if(path==="/api/repo-storage/repository"&&m==="DELETE"){await put("UPDATE repo_storage_config SET installation_id=NULL,repo_id=NULL,repo_full_name=NULL,status=CASE WHEN app_id IS NULL THEN 'unconfigured' ELSE 'app_configured' END,shared_count=0,shared_names_json='[]',cutover_domains_json='[]' WHERE id=1");return json({ok:true})}if(path==="/api/repo-storage/cutover"&&m==="PUT"){const b:any=await read();if(!REPO_DOMAINS.includes(b?.domain))return json({ok:false,error:"unknown domain"},400);const old=await cutoverDomains(env),next=b.enabled?[...new Set([...old,b.domain])]:old.filter(x=>x!==b.domain);await put("UPDATE repo_storage_config SET cutover_domains_json=? WHERE id=1",JSON.stringify(next));return json({ok:true,cutover_domains:next})}if(path==="/api/repo-storage/restore-mcp"&&m==="POST"){try{return json({ok:true,...await restoreMcpFromRepo(env,actor)})}catch(e:any){const f=migrateFailure(e);return json(f.body,f.status)}}if(path==="/api/repo-storage/migrate"&&m==="POST"){const b:any=await read();try{return json({ok:true,...await migrateRepo(env,String(b?.domain),actor)})}catch(e:any){const f=migrateFailure(e);return json(f.body,f.status)}}return json({ok:false,error:"not found"},404)}
