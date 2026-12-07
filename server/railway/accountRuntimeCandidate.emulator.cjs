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
  refs.push(flag,job,sourceFence,derived,guard,db.doc(root+"sessionDeletionQuotas/"+uid));
  await flag.set({enabled:true});
  await derived.set({synthetic:true,sessionId:sourceId});
  const deletion=()=>post("/v1/privacy/session-deletion",{confirmed:true,sessionId:sourceId});
  const deleted=await deletion();
  assert.equal(deleted.status,200);assert.deepEqual(deleted.body,{status:"revoked"});
  assert.equal((await session.get()).exists,false);
  assert.equal((await guard.get()).data().provenanceRevoked,true);
  const expected={schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"};
  assert.deepEqual((await sourceFence.get()).data(),expected);
  const pending={schemaVersion:1,uid,sessionId:sourceId,status:"pending",memoryCleanupRequired:true};
  assert.deepEqual((await job.get()).data(),pending);
  assert.deepEqual((await derived.get()).data(),{synthetic:true,sessionId:sourceId});
  assert.equal((await deletion()).status,200);
  assert.deepEqual((await job.get()).data(),pending);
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
  await marker.set({schemaVersion:1});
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
   assert.equal(entry.reservedUsdTicks,LIMITS_TICKS.maxPerRequestTicks);
  }
  const ownerData=(await owner.get()).data(),globalData=(await global.get()).data();
  assert.equal(ownerData.count,2);assert.equal(ownerData.moneyTicks,2*LIMITS_TICKS.maxPerRequestTicks);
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

test("C1 S4 standard recovery preserves known cost after secure session deletion denies persistence",{timeout:60000},async()=>{
 const {createHostedHandler}=require("../ai/hostedHandler.cjs");
 const {createProvenanceRetention,JOB_ROOT,jobId}=require("../privacy/provenanceRetention.cjs");
 const {CONSENT_VERSION}=require("../ai/policy.cjs");
 const {LIMITS_TICKS}=require("../ai/hostedBudget.cjs");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"s4-closeout-"+randomUUID());
 const db=getFirestore(actual),projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74";
 const uid="fixture-"+randomUUID(),requestId=randomUUID(),sessionId="s4-closeout",sourceTurnId="user-"+requestId;
 const now=Date.parse("2026-11-09T12:00:00Z"),day="2026-11-09",root="_reflectAiPrivate/reflect-8fdc8/";
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:(...args)=>db.runTransaction(...args)};
 const hash=x=>createHash("sha256").update(x).digest("hex");
 const flag=db.doc(root+"runtimeFlags/ai"),global=db.doc(root+"globalDays/"+day);
 const owner=db.doc(root+"ownerDays/"+hash("owner\0"+uid+"\0"+day));
 const ledger=db.doc(root+"requestLedger/"+hash("request\0"+uid+"\0"+requestId));
 const session=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId);
 const guard=db.doc(root+"attemptOwners/"+uid+"/sessions/"+sessionId);
 const receipt=guard.collection("turns").doc(sourceTurnId),job=db.doc(JOB_ROOT+"/"+jobId(uid,sessionId));
 const message="Synthetic ordinary recovery charge fixture",charge=LIMITS_TICKS.maxPerRequestTicks+1;
 let seeded=false,calls=0;
 try{
  assert.equal((await flag.get()).exists,false);
  assert.equal((await global.get()).exists,false);
  const seed=db.batch();seed.set(flag,{enabled:true});seed.set(session,{ownerUid:uid,chatHistory:[{id:sourceTurnId,role:"user",content:message}]});await seed.commit();seeded=true;
  const retention=createProvenanceRetention({db:facade,projectId,deleteField:()=>FieldValue.delete()});
  const handler=createHostedHandler({db:facade,projectId,appId,clock:()=>now,attemptRecoveryEnabled:true,
   readSecret:()=>"xai-"+"X".repeat(40),transport:async()=>{
    calls++;
    assert.deepEqual(await retention.revokeAndDeleteSession({sessionId,confirmed:true},{uid}),{revoked:true});
    return new Response(JSON.stringify({model:"grok-4.3",status:"completed",
     output:[{type:"message",role:"assistant",content:[{type:"output_text",text:"Synthetic denied reply"}]}],
     usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:charge}}),{status:200,headers:{"content-type":"application/json"}});
   }});
  const request={auth:{uid},app:{appId,alreadyConsumed:false},data:{requestId,sessionId,sourceTurnId,message,consent:{granted:true,scope:"one-message",version:CONSENT_VERSION}}};
  await assert.rejects(()=>handler(request),{code:"permission-denied"});
  assert.equal(calls,1);assert.equal((await session.get()).exists,false);
  assert.equal((await guard.get()).data().provenanceRevoked,true);
  const row=(await ledger.get()).data();
  assert.equal(row.status,"failed");assert.equal(row.actualUsdTicks,charge);
  assert.equal(row.reservedUsdTicks,LIMITS_TICKS.maxPerRequestTicks);assert.equal(row.overReserved,true);
  assert.equal((await flag.get()).data().enabled,false);
  assert.equal((await flag.get()).data().reason,"over-reservation");
  assert.equal((await receipt.get()).data().status,"failed_after_provider");
  assert.equal((await receipt.get()).data().billedPossible,true);
  assert.equal((await owner.get()).data().moneyTicks,LIMITS_TICKS.maxPerRequestTicks);
  assert.equal((await global.get()).data().moneyTicks,LIMITS_TICKS.maxPerRequestTicks);
  await assert.rejects(()=>handler(request),{code:"permission-denied"});
  assert.equal(calls,1);assert.deepEqual((await ledger.get()).data(),row);
  assert.doesNotMatch(JSON.stringify(row),/Synthetic|xai-/);
  console.log("C1_S4_STANDARD_KNOWN_CHARGE_ON_DENIED_REPLY_PASS");
 }finally{
  try{if(seeded){const batch=db.batch();for(const ref of [flag,global,owner,ledger,session,guard,receipt,job])batch.delete(ref);await batch.commit();}}
  finally{await db.terminate();await deleteApp(actual);}
 }
});
