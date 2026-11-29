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
test("AD5.4c.4b real SDK bounded deletion rollback contention and takeover",{timeout:90000},async()=>{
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
 const refs=[marker,job,leaseRef,flag,cleanup,target,guard,...events,nested,turn,foreign];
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
  await flag.set({enabled:false});
  await assert.rejects(api.runBatch(first,sid),/acceptance-cleanup-disabled/);
  await flag.set({enabled:true});
  assert.deepEqual(await api.runBatch(first,sid),{deleted:25,status:"batch-deleted"});
  assert.equal((await collection.get()).size,2);
  now=11000;const second=await lease.acquire(uid);
  await assert.rejects(api.runBatch(first,sid),/cleanup-lease-lost/);
  assert.equal((await collection.get()).size,2);
  const results=await Promise.all([api.runBatch(second,sid),createAccountAcceptanceCleanup(opts).runBatch(second,sid)]);
  assert.deepEqual(results.map(x=>x.deleted).sort((a,b)=>a-b),[0,2]);
  assert.equal((await collection.get()).size,0);
  assert.deepEqual(await api.runBatch(second,sid),{deleted:0,status:"direct-collection-empty"});
  for(const ref of [nested,foreign])assert.deepEqual((await ref.get()).data(),{synthetic:true});
  assert.deepEqual((await turn.get()).data(),{billedPossible:true});
  assert.deepEqual((await guard.get()).data(),{provenanceRevoked:true});
  assert.deepEqual((await target.get()).data(),targetRow);
  assert.deepEqual((await job.get()).data(),originalJob);
  assert.deepEqual((await marker.get()).data(),{schemaVersion:1,uid,revokedAtMs:1000});
  console.log("AD5_4C4B_REAL_SDK_DELETION_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});
