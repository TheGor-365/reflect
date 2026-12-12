"use strict";
// Real Chromium with actual picker/composer; send is a local fixture only.
const assert=require("node:assert/strict");
async function runModeChoiceBrowser(browser,{protectBrowser,base}){
 const context=await browser.newContext();await protectBrowser(context);
 try{
  // This fixture uses the new-session picker: any save would be a regression.
  await context.route(url=>url.origin===base&&url.pathname==="/src/features/Sessions/sessionModePersistence.js",
   route=>route.fulfill({contentType:"application/javascript",body:"export async function saveSessionMode(){throw Error('unexpected fixture write')}"}));
  const page=await context.newPage();await page.goto(base+"/tests/emulator/mode-choice-fixture.html");
  const field=page.getByRole("textbox",{name:"Сообщение для сеанса"});
  const picker=page.getByRole("button",{name:"Режим AI этого сеанса"});
  const region=page.locator(".reflect-mode-suggestion-region");
  const alternative=page.getByRole("button",{name:"Сменить для ответа и отправить"});
  const keep=page.getByRole("button",{name:"Оставить режим и отправить"});
  const message="Просто хочу выговориться, без советов";
  const sent=async()=>JSON.parse(await page.locator('[data-qa="sent"]').textContent());
  async function samples(next){
   await region.evaluate(el=>{
    window.__modeMotion=new Promise(resolve=>{
     const values=[],start=performance.now();
     const tick=()=>{values.push(el.getBoundingClientRect().height);if(performance.now()-start<650)requestAnimationFrame(tick);else resolve(values);};
     tick();
    });
   });
   await field.fill(next);
   return page.evaluate(()=>window.__modeMotion);
  }
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const theme of ["dark","light"]){
    if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)await page.getByRole("button",{name:"Тема",exact:true}).click();
    await page.emulateMedia({reducedMotion:"reduce"});
    await field.fill(message);await alternative.waitFor();await field.fill("");
    await page.waitForFunction(()=>document.querySelector(".reflect-mode-suggestion-region").getBoundingClientRect().height<1);
    await page.emulateMedia({reducedMotion:"no-preference"});
    const opening=await samples(message),full=opening.at(-1);
    assert.ok(full>15&&opening.some(v=>v>1&&v<full-1),"suggestion opening interpolates "+JSON.stringify({full,min:Math.min(...opening)}));
    assert.equal((await sent()).length,0,"typing never sends");
    const closing=await samples("");
    assert.ok(closing.at(-1)<1&&closing.some(v=>v>1&&v<full-1),"suggestion closing interpolates");
    // Rapid reversal must settle closed rather than leave interactive content.
    await field.fill(message);await page.waitForTimeout(70);await field.fill("");
    await page.waitForFunction(()=>document.querySelector(".reflect-mode-suggestion-region").getBoundingClientRect().height<1);
    assert.equal(await region.getAttribute("aria-hidden"),"true");
    await page.emulateMedia({reducedMotion:"reduce"});
    await field.fill(message);await alternative.waitFor();
    assert.equal(await region.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),"no horizontal page overflow");
    const geometry=await region.locator("button").evaluateAll(rows=>rows.map(el=>{
     const r=el.getBoundingClientRect(),p=el.closest(".reflect-mode-suggestion").getBoundingClientRect(),s=el.querySelector("span").getBoundingClientRect();
     return r.width>0&&s.width>0&&r.left>=p.left-1&&r.right<=p.right+1&&s.right<=r.right+1;
    }));
    assert.equal(geometry.length,2);assert.ok(geometry.every(Boolean),"both actions fit");
    await alternative.focus();await page.keyboard.press("Enter");
    await page.waitForFunction(()=>JSON.parse(document.querySelector('[data-qa="sent"]').textContent).length===1);
    assert.deepEqual(await sent(),[{method:"support",content:message}]);
    assert.match(await picker.textContent(),/Коучинг/);
    await page.getByRole("button",{name:"Новый тест"}).click();
    await field.fill(message);await keep.click();
    assert.deepEqual(await sent(),[{method:"coach",content:message}]);
    await page.getByRole("button",{name:"Новый тест"}).click();
    await picker.click();await page.getByRole("option",{name:"Авто",exact:true}).click();
    await field.fill(message);assert.equal(await region.getAttribute("aria-hidden"),"true");
    await page.getByRole("button",{name:"Отправить сообщение"}).click();
    assert.deepEqual(await sent(),[{method:"auto",content:message}]);
    await page.getByRole("button",{name:"Новый тест"}).click();
    await picker.click();await page.getByRole("option",{name:"Коучинг",exact:true}).click();
    console.log("SESSIONS_MODE_CHOICE_BROWSER_PASS "+width+"-"+theme);
   }
  }
 }finally{await context.close();}
}
module.exports={runModeChoiceBrowser};
