"use strict";
// AD6.5c.5a: real Chromium, Web Locks, storage, Auth and Firestore SDK;
// intentionally intercepted HTTP receipt, NOT a real deletion server or
// proof of provider-internal identity exclusion / remote drain.
const assert = require("node:assert/strict");
const {captureOpenDialogWidths}=require("./visual-s5.cjs");
const BASE = "http://127.0.0.1:3100";
const LOCK = "reflect:account-admission:v1";
const RECOVERY = "reflect:account-deletion-recovery:v1";
const API = BASE + "/v1/privacy/account-deletion";
const FIXTURE = "/tests/emulator/account-deletion-entry.jsx";
const TIMEOUT = 30000;
const ORIGINAL = "Synthetic AD65c5 baseline note";
const QUEUED = "Synthetic AD65c5 forbidden queued note";
const OTHER = "Synthetic AD65c5 independent note";
const draftKey = uid => "reflect:encrypted-draft:v1:" + uid + ":qa-native";
const getUid = page => page.evaluate(async()=>{
  const {auth}=await import("/src/firebase/config.js");
  await auth.authStateReady();
  return auth.currentUser?.uid || null;
});
async function note(page,text) {
  await page.getByPlaceholder("Что у вас на уме?").fill(text);
  await page.getByRole("button",{name:"Сохранить заметку"}).click();
}
async function visibleNote(page,text) {
  await page.locator(".reflect-journal-card p.whitespace-pre-wrap")
    .filter({hasText:text}).first().waitFor({timeout:TIMEOUT});
}
async function marker(page,phase,uid) {
  await page.waitForFunction(({key,phase,uid})=>{
    const raw=localStorage.getItem(key);
    if (!raw) return false;
    const row=JSON.parse(raw);
    return row.schemaVersion===1 && row.uid===uid && row.phase===phase;
  },{key:RECOVERY,phase,uid},{timeout:TIMEOUT});
}
async function remoteNotes(page,uid) {
  const token=await page.evaluate(async()=>{
    const {auth}=await import("/src/firebase/config.js");
    return auth.currentUser?.getIdToken();
  });
  assert.ok(token,"same-owner demo SDK token required");
  const response=await fetch("http://127.0.0.1:18081/v1/projects/demo-reflect-auth-qa/databases/(default)/documents/artifacts/reflect-8fdc8/users/"+encodeURIComponent(uid)+"/diaryNotes",{headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(10000)});
  assert.equal(response.status,200,"same-owner Firestore read must succeed");
  return JSON.stringify(await response.json());
}
async function verifyRemoteNotes(page,uid) {
  const body=await remoteNotes(page,uid);
  assert.ok(body.includes(ORIGINAL),"baseline actually persisted");
  assert.ok(!body.includes(QUEUED),"queued writer must not reach Firestore");
}
async function setup(context,protectBrowser,onReceipt) {
  await protectBrowser(context);
  // Keep the original browser navigation, HTTP document and Vite HTML
  // transformations. Only replace the exact local main module in this
  // isolated context. No route.fetch navigation replay, no Auth mock and
  // no modifications to the normal entry on disk or production bundle.
  await context.route(BASE+"/src/main.jsx",async route=>{
    if(route.request().method()!=="GET" || route.request().resourceType()!=="script")
      throw Error("unexpected QA main module request");
    await route.fulfill({status:200,contentType:"application/javascript; charset=utf-8",
      headers:{"Cache-Control":"no-store"},
      body:'import '+JSON.stringify(FIXTURE)+';'});
  });
  // Only these exact loopback URLs, no endpoint or network fallback.
  for (const url of [API,API+"/status"])
    await context.route(url,onReceipt);
}
// Never log a DOM dump, UID, URL query, raw error message or token.
async function diagnosedPage(context) {
  const page=await context.newPage();
  const errors=new Set();
  page.on("pageerror",error=>{
    const m=String(error.message);
    errors.add(/unsafe-account-deletion-composition/.test(m)?"unsafe-composition":
      /isolated deletion browser fixture only/.test(m)?"fixture-guard":
      /account-admission-blocked/.test(m)?"admission-blocked":
      /missing isolated deletion lifecycle/.test(m)?"missing-lifecycle":
      /dynamically imported module|module script|importing a module/i.test(m)?"module-load":
      /React|hook/i.test(m)?"react":"other-page-error");
  });
  let moduleStatus=null,authRequests=0,authResponses=0,authFailures=0;
  const authStatuses=[],authErrors=new Set(),networkFailures=new Set(),nativeFailures=[];
  let authPreflights=0;
  const signup=url=>{
    const u=new URL(url);
    return u.origin==="http://127.0.0.1:9099" && u.pathname.endsWith("accounts:signUp");
  };
  page.on("request",request=>{if(signup(request.url()))authRequests++;});
  page.on("requestfailed",request=>{
    if(!signup(request.url()))return;
    authFailures++;
    const code=request.failure()?.errorText||'';
    networkFailures.add(/^net::ERR_[A-Z0-9_]{1,64}$/.test(code)?code:'other');
  });
  // CDP captures browser-level CORS/preflight errors that Playwright's
  // requestfailed summary may collapse to ERR_FAILED. Record no URLs,
  // headers, credentials, request bodies or failedParameter values.
  const cdp=await context.newCDPSession(page);
  const authIds=new Map();
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent",event=>{
    if(!signup(event.request.url))return;
    if(event.request.method==="OPTIONS")authPreflights++;
    authIds.set(event.requestId,event.request.method==="OPTIONS"?"preflight":"signup");
  });
  cdp.on("Network.loadingFinished",event=>authIds.delete(event.requestId));
  cdp.on("Network.loadingFailed",event=>{
    const kind=authIds.get(event.requestId);
    if(!kind)return;
    authIds.delete(event.requestId);
    if(nativeFailures.length>=12)return;
    const category=(value,pattern)=>typeof value==="string" && pattern.test(value)?value:undefined;
    nativeFailures.push({kind,canceled:event.canceled===true,
      network:category(event.errorText,/^net::ERR_[A-Z0-9_]{1,64}$/),
      blocked:category(event.blockedReason,/^[a-z-]{1,64}$/),
      cors:category(event.corsErrorStatus?.corsError,/^[A-Za-z0-9]{1,80}$/)});
  });
  page.on("response",response=>{
    const url=new URL(response.url());
    if(url.origin===BASE && url.pathname===FIXTURE) moduleStatus=response.status();
    if(signup(response.url())){authResponses++;authStatuses.push(response.status());}
  });
  page.on("console",message=>{
    if(message.type()!=="error")return;
    const match=message.text().match(/^(Anonymous authentication failed:|Authentication listener failed:) (auth\/[a-z0-9-]{1,64}|unknown)$/);
    if(match)authErrors.add((match[1].startsWith("Anonymous")?"guest:":"observer:")+match[2]);
  });
  const diagnostic=async()=>{
    const state=await page.evaluate(()=>{
      const d=document.documentElement.dataset;
      const boot=['module','guard-pass','entry-created'].includes(d.qaDeletionBoot)?d.qaDeletionBoot:'not-entered';
      const lifecycle=['pending','ready','signed-out','attention'].includes(d.qaDeletionLifecycle)?d.qaDeletionLifecycle:'unknown';
      const has=(text)=>document.body.innerText.includes(text);
      let lockEvents=[];
      try{
        const events=JSON.parse(d.qaDeletionLocks||'[]');
        if(Array.isArray(events))lockEvents=events.slice(0,24).filter(x=>
          typeof x==='string' && /^(request|acquired|callback):(?:shared|exclusive|fulfilled|admission-blocked|recovery-blocked|auth\/[a-z0-9-]{1,64}|AbortError|SecurityError|NotSupportedError|InvalidStateError|TypeError|other)$/.test(x));
      }catch{/* diagnostic unavailable */}
      return {boot,lifecycle,lockEvents,webLocks:!!navigator.locks,
        bootScreen:!!document.querySelector('.reflect-boot'),
        welcome:has('Продолжить без регистрации'),
        failure:has('Ошибка проверки авторизации')||has('Не удалось восстановить вход'),
        quarantine:has('Удаление аккаунта — демо')||has('Доступ приостановлен')};
    }).catch(()=>({unavailable:true}));
    console.log("AD6.5c.5a diagnostic:",JSON.stringify({moduleStatus,authRequests,authResponses,authFailures,authPreflights,authStatuses,networkFailures:[...networkFailures],nativeFailures,authErrors:[...authErrors],errors:[...errors],state}));
  };
  return {page,diagnostic};
}
async function runDeletionBrowserSuite(browser,{protectBrowser,profile,uidInSidebar}) {
  if(process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:18081" ||
     process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:9099")
    throw Error("refusing native deletion QA outside demo emulators");
  const shared=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
  const independent=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
  let uid,starts=0,statuses=0,unexpected=0;
  try {
    await setup(shared,protectBrowser,async route=>{
      const request=route.request(),isStatus=request.url()===API+"/status";
      const authorization=request.headers()["authorization"]||"";
      let valid=false;
      try {
        const payload=JSON.parse(Buffer.from(authorization.split(".")[1],"base64url").toString());
        valid=authorization.startsWith("Bearer ") && payload.sub===uid &&
          request.headers()["x-firebase-appcheck"]==="synthetic-local-browser-fixture-only" &&
          request.method()==="POST" && request.postData()===(isStatus?'{}':'{"confirmed":true}');
      } catch { /* no token diagnostics */ }
      if (!valid) {unexpected++;await route.abort("blockedbyclient");return;}
      if(isStatus){statuses++;await route.fulfill({status:200,json:{status:"accepted"}});}
      else {starts++;await route.abort("failed");}
    });
    await setup(independent,protectBrowser,async route=>{unexpected++;await route.abort("blockedbyclient");});
    const {page:first,diagnostic}=await diagnosedPage(shared);
    try {
      await first.goto(BASE,{waitUntil:"domcontentloaded"});
      await profile(first,"Synthetic Deletion Native");
    } catch(error) {await diagnostic();throw error;}
    uid=await uidInSidebar(first);
    assert.equal(await getUid(first)===uid,true,"actual Auth matches workspace");
    await note(first,ORIGINAL);
    await visibleNote(first,ORIGINAL);

    const second=await shared.newPage();
    await second.goto(BASE,{waitUntil:"domcontentloaded"});
    await second.getByRole("button",{name:"Synthetic Deletion Native"}).waitFor({timeout:TIMEOUT});
    assert.equal(await getUid(second)===uid,true,"same-partition Auth restored");
    await visibleNote(second,ORIGINAL);
    const other=await independent.newPage();
    await other.goto(BASE,{waitUntil:"domcontentloaded"});
    await profile(other,"Synthetic Deletion Independent");
    const otherUid=await uidInSidebar(other);
    assert.equal(otherUid!==uid,true,"independent actual Auth owner");
    assert.equal(await other.getByText(ORIGINAL,{exact:true}).count(),0,"no cross-owner record");
    await first.evaluate(({own,foreign})=>{
      localStorage.setItem(own,"synthetic opaque owner fixture");
      localStorage.setItem(foreign,"synthetic opaque foreign fixture");
    },{own:draftKey(uid),foreign:draftKey(otherUid)});

    // Native cooperating shared lock in another tab, not a remote drain claim.
    // Wait for real lock-manager state, not arbitrary sleeps.
    const held=second.evaluate(lock=>navigator.locks.request(lock,{mode:"shared"},()=>new Promise(resolve=>{
      window.addEventListener("reflect-native-qa-release",resolve,{once:true});
    })),LOCK);
    await first.waitForFunction(async lock=>(await navigator.locks.query()).held.some(x=>x.name===lock&&x.mode==="shared"),LOCK,{timeout:TIMEOUT});
    await first.getByRole("button",{name:"Аккаунт и вход"}).click();
    await first.getByRole("button",{name:"Удаление аккаунта (демо)"}).click();
    const panel=first.getByRole("dialog",{name:"Удаление аккаунта — демо"});
    await panel.waitFor({timeout:TIMEOUT});
    await first.waitForFunction(()=>document.activeElement?.matches('.reflect-auth-card[role="dialog"]'));
    await first.keyboard.press("Tab");
    assert.equal(await panel.getByRole("checkbox").evaluate(el=>el===document.activeElement),true,"guest confirmation first keyboard stop");
    await first.keyboard.press("Shift+Tab");
    assert.equal(await panel.getByRole("button",{name:"Отмена",exact:true}).evaluate(el=>el===document.activeElement),true,"guest deletion reverse wrap");
    await first.keyboard.press("Tab");
    assert.equal(await panel.getByRole("checkbox").evaluate(el=>el===document.activeElement),true,"guest deletion forward wrap");
    console.log("S5_DELETION_FOCUS_PASS idle");
    assert.equal(await panel.getByRole("button",{name:"Отправить запрос на удаление"}).isDisabled(),true,"guest deletion requires confirmation");
    await captureOpenDialogWidths(first,panel,"deletion-guest-idle",panel.getByRole("checkbox"));
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button",{name:"Отправить запрос на удаление"}).click();
    await first.waitForFunction(async lock=>(await navigator.locks.query()).pending.some(x=>x.name===lock&&x.mode==="exclusive"),LOCK,{timeout:TIMEOUT});
    assert.equal(starts,0,"no HTTP intake while earlier shared lock is held");
    assert.equal(await first.evaluate(key=>localStorage.getItem(key)===null,RECOVERY),true,"intent not dispatched before exclusive acquisition");
    // This is an actual UI writer, queued behind exclusive intake. It must
    // re-read durable intent before entering the SDK mutation.
    await note(second,QUEUED);
    await first.waitForFunction(async lock=>(await navigator.locks.query()).pending.some(x=>x.name===lock&&x.mode==="shared"),LOCK,{timeout:TIMEOUT});
    await second.evaluate(()=>window.dispatchEvent(new Event("reflect-native-qa-release")));
    await held;
    await marker(first,"unconfirmed",uid);
    await second.getByRole("dialog",{name:"Удаление аккаунта — демо"}).waitFor({timeout:TIMEOUT});
    await first.getByText("Операция не подтверждена. Проверьте состояние запроса.",{exact:true}).waitFor({timeout:TIMEOUT});
    await captureOpenDialogWidths(first,first.getByRole("dialog",{name:"Удаление аккаунта — демо"}),"deletion-guest-unconfirmed",first.getByRole("button",{name:"Проверить статус запроса"}));
    await first.waitForFunction(async lock=>{const q=await navigator.locks.query();return ![...q.held,...q.pending].some(x=>x.name===lock);},LOCK,{timeout:TIMEOUT});
    assert.equal(starts,1,"exactly one intake");
    assert.equal(statuses,0,"no automatic status");
    for(const page of [first,second])
      assert.equal(await page.getByRole("button",{name:"Сохранить заметку"}).count(),0,"workspace no longer accessible");
    await verifyRemoteNotes(first,uid);
    assert.equal(await first.evaluate(key=>localStorage.getItem(key)!==null,draftKey(uid)),true,"uncertain receipt must not clear draft");
    console.log("PASS AD6.5c.5a: native cross-tab lock queues real UI writer; uncertain HTTP leaves durable intent and blocks both workspaces; Firestore baseline retained, queued write absent");

    await first.reload({waitUntil:"domcontentloaded"});
    await first.getByRole("button",{name:"Проверить статус запроса"}).waitFor({timeout:TIMEOUT});
    assert.equal(await getUid(first)===uid,true,"same real Auth principal after reload");
    assert.equal(starts,1,"no automatic retry on reload");
    assert.equal(statuses,0,"no automatic status on reload");
    await first.getByRole("button",{name:"Проверить статус запроса"}).click();
    await marker(first,"accepted",uid);
    await first.getByText("Запрос принят. Завершение удаления не подтверждено.",{exact:true}).waitFor({timeout:TIMEOUT});
    await first.keyboard.press("Escape");
    const acceptedPanel=first.getByRole("dialog",{name:"Удаление аккаунта — демо"});
    assert.equal(await acceptedPanel.isVisible(),true,"accepted quarantine cannot be dismissed");
    await first.keyboard.press("Tab");
    assert.equal(await acceptedPanel.evaluate(el=>el===document.activeElement),true,"no-action quarantine keeps focus");
    console.log("S5_DELETION_FOCUS_PASS accepted");
    await captureOpenDialogWidths(first,first.getByRole("dialog",{name:"Удаление аккаунта — демо"}),"deletion-guest-accepted",first.getByText("Запрос принят. Завершение удаления не подтверждено.",{exact:true}));
    await first.waitForFunction(key=>localStorage.getItem(key)===null,draftKey(uid),{timeout:TIMEOUT});
    assert.equal(await first.evaluate(key=>localStorage.getItem(key)!==null,draftKey(otherUid)),true,"foreign-owner draft retained");
    assert.equal(statuses,1,"one explicit status call");
    assert.equal(starts,1,"no duplicate intake");
    await first.reload({waitUntil:"domcontentloaded"});
    await first.getByRole("dialog",{name:"Удаление аккаунта — демо"}).waitFor({timeout:TIMEOUT});
    assert.equal(await first.getByRole("button",{name:"Сохранить заметку"}).count(),0,"accepted marker never reopens workspace");
    assert.equal(await first.getByRole("button",{name:"Повторить запрос на удаление"}).count(),0,"accepted marker never enables retry");
    assert.equal(await getUid(first)===uid,true,"no replacement guest");
    await note(other,OTHER);
    await visibleNote(other,OTHER);
    assert.equal(await getUid(other)===otherUid,true,"independent owner remains functional");
    assert.equal(await other.getByText(ORIGINAL,{exact:true}).count(),0,"no owner data leak");
    assert.equal(starts===1 && statuses===1 && unexpected===0,true,"strict synthetic receipt traffic");
    console.log("PASS AD6.5c.5a: same-owner reload and explicit status receipt, scoped local cleanup, accepted quarantine and separate actual Auth/Firestore owner preserved");
    console.log("C1_NATIVE_BROWSER_COMPOSITION_PASS");
    await runOfflineDeletionSuite(browser,{protectBrowser,profile,uidInSidebar});
    await runRegisteredDeletionSuite(browser,{protectBrowser,profile,uidInSidebar});
    await runRecoveryNegativeSuite(browser,{protectBrowser,profile,uidInSidebar});
  } finally {
    await Promise.allSettled([shared.close(),independent.close()]);
  }
}

// AD6.5c.5b: actual pending SDK offline mutation; not a synthetic held lock.
// Only one cooperating browser partition. No crash or remote drain claim.
async function runOfflineDeletionSuite(browser,{protectBrowser,profile,uidInSidebar}) {
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
  const baseline="Synthetic AD65c5b baseline";
  const pendingText="Synthetic AD65c5b pending offline note";
  let uid,starts=0,unexpected=0;
  try {
    await setup(context,protectBrowser,async route=>{
      const request=route.request();
      let valid=false;
      try {
        const authorization=request.headers()["authorization"]||"";
        const payload=JSON.parse(Buffer.from(authorization.split(".")[1],"base64url").toString());
        valid=request.url()===API && request.method()==="POST" &&
          authorization.startsWith("Bearer ") && payload.sub===uid &&
          request.headers()["x-firebase-appcheck"]==="synthetic-local-browser-fixture-only" &&
          request.postData()==='{"confirmed":true}';
      }catch{/* no credentials or payload diagnostics */}
      if(!valid){unexpected++;await route.abort("blockedbyclient");return;}
      starts++;
      await route.fulfill({status:202,json:{status:"accepted"}});
    });
    const boot=await diagnosedPage(context);
    const writer=boot.page;
    try{
      await writer.goto(BASE,{waitUntil:"domcontentloaded"});
      await profile(writer,"Synthetic Offline Deletion");
    }catch(error){await boot.diagnostic();throw error;}
    uid=await uidInSidebar(writer);
    await note(writer,baseline);
    await visibleNote(writer,baseline);
    assert.ok((await remoteNotes(writer,uid)).includes(baseline),"baseline confirmed remotely before offline");
    const deleting=await context.newPage();
    await deleting.goto(BASE,{waitUntil:"domcontentloaded"});
    await deleting.getByRole("button",{name:"Synthetic Offline Deletion"}).waitFor({timeout:TIMEOUT});
    await visibleNote(deleting,baseline);
    assert.equal(await getUid(deleting)===uid,true,"same real owner in second tab");
    await writer.evaluate(async key=>{
      localStorage.setItem(key,"synthetic opaque offline draft");
      const {db}=await import("/src/firebase/config.js");
      const {disableNetwork}=await import("/tests/emulator/account-deletion-entry.jsx");
      await disableNetwork(db);
    },draftKey(uid));
    await note(writer,pendingText);
    // Actual Firestore pending-writes metadata, not optimistic UI alone.
    await writer.evaluate(async({uid,text})=>{
      const {db,appId}=await import("/src/firebase/config.js");
      const {collection,onSnapshot}=await import("/tests/emulator/account-deletion-entry.jsx");
      await new Promise((resolve,reject)=>{
        let stop;
        const finish=(error)=>{clearTimeout(timer);stop?.();error?reject(error):resolve();};
        const timer=setTimeout(()=>finish(Error("pending SDK write not observed")),10000);
        stop=onSnapshot(collection(db,"artifacts",appId,"users",uid,"diaryNotes"),
          {includeMetadataChanges:true},snapshot=>{
            if(snapshot.docs.some(doc=>doc.metadata.hasPendingWrites &&
                JSON.stringify(doc.data()).includes(text)))finish();
          },()=>finish(Error("offline metadata observation failed")));
      });
    },{uid,text:pendingText});
    await deleting.waitForFunction(async lock=>(await navigator.locks.query()).held.some(x=>x.name===lock&&x.mode==="shared"),LOCK,{timeout:TIMEOUT});
    assert.ok(!(await remoteNotes(deleting,uid)).includes(pendingText),"offline mutation not yet committed");
    await deleting.getByRole("button",{name:"Аккаунт и вход"}).click();
    await deleting.getByRole("button",{name:"Удаление аккаунта (демо)"}).click();
    const panel=deleting.getByRole("dialog",{name:"Удаление аккаунта — демо"});
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button",{name:"Отправить запрос на удаление"}).click();
    await deleting.waitForFunction(async lock=>(await navigator.locks.query()).pending.some(x=>x.name===lock&&x.mode==="exclusive"),LOCK,{timeout:TIMEOUT});
    assert.equal(starts,0,"no dispatch while real offline SDK promise pending");
    // Existing admission deadline: only the queued exclusive request aborts.
    await panel.getByText("Операция не подтверждена. Проверьте состояние запроса.",{exact:true}).waitFor({timeout:TIMEOUT});
    const locks=await deleting.evaluate(lock=>navigator.locks.query().then(q=>({
      held:q.held.some(x=>x.name===lock&&x.mode==="shared"),
      queued:q.pending.some(x=>x.name===lock&&x.mode==="exclusive")
    })),LOCK);
    assert.deepEqual(locks,{held:true,queued:false},"offline writer retains lock after deletion queue timeout");
    assert.equal(starts,0,"timeout never dispatches intake");
    assert.equal(await deleting.evaluate(key=>localStorage.getItem(key)===null,RECOVERY),true,"no intent before actual dispatch");
    assert.equal(await deleting.evaluate(key=>localStorage.getItem(key)!==null,draftKey(uid)),true,"timeout preserves local draft");
    assert.ok(!(await remoteNotes(deleting,uid)).includes(pendingText),"no remote write while SDK offline");
    console.log("PASS AD6.5c.5b: actual pending offline SDK write retains native shared lock after exclusive queue timeout; no deletion dispatch, recovery marker or draft cleanup");
    await writer.evaluate(async()=>{
      const {db}=await import("/src/firebase/config.js");
      const {enableNetwork,waitForPendingWrites}=await import("/tests/emulator/account-deletion-entry.jsx");
      await enableNetwork(db);
      await waitForPendingWrites(db);
    });
    await deleting.waitForFunction(async lock=>{const q=await navigator.locks.query();return ![...q.held,...q.pending].some(x=>x.name===lock);},LOCK,{timeout:TIMEOUT});
    assert.ok((await remoteNotes(deleting,uid)).includes(pendingText),"actual offline write committed after reconnect");
    assert.equal(starts,0,"reconnect never automatically retries deletion");
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button",{name:"Отправить запрос на удаление"}).click();
    await marker(deleting,"accepted",uid);
    await panel.getByText("Запрос принят. Завершение удаления не подтверждено.",{exact:true}).waitFor({timeout:TIMEOUT});
    await writer.getByRole("dialog",{name:"Удаление аккаунта — демо"}).waitFor({timeout:TIMEOUT});
    await deleting.waitForFunction(key=>localStorage.getItem(key)===null,draftKey(uid),{timeout:TIMEOUT});
    assert.equal(starts===1&&unexpected===0,true,"exactly one renewed explicit intake after settlement");
    assert.equal(await writer.getByRole("button",{name:"Сохранить заметку"}).count(),0,"writer workspace quarantined after receipt");
    console.log("PASS AD6.5c.5b: actual SDK reconnect commits offline note, explicit renewed intake only, scoped cleanup and cross-tab quarantine");
    console.log("C1_NATIVE_OFFLINE_ADMISSION_PASS");
  }finally{await context.close();}
}

// AD6.5c.5c: real password provider reauthentication under the retained
// lane; synthetic HTTP only. Not proof of provider-level identity exclusion.
async function runRegisteredDeletionSuite(browser,{protectBrowser,profile,uidInSidebar}) {
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:"block"});
  const password="Synthetic-Deletion-Reauth-2026!";
  const wrong="Synthetic-Wrong-Deletion-2026!";
  const baseline="Synthetic AD65c5c registered baseline";
  const authStatuses=[];
  let uid,starts=0,statuses=0,unexpected=0;
  try{
    await setup(context,protectBrowser,async route=>{
      const request=route.request(),isStatus=request.url()===API+"/status";
      let valid=false;
      try{
        const authorization=request.headers()["authorization"]||"";
        const payload=JSON.parse(Buffer.from(authorization.split(".")[1],"base64url").toString());
        valid=authorization.startsWith("Bearer ") && payload.sub===uid &&
          request.headers()["x-firebase-appcheck"]==="synthetic-local-browser-fixture-only" &&
          request.method()==="POST" && request.postData()===(isStatus?'{}':'{"confirmed":true}') &&
          authStatuses.at(-1)===200;
      }catch{/* no credentials or payload diagnostics */}
      if(!valid){unexpected++;await route.abort("blockedbyclient");return;}
      if(isStatus){statuses++;await route.fulfill({status:200,json:{status:"accepted"}});}
      else{starts++;await route.abort("failed");}
    });
    const boot=await diagnosedPage(context),page=boot.page;
    page.on("response",response=>{
      const url=new URL(response.url());
      if(url.origin==="http://127.0.0.1:9099" &&
         url.pathname.endsWith("accounts:signInWithPassword") &&
         response.request().method()==="POST")authStatuses.push(response.status());
    });
    try{
      await page.goto(BASE,{waitUntil:"domcontentloaded"});
      await profile(page,"Synthetic Registered Deletion");
    }catch(error){await boot.diagnostic();throw error;}
    uid=await uidInSidebar(page);
    await note(page,baseline);
    await visibleNote(page,baseline);
    await page.getByRole("button",{name:"Аккаунт и вход"}).click();
    await page.getByLabel("Email").fill("reflect-synthetic-deletion-reauth@example.test");
    await page.getByLabel("Пароль",{exact:true}).fill(password);
    await page.getByLabel("Повторите пароль",{exact:true}).fill(password);
    await page.getByRole("button",{name:"Создать аккаунт"}).click();
    await page.getByText("Email ещё не подтверждён",{exact:true}).waitFor({timeout:TIMEOUT});
    await page.getByRole("button",{name:"Закрыть"}).click();
    await page.getByRole("dialog").waitFor({state:"hidden",timeout:TIMEOUT});
    await page.reload({waitUntil:"domcontentloaded"});
    await page.getByRole("button",{name:"Synthetic Registered Deletion"}).waitFor({timeout:TIMEOUT});
    assert.equal(await getUid(page)===uid,true,"registration and reload preserve actual UID");
    assert.equal(await page.evaluate(async()=>{
      const {auth}=await import("/src/firebase/config.js");
      return auth.currentUser?.isAnonymous===false &&
        auth.currentUser.providerData.some(p=>p.providerId==="password");
    }),true,"actual password provider required");
    assert.ok((await remoteNotes(page,uid)).includes(baseline),"registered owner baseline retained");
    authStatuses.length=0;
    // Use the actual theme control on the existing registered-owner journey.
    if(await page.locator(".reflect-app").getAttribute("data-theme")!=="light")
      await page.getByRole("button",{name:"Включить светлую тему"}).click();
    await page.waitForFunction(()=>document.querySelector(".reflect-app")?.dataset.theme==="light");
    await page.evaluate(key=>localStorage.setItem(key,"synthetic registered draft"),draftKey(uid));
    await page.getByRole("button",{name:"Аккаунт и вход"}).click();
    await page.getByRole("button",{name:"Удаление аккаунта (демо)"}).click();
    const panel=page.getByRole("dialog",{name:"Удаление аккаунта — демо"});
    const input=panel.getByLabel("Текущий пароль для удаления");
    const start=panel.getByRole("button",{name:"Отправить запрос на удаление"});
    const status=panel.getByRole("button",{name:"Проверить статус запроса"});
    const attention=panel.getByText("Операция не подтверждена. Проверьте состояние запроса.",{exact:true});
    await panel.getByRole("checkbox").check();
    assert.equal(await start.isDisabled(),true,"registered deletion needs password");
    await captureOpenDialogWidths(page,panel,"deletion-registered-idle",input);
    await input.fill(wrong);
    await start.click();
    await attention.waitFor({timeout:TIMEOUT});
    assert.equal(authStatuses.length,1,"one real incorrect-password SDK request");
    assert.equal(authStatuses[0]>=400,true,"emulator rejected incorrect password");
    assert.equal(await input.inputValue(),"","password cleared after failed attempt");
    assert.equal(await getUid(page)===uid,true,"incorrect password does not replace principal");
    assert.equal(starts===0&&statuses===0&&unexpected===0,true,"no deletion HTTP after failed reauth");
    assert.equal(await page.evaluate(key=>localStorage.getItem(key)===null,RECOVERY),true,"no durable intent from failed reauth");
    assert.equal(await page.evaluate(key=>localStorage.getItem(key)!==null,draftKey(uid)),true,"draft preserved");
    await input.fill(password);
    await panel.getByRole("checkbox").check();
    await start.click();
    await marker(page,"unconfirmed",uid);
    await attention.waitFor({timeout:TIMEOUT});
    assert.deepEqual(authStatuses.slice(1),[200],"real successful reauth before intake");
    assert.equal(starts,1,"one explicitly authorized intake");
    assert.equal(await getUid(page)===uid,true,"successful reauth preserves actual UID");
    assert.equal(await page.evaluate(key=>localStorage.getItem(key)!==null,draftKey(uid)),true,"uncertain intake preserves draft");
    console.log("PASS AD6.5c.5c: real password provider rejects incorrect credential before intake; renewed valid reauth preserves UID and authorizes one uncertain intake");

    await page.reload({waitUntil:"domcontentloaded"});
    await status.waitFor({timeout:TIMEOUT});
    assert.equal(await getUid(page)===uid,true,"same registered owner restored during recovery");
    assert.equal(starts===1&&statuses===0,true,"no automatic intake or status on reload");
    assert.equal(await status.isDisabled(),true,"registered status needs password again");
    await captureOpenDialogWidths(page,panel,"deletion-registered-unconfirmed",status);
    await input.fill(wrong);
    await status.click();
    await attention.waitFor({timeout:TIMEOUT});
    assert.equal(authStatuses.length,3,"one additional incorrect-password reauth for status");
    assert.equal(authStatuses[2]>=400,true,"wrong status credential rejected by emulator");
    assert.equal(statuses,0,"no status HTTP after failed reauth");
    await marker(page,"unconfirmed",uid);
    assert.equal(await input.inputValue(),"","failed status password cleared");
    await input.fill(password);
    await status.click();
    await marker(page,"accepted",uid);
    await panel.getByText("Запрос принят. Завершение удаления не подтверждено.",{exact:true}).waitFor({timeout:TIMEOUT});
    await captureOpenDialogWidths(page,panel,"deletion-registered-accepted",panel.getByText("Запрос принят. Завершение удаления не подтверждено.",{exact:true}));
    await page.waitForFunction(key=>localStorage.getItem(key)===null,draftKey(uid),{timeout:TIMEOUT});
    assert.equal(authStatuses.length===4&&authStatuses[3]===200,true,"explicit status reauth succeeded");
    assert.equal(starts===1&&statuses===1&&unexpected===0,true,"strict synthetic receipt traffic");
    assert.equal(await getUid(page)===uid,true,"same registered UID after status receipt");
    assert.equal(await page.getByRole("button",{name:"Сохранить заметку"}).count(),0,"workspace quarantined");
    assert.ok((await remoteNotes(page,uid)).includes(baseline),"synthetic receipt is not actual deletion");
    console.log("PASS AD6.5c.5c: registered recovery reload requires fresh password reauth; invalid credential sends no status, valid credential correlates synthetic receipt and scoped cleanup");
    console.log("C1_NATIVE_REGISTERED_REAUTH_PASS");
  }finally{await context.close();}
}

