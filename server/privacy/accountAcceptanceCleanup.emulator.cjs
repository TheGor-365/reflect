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
