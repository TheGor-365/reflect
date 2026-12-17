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
 createOwnerTreeTraversal,
 ROOT:TRAVERSAL
}=require("./ownerTreeTraversal.cjs");

const {
 classifyOwnerDocument,
 createOwnerRootPresence,
 DISPOSITIONS
}=require("./ownerTreeDisposition.cjs");

const {
 createAccountCleanupLease,
 ROOT:LEASES,
 FLAG:CLEANUP
}=require("./accountCleanupLease.cjs");

const {
 ROOT:MARKERS
}=require("./accountRevocationFence.cjs");

const {
 ROOT:JOBS
}=require("./accountDrainCoordinator.cjs");

const {
 ROOT:ADMISSIONS
}=require("./providerAdmission.cjs");

const {
 SWEEP_PATH,
 FLAG:SCHEDULER
}=require("./accountAcceptanceSweepFence.cjs");

test(
 "AD5.15b real SDK traversal, disposition and presence inventory remain read-only",
 {timeout:180000},
 async()=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad515b-"+randomUUID()
 );

 const db=getFirestore(app);

 assert.equal(db.projectId,PROJECT);

 const uid="ad515b-"+randomUUID();
 const other="foreign-"+randomUUID();

 const roots={
  owner:"artifacts/reflect-8fdc8/users/"+uid,

  attempts:
   "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid,

  grants:
   "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+uid
 };

 // Independently specified expected inventory.
 // [root, relative document path, disposition, exists]
 const entries=[

  ["owner",[],"root-review",true],
  ["attempts",[],"root-review",false],
  ["attempts",["directoryControl","quota"],"delete-candidate",true],
  ["grants",[],"root-review",true],

  [
   "owner",["sessions","s1"],
   "delete-candidate",true
  ],

  [
   "owner",["goals","g1"],
   "delete-candidate",true
  ],

  [
   "owner",["diaryNotes","d1"],
   "delete-candidate",true
  ],

  [
   "owner",["moods","m1"],
   "delete-candidate",true
  ],

  [
   "owner",["profiles","userProfile"],
   "delete-candidate",true
  ],

  [
   "owner",["aiSettings","preferences"],
   "delete-candidate",true
  ],

  [
   "owner",["memoryTopics","topic1"],
   "delete-candidate",true
  ],

  [
   "owner",["memoryEvents","event1"],
   "delete-candidate",true
  ],

  [
   "owner",["memoryProjections","topic1"],
   "delete-candidate",true
  ],

  [
   "owner",["memoryControl","erasure"],
   "coordinate",true
  ],

  [
   "owner",["profiles","historical"],
   "unknown-blocked",true
  ],

  [
   "owner",["sessions","missing-session"],
   "delete-candidate",false
  ],

  [
   "owner",
   ["sessions","missing-session","turns","t1"],
   "unknown-blocked",true
  ],

  [
   "attempts",["sessions","s1"],
   "coordinate",false
  ],

  [
   "attempts",["sessions","s1","turns","t1"],
   "policy-review",true
  ],

  [
   "attempts",
   ["sessions","s1","acceptances","a1"],
   "delete-candidate",true
  ],

  [
   "attempts",
   [
    "sessions","s1","acceptances","a1",
    "historical","nested1"
   ],
   "unknown-blocked",true
  ],

  [
   "attempts",["sessions","s2"],
   "coordinate",true
  ],

  [
   "grants",["grants","grant1"],
   "delete-candidate",true
  ],

  [
   "grants",["grants","missing-grant"],
   "delete-candidate",false
  ],

  [
   "grants",
   ["grants","missing-grant","archive","record1"],
   "unknown-blocked",true
  ]
 ];

 const key=(root,path)=>
  JSON.stringify([root,path]);

 const inventory=new Map(
  entries.map(([root,path,disposition,exists])=>[
   key(root,path),
   {root,path,disposition,exists}
  ])
 );

 assert.equal(inventory.size,entries.length);

 const fixture={
  synthetic:true,
  privatePayload:"fixture-only"
 };

 const liveRefs=entries
  .filter(row=>row[3])
  .map(([root,path])=>db.doc(
   [roots[root],...path].join("/")
  ));

 const absentRefs=entries
  .filter(row=>!row[3])
  .map(([root,path])=>db.doc(
   [roots[root],...path].join("/")
  ));

 const foreignRefs=[

  db.doc(
   "artifacts/reflect-8fdc8/users/"+other+
   "/sessions/foreign-session"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
   other+"/sessions/foreign-session/turns/t1"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+
   other+"/grants/foreign-grant"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/globalDays/"+
   "synthetic-"+randomUUID()
  )
 ];

 const sourceRefs=[
  ...liveRefs,
  ...foreignRefs
 ];

 const state=db.doc(TRAVERSAL+"/"+uid);

 const marker=db.doc(MARKERS+"/"+uid);
 const job=db.doc(JOBS+"/"+uid);
 const admission=db.doc(ADMISSIONS+"/"+uid);
 const leaseRef=db.doc(LEASES+"/"+uid);
 const sweep=db.doc(SWEEP_PATH);

 const flags=[
  db.doc(CLEANUP),
  db.doc(SCHEDULER)
 ];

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

 let claim={
  owner:randomUUID(),
  fence:1
 };

 function sweepData(){
  return {
   schemaVersion:1,
   cursor:null,
   fence:claim.fence,
   leaseOwner:claim.owner,
   leaseUntilMs:1000000,
   notBeforeMs:0
  };
 }

 let now=10000;
 let seeded=false;
 let requests=0;

 const realFetch=globalThis.fetch.bind(globalThis);

 async function transport(raw,options){

  const url=new URL(raw);

  assert.equal(
   url.origin,
   "http://127.0.0.1:19381"
  );

  assert.ok(
   Object.values(roots).some(path=>
    url.pathname.endsWith("/"+path)||
    url.pathname.endsWith(
     "/"+path+":listCollectionIds"
    )||
    url.pathname.includes("/"+path+"/")
   )
  );

  assert.ok(!url.pathname.includes(other));

  assert.equal(options.redirect,"error");

  if(options.method==="POST"){

   assert.ok(url.pathname.endsWith(
    ":listCollectionIds"
   ));

   assert.equal(
    JSON.parse(options.body).pageSize,
    25
   );

  }else{

   assert.equal(options.method,"GET");

   assert.equal(
    url.searchParams.get("showMissing"),
    "true"
   );

   assert.equal(
    url.searchParams.get("mask.fieldPaths"),
    "__name__"
   );

   assert.equal(
    url.searchParams.get("pageSize"),
    "25"
   );
  }

  requests++;

  return realFetch(raw,options);
 }

 const facade={
  projectId:"reflect-ai-staging",
  doc:db.doc.bind(db),
  runTransaction:db.runTransaction.bind(db)
 };

 function lease(){

  return createAccountCleanupLease({
   db:facade,
   projectId:"reflect-ai-staging",
   locallyEnabled:true,
   clock:()=>now,
   leaseMs:1000,
   sweepClaim:claim
  });
 }

 function options(){

  return {
   db,
   locallyEnabled:true,
   clock:()=>now,
   leaseMs:1000,
   sweepClaim:claim
  };
 }

 const traversal=()=>
  createOwnerTreeTraversal({
   ...options(),transport
  });

 const presence=()=>
  createOwnerRootPresence(options());

 const metadataNames=[
  "tasks","pages","identities","tokens"
 ];

 async function metadataSnapshots(){

  const refs=[state];

  for(const name of metadataNames){

   const rows=await state.collection(name).get();

   for(const row of rows.docs)
    refs.push(row.ref);
  }

  refs.sort(
   (a,b)=>a.path.localeCompare(b.path)
  );

  assert.ok(refs.length<500);

  return db.getAll(...refs);
 }

 function assertUnchanged(before,after){

  assert.equal(after.length,before.length);

  for(let i=0;i<before.length;i++){

   assert.equal(
    after[i].ref.path,
    before[i].ref.path
   );

   assert.equal(after[i].exists,true);

   assert.deepEqual(
    after[i].data(),
    before[i].data()
   );

   assert.ok(
    after[i].updateTime.isEqual(
     before[i].updateTime
    )
   );
  }
 }

 try{

  for(const ref of [
   ...sourceRefs,
   ...absentRefs,
   state,marker,job,admission,
   leaseRef,sweep,...flags
  ]){
   assert.equal((await ref.get()).exists,false);
  }

  for(const name of metadataNames){

   assert.equal(
    (
     await state.collection(name)
      .limit(1).get()
    ).empty,
    true
   );
  }

  const seed=db.batch();

  for(const ref of sourceRefs)
   seed.create(ref,fixture);

  for(const flag of flags)
   seed.create(flag,{enabled:true});

  seed.create(marker,markerData);
  seed.create(job,jobData);
  seed.create(sweep,sweepData());

  await seed.commit();

  seeded=true;

  const before=await db.getAll(...sourceRefs);

  let ticket=await lease().acquire(uid);

  assert.ok(ticket);

  const initialPresence=
   await presence().inspect(ticket);

  assert.deepEqual(initialPresence,{
   status:"root-presence-observed",
   roots:{
    owner:"present",
    attempts:"absent",
    grants:"present"
   }
  });

  assert.ok(
   !JSON.stringify(initialPresence)
    .includes(uid)
  );

  assert.ok(
   !JSON.stringify(initialPresence)
    .includes("fixture-only")
  );

  console.log(
   "AD5_15B_REAL_MIXED_ROOT_PRESENCE_PASS"
  );

  let result=await traversal().runOnce(ticket);

  assert.equal(result.status,"initialized");

  let iterations=0;

  while(
   result.status!=="traversal-exhausted"
  ){

   assert.ok(iterations<100);

   if(
    iterations>0&&
    iterations%10===0
   ){

    now+=1000;

    const next=await lease().acquire(uid);

    assert.ok(next);
    assert.notEqual(next.id,ticket.id);

    ticket=next;
   }

   const previousRequests=requests;
   const previousRevision=result.revision;

   result=await traversal().runOnce(ticket);

   assert.equal(
    requests,previousRequests+1
   );

   assert.equal(
    result.revision,previousRevision+1
   );

   iterations++;
  }

  assert.equal(result.pending,0);

  console.log(
   "AD5_15B_REAL_TRAVERSAL_EXHAUSTED_PASS"
  );

  const traversalState=(await state.get()).data();

  assert.equal(
   traversalState.status,
   "traversal-exhausted"
  );

  const taskRows=await state
   .collection("tasks")
   .get();

  assert.equal(
   taskRows.size,
   traversalState.tail
  );

  assert.equal(
   traversalState.head,
   traversalState.tail
  );

  const metadataBefore=
   await metadataSnapshots();

  const observed=new Map();

  const counters=Object.fromEntries(
   DISPOSITIONS.map(category=>[
    category,
    {present:0,absent:0}
   ])
  );

  let collectionTasks=0;

  for(const snap of taskRows.docs){

   const row=snap.data();

   assert.equal(row.uid,uid);
   assert.ok(Object.hasOwn(roots,row.root));
   assert.ok(Array.isArray(row.relativePath));

   if(row.relativePath.length%2!==0){

    collectionTasks++;
    continue;
   }

   const k=key(row.root,row.relativePath);

   assert.equal(observed.has(k),false);

   const wanted=inventory.get(k);

   assert.ok(wanted,"unexpected document path");

   const category=classifyOwnerDocument({
    root:row.root,
    relativePath:row.relativePath
   });

   assert.equal(
    category,wanted.disposition
   );

   // Existence oracle for this synthetic test only.
   // Production processing needs its own bounded,
   // lease-fenced presence and consistency protocol.
   const ref=db.doc([
    roots[row.root],
    ...row.relativePath
   ].join("/"));

   const source=await ref.get();

   assert.equal(
    source.exists,wanted.exists
   );

   counters[category][
    source.exists?"present":"absent"
   ]++;

   observed.set(k,{
    disposition:category,
    exists:source.exists
   });
  }

  assert.deepEqual(
   [...observed.keys()].sort(),
   [...inventory.keys()].sort()
  );

  const expectedCounters=Object.fromEntries(
   DISPOSITIONS.map(category=>[
    category,
    {present:0,absent:0}
   ])
  );

  for(const [, ,category,exists] of entries){

   expectedCounters[category][
    exists?"present":"absent"
   ]++;
  }

  assert.deepEqual(
   counters,expectedCounters
  );

  assert.deepEqual(
   counters["root-review"],
   {present:2,absent:1}
  );

  assert.deepEqual(
   counters["unknown-blocked"],
   {present:4,absent:0}
  );

  assert.deepEqual(
   counters["delete-candidate"],
   {present:12,absent:2}
  );

  assert.deepEqual(
   counters["coordinate"],
   {present:2,absent:1}
  );

  assert.deepEqual(
   counters["policy-review"],
   {present:1,absent:0}
  );

  console.log(
   "AD5_15B_REAL_EXACT_DISPOSITION_PASS"
  );

  console.log(
   "AD5_15B_MISSING_PARENT_DISTINCTION_PASS"
  );

  console.log(
   "AD5_15B_UNKNOWN_DESCENDANTS_BLOCKED_PASS"
  );

  console.log(
   "AD5_15B_DISPOSITIONS="+
   JSON.stringify(counters)
  );

  console.log(
   "AD5_15B_DOCUMENT_TASKS="+observed.size
  );

  console.log(
   "AD5_15B_COLLECTION_TASKS="+collectionTasks
  );

  console.log(
   "AD5_15B_REST_REQUESTS="+requests
  );

  // Recheck root existence after exhaustive traversal.
  assert.deepEqual(
   await presence().inspect(ticket),
   initialPresence
  );

  assertUnchanged(
   metadataBefore,
   await metadataSnapshots()
  );

  console.log(
   "AD5_15B_METADATA_READ_ONLY_PASS"
  );

  // Runtime cleanup flag must deny inspection.
  await flags[0].set({enabled:false});

  await assert.rejects(
   presence().inspect(ticket),
   /cleanup-unavailable/
  );

  await flags[0].set({enabled:true});

  console.log(
   "AD5_15B_REAL_RUNTIME_FLAG_PASS"
  );

  // Inject a valid unresolved provider admission
  // into the isolated synthetic account.
  await admission.create({
   schemaVersion:1,
   active:[{
    id:"synthetic-pending",
    admittedAtMs:1000
   }]
  });

  await assert.rejects(
   presence().inspect(ticket),
   /provider-drain-pending/
  );

  await admission.delete();

  console.log(
   "AD5_15B_REAL_PROVIDER_DRAIN_PASS"
  );

  // Expired lease must deny result.
  const expired=ticket;

  now+=1000;

  await assert.rejects(
   presence().inspect(expired),
   /cleanup-lease-lost/
  );

  ticket=await lease().acquire(uid);

  assert.ok(ticket);

  assert.deepEqual(
   await presence().inspect(ticket),
   initialPresence
  );

  console.log(
   "AD5_15B_REAL_LEASE_FENCE_PASS"
  );

  // Old sweep claim must not authorize inspection.
  const stalePresence=presence();

  claim={
   owner:randomUUID(),
   fence:claim.fence+1
  };

  await sweep.set(sweepData());

  await assert.rejects(
   stalePresence.inspect(ticket),
   /stale-acceptance-sweep/
  );

  assert.deepEqual(
   await presence().inspect(ticket),
   initialPresence
  );

  console.log(
   "AD5_15B_REAL_SWEEP_FENCE_PASS"
  );

  // No source or traversal metadata mutations.
  const after=await db.getAll(...sourceRefs);

  assertUnchanged(before,after);

  assertUnchanged(
   metadataBefore,
   await metadataSnapshots()
  );

  for(const ref of absentRefs){

   assert.equal(
    (await ref.get()).exists,
    false
   );
  }

  assert.deepEqual(
   (await marker.get()).data(),
   markerData
  );

  assert.deepEqual(
   (await job.get()).data(),
   jobData
  );

  assert.ok(
   !JSON.stringify(
    taskRows.docs.map(s=>s.data())
   ).includes(other)
  );

  assert.ok(
   !JSON.stringify(
    metadataBefore.map(s=>s.data())
   ).includes("fixture-only")
  );

  console.log(
   "AD5_15B_SOURCE_PRESERVATION_PASS"
  );

  console.log(
   "AD5_15B_PRESERVED_FIXTURES="+sourceRefs.length
  );

 }finally{

  try{

   if(seeded){

    // Remove isolated synthetic fixtures only.
    const cleanupRefs=[
     ...sourceRefs,
     state,marker,job,admission,
     leaseRef,sweep,...flags
    ];

    for(const name of metadataNames){

     const rows=await state
      .collection(name)
      .get();

     for(const row of rows.docs)
      cleanupRefs.push(row.ref);
    }

    assert.ok(cleanupRefs.length<1000);

    for(let i=0;i<cleanupRefs.length;i+=200){

     const batch=db.batch();

     for(const ref of cleanupRefs.slice(i,i+200))
      batch.delete(ref);

     await batch.commit();
    }
   }

  }finally{

   await db.terminate();
   await deleteApp(app);
  }
 }
});
