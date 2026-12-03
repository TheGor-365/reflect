"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");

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
 createOwnerTreeTraversal,
 ROOT:TRAVERSAL
}=require("./ownerTreeTraversal.cjs");

const {
 createOwnerTreeReviewPlan,
 ROOT:PLANS,
 MAX_PLAN_BYTES
}=require("./ownerTreeReviewPlan.cjs");

const {
 createAccountCleanupLease,
 FLAG:CLEANUP
}=require("./accountCleanupLease.cjs");

const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");

const {
 SWEEP_PATH,
 FLAG:SCHEDULER
}=require("./accountAcceptanceSweepFence.cjs");

function hash(value){
 return createHash("sha256").update(
  JSON.stringify(value,(_,item)=>
   item&&typeof item==="object"&&!Array.isArray(item)
    ?Object.fromEntries(
      Object.keys(item).sort().map(k=>[k,item[k]])
     )
    :item
  )
 ).digest("hex");
}

function version(snap){
 return snap.exists?{
  seconds:snap.updateTime.seconds,
  nanoseconds:snap.updateTime.nanoseconds
 }:null;
}

function unchanged(a,b){
 assert.equal(a.length,b.length);
 for(let i=0;i<a.length;i++){
  assert.equal(a[i].ref.path,b[i].ref.path);
  assert.equal(a[i].exists,b[i].exists);
  if(a[i].exists){
   assert.deepEqual(a[i].data(),b[i].data());
   assert.ok(a[i].updateTime.isEqual(b[i].updateTime));
  }
 }
}

