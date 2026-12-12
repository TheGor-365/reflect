"use strict";
const assert=require("node:assert/strict");
// Actual library and shared history/filter/identity components; isolated
// localhost verification transport only. No Firebase write or model call.
async function runMixedIdentityBrowser(browser,{protectBrowser,base}){
 const context=await browser.newContext();await protectBrowser(context);
 const reads=[];
 const identity=method=>({version:"reflect.execution-identity.v1",author:"ai",model:"grok-4.3",
  promptVersion:"reflect.interaction.v1",policyVersion:"reflect.interaction-modes.v1",
  taskRole:"conversation",selection:"inherited",reasonCode:"account-or-safe-default",method,
  settingsVersion:1,effectiveSettings:{interactionMode:method,assistantRole:"mentor",responseTone:"supportive",
   responseDepth:"deep",empathyLevel:"high",addressForm:"ty",askClarifyingQuestions:true,
   recommendationsEnabled:false,recommendationFrequency:"rare"}});
 try{
  await context.route(url=>url.origin===base&&url.pathname==="/src/api/reflectRailwayService.js",
   route=>route.fulfill({contentType:"application/javascript",body:
    "export async function readRailwayReplyIdentity(session,message,opts){opts.assertCurrent();const value=await window.__qaMixedIdentity(message.id);opts.assertCurrent();return value;}"}));
  await context.exposeBinding("__qaMixedIdentity",async(_,id)=>{
   reads.push(id);return identity(id.endsWith("1234567890")?"analytic":"support");
  });
  const page=await context.newPage();await page.goto(base+"/tests/emulator/mixed-identity-fixture.html");
  const trigger=page.locator(".reflect-reply-history > .reflect-disclosure-trigger");
  const panel=page.locator(".reflect-reply-history > .reflect-disclosure-content");
  const latest=page.locator(".reflect-session-source-identity > .reflect-reply-identity");
  await trigger.waitFor();assert.equal(reads.length,0,"mount does not verify any answer");
  await latest.getByRole("button",{name:"Исходный ответ · Reflect · Коучинг",exact:true}).click();
  await latest.getByRole("button",{name:"Проверить сведения об ответе",exact:true}).click();
  await page.getByRole("button",{name:"Режимы ответов: подтверждено 1 из 3",exact:true}).waitFor();
  await latest.getByRole("button",{name:"Исходный ответ · Reflect · Поддержка",exact:true}).click();
  assert.deepEqual(reads,["assistant-source-9876543210"]);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const theme of ["dark","light"]){
    if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)await page.getByRole("button",{name:"Тема",exact:true}).click();
    await page.emulateMedia({reducedMotion:"no-preference"});
    const m=await trigger.evaluate(async el=>{
     const body=document.getElementById(el.getAttribute("aria-controls"));
     const sample=async()=>{const values=[],start=performance.now();while(performance.now()-start<600){await new Promise(r=>requestAnimationFrame(r));values.push(body.getBoundingClientRect().height);}return values;};
     const closed=body.getBoundingClientRect().height;
     el.click();const opening=await sample();el.click();const closing=await sample();
     el.click();await new Promise(r=>setTimeout(r,70));el.click();const reversal=await sample();
     return {closed,opening,closing,reversal};
    });
    const full=m.opening.at(-1);
    assert.ok(m.closed<1&&full>15&&m.opening.some(v=>v>1&&v<full-1),"history opens smoothly");
    assert.ok(m.closing.at(-1)<1&&m.closing.some(v=>v>1&&v<full-1)&&m.reversal.at(-1)<1,"history closes and reverses");
    await page.emulateMedia({reducedMotion:"reduce"});
    await trigger.focus();await page.keyboard.press("Space");
    assert.equal(await panel.getAttribute("aria-hidden"),"false");
    assert.equal(await panel.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),"no horizontal page overflow");
    const filter=panel.getByRole("combobox",{name:"Фильтр предыдущих ответов"});
    await filter.click();await panel.getByRole("option",{name:"Не подтверждены",exact:true}).click();
    assert.equal(await panel.locator(".reflect-reply-history-entry").count(),2);
    await filter.click();await panel.getByRole("option",{name:"Все предыдущие ответы",exact:true}).click();
    assert.equal(reads.length,1,"filtering never verifies");
    await trigger.focus();await page.keyboard.press("Space");
    assert.equal(await panel.getAttribute("aria-hidden"),"true");
    assert.equal(await trigger.evaluate(el=>document.activeElement===el),true);
    console.log("LIBRARY_MIXED_IDENTITY_BROWSER_PASS "+width+"-"+theme);
   }
  }
  await trigger.click();
  const old=panel.locator(".reflect-reply-history-entry").filter({hasText:"Ответ 1 из 3"});
  await old.getByRole("button",{name:"Исходный ответ · Reflect · Аналитика",exact:true}).click();
  await old.getByRole("button",{name:"Проверить сведения об ответе",exact:true}).click();
  await page.getByRole("button",{name:"Режимы ответов: подтверждено 2 из 3",exact:true}).waitFor();
  assert.deepEqual(reads,["assistant-source-9876543210","assistant-source-1234567890"]);
  const filter=panel.getByRole("combobox",{name:"Фильтр предыдущих ответов"});
  await filter.click();await panel.getByRole("option",{name:"Аналитика",exact:true}).click();
  assert.equal(await panel.locator(".reflect-reply-history-entry").count(),1);
  await page.getByRole("button",{name:"Изменить источник",exact:true}).click();
  await page.getByRole("button",{name:"Режимы ответов: подтверждено 1 из 3",exact:true}).waitFor();
  assert.equal(await panel.getByText("Аналитика: 1",{exact:true}).count(),0);
  assert.equal(await panel.locator(".reflect-reply-history-entry").count(),2);
  await page.getByRole("button",{name:"Сменить владельца",exact:true}).click();
  assert.equal(await page.getByText("Поддержка: 1",{exact:true}).count(),0);
  assert.equal(await page.locator(".reflect-reply-history").count(),0);
  assert.equal(reads.length,2);
  console.log("LIBRARY_MIXED_IDENTITY_STALE_SOURCE_OWNER_PASS");
 }finally{await context.close();}
}
module.exports={runMixedIdentityBrowser};
