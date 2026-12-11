"use strict";
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");

// Real browser and real owner-scoped Firestore transactions; only the
// assistant transcript is synthetic. No provider request or Rules change.
async function runIntellectualCycle(page,{uid,headers,uidInSidebar}){
 if(process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18081"||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9099"||
    !/^[A-Za-z0-9_-]+$/.test(uid)||await uidInSidebar(page)!==uid)
  throw Error("S2 refuses non-demo or mismatched owner");
 assert.equal(await page.evaluate(async()=>{
  const {memoryLedgerEnabled}=await import("/src/features/Memory/memoryLedgerOperations.js");
  return memoryLedgerEnabled();
 }),false,"S2 does not opt into derived-memory writes");
 const root="http://127.0.0.1:18081/v1/projects/demo-reflect-auth-qa/databases/(default)/documents/artifacts/reflect-8fdc8/users/"+uid;
 const sessionId="synthetic-s2-"+randomUUID();
 const url=root+"/sessions/"+sessionId;
 const oldTitle="Synthetic S2 unresolved idea",newTitle="Synthetic S2 clarified idea";
 const goalTitle="Synthetic S2 confirmed goal",step="Synthetic S2 first step";
 const observation="Synthetic S2 owner observed result",nextStep="Synthetic S2 next step";
 const oldKey="r-s2-old-a-0",newKey="r-s2-new-a-0";
 const string=value=>({stringValue:value});
 const array=values=>({arrayValue:{values}});
 const map=fields=>({mapValue:{fields}});
 const turn=(id,role,content,minute,interaction)=>map({
  id:string(id),role:string(role),content:string(content),
  timestamp:{timestampValue:"2026-11-12T12:"+minute+":00Z"},
  ...(interaction?{interaction}: {})
 });
 const interaction=(title,question)=>map({
  version:string("reflect.interaction.v1"),intent:string("plan"),
  stage:string(question?"clarify":"synthesize"),clarifyingQuestion:string(question),
  unknowns:array(question?[string("Success criterion")]:[]),
  insights:array([]),safetyFlags:array([]),goalCandidates:array([]),
  sourceRefs:array([string("current-message")]),
  recommendationCandidates:array([map({title:string(title),
   rationale:string("Synthetic source-linked S2 candidate"),
   sourceRefs:array([string("current-message")])})])
 });
 const question="What counts as a sufficient result?";
 const history=[
  turn("s2-old-u","user","Synthetic initial request","00"),
  turn("s2-old-a","assistant",question,"01",interaction(oldTitle,question))
 ];
 async function request(path,{method="GET",body,expected=200}={}){
  const result=await fetch(path,{method,headers,signal:AbortSignal.timeout(15000),
   ...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(result.status,expected,"S2 emulator "+method+" status");
  return method==="DELETE"?null:result.json();
 }
 async function read(){return (await request(url)).fields;}
 async function linkedGoals(){
  const result=await request(root+":runQuery",{method:"POST",body:{structuredQuery:{
   from:[{collectionId:"goals"}],where:{fieldFilter:{field:{fieldPath:"sessionId"},
    op:"EQUAL",value:string(sessionId)}}}}});
  return result.flatMap(row=>row.document?[row.document]:[]);
 }
 async function nav(name){
  const target=page.getByRole("navigation",{name:"Основные разделы"})
   .getByRole("button").filter({has:page.getByText(name,{exact:true})});
  await target.waitFor({state:"visible"});
  assert.equal(await target.count(),1);
  await target.click();
 }
 const inbox=page.locator(".reflect-recommendation-inbox");
 const card=title=>inbox.locator(".reflect-inbox-card").filter({has:page.getByRole("heading",{name:title,exact:true})});
 const old=card(oldTitle),fresh=card(newTitle);
 const convert=loc=>loc.getByRole("button",{name:"Превратить в цель",exact:true});
 const goal=page.locator(".reflect-goal-card").filter({hasText:goalTitle});
 const originalViewport=page.viewportSize();
 let created=false;
 try{
  await page.setViewportSize({width:1440,height:900});
  await request(url+"?currentDocument.exists=false",{method:"PATCH",body:{fields:{
   title:string("Synthetic S2 clarify and accept"),
   createdAt:{timestampValue:"2026-11-12T12:00:00Z"},chatHistory:array(history)
  }}});
  created=true;
  await nav("Рекомендации");
  await old.waitFor({state:"visible"});
  await inbox.getByText(question,{exact:true}).waitFor({state:"visible"});
  assert.equal(await convert(old).isDisabled(),true,"old clarification blocks goal");
  assert.equal((await linkedGoals()).length,0);
  console.log("S2_CLARIFICATION_BLOCK_PASS");

  // Simulate a later persisted provider answer without any network AI call.
  // Preserve original turns; only extend this unique synthetic history.
  history.push(turn("s2-new-u","user","One written result is sufficient","02"),
   turn("s2-new-a","assistant","Synthetic clarified answer","03",interaction(newTitle,"")));
  await request(url+"?updateMask.fieldPaths=chatHistory&currentDocument.exists=true",
   {method:"PATCH",body:{fields:{chatHistory:array(history)}}});
  await fresh.waitFor({state:"visible"});
  assert.equal(await convert(old).isDisabled(),true,"old proposal remains blocked");
  await convert(fresh).click();
  const confirm=fresh.getByRole("button",{name:"Подтвердить создание цели",exact:true});
  assert.equal(await confirm.isDisabled(),true,"incomplete goal cannot be accepted");
  await fresh.getByRole("textbox",{name:"Название цели",exact:true}).fill(goalTitle);
  await fresh.getByRole("textbox",{name:"Первый проверяемый шаг",exact:true}).fill(step);
  await fresh.getByRole("textbox",{name:"Как я пойму, что цель достигнута?",exact:true}).fill("Synthetic written criterion");
  assert.equal((await linkedGoals()).length,0,"editing does not create goal");
  assert.equal((await read()).recommendationDecisions,undefined);
  assert.equal(await confirm.isEnabled(),true);
  await confirm.click();
  await fresh.getByText("Стало подтверждённой целью",{exact:true}).waitFor({state:"visible",timeout:30000});
  const saved=await read(),decisions=saved.recommendationDecisions.mapValue.fields;
  assert.equal(decisions[oldKey],undefined);
  const decision=decisions[newKey].mapValue.fields;
  assert.equal(decision.status.stringValue,"accepted");
  assert.equal(decision.sourceMessageId.stringValue,"s2-new-u");
  assert.equal(decision.assistantMessageId.stringValue,"s2-new-a");
  const id=decision.goalId.stringValue;
  assert.match(id,/^[A-Za-z0-9_-]{1,128}$/);
  let docs=await linkedGoals();
  assert.equal(docs.length,1);
  assert.equal(docs[0].name.split("/").at(-1),id);
  assert.equal(docs[0].fields.sourceRecommendationKey.stringValue,newKey);
  assert.equal(docs[0].fields.sourceMessageId.stringValue,"s2-new-u");
  assert.equal(docs[0].fields.sourceAssistantMessageId.stringValue,"s2-new-a");
  console.log("S2_EXPLICIT_ACCEPT_PASS");

  // Exercise actual transaction idempotency with a distinct proposed ID;
  // the user already explicitly accepted the original recommendation.
  const replay=await page.evaluate(async args=>{
   const {applyRecommendationDecision}=await import("/src/features/Sessions/recommendationDecisions.js");
   const result=await applyRecommendationDecision(args);
   return {status:result.status,goalId:result.goalId};
  },{userId:uid,sessionId,assistantMessageId:"s2-new-a",candidateIndex:0,
   action:"goal",goalId:"synthetic-s2-replay-"+randomUUID(),goalTitle,goalStep:step,goalCriteria:"Synthetic written criterion"});
  assert.deepEqual(replay,{status:"accepted",goalId:id});
  assert.equal((await linkedGoals()).length,1);
  await page.reload();
  assert.equal(await uidInSidebar(page),uid);
  await nav("Рекомендации");
  await fresh.getByText("Стало подтверждённой целью",{exact:true}).waitFor();
  assert.equal(await convert(fresh).count(),0);
  assert.equal(await convert(old).isDisabled(),true);
  console.log("S2_IDEMPOTENT_RELOAD_PASS");

  await fresh.getByRole("button",{name:"Открыть цели",exact:true}).click();
  await goal.waitFor({state:"visible"});
  // Exercise the saved card itself, on the existing isolated linked goal.
  // No new writes: disclosures, edit cancel and theme changes only.
  const app=page.locator(".reflect-app");
  const originalTheme=await app.getAttribute("data-theme");
  const originalMotion=await page.evaluate(()=>matchMedia("(prefers-reduced-motion: reduce)").matches);
  async function theme(mode){
   if(await app.getAttribute("data-theme")!==mode)
    await page.getByRole("button",{name:mode==="light"?"Включить светлую тему":"Включить тёмную тему"}).click();
  }
  try{
   for(const width of [1440,390]){
    await page.setViewportSize({width,height:width===390?844:900});
    for(const mode of ["dark","light"]){
     await theme(mode);
     await page.emulateMedia({reducedMotion:"no-preference"});
     const trigger=goal.getByRole("button",{name:"Критерий выполнения",exact:true});
     const panel=goal.locator(".reflect-goal-criterion .reflect-disclosure-content");
     assert.equal(await trigger.getAttribute("aria-expanded"),"false");
     assert.equal(await panel.getAttribute("aria-hidden"),"true");
     const samples=await trigger.evaluate(async el=>{
      const panel=document.getElementById(el.getAttribute("aria-controls"));
      async function sample(){
       const values=[];const start=performance.now();
       while(performance.now()-start<440){
        await new Promise(resolve=>requestAnimationFrame(resolve));
        values.push(panel.getBoundingClientRect().height);
       }
       return values;
      }
      const closed=panel.getBoundingClientRect().height;
      el.click();const opening=await sample();el.click();const closing=await sample();
      return {closed,opening,closing};
     });
     const full=samples.opening.at(-1);
     assert.ok(samples.closed<1&&full>15,"criterion expands from zero");
     assert.ok(samples.opening.some(v=>v>1&&v<full-1),"opening has intermediate geometry");
     assert.ok(samples.closing.some(v=>v>1&&v<full-1)&&samples.closing.at(-1)<1,"closing interpolates to zero");
     await page.emulateMedia({reducedMotion:"reduce"});
     await trigger.focus();await page.keyboard.press("Space");
     assert.equal(await trigger.getAttribute("aria-expanded"),"true");
     await panel.getByText("Synthetic written criterion",{exact:true}).waitFor({state:"visible"});
     assert.equal(await panel.evaluate(el=>getComputedStyle(el).transitionDuration.split(",").every(v=>parseFloat(v)===0)),true);
     await page.keyboard.press("Space");
     assert.equal(await panel.getAttribute("aria-hidden"),"true");
     const actions=goal.locator(".reflect-goal-saved-actions");
     const bounds=await actions.evaluate(el=>{
      const buttons=[...el.querySelectorAll("button")];
      const r=el.getBoundingClientRect();
      return {count:buttons.length,icons:buttons.every(b=>b.querySelector("svg")),
       fits:buttons.every(b=>{const q=b.getBoundingClientRect();return q.left>=r.left-1&&q.right<=r.right+1}),
       overlap:buttons.some((b,i)=>buttons.slice(i+1).some(c=>{const x=b.getBoundingClientRect(),y=c.getBoundingClientRect();return x.left<y.right-1&&x.right>y.left+1&&x.top<y.bottom-1&&x.bottom>y.top+1}))};
     });
     assert.ok(bounds.count>=2&&bounds.icons&&bounds.fits&&!bounds.overlap,"separate icon-led actions fit");
     const edit=goal.getByRole("button",{name:"Редактировать цель"});
     await edit.click();
     const input=goal.locator(".reflect-goal-edit input").first();
     await input.waitFor({state:"visible"});
     assert.equal(await input.evaluate(el=>document.activeElement===el),true);
     const focus=await input.evaluate(el=>{const s=getComputedStyle(el);return {width:s.outlineWidth,offset:s.outlineOffset}});
     assert.deepEqual(focus,{width:"1px",offset:"-1px"},"contained field focus");
     await page.keyboard.press("Escape");
     assert.equal(await edit.getAttribute("aria-expanded"),"false");
     assert.equal(await edit.evaluate(el=>document.activeElement===el),true);
     const stepEdit=goal.getByRole("button",{name:"Изменить: "+step,exact:true});
     await stepEdit.click();
     const field=goal.getByRole("textbox",{name:"Изменить подзадачу",exact:true});
     await field.waitFor({state:"visible"});
     assert.equal(await field.inputValue(),step);
     await page.keyboard.press("Escape");
     assert.equal(await stepEdit.evaluate(el=>document.activeElement===el),true);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth<=2),"no page overflow");
     console.log("GOALS_SAVED_CARD_POLISH_BROWSER_PASS "+width+"-"+mode);
    }
   }
  }finally{
   await page.setViewportSize({width:1440,height:900});
   await theme(originalTheme);
   await page.emulateMedia({reducedMotion:originalMotion?"reduce":null});
  }
  assert.equal((await linkedGoals()).length,1,"UI polish inspection does not create a goal");
  const checkbox=goal.getByRole("checkbox",{name:step,exact:true});
  // Like the existing accepted independent-goal journey, do not require
  // the controlled checkbox to change synchronously at the click boundary.
  // One explicit click, then wait for the actual transaction acknowledgment.
  assert.equal(await checkbox.isChecked(),false,"new goal starts incomplete");
  await checkbox.click();
  const savedProgress=goal.getByRole("status").filter({hasText:/^Сохранено$/});
  const progressError=goal.getByRole("alert");
  await savedProgress.or(progressError).waitFor({state:"visible",timeout:30000});
  assert.equal(await progressError.isVisible(),false,"goal progress transaction failed");
  await goal.locator('[role="progressbar"][aria-valuenow="100"]').waitFor({timeout:30000});
  assert.equal(await checkbox.isChecked(),true);
  const persistedProgress=await linkedGoals();
  assert.equal(persistedProgress.length,1);
  assert.equal(persistedProgress[0].name.split("/").at(-1),id);
  assert.equal(persistedProgress[0].fields.subItems.arrayValue.values[0].mapValue.fields.completed.booleanValue,true);
  console.log("S2_LINKED_PROGRESS_COMMIT_PASS");
  await page.reload();
  assert.equal(await uidInSidebar(page),uid);
  await nav("Цели");
  await goal.waitFor({state:"visible"});
  assert.equal(await checkbox.isChecked(),true);
  await goal.getByRole("button",{name:"Источник: открыть ответ Reflect",exact:true}).click();
  await page.getByRole("log",{name:"История сообщений"})
   .locator('[data-reflect-turn-id="s2-new-a"]').waitFor({state:"visible"});
  await nav("Цели");
  await goal.getByRole("button",{name:"Записать результат по цели",exact:true}).click();
  const returns=page.getByRole("region",{name:"Возвращение к теме"});
  const manual=returns.getByRole("button",{name:"Записать вручную",exact:true});
  if(await manual.isVisible())await manual.click();
  const selected=returns.getByRole("combobox",{name:"Связать наблюдение с принятой целью"});
  await selected.getByText(goalTitle,{exact:true}).waitFor();
  await returns.getByRole("textbox",{name:"Что изменилось с прошлого раза?",exact:true}).fill(observation);
  const save=returns.getByRole("button",{name:"Сохранить наблюдение",exact:true});
  assert.equal(await save.isDisabled(),true,"linked return requires next step");
  await returns.getByRole("textbox",{name:/Мой следующий шаг/}).fill(nextStep);
  await save.click();
  // A matching text node is not a committed return. Wait for the explicit
  // transaction acknowledgment (or fail on the return form error), then
  // require the history entry rather than a draft or composer text match.
  const savedReturn=returns.getByRole("status").filter({hasText:/^Наблюдение записано\. Оно не отправлялось Grok\.$/});
  const returnError=returns.locator(":scope > details > p[role=alert]");
  await savedReturn.or(returnError).waitFor({state:"visible",timeout:30000});
  assert.equal(await returnError.isVisible(),false,"S2 return transaction failed");
  await returns.locator(".reflect-session-return-history").getByText(observation,{exact:true}).waitFor({state:"visible"});
  const final=await read();
  assert.ok(Array.isArray(final.returnCheckIns?.arrayValue?.values),"S2 committed return missing from exact session");
  const entries=final.returnCheckIns.arrayValue.values;
  assert.equal(entries.length,1);
  const entry=entries[0].mapValue.fields;
  assert.equal(entry.goalId.stringValue,id);
  assert.equal(entry.author.stringValue,"user");
  assert.equal(entry.text.stringValue,observation);
  assert.equal(entry.nextStep.stringValue,nextStep);
  assert.equal(final.chatHistory.arrayValue.values.length,4,"follow-up did not send AI message");
  docs=await linkedGoals();
  assert.equal(docs.length,1);
  assert.equal(docs[0].fields.subItems.arrayValue.values[0].mapValue.fields.completed.booleanValue,true);
  assert.equal(docs[0].fields.status.stringValue,"active","return does not automatically complete goal");
  await page.reload();
  assert.equal(await uidInSidebar(page),uid);
  await nav("Цели");
  await goal.getByText("Ваши возвращения к цели (1)",{exact:true}).click();
  await goal.getByText(observation,{exact:true}).waitFor();
  await goal.getByText(nextStep,{exact:false}).waitFor();
  console.log("S2_PROGRESS_FOLLOWUP_PASS");
  console.log("C1_S2_SYNTHETIC_INTELLECTUAL_CYCLE_PASS");
 }finally{
  try{
   if(created){
    const docs=await linkedGoals();
    for(const doc of docs){
     const id=doc.name.split("/").at(-1);
     // Delete only this test's own linked goal, never unrelated records.
     assert.match(id,/^[A-Za-z0-9_-]{1,128}$/);
     assert.equal(doc.fields.sessionId.stringValue,sessionId);
     assert.equal(doc.fields.sourceRecommendationKey.stringValue,newKey);
     await request(root+"/goals/"+id,{method:"DELETE"});
    }
    await request(url,{method:"DELETE"});
   }
  }finally{await page.setViewportSize(originalViewport);}
 }
}
module.exports={runIntellectualCycle};