// AD6.7 browser recovery: actual synthetic Auth principals and browser storage.
// The HTTP responses remain intercepted; no real server deletion or provider
// identity exclusion claim. Negative markers are intentionally seeded only
// in isolated QA contexts, never in a production profile.
async function runRecoveryNegativeSuite(browser,{protectBrowser,profile,uidInSidebar}) {
  const options={viewport:{width:1440,height:900},serviceWorkers:"block"};
  const owner=await browser.newContext(options);
  const foreign=await browser.newContext(options);
  const signedOut=await browser.newContext(options);
  let uid,starts=0,statuses=0,unexpected=0;
  const baseline="Synthetic AD67 recovery baseline";
  const panelFor=page=>page.getByRole("dialog",{name:"Удаление аккаунта — демо"});
  const attentionFor=page=>panelFor(page).getByText("Операция не подтверждена. Проверьте состояние запроса.",{exact:true});
  const idleLocks=page=>page.waitForFunction(async lock=>{
    const q=await navigator.locks.query();
    return ![...q.held,...q.pending].some(x=>x.name===lock);
  },LOCK,{timeout:TIMEOUT});
  async function assertBlocked(page,expectedUid,key,expectedRaw){
    const panel=panelFor(page);
    await panel.getByText("Операция недоступна. Состояние требует проверки.",{exact:true}).waitFor({timeout:TIMEOUT});
    assert.equal(await getUid(page)===expectedUid,true,"actual Auth identity unchanged in negative recovery");
    assert.equal(await panel.getByRole("button",{name:"Проверить статус запроса"}).count(),0,"negative recovery cannot check status");
    assert.equal(await panel.getByRole("button",{name:"Повторить запрос на удаление"}).count(),0,"negative recovery cannot retry");
    assert.equal(await panel.getByRole("button",{name:"Отправить запрос на удаление"}).count(),0,"negative recovery cannot start");
    assert.equal(await page.getByRole("button",{name:"Сохранить заметку"}).count(),0,"negative recovery has no workspace");
    assert.equal(await page.getByRole("button",{name:"Продолжить без регистрации"}).count(),0,"negative recovery has no replacement guest action");
    assert.equal(await page.evaluate(({key,expectedRaw})=>localStorage.getItem(key)===expectedRaw,{key,expectedRaw}),true,"negative recovery does not rewrite marker");
    await idleLocks(page);
  }
  async function bootProfile(context,name){
    const boot=await diagnosedPage(context),page=boot.page;
    try{
      await page.goto(BASE,{waitUntil:"domcontentloaded"});
      await profile(page,name);
    }catch(error){await boot.diagnostic();throw error;}
    return page;
  }
  try{
    await setup(owner,protectBrowser,async route=>{
      const request=route.request(),isStatus=request.url()===API+"/status";
      let valid=false;
      try{
        const authorization=request.headers()["authorization"]||"";
        const payload=JSON.parse(Buffer.from(authorization.split(".")[1],"base64url").toString());
        valid=authorization.startsWith("Bearer ") && payload.sub===uid &&
          request.headers()["x-firebase-appcheck"]==="synthetic-local-browser-fixture-only" &&
          request.method()==="POST" && request.postData()===(isStatus?'{}':'{"confirmed":true}');
      }catch{/* do not print credentials */}
      if(!valid){unexpected++;await route.abort("blockedbyclient");return;}
      if(isStatus){
        statuses++;
        await route.fulfill({status:200,json:{status:"not-requested"}});
      }else{
        starts++;
        if(starts===1)await route.abort("failed");
        else if(starts===2)await route.fulfill({status:202,json:{status:"accepted"}});
        else{unexpected++;await route.abort("blockedbyclient");}
      }
    });
    const denyReceipt=async route=>{unexpected++;await route.abort("blockedbyclient");};
    await setup(foreign,protectBrowser,denyReceipt);
    await setup(signedOut,protectBrowser,denyReceipt);
    const page=await bootProfile(owner,"Synthetic AD67 Recovery");
    uid=await uidInSidebar(page);
    await note(page,baseline);
    await visibleNote(page,baseline);
    await page.evaluate(key=>localStorage.setItem(key,"synthetic recovery draft"),draftKey(uid));
    await page.getByRole("button",{name:"Аккаунт и вход"}).click();
    await page.getByRole("button",{name:"Удаление аккаунта (демо)"}).click();
    const panel=panelFor(page);
    await panel.getByRole("checkbox").check();
    await panel.getByRole("button",{name:"Отправить запрос на удаление"}).click();
    await marker(page,"unconfirmed",uid);
    await attentionFor(page).waitFor({timeout:TIMEOUT});
    await idleLocks(page);
    assert.equal(starts===1&&statuses===0&&unexpected===0,true,"one lost intake response only");
    const raw=await page.evaluate(key=>localStorage.getItem(key),RECOVERY);

    // Actual foreign SDK principal in its own storage partition. Seed only
    // the copied synthetic marker and opaque draft fixtures before reload.
    const other=await bootProfile(foreign,"Synthetic AD67 Foreign");
    const otherUid=await uidInSidebar(other);
    assert.notEqual(otherUid,uid,"actual distinct owner");
    await other.evaluate(({key,raw,first,second})=>{
      localStorage.setItem(key,raw);
      localStorage.setItem(first,"synthetic pending owner draft");
      localStorage.setItem(second,"synthetic foreign owner draft");
    },{key:RECOVERY,raw,first:draftKey(uid),second:draftKey(otherUid)});
    await other.reload({waitUntil:"domcontentloaded"});
    await assertBlocked(other,otherUid,RECOVERY,raw);
    assert.equal(await other.evaluate(keys=>keys.every(k=>localStorage.getItem(k)!==null),[draftKey(uid),draftKey(otherUid)]),true,"foreign recovery never cleans drafts");

    // Actual fresh null Auth; marker is present before application startup.
    // Record signup requests, not tokens or URL queries.
    await signedOut.addInitScript(({key,raw})=>{
      if(location.origin==="http://127.0.0.1:3100")localStorage.setItem(key,raw);
    },{key:RECOVERY,raw});
    const empty=await signedOut.newPage();
    let guestRequests=0;
    empty.on("request",request=>{
      const url=new URL(request.url());
      if(url.origin==="http://127.0.0.1:9099" && url.pathname.endsWith("accounts:signUp") && request.method()==="POST")guestRequests++;
    });
    await empty.goto(BASE,{waitUntil:"domcontentloaded"});
    await assertBlocked(empty,null,RECOVERY,raw);
    assert.equal(guestRequests,0,"pending recovery suppresses automatic guest signup");

    // Corrupt marker with actual restored SDK owner. No cleanup and no
    // automatic reopening if this mounted gate later sees marker removal.
    const corrupt="synthetic-invalid-recovery-record";
    await other.evaluate(({key,corrupt})=>localStorage.setItem(key,corrupt),{key:RECOVERY,corrupt});
    await other.reload({waitUntil:"domcontentloaded"});
    await assertBlocked(other,otherUid,RECOVERY,corrupt);
    await other.evaluate(key=>{
      localStorage.removeItem(key);
      window.dispatchEvent(new Event("focus"));
    },RECOVERY);
    await assertBlocked(other,otherUid,RECOVERY,null);
    assert.equal(await other.evaluate(keys=>keys.every(k=>localStorage.getItem(k)!==null),[draftKey(uid),draftKey(otherUid)]),true,"corrupt recovery never cleans drafts");
    assert.equal(starts===1&&statuses===0&&unexpected===0,true,"negative contexts generated no deletion HTTP");
    console.log("PASS AD6.7: real foreign and null Auth sessions plus corrupt storage fail closed; no replacement guest, deletion request, draft cleanup or reopening after marker removal");

    await page.reload({waitUntil:"domcontentloaded"});
    const status=panel.getByRole("button",{name:"Проверить статус запроса"});
    const retry=panel.getByRole("button",{name:"Повторить запрос на удаление"});
    await status.waitFor({timeout:TIMEOUT});
    assert.equal(await getUid(page)===uid,true,"same actual owner restored");
    assert.equal(starts===1&&statuses===0,true,"no automatic retry or status after reload");
    await status.click();
    await attentionFor(page).waitFor({timeout:TIMEOUT});
    await idleLocks(page);
    await marker(page,"unconfirmed",uid);
    assert.equal(starts===1&&statuses===1&&unexpected===0,true,"not-requested observation does not trigger intake");
    assert.equal(await page.evaluate(key=>localStorage.getItem(key)!==null,draftKey(uid)),true,"not-requested cannot clear local draft");
    assert.equal(await retry.isDisabled(),true,"renewed retry requires confirmation");
    await panel.getByRole("checkbox").check();
    await retry.click();
    await marker(page,"accepted",uid);
    await panel.getByText("Запрос принят. Завершение удаления не подтверждено.",{exact:true}).waitFor({timeout:TIMEOUT});
    await page.waitForFunction(key=>localStorage.getItem(key)===null,draftKey(uid),{timeout:TIMEOUT});
    await idleLocks(page);
    assert.equal(starts===2&&statuses===1&&unexpected===0,true,"one explicit retry only");
    assert.equal(await getUid(page)===uid,true,"retry preserves SDK identity");
    assert.ok((await remoteNotes(page,uid)).includes(baseline),"synthetic receipt not remote deletion");
    console.log("PASS AD6.7: not-requested status preserves unconfirmed intent and draft; only renewed explicit retry accepts synthetic receipt");
    console.log("C1_NATIVE_RECOVERY_NEGATIVE_PASS");
  }finally{await Promise.allSettled([owner.close(),foreign.close(),signedOut.close()]);}
}
module.exports={runDeletionBrowserSuite};
