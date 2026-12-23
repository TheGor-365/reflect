"use strict";
// S5 bounded visual acceptance on the existing synthetic owner and journal.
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
 async function exerciseDiaryControls(label){
  const filterToggle=page.getByRole("button",{name:"Поиск и фильтры",exact:true});
  await filterToggle.click();
  const panel=page.getByRole("region",{name:"Фильтры дневника",exact:true});
  await panel.waitFor({state:"visible"});
  const pickers=panel.locator(".reflect-date-picker");
  assert.equal(await pickers.count(),2,label+": two shared date pickers");
  const fromPicker=pickers.nth(0),toPicker=pickers.nth(1);
  const fromTrigger=fromPicker.getByRole("button",{name:"С даты",exact:true});
  const toTrigger=toPicker.getByRole("button",{name:"По дату",exact:true});

  await fromTrigger.click();
  const fromCalendar=fromPicker.getByRole("group",{name:"Календарь",exact:true});
  await fromCalendar.waitFor({state:"visible"});
  await page.screenshot({path:path.join(dir,"diary-calendar-open-"+label+".png"),animations:"disabled",caret:"hide"});
  await fromCalendar.getByRole("button",{name:"Следующий месяц"}).focus();
  await page.keyboard.press("Escape");
  assert.equal(await fromTrigger.getAttribute("aria-expanded"),"false",label+": Escape closes start calendar");
  assert.equal(await fromTrigger.evaluate(el=>document.activeElement===el),true,label+": Escape restores start focus");

  await fromTrigger.click();
  await fromCalendar.getByRole("button",{name:"Сегодня",exact:true}).click();
  const dateMeta=await page.evaluate(()=>{
   const now=new Date(),yesterday=new Date(now),tomorrow=new Date(now);
   yesterday.setDate(yesterday.getDate()-1);tomorrow.setDate(tomorrow.getDate()+1);
   const full=d=>d.toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric"});
   const month=d=>d.toLocaleDateString("ru-RU",{month:"long",year:"numeric"});
   return {today:full(now),yesterday:full(yesterday),tomorrow:full(tomorrow),
    currentMonth:month(now),yesterdayMonth:month(yesterday),tomorrowMonth:month(tomorrow)};
  });
  assert.match(await fromTrigger.textContent(),/\d{2}\.\d{2}\.\d{4}/,label+": selected start date visible");

  await toTrigger.click();
  const toCalendar=toPicker.getByRole("group",{name:"Календарь",exact:true});
  await toCalendar.waitFor({state:"visible"});
  const currentMonth=(await toCalendar.locator(".reflect-date-month strong").textContent()).trim();
  if(currentMonth!==dateMeta.yesterdayMonth){
   await toCalendar.getByRole("button",{name:"Предыдущий месяц"}).click();
  }
  const yesterday=toCalendar.getByRole("button",{name:dateMeta.yesterday,exact:true});
  assert.equal(await yesterday.isDisabled(),true,label+": end date cannot precede inclusive start");
  if(currentMonth!==dateMeta.yesterdayMonth){
   await toCalendar.getByRole("button",{name:"Следующий месяц"}).click();
  }
  const today=toCalendar.getByRole("button",{name:dateMeta.today,exact:true});
  assert.equal(await today.isDisabled(),false,label+": end date may equal inclusive start");
  await page.screenshot({path:path.join(dir,"diary-date-range-min-"+label+".png"),animations:"disabled",caret:"hide"});
  await today.click();
  assert.match(await toTrigger.textContent(),/\d{2}\.\d{2}\.\d{4}/,label+": selected end date visible");
  await page.locator(".reflect-journal-card p.whitespace-pre-wrap")
   .filter({hasText:"Synthetic alpha journal entry"}).first().waitFor({state:"visible"});

  await fromTrigger.click();
  const boundedFromCalendar=fromPicker.getByRole("group",{name:"Календарь",exact:true});
  await boundedFromCalendar.waitFor({state:"visible"});
  const fromMonth=(await boundedFromCalendar.locator(".reflect-date-month strong").textContent()).trim();
  if(fromMonth!==dateMeta.tomorrowMonth){
   await boundedFromCalendar.getByRole("button",{name:"Следующий месяц"}).click();
  }
  const tomorrow=boundedFromCalendar.getByRole("button",{name:dateMeta.tomorrow,exact:true});
  assert.equal(await tomorrow.isDisabled(),true,label+": start date cannot exceed inclusive end");
  await page.screenshot({path:path.join(dir,"diary-date-range-max-"+label+".png"),animations:"disabled",caret:"hide"});
  await page.keyboard.press("Escape");
  assert.equal(await fromTrigger.getAttribute("aria-expanded"),"false",label+": bounded start calendar closes");

  await panel.getByRole("button",{name:"Сбросить фильтры",exact:true}).click();
  assert.match(await fromTrigger.textContent(),/Выбрать дату/,label+": start reset");
  assert.match(await toTrigger.textContent(),/Выбрать дату/,label+": end reset");

  const moodToggle=page.getByRole("button",{name:"Обзор настроения",exact:true});
  await moodToggle.click();
  const moodRegion=page.getByRole("region",{name:"Обзор настроения за 7 дней",exact:true});
  await moodRegion.waitFor({state:"visible"});
  assert.equal(await moodRegion.locator(".reflect-mood-insights-explainer").count(),0,label+": no redundant explainer");
  assert.equal(await moodRegion.getByText(/Расчёт выполняется|Тексты комментариев не используются/).count(),0,label+": removed explanatory copy absent");
  const dataStates=await moodRegion.locator(".reflect-mood-metrics").count()+
   await moodRegion.locator(".reflect-mood-insights-empty").count();
  assert.equal(dataStates,1,label+": exactly one populated or empty-data state");
  const undated=moodRegion.locator(".reflect-mood-insights-footnote");
  if(await undated.count())assert.match(await undated.textContent(),/Записей без подтверждённой даты/,label+": undated data notice retained");
  await page.screenshot({path:path.join(dir,"diary-mood-summary-"+label+".png"),animations:"disabled",caret:"hide"});
  await moodToggle.click();
  await filterToggle.click();
  console.log("S5_DIARY_DATE_RANGE_BROWSER_PASS "+label);
  console.log("S5_MOOD_INSIGHTS_COPY_BROWSER_PASS "+label);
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
   await exerciseDiaryControls(width+"-"+mode);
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
 console.log("S5_TOPBAR_THEME_INK_PASS");
 console.log("S5_VISUAL_DIARY_MATRIX_COMPLETE");

 // Extend the existing synthetic owner, not a second fixture or new product flow.
 // These are visual/navigation checks of the empty Goals/Library/Schema states
 // and populated journal-based Dashboard. No goal/session writes or AI traffic.
 await page.emulateMedia({reducedMotion:"reduce"});
 const screens=[
  {id:"dashboard",desktop:"Главная",mobile:"Главная",selector:".reflect-dashboard"},
  {id:"goals",desktop:"Цели",mobile:"Цели",selector:".reflect-goals-workspace"},
  {id:"library",desktop:"Сеансы",mobile:"Сеансы",selector:".reflect-session-library"},
  {id:"schema",desktop:"Схема сеансов",mobile:"Схема",selector:".reflect-session-schema"}
 ];
 async function captureScreen(screen,label){
  await page.evaluate(async()=>{
   window.scrollTo(0,0);
   await document.fonts.ready;
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  const geometry=await page.locator(screen.selector).evaluate(el=>{
   const rect=el.getBoundingClientRect();
   const width=document.documentElement.clientWidth;
   return {left:rect.left,right:rect.right,width,
    overflow:document.documentElement.scrollWidth-width};
  });
  assert.ok(geometry.overflow<=2,label+": horizontal overflow");
  assert.ok(geometry.left>=-2&&geometry.right<=geometry.width+2,label+": screen within viewport");
  await page.screenshot({path:path.join(dir,label+".png"),animations:"disabled",caret:"hide"});
 }
 for(const width of [1440,390]){
  const mobile=width===390;
  await page.setViewportSize({width,height:mobile?844:900});
  const nav=page.getByRole("navigation",{name:mobile?"Нижняя навигация":"Основные разделы"});
  for(const mode of ["dark","light"]){
   await theme(mode);
   for(const screen of screens){
    const label=screen.id+"-"+width+"-"+mode;
    const destination=nav.getByRole("button",{name:mobile?screen.mobile:screen.desktop,exact:true});
    await destination.click();
    const root=page.locator(screen.selector);
    await root.waitFor({state:"visible"});
    assert.equal(await destination.getAttribute("aria-current"),"page",label+": selected destination");
    assert.equal(await nav.locator('button[aria-current="page"]').count(),1,label+": single selected destination");
    if(screen.id==="dashboard"){
     const period=root.getByRole("group",{name:"Период активности"});
     await period.getByRole("button",{name:"30 дней"}).click();
     assert.equal(await period.getByRole("button",{name:"30 дней"}).getAttribute("aria-pressed"),"true");
     await period.getByRole("button",{name:"7 дней"}).click();
     assert.equal(await period.getByRole("button",{name:"7 дней"}).getAttribute("aria-pressed"),"true");
    }else if(screen.id==="goals"){
     await root.getByRole("heading",{name:"Ваши цели"}).waitFor();
     const toggle=root.getByRole("button",{name:"Дополнительные параметры цели"});
     assert.equal(await toggle.getAttribute("aria-expanded"),"false");
     await toggle.focus();
     await page.keyboard.press("Enter");
     assert.equal(await toggle.getAttribute("aria-expanded"),"true");
     await root.getByRole("group",{name:"Тип цели"}).waitFor({state:"visible"});
     await captureScreen(screen,"goals-expanded-"+width+"-"+mode);
     await toggle.focus();
     await page.keyboard.press("Enter");
     assert.equal(await toggle.getAttribute("aria-expanded"),"false");
     assert.equal(await toggle.evaluate(el=>document.activeElement===el),true,label+": disclosure trigger retains focus");
    }else if(screen.id==="library"){
     await root.getByRole("heading",{name:"История размышлений"}).waitFor();
     const archive=root.getByRole("button",{name:"Архив сеансов"});
     await archive.click();
     await root.getByRole("status").filter({hasText:"Архив сеансов пуст."}).waitFor();
     await root.getByRole("button",{name:"Текущие сеансы"}).click();
     await root.getByRole("heading",{name:"Здесь появится ваша история"}).waitFor();
    }else{
     await root.getByRole("heading",{name:"Схема сеансов"}).waitFor();
     await root.getByRole("status").filter({hasText:"Нет сохранённых сеансов."}).waitFor();
    }
    await captureScreen(screen,label);
    console.log("S5_VISUAL_SCREEN_PASS "+label);
   }
  }
 }
 console.log("S5_VISUAL_SCREEN_MATRIX_COMPLETE");
 // Restore the exact diary starting context expected by the existing smoke.
 await page.getByRole("navigation",{name:"Нижняя навигация"})
  .getByRole("button",{name:"Дневник",exact:true}).click();
 await page.getByRole("heading",{name:"Лента записей"}).waitFor();
 await theme(originalTheme);
 await page.setViewportSize(originalViewport);
 await page.emulateMedia({reducedMotion:null});
}
// Capture actual populated states at existing smoke checkpoints, without new writes.
async function runVisualStateMatrix(page,kind){
 assert.ok(["composer","goal"].includes(kind));
 const app=page.locator(".reflect-app");
 const originalTheme=await app.getAttribute("data-theme");
 const originalViewport=page.viewportSize();
 assert.ok(originalViewport&&["dark","light"].includes(originalTheme));
 const originalReduced=await page.evaluate(()=>matchMedia("(prefers-reduced-motion: reduce)").matches);
 const dir=process.env.CI==="true"&&process.env.RUNNER_TEMP
  ?path.join(process.env.RUNNER_TEMP,"reflect-s5-visual")
  :fs.mkdtempSync(path.join(os.tmpdir(),"reflect-s5-state-"));
 fs.mkdirSync(dir,{recursive:true});
 const composer=page.getByRole("textbox",{name:"Сообщение для сеанса"});
 const goal=page.locator(".reflect-goal-card").filter({hasText:"Synthetic goal without deadline"});
 const draft=kind==="composer"?await composer.inputValue():null;
 async function theme(mode){
  if(await app.getAttribute("data-theme")!==mode)
   await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,mode);
 }
 async function settle(){
  await page.evaluate(async()=>{
   await document.fonts.ready;
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
 }
 await page.emulateMedia({reducedMotion:"reduce"});
 try{
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const mode of ["dark","light"]){
    await theme(mode);
    const label=kind+"-populated-"+width+"-"+mode;
    if(kind==="composer"){
     assert.equal(await composer.inputValue(),draft,label+": draft preserved");
     assert.equal(await page.getByRole("button",{name:"Отправить сообщение"}).isEnabled(),false,label+": no provider traffic");
     assert.equal(await page.getByRole("button",{name:"Сохранить текст в дневник"}).isEnabled(),true,label+": diary action available");
     await settle();
     const geometry=await page.evaluate(()=>{
      const p=document.querySelector(".reflect-session-compose-dock").getBoundingClientRect();
      const field=document.querySelector(".reflect-session-textarea").getBoundingClientRect();
      const dock=document.querySelector(".reflect-mobile-dock");
      return {left:p.left,right:p.right,top:p.top,bottom:p.bottom,height:field.height,
       limit:dock.getClientRects().length?dock.getBoundingClientRect().top:innerHeight,
       viewport:document.documentElement.clientWidth};
     });
     assert.ok(geometry.left>=-2&&geometry.right<=geometry.viewport+2,label+": composer horizontal bounds");
     assert.ok(geometry.top>=-2&&geometry.bottom<=geometry.limit+3,label+": composer within usable viewport");
     assert.ok(geometry.height>=44&&geometry.height<=281,label+": multiline height cap");
    }else{
     await goal.waitFor({state:"visible"});
     await goal.scrollIntoViewIfNeeded();
     const taskToggle=goal.getByRole("checkbox",{name:"Synthetic task for progress"});
     assert.equal(await taskToggle.isChecked(),true,label+": task persisted");
     const toggleStyle=await taskToggle.evaluate(el=>{
      const r=el.getBoundingClientRect(),style=getComputedStyle(el),thumb=getComputedStyle(el,"::after");
      return {appearance:style.appearance,width:r.width,height:r.height,thumb:thumb.content,transform:thumb.transform,transition:style.transitionDuration};
     });
     assert.equal(toggleStyle.appearance,"none",label+": shared switch instead of square checkbox");
     assert.ok(toggleStyle.width>=43&&toggleStyle.height>=24,label+": switch dimensions");
     assert.notEqual(toggleStyle.thumb,"none",label+": switch thumb");
     assert.notEqual(toggleStyle.transform,"none",label+": checked thumb position");
     assert.equal(toggleStyle.transition,"0s",label+": reduced motion switch");
     await taskToggle.focus();
     assert.equal(await taskToggle.evaluate(el=>document.activeElement===el),true,label+": switch focus");
     console.log("GOALS_SHARED_TOGGLE_BROWSER_PASS "+width+"-"+mode);
     assert.equal(await goal.getByRole("button",{name:"На паузе"}).getAttribute("aria-pressed"),"true",label+": status persisted");
     assert.equal(await goal.getByRole("progressbar").getAttribute("aria-valuenow"),"100",label+": progress persisted");
     await settle();
     const bounds=await goal.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,width:document.documentElement.clientWidth}});
     assert.ok(bounds.left>=-2&&bounds.right<=bounds.width+2,label+": goal horizontal bounds");
     // Shared date picker: real browser, no goal creation or saved-date mutation.
     const creator=page.getByRole("form",{name:"Самостоятельная цель вручную"});
     const options=creator.getByRole("button",{name:"Дополнительные параметры цели"});
     const wasOpen=await options.getAttribute("aria-expanded")==="true";
     if(!wasOpen)await options.click();
     const picker=creator.locator(".reflect-date-picker");
     const trigger=picker.getByRole("button",{name:"Срок (необязательно)",exact:true});
     assert.equal(await creator.locator('input[type="date"]').count(),0,label+": no native date picker");
     await trigger.click();
     const calendar=picker.getByRole("group",{name:"Календарь",exact:true});
     await calendar.waitFor({state:"visible"});
     const dateBounds=await calendar.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,width:document.documentElement.clientWidth};});
     assert.ok(dateBounds.left>=-2&&dateBounds.right<=dateBounds.width+2,label+": calendar fits viewport");
     const previousMonth=await calendar.locator(".reflect-date-month strong").textContent();
     await calendar.getByRole("button",{name:"Следующий месяц"}).click();
     assert.notEqual(await calendar.locator(".reflect-date-month strong").textContent(),previousMonth,label+": month navigation");
     await calendar.getByRole("button",{name:"Предыдущий месяц"}).click();
     assert.equal(await calendar.locator(".reflect-date-month strong").textContent(),previousMonth,label+": month reversal");
     await page.screenshot({path:path.join(dir,"goal-calendar-"+width+"-"+mode+".png"),animations:"disabled",caret:"hide"});
     await calendar.getByRole("button",{name:"Сегодня",exact:true}).click();
     assert.equal(await trigger.getAttribute("aria-expanded"),"false",label+": date selection closes");
     assert.match(await trigger.textContent(),/\d{2}\.\d{2}\.\d{4}/,label+": selected date visible");
     await trigger.click();
     await calendar.getByRole("button",{name:"Без срока",exact:true}).click();
     assert.match(await trigger.textContent(),/Выбрать дату/,label+": date cleared");
     await trigger.click();
     await calendar.getByRole("button",{name:"Следующий месяц"}).focus();
     await page.keyboard.press("Escape");
     assert.equal(await trigger.getAttribute("aria-expanded"),"false",label+": Escape closes calendar");
     assert.equal(await trigger.evaluate(el=>document.activeElement===el),true,label+": focus restored");
     if(!wasOpen)await options.click();
     console.log("GOALS_DATE_PICKER_BROWSER_PASS "+width+"-"+mode);

    }
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),label+": no horizontal page overflow");
    await page.screenshot({path:path.join(dir,label+".png"),animations:"disabled",caret:"hide"});
    console.log("S5_VISUAL_STATE_PASS "+label);
   }
  }
 }finally{
  await page.setViewportSize(originalViewport);
  await theme(originalTheme);
  await page.emulateMedia({reducedMotion:originalReduced?"reduce":null});
 }
 console.log("S5_VISUAL_STATE_MATRIX_COMPLETE "+kind);
}
// Real App with one explicitly synthetic saved session, seeded by the existing
// authenticated localhost emulator smoke after all prior fixture assertions.
async function runVisualSavedSessionMatrix(page,title){
 const app=page.locator(".reflect-app");
 const originalTheme=await app.getAttribute("data-theme");
 const originalViewport=page.viewportSize();
 assert.ok(originalViewport&&["dark","light"].includes(originalTheme));
 const dir=process.env.CI==="true"&&process.env.RUNNER_TEMP
  ?path.join(process.env.RUNNER_TEMP,"reflect-s5-visual")
  :fs.mkdtempSync(path.join(os.tmpdir(),"reflect-s5-saved-"));
 fs.mkdirSync(dir,{recursive:true});
 async function theme(mode){
  if(await app.getAttribute("data-theme")!==mode)
   await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,mode);
 }
 async function capture(root,label,focus){
  await root.waitFor({state:"visible"});
  await page.evaluate(()=>window.scrollTo(0,0));
  if(focus)await focus.scrollIntoViewIfNeeded();
  await page.evaluate(async()=>{
   await document.fonts.ready;
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  });
  const overflow=await page.evaluate(()=>{
   const width=document.documentElement.clientWidth,excess=document.documentElement.scrollWidth-width;
   const suspects=excess<=2?[]:[...document.querySelectorAll(".reflect-ai-settings, .reflect-ai-settings *")].flatMap(el=>{
    const r=el.getBoundingClientRect();
    if(r.width<=0||r.height<=0||getComputedStyle(el).visibility==="hidden")return [];
    return r.right>width+2||r.left< -2?[{tag:el.tagName,cls:typeof el.className==="string"?el.className.slice(0,120):"",left:Math.round(r.left),right:Math.round(r.right),width:Math.round(r.width)}]:[];
   }).slice(0,12);
   return {width,excess,suspects};
  });
  assert.ok(overflow.excess<=2,label+": no page overflow "+JSON.stringify(overflow));
  const bounds=await root.evaluate(el=>{const r=el.getBoundingClientRect();return {left:r.left,right:r.right,width:document.documentElement.clientWidth}});
  assert.ok(bounds.left>=-2&&bounds.right<=bounds.width+2,label+": screen bounds");
  await page.screenshot({path:path.join(dir,label+".png"),animations:"disabled",caret:"hide"});
  console.log("S5_SAVED_SESSION_VISUAL_PASS "+label);
 }
 await page.emulateMedia({reducedMotion:"reduce"});
 try{
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const mode of ["dark","light"]){
    await theme(mode);
    if(width===390)await page.getByRole("button",{name:"Открыть меню"}).click();
    await page.locator(".reflect-sidebar").getByRole("button",{name:"Все сеансы",exact:true}).click();
    const library=page.locator(".reflect-session-library");
    // Distinguish an unintended conversation auto-open from a missing record.
    await library.waitFor({state:"visible"});
    const card=library.locator(".reflect-session-library-card").filter({hasText:title});
    await card.waitFor({state:"visible"});
    const search=library.getByRole("searchbox",{name:"Поиск по сохранённым сеансам"});
    await search.fill(title);
    assert.equal(await library.locator(".reflect-session-library-card").count(),1);
    await library.getByRole("button",{name:"Без ответа",exact:true}).click();
    await library.getByRole("status").filter({hasText:"Не найдено совпадений"}).waitFor();
    await library.getByRole("button",{name:"С ответом Reflect",exact:true}).click();
    await card.waitFor({state:"visible"});
    await search.fill("");
    await library.getByRole("button",{name:"Все",exact:true}).click();
    await capture(library,"library-populated-"+width+"-"+mode);
    const grouping=library.getByRole("group",{name:"Группировка сеансов",exact:true});
    const presets=[
     ["По дням","10 ноября 2026"],
     ["По неделям","9 нояб."],
     ["По наличию ответа","С ответом Reflect"],
     ["По месяцам","Ноябрь 2026"]
    ];
    for(const [name] of presets){
     const button=grouping.getByRole("button",{name,exact:true});
     assert.equal((await button.textContent()).trim(),"",name+": icon-only control");
     assert.equal(await button.getAttribute("title"),name,name+": tooltip");
     assert.equal(await button.getAttribute("aria-label"),name,name+": accessible name");
    }
    assert.equal(await grouping.getByRole("button",{name:"По месяцам",exact:true}).getAttribute("aria-pressed"),"true","month is the default grouping");
    for(const [name,expected] of presets){
     const button=grouping.getByRole("button",{name,exact:true});
     await button.click();
     await page.waitForFunction(({expected})=>{
      const root=document.querySelector(".reflect-session-library-groups");
      const title=root?.querySelector(".reflect-session-library-group-title span")?.textContent||"";
      return root?.dataset.filterPhase==="idle"&&title.includes(expected);
     },{expected});
     assert.equal(await button.getAttribute("aria-pressed"),"true",name+": selected grouping");
     await card.waitFor({state:"visible"});
     if(name==="По дням"||name==="По наличию ответа"){
      await capture(library,"library-group-"+(name==="По дням"?"day":"answer")+"-"+width+"-"+mode,card);
     }
    }
    await search.fill(title);
    await grouping.getByRole("button",{name:"По дням",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector(".reflect-session-library-groups")?.dataset.filterPhase==="idle");
    await library.getByRole("button",{name:"Без ответа",exact:true}).click();
    await library.getByRole("status").filter({hasText:"Не найдено совпадений"}).waitFor();
    await library.getByRole("button",{name:"С ответом Reflect",exact:true}).click();
    await card.waitFor({state:"visible"});
    await search.fill("");
    await library.getByRole("button",{name:"Все",exact:true}).click();
    await grouping.getByRole("button",{name:"По месяцам",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector(".reflect-session-library-groups")?.dataset.filterPhase==="idle");
    await library.getByRole("button",{name:"Архив сеансов",exact:true}).click();
    await library.getByRole("status").filter({hasText:"Архив сеансов пуст."}).waitFor();
    await library.getByRole("button",{name:"Текущие сеансы",exact:true}).click();
    await card.waitFor({state:"visible"});
    await card.getByRole("button",{name:"Хронология: "+title}).click();
    const schema=page.locator(".reflect-session-schema");
    const canvas=schema.getByRole("region",{name:"Интерактивная диаграмма связей"});
    await canvas.waitFor({state:"visible"});
    await schema.getByRole("button",{name:"Сбросить масштаб и смещение"}).click();
    const scale=schema.getByLabel("Масштаб",{exact:true});
    const initial=await scale.textContent();
    await schema.getByRole("button",{name:"Увеличить масштаб"}).click();
    assert.notEqual(await scale.textContent(),initial);
    await schema.getByRole("button",{name:"Сбросить масштаб и смещение"}).click();
    assert.equal(await scale.textContent(),initial);
    assert.ok(await canvas.locator(".reflect-journey-node").count()>=3);
    await capture(schema,"journey-populated-"+width+"-"+mode,canvas);
    if(width===390){
     // The graph intentionally clips its wide world; prove the offscreen
     // response is reachable through the existing keyboard pan control.
     const reply=canvas.getByRole("button").filter({hasText:"Synthetic saved response"});
     await canvas.focus();
     for(let n=0;n<24;n++){
      const fits=await reply.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.closest(".reflect-journey-canvas").getBoundingClientRect();return a.left>=b.left&&a.right<=b.right});
      if(fits)break;
      await page.keyboard.press("ArrowRight");
     }
     assert.ok(await reply.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.closest(".reflect-journey-canvas").getBoundingClientRect();return a.left>=b.left&&a.right<=b.right}),"mobile graph response reachable by pan");
     assert.ok(await canvas.evaluate(el=>el.scrollLeft>0),"mobile graph panned");
     await capture(schema,"journey-panned-390-"+mode,canvas);
     await schema.getByRole("button",{name:"Лента",exact:true}).click();
     const feed=schema.locator("#reflect-journey-accessible-list");
     const feedReply=feed.getByRole("button").filter({hasText:"Synthetic saved response"});
     await feedReply.click();
     await schema.getByRole("complementary",{name:"Источник выбранного события"}).getByRole("button",{name:"Открыть источник"}).waitFor({state:"visible"});
     await schema.getByRole("button",{name:"Скрыть ленту",exact:true}).click();
    }
    await schema.getByRole("button",{name:"Хронология",exact:true}).click();
    const table=schema.getByRole("table");
    await table.getByText("Synthetic saved question", {exact:true}).waitFor();
    await table.getByText("Synthetic saved response", {exact:true}).waitFor();
    assert.equal(await table.getByRole("row").count(),3);
    await capture(schema,"chronology-populated-"+width+"-"+mode,table.getByRole("row").first());
    if(width===390){
     const scroll=schema.getByRole("region",{name:"Прокручиваемая хронология сеанса"});
     await scroll.focus();
     assert.equal(await scroll.evaluate(el=>document.activeElement===el),true);
     assert.ok(await scroll.evaluate(el=>el.scrollWidth>el.clientWidth),"mobile chronology has an internal scroll surface");
     // Exercise the native scroll container without scrolling the whole page.
     await scroll.evaluate(el=>{el.scrollLeft=el.scrollWidth});
     const content=table.getByText("Synthetic saved response",{exact:true});
     assert.ok(await content.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.closest(".reflect-session-event-scroll").getBoundingClientRect();return a.left>=b.left-2&&a.right<=b.right+2}),"mobile chronology response reachable");
     await capture(schema,"chronology-scrolled-390-"+mode);
    }
    // Remaining sections, using the same saved synthetic session and goal.
    // Read-only interactions: no consent changes, preference saves or AI calls.
    async function navigate(name){
     if(width===390)await page.getByRole("button",{name:"Открыть меню"}).click();
     await page.getByRole("navigation",{name:"Основные разделы"}).getByRole("button",{name,exact:true}).click();
    }
    await navigate("Рекомендации");
    const inbox=page.locator(".reflect-recommendation-inbox");
    await inbox.getByRole("heading",{name:"Пока нет рекомендаций",exact:true}).waitFor();
    await inbox.getByRole("button",{name:"Архив рекомендаций",exact:true}).click();
    await inbox.getByRole("heading",{name:"Архив рекомендаций пуст",exact:true}).waitFor();
    await inbox.getByRole("button",{name:"Текущие рекомендации",exact:true}).click();
    const info=inbox.getByRole("button",{name:"О рекомендациях и порядке отображения",exact:true});
    await info.focus();
    await page.keyboard.press("Enter");
    assert.equal(await info.getAttribute("aria-expanded"),"true");
    await capture(inbox,"recommendations-empty-"+width+"-"+mode);
    await page.keyboard.press("Enter");
    assert.equal(await info.getAttribute("aria-expanded"),"false");
    await navigate("Mindspace");
    const mind=page.locator(".reflect-mindspace");
    const map=mind.getByRole("region",{name:"Прокручиваемое смысловое пространство"});
    await map.waitFor({state:"visible"});
    await capture(mind,"mindspace-map-"+width+"-"+mode,map);
    if(width===390){
     const node=map.locator(".reflect-mind-node--session").filter({hasText:title});
     await node.waitFor({state:"visible"});
     // Use the visible pan controls, not a forced click on a clipped node.
     // ScrollBy is smooth in the application; wait for each actual offset.
     for(let n=0;n<24;n++){
      const g=await node.evaluate(el=>{
       const m=el.closest(".reflect-mindspace-viewport"),a=el.getBoundingClientRect(),b=m.getBoundingClientRect();
       return {left:a.left-b.left,top:a.top-b.top,right:a.right-b.left,bottom:a.bottom-b.top,w:m.clientWidth,h:m.clientHeight,x:m.scrollLeft,y:m.scrollTop,maxX:m.scrollWidth-m.clientWidth,maxY:m.scrollHeight-m.clientHeight};
      });
      let dx=0,dy=0,name="";
      if(g.right>g.w+2){dx=120;name="Сдвинуть карту вправо";}
      else if(g.left<0){dx=-120;name="Сдвинуть карту влево";}
      else if(g.bottom>g.h+2){dy=120;name="Сдвинуть карту вниз";}
      else if(g.top<0){dy=-120;name="Сдвинуть карту вверх";}
      else break;
      const x=Math.max(0,Math.min(g.maxX,g.x+dx)),y=Math.max(0,Math.min(g.maxY,g.y+dy));
      assert.ok(Math.abs(x-g.x)>1||Math.abs(y-g.y)>1,"Mindspace pan must advance");
      await mind.getByRole("button",{name,exact:true}).click();
      await page.waitForFunction(({x,y})=>{
       const m=document.querySelector(".reflect-mindspace-viewport");
       return m&&Math.abs(m.scrollLeft-x)<=2&&Math.abs(m.scrollTop-y)<=2;
      },{x,y});
     }
     assert.ok(await node.evaluate(el=>{
      const m=el.closest(".reflect-mindspace-viewport"),a=el.getBoundingClientRect(),b=m.getBoundingClientRect();
      return a.left>=b.left-2&&a.top>=b.top-2&&a.right<=b.left+m.clientWidth+2&&a.bottom<=b.top+m.clientHeight+2;
     }),"mobile Mindspace topic reachable");
     await capture(mind,"mindspace-topic-reached-390-"+mode,node);
     await node.click();
     const inspector=mind.getByRole("complementary",{name:"Выбранный смысловой узел"});
     await inspector.getByRole("heading",{name:title,exact:true}).waitFor({state:"visible"});
     await inspector.getByRole("button",{name:"Закрыть сведения об узле",exact:true}).click();
     console.log("S5_MINDSPACE_REACHABILITY_PASS 390-"+mode);
    }
    await mind.getByRole("button",{name:"Список",exact:true}).click();
    const list=mind.getByRole("region",{name:"Список тем, целей и AI-идей"});
    await list.getByRole("button").filter({hasText:title}).waitFor({state:"visible"});
    await capture(mind,"mindspace-list-"+width+"-"+mode,list);
    await navigate("Настройки AI");
    const settings=page.locator(".reflect-ai-settings");
    const formatHeading=settings.getByRole("heading",{name:"Формат диалога",exact:true});
    const loadError=settings.locator(".reflect-ai-settings-error").filter({hasText:"Не удалось прочитать настройки"});
    await formatHeading.or(loadError).waitFor({state:"visible"});
    if(await loadError.isVisible()){
     // Only known safe error categories are displayed by AISettings.
     const category=(await loadError.textContent()).match(/Код ошибки: (permission-denied|unauthenticated|unavailable|deadline-exceeded|cancelled|unknown)/)?.[1]||"unclassified";
     throw new Error("S5 AI preferences failed closed: "+category);
    }
    assert.equal(await settings.getByRole("button",{name:"Сохранить настройки",exact:true}).isDisabled(),true,"clean preferences are not written");
    const help=settings.getByRole("button",{name:"Как работают настройки и разрешения",exact:true});
    await help.focus();
    await page.keyboard.press("Enter");
    assert.equal(await help.getAttribute("aria-expanded"),"true");
    await capture(settings,"ai-settings-"+width+"-"+mode);
    await page.keyboard.press("Enter");
    assert.equal(await help.getAttribute("aria-expanded"),"false");
    // The two new info disclosures must fit both their card and the viewport,
    // with no preference save or consent issuance as a side effect.
    for(const label of ["Как применяются настройки контекста","Как работает отдельное разрешение на историю"]){
     const trigger=settings.getByRole("button",{name:label,exact:true});
     await trigger.scrollIntoViewIfNeeded();
     assert.equal(await trigger.getAttribute("aria-expanded"),"false");
     for(const expanded of [false,true,false]){
      if((await trigger.getAttribute("aria-expanded"))!==String(expanded)){
       await trigger.focus();
       await page.keyboard.press("Enter");
      }
      assert.equal(await trigger.getAttribute("aria-expanded"),String(expanded));
      const geometry=await trigger.evaluate(el=>{
       const r=el.getBoundingClientRect(),card=el.closest(".reflect-ai-settings-card").getBoundingClientRect(),
        text=el.querySelector("span"),t=text.getBoundingClientRect(),icons=[...el.querySelectorAll("svg")].map(x=>x.getBoundingClientRect()),
        panel=document.getElementById(el.getAttribute("aria-controls"));
       return {overflow:document.documentElement.scrollWidth-document.documentElement.clientWidth,
        cardFits:r.left>=card.left-1&&r.right<=card.right+1,textFits:t.left>=r.left-1&&t.right<=r.right+1&&text.scrollWidth<=text.clientWidth+1,
        iconsFit:icons.length===2&&icons[0].right<=t.left+1&&icons[1].left>=t.right-1,
        hidden:panel.getAttribute("aria-hidden"),panelHeight:panel.getBoundingClientRect().height};
      });
      assert.ok(geometry.overflow<=2&&geometry.cardFits&&geometry.textFits&&geometry.iconsFit&&
       geometry.hidden===String(!expanded)&&(expanded?geometry.panelHeight>10:geometry.panelHeight<1),
       "Settings info disclosure containment "+JSON.stringify({label,expanded,geometry}));
     }
    }
    assert.equal(await settings.getByRole("button",{name:"Сохранить настройки",exact:true}).isDisabled(),true);
    console.log("AI_SETTINGS_INFO_DISCLOSURE_GEOMETRY_PASS "+width+"-"+mode);
    console.log("S5_REMAINING_SECTION_PASS "+width+"-"+mode);
   }
  }
  await page.setViewportSize({width:1440,height:900});
  await theme("dark");
  // The Sessions tab restores the already selected conversation. Use the
  // explicit library action so this motion check actually opens the library.
  await page.locator(".reflect-sidebar")
   .getByRole("button",{name:"Все сеансы",exact:true}).click();
  const motionLibrary=page.locator(".reflect-session-library");
  await motionLibrary.waitFor({state:"visible"});
  await page.emulateMedia({reducedMotion:"no-preference"});
  const motionGroups=motionLibrary.getByRole("group",{name:"Группировка сеансов",exact:true});
  const dayButton=motionGroups.getByRole("button",{name:"По дням",exact:true});
  const weekButton=motionGroups.getByRole("button",{name:"По неделям",exact:true});
  await dayButton.click();
  await page.waitForFunction(()=>document.querySelector(".reflect-session-library-groups")?.dataset.filterPhase==="leaving");
  await page.waitForTimeout(55);
  const leaving=await motionLibrary.locator(".reflect-session-library-groups").evaluate(el=>({
   phase:el.dataset.filterPhase,opacity:Number.parseFloat(getComputedStyle(el).opacity),
   reduced:matchMedia("(prefers-reduced-motion: reduce)").matches
  }));
  assert.equal(leaving.phase,"leaving","ordinary motion enters leaving phase");
  assert.equal(leaving.reduced,false,"ordinary motion preference is active");
  assert.ok(leaving.opacity<1,"group transition visibly changes opacity");
  await weekButton.click();
  await page.waitForFunction(()=>{
   const root=document.querySelector(".reflect-session-library-groups");
   const title=root?.querySelector(".reflect-session-library-group-title span")?.textContent||"";
   return root?.dataset.filterPhase==="idle"&&title.includes("9 нояб.");
  });
  assert.equal(await weekButton.getAttribute("aria-pressed"),"true","rapid reversal keeps the latest selected preset");
  await page.waitForTimeout(240);
  const settled=await motionLibrary.locator(".reflect-session-library-groups").evaluate(el=>Number.parseFloat(getComputedStyle(el).opacity));
  assert.ok(settled>.98,"reversed transition returns to fully visible content without stale timer");
  await motionGroups.getByRole("button",{name:"По месяцам",exact:true}).click();
  await page.waitForFunction(()=>{
   const root=document.querySelector(".reflect-session-library-groups");
   const title=root?.querySelector(".reflect-session-library-group-title span")?.textContent||"";
   return root?.dataset.filterPhase==="idle"&&title.includes("Ноябрь 2026");
  });
  console.log("S5_SESSION_LIBRARY_GROUP_MOTION_PASS");
 }finally{
  await page.setViewportSize(originalViewport);
  await theme(originalTheme);
  await page.emulateMedia({reducedMotion:null});
 }
 console.log("S5_SAVED_SESSION_MATRIX_COMPLETE");
 console.log("S5_REMAINING_SECTION_MATRIX_COMPLETE");
}
// A known synthetic structured recommendation is persisted only after the
// empty-state matrix, in the same guarded local demo record.
async function runVisualPopulatedRecommendationMatrix(page,title){
 const originalViewport=page.viewportSize();
 const app=page.locator(".reflect-app");
 const originalTheme=await app.getAttribute("data-theme");
 const originalReduced=await page.evaluate(()=>matchMedia("(prefers-reduced-motion: reduce)").matches);
 const dir=process.env.CI==="true"&&process.env.RUNNER_TEMP
  ?path.join(process.env.RUNNER_TEMP,"reflect-s5-visual")
  :fs.mkdtempSync(path.join(os.tmpdir(),"reflect-s5-recommendations-"));
 fs.mkdirSync(dir,{recursive:true});
 async function theme(mode){
  if(await app.getAttribute("data-theme")!==mode)
   await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,mode);
 }
 await page.emulateMedia({reducedMotion:"reduce"});
 try{
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const mode of ["dark","light"]){
    await theme(mode);
    if(width===390)await page.getByRole("button",{name:"Открыть меню"}).click();
    // The populated inbox adds an accessible pending-count badge to NavItem.
    // Match the section prefix and verify the badge itself before navigation.
    const recommendationNav=page.getByRole("navigation",{name:"Основные разделы"}).getByRole("button",{name:/^Рекомендации/});
    await recommendationNav.getByText("1",{exact:true}).waitFor({state:"visible"});
    assert.equal(await recommendationNav.count(),1,"unique recommendations navigation");
    await recommendationNav.click();
    const inbox=page.locator(".reflect-recommendation-inbox");
    const card=inbox.locator(".reflect-inbox-card").filter({hasText:"Synthetic recommendation visual QA"});
    await card.getByRole("heading",{name:"Synthetic recommendation visual QA",exact:true}).waitFor({state:"visible"});
    assert.equal(await inbox.locator(".reflect-inbox-card").count(),1);
    await card.getByText("Ожидает вашего решения",{exact:true}).waitFor();
    const disclosure=card.getByRole("button",{name:"Источник и контекст",exact:true});
    assert.equal(await disclosure.getAttribute("aria-expanded"),"false");
    await disclosure.focus();
    await page.keyboard.press("Enter");
    assert.equal(await disclosure.getAttribute("aria-expanded"),"true");
    await card.locator("blockquote").getByText("«Synthetic saved question»",{exact:true}).waitFor({state:"visible"});
    assert.equal(await card.getByText(/Ваше сообщение:|Сеанс:/).count(),0,"redundant source prefixes forbidden");
    await card.getByRole("button",{name:"Обсудить или принять"}).waitFor({state:"visible"});
    await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
    const bounds=await card.evaluate(el=>{const a=el.getBoundingClientRect();return {left:a.left,right:a.right,width:document.documentElement.clientWidth};});
    assert.ok(bounds.left>=-2&&bounds.right<=bounds.width+2,"recommendation card fits viewport");
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2));
    await page.screenshot({path:path.join(dir,"recommendations-populated-"+width+"-"+mode+".png"),animations:"disabled",caret:"hide"});
    await card.getByRole("button",{name:"Обсудить или принять"}).click();
    const source=page.getByRole("log",{name:"История сообщений"}).locator('[data-reflect-turn-id="synthetic-a"]');
    await source.waitFor({state:"visible"});
    assert.ok((await source.textContent()).includes("Synthetic saved response"),"source turn preserved");
    console.log("S5_POPULATED_RECOMMENDATION_PASS "+width+"-"+mode);
   }
  }
 }finally{
  await page.setViewportSize(originalViewport);
  await theme(originalTheme);
  await page.emulateMedia({reducedMotion:originalReduced?"reduce":null});
 }
 console.log("S5_POPULATED_RECOMMENDATION_MATRIX_COMPLETE");
}
// Capture existing synthetic dialog states without additional data operations.
function dialogArtifactDir(){
 const dir=process.env.CI==="true"&&process.env.RUNNER_TEMP
  ?path.join(process.env.RUNNER_TEMP,"reflect-s5-visual")
  :fs.mkdtempSync(path.join(os.tmpdir(),"reflect-s5-dialog-"));
 fs.mkdirSync(dir,{recursive:true});
 return dir;
}
async function captureDialog(page,panel,dir,label,target){
 await panel.waitFor({state:"visible"});
 if(target)await target.scrollIntoViewIfNeeded();
 await page.evaluate(async()=>{await document.fonts.ready;await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));});
 const geometry=await panel.evaluate(el=>{
  const r=el.getBoundingClientRect();
  return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,
   width:document.documentElement.clientWidth,height:window.innerHeight,
   overflow:el.scrollWidth-el.clientWidth};
 });
 assert.ok(geometry.left>=-2&&geometry.top>=-2&&geometry.right<=geometry.width+2&&geometry.bottom<=geometry.height+2,label+": dialog fits viewport");
 assert.ok(geometry.overflow<=2,label+": dialog has no horizontal overflow");
 if(target)assert.ok(await target.evaluate(el=>{
  const a=el.getBoundingClientRect(),p=el.closest('[role="dialog"]');
  if(!p)return false;
  const b=p.getBoundingClientRect();
  return a.left>=b.left-2&&a.right<=b.right+2&&a.top>=b.top-2&&a.bottom<=b.bottom+2;
 }),label+": target reachable inside dialog");
 const passwords=panel.locator('input[type="password"]');
 // Never expose a filled password. An empty field can be reviewed as rendered.
 const passwordPresent=await passwords.evaluateAll(elements=>elements.some(el=>el.value.length>0));
 if(label.startsWith("deletion-")){
  const formGeometry=await panel.evaluate(el=>{
   const checkbox=el.querySelector('input[type="checkbox"]');
   const label=checkbox?.closest('label');
   const text=label?.querySelector('span');
   const password=el.querySelector('input[type="password"]');
   const field=password?.closest('.reflect-auth-field');
   const a=checkbox?.getBoundingClientRect(),b=text?.getBoundingClientRect();
   return {consent:!checkbox||Boolean(a&&b&&label&&getComputedStyle(label).display==="flex"&&a.right<=b.left&&Math.abs(a.top-b.top)<=8&&label.getBoundingClientRect().height>=44&&getComputedStyle(checkbox).appearance==="none"&&a.width>=43&&a.height>=24),
    password:!password||Boolean(field&&field.getBoundingClientRect().height>=44&&password.getBoundingClientRect().height>=44)};
  });
  assert.equal(formGeometry.consent,true,label+": aligned full-size confirmation label");
  assert.equal(formGeometry.password,true,label+": themed password field");
  console.log("S5_DELETION_FORM_GEOMETRY_PASS "+label);
 }
 await page.screenshot({path:path.join(dir,label+".png"),animations:"disabled",caret:"hide",
  mask:passwordPresent?[passwords]:[]});
 console.log("S5_DIALOG_VISUAL_PASS "+label);
}
async function captureOpenDialogWidths(page,panel,label,target){
 const original=page.viewportSize();
 const mode=await panel.evaluate(el=>el.closest(".reflect-app")?.dataset.theme);
 assert.ok(original&&["dark","light"].includes(mode));
 const scroll=await panel.evaluate(el=>el.scrollTop);
 const dir=dialogArtifactDir();
 try{
  const widths=label.startsWith("deletion-")&&!label.endsWith("-accepted")?[1440,390,320]:[1440,390];
  for(const width of widths){
   await page.setViewportSize({width,height:width===1440?900:width===390?844:740});
   await captureDialog(page,panel,dir,label+"-"+width+"-"+mode,target);
  }
 }finally{
  await page.setViewportSize(original);
  await panel.evaluate((el,top)=>{el.scrollTop=top},scroll);
 }
}
async function runVisualAccountDialogMatrix(page){
 const originalViewport=page.viewportSize();
 const app=page.locator(".reflect-app");
 const originalTheme=await app.getAttribute("data-theme");
 const originalReduced=await page.evaluate(()=>matchMedia("(prefers-reduced-motion: reduce)").matches);
 const dir=dialogArtifactDir();
 async function theme(mode){
  if(await app.getAttribute("data-theme")!==mode)
   await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,mode);
 }
 await page.emulateMedia({reducedMotion:"reduce"});
 try{
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const mode of ["dark","light"]){
    await theme(mode);
    if(width===390)await page.getByRole("button",{name:"Открыть меню"}).click();
    await page.getByRole("button",{name:"Аккаунт и вход",exact:true}).click();
    const panel=page.getByRole("dialog",{name:"Ваш аккаунт",exact:true});
    await panel.waitFor();
    const close=panel.getByRole("button",{name:"Закрыть",exact:true});
    await page.waitForFunction(()=>document.activeElement?.matches('.reflect-auth-card[role="dialog"]'));
    assert.equal(await panel.evaluate(el=>getComputedStyle(el).outlineStyle),"none","account panel has no redundant programmatic-focus outline");
    await close.focus();
    await page.keyboard.press("Shift+Tab");
    assert.equal(await panel.locator("details.reflect-owner-recovery > summary").evaluate(el=>el===document.activeElement),true,"collapsed file input excluded from focus wrap");
    await page.keyboard.press("Tab");
    assert.equal(await close.evaluate(el=>el===document.activeElement),true,"account forward wrap");
    assert.ok(await close.evaluate(el=>el.matches(":focus-visible")&&getComputedStyle(el).outlineStyle!=="none"&&parseFloat(getComputedStyle(el).outlineWidth)>0),"account keyboard focus indicator retained");
    await captureDialog(page,panel,dir,"account-linked-"+width+"-"+mode,close);
    const exportButton=panel.getByRole("button",{name:"Скачать мои данные (JSON)",exact:true});
    await exportButton.focus();
    assert.equal(await exportButton.evaluate(el=>el===document.activeElement),true,"export keyboard focus");
    await captureDialog(page,panel,dir,"account-export-"+width+"-"+mode,exportButton);
    assert.ok(await close.evaluate(el=>{
     const r=el.getBoundingClientRect(),p=el.closest('[role="dialog"]').getBoundingClientRect();
     return r.top>=p.top-2&&r.bottom<=p.bottom+2;
    }),"account close remains reachable at export");
    const disclosure=panel.locator("details.reflect-owner-recovery > summary");
    await disclosure.focus();
    await page.keyboard.press("Enter");
    assert.equal(await disclosure.evaluate(el=>el.parentElement.open),true,"archive disclosure keyboard open");
    const fileInput=panel.getByLabel("Файл экспорта Reflect (JSON)");
    await captureDialog(page,panel,dir,"account-archive-input-"+width+"-"+mode,fileInput);
    await panel.getByRole("button",{name:"Восстановить пароль",exact:true}).click();
    const recover=page.getByRole("dialog",{name:"Восстановление доступа",exact:true});
    await captureDialog(page,recover,dir,"account-password-recovery-"+width+"-"+mode,recover.getByRole("button",{name:"Запросить восстановление",exact:true}));
    await recover.getByRole("button",{name:"Вернуться к аккаунту",exact:true}).click();
    await panel.waitFor();
    await close.focus();
    await page.keyboard.press("Escape");
    await panel.waitFor({state:"hidden"});
    await page.waitForFunction(()=>document.activeElement?.matches('.reflect-account-link, button[aria-label="Открыть меню"]'));
    console.log("S5_ACCOUNT_FOCUS_PASS "+width+"-"+mode);
    console.log("S5_ACCOUNT_DIALOG_PASS "+width+"-"+mode);
    if(width===390)await page.getByRole("button",{name:"Открыть меню"}).click();
    await page.locator(".reflect-profile-button").click();
    const profile=page.getByRole("dialog",{name:"Настройки профиля",exact:true});
    await profile.waitFor();
    await page.waitForFunction(()=>document.activeElement?.matches('.reflect-auth-card[role="dialog"]'));
    const select=profile.getByRole("combobox",{name:"Пол",exact:true});
    await select.focus();
    await page.keyboard.press("Enter");
    await profile.getByRole("listbox",{name:"Пол",exact:true}).waitFor();
    await page.keyboard.press("Escape");
    await profile.getByRole("listbox",{name:"Пол",exact:true}).waitFor({state:"hidden"});
    assert.equal(await profile.isVisible(),true,"Escape closes select, not profile");
    const profileClose=profile.getByRole("button",{name:"Закрыть профиль",exact:true});
    await profileClose.focus();
    await page.keyboard.press("Shift+Tab");
    const save=profile.getByRole("button",{name:"Сохранить и продолжить",exact:true});
    assert.equal(await save.evaluate(el=>el===document.activeElement),true,"profile reverse wrap");
    await page.keyboard.press("Tab");
    assert.equal(await profileClose.evaluate(el=>el===document.activeElement),true,"profile forward wrap");
    await captureDialog(page,profile,dir,"profile-edit-"+width+"-"+mode,profileClose);
    await page.keyboard.press("Escape");
    await profile.waitFor({state:"hidden"});
    await page.waitForFunction(()=>document.activeElement?.matches('.reflect-profile-button, button[aria-label="Открыть меню"]'));
    if(width===390 && await page.getByRole("button",{name:"Закрыть меню"}).isVisible())
      await page.getByRole("button",{name:"Закрыть меню"}).click();
    console.log("S5_PROFILE_FOCUS_PASS "+width+"-"+mode);
   }
  }
 }finally{
  const open=page.getByRole("dialog",{name:"Ваш аккаунт",exact:true});
  if(await open.isVisible())await open.getByRole("button",{name:"Закрыть",exact:true}).click();
  const recovery=page.getByRole("dialog",{name:"Восстановление доступа",exact:true});
  if(await recovery.isVisible())await recovery.getByRole("button",{name:"Закрыть",exact:true}).click();
  await page.setViewportSize(originalViewport);
  await theme(originalTheme);
  await page.emulateMedia({reducedMotion:originalReduced?"reduce":null});
 }
 console.log("S5_ACCOUNT_DIALOG_MATRIX_COMPLETE");
}
// Exercise actual existing ReflectDialog routes, without saving draft text,
// invoking speech recognition, or sending AI requests.
async function runVisualGenericDialogMatrix(page,title,longResponse){
 const app=page.locator(".reflect-app"),originalTheme=await app.getAttribute("data-theme");
 const originalViewport=page.viewportSize();
 const originalReduced=await page.evaluate(()=>matchMedia("(prefers-reduced-motion: reduce)").matches);
 const dir=dialogArtifactDir();
 async function theme(mode){
  if(await app.getAttribute("data-theme")!==mode)
   await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,mode);
 }
 async function navigate(name,width){
  if(width===390)await page.getByRole("button",{name:"Открыть меню"}).click();
  // NavItem includes an accessible pending-count badge for goals and
  // recommendations. Match the exact visible section label within the
  // primary navigation, not a mutable composite accessible button name.
  const nav=page.getByRole("navigation",{name:"Основные разделы"});
  const target=nav.getByRole("button").filter({has:page.getByText(name,{exact:true})});
  await target.waitFor({state:"visible"});
  assert.equal(await target.count(),1,"unique primary navigation: "+name);
  await target.click();
 }
 async function open(opener,name){
  await opener.focus();
  await page.keyboard.press("Enter");
  const panel=page.getByRole("dialog",{name,exact:true});
  await panel.waitFor();
  await page.waitForFunction(()=>document.activeElement?.matches('.reflect-dialog[role="dialog"]'));
  return panel;
 }
 async function wrap(panel,last){
  const close=panel.getByRole("button",{name:"Закрыть окно",exact:true});
  await page.keyboard.press("Tab");
  assert.equal(await close.evaluate(el=>el===document.activeElement),true,"first keyboard stop");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await last.evaluate(el=>el===document.activeElement),true,"reverse wrap");
  await page.keyboard.press("Tab");
  assert.equal(await close.evaluate(el=>el===document.activeElement),true,"forward wrap");
 }
 async function close(panel,opener){
  await page.keyboard.press("Escape");
  await panel.waitFor({state:"hidden"});
  await page.waitForFunction(el=>el===document.activeElement,await opener.elementHandle());
 }
 await page.emulateMedia({reducedMotion:"reduce"});
 try{
  // The existing synthetic goal already has 100% task progress and a
  // previously verified paused status. Complete it exactly once in QA,
  // after those assertions; no new goal or feedback record is created.
  await page.setViewportSize({width:1440,height:900});
  await navigate("Цели",1440);
  await page.getByRole("tab",{name:/На паузе/}).click();
  const goal=page.locator(".reflect-goal-card").filter({hasText:"Synthetic goal without deadline"});
  await goal.getByRole("button",{name:"Завершены",exact:true}).click();
  const initial=page.getByRole("dialog",{name:"Итог по цели",exact:true});
  await initial.waitFor();
  await initial.getByRole("button",{name:"Пропустить",exact:true}).click();
  await initial.waitFor({state:"hidden"});
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:width===390?844:900});
   for(const mode of ["dark","light"]){
    await theme(mode);
    await navigate("Дневник",width);
    const note=page.locator('.reflect-journal-card[data-kind="note"]').filter({hasText:"Synthetic versioned journal revised"}).first();
    const append=note.getByRole("button",{name:"Дополнить заметку",exact:true});
    const reflection=await open(append,"Дополнить запись");
    const saveReflection=reflection.getByRole("button",{name:"Сохранить",exact:true});
    assert.equal(await saveReflection.isDisabled(),true,"empty reflection cannot save");
    await wrap(reflection,reflection.getByRole("button",{name:"Отмена",exact:true}));
    const text=reflection.getByRole("textbox",{name:"Дополнение",exact:true});
    await text.fill("Synthetic unsaved reflection for keyboard QA");
    await text.focus();
    assert.equal(await saveReflection.isEnabled(),true);
    await captureDialog(page,reflection,dir,"reflection-dialog-"+width+"-"+mode,text);
    await close(reflection,append);
    assert.equal(await note.getByText("Synthetic unsaved reflection for keyboard QA",{exact:true}).count(),0);
    console.log("S5_GENERIC_DIALOG_FOCUS_PASS reflection "+width+"-"+mode);
    await navigate("Цели",width);
    await page.getByRole("tab",{name:/Завершены/}).click();
    const feedbackButton=goal.getByRole("button",{name:"Добавить итог",exact:true});
    const feedback=await open(feedbackButton,"Итог по цели");
    const saveFeedback=feedback.getByRole("button",{name:"Сохранить",exact:true});
    await wrap(feedback,saveFeedback);
    await feedback.getByRole("button",{name:"Оценка 4 из 5",exact:true}).click();
    const comment=feedback.getByRole("textbox",{name:"Комментарий (необязательно)",exact:true});
    await comment.fill("Synthetic unsaved feedback for keyboard QA");
    await captureDialog(page,feedback,dir,"goal-feedback-dialog-"+width+"-"+mode,comment);
    await close(feedback,feedbackButton);
    await feedbackButton.waitFor({state:"visible"});
    console.log("S5_GENERIC_DIALOG_FOCUS_PASS feedback "+width+"-"+mode);
    await navigate("Схема сеансов",width);
    const schema=page.locator(".reflect-session-schema");
    await schema.getByRole("button",{name:"Хронология",exact:true}).click();
    const group=schema.locator(".reflect-session-schema-group").filter({has:page.getByRole("heading",{name:title,exact:true})});
    const more=group.getByRole("button",{name:"Читать далее",exact:true});
    await more.scrollIntoViewIfNeeded();
    const content=await open(more,"Полное содержание");
    await content.getByText(longResponse,{exact:true}).waitFor();
    await wrap(content,content.getByRole("button",{name:"Закрыть окно",exact:true}));
    await captureDialog(page,content,dir,"full-content-dialog-"+width+"-"+mode);
    await close(content,more);
    console.log("S5_GENERIC_DIALOG_FOCUS_PASS full-content "+width+"-"+mode);
   }
  }
 }finally{
  const openDialog=page.locator(".reflect-dialog[role=dialog]");
  if(await openDialog.isVisible())await openDialog.getByRole("button",{name:"Закрыть окно",exact:true}).click();
  await page.setViewportSize(originalViewport);
  await theme(originalTheme);
  await page.emulateMedia({reducedMotion:originalReduced?"reduce":null});
 }
 console.log("S5_GENERIC_DIALOG_MATRIX_COMPLETE");
}

 // Scoped real Chromium + actual owner export service/SDK against the local
 // demo. Only the build selection predicate is substituted in this context;
 // never use staging credentials or relax the actual hosted gate in source.
