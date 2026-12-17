"use strict";
// Actual shared React hook/disclosure/header in real Chromium. Only the
// localhost transport module is stubbed; no remote provider or Firebase.
const assert=require("node:assert/strict");
async function runReplyIdentityBrowser(browser,{protectBrowser,base}){
 const context=await browser.newContext();
 await protectBrowser(context);
 let reads=0,releaseOld;
 const identity={version:"reflect.execution-identity.v1",author:"ai",model:"grok-4.3",promptVersion:"reflect.interaction.v1",
  policyVersion:"reflect.interaction-modes.v1",taskRole:"conversation",selection:"inherited",reasonCode:"account-or-safe-default",
  method:"support",settingsVersion:1,effectiveSettings:{interactionMode:"support",assistantRole:"mentor",responseTone:"supportive",
   responseDepth:"deep",empathyLevel:"high",addressForm:"ty",askClarifyingQuestions:true,recommendationsEnabled:false,recommendationFrequency:"rare"}};
 try{
  await context.route(url=>url.origin===base&&url.pathname==="/src/api/reflectRailwayService.js",route=>route.fulfill({
   contentType:"application/javascript",
   body:"export async function readRailwayReplyIdentity(session,message,opts){opts.assertCurrent();const value=await window.__qaReplyIdentity(message.id);opts.assertCurrent();return value;}"
  }));
  await context.exposeBinding("__qaReplyIdentity",async(_,id)=>{
   reads++;
   if(id.endsWith("1234567890"))await new Promise(resolve=>{releaseOld=resolve;});
   return identity;
  });
  const page=await context.newPage();
  await page.goto(base+"/tests/emulator/reply-identity-fixture.html");
  const latest=page.locator('[data-reflect-turn-id="assistant-source-9876543210"]');
  const old=page.locator('[data-reflect-turn-id="assistant-source-1234567890"]');
  await page.getByText("Последний ответ: Поддержка · Наставник",{exact:true}).waitFor();
  assert.equal(reads,1,"only one automatic latest check");
  const trigger=latest.getByRole("button",{name:"Reflect · Поддержка",exact:true});
  const panel=latest.locator(".reflect-reply-identity > .reflect-disclosure-content");
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const theme of ["dark","light"]){
    if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)await page.getByRole("button",{name:"Тема",exact:true}).click();
    await page.emulateMedia({reducedMotion:"no-preference"});
    const m=await trigger.evaluate(async el=>{
     const body=document.getElementById(el.getAttribute("aria-controls"));
     const sample=async()=>{const values=[],start=performance.now();while(performance.now()-start<440){await new Promise(r=>requestAnimationFrame(r));values.push(body.getBoundingClientRect().height);}return values;};
     const closed=body.getBoundingClientRect().height;
     el.click();const opening=await sample();el.click();const closing=await sample();
     el.click();await new Promise(r=>setTimeout(r,70));el.click();const reversal=await sample();
     return {closed,opening,closing,reversal};
    });
    const full=m.opening.at(-1);
    assert.ok(m.closed<1&&full>15&&m.opening.some(v=>v>1&&v<full-1),"verified identity opening interpolates "+JSON.stringify({closed:m.closed,full}));
    assert.ok(m.closing.some(v=>v>1&&v<full-1)&&m.closing.at(-1)<1&&m.reversal.at(-1)<1,"verified identity closes/reverses");
    await page.emulateMedia({reducedMotion:"reduce"});
    await trigger.focus();await page.keyboard.press("Space");
    assert.equal(await trigger.getAttribute("aria-expanded"),"true");
    assert.equal(await panel.getAttribute("aria-hidden"),"false");
    assert.equal(await panel.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
    await latest.getByText("Манера: Наставник · тон: Поддержка",{exact:true}).waitFor({state:"visible"});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),"no horizontal overflow");
    const geometry=await panel.locator(".reflect-detail-row").evaluateAll(rows=>rows.map(row=>{
     const a=row.querySelector(":scope > svg").getBoundingClientRect(),b=row.querySelector(":scope > .reflect-detail-row-content").getBoundingClientRect(),r=row.getBoundingClientRect();
     return {gap:b.left-a.right,fits:b.right<=r.right+1&&b.width>0,width:a.width};
    }));
    assert.ok(geometry.length>=8&&geometry.every(g=>Math.abs(g.gap-11)<=1&&Math.abs(g.width-17)<=1&&g.fits),"verified detail icon/text geometry "+JSON.stringify(geometry));
    await page.keyboard.press("Space");
    assert.equal(await panel.getAttribute("aria-hidden"),"true");
    assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
    console.log("SESSIONS_VERIFIED_IDENTITY_BROWSER_PASS "+width+"-"+theme);
    for(const [name,kind] of [["Reflect · режим не зафиксирован","legacy"],["Приватность и сохранение","privacy"]]){
     const toggle=page.getByRole("button",{name,exact:true});
     await page.emulateMedia({reducedMotion:"no-preference"});
     const motion=await toggle.evaluate(async el=>{
      const panel=document.getElementById(el.getAttribute("aria-controls"));
      const sample=async()=>{const values=[],start=performance.now();while(performance.now()-start<440){await new Promise(r=>requestAnimationFrame(r));values.push(panel.getBoundingClientRect().height);}return values;};
      const closed=panel.getBoundingClientRect().height;
      el.click();const opening=await sample();el.click();const closing=await sample();
      el.click();await new Promise(r=>setTimeout(r,65));el.click();const reversed=await sample();
      return {closed,opening,closing,reversed};
     });
     const height=motion.opening.at(-1);
     assert.ok(motion.closed<1&&height>15&&motion.opening.some(v=>v>1&&v<height-1),kind+" opening must interpolate");
     assert.ok(motion.closing.some(v=>v>1&&v<height-1)&&motion.closing.at(-1)<1&&motion.reversed.at(-1)<1,kind+" closing/reversal must interpolate");
     await page.emulateMedia({reducedMotion:"reduce"});
     await toggle.focus();await page.keyboard.press("Space");
     assert.equal(await toggle.getAttribute("aria-expanded"),"true");
     const region=page.locator("[id='"+await toggle.getAttribute("aria-controls")+"']");
     assert.equal(await region.getAttribute("aria-hidden"),"false");
     assert.equal(await region.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2));
     if(kind==="privacy"){
      assert.equal(await page.getByRole("textbox",{name:"Синтетический ввод"}).getAttribute("aria-describedby"),"reflect-session-send-privacy");
      assert.ok(await region.getByText("Передача в Grok",{exact:true}).isVisible());
     }
     await page.keyboard.press("Space");
     assert.equal(await region.getAttribute("aria-hidden"),"true");
     assert.equal(await toggle.evaluate(el=>document.activeElement===el),true);
     console.log("SESSIONS_"+kind.toUpperCase()+"_DISCLOSURE_MOTION_PASS "+width+"-"+theme);
    }
   }
  }
  assert.equal(reads,1);
  await old.getByRole("button",{name:"Reflect · Коучинг"}).click();
  await old.getByRole("button",{name:"Проверить сведения об ответе"}).click();
  for(let i=0;i<100&&!releaseOld;i++)await new Promise(r=>setTimeout(r,20));
  assert.equal(typeof releaseOld,"function");
  assert.equal(reads,2);
  await page.getByRole("button",{name:"Сменить владельца"}).click();
  releaseOld();
  await page.getByText("Последний ответ: режим не подтверждён",{exact:true}).waitFor();
  assert.equal(await page.getByText("Серверная запись подтверждена.",{exact:true}).count(),0);
  assert.equal(await page.getByRole("button",{name:"Reflect · Поддержка",exact:true}).count(),0);
  console.log("SESSIONS_VERIFIED_IDENTITY_STALE_OWNER_PASS");
 }finally{if(releaseOld)releaseOld();await context.close();}
}
module.exports={runReplyIdentityBrowser};
