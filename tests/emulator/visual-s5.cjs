"use strict";
// S5 bounded visual acceptance on the existing synthetic journal page.
// No new app implementation, no real data, no network or account operations.
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
async function runVisualS5(page){
 const originalViewport=page.viewportSize();
 assert.ok(originalViewport);
 const app=page.locator(".reflect-app");
 const originalTheme=await app.getAttribute("data-theme");
 assert.ok(["dark","light"].includes(originalTheme));
 const dir=process.env.CI==="true"&&process.env.RUNNER_TEMP
  ?path.join(process.env.RUNNER_TEMP,"reflect-s5-visual")
  :fs.mkdtempSync(path.join(os.tmpdir(),"reflect-s5-visual-"));
 fs.mkdirSync(dir,{recursive:true});
 async function theme(value){
  if(await app.getAttribute("data-theme")!==value){
   await page.getByRole("button",{name:value==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  }
  await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,value);
  const titleColor=await page.locator(".reflect-topbar-title").evaluate(el=>getComputedStyle(el).color);
  assert.equal(titleColor,value==="dark"?"rgb(235, 243, 255)":"rgb(24, 37, 58)",value+": immediate topbar title ink");
 }
 await page.emulateMedia({reducedMotion:"reduce"});
 for(const width of [1440,390]){
  const mobile=width===390;
  await page.setViewportSize({width,height:mobile?844:900});
  const dock=page.getByRole("navigation",{name:"Нижняя навигация"});
  const desktop=page.getByRole("navigation",{name:"Основные разделы"});
  const nav=mobile?dock:desktop;
  await nav.getByRole("button",{name:"Дневник",exact:true}).click();
  await page.getByRole("heading",{name:"Лента записей"}).waitFor();
  await page.locator(".reflect-journal-card p.whitespace-pre-wrap")
    .filter({hasText:"Synthetic alpha journal entry"}).first().waitFor();
  for(const mode of ["dark","light"]){
   await theme(mode);
   await page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   });
   const metrics=await page.evaluate(()=>{
    const root=document.querySelector(".reflect-app");
    const css=getComputedStyle(root);
    const dock=document.querySelector(".reflect-mobile-dock");
    const visible=el=>!!el&&el.getClientRects().length>0&&getComputedStyle(el).visibility!=="hidden";
    const buttons=[...dock.querySelectorAll("button")].map(el=>{
     const r=el.getBoundingClientRect();
     return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom,current:el.getAttribute("aria-current")==="page"};
    });
    const main=document.querySelector("#reflect-main");
    const rail=document.querySelector(".reflect-sidebar-scroll");
    const empty=document.querySelector(".reflect-session-history > .reflect-sidebar-empty");
    const history=empty?.parentElement;
    const footer=document.querySelector(".reflect-sidebar-footer");
    const emptyRect=empty?.getBoundingClientRect();
    const railRect=rail?.getBoundingClientRect();
    const historyRect=history?.getBoundingClientRect();
    const footerRect=footer?.getBoundingClientRect();
    const emptyReadable=!!(emptyRect&&railRect&&historyRect&&footerRect&&
     emptyRect.top>=Math.max(railRect.top,historyRect.top)-1&&
     emptyRect.bottom<=Math.min(railRect.bottom,historyRect.bottom,footerRect.top)+1);
    return {width:document.documentElement.clientWidth,overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
     bg:css.getPropertyValue("--reflect-bg").trim().toLowerCase(),ink:css.getPropertyValue("--reflect-ink").trim().toLowerCase(),
     dock:visible(dock),sidebar:visible(document.querySelector(".reflect-sidebar")),main:visible(main),
     reduced:matchMedia("(prefers-reduced-motion: reduce)").matches,
     rootTransition:css.transitionProperty,titleTransition:getComputedStyle(document.querySelector(".reflect-topbar-title")).transitionProperty,buttons,emptyReadable};
   });
   const label=width+"-"+mode;
   assert.ok(metrics.overflow<=2,label+": horizontal page overflow");
   assert.equal(metrics.main,true,label+": main visible");
   assert.equal(metrics.reduced,true,label+": reduced motion preference");
   assert.equal(metrics.rootTransition,"none",label+": root transitions disabled under reduced motion");
   assert.equal(metrics.titleTransition,"none",label+": title transitions disabled under reduced motion");
   assert.equal(metrics.bg,mode==="dark"?"#0a1020":"#f4f7fc",label+": background token");
   assert.equal(metrics.ink,mode==="dark"?"#ebf3ff":"#18253a",label+": text token");
   assert.equal(metrics.dock,mobile,label+": dock breakpoint");
   if(mobile){
    assert.equal(metrics.buttons.length,6,label+": six dock destinations");
    assert.equal(metrics.buttons.filter(b=>b.current).length,1,label+": single selected destination");
    assert.equal(await dock.getByRole("button",{name:"Дневник",exact:true}).getAttribute("aria-current"),"page");
    for(const b of metrics.buttons){
     assert.ok(b.w>=44&&b.h>=44,label+": 44px dock target");
     assert.ok(b.x>=-1&&b.right<=metrics.width+1&&b.y>=-1&&b.bottom<=845,label+": dock target in viewport");
    }
    assert.ok(Math.max(...metrics.buttons.map(b=>b.y))-Math.min(...metrics.buttons.map(b=>b.y))<=2,label+": dock stays on one row");
   }else {
    assert.equal(metrics.sidebar,true,label+": desktop sidebar visible");
    assert.equal(metrics.emptyReadable,true,label+": empty session history fully visible above footer");
   }
   await page.screenshot({path:path.join(dir,"diary-"+label+".png"),animations:"disabled",caret:"hide"});
   console.log("S5_VISUAL_DIARY_PASS "+label);
  }
 }
 // Exercise actual keyboard navigation, not merely static ARIA attributes.
 const skip=page.getByRole("link",{name:"Перейти к содержимому"});
 await skip.focus();
 await page.keyboard.press("Enter");
 await page.waitForFunction(()=>document.activeElement?.id==="reflect-main");
 // Check both directions without reduced motion as well: the topbar switches
 // background immediately, so its title must not inherit a transitioning ink.
 await page.emulateMedia({reducedMotion:"no-preference"});
 await theme("dark");
 await theme("light");
 await theme(originalTheme);
 await page.setViewportSize(originalViewport);
 await page.emulateMedia({reducedMotion:null});
 console.log("S5_TOPBAR_THEME_INK_PASS");
 console.log("S5_VISUAL_DIARY_MATRIX_COMPLETE");
}
module.exports={runVisualS5};
