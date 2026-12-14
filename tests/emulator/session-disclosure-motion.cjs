"use strict";
const assert=require("node:assert/strict");
async function runSessionDisclosureMotion(browser,{protectBrowser,base}){
 const context=await browser.newContext();
 await protectBrowser(context);
 try{
  const page=await context.newPage();
  await page.goto(base+"/tests/emulator/session-disclosure-motion.html");
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const theme of ["dark","light"]){
    if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)await page.getByRole("button",{name:"Тема",exact:true}).click();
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
     console.log("RELEASE_SESSIONS_"+kind.toUpperCase()+"_DISCLOSURE_MOTION_PASS "+width+"-"+theme);
    }
   }
  }
 }finally{await context.close();}
}
module.exports={runSessionDisclosureMotion};
