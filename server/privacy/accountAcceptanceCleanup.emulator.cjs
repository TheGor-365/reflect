"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createAccountAcceptanceCleanup,FLAG,LIMIT}=require("./accountAcceptanceCleanup.cjs");
const {createAccountCleanupLease,ROOT:LEASES,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT}=require("./accountDiscoveryCheckpoint.cjs");
test("AD5.4c.4b/5b real SDK bounded deletion and atomic receipts rollback contention and takeover",{timeout:90000},async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad54-delete-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),sid="s1",projectId="reflect-ai-staging";
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),leaseRef=db.doc(LEASES+"/"+uid);
 const flag=db.doc(FLAG),cleanup=db.doc(CLEANUP),target=db.doc(ROOT+"/"+uid+"/targets/"+sid);
 const guard=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sid);
 const collection=guard.collection("acceptances");
 const events=Array.from({length:LIMIT+2},(_,i)=>collection.doc("a"+String(i).padStart(2,"0")));
 const nested=events[0].collection("nested").doc("x"),turn=guard.collection("turns").doc("t1");
 const foreign=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+other+"/sessions/"+sid+"/acceptances/a00");
 const receipt=db.doc(ROOT+"/"+uid+"/acceptanceReceipts/"+sid),late=collection.doc("late");
 const refs=[marker,job,leaseRef,flag,cleanup,target,guard,...events,nested,turn,foreign,receipt,late];
 const receiptValue=(batches,deleted,status)=>({schemaVersion:1,uid,sessionId:sid,batches,deleted,status});
 let now=10000,rollback=false;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:fn=>db.runTransaction(async tx=>{
  const result=await fn(tx);if(rollback)throw Error("synthetic-delete-rollback");return result;
 })};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),api=createAccountAcceptanceCleanup(opts);
 try{
  const originalJob={schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000};
  const targetRow={schemaVersion:1,uid,stream:"legacy-sessions",sessionId:sid};
  const seed=db.batch();
  seed.set(marker,{schemaVersion:1,uid,revokedAtMs:1000});seed.set(job,originalJob);
  seed.set(flag,{enabled:true});seed.set(cleanup,{enabled:true});seed.set(target,targetRow);
  seed.set(guard,{provenanceRevoked:true});seed.set(turn,{billedPossible:true});
  for(const ref of [...events,nested,foreign])seed.set(ref,{synthetic:true});
  await seed.commit();
  const first=await lease.acquire(uid);
  rollback=true;
  await assert.rejects(api.runBatch(first,sid),/synthetic-delete-rollback/);
  rollback=false;
  assert.equal((await collection.get()).size,27);
  assert.equal((await receipt.get()).exists,false);
  await flag.set({enabled:false});
  await assert.rejects(api.runBatch(first,sid),/acceptance-cleanup-disabled/);
  await flag.set({enabled:true});
  assert.deepEqual(await api.runBatch(first,sid),{deleted:25,status:"batch-deleted"});
  assert.equal((await collection.get()).size,2);
  assert.deepEqual((await receipt.get()).data(),receiptValue(1,25,"pending"));
  now=11000;const second=await lease.acquire(uid);
  await assert.rejects(api.runBatch(first,sid),/cleanup-lease-lost/);
  assert.equal((await collection.get()).size,2);
  rollback=true;
  await assert.rejects(api.runBatch(second,sid),/synthetic-delete-rollback/);
  rollback=false;
  assert.equal((await collection.get()).size,2);
  assert.deepEqual((await receipt.get()).data(),receiptValue(1,25,"pending"));
  const results=await Promise.all([api.runBatch(second,sid),createAccountAcceptanceCleanup(opts).runBatch(second,sid)]);
  assert.deepEqual(results.map(x=>x.deleted).sort((a,b)=>a-b),[0,2]);
  assert.equal((await collection.get()).size,0);
  assert.deepEqual(await api.runBatch(second,sid),{deleted:0,status:"direct-collection-empty"});
  const saved=await receipt.get();
  assert.deepEqual(saved.data(),receiptValue(2,27,"direct-collection-empty"));
  await api.runBatch(second,sid);
  assert.ok((await receipt.get()).updateTime.isEqual(saved.updateTime));
  await late.set({synthetic:true});
  await receipt.set({...saved.data(),uid:other});
  await assert.rejects(api.runBatch(second,sid),/invalid-acceptance-receipt/);
  assert.equal((await late.get()).exists,true);
  await receipt.set(saved.data());
  await api.runBatch(second,sid);
  assert.equal((await late.get()).exists,false);
  assert.deepEqual((await receipt.get()).data(),receiptValue(3,28,"pending"));
  await api.runBatch(second,sid);
  assert.deepEqual((await receipt.get()).data(),receiptValue(3,28,"direct-collection-empty"));
  console.log("AD5_4C5B_REAL_SDK_RECEIPT_PASS");
  for(const ref of [nested,foreign])assert.deepEqual((await ref.get()).data(),{synthetic:true});
  assert.deepEqual((await turn.get()).data(),{billedPossible:true});
  assert.deepEqual((await guard.get()).data(),{provenanceRevoked:true});
  assert.deepEqual((await target.get()).data(),targetRow);
  assert.deepEqual((await job.get()).data(),originalJob);
  assert.deepEqual((await marker.get()).data(),{schemaVersion:1,uid,revokedAtMs:1000});
  console.log("AD5_4C4B_REAL_SDK_DELETION_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.4c.6b real SDK discovery enqueue and multi-target frontier",{timeout:90000},async()=>{
 const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad54-frontier-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),projectId="reflect-ai-staging";
 const base=ROOT+"/"+uid,marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid);
 const flag=db.doc(FLAG),cleanup=db.doc(CLEANUP),control=db.doc(base+"/control/acceptancePass");
 const receipt=id=>db.doc(base+"/acceptanceReceipts/"+id);
 const event=(owner,id)=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner+"/sessions/"+id+"/acceptances/a");
 const a=event(uid,"s1"),foreign=event(other,"s1");
 const refs=[marker,job,flag,cleanup,control,db.doc(LEASES+"/"+uid),db.doc(base),
 db.doc(base+"/control/enqueue"),db.doc(base+"/pages/00001"),db.doc(base+"/pages/00002"),
 ...["s1","s2","s3"].flatMap(id=>[db.doc(base+"/targets/"+id),receipt(id)]),a,foreign];
 let now=10000,rollback=false;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:fn=>db.runTransaction(async tx=>{
  const result=await fn(tx);if(rollback)throw Error("synthetic-frontier-rollback");return result;
 })};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),discovery=createAccountDiscoveryCheckpoint(opts),api=createAccountAcceptanceCleanup(opts);
 try{
  const seed=db.batch();
  seed.set(marker,{schemaVersion:1,uid,revokedAtMs:1000});
  seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
  seed.set(flag,{enabled:true});seed.set(cleanup,{enabled:true});
  seed.set(a,{synthetic:true});seed.set(foreign,{synthetic:true});await seed.commit();
  const first=await lease.acquire(uid);
  await discovery.advance(first,{expectedRevision:0,pageToken:null,nextPageToken:"next",targets:[{uid,sessionId:"s2"},{uid,sessionId:"s1"}]});
  await discovery.enqueueNext(first);
  await assert.rejects(api.runNext(first),/acceptance-queue-not-sealed/);
  await discovery.advance(first,{expectedRevision:1,pageToken:"next",nextPageToken:null,targets:[{uid,sessionId:"s2"},{uid,sessionId:"s3"}]});
  await assert.rejects(api.runNext(first),/acceptance-queue-not-sealed/);
  await discovery.enqueueNext(first);
  assert.deepEqual(await api.runNext(first),{deleted:1,status:"batch-deleted",visited:0});
  assert.equal((await control.get()).exists,false);
  rollback=true;
  await assert.rejects(api.runNext(first),/synthetic-frontier-rollback/);
  rollback=false;
  assert.equal((await control.get()).exists,false);
  assert.equal((await receipt("s1").get()).data().status,"pending");
  assert.deepEqual(await api.runNext(first),{deleted:0,status:"direct-collection-empty",visited:1});
  now=11000;const next=await lease.acquire(uid);
  await assert.rejects(api.runNext(first),/cleanup-lease-lost/);
  const resumed=createAccountAcceptanceCleanup(opts);
  const results=await Promise.all([resumed.runNext(next),api.runNext(next)]);
  assert.deepEqual(results.map(x=>x.visited).sort((a,b)=>a-b),[2,3]);
  assert.deepEqual((await control.get()).data(),{schemaVersion:1,uid,revision:2,expected:3,after:"s3",visited:3});
  assert.deepEqual(await resumed.runNext(next),{status:"pass-observed-empty",visited:3,deleted:0});
  assert.equal((await a.get()).exists,false);
  assert.deepEqual((await foreign.get()).data(),{synthetic:true});
  for(const id of ["s1","s2","s3"])assert.equal((await receipt(id).get()).data().status,"direct-collection-empty");
  console.log("AD5_4C6B_REAL_SDK_FRONTIER_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.5b real SDK managed reservation interruption and atomic recovery",{timeout:90000},async()=>{
 const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad55-retry-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),projectId="reflect-ai-staging",base=ROOT+"/"+uid;
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),flag=db.doc(FLAG),cleanup=db.doc(CLEANUP);
 const retry=db.doc(base+"/control/acceptanceRetry"),control=db.doc(base+"/control/acceptancePass"),receipt=db.doc(base+"/acceptanceReceipts/s1");
 const event=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/s1/acceptances/a");
 const refs=[marker,job,flag,cleanup,retry,control,receipt,event,db.doc(LEASES+"/"+uid),db.doc(base),db.doc(base+"/control/enqueue"),db.doc(base+"/pages/00001"),db.doc(base+"/targets/s1")];
 let now=10000,interrupt=false,rollback=false;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:async fn=>{
  const result=await db.runTransaction(async tx=>{
   const value=await fn(tx);
   if(rollback&&Object.hasOwn(value,"deleted"))throw Error("synthetic-managed-rollback");
   return value;
  });
  if(interrupt&&Object.hasOwn(result,"sequence"))throw Error("synthetic-post-reservation-interruption");
  return result;
 }};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),discovery=createAccountDiscoveryCheckpoint(opts),api=createAccountAcceptanceCleanup(opts);
 const state=(sequence,failures,notBeforeMs)=>({schemaVersion:1,uid,sequence,retry:{failures,notBeforeMs}});
 try{
  const seed=db.batch();
  seed.set(marker,{schemaVersion:1,uid,revokedAtMs:1000});seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
  seed.set(flag,{enabled:true});seed.set(cleanup,{enabled:true});seed.set(event,{synthetic:true});await seed.commit();
  const first=await lease.acquire(uid);
  await discovery.advance(first,{expectedRevision:0,pageToken:null,nextPageToken:null,targets:[{uid,sessionId:"s1"}]});
  await discovery.enqueueNext(first);
  interrupt=true;
  const attempts=await Promise.allSettled([api.runManaged(first),api.runManaged(first)]);
  assert.equal(attempts.filter(x=>x.status==="rejected").length,1);
  assert.match(attempts.find(x=>x.status==="rejected").reason.message,/synthetic-post-reservation-interruption/);
  assert.deepEqual(attempts.find(x=>x.status==="fulfilled").value,{status:"backoff",notBeforeMs:70000});
  interrupt=false;
  assert.deepEqual((await retry.get()).data(),state(1,1,70000));
  assert.equal((await event.get()).exists,true);assert.equal((await receipt.get()).exists,false);assert.equal((await control.get()).exists,false);
  now=11000;const second=await lease.acquire(uid);
  await assert.rejects(api.runManaged(first),/cleanup-lease-lost/);
  const resumed=createAccountAcceptanceCleanup(opts);
  assert.deepEqual(await resumed.runManaged(second),{status:"backoff",notBeforeMs:70000});
  now=70000;const third=await lease.acquire(uid);
  rollback=true;await assert.rejects(resumed.runManaged(third),/synthetic-managed-rollback/);rollback=false;
  assert.deepEqual((await retry.get()).data(),state(2,2,190000));
  assert.equal((await event.get()).exists,true);assert.equal((await receipt.get()).exists,false);
  now=190000;const fourth=await lease.acquire(uid);
  assert.deepEqual(await resumed.runManaged(fourth),{status:"batch-deleted",deleted:1,visited:0});
  assert.deepEqual((await retry.get()).data(),state(3,0,0));
  assert.equal((await event.get()).exists,false);assert.equal((await receipt.get()).data().deleted,1);
  assert.deepEqual(await resumed.runManaged(fourth),{status:"direct-collection-empty",deleted:0,visited:1});
  assert.deepEqual((await retry.get()).data(),state(4,0,0));assert.equal((await control.get()).data().visited,1);
  console.log("AD5_5B_REAL_SDK_CRASH_RECOVERY_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.5d real SDK reconciliation cycle rollback and late documents",{timeout:90000},async()=>{
 const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad55-cycle-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),projectId="reflect-ai-staging",base=ROOT+"/"+uid;
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),flag=db.doc(FLAG),cleanup=db.doc(CLEANUP);
 const retry=db.doc(base+"/control/acceptanceRetry"),control=db.doc(base+"/control/acceptancePass"),cycle=db.doc(base+"/control/acceptanceCycle");
 const receipt=id=>db.doc(base+"/acceptanceReceipts/"+id);
 const event=(owner,id)=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner+"/sessions/"+id+"/acceptances/a");
 const late=event(uid,"s1"),foreign=event(other,"s1");
 const refs=[marker,job,flag,cleanup,retry,control,cycle,late,foreign,db.doc(LEASES+"/"+uid),db.doc(base),db.doc(base+"/control/enqueue"),db.doc(base+"/pages/00001"),...["s1","s2"].flatMap(id=>[db.doc(base+"/targets/"+id),receipt(id)])];
 let now=10000,rollback=false;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:fn=>db.runTransaction(async tx=>{
  const result=await fn(tx);
  if(rollback&&result?.status==="pass-observed-empty")throw Error("synthetic-cycle-rollback");
  return result;
 })};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),discovery=createAccountDiscoveryCheckpoint(opts),api=createAccountAcceptanceCleanup({...opts,managedOnly:true});
 try{
  const seed=db.batch();
  seed.set(marker,{schemaVersion:1,uid,revokedAtMs:1000});seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
  seed.set(flag,{enabled:true});seed.set(cleanup,{enabled:true});seed.set(foreign,{synthetic:true});await seed.commit();
  const first=await lease.acquire(uid);
  await discovery.advance(first,{expectedRevision:0,pageToken:null,nextPageToken:null,targets:[{uid,sessionId:"s1"},{uid,sessionId:"s2"}]});
  await discovery.enqueueNext(first);
  assert.deepEqual(Object.keys(api),["runManaged"]);
  await api.runManaged(first);await api.runManaged(first);
  const before=await control.get();
  assert.equal(before.data().visited,2);
  rollback=true;
  await assert.rejects(api.runManaged(first),/synthetic-cycle-rollback/);
  rollback=false;
  assert.equal((await cycle.get()).exists,false);
  assert.deepEqual((await control.get()).data(),before.data());
  assert.ok((await control.get()).updateTime.isEqual(before.updateTime));
  assert.deepEqual((await retry.get()).data().retry,{failures:1,notBeforeMs:70000});
  await late.set({synthetic:true});
  now=70000;const next=await lease.acquire(uid);
  await assert.rejects(api.runManaged(first),/cleanup-lease-lost/);
  const resumed=createAccountAcceptanceCleanup({...opts,managedOnly:true});
  assert.deepEqual(await resumed.runManaged(next),{status:"pass-observed-empty",visited:2,deleted:0});
  assert.deepEqual((await cycle.get()).data(),{schemaVersion:1,uid,revision:1,passes:1});
  assert.equal((await control.get()).data().visited,0);
  assert.deepEqual((await retry.get()).data().retry,{failures:0,notBeforeMs:0});
  await assert.rejects(createAccountAcceptanceCleanup(opts).runBatch(next,"s1"),/acceptance-managed-attempt-required/);
  assert.equal((await late.get()).exists,true);
  assert.deepEqual(await resumed.runManaged(next),{status:"batch-deleted",deleted:1,visited:0});
  await resumed.runManaged(next);await resumed.runManaged(next);await resumed.runManaged(next);
  assert.equal((await cycle.get()).data().passes,2);
  assert.equal((await late.get()).exists,false);
  assert.equal((await receipt("s1").get()).data().deleted,1);
  assert.deepEqual((await foreign.get()).data(),{synthetic:true});
  console.log("AD5_5D_REAL_SDK_RECONCILIATION_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.6b real SDK cadence reservation rollback, takeover and review cap",{timeout:90000},async()=>{
 const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
 const {MAX_PASSES,PASS_DELAY_MS,MAX_MANAGED_STEPS}=require("./accountAcceptanceCleanup.cjs");
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad56-cadence-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),projectId="reflect-ai-staging",base=ROOT+"/"+uid;
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),flag=db.doc(FLAG),cleanup=db.doc(CLEANUP);
 const retry=db.doc(base+"/control/acceptanceRetry"),control=db.doc(base+"/control/acceptancePass"),cycle=db.doc(base+"/control/acceptanceCycle"),cadence=db.doc(base+"/control/acceptanceCadence");
 const receipt=db.doc(base+"/acceptanceReceipts/s1");
 const event=(owner)=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner+"/sessions/s1/acceptances/a");
 const late=event(uid),foreign=event(other);
 const refs=[marker,job,flag,cleanup,retry,control,cycle,cadence,receipt,late,foreign,db.doc(LEASES+"/"+uid),db.doc(base),db.doc(base+"/control/enqueue"),db.doc(base+"/pages/00001"),db.doc(base+"/targets/s1")];
 let now=10000,interrupt=false,rollbackClaim=false,rollbackPass=false;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:async fn=>{
  const result=await db.runTransaction(async tx=>{
   const value=await fn(tx);
   if(rollbackClaim&&value&&Object.hasOwn(value,"sequence"))throw Error("synthetic-cadence-claim-rollback");
   if(rollbackPass&&value?.status==="pass-observed-empty")throw Error("synthetic-cadence-pass-rollback");
   return value;
  });
  if(interrupt&&result&&Object.hasOwn(result,"sequence"))throw Error("synthetic-cadence-interruption");
  return result;
 }};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),discovery=createAccountDiscoveryCheckpoint(opts);
 const make=()=>createAccountAcceptanceCleanup({...opts,managedOnly:true,boundedCadence:true});
 const value=(steps,passes,notBeforeMs)=>({schemaVersion:1,uid,steps,passes,notBeforeMs});
 try{
  const seed=db.batch();
  seed.set(marker,{schemaVersion:1,uid,revokedAtMs:1000});seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
  seed.set(flag,{enabled:true});seed.set(cleanup,{enabled:true});seed.set(foreign,{synthetic:true});await seed.commit();
  let ticket=await lease.acquire(uid);const api=make();
  await discovery.advance(ticket,{expectedRevision:0,pageToken:null,nextPageToken:null,targets:[{uid,sessionId:"s1"}]});
  await discovery.enqueueNext(ticket);
  rollbackClaim=true;
  await assert.rejects(api.runManaged(ticket),/synthetic-cadence-claim-rollback/);
  rollbackClaim=false;
  assert.equal((await cadence.get()).exists,false);assert.equal((await retry.get()).exists,false);
  interrupt=true;
  const attempts=await Promise.allSettled([api.runManaged(ticket),make().runManaged(ticket)]);
  interrupt=false;
  assert.equal(attempts.filter(x=>x.status==="rejected").length,1);
  assert.match(attempts.find(x=>x.status==="rejected").reason.message,/synthetic-cadence-interruption/);
  assert.deepEqual(attempts.find(x=>x.status==="fulfilled").value,{status:"backoff",notBeforeMs:70000});
  assert.deepEqual((await cadence.get()).data(),value(1,0,0));
  now=70000;ticket=await lease.acquire(uid);
  await api.runManaged(ticket);
  rollbackPass=true;
  await assert.rejects(api.runManaged(ticket),/synthetic-cadence-pass-rollback/);
  rollbackPass=false;
  assert.deepEqual((await cadence.get()).data(),value(3,0,0));
  assert.equal((await cycle.get()).exists,false);assert.equal((await control.get()).data().visited,1);
  now=130000;ticket=await lease.acquire(uid);
  assert.equal((await api.runManaged(ticket)).status,"pass-observed-empty");
  assert.deepEqual((await cadence.get()).data(),value(4,1,now+PASS_DELAY_MS));
  const saved=await cadence.get();
  assert.deepEqual(await make().runManaged(ticket),{status:"cadence-wait",notBeforeMs:now+PASS_DELAY_MS});
  assert.ok((await cadence.get()).updateTime.isEqual(saved.updateTime));
  await assert.rejects(createAccountAcceptanceCleanup(opts).runManaged(ticket),/acceptance-bounded-cadence-required/);
  for(let pass=2;pass<=MAX_PASSES;pass++){
   now+=PASS_DELAY_MS;ticket=await lease.acquire(uid);
   await make().runManaged(ticket);await make().runManaged(ticket);
   assert.equal((await cadence.get()).data().passes,pass);
  }
  const capped=await cadence.get();
  assert.deepEqual(capped.data(),value(8,MAX_PASSES,now+PASS_DELAY_MS));
  assert.equal((await cycle.get()).data().passes,MAX_PASSES);
  await late.set({synthetic:true});
  now+=PASS_DELAY_MS;ticket=await lease.acquire(uid);
  assert.deepEqual(await make().runManaged(ticket),{status:"review-required"});
  assert.ok((await cadence.get()).updateTime.isEqual(capped.updateTime));
  assert.equal((await late.get()).exists,true);
  // Synthetic near-cap state tests the independent attempt limit without 10000 operations.
  await cadence.set(value(MAX_MANAGED_STEPS,0,0));
  assert.deepEqual(await make().runManaged(ticket),{status:"review-required"});
  assert.equal((await late.get()).exists,true);
  assert.deepEqual((await foreign.get()).data(),{synthetic:true});
  console.log("AD5_6B_REAL_SDK_CADENCE_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.7b real SDK worker paginates drained jobs and executes bounded managed steps",{timeout:90000},async()=>{
 const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
 const {createAccountAcceptanceWorker,LIMIT:JOB_LIMIT}=require("./accountAcceptanceWorker.cjs");
 const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad57-worker-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const prefix="fixture-"+randomUUID()+"-",ids=["a","b","c","d","e","f","g"].map(s=>prefix+s);
 const [ready,waiting,pending,bad1,bad2,last,active]=ids,projectId="reflect-ai-staging";
 const flag=db.doc(FLAG),cleanup=db.doc(CLEANUP),refs=[];
 const keep=ref=>{refs.push(ref);return ref;};
 const metadata=(uid,suffix)=>db.doc(ROOT+"/"+uid+suffix);
 const events=uid=>db.collection("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/s1/acceptances");
 const rows=Array.from({length:LIMIT+2},(_,i)=>keep(events(ready).doc("a"+String(i).padStart(2,"0"))));
 const lastEvent=keep(events(last).doc("a")),pendingEvent=keep(events(pending).doc("a")),waitingEvent=keep(events(waiting).doc("a")),activeEvent=keep(events(active).doc("a"));
 let now=10000;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:fn=>db.runTransaction(fn)};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),discovery=createAccountDiscoveryCheckpoint(opts);
 const worker=()=>createAccountAcceptanceWorker(opts);
 try{
  // The worker scans the private queue, so refuse to run against a nonempty fixture queue.
  assert.equal((await db.collection(JOBS).where("status","==","drained").limit(1).get()).size,0);
  const seed=db.batch();
  seed.set(keep(flag),{enabled:true});seed.set(keep(cleanup),{enabled:true});
  for(const uid of ids){
   const job=keep(db.doc(JOBS+"/"+uid));
   if(uid===bad1||uid===bad2){seed.set(job,{status:"drained",uid:"foreign",secret:"synthetic-private"});continue;}
   if(uid===active){seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"waiting-drain"});continue;}
   seed.set(keep(db.doc(MARKERS+"/"+uid)),{schemaVersion:1,uid,revokedAtMs:1000});
   seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
   keep(db.doc(LEASES+"/"+uid));
   for(const suffix of ["","/pages/00001","/control/enqueue","/control/acceptancePass","/control/acceptanceRetry","/control/acceptanceCadence","/control/acceptanceCycle","/targets/s1","/acceptanceReceipts/s1"])keep(metadata(uid,suffix));
  }
  seed.set(keep(db.doc(ADMISSIONS+"/"+pending)),{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]});
  for(const ref of [...rows,lastEvent,pendingEvent,waitingEvent,activeEvent])seed.set(ref,{synthetic:true});
  await seed.commit();
  for(const uid of [ready,last]){
   const ticket=await lease.acquire(uid);
   await discovery.advance(ticket,{expectedRevision:0,pageToken:null,nextPageToken:null,targets:[{uid,sessionId:"s1"}]});
  }
  now=11000;
  const pages=await Promise.all([worker().runPage(),worker().runPage()]);
  for(const page of pages){
   assert.equal(page.scanned,JOB_LIMIT);assert.equal(page.nextCursor,bad2);assert.equal(page.deleted,0);
   assert.equal(page.health.invalidOrStorageFailure,3);
   assert.ok(!JSON.stringify(page).includes("synthetic-private"));
  }
  for(const key of ["enqueued","waitingDiscovery"])assert.equal(pages.reduce((n,p)=>n+p.health[key],0),1);
  assert.equal(pages.reduce((n,p)=>n+p.health.busy,0),2);
  assert.equal((await metadata(ready,"/control/enqueue").get()).data().unique,1);
  assert.equal((await metadata(ready,"/control/acceptanceRetry").get()).exists,false);
  const tail=await worker().runPage({after:bad2});
  assert.equal(tail.scanned,1);assert.equal(tail.health.enqueued,1);assert.equal(tail.nextCursor,null);
  now=12000;
  const first=await worker().runPage(),second=await worker().runPage({after:first.nextCursor});
  assert.equal(first.health.batchDeleted,1);assert.equal(first.deleted,LIMIT);
  assert.equal(second.health.batchDeleted,1);assert.equal(second.deleted,1);
  assert.equal((await events(ready).get()).size,2);
  assert.equal((await events(last).get()).size,0);
  assert.equal((await metadata(ready,"/acceptanceReceipts/s1").get()).data().deleted,LIMIT);
  assert.equal((await metadata(ready,"/control/acceptanceCadence").get()).data().steps,1);
  for(const [uid,ref] of [[waiting,waitingEvent],[pending,pendingEvent],[active,activeEvent]]){
   assert.equal((await ref.get()).exists,true);
   assert.equal((await metadata(uid,"/control/acceptanceRetry").get()).exists,false);
  }
  await flag.set({enabled:false});
  const disabled=await worker().runPage({after:bad2});
  assert.equal(disabled.status,"disabled");assert.equal(disabled.scanned,0);assert.equal(disabled.nextCursor,bad2);
  assert.equal((await events(ready).get()).size,2);
  console.log("AD5_7B_REAL_SDK_WORKER_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.8b real SDK scheduler contention, stale execution and durable cursor recovery",{timeout:90000},async()=>{
 const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
 const {createAccountAcceptanceScheduler,SWEEP_PATH,FLAG:SCHEDULER,POLL_DELAY_MS}=require("./accountAcceptanceScheduler.cjs");
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad58-sweep-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const prefix="fixture-"+randomUUID()+"-",uid=prefix+"z",other=prefix+"foreign",projectId="reflect-ai-staging",base=ROOT+"/"+uid;
 const sweep=db.doc(SWEEP_PATH),flag=db.doc(FLAG),cleanup=db.doc(CLEANUP),schedulerFlag=db.doc(SCHEDULER);
 const job=db.doc(JOBS+"/"+uid),marker=db.doc(MARKERS+"/"+uid),accountLease=db.doc(LEASES+"/"+uid);
 const retry=db.doc(base+"/control/acceptanceRetry"),cadence=db.doc(base+"/control/acceptanceCadence"),receipt=db.doc(base+"/acceptanceReceipts/s1");
 const event=owner=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner+"/sessions/s1/acceptances/a");
 const own=event(uid),foreign=event(other),invalid=Array.from({length:5},(_,i)=>db.doc(JOBS+"/"+prefix+"a"+i));
 const refs=[sweep,flag,cleanup,schedulerFlag,job,marker,accountLease,retry,cadence,receipt,own,foreign,...invalid,db.doc(base),db.doc(base+"/pages/00001"),db.doc(base+"/control/enqueue"),db.doc(base+"/control/acceptancePass"),db.doc(base+"/control/acceptanceCycle"),db.doc(base+"/targets/s1")];
 let now=10000,hold=false,oldRun=null,seeded=false,release,signal;
 const entered=new Promise(resolve=>{signal=resolve;}),resume=new Promise(resolve=>{release=resolve;});
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),runTransaction:async fn=>{
  const result=await db.runTransaction(fn);
  // Pause outside the SDK transaction, after the managed reservation really commits.
  if(hold&&result&&Object.hasOwn(result,"sequence")){hold=false;signal();await resume;}
  return result;
 }};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:30000,sweepLeaseMs:1000};
 const make=()=>createAccountAcceptanceScheduler(opts);
 try{
  assert.equal((await db.collection(JOBS).where("status","==","drained").limit(1).get()).size,0);
  assert.equal((await sweep.get()).exists,false);
  const seed=db.batch();
  seed.set(flag,{enabled:true});seed.set(cleanup,{enabled:true});seed.set(schedulerFlag,{enabled:true});
  seed.set(marker,{schemaVersion:1,uid,revokedAtMs:1000});seed.set(job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
  seed.set(own,{synthetic:true});seed.set(foreign,{synthetic:true});
  for(const ref of invalid)seed.set(ref,{status:"drained",uid:"foreign",secret:"synthetic-private"});
  await seed.commit();seeded=true;
  const setup={...opts,leaseMs:1000},ticket=await createAccountCleanupLease(setup).acquire(uid),discovery=createAccountDiscoveryCheckpoint(setup);
  await discovery.advance(ticket,{expectedRevision:0,pageToken:null,nextPageToken:null,targets:[{uid,sessionId:"s1"}]});
  await discovery.enqueueNext(ticket);
  now=11000;
  const first=await make().runOnce();
  assert.equal(first.status,"processed");assert.equal(first.scanned,5);assert.equal(first.health.invalidOrStorageFailure,5);
  assert.ok(!Object.hasOwn(first,"nextCursor"));assert.ok(!JSON.stringify(first).includes(prefix));assert.ok(!JSON.stringify(first).includes("synthetic-private"));
  const firstState=await sweep.get();
  assert.equal(firstState.data().cursor,invalid[4].id);assert.equal(firstState.data().fence,1);
  assert.deepEqual(await make().runOnce(),{status:"cadence-wait",notBeforeMs:now+POLL_DELAY_MS});
  assert.ok((await sweep.get()).updateTime.isEqual(firstState.updateTime));
  now+=POLL_DELAY_MS;hold=true;oldRun=make().runOnce();
  await Promise.race([entered,oldRun.then(()=>{throw Error("managed reservation was not reached");})]);
  const reservedAt=now;
  const before=await retry.get(),oldSweep=await sweep.get(),oldLease=await accountLease.get();
  assert.equal(before.data().sequence,1);assert.equal(before.data().retry.failures,1);
  assert.equal(oldSweep.data().fence,2);assert.equal(oldSweep.data().cursor,invalid[4].id);
  assert.equal((await cadence.get()).data().steps,1);
  assert.deepEqual(await make().runOnce(),{status:"busy"});
  now+=1000;
  assert.ok(oldLease.data().expiresAtMs>now);
  const takeover=await make().runOnce();
  assert.equal(takeover.status,"processed");assert.equal(takeover.scanned,1);assert.equal(takeover.health.busy,1);assert.equal(takeover.deleted,0);
  const replacement=await sweep.get();
  assert.equal(replacement.data().fence,3);assert.equal(replacement.data().cursor,null);
  release();
  assert.deepEqual(await oldRun,{status:"stale"});oldRun=null;
  assert.ok((await sweep.get()).updateTime.isEqual(replacement.updateTime));
  assert.ok((await retry.get()).updateTime.isEqual(before.updateTime));
  assert.equal((await own.get()).exists,true);assert.equal((await receipt.get()).exists,false);
  // Old account lease was still valid: only the replaced sweep denied execution.
  assert.ok((await accountLease.get()).updateTime.isEqual(oldLease.updateTime));
  now=reservedAt+60000;
  assert.equal((await make().runOnce()).scanned,5);
  now+=POLL_DELAY_MS;
  const recovered=await make().runOnce();
  assert.equal(recovered.status,"processed");assert.equal(recovered.health.batchDeleted,1);assert.equal(recovered.deleted,1);
  assert.equal((await own.get()).exists,false);assert.equal((await receipt.get()).data().deleted,1);
  assert.equal((await cadence.get()).data().steps,2);
  assert.deepEqual((await retry.get()).data().retry,{failures:0,notBeforeMs:0});
  assert.equal((await sweep.get()).data().fence,5);assert.equal((await sweep.get()).data().cursor,null);
  assert.deepEqual((await foreign.get()).data(),{synthetic:true});
  await schedulerFlag.set({enabled:false});
  const settled=await sweep.get();
  assert.deepEqual(await make().runOnce(),{status:"disabled"});
  assert.ok((await sweep.get()).updateTime.isEqual(settled.updateTime));
  console.log("AD5_8B_REAL_SDK_SWEEP_PASS");
 }finally{
  release();
  try{if(oldRun)await oldRun.catch(()=>{});if(seeded){const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}}
  finally{await db.terminate();await deleteApp(app);}
 }
});
