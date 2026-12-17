"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash,randomUUID}=require("node:crypto");

const {
 createOwnerTreeReviewPlan,
 ROOT:PLANS,
 MAX_PLAN_BYTES
}=require("./ownerTreeReviewPlan.cjs");

const {
 ROOT:TRAVERSAL
}=require("./ownerTreeTraversal.cjs");

const {
 AUDIT_LIMIT
}=require("./ownerTreeAudit.cjs");

const {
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

const PROJECT="demo-reflect-r139";
const uid="fixture-owner";

const base=TRAVERSAL+"/"+uid;
const planPath=PLANS+"/"+uid;

const owner="artifacts/reflect-8fdc8/users/"+uid;

const goal=owner+"/goals/g1";

const missing=owner+"/sessions/s1";

const leaf=missing+"/historical/leaf";

const env={
 GCLOUD_PROJECT:PROJECT,
 FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",
 REFLECT_R139_EMULATOR:"1"
};

const hash=value=>createHash("sha256")
 .update(JSON.stringify(value))
 .digest("hex");

const indexId=n=>String(n).padStart(5,"0");

function fixture({allowReplacement=false}={}){

 let now=10000;
 let serial=0;
 let tail=Promise.resolve();
 let rollback=false;
 let hook=null;
 let reads=0;

 const rows=new Map();

 const claim={
  owner:randomUUID(),
  fence:1
 };

 const ticket={
  uid,id:"fixture-lease"
 };

 function put(path,data){

  rows.set(path,{
   data:structuredClone(data),
   updateTime:{
    seconds:100,
    nanoseconds:++serial
   }
  });
 }

 put(CLEANUP,{enabled:true});

 put(SCHEDULER,{enabled:true});

 put(SWEEP_PATH,{
  schemaVersion:1,
  cursor:null,
  fence:claim.fence,
  leaseOwner:claim.owner,
  leaseUntilMs:20000,
  notBeforeMs:0
 });

 put(MARKERS+"/"+uid,{
  schemaVersion:1,
  uid,
  revokedAtMs:1000
 });

 put(JOBS+"/"+uid,{
  schemaVersion:1,
  uid,
  status:"drained",
  createdAtMs:1000,
  drainedAtMs:2000
 });

 put(LEASES+"/"+uid,{
  schemaVersion:1,
  uid,
  id:ticket.id,
  issuedAtMs:10000,
  expiresAtMs:11000
 });

 // Independent synthetic FIFO inventory.
 const specs=[
  ["owner",[],"p1"],
  ["attempts",[],null],
  ["grants",[],null],
  ["owner",["sessions"],null],
  ["owner",["goals"],null],
  ["owner",["sessions","s1"],null],
  ["owner",["goals","g1"],null],
  [
   "owner",
   ["sessions","s1","historical"],
   null
  ],
  [
   "owner",
   ["sessions","s1","historical","leaf"],
   null
  ]
 ];

 const pageSpecs=[
  [0,["sessions"],null,"p1"],
  [0,["goals"],"p1",null],
  [1,[],null,null],
  [2,[],null,null],
  [3,["s1"],null,null],
  [4,["g1"],null,null],
  [5,["historical"],null,null],
  [6,[],null,null],
  [7,["leaf"],null,null],
  [8,[],null,null]
 ];

 for(let index=0;index<specs.length;index++){

  const [root,relativePath,pageToken]=specs[index];

  const identity={
   schemaVersion:1,
   uid,
   index,
   root,
   relativePath
  };

  put(base+"/tasks/"+indexId(index),{
   ...identity,pageToken
  });

  put(
   base+"/identities/"+hash([root,relativePath]),
   identity
  );
 }

 for(let i=0;i<pageSpecs.length;i++){

  const [
   taskIndex,ids,pageToken,nextPageToken
  ]=pageSpecs[i];

  const [root,relativePath]=specs[taskIndex];

  const revision=i+1;

  put(base+"/pages/"+indexId(revision),{
   schemaVersion:1,
   uid,
   revision,
   taskIndex,
   root,
   relativePath,
   kind:relativePath.length%2===0
    ?"collections":"documents",
   pageToken,
   ids,
   nextPageToken
  });
 }

 put(base+"/tokens/"+hash([0,"p1"]),{
  schemaVersion:1,
  uid,
  index:0,
  tokenDigest:hash("p1")
 });

 put(base,{
  schemaVersion:1,
  uid,
  revision:10,
  head:9,
  tail:9,
  status:"traversal-exhausted"
 });

 const sourcePaths=new Set([
  owner,
  goal,
  missing,
  leaf,

  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
   uid,

  "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+
   uid
 ]);

 for(const path of [owner,goal,leaf]){
  put(path,{
   synthetic:true,
   payload:"private-fixture"
  });
 }

 function snapshot(path){

  const row=rows.get(path);

  return {
   id:path.split("/").at(-1),
   ref:{path},
   exists:row!==undefined,
   updateTime:row
    ?structuredClone(row.updateTime)
    :undefined,

   data(){

    if(sourcePaths.has(path))
     throw Error("source payload access forbidden");

    return structuredClone(row?.data);
   }
  };
 }

 const db={
  projectId:PROJECT,
  doc:path=>({path}),

  collection:path=>({
   limit:n=>({path,n})
  }),

  runTransaction(fn){

   const work=tail.then(async()=>{

    const pending=new Map();

    const result=await fn({

     async get(ref){

      reads++;

      assert.equal(pending.size,0);

      if(ref.n!==undefined){

       assert.equal(ref.n,AUDIT_LIMIT+1);

       const prefix=ref.path+"/";

       return {
        docs:[...rows.keys()]
         .filter(path=>
          path.startsWith(prefix)&&
          !path.slice(prefix.length).includes("/")
         )
         .slice(0,ref.n)
         .map(snapshot)
       };
      }

      if(hook&&sourcePaths.has(ref.path))
       await hook(ref.path);

      return snapshot(ref.path);
     },

     create(ref,data){

      assert.equal(ref.path,planPath);
      assert.equal(rows.has(ref.path),false);
      assert.equal(pending.has(ref.path),false);

      pending.set(
       ref.path,structuredClone(data)
      );
     },

     set(ref,data){
      if(!allowReplacement)throw Error("unexpected overwrite");
      assert.equal(ref.path,planPath);
      assert.equal(rows.has(ref.path),true);
      assert.equal(pending.has(ref.path),false);
      pending.set(ref.path,structuredClone(data));
     },

     update(){
      throw Error("unexpected update");
     },

     delete(){
      throw Error("unexpected deletion");
     }
    });

    if(rollback&&pending.size)
     throw Error("synthetic-plan-rollback");

    for(const [path,data] of pending)
     put(path,data);

    return result;
   });

   tail=work.catch(()=>{});

   return work;
  }
 };

 const make=(extra={})=>
  createOwnerTreeReviewPlan({
   db,
   locallyEnabled:true,
   env:{...env},
   clock:()=>now,
   leaseMs:1000,
   sweepClaim:claim,
   ...extra
  });

 return {
  rows,put,db,ticket,make,
  reads:()=>reads,
  time:value=>{now=value;},
  rollback:value=>{rollback=value;},
  onSourceRead:fn=>{hook=fn;}
 };
}

test("AD5.15c.3a default off and strict demo binding",()=>{

 assert.equal(
  createOwnerTreeReviewPlan(),null
 );

 const f=fixture();

 assert.throws(
  ()=>f.make({
   db:{
    ...f.db,
    projectId:"reflect-ai-staging"
   }
  }),
  /unsafe-owner-review-plan/
 );

 assert.throws(
  ()=>f.make({
   env:{
    ...env,
    GOOGLE_APPLICATION_CREDENTIALS:"synthetic"
   }
  }),
  /unsafe-owner-review-plan/
 );

 assert.equal(f.reads(),0);
});

test("AD5.15c.3a verify never creates plan and unfinished traversal is denied",async()=>{

 const f=fixture();

 await assert.rejects(
  f.make().verify(f.ticket),
  /owner-review-plan-not-ready/
 );

 assert.equal(f.rows.has(planPath),false);

 f.put(base,{
  ...f.rows.get(base).data,
  head:8,
  status:"pending"
 });

 await assert.rejects(
  f.make().prepare(f.ticket),
  /owner-tree-audit-not-ready/
 );

 assert.equal(f.rows.has(planPath),false);
});

test("AD5.15c.3a exact immutable review plan and idempotent replay",async()=>{

 const f=fixture();

 const before=structuredClone(f.rows);

 const result=await f.make().prepare(f.ticket);

 assert.deepEqual(result,{
  status:"plan-created",
  documentCount:6,
  present:3,
  absent:3,
  deletionAuthorized:false
 });

 const stored=f.rows.get(planPath);

 const plan=stored.data;

 assert.equal(plan.uid,uid);
 assert.equal(plan.status,"review-only");
 assert.equal(plan.deletionAuthorized,false);
 assert.equal(plan.traversalRevision,10);
 assert.equal(plan.taskCount,9);
 assert.equal(plan.pageCount,10);

 assert.match(
  plan.metadataFingerprint,
  /^[a-f0-9]{64}$/
 );

 assert.match(
  plan.planFingerprint,
  /^[a-f0-9]{64}$/
 );

 assert.equal(plan.entries.length,6);

 const missingEntry=plan.entries.find(
  entry=>
   entry.root==="owner"&&
   entry.relativePath.join("/")==="sessions/s1"
 );

 assert.deepEqual(missingEntry,{
  root:"owner",
  relativePath:["sessions","s1"],
  disposition:"delete-candidate",
  exists:false,
  version:null
 });

 const blocked=plan.entries.find(
  entry=>entry.disposition==="unknown-blocked"
 );

 assert.ok(blocked);
 assert.equal(blocked.exists,true);

 assert.deepEqual(
  blocked.version,
  f.rows.get(leaf).updateTime
 );

 assert.ok(
  Buffer.byteLength(JSON.stringify(plan))<=
  MAX_PLAN_BYTES
 );

 assert.ok(
  !JSON.stringify(plan).includes("private-fixture")
 );

 assert.ok(
  !JSON.stringify(result).includes(uid)
 );

 for(const [path,row] of before)
  assert.deepEqual(f.rows.get(path),row);

 const saved=structuredClone(f.rows);

 for(const method of ["prepare","verify"]){

  assert.deepEqual(
   await f.make()[method](f.ticket),
   {...result,status:"plan-current"}
  );
 }

 assert.deepEqual(f.rows,saved);
});

test("AD5.15c.3a rewritten source version rejects stale plan",async()=>{

 const f=fixture();

 await f.make().prepare(f.ticket);

 const original=structuredClone(
  f.rows.get(planPath)
 );

 // Identical content, different updateTime.
 f.put(goal,f.rows.get(goal).data);

 await assert.rejects(
  f.make().verify(f.ticket),
  /owner-review-plan-stale-or-corrupt/
 );

 await assert.rejects(
  f.make().prepare(f.ticket),
  /owner-review-plan-stale-or-corrupt/
 );

 assert.deepEqual(
  f.rows.get(planPath),original
 );
});

test("AD5.15c.3a presence transitions invalidate saved plan",async()=>{

 for(const mutation of [

  f=>f.rows.delete(goal),

  f=>f.put(missing,{synthetic:true})

 ]){

  const f=fixture();

  await f.make().prepare(f.ticket);

  const original=structuredClone(
   f.rows.get(planPath)
  );

  mutation(f);

  await assert.rejects(
   f.make().verify(f.ticket),
   /owner-review-plan-stale-or-corrupt/
  );

  assert.deepEqual(
   f.rows.get(planPath),original
  );
 }
});

test("AD5.15c.3a metadata versions and corruption invalidate review",async()=>{

 const f=fixture();

 await f.make().prepare(f.ticket);

 const original=structuredClone(
  f.rows.get(planPath)
 );

 const page=base+"/pages/00001";

 // Same metadata content, newer version.
 f.put(page,f.rows.get(page).data);

 await assert.rejects(
  f.make().verify(f.ticket),
  /owner-review-plan-stale-or-corrupt/
 );

 f.rows.delete(page);

 await assert.rejects(
  f.make().prepare(f.ticket),
  /invalid-owner-tree-audit/
 );

 assert.deepEqual(
  f.rows.get(planPath),original
 );
});

test("AD5.15c.3a corrupted or escalated plan is not overwritten",async()=>{

 const f=fixture();

 await f.make().prepare(f.ticket);

 f.put(planPath,{
  ...f.rows.get(planPath).data,
  deletionAuthorized:true
 });

 const corrupt=structuredClone(
  f.rows.get(planPath)
 );

 await assert.rejects(
  f.make().prepare(f.ticket),
  /owner-review-plan-stale-or-corrupt/
 );

 assert.deepEqual(
  f.rows.get(planPath),corrupt
 );
});

test("AD5.15c.3a rollback and concurrent create converge",async()=>{

 const f=fixture();

 const before=structuredClone(f.rows);

 f.rollback(true);

 await assert.rejects(
  f.make().prepare(f.ticket),
  /synthetic-plan-rollback/
 );

 assert.deepEqual(f.rows,before);

 f.rollback(false);

 const results=await Promise.all([
  f.make().prepare(f.ticket),
  f.make().prepare(f.ticket)
 ]);

 assert.deepEqual(
  results.map(result=>result.status).sort(),
  ["plan-created","plan-current"]
 );

 assert.ok(f.rows.has(planPath));

 assert.equal(
  [...f.rows.keys()].filter(
   path=>path.startsWith(PLANS+"/")
  ).length,1
 );
});

test("AD5.15c.3a flag drain lease and sweep fences block creation",async()=>{

 const disabled=fixture();

 disabled.put(CLEANUP,{enabled:false});

 await assert.rejects(
  disabled.make().prepare(disabled.ticket),
  /cleanup-unavailable/
 );

 const active=fixture();

 active.put(ADMISSIONS+"/"+uid,{
  schemaVersion:1,
  active:[{
   id:"pending",
   admittedAtMs:1000
  }]
 });

 await assert.rejects(
  active.make().prepare(active.ticket),
  /provider-drain-pending/
 );

 const expired=fixture();

 expired.onSourceRead(()=>{
  expired.time(11000);
 });

 await assert.rejects(
  expired.make().prepare(expired.ticket),
  /cleanup-lease-lost/
 );

 const stale=fixture();

 stale.onSourceRead(()=>{

  stale.put(SWEEP_PATH,{
   ...stale.rows.get(SWEEP_PATH).data,
   leaseOwner:randomUUID(),
   fence:2
  });
 });

 await assert.rejects(
  stale.make().prepare(stale.ticket),
  /stale-acceptance-sweep/
 );

 for(const f of [disabled,active,expired,stale])
  assert.equal(f.rows.has(planPath),false);
});

test("AD5.15c.3a oversized inventory and invalid document version fail closed",async()=>{

 const capped=fixture();

 capped.put(base,{
  ...capped.rows.get(base).data,
  revision:AUDIT_LIMIT+1,
  head:AUDIT_LIMIT+1,
  tail:AUDIT_LIMIT+1
 });

 await assert.rejects(
  capped.make().prepare(capped.ticket),
  /owner-tree-audit-limit/
 );

 assert.equal(
  capped.rows.has(planPath),false
 );

 const invalid=fixture();

 invalid.rows.get(goal).updateTime=null;

 await assert.rejects(
  invalid.make().prepare(invalid.ticket),
  /invalid-owner-review-version/
 );

 assert.equal(
  invalid.rows.has(planPath),false
 );
});

const planVersion=f=>structuredClone(f.rows.get(planPath).updateTime);
test("AD5.20a explicit stale review replacement rederives evidence, no source writes",async()=>{
 const f=fixture({allowReplacement:true});await f.make().prepare(f.ticket);
 const old=planVersion(f);
 f.put(goal,f.rows.get(goal).data);
 await assert.rejects(f.make().verify(f.ticket),/owner-review-plan-stale-or-corrupt/);
 const saved=structuredClone(f.rows);
 const result=await f.make().replaceStale(f.ticket,old);
 assert.equal(result.status,"plan-replaced");assert.equal(result.deletionAuthorized,false);
 for(const [path,row] of saved)if(path!==planPath)assert.deepEqual(f.rows.get(path),row);
 assert.notDeepEqual(planVersion(f),old);
 assert.equal((await f.make().verify(f.ticket)).status,"plan-current");
 await assert.rejects(f.make().replaceStale(f.ticket,old),/owner-review-plan-version-conflict/);
});
test("AD5.20a current plan replacement is a no-op",async()=>{
 const f=fixture({allowReplacement:true});await f.make().prepare(f.ticket);
 const before=structuredClone(f.rows);
 assert.equal((await f.make().replaceStale(f.ticket,planVersion(f))).status,"plan-current");
 assert.deepEqual(f.rows,before);
});
test("AD5.20a review replacement CAS concurrency and rollback",async()=>{
 const f=fixture({allowReplacement:true});await f.make().prepare(f.ticket);
 const old=planVersion(f);f.rows.delete(goal);
 const saved=structuredClone(f.rows);f.rollback(true);
 await assert.rejects(f.make().replaceStale(f.ticket,old),/synthetic-plan-rollback/);
 assert.deepEqual(f.rows,saved);f.rollback(false);
 const results=await Promise.allSettled([f.make().replaceStale(f.ticket,old),f.make().replaceStale(f.ticket,old)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.message,/version-conflict/);
 assert.equal((await f.make().verify(f.ticket)).present,2);
});
test("AD5.20a review replacement refuses missing, corrupt, escalated or foreign plan",async()=>{
 const f=fixture({allowReplacement:true});
 await assert.rejects(f.make().replaceStale(f.ticket,{seconds:100,nanoseconds:1}),/owner-review-plan-not-ready/);
 await f.make().prepare(f.ticket);
 const original=structuredClone(f.rows.get(planPath).data);
 for(const change of [{deletionAuthorized:true},{uid:"foreign"},{planFingerprint:"0".repeat(64)}]){
  f.put(planPath,{...original,...change});const saved=structuredClone(f.rows);
  await assert.rejects(f.make().replaceStale(f.ticket,planVersion(f)),/owner-review-plan-stale-or-corrupt/);
  assert.deepEqual(f.rows,saved);
 }
});
test("AD5.20a review replacement rechecks fence and old audit cap",async()=>{
 const f=fixture({allowReplacement:true});await f.make().prepare(f.ticket);
 const old=planVersion(f);f.put(goal,f.rows.get(goal).data);
 f.onSourceRead(()=>f.time(11000));const saved=structuredClone(f.rows);
 await assert.rejects(f.make().replaceStale(f.ticket,old),/cleanup-lease-lost/);
 assert.deepEqual(f.rows,saved);
 const g=fixture({allowReplacement:true});await g.make().prepare(g.ticket);
 g.put(base,{...g.rows.get(base).data,revision:AUDIT_LIMIT+1});
 await assert.rejects(g.make().replaceStale(g.ticket,planVersion(g)),/owner-tree-audit-limit/);
});
