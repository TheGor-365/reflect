"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");

const {
 createOwnerTreeTraversal,
 ROOT,
 MAX_PAGES
}=require("./ownerTreeTraversal.cjs");

const {
 createAccountCleanupLease,
 FLAG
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

const PROJECT="demo-reflect-r139";
const uid="fixture-owner";
const base=ROOT+"/"+uid;

const env={
 GCLOUD_PROJECT:PROJECT,
 FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",
 REFLECT_R139_EMULATOR:"1"
};

const response=body=>({
 ok:true,
 json:async()=>body
});

const collections=(ids,token=null)=>response({
 collectionIds:ids,
 ...(token===null?{}:{nextPageToken:token})
});

function fixture(sweepClaim=null){

 let now=10000;
 let rollback=false;
 let tail=Promise.resolve();

 const rows=new Map([
  [FLAG,{enabled:true}],
  [MARKERS+"/"+uid,{
   schemaVersion:1,
   uid,
   revokedAtMs:1000
  }],
  [JOBS+"/"+uid,{
   schemaVersion:1,
   uid,
   createdAtMs:1000,
   status:"drained",
   drainedAtMs:2000
  }]
 ]);

 if(sweepClaim){
  rows.set(SCHEDULER,{enabled:true});

  rows.set(SWEEP_PATH,{
   schemaVersion:1,
   cursor:null,
   fence:sweepClaim.fence,
   leaseOwner:sweepClaim.owner,
   leaseUntilMs:20000,
   notBeforeMs:0
  });
 }

 const db={
  projectId:PROJECT,
  doc:path=>({path}),

  runTransaction(fn){

   const work=tail.then(async()=>{

    const writes=new Map();

    const tx={
     get:async ref=>{
      assert.equal(writes.size,0);

      return {
       exists:rows.has(ref.path),
       data:()=>structuredClone(
        rows.get(ref.path)
       )
      };
     },

     create(ref,value){
      assert.equal(rows.has(ref.path),false);
      assert.equal(writes.has(ref.path),false);

      writes.set(
       ref.path,structuredClone(value)
      );
     },

     set(ref,value){
      writes.set(
       ref.path,structuredClone(value)
      );
     }
    };

    const result=await fn(tx);

    if(rollback&&
       [...writes.keys()].some(
        path=>path.startsWith(base)
       ))
     throw Error("synthetic-traversal-rollback");

    for(const [path,value] of writes)
     rows.set(path,value);

    return result;
   });

   tail=work.catch(()=>{});

   return work;
  }
 };

 const common={
  locallyEnabled:true,
  clock:()=>now,
  leaseMs:1000,
  sweepClaim
 };

 const lease=createAccountCleanupLease({
  ...common,
  db:{...db,projectId:"reflect-ai-staging"},
  projectId:"reflect-ai-staging"
 });

 const make=transport=>
  createOwnerTreeTraversal({
   ...common,db,env:{...env},transport
  });

 return {
  db,rows,lease,make,
  time:value=>{now=value;},
  rollback:value=>{rollback=value;}
 };
}

test("AD5.14a default off, demo guard and atomic root initialization",async()=>{

 assert.equal(createOwnerTreeTraversal(),null);

 const f=fixture();

 assert.throws(
  ()=>createOwnerTreeTraversal({
   locallyEnabled:true,
   db:{...f.db,projectId:"reflect-ai-staging"},
   env
  }),
  /unsafe-owner-tree-traversal/
 );

 let calls=0;

 const api=f.make(async()=>{
  calls++;
  return collections([]);
 });

 const ticket=await f.lease.acquire(uid);

 assert.deepEqual(await api.runOnce(ticket),{
  status:"initialized",
  revision:0,
  pending:3
 });

 assert.equal(calls,0);

 assert.deepEqual(
  [0,1,2].map(index=>
   f.rows.get(
    base+"/tasks/"+String(index).padStart(5,"0")
   ).root
  ),
  ["owner","attempts","grants"]
 );

 assert.equal(
  [...f.rows.keys()].filter(
   path=>path.startsWith(base+"/identities/")
  ).length,
  3
 );
});

test("AD5.14a full FIFO traversal resumes both page phases and nested tasks",async()=>{

 const f=fixture();
 const ticket=await f.lease.acquire(uid);

 const steps=[
  ["owner","","collections",["sessions"],"p1"],
  ["owner","","collections",[],"p2"],
  ["owner","","collections",["goals"],null],
  ["attempts","","collections",["sessions"],null],
  ["grants","","collections",[],null],
  ["owner","sessions","documents",["s1"],null],
  ["owner","goals","documents",[],null],
  ["attempts","sessions","documents",[],null],
  ["owner","sessions/s1","collections",["turns"],null],
  ["owner","sessions/s1/turns","documents",["t1"],null],
  ["owner","sessions/s1/turns/t1","collections",[],null]
 ];

 const prefixes={
  owner:"artifacts/reflect-8fdc8/users/",
  attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners/",
  grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants/"
 };

 let calls=0;

 const transport=async(raw,options)=>{

  const [root,path,kind,ids,token]=steps[calls];

  const full=prefixes[root]+uid+
   (path?"/"+path:"");

  const resource=
   "projects/demo-reflect-r139/"+
   "databases/(default)/documents/"+full;

  const url=new URL(raw);

  assert.equal(
   url.origin,"http://127.0.0.1:19381"
  );

  const expectedToken=
   calls===1?"p1":calls===2?"p2":null;

  calls++;

  if(kind==="collections"){

   assert.equal(options.method,"POST");

   assert.equal(
    url.pathname,
    "/v1/"+resource+":listCollectionIds"
   );

   assert.equal(
    JSON.parse(options.body).pageToken??null,
    expectedToken
   );

   return collections(ids,token);
  }

  assert.equal(options.method,"GET");

  assert.equal(url.pathname,"/v1/"+resource);

  assert.equal(
   url.searchParams.get("showMissing"),"true"
  );

  return response({
   documents:ids.map(id=>({
    name:resource+"/"+id
   }))
  });
 };

 assert.equal(
  (await f.make(transport).runOnce(ticket)).status,
  "initialized"
 );

 const sourcePath=
  "artifacts/reflect-8fdc8/users/fixture-owner/sessions/s1";

 f.rows.set(sourcePath,{synthetic:true});

 for(let i=0;i<steps.length;i++){

  // Recreate driver every step to prove durable resume.
  const result=await f.make(transport)
   .runOnce(ticket);

  assert.equal(result.revision,i+1);
  assert.equal(calls,i+1);

  assert.equal(
   result.status,
   i===steps.length-1
    ?"traversal-exhausted"
    :"page-advanced"
  );

  assert.equal(
   Object.hasOwn(result,"uid"),false
  );
 }

 assert.deepEqual(f.rows.get(base),{
  schemaVersion:1,
  uid,
  revision:11,
  head:9,
  tail:9,
  status:"traversal-exhausted"
 });

 assert.deepEqual(
  f.rows.get(sourcePath),{synthetic:true}
 );

 const saved=structuredClone(f.rows);

 assert.deepEqual(
  await f.make(transport).runOnce(ticket),
  {
   status:"traversal-exhausted",
   revision:11,
   pending:0
  }
 );

 assert.equal(calls,11);
 assert.deepEqual(f.rows,saved);
});

test("AD5.14a storage failure and atomic rollback preserve frontier",async()=>{

 const f=fixture();
 const ticket=await f.lease.acquire(uid);

 await f.make(async()=>collections([]))
  .runOnce(ticket);

 const before=structuredClone(f.rows);

 await assert.rejects(
  f.make(async()=>({ok:false}))
   .runOnce(ticket),
  /owner-tree-page-unavailable/
 );

 assert.deepEqual(f.rows,before);

 f.rollback(true);

 await assert.rejects(
  f.make(async()=>collections(["sessions"],"p1"))
   .runOnce(ticket),
  /synthetic-traversal-rollback/
 );

 assert.deepEqual(f.rows,before);

 f.rollback(false);

 const result=await f.make(
  async()=>collections(["sessions"],"p1")
 ).runOnce(ticket);

 assert.equal(result.revision,1);
 assert.equal(f.rows.get(base).tail,4);

 assert.ok(f.rows.has(base+"/pages/00001"));
 assert.ok(f.rows.has(base+"/tasks/00003"));
});

test("AD5.14a duplicate child across pages fails closed",async()=>{

 const f=fixture();
 const ticket=await f.lease.acquire(uid);

 const api=f.make(
  async()=>collections(["sessions"],"p1")
 );

 await api.runOnce(ticket);
 await api.runOnce(ticket);

 const before=structuredClone(f.rows);

 await assert.rejects(
  f.make(async()=>collections(["sessions"]))
   .runOnce(ticket),
  /owner-tree-task-conflict/
 );

 assert.deepEqual(f.rows,before);
});

test("AD5.14a nonconsecutive token cycle fails closed",async()=>{

 const f=fixture();
 const ticket=await f.lease.acquire(uid);

 await f.make(async()=>collections([]))
  .runOnce(ticket);

 await f.make(async()=>collections([],"p1"))
  .runOnce(ticket);

 await f.make(async()=>collections([],"p2"))
  .runOnce(ticket);

 const before=structuredClone(f.rows);

 await assert.rejects(
  f.make(async()=>collections([],"p1"))
   .runOnce(ticket),
  /owner-tree-token-conflict/
 );

 assert.deepEqual(f.rows,before);
});

test("AD5.14a concurrent page acquisition commits exactly once",async()=>{

 const f=fixture();
 const ticket=await f.lease.acquire(uid);

 await f.make(async()=>collections([]))
  .runOnce(ticket);

 let calls=0;
 let release;

 const barrier=new Promise(
  resolve=>{release=resolve;}
 );

 const transport=async()=>{

  calls++;

  if(calls===2)release();

  await barrier;

  return collections(["sessions"]);
 };

 const results=await Promise.allSettled([
  f.make(transport).runOnce(ticket),
  f.make(transport).runOnce(ticket)
 ]);

 assert.equal(
  results.filter(x=>x.status==="fulfilled").length,
  1
 );

 assert.match(
  results.find(x=>x.status==="rejected").reason.message,
  /stale-owner-tree-page/
 );

 assert.equal(f.rows.get(base).revision,1);
 assert.equal(f.rows.get(base).tail,4);
});

test("AD5.14a expired account lease cannot commit acquired page",async()=>{

 const f=fixture();

 const first=await f.lease.acquire(uid);

 await f.make(async()=>collections([]))
  .runOnce(first);

 let second;

 const api=f.make(async()=>{

  f.time(11000);
  second=await f.lease.acquire(uid);

  return collections(["sessions"]);
 });

 await assert.rejects(
  api.runOnce(first),
  /cleanup-lease-lost/
 );

 assert.notEqual(second.id,first.id);
 assert.equal(f.rows.get(base).revision,0);

 assert.equal(
  f.rows.has(base+"/pages/00001"),false
 );

 assert.equal(
  (await f.make(
   async()=>collections(["sessions"])
  ).runOnce(second)).revision,
  1
 );
});

test("AD5.14a replaced sweep fences traversal writes",async()=>{

 const claim={
  owner:randomUUID(),fence:1
 };

 const f=fixture(claim);
 const ticket=await f.lease.acquire(uid);

 await f.make(async()=>collections([]))
  .runOnce(ticket);

 const before=structuredClone(
  f.rows.get(base)
 );

 const api=f.make(async()=>{

  f.rows.set(SWEEP_PATH,{
   ...f.rows.get(SWEEP_PATH),
   leaseOwner:randomUUID(),
   fence:2
  });

  return collections(["sessions"]);
 });

 await assert.rejects(
  api.runOnce(ticket),
  /stale-acceptance-sweep/
 );

 assert.deepEqual(f.rows.get(base),before);

 assert.equal(
  f.rows.has(base+"/pages/00001"),false
 );
});

test("AD5.14a page cap and corrupt task deny further acquisition",async()=>{

 const f=fixture();
 const ticket=await f.lease.acquire(uid);

 let calls=0;

 const api=f.make(async()=>{
  calls++;
  return collections([]);
 });

 await api.runOnce(ticket);

 const original=structuredClone(
  f.rows.get(base)
 );

 f.rows.set(base,{
  ...original,revision:MAX_PAGES
 });

 await assert.rejects(
  api.runOnce(ticket),
  /owner-tree-page-limit/
 );

 f.rows.set(base,original);

 const task=base+"/tasks/00000";

 f.rows.set(task,{
  ...f.rows.get(task),
  root:"foreign"
 });

 await assert.rejects(
  api.runOnce(ticket),
  /invalid-owner-tree-task/
 );

 assert.equal(calls,0);
});
