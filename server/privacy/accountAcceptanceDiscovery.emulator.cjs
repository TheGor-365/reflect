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
 createAccountAcceptanceScheduler,
 SWEEP_PATH,
 FLAG:SCHEDULER,
 POLL_DELAY_MS
}=require("./accountAcceptanceScheduler.cjs");

const {
 ROOT:LEASES,
 FLAG:CLEANUP
}=require("./accountCleanupLease.cjs");

const {
 FLAG:ACCEPTANCE
}=require("./accountAcceptanceCleanup.cjs");

const {
 ROOT:MARKERS
}=require("./accountRevocationFence.cjs");

const {
 ROOT:JOBS
}=require("./accountDrainCoordinator.cjs");

const {
 ROOT:PROGRESS
}=require("./accountDiscoveryCheckpoint.cjs");

test(
 "AD5.12b real scheduler drives discovery enqueue and bounded cleanup",
 {timeout:180000},
 async t=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad512b-"+randomUUID()
 );

 const db=getFirestore(app);

 assert.equal(db.projectId,PROJECT);

 const uid="ad512b-"+randomUUID();
 const other="foreign-"+randomUUID();

 const base=PROGRESS+"/"+uid;

 const root="_reflectAiPrivate/reflect-8fdc8/attemptOwners/";

 const ids=Array.from(
  {length:27},
  (_,i)=>"session-"+String(i).padStart(2,"0")
 );

 const parents=ids.map(id=>
  db.doc(root+uid+"/sessions/"+id)
 );

 const turns=parents.map(ref=>
  ref.collection("turns").doc("t1")
 );

 const extraTurns=Array.from({length:26},(_,i)=>parents[0].collection("turns").doc("x"+String(i).padStart(2,"0")));
 const unknownTurnChild=turns[0].collection("unknown").doc("child");
 const foreignTurn=db.doc(root+other+"/sessions/foreign/turns/t1");
 const turnCursor=db.doc(base+"/control/turnScrub");
 const events=Array.from(
  {length:27},
  (_,i)=>parents[0].collection("acceptances")
   .doc("a"+String(i).padStart(2,"0"))
 );

 const nested=events[0].collection("nested").doc("x");

 const foreign=db.doc(
  root+other+"/sessions/foreign/acceptances/a"
 );

 const flags=[
  db.doc(SCHEDULER),
  db.doc(CLEANUP),
  db.doc(ACCEPTANCE)
 ];

 const sweep=db.doc(SWEEP_PATH);
 const marker=db.doc(MARKERS+"/"+uid);
 const job=db.doc(JOBS+"/"+uid);
 const lease=db.doc(LEASES+"/"+uid);

 const progress=db.doc(base);

 const pages=[
  progress.collection("pages").doc("00001"),
  progress.collection("pages").doc("00002")
 ];

 const targets=ids.map(id=>
  progress.collection("targets").doc(id)
 );

 const receipts=ids.map(id=>
  progress.collection("acceptanceReceipts").doc(id)
 );

 const controls=[
  "enqueue",
  "acceptanceRetry",
  "acceptanceCadence",
  "acceptancePass",
  "acceptanceCycle"
 ].map(id=>progress.collection("control").doc(id));

 const [frontier,retry,cadence,pass,cycle]=controls;

 const fixture={synthetic:true,payload:"fixture-only"};

 const markerData={
  schemaVersion:1,
  uid,
  revokedAtMs:1000
 };

 const jobData={
  schemaVersion:1,
  uid,
  status:"drained",
  createdAtMs:1000,
  drainedAtMs:2000
 };

 let now=10000;
 let seeded=false;
 let hold=false;
 let oldRun=null;
 let calls=0;

 let signal,release;

 const entered=new Promise(r=>{signal=r;});
 const resume=new Promise(r=>{release=r;});

 const realFetch=globalThis.fetch.bind(globalThis);

 const tokens=[];

 t.mock.method(globalThis,"fetch",async(url,options)=>{
  const parsed=new URL(url);

  assert.equal(parsed.hostname,"127.0.0.1");
  assert.equal(parsed.port,"19381");
  assert.equal(parsed.searchParams.get("pageSize"),"25");
  assert.equal(parsed.searchParams.get("showMissing"),"true");

  calls++;
  tokens.push(parsed.searchParams.get("pageToken"));

  const response=await realFetch(url,options);

  if(hold){
   hold=false;
   signal();
   await resume;
  }

  return response;
 });

 const opts={
  db,
  projectId:PROJECT,
  locallyEnabled:true,
  demoDiscovery:true,
  demoTurnScrub:true,
  clock:()=>now,
  leaseMs:30000,
  sweepLeaseMs:1000
 };

 const make=()=>createAccountAcceptanceScheduler(opts);

 async function poll(key,deleted=0){
  const result=await make().runOnce();

  assert.equal(result.status,"processed");
  assert.equal(result.scanned,1);
  assert.equal(result.deleted,deleted);
  assert.equal(result.health[key],1);

  assert.equal(
   Object.values(result.health).reduce((a,b)=>a+b,0),
   1
  );

  assert.equal(Object.hasOwn(result,"nextCursor"),false);

  assert.ok(!JSON.stringify(result).includes(uid));
  assert.ok(!JSON.stringify(result).includes("fixture-only"));

  return result;
 }

 async function nextPoll(key,deleted=0){
  now+=POLL_DELAY_MS;
  return poll(key,deleted);
 }

 try{
  // Refuse any existing queue or shared scheduler state.
  assert.equal((await db.collection(JOBS).limit(1).get()).empty,true);
  assert.equal((await sweep.get()).exists,false);

  for(const flag of flags)
   assert.equal((await flag.get()).exists,false);

  const seed=db.batch();

  for(const flag of flags)
   seed.create(flag,{enabled:true});

  seed.create(marker,markerData);
  seed.create(job,jobData);

  const privateTurn={...fixture,billedPossible:true,provenance:{source:"synthetic"},executionIdentity:{method:"support"},executionDispatchDigest:"a".repeat(64)};
  for(const ref of [...turns,...extraTurns,foreignTurn])seed.create(ref,privateTurn);
  for(const ref of [...events,nested,foreign,unknownTurnChild])seed.create(ref,fixture);

  await seed.commit();

  seeded=true;

  for(const parent of parents)
   assert.equal((await parent.get()).exists,false);

  // First discovery page.
  await poll("discoveryAdvanced");

  const saved=await progress.get();

  assert.equal(saved.data().revision,1);
  assert.equal(saved.data().scanned,25);
  assert.equal(saved.data().status,"pending");
  assert.equal(calls,1);

  assert.equal((await pages[0].get()).data().sessionIds.length,25);
  assert.equal((await pages[1].get()).exists,false);

  assert.equal((await frontier.get()).exists,false);
  assert.equal((await retry.get()).exists,false);

  console.log("AD5_12B_REAL_DISCOVERY_FIRST_PAGE_PASS");

  assert.deepEqual(await make().runOnce(),{
   status:"cadence-wait",
   notBeforeMs:now+POLL_DELAY_MS
  });

  // Pause second page after a real REST response.
  now+=POLL_DELAY_MS;
  hold=true;

  oldRun=make().runOnce();

  await Promise.race([
   entered,
   oldRun.then(()=>{throw Error("REST barrier not reached");})
  ]);

  const oldLease=await lease.get();
  const oldSweep=await sweep.get();

  assert.deepEqual(await make().runOnce(),{
   status:"busy"
  });

  // Expire the sweep, but keep the account lease valid.
  now+=1000;

  assert.ok(oldLease.data().expiresAtMs>now);

  await poll("busy");

  const replacement=await sweep.get();

  assert.equal(
   replacement.data().fence,
   oldSweep.data().fence+1
  );

  release();

  assert.deepEqual(await oldRun,{status:"stale"});
  oldRun=null;

  assert.ok(
   (await progress.get()).updateTime.isEqual(saved.updateTime)
  );

  assert.ok(
   (await sweep.get()).updateTime.isEqual(replacement.updateTime)
  );

  assert.equal((await pages[1].get()).exists,false);

  console.log("AD5_12B_REAL_STALE_SWEEP_FENCED");

  // Resume persisted cursor under a new sweep.
  await nextPoll("discoveryAdvanced");

  const done=(await progress.get()).data();

  assert.equal(done.revision,2);
  assert.equal(done.scanned,27);
  assert.equal(done.status,"exhausted");
  assert.equal(done.pageToken,null);

  assert.deepEqual(tokens,[
   null,saved.data().pageToken,saved.data().pageToken
  ]);

  const discovered=[
   ...(await pages[0].get()).data().sessionIds,
   ...(await pages[1].get()).data().sessionIds
  ];

  assert.equal(new Set(discovered).size,27);
  assert.deepEqual([...discovered].sort(),ids);

  assert.equal((await frontier.get()).exists,false);
  assert.equal((await retry.get()).exists,false);

  for(const ref of events)
   assert.equal((await ref.get()).exists,true);

  console.log("AD5_12B_REAL_DISCOVERY_27_OF_27_PASS");

  // Enqueue is a separate bounded phase.
  await nextPoll("enqueued");

  assert.equal((await frontier.get()).data().unique,25);
  assert.equal((await retry.get()).exists,false);

  await nextPoll("enqueued");

  assert.equal((await frontier.get()).data().unique,27);
  assert.equal((await frontier.get()).data().revision,2);
  assert.equal((await retry.get()).exists,false);

  for(const ref of targets)
   assert.equal((await ref.get()).exists,true);

  assert.equal(calls,3);

  console.log("AD5_12B_REAL_ENQUEUE_27_OF_27_PASS");

  // Only direct acceptance documents in the synthetic scope.
  await nextPoll("batchDeleted",25);

  assert.equal(
   (await parents[0].collection("acceptances").get()).size,
   2
  );

  await nextPoll("batchDeleted",2);

  assert.equal(
   (await parents[0].collection("acceptances").get()).empty,
   true
  );

  assert.equal((await receipts[0].get()).data().deleted,27);

  console.log("AD5_12B_REAL_BOUNDED_CLEANUP_PASS");

  // Bounded field-only scrub also reaches turns beneath missing parent.
  await nextPoll("turnPageScrubbed");
  assert.equal((await turnCursor.get()).data().sessionId,ids[0]);
  assert.equal((await pass.get()).exists,false,"partial turn page must not advance the sealed target frontier");
  assert.equal((await turns[0].get()).data().executionIdentity,undefined);
  assert.ok((await extraTurns.at(-1).get()).data().executionIdentity);
  // Observe all targets, then finish one reconciliation pass.
  for(let i=0;i<27;i++){
   await nextPoll("targetObserved");
  }

  await nextPoll("passObserved");

  assert.equal((await cycle.get()).data().passes,1);
  assert.equal((await cadence.get()).data().passes,1);
  assert.equal((await cadence.get()).data().steps,31);

  assert.deepEqual(
   (await retry.get()).data().retry,
   {failures:0,notBeforeMs:0}
  );

  for(const ref of receipts){
   assert.equal(
    (await ref.get()).data().status,
    "direct-collection-empty"
   );
  }

  assert.equal(calls,3);

  console.log("AD5_12B_REAL_RECONCILIATION_PASS");

  // Preserve all unrelated records, including nested descendants.
  for(const ref of [...turns,...extraTurns])
   assert.deepEqual((await ref.get()).data(),{...fixture,billedPossible:true});
  assert.equal((await turnCursor.get()).exists,false);
  assert.deepEqual((await foreignTurn.get()).data(),privateTurn);
  for(const ref of [nested,foreign,unknownTurnChild])
   assert.deepEqual((await ref.get()).data(),fixture);
  for(const parent of parents)assert.equal((await parent.get()).exists,false);
  console.log("A6_ACCOUNT_TURN_SCRUB_DEMO_PASS");

  assert.deepEqual((await marker.get()).data(),markerData);
  assert.deepEqual((await job.get()).data(),jobData);

  console.log("AD5_12B_UNRELATED_DATA_PRESERVED");

  // Kill switch prevents the next scheduler action.
  await flags[0].set({enabled:false});

  const settled=await sweep.get();

  assert.deepEqual(await make().runOnce(),{
   status:"disabled"
  });

  assert.ok(
   (await sweep.get()).updateTime.isEqual(settled.updateTime)
  );

  console.log("AD5_12B_RUNTIME_FLAG_PASS");

 }finally{
  release();

  try{
   if(oldRun)await oldRun.catch(()=>{});

   if(seeded){
    const cleanup=db.batch();

    for(const ref of [
     ...flags,sweep,marker,job,lease,progress,
     ...pages,...targets,...receipts,...controls,
     ...turns,...extraTurns,...events,nested,foreign,unknownTurnChild,foreignTurn,turnCursor
    ])cleanup.delete(ref);

    await cleanup.commit();
   }
  }finally{
   await db.terminate();
   await deleteApp(app);
  }
 }
});