test("AD5.15c.3b real SDK immutable review plan",
 {timeout:240000},async()=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "review-"+randomUUID()
 );

 const db=getFirestore(app);

 try{

 assert.equal(db.projectId,PROJECT);

 const uid="review-"+randomUUID();
 const other="foreign-"+randomUUID();

 const roots={
  owner:"artifacts/reflect-8fdc8/users/"+uid,
  attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid,
  grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants/"+uid
 };

 const ref=(root,path)=>db.doc(
  [roots[root],...path].join("/")
 );

 const key=(root,path)=>JSON.stringify([root,path]);

 const fixture={synthetic:true,payload:"fixture-only"};

 // Independent expected document inventory.
 const entries=[
  ["owner",[],"root-review",true],
  ["attempts",[],"root-review",false],
  ["grants",[],"root-review",true],
  ["owner",["goals","g1"],"delete-candidate",true],
  ["owner",["profiles","userProfile"],"delete-candidate",true],
  ["owner",["memoryControl","erasure"],"coordinate",true],
  ["attempts",["sessions","s1"],"coordinate",false],
  ["attempts",["sessions","s1","turns","t1"],"policy-review",true],
  ["attempts",["sessions","s1","acceptances","a1"],"delete-candidate",true],
  ["grants",["grants","grant1"],"delete-candidate",true],
  ["grants",["grants","grant1","historical","missing"],"unknown-blocked",false],
  ["grants",["grants","grant1","historical","missing","archive","leaf"],"unknown-blocked",true]
 ];

 for(let i=0;i<27;i++){
  const sid="session-"+String(i).padStart(2,"0");
  entries.push(
   ["owner",["sessions",sid],"delete-candidate",false],
   ["owner",["sessions",sid,"turns","t1"],"unknown-blocked",true]
  );
 }

 assert.equal(entries.length,66);

 const foreign=[
  db.doc("artifacts/reflect-8fdc8/users/"+other+"/goals/g1"),
  db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+other+"/sessions/s1/turns/t1"),
  db.doc("_reflectAiPrivate/reflect-8fdc8/globalDays/"+randomUUID())
 ];

 const sourceRefs=[
  ...entries.map(([r,p])=>ref(r,p)),
  ...foreign
 ];

 const live=[
  ...entries.filter(e=>e[3]).map(([r,p])=>ref(r,p)),
  ...foreign
 ];

 assert.equal(live.length,39);

 const state=db.doc(TRAVERSAL+"/"+uid);
 const planRef=db.doc(PLANS+"/"+uid);
 const marker=db.doc(MARKERS+"/"+uid);
 const job=db.doc(JOBS+"/"+uid);
 const admission=db.doc(ADMISSIONS+"/"+uid);
 const sweep=db.doc(SWEEP_PATH);
 const cleanupFlag=db.doc(CLEANUP);
 const schedulerFlag=db.doc(SCHEDULER);

 const markerData={schemaVersion:1,uid,revokedAtMs:1000};
 const jobData={
  schemaVersion:1,uid,createdAtMs:1000,
  status:"drained",drainedAtMs:2000
 };

 let claim={owner:randomUUID(),fence:1};
 let now=10000;
 let requests=0;

 const sweepData=()=>({
  schemaVersion:1,cursor:null,fence:claim.fence,
  leaseOwner:claim.owner,leaseUntilMs:1000000,
  notBeforeMs:0
 });

 for(const r of [
  ...sourceRefs,state,planRef,marker,job,
  admission,sweep,cleanupFlag,schedulerFlag
 ]){
  assert.equal((await r.get()).exists,false);
 }

 const names=["tasks","pages","identities","tokens"];

 for(const name of names){
  assert.equal(
   (await state.collection(name).limit(1).get()).empty,
   true
  );
 }

 const seed=db.batch();

 for(const r of live)seed.create(r,fixture);

 seed.create(marker,markerData);
 seed.create(job,jobData);
 seed.create(sweep,sweepData());
 seed.create(cleanupFlag,{enabled:true});
 seed.create(schedulerFlag,{enabled:true});

 await seed.commit();

 const sourceBefore=await db.getAll(...sourceRefs);

 const options=()=>({
  db,locallyEnabled:true,clock:()=>now,
  leaseMs:1000,sweepClaim:claim
 });

 const lease=()=>createAccountCleanupLease({
  ...options(),
  db:{
   projectId:"reflect-ai-staging",
   doc:db.doc.bind(db),
   runTransaction:db.runTransaction.bind(db)
  },
  projectId:"reflect-ai-staging"
 });

 const review=(extra={})=>createOwnerTreeReviewPlan({
  ...options(),...extra
 });

 const transport=async(raw,opts)=>{
  const url=new URL(raw);
  assert.equal(url.origin,"http://127.0.0.1:19381");
  assert.ok(Object.values(roots).some(p=>
   url.pathname.endsWith("/"+p+":listCollectionIds")||
   url.pathname.includes("/"+p+"/")
  ));
  assert.ok(!url.pathname.includes(other));
  assert.equal(opts.redirect,"error");
  requests++;
  return fetch(raw,opts);
 };

 const traversal=()=>createOwnerTreeTraversal({
  ...options(),transport
 });

 async function metadata(){
  const refs=[state];
  for(const name of names){
   const rows=await state.collection(name).get();
   for(const row of rows.docs)refs.push(row.ref);
  }
  refs.sort((a,b)=>a.path.localeCompare(b.path));
  assert.ok(refs.length<1000);
  return db.getAll(...refs);
 }

 async function metadataHash(){
  const snap=await state.get();
  const rows={state:{data:snap.data(),version:version(snap)}};

  for(const name of names){
   const result=await state.collection(name).get();
   rows[name]=result.docs.map(s=>({
    id:s.id,data:s.data(),version:version(s)
   })).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  }

  return hash(rows);
 }

 let ticket=await lease().acquire(uid);
 assert.ok(ticket);

 await assert.rejects(
  review().prepare(ticket),
  /owner-tree-audit-not-ready/
 );

 let result=await traversal().runOnce(ticket);
 assert.equal(result.status,"initialized");

 await assert.rejects(
  review().prepare(ticket),
  /owner-tree-audit-not-ready/
 );

 console.log("AD5_15C3B_UNFINISHED_TRAVERSAL_DENIED_PASS");

 let iterations=0;

 while(result.status!=="traversal-exhausted"){
  assert.ok(iterations<200);
  if(iterations>0&&iterations%10===0){
   now+=1000;
   ticket=await lease().acquire(uid);
   assert.ok(ticket);
  }
  const rev=result.revision;
  result=await traversal().runOnce(ticket);
  assert.equal(result.revision,rev+1);
  iterations++;
 }

 assert.equal(result.revision,104);
 assert.equal(result.pending,0);
 assert.equal(requests,104);

 console.log("AD5_15C3B_REAL_TRAVERSAL_PASS");

 const beforeMetadata=await metadata();

 const expected={
  status:"plan-created",documentCount:66,
  present:36,absent:30,deletionAuthorized:false
 };

 const current={...expected,status:"plan-current"};

 await assert.rejects(
  review().verify(ticket),
  /owner-review-plan-not-ready/
 );

 const rollbackDB={
  projectId:PROJECT,
  doc:db.doc.bind(db),
  collection:db.collection.bind(db),
  runTransaction:fn=>db.runTransaction(async tx=>{
   const value=await fn(tx);
   if(value?.status==="plan-created")
    throw Error("real-sdk-plan-rollback");
   return value;
  })
 };

 await assert.rejects(
  review({db:rollbackDB}).prepare(ticket),
  /real-sdk-plan-rollback/
 );

 assert.equal((await planRef.get()).exists,false);
 unchanged(beforeMetadata,await metadata());
 unchanged(sourceBefore,await db.getAll(...sourceRefs));

 console.log("AD5_15C3B_REAL_TRANSACTION_ROLLBACK_PASS");

 const results=await Promise.all([
  review().prepare(ticket),
  review().prepare(ticket)
 ]);

 assert.deepEqual(
  results.map(r=>r.status).sort(),
  ["plan-created","plan-current"]
 );

 for(const r of results)
  assert.deepEqual(r,{...expected,status:r.status});

 console.log("AD5_15C3B_CONCURRENT_CREATE_PASS");

 const saved=await planRef.get();
 const plan=saved.data();

 assert.equal(plan.uid,uid);
 assert.equal(plan.status,"review-only");
 assert.equal(plan.deletionAuthorized,false);
 assert.equal(plan.schemaVersion,1);
 assert.equal(plan.policyVersion,"a4-proposed-v1");
 assert.equal(plan.taskCount,103);
 assert.equal(plan.pageCount,104);
 assert.equal(plan.traversalRevision,104);
 assert.equal(plan.documentCount,66);
 assert.equal(plan.entries.length,66);

 const inventory=new Map(entries.map(
  ([r,p,d,e])=>[key(r,p),{root:r,relativePath:p,disposition:d,exists:e}]
 ));

 for(const entry of plan.entries){
  const k=key(entry.root,entry.relativePath);
  const wanted=inventory.get(k);
  assert.ok(wanted);
  const snap=await ref(entry.root,entry.relativePath).get();
  assert.deepEqual(entry,{...wanted,version:version(snap)});
  assert.equal(snap.exists,wanted.exists);
  inventory.delete(k);
 }

 assert.equal(inventory.size,0);
 assert.equal(plan.metadataFingerprint,await metadataHash());

 const {planFingerprint,...payload}=plan;

 assert.equal(planFingerprint,hash(payload));
 assert.ok(!JSON.stringify(plan).includes("fixture-only"));
 assert.ok(!JSON.stringify(plan).includes(other));

 const bytes=Buffer.byteLength(JSON.stringify(plan));
 assert.ok(bytes<=MAX_PLAN_BYTES);

 console.log("AD5_15C3B_EXACT_INVENTORY_VERSIONS_PASS");
 console.log("AD5_15C3B_CANONICAL_FINGERPRINTS_PASS");
 console.log("AD5_15C3B_PLAN_BYTES="+bytes);

 assert.deepEqual(await review().prepare(ticket),current);
 assert.deepEqual(await review().verify(ticket),current);

 unchanged([saved],[await planRef.get()]);
 unchanged(beforeMetadata,await metadata());
 unchanged(sourceBefore,await db.getAll(...sourceRefs));

 console.log("AD5_15C3B_IDEMPOTENT_PRESERVATION_PASS");

 await cleanupFlag.set({enabled:false});

 await assert.rejects(
  review().verify(ticket),/cleanup-unavailable/
 );

 await cleanupFlag.set({enabled:true});

 await admission.create({
  schemaVersion:1,
  active:[{id:"pending",admittedAtMs:1000}]
 });

 await assert.rejects(
  review().verify(ticket),/provider-drain-pending/
 );

 await admission.delete();

 now+=1000;

 await assert.rejects(
  review().verify(ticket),/cleanup-lease-lost/
 );

 ticket=await lease().acquire(uid);
 assert.ok(ticket);

 const staleSweep=review();
 claim={owner:randomUUID(),fence:claim.fence+1};

 await sweep.set(sweepData());

 await assert.rejects(
  staleSweep.verify(ticket),/stale-acceptance-sweep/
 );

 now+=1000;
 ticket=await lease().acquire(uid);
 assert.ok(ticket);

 assert.deepEqual(await review().verify(ticket),current);
 unchanged([saved],[await planRef.get()]);

 console.log("AD5_15C3B_RUNTIME_FENCES_PASS");

 // Synthetic test-only mutations.
 await planRef.update({deletionAuthorized:true});
 const corrupt=await planRef.get();

 await assert.rejects(
  review().prepare(ticket),
  /owner-review-plan-stale-or-corrupt/
 );

 unchanged([corrupt],[await planRef.get()]);
 await planRef.set(plan);

 assert.deepEqual(await review().verify(ticket),current);

 console.log("AD5_15C3B_ESCALATED_PLAN_DENIED_PASS");

 async function stale(label,mutate){
  const old=await planRef.get();
  await mutate();

  const src=await db.getAll(...sourceRefs);
  const meta=await metadata();

  for(const method of ["prepare","verify"]){
   await assert.rejects(
    review()[method](ticket),
    /owner-review-plan-stale-or-corrupt/
   );
  }

  unchanged([old],[await planRef.get()]);
  unchanged(src,await db.getAll(...sourceRefs));
  unchanged(meta,await metadata());

  console.log(label+"_PASS");
 }

 // Synthetic fixture reset only.
 async function reset(){
  await planRef.delete();
  assert.deepEqual(await review().prepare(ticket),expected);
  assert.deepEqual(await review().verify(ticket),current);
 }

 const goal=ref("owner",["goals","g1"]);

 await stale("AD5_15C3B_SOURCE_VERSION_STALE_DENIED",async()=>{
  await goal.set({...fixture,temporary:true});
  await goal.set(fixture);
 });

 await reset();

 await stale(
  "AD5_15C3B_PRESENT_TO_ABSENT_DENIED",
  ()=>goal.delete()
 );

 await goal.create(fixture);
 await reset();

 const missing=ref("owner",["sessions","session-00"]);

 await stale(
  "AD5_15C3B_ABSENT_TO_PRESENT_DENIED",
  ()=>missing.create(fixture)
 );

 await missing.delete();
 await reset();

 const page=state.collection("pages").doc("00001");
 const originalPage=(await page.get()).data();

 await stale("AD5_15C3B_METADATA_VERSION_STALE_DENIED",async()=>{
  await page.update({temporary:true});
  await page.set(originalPage);
 });

 await reset();

 const lastPlan=await planRef.get();

 await page.delete();

 await assert.rejects(
  review().prepare(ticket),
  /invalid-owner-tree-audit/
 );

 unchanged([lastPlan],[await planRef.get()]);
 await page.create(originalPage);

 console.log("AD5_15C3B_MISSING_METADATA_DENIED_PASS");

 await reset();

 const finalSource=await db.getAll(...sourceRefs);

 for(let i=0;i<sourceBefore.length;i++){
  assert.equal(finalSource[i].exists,sourceBefore[i].exists);
  if(sourceBefore[i].exists)
   assert.deepEqual(finalSource[i].data(),sourceBefore[i].data());
 }

 unchanged(sourceBefore.slice(-3),finalSource.slice(-3));

 assert.deepEqual((await marker.get()).data(),markerData);
 assert.deepEqual((await job.get()).data(),jobData);

 const finalMetadata=await metadata();
 const finalPlan=await planRef.get();

 assert.deepEqual(await review().verify(ticket),current);

 unchanged([finalPlan],[await planRef.get()]);
 unchanged(finalSource,await db.getAll(...sourceRefs));
 unchanged(finalMetadata,await metadata());

 assert.equal(requests,104);

 console.log("AD5_15C3B_FINAL_PRESERVATION_PASS");
 console.log("AD5_15C3B_TASKS=103");
 console.log("AD5_15C3B_PAGES=104");
 console.log("AD5_15C3B_DOCUMENTS=66");
 console.log("AD5_15C3B_PRESENT=36");
 console.log("AD5_15C3B_ABSENT=30");
 console.log("AD5_15C3B_FOREIGN_SHARED_PRESERVED=3");
 console.log("AD5_15C3B_DELETION_AUTHORIZED=false");

 // AD5.20b: explicit version-CAS replacement on the existing real traversal.
 const original=await planRef.get();
 assert.deepEqual(await review().replaceStale(ticket,version(original)),current);
 unchanged([original],[await planRef.get()]);
 await goal.set({...fixture,temporary:true});
 await goal.set(fixture);
 await assert.rejects(review().verify(ticket),/owner-review-plan-stale-or-corrupt/);
 const lifeSource=await db.getAll(...sourceRefs),lifeMeta=await metadata();
 const replaceRollback={...rollbackDB,runTransaction:fn=>db.runTransaction(async tx=>{
  const value=await fn(tx);
  if(value?.status==="plan-replaced")throw Error("real-replacement-rollback");
  return value;
 })};
 await assert.rejects(review({db:replaceRollback}).replaceStale(ticket,version(original)),/real-replacement-rollback/);
 unchanged([original],[await planRef.get()]);
 const replacements=await Promise.allSettled([
  review().replaceStale(ticket,version(original)),
  review().replaceStale(ticket,version(original))
 ]);
 assert.equal(replacements.filter(x=>x.status==="fulfilled").length,1);
 assert.deepEqual(replacements.find(x=>x.status==="fulfilled").value,{...expected,status:"plan-replaced"});
 assert.match(replacements.find(x=>x.status==="rejected").reason.message,/owner-review-plan-version-conflict/);
 const replaced=await planRef.get();
 assert.ok(!original.updateTime.isEqual(replaced.updateTime));
 assert.notEqual(original.data().planFingerprint,replaced.data().planFingerprint);
 assert.deepEqual(await review().verify(ticket),current);
 assert.deepEqual(await review().replaceStale(ticket,version(replaced)),current);
 unchanged([replaced],[await planRef.get()]);
 unchanged(lifeSource,await db.getAll(...sourceRefs));
 unchanged(lifeMeta,await metadata());
 console.log("AD5_20B_REVIEW_REAL_CAS_ROLLBACK_NOOP_PASS");

 await cleanupFlag.set({enabled:false});
 await assert.rejects(review().replaceStale(ticket,version(replaced)),/cleanup-unavailable/);
 await cleanupFlag.set({enabled:true});
 unchanged([replaced],[await planRef.get()]);
 await planRef.update({deletionAuthorized:true});
 const badPlan=await planRef.get();
 await assert.rejects(review().replaceStale(ticket,version(badPlan)),/owner-review-plan-stale-or-corrupt/);
 unchanged([badPlan],[await planRef.get()]);
 // Test-fixture restoration only, not a candidate write.
 await planRef.set(replaced.data());
 assert.deepEqual(await review().verify(ticket),current);
 unchanged(lifeSource,await db.getAll(...sourceRefs));
 unchanged(lifeMeta,await metadata());
 unchanged(sourceBefore.slice(-3),(await db.getAll(...sourceRefs)).slice(-3));
 console.log("AD5_20B_REVIEW_REAL_FENCE_CORRUPTION_PRESERVATION_PASS");

 }finally{
  await db.terminate();
  await deleteApp(app);
 }
});
