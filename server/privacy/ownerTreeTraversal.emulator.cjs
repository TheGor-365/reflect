"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");

const {
 randomUUID,createHash
}=require("node:crypto");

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
 SWEEP_PATH,
 FLAG:SCHEDULER
}=require("./accountAcceptanceSweepFence.cjs");

const digest=value=>createHash("sha256")
 .update(JSON.stringify(value))
 .digest("hex");

const indexId=value=>
 String(value).padStart(5,"0");

test(
 "AD5.14b real SDK durable FIFO traversal resumes and fences stale execution",
 {timeout:240000},
 async()=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad514b-"+randomUUID()
 );

 const db=getFirestore(app);

 assert.equal(db.projectId,PROJECT);

 const uid="ad514b-"+randomUUID();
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

 // 27 collections under the public owner.
 // 27 missing session parents under sessions.
 const entries=[];

 for(let i=0;i<26;i++){
  entries.push([
   "owner",
   [
    "historical-"+String(i).padStart(2,"0"),
    "record"
   ]
  ]);
 }

 for(let i=0;i<27;i++){
  entries.push([
   "owner",
   [
    "sessions",
    "session-"+String(i).padStart(2,"0"),
    "turns",
    "turn-1"
   ]
  ]);
 }

 entries.push(
  [
   "owner",
   [
    "sessions","session-00",
    "historical","missing",
    "archive","leaf"
   ]
  ],

  [
   "attempts",
   [
    "sessions","s1",
    "turns","t1"
   ]
  ],

  [
   "attempts",
   [
    "sessions","s1",
    "acceptances","a1"
   ]
  ],

  ["grants",["grants","g1"]],

  [
   "grants",
   [
    "grants","g1",
    "historical","missing",
    "archive","leaf"
   ]
  ]
 );

 const ownerRefs=entries.map(
  ([root,path])=>db.doc(
   [roots[root],...path].join("/")
  )
 );

 const foreignRefs=[
  db.doc(
   "artifacts/reflect-8fdc8/users/"+other+
   "/foreignOnly/record"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
   other+"/sessions/foreign-session/turns/t1"
  ),

  db.doc(
   "_reflectAiPrivate/reflect-8fdc8/globalDays/"+
   "synthetic-"+randomUUID()
  )
 ];

 const sourceRefs=[
  ...ownerRefs,
  ...foreignRefs
 ];

 const missingRefs=[
  ...Object.values(roots).map(path=>db.doc(path)),

  ...Array.from(
   {length:27},
   (_,i)=>db.doc(
    roots.owner+
    "/sessions/session-"+
    String(i).padStart(2,"0")
   )
  ),

  db.doc(
   roots.owner+
   "/sessions/session-00/historical/missing"
  ),

  db.doc(
   roots.attempts+"/sessions/s1"
  ),

  db.doc(
   roots.grants+"/grants/g1/historical/missing"
  )
 ];

 // Independently derive every expected task and direct child.
 // No expected inventory is taken from traversal results.
 const expected=new Map();

 const key=(root,path)=>
  JSON.stringify([root,path]);

 function ensure(root,path){

  const k=key(root,path);

  if(!expected.has(k)){
   expected.set(k,{
    root,
    path:[...path],
    children:new Set()
   });
  }

  return expected.get(k);
 }

 for(const root of Object.keys(roots))
  ensure(root,[]);

 for(const [root,path] of entries){

  for(let i=0;i<=path.length;i++){

   const node=ensure(
    root,path.slice(0,i)
   );

   if(i<path.length)
    node.children.add(path[i]);
  }
 }

 assert.equal(
  expected.get(key("owner",[])).children.size,
  27
 );

 assert.equal(
  expected.get(key("owner",["sessions"]))
   .children.size,
  27
 );

 const state=db.doc(TRAVERSAL+"/"+uid);

 const metadataCollections=[
  "tasks","pages","identities","tokens"
 ];

 const marker=db.doc(MARKERS+"/"+uid);
 const job=db.doc(JOBS+"/"+uid);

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
  createdAtMs:1000,
  drainedAtMs:2000,
  status:"drained"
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
 let rollback=false;
 let requests=0;

 let oldRun=null;
 let release=()=>{};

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

 const traversalDB={
  projectId:PROJECT,
  doc:db.doc.bind(db),

  runTransaction:fn=>
   db.runTransaction(async tx=>{

    const result=await fn(tx);

    // Abort a real SDK transaction before commit.
    if(rollback&&
       result?.status==="page-advanced")
     throw Error("real-sdk-injected-rollback");

    return result;
   })
 };

 function make(read=transport){
  return createOwnerTreeTraversal({
   db:traversalDB,
   locallyEnabled:true,
   clock:()=>now,
   leaseMs:1000,
   sweepClaim:claim,
   transport:read
  });
 }

 async function metadata(){

  const result={};

  const snap=await state.get();

  result.state=snap.exists?snap.data():null;

  for(const name of metadataCollections){

   const page=await state.collection(name).get();

   result[name]=Object.fromEntries(
    page.docs.map(doc=>[
     doc.id,doc.data()
    ])
   );
  }

  return result;
 }

 try{

  // Never reuse existing fixture state.
  for(const ref of [
   ...sourceRefs,
   ...missingRefs,
   marker,job,leaseRef,sweep,state,
   ...flags
  ]){
   assert.equal(
    (await ref.get()).exists,false
   );
  }

  for(const name of metadataCollections){
   assert.equal(
    (await state.collection(name).limit(1).get()).empty,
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

  assert.deepEqual(
   await make().runOnce(ticket),
   {
    status:"initialized",
    revision:0,
    pending:3
   }
  );

  assert.equal(requests,0);

  const initial=await metadata();

  assert.equal(
   Object.keys(initial.tasks).length,
   3
  );

  assert.equal(
   Object.keys(initial.identities).length,
   3
  );

  assert.equal(
   Object.keys(initial.pages).length,
   0
  );

  console.log("AD5_14B_REAL_INITIALIZATION_PASS");

  // Failure before any durable page mutation.
  await assert.rejects(
   make(async()=>({ok:false}))
    .runOnce(ticket),
   /owner-tree-page-unavailable/
  );

  assert.deepEqual(await metadata(),initial);

  rollback=true;

  await assert.rejects(
   make().runOnce(ticket),
   /real-sdk-injected-rollback/
  );

  rollback=false;

  assert.deepEqual(await metadata(),initial);

  console.log("AD5_14B_REAL_ROLLBACK_PASS");

  // Fetch succeeds, but the account lease expires
  // before the durable page transaction can commit.
  let second;

  const first=ticket;

  await assert.rejects(
   make(async(raw,options)=>{

    const response=await transport(raw,options);

    now+=1000;

    second=await lease().acquire(uid);

    assert.ok(second);

    return response;

   }).runOnce(first),
   /cleanup-lease-lost/
  );

  assert.notEqual(second.id,first.id);

  assert.deepEqual(await metadata(),initial);

  ticket=second;

  console.log("AD5_14B_REAL_ACCOUNT_TAKEOVER_PASS");

  const firstPage=await make().runOnce(ticket);

  assert.equal(firstPage.revision,1);

  const checkpoint=await metadata();

  assert.equal(checkpoint.state.head,0);
  assert.equal(checkpoint.state.tail,28);

  assert.equal(
   checkpoint.pages["00001"].ids.length,
   25
  );

  assert.equal(
   typeof checkpoint.tasks["00000"].pageToken,
   "string"
  );

  console.log("AD5_14B_REAL_FIRST_PAGE_PASS");

  // Replace the sweep while the fetched continuation
  // is still being processed. Account lease remains valid.
  const previousClaim=claim;

  await assert.rejects(
   make(async(raw,options)=>{

    const response=await transport(raw,options);

    claim={
     owner:randomUUID(),
     fence:previousClaim.fence+1
    };

    await sweep.set(sweepData());

    return response;

   }).runOnce(ticket),
   /stale-acceptance-sweep/
  );

  assert.deepEqual(await metadata(),checkpoint);

  assert.ok(
   (await leaseRef.get()).data().expiresAtMs>now
  );

  now+=1000;

  ticket=await lease().acquire(uid);

  assert.ok(ticket);

  console.log("AD5_14B_REAL_SWEEP_TAKEOVER_PASS");

  // Two acquisitions of the same revision.
  // Allow the second to commit before the first resumes.
  let signal;

  const entered=new Promise(r=>{signal=r;});
  const resume=new Promise(r=>{release=r;});

  oldRun=make(async(raw,options)=>{

   const response=await transport(raw,options);

   signal();

   await resume;

   return response;

  }).runOnce(ticket);

  await Promise.race([
   entered,
   oldRun.then(()=>{
    throw Error("REST barrier not reached");
   })
  ]);

  let result=await make().runOnce(ticket);

  assert.equal(result.revision,2);

  const afterWinner=await metadata();

  release();

  await assert.rejects(
   oldRun,
   /stale-owner-tree-page/
  );

  oldRun=null;

  assert.deepEqual(
   await metadata(),
   afterWinner
  );

  assert.equal(afterWinner.state.head,1);
  assert.equal(afterWinner.state.tail,30);

  console.log("AD5_14B_REAL_CONCURRENT_CAS_PASS");

  // Recreate the driver on every step.
  // Reacquire the account lease periodically.
  let iterations=0;

  while(result.status!=="traversal-exhausted"){

   assert.ok(
    iterations<expected.size+10,
    "fixture traversal must remain bounded"
   );

   if(iterations%10===0){

    now+=1000;

    const replacement=await lease().acquire(uid);

    assert.ok(replacement);
    assert.notEqual(replacement.id,ticket.id);

    ticket=replacement;
   }

   const previousRevision=result.revision;
   const previousRequests=requests;

   result=await make().runOnce(ticket);

   assert.equal(
    result.revision,
    previousRevision+1
   );

   assert.equal(
    requests,
    previousRequests+1
   );

   assert.equal(
    Object.hasOwn(result,"uid"),
    false
   );

   iterations++;
  }

  assert.equal(result.pending,0);

  const done=await metadata();

  const taskRows=Object.values(done.tasks);
  const pageRows=Object.values(done.pages);

  assert.equal(taskRows.length,expected.size);
  assert.equal(done.state.head,expected.size);
  assert.equal(done.state.tail,expected.size);

  assert.equal(
   done.state.status,
   "traversal-exhausted"
  );

  assert.equal(
   pageRows.length,
   done.state.revision
  );

  assert.equal(
   Object.keys(done.identities).length,
   expected.size
  );

  // Every task path exactly matches independent inventory.
  const actualTasks=new Set();

  for(let i=0;i<expected.size;i++){

   const row=done.tasks[indexId(i)];

   assert.ok(row);
   assert.equal(row.uid,uid);
   assert.equal(row.index,i);

   const k=key(
    row.root,row.relativePath
   );

   assert.ok(expected.has(k));
   assert.equal(actualTasks.has(k),false);

   actualTasks.add(k);

   const identity=done.identities[
    digest([row.root,row.relativePath])
   ];

   assert.deepEqual(identity,{
    schemaVersion:1,
    uid,
    index:i,
    root:row.root,
    relativePath:row.relativePath
   });
  }

  assert.deepEqual(
   [...actualTasks].sort(),
   [...expected.keys()].sort()
  );

  // Verify every immutable page, per-task cursor chain
  // and exact set of discovered direct children.
  const pageGroups=new Map();

  let expectedTokens=0;

  for(let rev=1;rev<=done.state.revision;rev++){

   const page=done.pages[indexId(rev)];

   assert.ok(page);
   assert.equal(page.uid,uid);
   assert.equal(page.revision,rev);

   const task=done.tasks[
    indexId(page.taskIndex)
   ];

   assert.ok(task);

   assert.equal(page.root,task.root);

   assert.deepEqual(
    page.relativePath,
    task.relativePath
   );

   assert.equal(
    page.kind,
    task.relativePath.length%2===0
     ?"collections"
     :"documents"
   );

   assert.ok(page.ids.length<=25);

   if(!pageGroups.has(page.taskIndex))
    pageGroups.set(page.taskIndex,[]);

   pageGroups.get(page.taskIndex).push(page);

   if(page.nextPageToken!==null){

    expectedTokens++;

    assert.deepEqual(
     done.tokens[
      digest([
       page.taskIndex,
       page.nextPageToken
      ])
     ],
     {
      schemaVersion:1,
      uid,
      index:page.taskIndex,
      tokenDigest:digest(page.nextPageToken)
     }
    );
   }
  }

  assert.equal(
   Object.keys(done.tokens).length,
   expectedTokens
  );

  assert.equal(
   pageGroups.size,
   expected.size
  );

  for(const task of taskRows){

   const pages=pageGroups.get(task.index);

   assert.ok(pages.length>=1);

   assert.equal(pages[0].pageToken,null);

   assert.equal(
    pages.at(-1).nextPageToken,
    null
   );

   const seen=new Set();

   for(let i=0;i<pages.length;i++){

    if(i>0){

     assert.notEqual(
      pages[i-1].nextPageToken,
      null
     );

     assert.equal(
      pages[i].pageToken,
      pages[i-1].nextPageToken
     );
    }

    for(const id of pages[i].ids){

     assert.equal(seen.has(id),false);

     seen.add(id);
    }
   }

   const wanted=expected.get(
    key(task.root,task.relativePath)
   );

   assert.deepEqual(
    [...seen].sort(),
    [...wanted.children].sort()
   );
  }

  assert.equal(
   pageGroups.get(0).length,
   2
  );

  const sessionsTask=taskRows.find(
   row=>row.root==="owner"&&
    JSON.stringify(row.relativePath)==='["sessions"]'
  );

  assert.ok(sessionsTask);

  assert.equal(
   pageGroups.get(sessionsTask.index).length,
   2
  );

  console.log("AD5_14B_REAL_DURABLE_RESUME_PASS");
  console.log("AD5_14B_EXACT_TREE_INVENTORY_PASS");
  console.log("AD5_14B_TASKS="+taskRows.length);
  console.log("AD5_14B_PAGES="+pageRows.length);
  console.log("AD5_14B_TOKENS="+expectedTokens);

  // Exhausted traversal is idempotent.
  const finalRequests=requests;

  assert.deepEqual(
   await make().runOnce(ticket),
   result
  );

  assert.equal(requests,finalRequests);

  assert.deepEqual(await metadata(),done);

  console.log("AD5_14B_EXHAUSTED_REPLAY_PASS");

  // No source mutations, including write timestamps.
  const after=await db.getAll(...sourceRefs);

  assert.equal(after.length,before.length);

  for(let i=0;i<before.length;i++){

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

  assert.ok(!JSON.stringify(done).includes(other));

  assert.ok(
   !JSON.stringify(done).includes("fixture-only")
  );

  console.log("AD5_14B_SOURCE_PRESERVATION_PASS");

  // Runtime flag must fence even exhausted replay.
  await flags[0].set({enabled:false});

  await assert.rejects(
   make().runOnce(ticket),
   /cleanup-unavailable/
  );

  assert.equal(requests,finalRequests);

  assert.deepEqual(await metadata(),done);

  console.log("AD5_14B_RUNTIME_FLAG_PASS");

  console.log(
   "AD5_14B_PRESERVED_FIXTURES="+sourceRefs.length
  );

  console.log(
   "AD5_14B_REST_REQUESTS="+requests
  );

 }finally{

  release();

  try{

   if(oldRun)
    await oldRun.catch(()=>{});

   if(seeded){

    // Cleanup only the isolated synthetic fixture
    // and its explicitly named metadata collections.
    const cleanupRefs=[
     ...sourceRefs,
     marker,job,leaseRef,sweep,state,
     ...flags
    ];

    for(const name of metadataCollections){

     const docs=await state.collection(name).get();

     for(const doc of docs.docs)
      cleanupRefs.push(doc.ref);
    }

    assert.ok(cleanupRefs.length<1500);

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
