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
 createOwnerTreeAudit,
 AUDIT_LIMIT
}=require("./ownerTreeAudit.cjs");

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
 "AD5.15c.2 real SDK audit verifies multipage traversal and denies corrupt metadata",
 {timeout:240000},
 async()=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad515c2-"+randomUUID()
 );

 const db=getFirestore(app);

 assert.equal(db.projectId,PROJECT);
 assert.equal(AUDIT_LIMIT,200);

 const uid="ad515c2-"+randomUUID();
 const other="foreign-"+randomUUID();

 const roots={
  owner:"artifacts/reflect-8fdc8/users/"+uid,

  attempts:
   "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid,

  grants:
   "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+uid
 };

 const fixture={
  synthetic:true,
  privatePayload:"fixture-only"
 };

 // Independent expected document inventory.
 // [root, relative document path, category, exists]
 const entries=[

  ["owner",[],"root-review",true],
  ["attempts",[],"root-review",false],
  ["grants",[],"root-review",true],

  [
   "owner",["goals","g1"],
   "delete-candidate",true
  ],

  [
   "owner",["profiles","userProfile"],
   "delete-candidate",true
  ],

  [
   "owner",["memoryControl","erasure"],
   "coordinate",true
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
   "grants",["grants","grant1"],
   "delete-candidate",true
  ],

  [
   "grants",
   ["grants","grant1","historical","missing"],
   "unknown-blocked",false
  ],

  [
   "grants",
   [
    "grants","grant1",
    "historical","missing",
    "archive","leaf"
   ],
   "unknown-blocked",true
  ]
 ];

 // 23 historical collections + 4 known collections.
 for(let i=0;i<23;i++){

  entries.push([
   "owner",
   [
    "historical-"+String(i).padStart(2,"0"),
    "record"
   ],
   "unknown-blocked",
   true
  ]);
 }

 // 27 missing session parents with existing descendants.
 for(let i=0;i<27;i++){

  const sid=
   "session-"+String(i).padStart(2,"0");

  entries.push(
   [
    "owner",["sessions",sid],
    "delete-candidate",false
   ],

   [
    "owner",["sessions",sid,"turns","t1"],
    "unknown-blocked",true
   ]
  );
 }

 assert.equal(entries.length,89);

 const liveRefs=entries
  .filter(row=>row[3])
  .map(([root,path])=>db.doc(
   [roots[root],...path].join("/")
  ));

 const missingRefs=entries
  .filter(row=>!row[3])
  .map(([root,path])=>db.doc(
   [roots[root],...path].join("/")
  ));

 assert.equal(liveRefs.length,59);
 assert.equal(missingRefs.length,30);

 const foreignRefs=[

  db.doc(
   "artifacts/reflect-8fdc8/users/"+other+
   "/sessions/foreign-session"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
   other+"/sessions/s1/turns/t1"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/globalDays/"+
   "synthetic-"+randomUUID()
  )
 ];

 const sourceRefs=[
  ...liveRefs,...foreignRefs
 ];

 // Independently derive collection task inventory.
 const collections=new Set();

 for(const [root,path] of entries){

  for(let i=1;i<path.length;i+=2){

   collections.add(JSON.stringify([
    root,path.slice(0,i)
   ]));
  }
 }

 assert.equal(collections.size,60);

 const expected={
  status:"inventory-observed",
  taskCount:149,
  pageCount:151,
  tokenCount:2,
  collectionCount:60,
  documentCount:89,
  present:59,
  absent:30,

  dispositions:{
   "delete-candidate":{
    present:4,absent:27
   },
   coordinate:{
    present:1,absent:1
   },
   "policy-review":{
    present:1,absent:0
   },
   "root-review":{
    present:2,absent:1
   },
   "unknown-blocked":{
    present:51,absent:1
   }
  },

  deletionAuthorized:false
 };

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
    url.searchParams.get("pageSize"),
    "25"
   );

   assert.equal(
    url.searchParams.get("mask.fieldPaths"),
    "__name__"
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

 const audit=()=>
  createOwnerTreeAudit(options());

 const names=[
  "tasks","pages","identities","tokens"
 ];

 async function snapshots(){

  const refs=[state];

  for(const name of names){

   const result=await state
    .collection(name)
    .get();

   for(const row of result.docs)
    refs.push(row.ref);
  }

  assert.ok(refs.length<1000);

  refs.sort(
   (a,b)=>a.path.localeCompare(b.path)
  );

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

 function dataOnly(rows){

  return rows.map(row=>[
   row.ref.path,row.data()
  ]);
 }

 try{

  for(const ref of [
   ...sourceRefs,...missingRefs,
   state,marker,job,admission,
   leaseRef,sweep,...flags
  ]){

   assert.equal((await ref.get()).exists,false);
  }

  for(const name of names){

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

  const sourceBefore=
   await db.getAll(...sourceRefs);

  let ticket=await lease().acquire(uid);

  assert.ok(ticket);

  await assert.rejects(
   audit().inspect(ticket),
   /owner-tree-audit-not-ready/
  );

  let result=await traversal().runOnce(ticket);

  assert.equal(result.status,"initialized");

  await assert.rejects(
   audit().inspect(ticket),
   /owner-tree-audit-not-ready/
  );

  console.log(
   "AD5_15C2_UNFINISHED_TRAVERSAL_DENIED_PASS"
  );

  let iterations=0;

  while(result.status!=="traversal-exhausted"){

   assert.ok(iterations<200);

   if(iterations>0&&iterations%10===0){

    now+=1000;

    const replacement=await lease().acquire(uid);

    assert.ok(replacement);
    assert.notEqual(replacement.id,ticket.id);

    ticket=replacement;
   }

   const beforeRevision=result.revision;
   const beforeRequests=requests;

   result=await traversal().runOnce(ticket);

   assert.equal(
    result.revision,beforeRevision+1
   );

   assert.equal(
    requests,beforeRequests+1
   );

   iterations++;
  }

  assert.equal(result.pending,0);
  assert.equal(result.revision,151);
  assert.equal(requests,151);

  console.log(
   "AD5_15C2_REAL_MULTIPAGE_TRAVERSAL_PASS"
  );

  const metadataBefore=await snapshots();

  const first=await audit().inspect(ticket);

  assert.deepEqual(first,expected);

  assert.ok(!JSON.stringify(first).includes(uid));
  assert.ok(!JSON.stringify(first).includes(other));
  assert.ok(!JSON.stringify(first).includes("fixture-only"));

  assert.equal(requests,151);

  assertUnchanged(
   metadataBefore,await snapshots()
  );

  assertUnchanged(
   sourceBefore,
   await db.getAll(...sourceRefs)
  );

  console.log(
   "AD5_15C2_EXACT_INVENTORY_SUMMARY_PASS"
  );

  console.log(
   "AD5_15C2_READ_ONLY_AUDIT_PASS"
  );

  console.log(
   "AD5_15C2_SUMMARY="+JSON.stringify(first)
  );

  // Intentionally damage only isolated demo metadata.
  // Restore every modified record in finally.
  async function corrupt(
   label,ref,mutation,error
  ){

   const original=await ref.get();

   try{

    await mutation(ref,original);

    const damaged=await ref.get();

    await assert.rejects(
     audit().inspect(ticket),
     error
    );

    const after=await ref.get();

    assert.equal(after.exists,damaged.exists);

    if(damaged.exists){

     assert.deepEqual(
      after.data(),damaged.data()
     );

     assert.ok(
      after.updateTime.isEqual(
       damaged.updateTime
      )
     );
    }

    console.log(label+"_PASS");

   }finally{

    if(original.exists)
     await ref.set(original.data());
    else
     await ref.delete();
   }
  }

  const invalid=/invalid-owner-tree-audit/;

  await corrupt(
   "AD5_15C2_MISSING_PAGE_DENIED",
   state.collection("pages").doc("00001"),
   ref=>ref.delete(),
   invalid
  );

  await corrupt(
   "AD5_15C2_EXTRA_PAGE_DENIED",
   state.collection("pages").doc("99999"),
   ref=>ref.create({synthetic:true}),
   invalid
  );

  await corrupt(
   "AD5_15C2_PAGE_CURSOR_SUBSTITUTION_DENIED",
   state.collection("pages").doc("00002"),
   ref=>ref.update({pageToken:"wrong-token"}),
   invalid
  );

  await corrupt(
   "AD5_15C2_TASK_SUBSTITUTION_DENIED",
   state.collection("tasks").doc("00000"),
   ref=>ref.update({root:"attempts"}),
   invalid
  );

  await corrupt(
   "AD5_15C2_EXTRA_TASK_DENIED",
   state.collection("tasks").doc("99999"),
   ref=>ref.create({synthetic:true}),
   invalid
  );

  const identities=await state
   .collection("identities").limit(1).get();

  assert.equal(identities.size,1);

  await corrupt(
   "AD5_15C2_IDENTITY_SUBSTITUTION_DENIED",
   identities.docs[0].ref,
   ref=>ref.update({index:99999}),
   invalid
  );

  const tokens=await state
   .collection("tokens").get();

  assert.equal(tokens.size,2);

  await corrupt(
   "AD5_15C2_MISSING_TOKEN_DENIED",
   tokens.docs[0].ref,
   ref=>ref.delete(),
   invalid
  );

  await corrupt(
   "AD5_15C2_EXTRA_TOKEN_DENIED",
   state.collection("tokens").doc("unexpected"),
   ref=>ref.create({synthetic:true}),
   invalid
  );

  await corrupt(
   "AD5_15C2_STATE_CAP_DENIED",
   state,
   ref=>ref.update({
    head:AUDIT_LIMIT+1,
    tail:AUDIT_LIMIT+1,
    revision:AUDIT_LIMIT+1
   }),
   /owner-tree-audit-limit/
  );

  // Existing two tokens + 199 extra = 201.
  // Verify actual bounded SDK query rejects overflow.
  const extraRefs=Array.from(
   {length:AUDIT_LIMIT-1},
   (_,i)=>state.collection("tokens").doc(
    "synthetic-overflow-"+String(i).padStart(3,"0")
   )
  );

  const overflow=db.batch();

  for(const ref of extraRefs)
   overflow.create(ref,{synthetic:true});

  await overflow.commit();

  try{

   await assert.rejects(
    audit().inspect(ticket),
    /owner-tree-audit-limit/
   );

   console.log(
    "AD5_15C2_METADATA_QUERY_CAP_DENIED_PASS"
   );

  }finally{

   const restore=db.batch();

   for(const ref of extraRefs)
    restore.delete(ref);

   await restore.commit();
  }

  assert.deepEqual(
   dataOnly(await snapshots()),
   dataOnly(metadataBefore)
  );

  const restoredMetadata=await snapshots();

  assert.deepEqual(
   await audit().inspect(ticket),
   expected
  );

  console.log(
   "AD5_15C2_RESTORED_METADATA_REPLAY_PASS"
  );

  // Runtime flag protection.
  await flags[0].set({enabled:false});

  await assert.rejects(
   audit().inspect(ticket),
   /cleanup-unavailable/
  );

  await flags[0].set({enabled:true});

  console.log(
   "AD5_15C2_RUNTIME_FLAG_PASS"
  );

  // Unresolved provider admission.
  await admission.create({
   schemaVersion:1,
   active:[{
    id:"synthetic-pending",
    admittedAtMs:1000
   }]
  });

  await assert.rejects(
   audit().inspect(ticket),
   /provider-drain-pending/
  );

  await admission.delete();

  console.log(
   "AD5_15C2_PROVIDER_DRAIN_PASS"
  );

  // Expired account lease.
  const expired=ticket;

  now+=1000;

  await assert.rejects(
   audit().inspect(expired),
   /cleanup-lease-lost/
  );

  ticket=await lease().acquire(uid);

  assert.ok(ticket);

  console.log(
   "AD5_15C2_ACCOUNT_LEASE_PASS"
  );

  // Replace sweep claim.
  const staleAudit=audit();

  claim={
   owner:randomUUID(),
   fence:claim.fence+1
  };

  await sweep.set(sweepData());

  await assert.rejects(
   staleAudit.inspect(ticket),
   /stale-acceptance-sweep/
  );

  now+=1000;

  ticket=await lease().acquire(uid);

  assert.ok(ticket);

  assert.deepEqual(
   await audit().inspect(ticket),
   expected
  );

  console.log(
   "AD5_15C2_SWEEP_FENCE_PASS"
  );

  // Audit must not modify source or traversal metadata.
  assertUnchanged(
   restoredMetadata,
   await snapshots()
  );

  assertUnchanged(
   sourceBefore,
   await db.getAll(...sourceRefs)
  );

  for(const ref of missingRefs){

   assert.equal(
    (await ref.get()).exists,false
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

  assert.equal(requests,151);

  console.log(
   "AD5_15C2_FINAL_PRESERVATION_PASS"
  );

  console.log(
   "AD5_15C2_PRESERVED_FIXTURES="+sourceRefs.length
  );

  console.log(
   "AD5_15C2_REST_REQUESTS="+requests
  );

 }finally{

  // Dedicated disposable emulator:
  // no import/export and no production cleanup.
  await db.terminate();
  await deleteApp(app);
 }
});
