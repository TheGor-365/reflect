"use strict";
const assert=require("node:assert/strict");
// Actual derived cards, not reconstructed UI. Only verification transport is
// replaced; no real user data, provider dispatch or intentional writes.
async function runDerivedIdentityBrowser(browser,{protectBrowser,base}){
 const context=await browser.newContext();await protectBrowser(context);
 const reads=[];
 const identity={version:"reflect.execution-identity.v1",author:"ai",model:"grok-4.3",
  promptVersion:"reflect.interaction.v1",policyVersion:"reflect.interaction-modes.v1",
  taskRole:"conversation",selection:"inherited",reasonCode:"account-or-safe-default",
  method:"support",settingsVersion:1,effectiveSettings:{interactionMode:"support",assistantRole:"mentor",
   responseTone:"supportive",responseDepth:"deep",empathyLevel:"high",addressForm:"ty",
   askClarifyingQuestions:true,recommendationsEnabled:false,recommendationFrequency:"rare"}};
 const expected=["synthetic-derived-session","assistant-source-1234567890","synthetic-owner"];
 try{
  await context.route(url=>url.origin===base&&url.pathname==="/src/api/reflectRailwayService.js",
   route=>route.fulfill({contentType:"application/javascript",body:
   "export async function readRailwayReplyIdentity(session,message,opts){opts.assertCurrent();const value=await window.__qaDerivedIdentity(session,message.id,opts.expectedOwner);opts.assertCurrent();return value;}"}));
  await context.exposeBinding("__qaDerivedIdentity",async(_,session,id,owner)=>{
   reads.push([session,id,owner]);return identity;
  });
  const page=await context.newPage();
  for(const view of ["diary","recommendations","goals","dashboard","mindspace","journey","chronology"]){
   const before=reads.length;
   await page.setViewportSize({width:1440,height:900});
   await page.emulateMedia({reducedMotion:"reduce"});
   await page.goto(base+"/tests/emulator/derived-identity-fixture.html?view="+view);
   if(view==="mindspace")await page.getByRole("button",{name:/Идея AI: Проверить вариант/}).click();
   if(view==="journey"){
    await page.getByRole("button",{name:/Сообщение: Синтетический вопрос/}).click();
    assert.equal(await page.getByRole("button",{name:/Исходный ответ ·/}).count(),0);
    await page.getByRole("button",{name:/Сообщение: Синтетический ответ/}).click();
   }
   const unverified=page.getByRole("button",{name:"Исходный ответ · Reflect · Коучинг",exact:true});
   await unverified.waitFor();
   assert.equal(reads.length,before,view+" does not read on mount or selection");
   await unverified.click();
   await page.getByRole("button",{name:"Проверить сведения об ответе",exact:true}).click();
   const trigger=page.getByRole("button",{name:"Исходный ответ · Reflect · Поддержка",exact:true});
   await trigger.waitFor();
   assert.deepEqual(reads.slice(before),[expected],view+" verifies exactly the canonical source");
   const card=trigger.locator(".."),panel=card.locator(":scope > .reflect-disclosure-content");
   await panel.getByText("Серверная запись подтверждена.",{exact:true}).waitFor();
   await panel.getByText(/Сведения относятся к исходному ответу/).waitFor();
   await trigger.click();
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:900});
    for(const theme of ["dark","light"]){
     if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)
      await page.getByRole("button",{name:"Тема",exact:true}).click();
     await page.emulateMedia({reducedMotion:"no-preference"});
     const motion=await trigger.evaluate(async el=>{
      const body=document.getElementById(el.getAttribute("aria-controls"));
      const sample=async()=>{const values=[],start=performance.now();while(performance.now()-start<600){
       await new Promise(r=>requestAnimationFrame(r));values.push(body.getBoundingClientRect().height);
      }return values;};
      const closed=body.getBoundingClientRect().height;
      el.click();const opening=await sample();el.click();const closing=await sample();
      el.click();await new Promise(r=>setTimeout(r,70));el.click();const reversal=await sample();
      return {closed,opening,closing,reversal};
     });
     const full=motion.opening.at(-1),label=view+" "+width+"-"+theme;
     assert.ok(motion.closed<1&&full>15&&motion.opening.some(v=>v>1&&v<full-1),label+" opening interpolates");
     assert.ok(motion.closing.some(v=>v>1&&v<full-1)&&motion.closing.at(-1)<1&&motion.reversal.at(-1)<1,label+" closing/reversal");
     await page.emulateMedia({reducedMotion:"reduce"});
     await trigger.focus();await page.keyboard.press("Space");
     assert.equal(await panel.getAttribute("aria-hidden"),"false");
     assert.equal(await panel.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),label+" no document overflow");
     const geometry=await panel.locator(".reflect-detail-row").evaluateAll(rows=>rows.map(row=>{
      const a=row.querySelector(":scope > svg").getBoundingClientRect(),b=row.querySelector(":scope > .reflect-detail-row-content").getBoundingClientRect(),r=row.getBoundingClientRect();
      return {gap:b.left-a.right,width:a.width,fits:b.right<=r.right+1&&b.width>0};
     }));
     assert.ok(geometry.length>=8&&geometry.every(g=>Math.abs(g.gap-11)<=1&&Math.abs(g.width-17)<=1&&g.fits),label+" icon/text geometry "+JSON.stringify(geometry));
     await page.keyboard.press("Space");
     assert.equal(await panel.getAttribute("aria-hidden"),"true");
     assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
     console.log("DERIVED_SOURCE_IDENTITY_BROWSER_PASS "+label);
    }
   }
   assert.equal(reads.length,before+1,view+" no automatic fanout");
   if(view==="recommendations"){
    await page.getByRole("button",{name:"Обсудить или принять",exact:true}).click();
    assert.deepEqual(JSON.parse(await page.getByTestId("destination").textContent()),expected.slice(0,2));
   }
   await page.getByRole("button",{name:"Изменить источник",exact:true}).click();
   await trigger.waitFor({state:"hidden"});
   assert.equal(await page.getByText("Серверная запись подтверждена.",{exact:true}).count(),0);
   await page.getByRole("button",{name:"Сменить владельца",exact:true}).click();
   assert.equal(await page.getByText("Серверная запись подтверждена.",{exact:true}).count(),0);
   assert.equal(reads.length,before+1);
   console.log("DERIVED_SOURCE_IDENTITY_STALE_PASS "+view);
  }
 }finally{await context.close();}
}
module.exports={runDerivedIdentityBrowser};
