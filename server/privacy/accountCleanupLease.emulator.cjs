"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createAccountCleanupLease,ROOT,FLAG}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
test("AD5.2 real SDK lease contention, expiry takeover and guarded checkpoint rollback",{timeout:90000},async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad52-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),projectId="reflect-ai-staging";
 let now=10000;
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),lease=db.doc(ROOT+"/"+uid),flag=db.doc(FLAG),registry=db.doc(ADMISSIONS+"/"+uid);
 // Synthetic checkpoint, not a production cursor schema.
 const checkpoint=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/lease-fixture");
 const foreign=db.doc("artifacts/reflect-8fdc8/users/"+other+"/goals/lease-fixture");
 const refs=[marker,job,lease,flag,registry,checkpoint,foreign];
 const facade={projectId,doc:p=>db.doc(p),runTransaction:(...args)=>db.runTransaction(...args)};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const a=createAccountCleanupLease(opts),b=createAccountCleanupLease(opts);
 const check=(api,ticket,value,rollback=false)=>db.runTransaction(async tx=>{
  await api.requireCurrent(tx,ticket);
  tx.set(checkpoint,{value});
  if(rollback)throw Error("synthetic-checkpoint-rollback");
 });
 try{
  await flag.set({enabled:true});
  await marker.set({schemaVersion:1,uid,revokedAtMs:1000});
  const initial={schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000};
  await job.set(initial);await foreign.set({value:"foreign"});
  const contenders=await Promise.all([a.acquire(uid),b.acquire(uid)]);
  assert.equal(contenders.filter(Boolean).length,1);
  const first=contenders.find(Boolean);
  await check(a,first,1);
  await assert.rejects(check(a,first,2,true),/synthetic-checkpoint-rollback/);
  assert.deepEqual((await checkpoint.get()).data(),{value:1});
  now=11000;
  await assert.rejects(check(a,first,3),/cleanup-lease-lost/);
  const next=await b.acquire(uid);assert.ok(next);assert.notEqual(next.id,first.id);
  await assert.rejects(check(a,first,4),/cleanup-lease-lost/);
  await check(b,next,5);
  await registry.set({schemaVersion:1,active:[{id:"fixture-pending",admittedAtMs:1000}]});
  await assert.rejects(check(b,next,6),/provider-drain-pending/);
  await registry.set({schemaVersion:1,active:[]});
  await flag.set({enabled:false});
  await assert.rejects(check(b,next,7),/cleanup-unavailable/);
  assert.deepEqual((await checkpoint.get()).data(),{value:5});
  assert.deepEqual((await foreign.get()).data(),{value:"foreign"});
  assert.deepEqual((await job.get()).data(),initial);
  assert.equal((await lease.get()).data().id,next.id);
  console.log("AD5_2_REAL_SDK_LEASE_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});
