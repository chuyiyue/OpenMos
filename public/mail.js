(function () {
  const C=window.HiveCommon, page=document.getElementById("page"), esc=C.escapeHtml;
  const settings="/settings/system/sources#agenda";
  const icon=id=>'<svg class="icon" aria-hidden="true"><use href="/icons.svg#icon-'+id+'"/></svg>';
  const add='<a href="'+settings+'">添加数据源</a>';
  const states={pending:"待同步",unauthorized:"未授权",reauth:"需重新授权",cooldown:"冷却中",limit:"已达上限，刷新继续",ok:"已同步",ready:"已授权",error:"同步失败",stopped:"已停损",reset:"游标失效，刷新重建"};
  function time(t) {
    if (!t) return "";
    const mins=Math.floor((Date.now()-t)/60000);
    return mins<1?"刚刚":mins<60?mins+" 分钟前":mins<1440?Math.floor(mins/60)+" 小时前":new Date(t).toLocaleDateString("zh-CN");
  }
  C.mount(page,`<section class="mail">
    <div class="mail-tools">
      <input type="search" maxlength="128" placeholder="搜索主题、发件人或摘要" aria-label="搜索邮件">
      <button class="ghost icon-btn" aria-label="刷新邮件" title="刷新邮件" data-refresh>${icon("refresh")}</button>
      <select aria-label="筛选邮箱"><option value="">全部邮箱</option></select>
      <button class="ghost" aria-pressed="false" data-filter="unread">未读</button>
      <button class="ghost" aria-pressed="false" data-filter="attachments">有附件</button>
    </div>
    <div class="mail-panes">
      <aside class="mail-sources"><div class="mail-loading"></div></aside>
      <section class="mail-list"><div class="mail-loading"></div></section>
      <article class="mail-reader"><div class="mail-empty">${icon("mail")}选择邮件阅读</div></article>
    </div></section>`);
  const el=s=>page.querySelector(s),root=el(".mail"),reader=el(".mail-reader"),list=el(".mail-list"),select=el("select");
  let source="",account="",offset=0,seq=0,detailSeq=0,timer,selected=0,busy=false;
  async function api(path,body) {
    const {data}=await C.api(body?"POST":"GET","/api/mail"+path,body);
    if (!data.ok) throw Error(data.error||"邮件请求失败");
    return data;
  }
  function warn(e){C.toast(e.message||"请求失败","danger");}
  async function open(m) {
    const n=++detailSeq;
    selected=m.id;
    root.classList.add("reading");
    list.querySelectorAll("[data-message]").forEach(b=>b.setAttribute("aria-current",String(+b.dataset.message===selected)));
    reader.innerHTML=`<button class="ghost mail-back">‹ 返回列表</button><h2>${esc(m.subject||"无主题")}</h2>
      <b>${esc(m.sender||m.sender_address)}</b><p>${esc(m.sender_address)} → ${esc(m.recipients||m.address)}</p>
      <small>${new Date(m.received).toLocaleString("zh-CN")}</small><div class="mail-body mail-loading"></div>`;
    el(".mail-back").onclick=()=>root.classList.remove("reading");
    reader.scrollTop=0;
    try {
      const d=await api("/"+m.id);
      if (n!==detailSeq) return;
      const body=el(".mail-body");
      body.classList.remove("mail-loading");
      body.innerHTML=d.attachments.map((a,i)=>`<a download href="/api/mail/${m.id}/attachments/${i}">${icon("clip")}${esc(a.name)} · ${Math.ceil(a.size/1024)} KB · ${esc(a.type)}</a>`).join("");
      if (d.html) {
        const frame=document.createElement("iframe");
        frame.title="邮件正文";
        frame.setAttribute("sandbox","");
        frame.referrerPolicy="no-referrer";
        frame.srcdoc=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"><style>body{margin:12px;overflow-wrap:anywhere;font:15px/1.7 system-ui}img{max-width:100%}</style>`+d.html;
        body.append(frame);
      } else {
        const pre=document.createElement("pre");
        pre.textContent=d.text;
        body.append(pre);
      }
    } catch(e) {if(n===detailSeq){el(".mail-body").remove();warn(e);load();}}
  }
  async function load() {
    const n=++seq,params=new URLSearchParams({source,account,offset,q:el("input").value});
    root.querySelectorAll('[data-filter][aria-pressed="true"]').forEach(b=>params.set(b.dataset.filter,"1"));
    const data=await api("?"+params);
    if(n!==seq||!root.isConnected)return;
    const {sources,accounts,messages}=data;
    el(".mail-sources").innerHTML='<button data-source="" class="ghost">统一收件箱</button>'+sources.map(s=>{
      const auth=s.kind==="outlook"&&["reauth","unauthorized"].includes(s.status);
      const until=s.cooldown>Date.now()?" · "+new Date(s.cooldown).toLocaleTimeString("zh-CN")+" 后重试":"";
      return `<div><button class="ghost" data-source="${esc(s.id)}">${esc(s.label)}</button>
        <small class="${s.status==="ok"?"good":auth||s.failures?"bad":""}">● ${states[s.status]||"待同步"} ${time(s.last_sync)}${until}</small>
        ${auth?'<button class="ghost" data-auth="'+esc(s.id)+'">授权 Outlook</button>':""}</div>`;
    }).join("")+(!sources.some(s=>s.kind==="outlook")?'<a href="'+settings+'">Outlook · 未授权</a>':"")+add;
    root.querySelectorAll("[data-source]").forEach(b=>{
      b.setAttribute("aria-pressed",String(source===b.dataset.source&&!account));
      b.onclick=()=>{source=b.dataset.source;account="";reset();};
    });
    root.querySelectorAll("[data-auth]").forEach(b=>b.onclick=()=>api("/authorize",{source:b.dataset.auth}).then(d=>location.assign(d.authorize_url)).catch(warn));
    select.innerHTML='<option value="">全部邮箱</option>'+accounts.map((a,i)=>`<option value="${i}" ${account===a.account_id&&source===a.source_id?"selected":""}>${esc(a.address)}</option>`).join("");
    select.onchange=()=>{const a=accounts[select.value];source=a?.source_id||"";account=a?.account_id||"";reset();};
    list.innerHTML=messages.map(m=>`<button class="mail-row" data-message="${m.id}" aria-current="${selected===m.id}">
      <span><time>${time(m.received)}</time><em>${esc(m.address)}</em></span>
      <strong>${m.is_read?"":"<i></i>"}${m.attachments?icon("clip"):""}${esc(m.sender||m.sender_address)}</strong>
      <span>${esc(m.subject||"无主题")}</span><small>${esc(m.snippet||m.sender_address)}</small></button>`).join("")||
      '<div class="mail-empty">暂无邮件'+add+'</div>';
    list.querySelectorAll("[data-message]").forEach((b,i)=>b.onclick=()=>open(messages[i]));
    for(const dir of [-1,1]) if(dir===1?data.more:offset>0){
      const b=document.createElement("button");b.className="ghost";b.textContent=dir===1?"下一页":"上一页";
      b.onclick=()=>{offset+=dir*30;list.scrollTop=0;load().catch(warn);};list.append(b);
    }
  }
  function reset(){offset=0;list.scrollTop=0;load().catch(warn);}
  async function refresh(manual) {
    if(busy||!root.isConnected)return;
    busy=el("[data-refresh]").disabled=true;
    try {
      const d=await api("/sync",{manual,source:manual?source:""});
      if(d.limited)C.toast("已达本轮来源上限，刷新继续");
      await load();
    } catch(e){warn(e);} finally {busy=false;root.querySelector("[data-refresh]").disabled=false;}
  }
  el("input").oninput=()=>{clearTimeout(timer);timer=setTimeout(reset,250);};
  el("[data-refresh]").onclick=()=>refresh(true);
  root.querySelectorAll("[data-filter]").forEach(b=>b.onclick=()=>{b.setAttribute("aria-pressed",String(b.getAttribute("aria-pressed")!=="true"));reset();});
  load().then(()=>refresh(false)).catch(warn);
})();