async function runPrototypeExportBrowser(browser,{protectBrowser,profile,uidInSidebar,base}){
 assert.equal(base,"http://127.0.0.1:3100");
 assert.equal(process.env.FIRESTORE_EMULATOR_HOST,"127.0.0.1:18081");
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:9099");
 const context=await browser.newContext({viewport:{width:1440,height:900},acceptDownloads:true,reducedMotion:"reduce"});
 let interceptions=0,downloads=0;
 try{
  await protectBrowser(context);
  await context.route(url=>url.origin===base&&url.pathname==="/src/security/ownerDataExport.js",async route=>{
   const response=await route.fetch({maxRedirects:0});
   assert.equal(response.status(),200);
   let source=await response.text();
   const select=/function ownerExportScope\(\)\s*\{[\s\S]*?\n\}/;
   const gate=/function prototypeScopeAllowed\(\)\s*\{[\s\S]*?\n\}/;
   assert.ok(select.test(source)&&gate.test(source),"expected exact QA seam");
   source=source.replace(select,"function ownerExportScope() { return 'prototype-primary-copy'; }")
    .replace(gate,"function prototypeScopeAllowed() { return location.origin === 'http://127.0.0.1:3100' && db?.app?.options?.projectId === 'demo-reflect-auth-qa' && appId === 'reflect-8fdc8'; }");
   interceptions++;
   await route.fulfill({response,body:source});
  });
  const page=await context.newPage();
  page.on("download",()=>{downloads++;});
  await page.goto(base,{waitUntil:"domcontentloaded"});
  await profile(page,"Synthetic Restricted Copy");
  const uid=await uidInSidebar(page);
  assert.ok(interceptions>=1,"restricted QA module actually loaded");
  const app=page.locator(".reflect-app"),dir=dialogArtifactDir();
  // profile() deliberately creates a guest UID, not a linked account.
  const panel=page.getByRole("dialog",{name:"Защитите свой дневник",exact:true});
  const button=panel.getByRole("button",{name:"Скачать ограниченную копию (JSON)",exact:true});
  async function open(width,mode){
   await page.setViewportSize({width,height:width===390?844:900});
   if(await app.getAttribute("data-theme")!==mode)
    await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
   await page.waitForFunction(expected=>document.querySelector(".reflect-app")?.dataset.theme===expected,mode);
   if(width===390){
    const drawer=page.getByRole("button",{name:"Открыть меню"});
    if(await drawer.isVisible())await drawer.click();
   }
   await page.getByRole("button",{name:"Аккаунт и вход",exact:true}).click();
   await panel.waitFor();
   console.log("C1_S3_PROTOTYPE_GUEST_DIALOG_READY "+width+"-"+mode);
   await button.waitFor();
   assert.equal(await panel.getByRole("button",{name:"Скачать мои данные (JSON)",exact:true}).count(),0);
   assert.ok(await panel.getByText(/Темы, события и проекции памяти не включены/).isVisible());
   await button.focus();
   assert.equal(await button.evaluate(el=>document.activeElement===el),true);
   await captureDialog(page,panel,dir,"prototype-primary-copy-"+width+"-"+mode,button);
  }
  async function close(){
   await panel.getByRole("button",{name:"Закрыть",exact:true}).click();
   await panel.waitFor({state:"hidden"});
   if(page.viewportSize().width===390){
    const closeMenu=page.getByRole("button",{name:"Закрыть меню"});
    if(await closeMenu.isVisible())await closeMenu.click();
   }
  }
  for(const width of [1440,390]){
   for(const mode of ["dark","light"]){
    await open(width,mode);
    // Cancel native consent via keyboard-triggered button. No file.
    const dialog=page.waitForEvent("dialog");
    const pressed=page.keyboard.press("Enter");
    const confirmation=await dialog;
    assert.match(confirmation.message(),/без производной памяти/);
    await confirmation.dismiss();await pressed;
    assert.equal(downloads,0);
    await close();
   }
  }
  await open(1440,"dark");
  const downloadEvent=page.waitForEvent("download",{timeout:30000});
  const dialog=page.waitForEvent("dialog");
  const click=button.click();
  const confirmation=await dialog;
  assert.match(confirmation.message(),/без производной памяти/);
  await confirmation.accept();await click;
  const download=await downloadEvent;
  const archive=JSON.parse(fs.readFileSync(await download.path(),"utf8"));
  assert.equal(archive.format,"reflect-owner-primary-copy");
  assert.equal(archive.schemaVersion,3);
  assert.equal(archive.source.uid,uid);
  assert.equal(archive.profile.fields.name,"Synthetic Restricted Copy");
  assert.deepEqual(Object.keys(archive.collections).sort(),["diaryNotes","goals","moods","sessions"]);
  assert.equal(downloads,1);
  await panel.getByRole("status").filter({hasText:"Запрос на скачивание сформирован"}).waitFor();
  await download.delete();
  console.log("C1_S3_PROTOTYPE_PRIMARY_COPY_DOWNLOAD_PASS");
  // Seed only the dedicated local synthetic owner's erasure fence via
  // emulator Admin REST. No live endpoint, no deletion of user records.
  const endpoint="http://127.0.0.1:18081/v1/projects/demo-reflect-auth-qa/databases/(default)/documents/artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/erasure";
  const marker=await fetch(endpoint,{method:"PATCH",redirect:"error",
   headers:{Authorization:"Bearer owner","content-type":"application/json"},
   body:JSON.stringify({fields:{synthetic:{booleanValue:true}}})});
  assert.equal(marker.ok,true,"local synthetic marker creation");
  const denialDialog=page.waitForEvent("dialog");
  const retry=button.click();
  await (await denialDialog).accept();await retry;
  await panel.getByRole("alert").filter({hasText:"Экспорт недоступен: состояние очистки или данные сервера не подтверждены. Файл не создан."}).waitFor();
  assert.equal(downloads,1,"denied copy cannot download or fall back");
  await captureDialog(page,panel,dir,"prototype-primary-copy-denied-1440-dark",button);
  console.log("C1_S3_PROTOTYPE_PRIMARY_COPY_BROWSER_PASS");
 }finally{await context.close();}
}

module.exports={runPrototypeExportBrowser,runVisualS5,runVisualStateMatrix,runVisualSavedSessionMatrix,runVisualPopulatedRecommendationMatrix,runVisualAccountDialogMatrix,captureOpenDialogWidths,runVisualGenericDialogMatrix};
