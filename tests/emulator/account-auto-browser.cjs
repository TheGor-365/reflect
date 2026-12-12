"use strict";
const assert=require("node:assert/strict");
// Actual AISettings + real owner-scoped Auth/Firestore SDK in the existing
// isolated demo emulator, using a new page in its synthetic owner's context.
async function runAccountAutoBrowser(context,{base}){
 const page=await context.newPage();
 try{
  await page.goto(base+"/tests/emulator/account-auto-fixture.html");
  const mode=page.getByRole("combobox",{name:"Режим Reflect AI",exact:true});
  const save=page.getByRole("button",{name:"Сохранить настройки",exact:true});
  const auto="Авто — выбрать метод по намерению";
  const reflection="Рефлексия — понять себя и ситуацию";
  const ready=async caption=>{
   await mode.waitFor({state:"visible",timeout:30000});
   await page.waitForFunction(({caption})=>[...document.querySelectorAll('[role="combobox"]')].some(el=>el.textContent.includes(caption)),{caption});
   assert.equal(await save.isDisabled(),true,"clean readback does not save");
  };
  const choose=async caption=>{
   await mode.click();
   await page.getByRole("option",{name:caption,exact:true}).click();
   assert.equal(await mode.getAttribute("aria-expanded"),"false");
  };
  // The shared demo emulator deliberately grants owner GET only for
  // preferences. Do not widen Rules or treat a synthetic capability as write authority.
  await ready(reflection);
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const theme of ["dark","light"]){
    if(await page.locator(".reflect-app").getAttribute("data-theme")!==theme)await page.getByRole("button",{name:"Тема",exact:true}).click();
    await page.emulateMedia({reducedMotion:"reduce"});
    await mode.scrollIntoViewIfNeeded();await mode.focus();
    await page.keyboard.press("Enter");
    const option=page.getByRole("option",{name:auto,exact:true});
    await option.waitFor();
    const geometry=await option.evaluate(el=>{
     const r=el.getBoundingClientRect(),s=el.querySelector("span").getBoundingClientRect(),w=document.documentElement.clientWidth;
     return {fits:r.left>=-1&&r.right<=w+1&&s.left>=r.left-1&&s.right<=r.right+1,overflow:document.documentElement.scrollWidth-w};
    });
    assert.ok(geometry.fits&&geometry.overflow<=2,"account Auto option containment "+JSON.stringify(geometry));
    await page.keyboard.press("Home");await page.keyboard.press("Enter");
    assert.match(await mode.textContent(),/Авто/);
    assert.equal(await mode.evaluate(el=>document.activeElement===el),true);
    assert.equal(await save.isEnabled(),true);
    await page.getByRole("button",{name:"Отменить изменения",exact:true}).click();
    await ready(reflection);
    console.log("ACCOUNT_AUTO_SETTINGS_BROWSER_PASS "+width+"-"+theme);
   }
  }
  await choose(auto);
  await save.click();
  await page.getByText(/Сохранение не подтверждено \(код: permission-denied\)/).waitFor({timeout:30000});
  assert.match(await mode.textContent(),/Авто/,"denied save retains selected draft");
  assert.equal(await save.isEnabled(),true);
  assert.equal(await page.getByText(/Настройки сохранены и подтверждены Firebase/).count(),0);
  await page.getByRole("button",{name:"Отменить изменения",exact:true}).click();
  await ready(reflection);
  await page.reload();await ready(reflection);
  await page.getByRole("button",{name:"Доступность Auto",exact:true}).click();
  await mode.click();
  assert.equal(await page.getByRole("option",{name:auto,exact:true}).count(),0);
  await page.keyboard.press("Escape");
  console.log("ACCOUNT_AUTO_SETTINGS_READONLY_DENIAL_PASS");
 }finally{await page.close();}
}
module.exports={runAccountAutoBrowser};
