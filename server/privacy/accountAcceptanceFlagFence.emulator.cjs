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

const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");

const {
 createAccountAcceptanceWorker
}=require("./accountAcceptanceWorker.cjs");

const {
 createAccountAcceptanceScheduler,
 SWEEP_PATH,
 FLAG:SCHEDULER
}=require("./accountAcceptanceScheduler.cjs");

const {
 FLAG:ACCEPTANCE
}=require("./accountAcceptanceCleanup.cjs");

const {
 ROOT:LEASES,
 FLAG:CLEANUP
}=require("./accountCleanupLease.cjs");

const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:PROGRESS}=require("./accountDiscoveryCheckpoint.cjs");

function unchanged(before,after){

 assert.equal(before.length,after.length);

 for(let i=0;i<before.length;i++){

  const a=before[i],b=after[i];

  assert.equal(a.ref.path,b.ref.path);
  assert.equal(a.exists,b.exists);

  if(a.exists){

   assert.deepEqual(a.data(),b.data());

   assert.ok(
    a.updateTime.isEqual(b.updateTime)
   );
  }
 }
}

test(
 "AD5.12d.2 real SDK acceptance flag fences discovery and enqueue",
 {timeout:240000},
 async t=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad512d2-"+randomUUID()
 );

 const db=getFirestore(app);

 try{

 assert.equal(db.projectId,PROJECT);

 const uid="fence-"+randomUUID();
 const other="foreign-"+randomUUID();

 const root=
  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/";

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

 const acceptance=parents[0]
  .collection("acceptances").doc("a1");

 const nested=acceptance
  .collection("historical").doc("leaf");

 const foreign=db.doc(
  root+other+"/sessions/s1/acceptances/a1"
 );

 const sourceRefs=[
  ...turns,acceptance,nested,foreign
 ];

 const fixture={
  synthetic:true,
  payload:"fixture-only"
 };

 const progress=db.doc(PROGRESS+"/"+uid);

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
 ].map(id=>
  progress.collection("control").doc(id)
 );

 const frontier=controls[0];

 const metaRefs=[
  progress,...pages,...targets,
  ...receipts,...controls
 ];

 const marker=db.doc(MARKERS+"/"+uid);
 const job=db.doc(JOBS+"/"+uid);
 const lease=db.doc(LEASES+"/"+uid);
 const sweep=db.doc(SWEEP_PATH);

 const flag=db.doc(ACCEPTANCE);
 const cleanupFlag=db.doc(CLEANUP);
 const schedulerFlag=db.doc(SCHEDULER);

 const markerData={
  schemaVersion:1,uid,revokedAtMs:1000
 };

 const jobData={
  schemaVersion:1,uid,
  createdAtMs:1000,
  status:"drained",
  drainedAtMs:2000
 };

 assert.equal(
  (await db.collection(JOBS).limit(1).get()).empty,
  true
 );

 for(const ref of [
  ...sourceRefs,...parents,...metaRefs,
  marker,job,lease,sweep,
  flag,cleanupFlag,schedulerFlag
 ]){
  assert.equal((await ref.get()).exists,false);
 }

 const seed=db.batch();

 for(const ref of sourceRefs)
  seed.create(ref,fixture);

 seed.create(marker,markerData);
 seed.create(job,jobData);
 seed.create(flag,{enabled:true});
 seed.create(cleanupFlag,{enabled:true});
 seed.create(schedulerFlag,{enabled:true});

 await seed.commit();

 const sourceBefore=await db.getAll(...sourceRefs);

 let now=10000;
 let interruptFetch=null;
 let interruptTransaction=null;
 let interrupted=0;

 const tokens=[];
 const realFetch=globalThis.fetch.bind(globalThis);

 t.mock.method(globalThis,"fetch",async(raw,options)=>{

  const url=new URL(raw);

  assert.equal(
   url.origin,"http://127.0.0.1:19381"
  );

  assert.ok(
   url.pathname.endsWith(
    "/"+root+uid+"/sessions"
   )
  );

  assert.equal(
   url.searchParams.get("pageSize"),"25"
  );

  assert.equal(
   url.searchParams.get("showMissing"),"true"
  );

  assert.equal(
   url.searchParams.get("mask.fieldPaths"),"__name__"
  );

  tokens.push(url.searchParams.get("pageToken"));

  const response=await realFetch(raw,options);

  assert.equal(response.ok,true);

  // Change the flag after actual REST acquisition,
  // before the worker starts its advance transaction.
  if(interruptFetch){

   const action=interruptFetch;
   interruptFetch=null;

   await action();
   interrupted++;
  }

  return response;
 });

 const wrappedDB={
  projectId:PROJECT,
  doc:db.doc.bind(db),
  collection:db.collection.bind(db),

  async runTransaction(fn){

   const result=await db.runTransaction(fn);

   // Change the flag between completed transactions.
   if(interruptTransaction&&
      interruptTransaction.match(result)){

    const action=interruptTransaction.action;

    interruptTransaction=null;

    await action();
    interrupted++;
   }

   return result;
  }
 };

 const opts={
  db:wrappedDB,
  projectId:PROJECT,
  locallyEnabled:true,
  demoDiscovery:true,
  clock:()=>now,
  leaseMs:1000
 };

 const worker=()=>
  createAccountAcceptanceWorker(opts);

 const metadata=()=>db.getAll(...metaRefs);

 async function poll(key){

  const result=await worker().runPage();

  assert.equal(result.status,"scanned");
  assert.equal(result.scanned,1);
  assert.equal(result.deleted,0);
  assert.equal(result.health[key],1);

  assert.equal(
   Object.values(result.health)
    .reduce((a,b)=>a+b,0),
   1
  );

  assert.ok(
   !JSON.stringify(result).includes(uid)
  );

  assert.ok(
   !JSON.stringify(result).includes("fixture-only")
  );

  return result;
 }

 // 1. Disable acceptance after initial REST response.
 const empty=await metadata();

 interruptFetch=()=>flag.set({enabled:false});

 await poll("invalidOrStorageFailure");

 assert.equal(interrupted,1);
 assert.deepEqual(tokens,[null]);

 unchanged(empty,await metadata());

 assert.equal((await progress.get()).exists,false);

 assert.equal(
  (await worker().runPage()).status,
  "disabled"
 );

 assert.deepEqual(tokens,[null]);

 console.log(
  "AD5_12D2_INITIAL_FETCH_DISABLED_PASS"
 );

 // 2. Re-enable and resume first page.
 await flag.set({enabled:true});
 now+=1000;

 await poll("discoveryAdvanced");

 const first=(await progress.get()).data();

 assert.equal(first.revision,1);
 assert.equal(first.scanned,25);
 assert.equal(first.status,"pending");
 assert.ok(first.pageToken);

 assert.equal(
  (await pages[0].get()).data().sessionIds.length,
  25
 );

 console.log(
  "AD5_12D2_FIRST_PAGE_RESUME_PASS"
 );

 // 3. Remove flag after real continuation response.
 const firstPageMetadata=await metadata();

 now+=1000;
 interruptFetch=()=>flag.delete();

 await poll("invalidOrStorageFailure");

 assert.equal(interrupted,2);

 assert.deepEqual(
  tokens,[null,null,first.pageToken]
 );

 unchanged(
  firstPageMetadata,
  await metadata()
 );

 assert.equal(
  (await pages[1].get()).exists,
  false
 );

 console.log(
  "AD5_12D2_CONTINUATION_FLAG_MISSING_PASS"
 );

 // 4. Disable immediately after lease acquisition.
 await flag.set({enabled:true});
 now+=1000;

 interruptTransaction={
  match:value=>
   value?.uid===uid&&
   typeof value.id==="string",

  action:()=>flag.set({enabled:false})
 };

 await poll("invalidOrStorageFailure");

 assert.equal(interrupted,3);
 assert.equal(tokens.length,3);

 unchanged(
  firstPageMetadata,
  await metadata()
 );

 console.log(
  "AD5_12D2_POST_LEASE_FETCH_DENIED_PASS"
 );

 // 5. Resume exact persisted continuation token.
 await flag.set({enabled:true});
 now+=1000;

 await poll("discoveryAdvanced");

 assert.deepEqual(tokens,[
  null,null,first.pageToken,first.pageToken
 ]);

 assert.deepEqual(
  (await progress.get()).data(),
  {
   schemaVersion:2,
   uid,
   stream:"legacy-sessions",
   revision:2,
   pageToken:null,
   scanned:27,
   status:"exhausted"
  }
 );

 const discovered=[
  ...(await pages[0].get()).data().sessionIds,
  ...(await pages[1].get()).data().sessionIds
 ];

 assert.equal(new Set(discovered).size,27);
 assert.deepEqual([...discovered].sort(),ids);

 assert.equal((await frontier.get()).exists,false);

 console.log(
  "AD5_12D2_EXACT_CURSOR_RESUME_PASS"
 );

 // 6. Malformed acceptance flag between load and enqueue.
 const exhausted=await metadata();

 now+=1000;

 interruptTransaction={
  match:value=>
   value?.stream==="legacy-sessions"&&
   value.status==="exhausted",

  action:()=>flag.set({enabled:"true"})
 };

 await poll("invalidOrStorageFailure");

 assert.equal(interrupted,4);
 assert.equal(tokens.length,4);

 unchanged(exhausted,await metadata());

 assert.equal((await frontier.get()).exists,false);

 console.log(
  "AD5_12D2_FIRST_ENQUEUE_DENIED_PASS"
 );

 // 7. Resume and materialize first 25 targets.
 await flag.set({enabled:true});
 now+=1000;

 await poll("enqueued");

 assert.equal(
  (await frontier.get()).data().unique,
  25
 );

 assert.equal(
  (await frontier.get()).data().revision,
  1
 );

 const partial=await metadata();

 // 8. Disable before second enqueue.
 now+=1000;

 interruptTransaction={
  match:value=>
   value?.stream==="legacy-sessions"&&
   value.status==="exhausted",

  action:()=>flag.set({enabled:false})
 };

 await poll("invalidOrStorageFailure");

 assert.equal(interrupted,5);

 unchanged(partial,await metadata());

 console.log(
  "AD5_12D2_PARTIAL_ENQUEUE_PRESERVED_PASS"
 );

 // 9. Re-enable and resume final two targets.
 await flag.set({enabled:true});
 now+=1000;

 await poll("enqueued");

 assert.deepEqual(
  (await frontier.get()).data(),
  {
   schemaVersion:1,
   uid,
   stream:"legacy-sessions",
   revision:2,
   seen:27,
   unique:27
  }
 );

 for(let i=0;i<targets.length;i++){

  assert.deepEqual(
   (await targets[i].get()).data(),
   {
    schemaVersion:1,
    uid,
    stream:"legacy-sessions",
    sessionId:ids[i]
   }
  );
 }

 for(const ref of [
  ...receipts,
  ...controls.slice(1)
 ]){
  assert.equal((await ref.get()).exists,false);
 }

 console.log(
  "AD5_12D2_EXACT_ENQUEUE_RESUME_PASS"
 );

 // 10. Independent scheduler flag handling.
 await flag.set({enabled:false});

 const settled=await metadata();
 const sweepBefore=await sweep.get();

 const scheduler=createAccountAcceptanceScheduler({
  ...opts,
  sweepLeaseMs:1000
 });

 assert.deepEqual(
  await scheduler.runOnce(),
  {status:"disabled"}
 );

 unchanged(settled,await metadata());

 unchanged(
  [sweepBefore],
  [await sweep.get()]
 );

 console.log(
  "AD5_12D2_SCHEDULER_DISABLED_PASS"
 );

 // Final source preservation.
 unchanged(
  sourceBefore,
  await db.getAll(...sourceRefs)
 );

 for(const parent of parents)
  assert.equal((await parent.get()).exists,false);

 assert.deepEqual(
  (await marker.get()).data(),markerData
 );

 assert.deepEqual(
  (await job.get()).data(),jobData
 );

 assert.equal(tokens.length,4);

 console.log(
  "AD5_12D2_SOURCE_PRESERVATION_PASS"
 );

 console.log("AD5_12D2_DISCOVERED=27");
 console.log("AD5_12D2_ENQUEUED=27");
 console.log("AD5_12D2_BLOCKED_TRANSITIONS=5");
 console.log("AD5_12D2_REST_REQUESTS=4");
 console.log(
  "AD5_12D2_PRESERVED_FIXTURES="+sourceRefs.length
 );

 // Exact synthetic cleanup for the subsequent
 // existing scheduler integration regression.
 const cleanup=db.batch();

 for(const ref of [
  ...sourceRefs,...metaRefs,
  marker,job,lease,sweep,
  flag,cleanupFlag,schedulerFlag
 ])cleanup.delete(ref);

 await cleanup.commit();

 }finally{

  await db.terminate();
  await deleteApp(app);
 }
});
