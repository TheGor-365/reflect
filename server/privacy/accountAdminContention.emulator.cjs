"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createAccountRevocationFence,ROOT}=require("./accountRevocationFence.cjs");
const {createProviderAdmission,ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const app=initializeApp({projectId:"demo-reflect-r139"},"a53-admin");
const db=getFirestore(app);
assert.equal(db.projectId,"demo-reflect-r139");
// Test-only facade maps the logical staging policy to the verified demo SDK.
// No production factory or metadata validation is weakened.
const facade={projectId:"reflect-ai-staging",doc:p=>db.doc(p),runTransaction:(...args)=>db.runTransaction(...args)};
const options={db:facade,projectId:facade.projectId,locallyEnabled:true};
const fence=createAccountRevocationFence(options);
const admission=createProviderAdmission(options);
test.after(async()=>{await db.terminate();await deleteApp(app);});
test("A5.3 real Admin SDK serializes fenced writes and revocation", {timeout:60000},async()=>{
 for(const order of ["writer-first","marker-first"]){
  const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid);
  const goal=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/g1");
  const write=()=>db.runTransaction(async tx=>{await fence.requireActive(tx,uid);tx.set(goal,{synthetic:true});});
  const revoke=()=>db.runTransaction(async tx=>{await tx.get(marker);tx.create(marker,{schemaVersion:1});});
  try{
   if(order==="writer-first"){await write();await revoke();}
   else{await revoke();await assert.rejects(write(),/account-revoked/);}
   await assert.rejects(write(),/account-revoked/);
   assert.equal((await goal.get()).exists,order==="writer-first");
  }finally{await goal.delete();await marker.delete();}
 }
});
test("A5.3 concurrent admission and revocation converge without late tickets", {timeout:120000},async()=>{
 const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid),registry=db.doc(ADMISSIONS+"/"+uid);
 try{
  const [a,b]=await Promise.allSettled([admission.admit(uid),db.runTransaction(async tx=>{await tx.get(marker);tx.create(marker,{schemaVersion:1});})]);
  assert.equal(b.status,"fulfilled");
  if(a.status==="fulfilled"){
   assert.equal((await admission.inspectRevoked(uid)).pendingCount,1);
   await assert.rejects(db.runTransaction(tx=>admission.requireDrained(tx,uid)),/provider-drain-pending/);
   assert.equal(await admission.release(a.value),true);
  }else assert.match(a.reason.message,/account-revoked/);
  await assert.rejects(admission.admit(uid),/account-revoked/);
  assert.equal(await db.runTransaction(tx=>admission.requireDrained(tx,uid)),true);
  console.log("A5_3_ADMIN_CONTENTION_PASS");
 }finally{await registry.delete();await marker.delete();}

 // AD5.22b: same named SDK suite, real durable registry + actual adapter.
 await verifyTransportBoundary();
});

