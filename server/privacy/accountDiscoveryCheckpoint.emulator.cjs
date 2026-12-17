"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createAccountCleanupLease,ROOT:LEASES,FLAG}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {createAccountDiscoveryCheckpoint,ROOT}=require("./accountDiscoveryCheckpoint.cjs");
test("AD5.4b.2 real SDK atomic durable pages, concurrent CAS and takeover",{timeout:90000},async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad54-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),projectId="reflect-ai-staging";
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),leaseRef=db.doc(LEASES+"/"+uid),flag=db.doc(FLAG);
 const progress=db.doc(ROOT+"/"+uid),p1=progress.collection("pages").doc("00001"),p2=progress.collection("pages").doc("00002"),p3=progress.collection("pages").doc("00003");
 const foreign=db.doc(ROOT+"/"+other+"/pages/00001");
 const refs=[marker,job,leaseRef,flag,progress,p1,p2,p3,foreign];
 let now=10000,rollback=false;
 const facade={projectId,doc:p=>db.doc(p),runTransaction:fn=>db.runTransaction(async tx=>{
  const result=await fn(tx);
  if(rollback)throw Error("synthetic-page-rollback");
  return result;
 })};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),api=createAccountDiscoveryCheckpoint(opts);
 const page=(expectedRevision,pageToken,nextPageToken,ids)=>({expectedRevision,pageToken,nextPageToken,targets:ids.map(sessionId=>({uid,sessionId}))});
 try{
  await flag.set({enabled:true});
  await marker.set({schemaVersion:1,uid,revokedAtMs:1000});
  const originalJob={schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000};
  await job.set(originalJob);await foreign.set({synthetic:true});
  const first=await lease.acquire(uid);
  const input=page(0,null,"opaque+/=",["s1","s2"]);
  rollback=true;
  await assert.rejects(api.advance(first,input),/synthetic-page-rollback/);
  assert.equal((await progress.get()).exists,false);assert.equal((await p1.get()).exists,false);
  rollback=false;
  const results=await Promise.allSettled([api.advance(first,input),createAccountDiscoveryCheckpoint(opts).advance(first,input)]);
  assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
  assert.match(results.find(x=>x.status==="rejected").reason.message,/stale-discovery-page/);
  assert.deepEqual((await p1.get()).data(),{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,sessionIds:["s1","s2"]});
  now=11000;
  const next=await lease.acquire(uid),resumed=createAccountDiscoveryCheckpoint(opts);
  assert.notEqual(next.id,first.id);
  const saved=await resumed.load(next);assert.equal(saved.revision,1);assert.equal(saved.pageToken,"opaque+/=");assert.equal(saved.scanned,2);
  await assert.rejects(api.advance(first,page(1,saved.pageToken,"next",[])),/cleanup-lease-lost/);
  rollback=true;
  await assert.rejects(resumed.advance(next,page(1,saved.pageToken,"next",[])),/synthetic-page-rollback/);
  rollback=false;
  assert.deepEqual((await progress.get()).data(),saved);assert.equal((await p2.get()).exists,false);
  await resumed.advance(next,page(1,saved.pageToken,"next",[]));
  assert.deepEqual((await p2.get()).data().sessionIds,[]);
  await assert.rejects(resumed.advance(next,{...page(2,"next",null,[]),targets:[{uid:other,sessionId:"s3"}]}),/invalid-discovery-page/);
  await flag.set({enabled:false});
  await assert.rejects(resumed.advance(next,page(2,"next",null,["s3"])),/cleanup-unavailable/);
  assert.equal((await p3.get()).exists,false);assert.equal((await progress.get()).data().revision,2);
  await flag.set({enabled:true});
  const done=await resumed.advance(next,page(2,"next",null,["s3"]));
  assert.equal(done.status,"exhausted");assert.equal(done.scanned,3);assert.equal(done.revision,3);
  assert.deepEqual((await p3.get()).data().sessionIds,["s3"]);
  assert.deepEqual((await foreign.get()).data(),{synthetic:true});
  assert.deepEqual((await job.get()).data(),originalJob);
  console.log("AD5_4B_REAL_SDK_ATOMIC_PAGES_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});

test("AD5.4c.2 real SDK enqueue rollback, deduplication and takeover",{timeout:90000},async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"ad54-enqueue-"+randomUUID()),db=getFirestore(app);
 assert.equal(db.projectId,"demo-reflect-r139");
 const uid="fixture-"+randomUUID(),other="fixture-"+randomUUID(),projectId="reflect-ai-staging";
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),leaseRef=db.doc(LEASES+"/"+uid),flag=db.doc(FLAG);
 const progress=db.doc(ROOT+"/"+uid),frontier=progress.collection("control").doc("enqueue");
 const pages=["00001","00002","00003"].map(id=>progress.collection("pages").doc(id));
 const targets=["s1","s2","s3"].map(id=>progress.collection("targets").doc(id));
 const foreign=db.doc(ROOT+"/"+other+"/targets/s1");
 const refs=[marker,job,leaseRef,flag,progress,frontier,...pages,...targets,foreign];
 let now=10000,rollback=false;
 const facade={projectId,doc:p=>db.doc(p),runTransaction:fn=>db.runTransaction(async tx=>{
  const result=await fn(tx);if(rollback)throw Error("synthetic-enqueue-rollback");return result;
 })};
 const opts={db:facade,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const lease=createAccountCleanupLease(opts),api=createAccountDiscoveryCheckpoint(opts);
 const page=(expectedRevision,pageToken,nextPageToken,ids)=>({expectedRevision,pageToken,nextPageToken,targets:ids.map(sessionId=>({uid,sessionId}))});
 try{
  await flag.set({enabled:true});await marker.set({schemaVersion:1,uid,revokedAtMs:1000});
  const originalJob={schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000};
  await job.set(originalJob);await foreign.set({synthetic:true});
  const first=await lease.acquire(uid);
  assert.equal((await api.enqueueNext(first)).status,"waiting-page");
  await api.advance(first,page(0,null,"next1",["s1","s2"]));
  rollback=true;
  await assert.rejects(api.enqueueNext(first),/synthetic-enqueue-rollback/);
  rollback=false;
  assert.equal((await frontier.get()).exists,false);
  for(const target of targets)assert.equal((await target.get()).exists,false);
  const results=await Promise.all([api.enqueueNext(first),createAccountDiscoveryCheckpoint(opts).enqueueNext(first)]);
  assert.deepEqual(results.map(r=>r.status).sort(),["page-enqueued","waiting-page"]);
  assert.equal((await frontier.get()).data().unique,2);
  const original=(await targets[0].get()).data(),originalTime=(await targets[0].get()).updateTime;
  await api.advance(first,page(1,"next1","next2",[]));
  await api.advance(first,page(2,"next2",null,["s1","s3"]));
  now=11000;
  const next=await lease.acquire(uid),resumed=createAccountDiscoveryCheckpoint(opts);
  await assert.rejects(api.enqueueNext(first),/cleanup-lease-lost/);
  assert.deepEqual(await resumed.enqueueNext(next),{status:"page-enqueued",revision:2,unique:2});
  const saved=(await frontier.get()).data();
  rollback=true;
  await assert.rejects(resumed.enqueueNext(next),/synthetic-enqueue-rollback/);
  rollback=false;
  assert.deepEqual((await frontier.get()).data(),saved);assert.equal((await targets[2].get()).exists,false);
  await flag.set({enabled:false});
  await assert.rejects(resumed.enqueueNext(next),/cleanup-unavailable/);
  await flag.set({enabled:true});
  assert.deepEqual(await resumed.enqueueNext(next),{status:"page-enqueued",revision:3,unique:3});
  assert.deepEqual(await resumed.enqueueNext(next),{status:"stream-enqueued",revision:3,unique:3});
  assert.equal((await frontier.get()).data().seen,4);
  for(let i=0;i<targets.length;i++)assert.deepEqual((await targets[i].get()).data(),{schemaVersion:1,uid,stream:"legacy-sessions",sessionId:"s"+(i+1)});
  assert.deepEqual((await targets[0].get()).data(),original);
  assert.ok((await targets[0].get()).updateTime.isEqual(originalTime));
  assert.deepEqual((await foreign.get()).data(),{synthetic:true});
  assert.deepEqual((await job.get()).data(),originalJob);
  console.log("AD5_4C2_REAL_SDK_ENQUEUE_PASS");
 }finally{try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(app);}}
});
