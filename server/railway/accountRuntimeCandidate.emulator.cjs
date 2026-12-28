"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
const {Readable}=require("node:stream");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const {createAccountRuntimeCandidate}=require("./accountRuntimeCandidate.cjs");
const {createRuntime,PROTOTYPE_RUNTIME_PROFILE}=require("./index.cjs");
const {SCOPE,CONSENT_VERSION}=require("../privacy/contextConsent.cjs");
test("A5.4 real SDK candidate consent list, preview, replay and revocation",{timeout:60000},async()=>{
 const actual=initializeApp({projectId:"demo-reflect-r139"},"a54-"+randomUUID());
 const db=getFirestore(actual);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
 const uid="fixture-"+randomUUID(),foreign="fixture-"+randomUUID(),now=Date.now();
 const app={options:{projectId}};
 // Real Firestore transactions; synthetic Auth/App Check only, never live verification.
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),runTransaction:(...args)=>db.runTransaction(...args)};
 const auth={app,verifyIdToken:async(_token,revoke)=>{assert.equal(revoke,true);return {uid};},getUser:async()=>({uid,disabled:false,emailVerified:true,email:"fixture@example.invalid"})};
 const appCheck={app,verifyToken:async(_token,opts)=>{assert.equal(opts.consume,true);return {appId,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+60}};}};
 const root="_reflectAiPrivate/reflect-8fdc8/",sourceId="s1",grantId="grant-fixture-0001";
 const session=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sourceId);
 const other=db.doc("artifacts/reflect-8fdc8/users/"+foreign+"/sessions/"+sourceId);
 const marker=db.doc(root+"accountRevocations/"+uid);
 const refs=[session,other,marker,...["entitlements","contextConsentQuotas","contextPreviewQuotas"].map(k=>db.doc(root+k+"/"+uid)),db.doc(root+"contextGrants/"+uid+"/grants/"+grantId)];
 const dispatch=createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:{locallyEnabled:true,projectId,appId,origin,db:facade,auth,appCheck,clock:()=>now,deleteField:()=>FieldValue.delete(),provenance:{activeKeyId:"fixture",keys:[{keyId:"fixture",key:Buffer.alloc(32,7)}]}}});
 async function post(url,body,token="fixture-"+randomUUID()){
  refs.push(db.doc(root+"appCheckReplayTokens/"+createHash("sha256").update(token).digest("hex")));
  const payload=Buffer.from(JSON.stringify(body)),req=Readable.from([payload]);
  Object.assign(req,{url,method:"POST",headers:{origin,"content-type":"application/json","content-length":String(payload.length),authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":token}});
  const res={writeHead(status){this.status=status;},end(raw){this.body=JSON.parse(raw);}};
  await dispatch(req,res);return res;
 }
 try{
  await session.set({ownerUid:uid,chatHistory:[{role:"user",content:"Synthetic question"},{role:"assistant",content:"Synthetic answer"}]});
  await other.set({ownerUid:foreign,chatHistory:[{role:"user",content:"FOREIGN_FIXTURE"}]});
  await db.doc(root+"entitlements/"+uid).set({enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:new Date(now+60000)});
  const consent="/v1/privacy/context-consent",preview="/v1/privacy/context-preview";
  const grant=await post(consent,{action:"grant",grantId,sourceId,scope:SCOPE,consentVersion:CONSENT_VERSION});
  assert.equal(grant.status,200);
  const token="fixture-"+randomUUID();
  const list=await post(consent,{action:"list"},token);
  assert.equal(list.status,200);assert.equal(list.body.grants.length,1);assert.equal(list.body.grants[0].grantId,grantId);
  assert.equal((await post(preview,{grantId,sourceId,scope:SCOPE},token)).status,401);
  const result=await post(preview,{grantId,sourceId,scope:SCOPE});
  assert.equal(result.status,200);assert.deepEqual(result.body.turns.map(t=>t.content),["Synthetic question","Synthetic answer"]);
  assert.doesNotMatch(JSON.stringify(result.body),/FOREIGN_FIXTURE/);
  // Same real SDK candidate: atomic source revocation and derived-memory
  // isolation, with no hosted cleanup execution or provider transport.
  const {DELETION_FLAG,JOB_ROOT,jobId}=require("../privacy/provenanceRetention.cjs");
  const flag=db.doc(DELETION_FLAG),job=db.doc(JOB_ROOT+"/"+jobId(uid,sourceId));
  const owner="artifacts/reflect-8fdc8/users/"+uid;
  const sourceFence=db.doc(owner+"/memoryControl/sourceCleanup"),derived=db.doc(owner+"/memoryEvents/e1");
  const guard=db.doc(root+"attemptOwners/"+uid+"/sessions/"+sourceId);
  assert.equal((await flag.get()).exists,false);
  const revision=db.doc(owner+"/sessionDirectoryControl/revision");
  refs.push(flag,job,sourceFence,derived,guard,revision,db.doc(root+"sessionDeletionQuotas/"+uid));
  await flag.set({enabled:true});
  await derived.set({synthetic:true,sessionId:sourceId});
  const deletion=()=>post("/v1/privacy/session-deletion",{confirmed:true,sessionId:sourceId});
  const deleted=await deletion();
  assert.equal(deleted.status,200);assert.deepEqual(deleted.body,{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
  assert.equal((await session.get()).exists,false);
  assert.deepEqual((await revision.get()).data(),{version:1});
  assert.equal((await guard.get()).data().provenanceRevoked,true);
  const expected={schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"};
  assert.deepEqual((await sourceFence.get()).data(),expected);
  const pending={schemaVersion:1,uid,sessionId:sourceId,status:"pending",memoryCleanupRequired:true};
  assert.deepEqual((await job.get()).data(),pending);
  assert.deepEqual((await derived.get()).data(),{synthetic:true,sessionId:sourceId});
  assert.equal((await deletion()).status,200);
  assert.deepEqual((await revision.get()).data(),{version:1});
  assert.deepEqual((await job.get()).data(),pending);
  console.log("C1_S3_DIRECTORY_DELETE_REVISION_ATOMIC_PASS");
  // The ordinary worker must not claim this job or report it complete.
  const {createProvenanceRetentionWorker}=require("../privacy/provenanceRetentionWorker.cjs");
  const worker=createProvenanceRetentionWorker({db:facade,projectId,deleteField:()=>FieldValue.delete(),accountFenceEnabled:true});
  const sweep=await worker.runBatch({diagnostics:true});
  assert.equal(sweep.scanned,1);assert.equal(sweep.completed,0);assert.equal(sweep.pending,1);
  assert.equal(sweep.health.stale,1);
  assert.deepEqual((await job.get()).data(),pending);
  assert.deepEqual((await sourceFence.get()).data(),expected);
  assert.deepEqual((await derived.get()).data(),{synthetic:true,sessionId:sourceId});
  assert.equal((await post(preview,{grantId,sourceId,scope:SCOPE})).status,403);
  console.log("C1_S3_HOSTED_DERIVED_ISOLATION_CANDIDATE_PASS");
  // Extend the existing lifecycle fixture using the exact same trusted
  // retention composition, with real Admin SDK query projections.
  const {createProvenanceRetention}=require("../privacy/provenanceRetention.cjs");
  const directory=createProvenanceRetention({db:facade,projectId,clock:()=>now,deleteField:()=>FieldValue.delete(),accountFenceEnabled:true,requireDeletionFlag:true,isolateDerivedMemory:true});
  const alive=db.doc(owner+"/sessions/active"),malformed=db.doc(owner+"/sessions/malformed"),wrong=db.doc(owner+"/sessions/wrong");
  const malformedGuard=db.doc(root+"attemptOwners/"+uid+"/sessions/malformed");
  refs.push(alive,malformed,wrong,malformedGuard);
  await Promise.all([session.set({chatHistory:[{content:"REVOKED_FIXTURE"}]}),alive.set({ownerUid:uid,chatHistory:[{content:"ACTIVE_PRIVATE_FIXTURE"}]}),malformed.set({}),malformedGuard.set({provenanceRevoked:"false"}),wrong.set({ownerUid:foreign})]);
  assert.deepEqual(await directory.listReadableSessionIds({},{uid}),{ids:["active"],nextAfter:null});
  assert.deepEqual(await directory.listReadableSessionIds({after:"active"},{uid}),{ids:[],nextAfter:null});
  // Pagination must preserve every active row, not return the revoked ID
  // as a cursor, and never require reading transcript fields.
  const pageRefs=Array.from({length:130},(_,i)=>db.doc(owner+"/sessions/page-"+String(i).padStart(3,"0")));
  refs.push(...pageRefs);
  const pageBatch=db.batch();for(const ref of pageRefs)pageBatch.set(ref,{ownerUid:uid});await pageBatch.commit();
  const firstPage=await directory.listReadableSessionIds({},{uid});
  assert.equal(firstPage.ids.length,128);assert.equal(firstPage.nextAfter,"page-126");
  const secondPage=await directory.listReadableSessionIds({after:firstPage.nextAfter},{uid});
  assert.deepEqual(secondPage,{ids:["page-127","page-128","page-129"],nextAfter:null});
  assert.deepEqual([...firstPage.ids,...secondPage.ids],["active",...pageRefs.map(ref=>ref.id)]);
  assert.deepEqual((await session.get()).data(),{chatHistory:[{content:"REVOKED_FIXTURE"}]});
  console.log("C1_S3_GUARDED_SESSION_DIRECTORY_PAGINATION_PASS");
  // Verify the new exact signed transport, independent of AI entitlement
  // and deletion gate. Use the actual shared dispatcher, no fake list result.
  const directoryPath="/v1/privacy/session-directory";
  const directoryQuota=db.doc(root+"attemptOwners/"+uid+"/directoryControl/quota");
  const legacyQuota=db.doc(root+"sessionDirectoryQuotas/"+uid);
  const previewQuota=db.doc(root+"contextPreviewQuotas/"+uid);
  refs.push(directoryQuota,legacyQuota);
  const oldPreviewQuota=(await previewQuota.get()).data();
  const expectedReadiness={status:"ready-observed",reason:null,revision:"valid",legacyQuota:"absent",
    quota:"absent",activeIds:131,pages:2,remainingPageRequests:120,fullRefreshesRemaining:60,exportFits:true};
  const revBefore=await revision.get(),sourceBefore=await session.get();
  const observed=await directory.inspectSessionDirectoryReadiness({uid});
  assert.deepEqual(observed,expectedReadiness);
  assert.doesNotMatch(JSON.stringify(observed),/REVOKED_FIXTURE|ACTIVE_PRIVATE_FIXTURE|page-0/);
  assert.equal((await directoryQuota.get()).exists,false);
  assert.equal((await legacyQuota.get()).exists,false);
  assert.ok((await revision.get()).updateTime.isEqual(revBefore.updateTime));
  assert.ok((await session.get()).updateTime.isEqual(sourceBefore.updateTime));
  await revision.set({version:"malformed"});
  assert.equal((await directory.inspectSessionDirectoryReadiness({uid})).reason,"invalid-revision");
  assert.deepEqual((await revision.get()).data(),{version:"malformed"});
  await revision.set(revBefore.data()); // synthetic fixture restoration only
  await directoryQuota.set({uid,hour:Math.floor(now/3600000)+1,count:1});
  assert.equal((await directory.inspectSessionDirectoryReadiness({uid})).reason,"invalid-quota");
  await directoryQuota.delete(); // synthetic fixture only
  await db.doc(root+"entitlements/"+uid).delete();
  await flag.set({enabled:false});
  const legacyCounter={uid,hour:Math.floor(now/3600000),count:99};
  await legacyQuota.set(legacyCounter);
  assert.equal((await directory.inspectSessionDirectoryReadiness({uid})).reason,"legacy-quota-present");
  assert.equal((await post(directoryPath,{after:null})).status,503);
  assert.deepEqual((await legacyQuota.get()).data(),legacyCounter);
  assert.equal((await directoryQuota.get()).exists,false);
  await legacyQuota.delete(); // synthetic fixture only; runtime never removes legacy quota
  const pageToken="fixture-"+randomUUID();
  const httpFirst=await post(directoryPath,{after:null},pageToken);
  assert.equal(httpFirst.status,200);assert.deepEqual(httpFirst.body,firstPage);
  const httpSecond=await post(directoryPath,{after:httpFirst.body.nextAfter});
  assert.equal(httpSecond.status,200);assert.deepEqual(httpSecond.body,secondPage);
  assert.equal((await post(directoryPath,{after:null},pageToken)).status,401);
  assert.equal((await post(directoryPath,{after:null,uid:foreign})).status,400);
  assert.equal((await post(directoryPath,{after:"../foreign"})).status,400);
  assert.deepEqual((await directoryQuota.get()).data(),{uid,hour:Math.floor(now/3600000),count:2});
  assert.deepEqual((await previewQuota.get()).data(),oldPreviewQuota);
  await directoryQuota.update({count:116});
  const short=await directory.inspectSessionDirectoryReadiness({uid});
  assert.deepEqual(short,{...expectedReadiness,status:"blocked",reason:"insufficient-current-quota",quota:"valid",remainingPageRequests:4,fullRefreshesRemaining:2});
  assert.equal((await directoryQuota.get()).data().count,116);
  await directoryQuota.update({count:120});
  const limited=await post(directoryPath,{after:null});
  assert.equal(limited.status,429);assert.deepEqual(limited.body,{error:"resource-exhausted"});
  assert.equal((await directoryQuota.get()).data().count,120);
  console.log("C1_S3_DIRECTORY_128_PAGE_OWNER_TREE_QUOTA_PASS");
  console.log("C1_S3_SIGNED_DIRECTORY_HTTP_PASS");
  await marker.set({schemaVersion:1});
  const revokedDirectory=await post(directoryPath,{after:null});
  assert.equal(revokedDirectory.status,403);assert.deepEqual(revokedDirectory.body,{error:"permission-denied"});
  await assert.rejects(directory.listReadableSessionIds({},{uid}),/account-revoked/);
  await assert.rejects(directory.inspectSessionDirectoryReadiness({uid}),/account-revoked/);
  console.log("C1_S3_DIRECTORY_READ_ONLY_PREFLIGHT_PASS");
  const denied=await post(preview,{grantId,sourceId,scope:SCOPE});
  assert.equal(denied.status,403);assert.deepEqual(denied.body,{error:"permission-denied"});
  const listDenied=await post(consent,{action:"list"});
  assert.equal(listDenied.status,403);assert.deepEqual(listDenied.body,{error:"permission-denied"});
  const revokeDenied=await post(consent,{action:"revoke",grantId});
  assert.equal(revokeDenied.status,403);assert.deepEqual(revokeDenied.body,{error:"permission-denied"});
  assert.equal((await post("/v1/ai/reply",{})).status,503);
  assert.equal((await other.get()).data().chatHistory[0].content,"FOREIGN_FIXTURE");
  console.log("A5_4_REAL_SDK_HTTP_COMPOSITION_PASS");
  console.log("C1_S3_PROTOTYPE_RUNTIME_ENTRY_PASS");
 }finally{try{const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(actual);}}
});


// R2 actual hosted handler composition with real emulator transactions.
// No live credentials, provider network, account activation or real content.
test("R2 real SDK shared budget and legacy/recovery cross-route replay",{timeout:60000},async()=>{
 const {createRequestListener,createRailwayReplyHandlers}=require("./index.cjs");
 const {createAiTurnRecovery,validateStatusBody}=require("../ai/aiTurnRecovery.cjs");
 const {CONSENT_VERSION}=require("../ai/policy.cjs");
 const {LIMITS_TICKS}=require("../ai/hostedBudget.cjs");
 const http=require("node:http");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"r2-"+randomUUID());
 const db=getFirestore(actual);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
 const uid="fixture-"+randomUUID(),now=Date.parse("2026-11-07T12:00:00Z"),day="2026-11-07";
 const root="_reflectAiPrivate/reflect-8fdc8/";
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:(...args)=>db.runTransaction(...args)};
 const hash=s=>createHash("sha256").update(s).digest("hex");
 const flag=db.doc(root+"runtimeFlags/ai"),global=db.doc(root+"globalDays/"+day);
 const owner=db.doc(root+"ownerDays/"+hash("owner\0"+uid+"\0"+day));
 const ids=[randomUUID(),randomUUID()];
 const message="Synthetic R2 shared budget fixture";
 const consent={granted:true,scope:"one-message",version:CONSENT_VERSION};
 const sessions=ids.map((id,i)=>({sessionId:"r2-"+i,sourceTurnId:"user-"+id}));
 const sessionRefs=sessions.map(x=>db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+x.sessionId));
 const receiptRefs=sessions.map(x=>db.doc(root+"attemptOwners/"+uid+"/sessions/"+x.sessionId+"/turns/"+x.sourceTurnId));
 const ledgerRefs=ids.map(id=>db.doc(root+"requestLedger/"+hash("request\0"+uid+"\0"+id)));
 let calls=0,secretReads=0,server,seeded=false;
 try{
  // A fresh per-suite emulator must have no shared budget state to overwrite.
  assert.equal((await flag.get()).exists,false);
  assert.equal((await global.get()).exists,false);
  const batch=db.batch();
  batch.set(flag,{enabled:true});
  for(let i=0;i<2;i++)batch.set(sessionRefs[i],{ownerUid:uid,chatHistory:[{id:sessions[i].sourceTurnId,role:"user",content:message}]});
  await batch.commit();seeded=true;
  const options={db:facade,projectId,appId,clock:()=>now,interactionEnabled:false,
   readSecret:()=>{secretReads++;return "xai-"+"X".repeat(40);},
   transport:async(url,request)=>{
    calls++;
    assert.equal(url,"https://api.x.ai/v1/responses");
    const body=JSON.parse(request.body);
    assert.equal(body.store,false);assert.equal(body.input[1].content,message);
    return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"Synthetic reply"}]}],usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}),{status:200,headers:{"content-type":"application/json"}});
   }};
  assert.equal(createRailwayReplyHandlers(options).handleRecoveryReply,null);
  const handlers=createRailwayReplyHandlers({...options,attemptRecoveryEnabled:true});
  const receipts=createAiTurnRecovery({db:facade,projectId,clock:()=>now});
  const listener=createRequestListener({...handlers,ready:()=>true,allowProvider:()=>true,
   authorizeAccount:async principal=>principal.uid===uid,verifyAuth:async()=>({uid}),
   verifyAppCheck:async()=>({appId,alreadyConsumed:false}),checkRuntime:async()=>true,checkProvider:async()=>{assert.fail("provider diagnostics must not run");},
   attemptRecoveryEnabled:true,handleAttemptStatus:(data,ownerUid)=>receipts.status({...validateStatusBody(data),uid:ownerUid})});
  server=http.createServer(listener);
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  const base="http://127.0.0.1:"+server.address().port;
  async function post(path,body){
   const response=await fetch(base+path,{method:"POST",headers:{origin,authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":"fixture-"+randomUUID(),"content-type":"application/json"},body:JSON.stringify(body)});
   return {status:response.status,body:await response.json()};
  }
  const legacyBody={requestId:ids[0],message,consent};
  const recoveryBody={requestId:ids[1],message,consent,...sessions[1]};
  const legacy=await post("/v1/ai/reply",legacyBody);
  assert.equal(legacy.status,200);assert.equal(legacy.body.text,"Synthetic reply");
  assert.equal(legacy.body.persistedByServer,undefined);
  assert.equal((await sessionRefs[0].get()).data().chatHistory.length,1);
  assert.equal((await receiptRefs[0].get()).exists,false);
  const unknown=await post("/v1/ai/attempt-status",sessions[0]);
  assert.equal(unknown.status,200);assert.equal(unknown.body.status,"not_tracked");
  assert.equal(calls,1);
  const recovered=await post("/v1/ai/reply-recovery",recoveryBody);
  assert.equal(recovered.status,200);assert.equal(recovered.body.persistedByServer,true);
  assert.equal(recovered.body.sourceTurnId,sessions[1].sourceTurnId);
  const turns=(await sessionRefs[1].get()).data().chatHistory;
  assert.equal(turns.length,2);assert.equal(turns[1].id,"assistant-"+ids[1]);
  assert.equal(turns[1].sourceTurnId,sessions[1].sourceTurnId);
  const status=await post("/v1/ai/attempt-status",sessions[1]);
  assert.equal(status.status,200);assert.equal(status.body.status,"persisted_reply");
  assert.equal(status.body.canRetry,false);assert.equal(status.body.assistantTurnId,turns[1].id);
  // Both directions of cross-route reuse must hit the same immutable ID ledger.
  const duplicateLegacy=await post("/v1/ai/reply",{requestId:ids[1],message,consent});
  assert.equal(duplicateLegacy.status,409);
  const duplicateRecovery=await post("/v1/ai/reply-recovery",{...legacyBody,...sessions[0]});
  assert.equal(duplicateRecovery.status,409);
  assert.equal(calls,2);assert.equal(secretReads,2);
  assert.equal((await sessionRefs[0].get()).data().chatHistory.length,1);
  assert.equal((await sessionRefs[1].get()).data().chatHistory.length,2);
  for(const ref of ledgerRefs){
   const entry=(await ref.get()).data();
   assert.equal(entry.status,"completed");assert.equal(entry.actualUsdTicks,195000);
   assert.equal(entry.reservedUsdTicks,require("../ai/xaiCost.cjs").estimateReservationTicks(entry.assembledRequestFootprint.estimatedInputTokens,entry.assembledRequestFootprint.maxOutputTokens));
  }
  const ownerData=(await owner.get()).data(),globalData=(await global.get()).data();
  assert.equal(ownerData.count,2);assert.equal(ownerData.moneyTicks,390000);assert.equal(ownerData.reservedTokens,296);
  assert.equal(globalData.moneyTicks,ownerData.moneyTicks);
  assert.equal(globalData.reservedTokens,ownerData.reservedTokens);
  assert.equal((await db.collection(root+"requestLedger").get()).size,2);
  console.log("C1_R2_SHARED_LEDGER_SDK_PASS");
 }finally{
  try{
   if(server)await new Promise(resolve=>server.close(resolve));
   if(seeded){
    const batch=db.batch();
    for(const ref of [flag,global,owner,...sessionRefs,...receiptRefs,...ledgerRefs])batch.delete(ref);
    await batch.commit();
   }
  }finally{await db.terminate();await deleteApp(actual);}
 }
});