async function verifyTransportBoundary(){
 const {createAdmittedExecution,createProviderOwnerCheck}=require("../ai/hostedHandler.cjs");
 const {createXaiProviderAdapter}=require("../ai/xaiProviderAdapter.cjs");
 const {MODEL}=require("../ai/xaiContract.cjs");
 const key="xai-"+"A".repeat(40);
 const response=()=>new Response(JSON.stringify({
  model:MODEL,status:"completed",output:[{type:"message",role:"assistant",
   content:[{type:"output_text",text:"Synthetic answer."}]}],
  usage:{input_tokens:10,output_tokens:10}
 }),{status:200,headers:{"content-type":"application/json"}});
 for(const mode of ["revoked-before-transport","invalid-secret","ambiguous-transport","completed-settlement"]){
  const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid),registry=db.doc(ADMISSIONS+"/"+uid);
  const revoke=()=>marker.set({schemaVersion:1});
  const drain=()=>db.runTransaction(tx=>admission.requireDrained(tx,uid));
  const run=createAdmittedExecution({...options,accountFenceEnabled:true});
  let calls=0,keys=0;
  const adapter=createXaiProviderAdapter({
   timeoutMs:15000,
   requireOwnerActive:createProviderOwnerCheck({...options,accountFenceEnabled:true}),
   readSecret:async()=>{
    keys++;
    if(mode==="revoked-before-transport")await revoke();
    return mode==="invalid-secret"?"invalid-fixture":key;
   },
   transport:()=>{
    calls++;
    if(mode==="ambiguous-transport")throw Error("synthetic unknown transport outcome");
    return response();
   }
  });
  const invoke=()=>run(uid,async life=>{
   const reply=await adapter.invoke("Synthetic",null,null,null,uid,()=>life.markDispatched());
   life.markCompleted();
   await revoke();
   await assert.rejects(drain(),/provider-drain-pending/);
   return reply;
  });
  try{
   if(mode==="completed-settlement"){
    await invoke();
    assert.equal(calls,1);
    assert.equal(await drain(),true);
    assert.equal((await admission.inspectRevoked(uid)).pendingCount,0);
    console.log("AD5_22B_SDK_SETTLEMENT_RELEASE_PASS");
   }else{
    await assert.rejects(invoke(),{code:mode==="revoked-before-transport"?"permission-denied":"unavailable"});
    await revoke();
    assert.equal(calls,mode==="ambiguous-transport"?1:0);
    if(mode==="ambiguous-transport"){
     await assert.rejects(drain(),/provider-drain-pending/);
     const before=await admission.inspectRevoked(uid);
     assert.equal(before.status,"attention");
     assert.equal(before.pendingCount,1);
     assert.deepEqual(await admission.inspectRevoked(uid),before);
     assert.equal((await registry.get()).data().active.length,1);
     console.log("AD5_22B_SDK_AMBIGUOUS_RETAINS_PASS");
    }else{
     assert.equal(await drain(),true);
     assert.equal((await admission.inspectRevoked(uid)).pendingCount,0);
     assert.equal((await registry.get()).data().active.length,0);
     console.log("AD5_22B_SDK_PRETRANSPORT_RELEASE_PASS="+mode);
    }
   }
   assert.equal(keys,1);
   await assert.rejects(admission.admit(uid),/account-revoked/);
  }finally{
   // Only unique synthetic fixtures in guarded demo emulator.
   const batch=db.batch();batch.delete(registry);batch.delete(marker);await batch.commit();
  }
 }
 console.log("AD5_22B_SDK_PROVIDER_BOUNDARY_PASS");
}

test("A5.6 overlapping Admin writer and revocation serialize without resurrection",{timeout:90000},async()=>{
 const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid);
 const goal=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/overlap");
 let ready,release;
 const entered=new Promise(resolve=>{ready=resolve;});
 const resume=new Promise(resolve=>{release=resolve;});
 let writer,revoker;
 try{
  writer=db.runTransaction(async tx=>{
   await fence.requireActive(tx,uid);
   ready();
   await resume;
   tx.set(goal,{synthetic:true});
  }).then(()=>({ok:true}),error=>({ok:false,error}));
  await Promise.race([entered,writer.then(()=>{throw Error("writer ended before barrier");})]);
  // Start competing commit while writer transaction is open. Never wait
  // for marker commit while holding a pessimistic transaction read lock.
  revoker=db.runTransaction(async tx=>{
   assert.equal((await tx.get(marker)).exists,false);
   tx.create(marker,{schemaVersion:1});
  }).then(()=>({ok:true}),error=>({ok:false,error}));
  release();
  const [w,r]=await Promise.all([writer,revoker]);
  assert.equal(r.ok,true,r.error?.message);
  if(w.ok)assert.equal((await goal.get()).exists,true);
  else {assert.match(w.error.message,/account-revoked/);assert.equal((await goal.get()).exists,false);}
  assert.equal((await marker.get()).exists,true);
  await goal.delete();
  await assert.rejects(db.runTransaction(async tx=>{
   await fence.requireActive(tx,uid);tx.set(goal,{synthetic:true});
  }),/account-revoked/);
  assert.equal((await goal.get()).exists,false);
  console.log("A5_6_ADMIN_OVERLAP_PASS");
 }finally{
  release();
  await Promise.allSettled([writer,revoker].filter(Boolean));
  await goal.delete();await marker.delete();
 }
});

