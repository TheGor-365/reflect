"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");

const PROJECT="demo-reflect-r139";

if(
 process.env.GCLOUD_PROJECT!==PROJECT||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||
 process.env.GOOGLE_APPLICATION_CREDENTIALS
)throw Error("unsafe emulator environment");

const {
 initializeApp,deleteApp
}=require("firebase-admin/app");

const {
 getFirestore
}=require("firebase-admin/firestore");

const {
 createAccountCleanupLease,
 ROOT:LEASES,
 FLAG
}=require("./accountCleanupLease.cjs");

const {
 ROOT:MARKERS
}=require("./accountRevocationFence.cjs");

const {
 ROOT:JOBS
}=require("./accountDrainCoordinator.cjs");

const {
 ROOT:PROGRESS
}=require("./accountDiscoveryCheckpoint.cjs");

const {
 createAccountDiscoveryDriver
}=require("./accountDiscoveryDriver.cjs");

test(
 "AD5.11b real SDK discovery resumes after failure and lease takeover",
 {timeout:120000},
 async()=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad511b-"+randomUUID()
 );

 const db=getFirestore(app);

 assert.equal(db.projectId,PROJECT);

 const uid="ad511b-"+randomUUID();
 const other="foreign-"+randomUUID();

 const base="_reflectAiPrivate/reflect-8fdc8/attemptOwners/";

 const root=base+uid+"/sessions/";

 const marker=db.doc(MARKERS+"/"+uid);
 const job=db.doc(JOBS+"/"+uid);
 const leaseRef=db.doc(LEASES+"/"+uid);

 const flag=db.doc(FLAG);

 const progress=db.doc(PROGRESS+"/"+uid);
 const p1=progress.collection("pages").doc("00001");
 const p2=progress.collection("pages").doc("00002");
 const p3=progress.collection("pages").doc("00003");

 const ids=Array.from(
  {length:27},
  (_,i)=>"session-"+String(i).padStart(2,"0")
 );

 const parents=ids.map(id=>db.doc(root+id));

 const children=ids.map(
  id=>db.doc(root+id+"/turns/turn-1")
 );

 const foreign=db.doc(
  base+other+"/sessions/foreign-session/turns/turn-1"
 );

 const fixture={synthetic:true,payload:"fixture-only"};

 let now=10000;
 let seeded=false;
 let calls=0;

 const facade={
  projectId:"reflect-ai-staging",
  doc:db.doc.bind(db),
  runTransaction:db.runTransaction.bind(db)
 };

 const lease=createAccountCleanupLease({
  db:facade,
  projectId:"reflect-ai-staging",
  locallyEnabled:true,
  clock:()=>now,
  leaseMs:1000
 });

 const opts={
  db,
  locallyEnabled:true,
  clock:()=>now,
  leaseMs:1000
 };

 const driver=transport=>
  createAccountDiscoveryDriver({
   ...opts,transport
  });

 const realTransport=async(url,options)=>{
  const parsed=new URL(url);

  assert.equal(parsed.hostname,"127.0.0.1");
  assert.equal(parsed.port,"19381");
  assert.equal(parsed.searchParams.get("pageSize"),"25");
  assert.equal(parsed.searchParams.get("showMissing"),"true");

  calls++;

  return fetch(url,options);
 };

 const markerData={
  schemaVersion:1,
  uid,
  revokedAtMs:1000
 };

 const jobData={
  schemaVersion:1,
  uid,
  createdAtMs:1000,
  status:"drained",
  drainedAtMs:2000
 };

 try{

  // Never reuse existing cleanup state.
  assert.equal((await flag.get()).exists,false);
  assert.equal((await progress.get()).exists,false);

  const seed=db.batch();

  seed.create(flag,{enabled:true});
  seed.create(marker,markerData);
  seed.create(job,jobData);

  for(const ref of children)
   seed.create(ref,fixture);

  seed.create(foreign,fixture);

  await seed.commit();
  seeded=true;

  for(const ref of parents)
   assert.equal((await ref.get()).exists,false);

  const first=await lease.acquire(uid);

  assert.ok(first);

  const a=driver(realTransport);

  assert.deepEqual(await a.runOnce(first),{
   status:"page-advanced",
   revision:1,
   scanned:25
  });

  assert.equal(calls,1);

  const saved=(await progress.get()).data();

  assert.equal(saved.revision,1);
  assert.equal(saved.status,"pending");
  assert.equal(typeof saved.pageToken,"string");
  assert.ok(saved.pageToken.length>0);

  assert.equal((await p1.get()).data().sessionIds.length,25);
  assert.equal((await p2.get()).exists,false);

  console.log("AD5_11B_REAL_FIRST_PAGE_PASS");

  // Storage failure must not modify the checkpoint.
  const failing=driver(async()=>({ok:false}));

  await assert.rejects(
   failing.runOnce(first),
   /legacy-page-unavailable/
  );

  assert.deepEqual((await progress.get()).data(),saved);
  assert.equal((await p2.get()).exists,false);

  console.log("AD5_11B_STORAGE_FAILURE_PASS");

  // A real page is read, but lease changes before commit.
  let second;

  const takeover=driver(async(url,options)=>{
   const response=await realTransport(url,options);

   now=11000;
   second=await lease.acquire(uid);

   return response;
  });

  await assert.rejects(
   takeover.runOnce(first),
   /cleanup-lease-lost/
  );

  assert.ok(second);
  assert.notEqual(second.id,first.id);

  assert.deepEqual((await progress.get()).data(),saved);
  assert.equal((await p2.get()).exists,false);

  console.log("AD5_11B_REAL_TAKEOVER_PASS");

  // Recreated driver resumes the persisted opaque cursor.
  const resumed=driver(async(url,options)=>{
   assert.equal(
    new URL(url).searchParams.get("pageToken"),
    saved.pageToken
   );

   return realTransport(url,options);
  });

  assert.deepEqual(await resumed.runOnce(second),{
   status:"stream-exhausted",
   revision:2,
   scanned:27
  });

  const done=(await progress.get()).data();

  assert.equal(done.status,"exhausted");
  assert.equal(done.pageToken,null);
  assert.equal(done.scanned,27);

  const all=[
   ...(await p1.get()).data().sessionIds,
   ...(await p2.get()).data().sessionIds
  ];

  assert.equal(all.length,27);
  assert.equal(new Set(all).size,27);
  assert.deepEqual([...all].sort(),ids);

  const before=calls;

  assert.deepEqual(await resumed.runOnce(second),{
   status:"stream-exhausted",
   revision:2,
   scanned:27
  });

  assert.equal(calls,before);
  assert.equal((await p3.get()).exists,false);

  console.log("AD5_11B_REAL_RESUME_27_OF_27_PASS");

  // Discovery is not deletion.
  for(const ref of children)
   assert.deepEqual((await ref.get()).data(),fixture);

  for(const ref of parents)
   assert.equal((await ref.get()).exists,false);

  assert.deepEqual((await foreign.get()).data(),fixture);
  assert.deepEqual((await marker.get()).data(),markerData);
  assert.deepEqual((await job.get()).data(),jobData);

  assert.equal(
   (await progress.collection("targets").limit(1).get()).empty,
   true
  );

  console.log("AD5_11B_SOURCE_DATA_PRESERVED");

 }finally{
  try{
   if(seeded){
    // Remove only explicitly created synthetic fixtures.
    const cleanup=db.batch();

    for(const ref of [
     flag,marker,job,leaseRef,
     progress,p1,p2,p3,
     ...children,foreign
    ])cleanup.delete(ref);

    await cleanup.commit();
   }
  }finally{
   await db.terminate();
   await deleteApp(app);
  }
 }
});