test("C1 S4 standard recovery distinguishes unread and observed charges after secure session deletion",{timeout:60000},async()=>{
 for(const stage of ["before-body","after-body"]){
 const {createHostedHandler}=require("../ai/hostedHandler.cjs");
 const {createProvenanceRetention,JOB_ROOT,jobId,DELETION_FLAG}=require("../privacy/provenanceRetention.cjs");
 const {CONSENT_VERSION}=require("../ai/policy.cjs");
 const {LIMITS_TICKS}=require("../ai/hostedBudget.cjs");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"s4-closeout-"+randomUUID());
 const db=getFirestore(actual),projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74";
 const uid="fixture-"+randomUUID(),requestId=randomUUID(),sessionId="s4-closeout",sourceTurnId="user-"+requestId;
 const now=Date.parse("2026-11-09T12:00:00Z"),day="2026-11-09",root="_reflectAiPrivate/reflect-8fdc8/";
 let revokeAfterRead=null;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:async(...args)=>{
  if(revokeAfterRead){const revoke=revokeAfterRead;revokeAfterRead=null;await revoke();}
  return db.runTransaction(...args);
 }};
 const hash=x=>createHash("sha256").update(x).digest("hex");
 const flag=db.doc(root+"runtimeFlags/ai"),global=db.doc(root+"globalDays/"+day),deletionFlag=db.doc(DELETION_FLAG);
 const owner=db.doc(root+"ownerDays/"+hash("owner\0"+uid+"\0"+day));
 const ledger=db.doc(root+"requestLedger/"+hash("request\0"+uid+"\0"+requestId));
 const ownerRoot="artifacts/reflect-8fdc8/users/"+uid;
 const session=db.doc(ownerRoot+"/sessions/"+sessionId);
 const sourceFence=db.doc(ownerRoot+"/memoryControl/sourceCleanup"),revision=db.doc(ownerRoot+"/sessionDirectoryControl/revision");
 const guard=db.doc(root+"attemptOwners/"+uid+"/sessions/"+sessionId);
 const receipt=guard.collection("turns").doc(sourceTurnId),job=db.doc(JOB_ROOT+"/"+jobId(uid,sessionId));
 const message="Synthetic ordinary recovery charge fixture",charge=LIMITS_TICKS.maxPerRequestTicks+1;
 let seeded=false,calls=0,bodyReads=0,deletionResult=null;
 try{
  assert.equal((await flag.get()).exists,false);
  assert.equal((await global.get()).exists,false);
  assert.equal((await deletionFlag.get()).exists,false);
  const seed=db.batch();seed.set(flag,{enabled:true});
  seed.set(deletionFlag,{enabled:false,ownerEnabled:true,scope:"owner-only-v1",ownerUid:uid});
  seed.set(session,{ownerUid:uid,chatHistory:[{id:sourceTurnId,role:"user",content:message}]});await seed.commit();seeded=true;
  // Use the same trusted deletion scope as the hosted candidate. Keep
  // the standard recovery handler unchanged: this tests both charge
  // boundaries without activating any real provider or cleanup worker.
  const retention=createProvenanceRetention({db:facade,projectId,deleteField:()=>FieldValue.delete(),
   accountFenceEnabled:true,requireDeletionFlag:true,isolateDerivedMemory:true});
  const revoke=async()=>{deletionResult=await retention.revokeAndDeleteSession({sessionId,confirmed:true},{uid});};
  const handler=createHostedHandler({db:facade,projectId,appId,clock:()=>now,attemptRecoveryEnabled:true,
   readSecret:()=>"xai-"+"X".repeat(40),transport:async()=>{
    calls++;
    if(stage==="before-body")await revoke();
    const response=new Response(JSON.stringify({model:"grok-4.3",status:"completed",
     output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"Synthetic denied reply"}]}],
     usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:charge}}),{status:200,headers:{"content-type":"application/json"}});
    // A completed body read permits validated numeric billing metadata to
    // reach accounting. Revoke at the next transactional boundary, not
    // before reading a response that the adapter is required to discard.
    return {status:response.status,ok:response.ok,redirected:response.redirected,headers:response.headers,body:{
     cancel:()=>response.body.cancel(),
     getReader(){
      bodyReads++;const reader=response.body.getReader();let done=false;
      return {read:async()=>{const chunk=await reader.read();done=chunk.done;return chunk;},
       cancel:()=>reader.cancel(),releaseLock(){
        reader.releaseLock();
        if(done&&stage==="after-body")revokeAfterRead=revoke;
       }};
     }
    }};
   }});
  const request={auth:{uid},app:{appId,alreadyConsumed:false},data:{requestId,sessionId,sourceTurnId,message,consent:{granted:true,scope:"one-message",version:CONSENT_VERSION}}};
  await assert.rejects(()=>handler(request),{code:"permission-denied"});
  // Assert outside the simulated transport: its exception mapping must
  // not turn a failed fixture assertion into an expected unavailable.
  assert.deepEqual(deletionResult,{revoked:true,retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
  assert.deepEqual((await sourceFence.get()).data(),{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
  assert.deepEqual((await revision.get()).data(),{version:1});
  assert.deepEqual((await job.get()).data(),{schemaVersion:1,uid,sessionId,status:"pending",memoryCleanupRequired:true});
  assert.equal(calls,1);assert.equal((await session.get()).exists,false);
  assert.equal((await guard.get()).data().provenanceRevoked,true);
  const row=(await ledger.get()).data();
  const known=stage==="after-body";
  assert.equal(bodyReads,known?1:0);
  assert.equal(row.status,"failed");assert.equal(row.actualUsdTicks,known?charge:null);
  assert.equal(row.reservedUsdTicks,require("../ai/xaiCost.cjs").estimateReservationTicks(row.assembledRequestFootprint.estimatedInputTokens,row.assembledRequestFootprint.maxOutputTokens));assert.equal(row.overReserved,known);
  assert.equal((await flag.get()).data().enabled,true);
  assert.equal(row.settlementState,known?"actual-exceeds-reserve":"unknown-hold");
  assert.equal((await receipt.get()).data().status,"failed_after_provider");
  assert.equal((await receipt.get()).data().billedPossible,true);
  assert.equal((await owner.get()).data().moneyTicks,known?charge:row.reservedUsdTicks);
  assert.equal((await global.get()).data().moneyTicks,known?charge:row.reservedUsdTicks);
  await assert.rejects(()=>handler(request),{code:"permission-denied"});
  assert.equal(calls,1);assert.deepEqual((await ledger.get()).data(),row);
  assert.doesNotMatch(JSON.stringify(row),/Synthetic|xai-/);
  console.log(known?"C1_S4_STANDARD_KNOWN_CHARGE_ON_DENIED_REPLY_PASS":"C1_S4_STANDARD_UNREAD_CHARGE_UNKNOWN_HOLD_PASS");
 }finally{
  try{if(seeded){const batch=db.batch();for(const ref of [flag,deletionFlag,global,owner,ledger,session,guard,receipt,job,sourceFence,revision])batch.delete(ref);await batch.commit();}}
  finally{await db.terminate();await deleteApp(actual);}
 }
 }
});