test("AD5.4c.3b real SDK legacy scrub overlaps account revocation without resurrection",{timeout:90000},async()=>{
 const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
 const {createProvenanceRetentionWorker}=require("./provenanceRetentionWorker.cjs");
 const {FieldValue}=require("firebase-admin/firestore");
 const uid="fixture-"+randomUUID(),sid="s1",marker=db.doc(ROOT+"/"+uid);
 const guard=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sid);
 const turn=guard.collection("turns").doc("t1"),event=guard.collection("acceptances").doc("a1");
 const job=db.doc(JOB_ROOT+"/"+jobId(uid,sid));
 const refs=[marker,guard,turn,event,job];
 let ready,release,writer,revoker;
 const entered=new Promise(resolve=>{ready=resolve;}),resume=new Promise(resolve=>{release=resolve;});
 let pause=true;
 const storage={...facade,collection:p=>db.collection(p),runTransaction:fn=>db.runTransaction(tx=>fn({
  get:async ref=>{const snap=await tx.get(ref);if(pause&&ref.path===marker.path){pause=false;ready();await resume;}return snap;},
  set:(...args)=>tx.set(...args),update:(...args)=>tx.update(...args),delete:(...args)=>tx.delete(...args)
 }))};
 const opts={db:storage,projectId:facade.projectId,deleteField:()=>FieldValue.delete(),accountFenceEnabled:true};
 const service=createProvenanceRetention(opts);
 try{
  await guard.set({provenanceRevoked:true});
  await turn.set({provenance:{mac:"synthetic"},billedPossible:true});
  await event.set({synthetic:true});
  await job.set({schemaVersion:1,uid,sessionId:sid,status:"pending"});
  writer=service.scrubDeletedSession({sessionId:sid},{uid}).then(value=>({ok:true,value}),error=>({ok:false,error}));
  await Promise.race([entered,writer.then(()=>{throw Error("legacy scrub ended before barrier");})]);
  revoker=db.runTransaction(async tx=>{await tx.get(marker);tx.create(marker,{schemaVersion:1});});
  release();
  const [w]=await Promise.all([writer,revoker]);
  assert.equal((await marker.get()).exists,true);
  if(w.ok){assert.equal(w.value.done,true);assert.equal((await turn.get()).data().provenance,undefined);}
  else {assert.match(w.error.message,/account-revoked/);assert.ok((await turn.get()).data().provenance);}
  assert.equal((await turn.get()).data().billedPossible,true);
  const before=(await job.get()).data();
  await assert.rejects(service.scrubDeletedSessionAcceptances({sessionId:sid},{uid}),/account-revoked/);
  // Isolate the queue query to this synthetic job, retaining real SDK transactions.
  const worker=createProvenanceRetentionWorker({...opts,db:{...storage,collection:p=>p===JOB_ROOT?db.collection(p).where("uid","==",uid):db.collection(p)}});
  const result=await worker.runBatch({diagnostics:true});assert.equal(result.health.stale,1);
  assert.deepEqual((await job.get()).data(),before);
  assert.equal((await event.get()).exists,true);
  await guard.delete();
  await assert.rejects(service.scrubDeletedSession({sessionId:sid},{uid}),/account-revoked/);
  await assert.rejects(service.scrubDeletedSessionAcceptances({sessionId:sid},{uid}),/account-revoked/);
  assert.equal((await guard.get()).exists,false);
  console.log("AD5_4C3B_LEGACY_SDK_CONTENTION_PASS");
 }finally{release();await Promise.allSettled([writer,revoker].filter(Boolean));const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}
});
