import {startServer,resolveCore} from "./layout-harness.mjs";
import {createRequire} from "node:module";
import assert from "node:assert/strict";
const {chromium}=createRequire(import.meta.url)(resolveCore());
const browser=await chromium.launch({executablePath:"/usr/bin/chromium",args:["--no-sandbox"]});
const server=await startServer();
const now=Date.now();
const sources=["工作邮箱","项目协作","Outlook"].map((label,i)=>({label,id:String(i),kind:i===2?"outlook":"cloudmail",status:i===2?"unauthorized":"ok",last_sync:i===2?null:now-120000}));
const messages=["本周设计评审","资料清单已更新","春季活动排期","周五会议纪要","新版使用指南","项目周报","阅读计划"].map((subject,i)=>({
  id:i+1,source_id:String(i%2),subject,address:i%2?"studio@example.test":"team@example.test",
  sender:["林晓","开放实验室","设计小组"][i%3],sender_address:"sender@example.test",received:now-60000*(3+i*17),
  is_read:i>1,attachments:i%2?0:1,snippet:["本次评审将讨论移动端的布局和配色方案","项目目录中已补充最新版本的设计稿","请核对下周的场地和时间安排"][i%3]
}));
try {
  for(const width of [1280,390]) for(const theme of ["light","dark"]) {
    const page=await browser.newPage({viewport:{width,height:width===390?844:900},colorScheme:theme});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addInitScript(t=>localStorage.setItem("openmos-theme",t),theme);
    await page.route("**/api/mail**",r=>r.fulfill({json:{ok:true,sources,accounts:[],messages,
      text:"大家好，\n\n本次评审将讨论移动端的布局和配色方案。请提前查看附件，我们周三见。",attachments:[{name:"设计草案.pdf",size:131072,type:"application/pdf"}]}}));
    await page.goto("http://127.0.0.1:"+server.address().port+"/mail");
    await page.locator(".mail-row").first().waitFor({timeout:4000});
    await page.waitForTimeout(420);
    const shot=async suffix=>{
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector(".mail").scrollWidth<=document.querySelector(".mail").clientWidth+1));
      await page.screenshot({path:"shots-mail-p1/"+width+"-"+theme+suffix+".jpg",quality:82});
    };
    if(width===390)await shot("-list");
    await page.locator(".mail-row").first().click();
    await page.locator(".mail-body pre").waitFor({timeout:3000});
    await shot("");
    if(width===390){await page.locator(".mail-back").click();assert(await page.locator(".mail-list").isVisible());}
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally {await browser.close();server.close();}