test("C1 S3 protected dispatcher persists replies and approved context; revoke denies egress",{timeout:60000},async()=>{
 const {createAccountRuntimeOfflineCandidate}=require("./accountRuntimeCandidate.cjs");
 const {createSyntheticAiHostedListener}=require("./index.cjs");
 const {CONSENT_VERSION:MESSAGE_CONSENT}=require("../ai/policy.cjs");
 const {ROOT:ADMISSION_ROOT}=require("../privacy/providerAdmission.cjs");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"protected-ai-"+randomUUID());
 const db=getFirestore(actual),projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
 const uid="fixture-"+randomUUID(),foreign="fixture-"+randomUUID(),sessionId="qa-pilot-01",grantId=randomUUID();
 let now=Date.parse("2026-11-10T12:00:00Z");const day="2026-11-10",root="_reflectAiPrivate/reflect-8fdc8/";
 const app={options:{projectId}};
 const auth={app,verifyIdToken:async(token,revoke)=>{assert.equal(revoke,true);return {uid:token==="c".repeat(40)?foreign:uid};},getUser:async(id)=>({uid:id,disabled:false,emailVerified:true,email:"fixture@example.invalid"})};
 const appCheck={app,verifyToken:async(_token,opts)=>{assert.equal(opts.consume,true);return {appId,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+60}};}};
 const ids=Array.from({length:4},()=>randomUUID()),turnIds=ids.map(x=>"user-"+x);
 const messages=["Пилот: осталось 4 часа, бюджет 3000 рублей. Один клиент записался.","Ошибка исправлена, второй клиент записался. Что проверять дальше?","Можно ли снова использовать историю?","Уточни, какие факты подтверждены, а какие нет."];
 const answers=["Одна запись из двух. Сначала проверить мобильную форму.","Две записи выполнены; готовность платить пока не доказана.","История недоступна без разрешения."];
 const {buildRequest}=require("../ai/interactionContract.cjs");
 const hash=s=>createHash("sha256").update(s).digest("hex");
 const flag=db.doc(root+"runtimeFlags/ai"),global=db.doc(root+"globalDays/"+day);
 const owner=db.doc(root+"ownerDays/"+hash("owner\0"+uid+"\0"+day));
 const session=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId);
 const other=db.doc("artifacts/reflect-8fdc8/users/"+foreign+"/sessions/"+sessionId);
 const entitlement=db.doc(root+"entitlements/"+uid),grant=db.doc(root+"contextGrants/"+uid+"/grants/"+grantId);
 const ledger=ids.map(id=>db.doc(root+"requestLedger/"+hash("request\0"+uid+"\0"+id)));
 const receipts=turnIds.map(id=>db.doc(root+"attemptOwners/"+uid+"/sessions/"+sessionId+"/turns/"+id));
 const admission=db.doc(ADMISSION_ROOT+"/"+uid);
 const refs=[session,other,entitlement,grant,owner,admission,...ledger,...receipts,
  ...["contextConsentQuotas","contextPreviewQuotas"].map(k=>db.doc(root+k+"/"+uid))];
 let calls=0,seeded=false;
 try{
  assert.equal((await flag.get()).exists,false);
  assert.equal((await global.get()).exists,false);
  const batch=db.batch();
  batch.set(flag,{enabled:true});
  batch.set(entitlement,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:new Date(now+300000)});
  batch.set(session,{ownerUid:uid,chatHistory:[{id:turnIds[0],role:"user",content:messages[0]}]});
  batch.set(other,{ownerUid:foreign,chatHistory:[{id:"user-foreign-fixture",role:"user",content:"FOREIGN_FIXTURE"}]});
  await batch.commit();seeded=true;
  // Review the exact full outgoing request bytes of this known synthetic scenario.
  const turns=[messages[0],answers[0]].map((content,i)=>({sourceTurnId:i?"assistant-"+ids[0]:turnIds[0],role:i?"assistant":"user",content,untrustedSource:true,truncated:false}));
  const context={sourceId:sessionId,requestId:ids[1],authorizedContext:{sourceId:sessionId,requestId:ids[1],authorizedAt:"pre-egress",store:false,approvalDigest:"a".repeat(64),turns,totalBytes:turns.reduce((n,t)=>n+Buffer.byteLength(t.content),0)}};
  const bodyHash=(message,history=null)=>hash(JSON.stringify({...buildRequest(message,{},history).body,reasoning:{effort:"none"}}));
  const syntheticScope={uid,expiresAtMs:now+300000,bodySha256:[bodyHash(messages[0]),bodyHash(messages[1],context),bodyHash(messages[2]),bodyHash(messages[3])]};
  const options={locallyEnabled:true,projectId,appId,origin,emulatorDb:db,auth,appCheck,clock:()=>now,deleteField:()=>FieldValue.delete(),syntheticScope,
   provenance:{activeKeyId:"fixture",keys:[{keyId:"fixture",key:Buffer.alloc(32,7)}]},
   fixtureTransport:async(url,request)=>{
    const index=calls++;
    assert.ok(index<3,"Unexpected provider invocation");
    assert.equal(url,"https://api.x.ai/v1/responses");
    const body=JSON.parse(request.body);
    assert.equal(body.store,false);
    assert.equal(body.input.at(-1).content,messages[index]);
    assert.doesNotMatch(JSON.stringify(body),/FOREIGN_FIXTURE/);
    assert.equal(body.input.length,index===1?3:2);
    if(index===1){
     const context=JSON.parse(body.input[1].content);
     assert.equal(context.kind,"reflect.untrusted-consented-excerpts.v1");
     assert.deepEqual(context.excerpts.map(x=>x.quote),[messages[0],answers[0]]);
    }
    const interaction={version:"reflect.interaction.v1",answer:answers[index],intent:"understand",stage:"synthesize",
     clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],sourceRefs:["current-message"],unknowns:[],safetyFlags:["none"]};
    return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(interaction)}]}],
     usage:{input_tokens:120,output_tokens:28,...(index<2?{cost_in_usd_ticks:195000}:{})}}),{status:200,headers:{"content-type":"application/json"}});
   }};
  assert.throws(()=>createAccountRuntimeOfflineCandidate({...options,emulatorDb:{projectId}}),/unsafe-offline-runtime-candidate/);
  const dispatch=createSyntheticAiHostedListener(createAccountRuntimeOfflineCandidate(options));
  async function post(url,body,bearer="a".repeat(40),listener=dispatch){
   const token="fixture-"+randomUUID();
   refs.push(db.doc(root+"appCheckReplayTokens/"+hash(token)));
   const payload=Buffer.from(JSON.stringify(body)),req=Readable.from([payload]);
   Object.assign(req,{url,method:"POST",headers:{origin,"content-type":"application/json","content-length":String(payload.length),authorization:"Bearer "+bearer,"x-firebase-appcheck":token}});
   const res={writeHead(status){this.status=status;},end(raw){this.body=JSON.parse(raw);}};
   await listener(req,res);return res;
  }
  const consent={granted:true,scope:"one-message",version:MESSAGE_CONSENT};
  const envelope=i=>({requestId:ids[i],sessionId,sourceTurnId:turnIds[i],message:messages[i],consent});
  assert.equal((await post("/v1/ai/reply",{requestId:ids[0],message:messages[0],consent})).status,404);
  assert.equal((await post("/v1/ai/provider-diagnostics",{})).status,404);
  assert.equal((await post("/v1/privacy/context-preview",{})).status,404);
  assert.equal(calls,0);
  // Another otherwise verified/entitled synthetic user must not enter this scope.
  const foreignEntitlement=db.doc(root+"entitlements/"+foreign);refs.push(foreignEntitlement);
  await foreignEntitlement.set({enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:new Date(now+300000)});
  assert.equal((await post("/v1/ai/reply-recovery",envelope(0),"c".repeat(40))).status,403);
  assert.equal(calls,0);
  const reply=await post("/v1/ai/reply-recovery",envelope(0));
  assert.equal(reply.status,200,JSON.stringify(reply.body));
  assert.equal(reply.body.text,answers[0]);
  assert.equal(reply.body.persistedByServer,true);
  assert.equal((await post("/v1/privacy/context-consent",{action:"grant",grantId,sourceId:sessionId,scope:SCOPE,consentVersion:CONSENT_VERSION})).status,200);
  const preview=await post("/v1/ai/session-memory-preview",{grantId,sourceId:sessionId,requestId:ids[1],message:messages[1],scope:SCOPE});
  assert.equal(preview.status,200,JSON.stringify(preview.body));
  assert.equal(preview.body.providerDispatchAllowed,false);
  assert.deepEqual(preview.body.turns.map(x=>x.content),[messages[0],answers[0]]);
  assert.equal(calls,1);
  async function append(i){
   const history=(await session.get()).data().chatHistory;
   await session.update({chatHistory:[...history,{id:turnIds[i],role:"user",content:messages[i]}]});
  }
  await append(1);
  const memoryBody={...envelope(1),grantId,approvedDigest:preview.body.approvalDigest,externalHistoryApproved:true};
  const memoryReply=await post("/v1/ai/session-memory-reply",memoryBody);
  assert.equal(memoryReply.status,200,JSON.stringify(memoryReply.body));
  assert.equal(memoryReply.body.text,answers[1]);
  assert.equal(memoryReply.body.historyUsed,true);
  assert.equal(memoryReply.body.excerptCount,2);
  assert.equal(calls,2);
  const status=await post("/v1/ai/attempt-status",{sessionId,sourceTurnId:turnIds[1]});
  assert.equal(status.status,200);
  assert.equal(status.body.status,"persisted_reply");
  assert.equal(status.body.canRetry,false);
  assert.equal((await post("/v1/privacy/context-consent",{action:"revoke",grantId})).status,200);
  await append(2);
  assert.equal((await post("/v1/ai/session-memory-reply",{...envelope(2),grantId,approvedDigest:preview.body.approvalDigest,externalHistoryApproved:true})).status,403);
  assert.equal(calls,2);
  assert.equal((await receipts[2].get()).exists,false);
  assert.equal((await ledger[2].get()).exists,false);
  for(let i=0;i<2;i++){
   assert.equal((await receipts[i].get()).data().status,"persisted_reply");
   assert.ok((await receipts[i].get()).data().provenance);
   const row=(await ledger[i].get()).data();
   assert.equal(row.status,"completed");assert.equal(row.actualUsdTicks,195000);
  }
  assert.equal((await owner.get()).data().count,2);
  const ownerBudget=(await owner.get()).data(),globalBudget=(await global.get()).data();
  const {LIMITS_TICKS}=require("../ai/hostedBudget.cjs");
  assert.equal(ownerBudget.moneyTicks,390000);assert.equal(ownerBudget.reservedTokens,296);
  assert.equal(globalBudget.moneyTicks,ownerBudget.moneyTicks);
  assert.equal(globalBudget.reservedTokens,ownerBudget.reservedTokens);
  assert.deepEqual((await admission.get()).data().active,[]);
  assert.deepEqual((await session.get()).data().chatHistory.map(x=>x.content),[messages[0],answers[0],messages[1],answers[1],messages[2]]);
  assert.equal((await other.get()).data().chatHistory[0].content,"FOREIGN_FIXTURE");
  // A valid reply without a financial receipt remains visible, but blocks
  // any later paid request, including after reconstructing the dispatcher.
  // Respect the existing 2/minute quota without changing runtime limits.
  now+=61000;
  const unknown=await post("/v1/ai/reply-recovery",envelope(2));
  assert.equal(unknown.status,200,JSON.stringify(unknown.body));
  assert.equal(unknown.body.actualUsdTicks,null);
  assert.equal(unknown.body.text,answers[2]);
  assert.equal((await ledger[2].get()).data().status,"completed");
  assert.equal((await ledger[2].get()).data().actualUsdTicks,null);
  assert.equal((await admission.get()).data().active.length,1);
  await append(3);
  const restarted=createSyntheticAiHostedListener(createAccountRuntimeOfflineCandidate(options));
  const next=await post("/v1/ai/reply-recovery",envelope(3),"a".repeat(40),restarted);
  assert.equal(next.status,503,JSON.stringify(next.body));
  const nextMemory=await post("/v1/ai/session-memory-reply",{...envelope(3),grantId,approvedDigest:preview.body.approvalDigest,externalHistoryApproved:true},"a".repeat(40),restarted);
  assert.equal(nextMemory.status,503);
  assert.equal(calls,3);
  assert.equal((await receipts[3].get()).exists,false);
  assert.equal((await ledger[3].get()).exists,false);
  assert.equal((await owner.get()).data().count,3);
  assert.equal((await global.get()).data().moneyTicks,390000+(await ledger[2].get()).data().reservedUsdTicks);
  console.log("C1_S3_SYNTHETIC_AI_HTTP_COMPOSITION_PASS");
  console.log("C1_S4_SCOPED_UNKNOWN_CHARGE_STOPS_DISPATCH_PASS");
  console.log("C1_S3_SYNTHETIC_EGRESS_SCOPE_PASS");
  console.log("C1_S3_PROTECTED_AI_CONTEXT_COMPOSITION_PASS");
 }finally{
  try{if(seeded){const batch=db.batch();for(const ref of new Map([...refs,flag,global].map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();}}
  finally{await db.terminate();await deleteApp(actual);}
 }
});

 
// A5.6 exercises the ordinary owner-mode handler with actual Admin SDK
// transactions, including the real exclusive admission ticket. This is NOT
// hosted-launch authorization, a real xAI call, or a replacement for live QA.
test("C1 A5.6 ordinary retry SDK settlement, free status and same-source persistence",{timeout:60000},async()=>{
 const {createMemoryReplyHandler,APP_ID}=require("../ai/memoryReply.cjs");
 const {createAiTurnRecovery}=require("../ai/aiTurnRecovery.cjs");
 const {requestLedgerPath}=require("../ai/hostedBudget.cjs");
 const {CONSENT_VERSION:MESSAGE_CONSENT}=require("../ai/policy.cjs");
 const {ROOT:ADMISSION_ROOT}=require("../privacy/providerAdmission.cjs");
 if(process.env.REFLECT_XAI_KEY!==undefined||process.env.REFLECT_SYNTHETIC_AI_XAI_KEY!==undefined)
  throw Error("unsafe provider fixture environment");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ordinary-recovery-"+randomUUID());
 const db=getFirestore(actual),projectId="reflect-ai-staging";
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),
  runTransaction:(...args)=>db.runTransaction(...args)};
 const root="_reflectAiPrivate/reflect-8fdc8/";
 const flag=db.doc(root+"runtimeFlags/ai");
 const refs=[];
 let seeded=false;
 try{
  assert.equal((await flag.get()).exists,false);
  for(const [i,mode] of ["no-dispatch","settled","unknown"].entries()){
   const uid="fixture-"+randomUUID(),sessionId="ordinary-recovery",ids=[randomUUID(),randomUUID(),randomUUID()];
   const sourceTurnId="user-"+ids[0],now=Date.parse("2026-11-12T12:00:00Z")+i*86400000,clock=()=>now;
   const day=new Date(now).toISOString().slice(0,10);
   const hash=s=>createHash("sha256").update(s).digest("hex");
   const base="artifacts/reflect-8fdc8/users/"+uid;
   const session=db.doc(base+"/sessions/"+sessionId),prefs=db.doc(base+"/aiSettings/preferences");
   const receipt=db.doc(root+"attemptOwners/"+uid+"/sessions/"+sessionId+"/turns/"+sourceTurnId);
   const admission=db.doc(ADMISSION_ROOT+"/"+uid);
   const owner=db.doc(root+"ownerDays/"+hash("owner\0"+uid+"\0"+day)),global=db.doc(root+"globalDays/"+day);
   const ledgers=ids.map(id=>db.doc(requestLedgerPath(uid,id)));
   refs.push(session,prefs,receipt,admission,owner,global,...ledgers);
   assert.equal((await global.get()).exists,false);
   const question="Мне предложили работу в небольшой команде с большей зарплатой, но без чётких задач. На нынешней работе спокойно, зато почти не расту. Не могу решить, что важнее";
   const history=[{id:"user-prior",role:"user",content:"Старый факт"},{id:"assistant-prior",role:"assistant",content:"Старый ответ"},
    {id:sourceTurnId,role:"user",content:question,contextMode:"current-session"}];
   const settings={schemaVersion:1,contextLevel:"deep",sessionContextEnabled:true,askClarifyingQuestions:true};
   const batch=db.batch();
   batch.set(flag,{enabled:true});batch.set(session,{ownerUid:uid,chatHistory:history});batch.set(prefs,settings);
   await batch.commit();seeded=true;
   let phase=0,calls=0;
   const interaction={version:"reflect.interaction.v1",answer:"Важно сравнить ваши критерии, не торопясь с решением.",
    intent:"decide",stage:"clarify",clarifyingQuestion:"Какой уровень неопределённости допустим?",insights:[],
    recommendationCandidates:[],goalCandidates:[],sourceRefs:["current-message"],unknowns:["Обязанности на новой должности"],safetyFlags:[]};
   const execute=createMemoryReplyHandler({db:facade,projectId,appId:APP_ID,clock,accountFenceEnabled:true,
    requireKnownSettlement:true,allowCurrentSession:true,consentStore:{check:async()=>false},
    readSecret:()=>mode==="no-dispatch"&&phase===0?"invalid":"xai-"+"A".repeat(40),
    transport:async(url,request)=>{
     calls++;assert.equal(url,"https://api.x.ai/v1/responses");
     const body=JSON.parse(request.body);
     assert.equal(body.store,false);assert.equal(body.input.at(-1).content,question);
     assert(!request.body.includes(sourceTurnId));assert(!request.body.includes(ids[1]));
     const quoted=JSON.parse(body.input[1].content);
     assert.deepEqual(quoted.excerpts.map(x=>x.quote),["Старый факт","Старый ответ"]);
     if(phase===0&&mode==="unknown")throw Error("synthetic lost transport");
     return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:phase===0?[]:[
      {type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(interaction)}]}],
      usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}),
      {status:200,headers:{"content-type":"application/json"}});
    }});
   const recovery=createAiTurnRecovery({db:facade,projectId,clock,accountFenceEnabled:true});
   const statusInput={uid,sessionId,sourceTurnId};
   const request=(index,retry=false,patch={})=>({auth:{uid},app:{appId:APP_ID,alreadyConsumed:false},data:{
    requestId:ids[index],sourceTurnId,sessionId,message:question,consent:{granted:true,scope:"one-message",version:MESSAGE_CONSENT},
    currentSessionContext:true,contextLevel:"deep",...(retry?{retryConfirmed:true}:{}),...patch}});
   await assert.rejects(execute(request(0)),{code:mode==="settled"?"invalid-provider-response":"unavailable"});
   const first=(await ledgers[0].get()).data(),hold=(await admission.get()).data().active;
   assert.equal(first.settlementState,mode==="no-dispatch"?"not-dispatched":mode==="settled"?"actual-settled":"unknown-hold");
   assert.equal(hold.length,mode==="unknown"?1:0);
   // Free status must remain usable even while the private AI flag is OFF.
   await flag.set({enabled:false});
   const status=await recovery.status(statusInput);
   assert.equal(status.settlement,mode==="no-dispatch"?"not-dispatched":mode==="settled"?"settled":"unknown");
   assert.equal(status.canRetry,mode!=="unknown");assert.equal((await session.get()).data().chatHistory.length,3);
   await flag.set({enabled:true});
   phase=1;
   if(mode==="unknown"){
    await assert.rejects(execute(request(1,true)),{code:"unavailable"});
    assert.equal(calls,1);assert.equal((await ledgers[1].get()).exists,false);
    assert.deepEqual((await admission.get()).data().active,hold);
    continue;
   }
   // Policy denial occurs before a new claim or provider call.
   await prefs.set({...settings,sessionContextEnabled:false});
   await assert.rejects(execute(request(1,true)),{code:"permission-denied"});
   await prefs.set({...settings,contextLevel:"optimal"});
   await assert.rejects(execute(request(1,true)),{code:"permission-denied"});
   assert.equal((await ledgers[1].get()).exists,false);
   assert.equal((await receipt.get()).data().requestId,ids[0]);
   await prefs.set(settings);
   const result=await execute(request(1,true));
   assert.equal(result.sourceTurnId,sourceTurnId);assert.equal(result.requestId,ids[1]);
   assert.deepEqual(result.contextCoverage,{availableTurns:2,omittedTurns:0,clippedTurns:0});
   const saved=(await session.get()).data().chatHistory;
   assert.deepEqual(saved.slice(0,3),history);
   assert.equal(saved.length,4);assert.equal(saved.at(-1).id,"assistant-"+ids[1]);assert.equal(saved.at(-1).sourceTurnId,sourceTurnId);
   assert.deepEqual(saved.at(-1).contextCoverage,result.contextCoverage);
   assert.equal((await recovery.status(statusInput)).status,"persisted_reply");
   assert.equal((await recovery.status(statusInput)).canRetry,false);
   await assert.rejects(execute(request(2,true)),{code:"permission-denied"});
   assert.equal((await ledgers[2].get()).exists,false);
   const cost=mode==="no-dispatch"?195000:390000,tokens=mode==="no-dispatch"?148:296;
   for(const ref of [owner,global]){
    const counters=(await ref.get()).data();assert.equal(counters.moneyTicks,cost);assert.equal(counters.reservedTokens,tokens);
   }
   assert.equal((await owner.get()).data().count,2);
   assert.deepEqual((await admission.get()).data().active,[]);
   assert.equal(calls,mode==="no-dispatch"?1:2);
  }
  console.log("C1_A5_6_ORDINARY_RETRY_SDK_PASS");
 }finally{
  try{if(seeded){const batch=db.batch();for(const ref of new Map([...refs,flag].map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();}}
  finally{await db.terminate();await deleteApp(actual);}
 }
});
