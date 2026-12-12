"use strict";
// Actual history review component; only synthetic localhost consent/preview transports.
// No Firebase mutation, provider request or real data.
const assert=require("node:assert/strict");
async function runHistoryModeChoiceBrowser(browser,{protectBrowser,base}){
 const context=await browser.newContext();await protectBrowser(context);
 let lists=0;const previews=[];
 const sourceId="synthetic-session",grantId="synthetic-grant-000001",digest="a".repeat(64),excerpt="Синтетическая выдержка";
 const message="Просто хочу выговориться, без советов";
 const scripts={
  contextConsentService:"export const CONTEXT_SCOPE='session-turns';export async function requestContextConsent(cmd,opts){opts.assertCurrent();const r=await window.__qaHistoryConsent(cmd);opts.assertCurrent();return r;}",
  sessionMemoryPreviewService:"export const sessionMemoryPreviewUiEnabled=true;export async function requestSessionMemoryPreview(cmd,opts){opts.assertCurrent();const r=await window.__qaHistoryPreview(cmd);opts.assertCurrent();return r;}",
  sessionMemoryReplyService:"export const sessionMemoryReplyUiEnabled=true;"
 };
 try{
  await context.route(url=>url.origin===base&&Object.keys(scripts).some(k=>url.pathname==="/src/api/"+k+".js"),route=>{
   const key=new URL(route.request().url()).pathname.split("/").at(-1).replace(".js","");
   return route.fulfill({contentType:"application/javascript",body:scripts[key]});
  });
  await context.exposeBinding("__qaHistoryConsent",async(_,cmd)=>{
   assert.deepEqual(cmd,{action:"list"});lists++;
   return {grants:[{sourceId,grantId,scope:"session-turns",expiresAtMs:Date.now()+600000}]};
  });
  await context.exposeBinding("__qaHistoryPreview",async(_,cmd)=>{
   previews.push(cmd);assert.equal(cmd.sourceId,sourceId);assert.equal(cmd.grantId,grantId);
   return {requestId:cmd.requestId,approvalDigest:digest,turns:[{sourceTurnId:"u1",role:"user",content:excerpt}],totalBytes:50,truncated:false};
  });
  const page=await context.newPage();await page.goto(base+"/tests/emulator/history-mode-choice-fixture.html");
  const review=page.getByLabel("Просмотр истории перед отправкой");
  const lookup=review.getByRole("button",{name:"Проверить разрешение",exact:true});
  const inspect=review.getByRole("button",{name:"Посмотреть до четырёх реплик"});
  const alternative=review.getByRole("button",{name:"Сменить для ответа и отправить с историей"});
  const keep=review.getByRole("button",{name:"Оставить режим и отправить с историей"});
  const region=review.locator(".reflect-mode-suggestion-region");
  const toggle=page.getByRole("button",{name:"Режим QA"});
  const sent=async()=>JSON.parse(await page.locator('[data-qa="sent"]').textContent());
  const reset=()=>page.getByRole("button",{name:"Новый тест"}).click();
  async function prepare(){
   const l=lists,n=previews.length;
   await lookup.click();await inspect.click();await review.getByText(excerpt,{exact:true}).waitFor();
   assert.equal(await alternative.count(),0,"no advisory send before review");
   await review.getByRole("checkbox",{name:/Я ознакомился/}).check();
   await alternative.waitFor();assert.equal(await alternative.isDisabled(),true);assert.equal(await keep.isDisabled(),true);
   await review.getByRole("checkbox",{name:/Я отдельно разрешаю/}).check();
   assert.equal(await alternative.isEnabled(),true);assert.equal(await keep.isEnabled(),true);
   assert.equal(lists,l+1);assert.equal(previews.length,n+1);assert.equal((await sent()).length,0);
   return previews.at(-1);
  }
  async function samples(){
   await region.evaluate(el=>{window.__qaHistoryMotion=new Promise(resolve=>{
    const values=[],start=performance.now();const tick=()=>{values.push(el.getBoundingClientRect().height);if(performance.now()-start<650)requestAnimationFrame(tick);else resolve(values);};tick();
   });});
   await toggle.click();return page.evaluate(()=>window.__qaHistoryMotion);
  }
  await lookup.waitFor();assert.equal(lists,0);assert.equal(previews.length,0);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const theme of ["dark","light"]){
    if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)await page.getByRole("button",{name:"Тема",exact:true}).click();
    await page.emulateMedia({reducedMotion:"reduce"});await reset();const preview=await prepare();
    await page.emulateMedia({reducedMotion:"no-preference"});
    const closing=await samples(),opening=await samples(),full=opening.at(-1);
    assert.ok(full>15&&opening.some(v=>v>1&&v<full-1),"opening interpolates");
    assert.ok(closing.at(-1)<1&&closing.some(v=>v>1&&v<full-1),"closing interpolates");
    await toggle.click();await page.waitForTimeout(70);await toggle.click();
    await page.waitForFunction(()=>document.querySelector(".reflect-mode-suggestion-region").getBoundingClientRect().height>15);
    await page.emulateMedia({reducedMotion:"reduce"});
    assert.equal(await region.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),"no page overflow");
    assert.equal(await alternative.evaluate(el=>{const r=el.getBoundingClientRect(),p=el.closest(".reflect-mode-suggestion").getBoundingClientRect(),s=el.querySelector("span").getBoundingClientRect();return r.width>0&&r.left>=p.left-1&&r.right<=p.right+1&&s.right<=r.right+1;}),true,"switch fits");
    await alternative.focus();await page.keyboard.press("Enter");
    await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-qa="sent"]').textContent).length===1);
    const expected={sourceId,message,requestId:preview.requestId,approvedDigest:digest,grantId,confirmed:true,suggestedMode:"support"};
    assert.deepEqual(await sent(),[expected]);assert.equal(await page.locator('[data-qa="mode"]').textContent(),"coach");
    assert.equal(await inspect.isDisabled(),true);assert.equal(await keep.count(),0);
    await reset();const second=await prepare();await keep.click();
    const {suggestedMode,...kept}=expected;
    assert.deepEqual(await sent(),[{...kept,requestId:second.requestId}]);
    assert.equal(await inspect.isDisabled(),true);
    console.log("HISTORY_MODE_CHOICE_BROWSER_PASS "+width+"-"+theme);
   }
  }
  await reset();await prepare();await page.getByRole("textbox",{name:"Черновик QA"}).fill("Изменённый вопрос");
  await review.getByText(excerpt,{exact:true}).waitFor({state:"hidden"});
  assert.equal(await inspect.isDisabled(),true);assert.equal((await sent()).length,0);
  console.log("HISTORY_MODE_CHOICE_STALE_DRAFT_PASS");
 }finally{await context.close();}
}
module.exports={runHistoryModeChoiceBrowser};
