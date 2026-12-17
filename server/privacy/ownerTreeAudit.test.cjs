"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");

const {createHash,randomUUID}=require("node:crypto");

const {
 replayOwnerTreeMetadata:replay,
 createOwnerTreeAudit,
 AUDIT_LIMIT
}=require("./ownerTreeAudit.cjs");

const {
 ROOT:TRAVERSAL
}=require("./ownerTreeTraversal.cjs");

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

const env={
 GCLOUD_PROJECT:PROJECT,
 FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",
 REFLECT_R139_EMULATOR:"1"
};

const base=TRAVERSAL+"/"+uid;

const digest=value=>createHash("sha256")
 .update(JSON.stringify(value))
 .digest("hex");

const indexId=n=>String(n).padStart(5,"0");

function fixture(){

 // Independent expected queue, not generated
 // by the production traversal or audit.
 const specs=[
  ["owner",[],"p1"],
  ["attempts",[],null],
  ["grants",[],null],
  ["owner",["sessions"],null],
  ["owner",["goals"],null],
  ["grants",["grants"],null],
  ["owner",["sessions","missing"],null],
  ["owner",["goals","g1"],null],
  ["grants",["grants","grant1"],null],
  [
   "owner",
   ["sessions","missing","historical"],
   null
  ],
  [
   "owner",
   ["sessions","missing","historical","leaf"],
   null
  ]
 ];

 const pageSpecs=[
  [0,["sessions"],null,"p1"],
  [0,["goals"],"p1",null],
  [1,[],null,null],
  [2,["grants"],null,null],
  [3,["missing"],null,null],
  [4,["g1"],null,null],
  [5,["grant1"],null,null],
  [6,["historical"],null,null],
  [7,[],null,null],
  [8,[],null,null],
  [9,["leaf"],null,null],
  [10,[],null,null]
 ];

 const tasks=new Map();
 const pages=new Map();
 const identities=new Map();
 const tokens=new Map();

 for(let index=0;index<specs.length;index++){

  const [root,relativePath,pageToken]=specs[index];

  const identity={
   schemaVersion:1,
   uid,
   index,
   root,
   relativePath
  };

  tasks.set(indexId(index),{
   ...identity,pageToken
  });

  identities.set(
   digest([root,relativePath]),
   identity
  );
 }

 for(let i=0;i<pageSpecs.length;i++){

  const [
   taskIndex,ids,pageToken,nextPageToken
  ]=pageSpecs[i];

  const [root,relativePath]=specs[taskIndex];

  const revision=i+1;

  pages.set(indexId(revision),{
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

 tokens.set(digest([0,"p1"]),{
  schemaVersion:1,
  uid,
  index:0,
  tokenDigest:digest("p1")
 });

 return {
  uid,
  state:{
   schemaVersion:1,
   uid,
   revision:12,
   head:11,
   tail:11,
   status:"traversal-exhausted"
  },
  tasks,pages,identities,tokens
 };
}

test("AD5.15c.1 independent replay verifies exact FIFO inventory",()=>{

 const result=replay(fixture());

 assert.equal(result.status,"metadata-replayed");
 assert.equal(result.taskCount,11);
 assert.equal(result.pageCount,12);
 assert.equal(result.tokenCount,1);
 assert.equal(result.collectionCount,4);
 assert.equal(result.documents.length,7);

 assert.equal(
  result.documents.filter(
   d=>d.disposition==="root-review"
  ).length,3
 );

 assert.equal(
  result.documents.filter(
   d=>d.disposition==="delete-candidate"
  ).length,3
 );

 assert.equal(
  result.documents.filter(
   d=>d.disposition==="unknown-blocked"
  ).length,1
 );

 assert.ok(Object.isFrozen(result.documents));
});

test("AD5.15c.1 pending malformed and oversized state fail closed",()=>{

 const pending=fixture();

 pending.state.status="pending";
 pending.state.head=10;

 assert.throws(
  ()=>replay(pending),
  /owner-tree-audit-not-ready/
 );

 const foreign=fixture();
 foreign.state.uid="foreign";

 assert.throws(
  ()=>replay(foreign),
  /invalid-owner-tree-audit/
 );

 const capped=fixture();

 capped.state.head=AUDIT_LIMIT+1;
 capped.state.tail=AUDIT_LIMIT+1;
 capped.state.revision=AUDIT_LIMIT+1;

 assert.throws(
  ()=>replay(capped),
  /owner-tree-audit-limit/
 );
});

test("AD5.15c.1 missing and unexpected pages are rejected",()=>{

 const missing=fixture();

 missing.pages.delete("00005");

 assert.throws(
  ()=>replay(missing),
  /invalid-owner-tree-audit/
 );

 const extra=fixture();

 extra.pages.set(
  "99999",
  extra.pages.get("00001")
 );

 assert.throws(
  ()=>replay(extra),
  /invalid-owner-tree-audit/
 );
});

test("AD5.15c.1 FIFO order and page scope cannot be forged",()=>{

 for(const patch of [
  {taskIndex:2},
  {root:"attempts"},
  {relativePath:["foreign","id"]},
  {uid:"foreign"},
  {revision:8},
  {kind:"documents"}
 ]){

  const f=fixture();

  f.pages.set("00001",{
   ...f.pages.get("00001"),
   ...patch
  });

  assert.throws(
   ()=>replay(f),
   /invalid-owner-tree-audit/
  );
 }
});

test("AD5.15c.1 duplicate malformed and substituted child paths are denied",()=>{

 for(const ids of [
  ["sessions","sessions"],
  ["../foreign"],
  ["substituted"],
  ["sessions\n"],
  Array.from({length:26},(_,i)=>"id"+i)
 ]){

  const f=fixture();

  f.pages.set("00001",{
   ...f.pages.get("00001"),ids
  });

  assert.throws(
   ()=>replay(f),
   /invalid-owner-tree-audit/
  );
 }
});

test("AD5.15c.1 broken and repeated continuation tokens fail closed",()=>{

 for(const patch of [
  {pageToken:"wrong"},
  {nextPageToken:"p1"},
  {nextPageToken:""}
 ]){

  const f=fixture();

  f.pages.set("00002",{
   ...f.pages.get("00002"),...patch
  });

  assert.throws(
   ()=>replay(f),
   /invalid-owner-tree-audit/
  );
 }

 const missing=fixture();
 missing.tokens.clear();

 assert.throws(
  ()=>replay(missing),
  /invalid-owner-tree-audit/
 );

 const extra=fixture();

 extra.tokens.set("unexpected",{
  schemaVersion:1
 });

 assert.throws(
  ()=>replay(extra),
  /invalid-owner-tree-audit/
 );
});

test("AD5.15c.1 task and identity substitution or omission rejected",()=>{

 const f=fixture();

 f.tasks.set("00003",{
  ...f.tasks.get("00003"),
  relativePath:["foreign"]
 });

 assert.throws(
  ()=>replay(f),
  /invalid-owner-tree-audit/
 );

 const identity=fixture();

 const id=digest(["owner",[]]);

 identity.identities.set(id,{
  ...identity.identities.get(id),
  index:2
 });

 assert.throws(
  ()=>replay(identity),
  /invalid-owner-tree-audit/
 );

 const missing=fixture();
 missing.tasks.delete("00010");

 assert.throws(
  ()=>replay(missing),
  /invalid-owner-tree-audit/
 );
});

function storage(){

 const f=fixture();

 let now=10000;
 let hook=null;
 let reads=0;

 const claim={
  owner:randomUUID(),
  fence:1
 };

 const ticket={
  uid,id:"fixture-lease"
 };

 const rows=new Map([
  [base,f.state],

  [CLEANUP,{enabled:true}],

  [SCHEDULER,{enabled:true}],

  [SWEEP_PATH,{
   schemaVersion:1,
   cursor:null,
   fence:claim.fence,
   leaseOwner:claim.owner,
   leaseUntilMs:20000,
   notBeforeMs:0
  }],

  [MARKERS+"/"+uid,{
   schemaVersion:1,
   uid,
   revokedAtMs:1000
  }],

  [JOBS+"/"+uid,{
   schemaVersion:1,
   uid,
   status:"drained",
   createdAtMs:1000,
   drainedAtMs:2000
  }],

  [LEASES+"/"+uid,{
   schemaVersion:1,
   uid,
   id:ticket.id,
   issuedAtMs:10000,
   expiresAtMs:11000
  }]
 ]);

 for(const name of [
  "tasks","pages","identities","tokens"
 ]){

  for(const [id,value] of f[name])
   rows.set(base+"/"+name+"/"+id,value);
 }

 const sourcePaths=new Set([
  "artifacts/reflect-8fdc8/users/"+uid,

  "artifacts/reflect-8fdc8/users/"+uid+
   "/goals/g1",

  "artifacts/reflect-8fdc8/users/"+uid+
   "/sessions/missing/historical/leaf",

  "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+
   uid+"/grants/grant1"
 ]);

 for(const path of sourcePaths)
  rows.set(path,{
   synthetic:true,
   payload:"private-fixture"
  });

 function snap(path){

  return {
   id:path.split("/").at(-1),
   ref:{path},
   exists:rows.has(path),

   data(){

    if(sourcePaths.has(path))
     throw Error("source payload access forbidden");

    return structuredClone(rows.get(path));
   }
  };
 }

 const db={
  projectId:PROJECT,
  doc:path=>({path}),

  collection:path=>({
   limit:n=>({path,n})
  }),

  async runTransaction(fn){

   return fn({

    async get(ref){

     reads++;

     if(ref.n!==undefined){

      assert.equal(
       ref.n,AUDIT_LIMIT+1
      );

      const prefix=ref.path+"/";

      const docs=[...rows.keys()]
       .filter(path=>
        path.startsWith(prefix)&&
        !path.slice(prefix.length).includes("/")
       )
       .slice(0,ref.n)
       .map(snap);

      return {docs};
     }

     if(hook&&sourcePaths.has(ref.path))
      await hook(ref.path);

     return snap(ref.path);
    },

    set(){
     throw Error("audit must not write");
    },

    create(){
     throw Error("audit must not write");
    },

    delete(){
     throw Error("audit must not delete");
    }
   });
  }
 };

 const make=(extra={})=>
  createOwnerTreeAudit({
   db,
   locallyEnabled:true,
   env:{...env},
   clock:()=>now,
   leaseMs:1000,
   sweepClaim:claim,
   ...extra
  });

 return {
  rows,db,ticket,make,
  reads:()=>reads,
  time:value=>{now=value;},
  onSourceRead:fn=>{hook=fn;}
 };
}

test("AD5.15c.1 audit defaults off and enforces demo isolation",()=>{

 assert.equal(createOwnerTreeAudit(),null);

 const f=storage();

 assert.throws(
  ()=>f.make({
   db:{...f.db,projectId:"reflect-ai-staging"}
  }),
  /unsafe-owner-tree-audit/
 );

 assert.throws(
  ()=>f.make({
   env:{
    ...env,
    GOOGLE_APPLICATION_CREDENTIALS:"synthetic"
   }
  }),
  /unsafe-owner-tree-audit/
 );

 assert.equal(f.reads(),0);
});

test("AD5.15c.1 fenced presence summary exposes no paths or payloads and performs no writes",async()=>{

 const f=storage();

 const before=structuredClone(f.rows);

 const result=await f.make().inspect(f.ticket);

 assert.deepEqual(result,{
  status:"inventory-observed",
  taskCount:11,
  pageCount:12,
  tokenCount:1,
  collectionCount:4,
  documentCount:7,
  present:4,
  absent:3,
  dispositions:{
   "delete-candidate":{present:2,absent:1},
   coordinate:{present:0,absent:0},
   "policy-review":{present:0,absent:0},
   "root-review":{present:1,absent:2},
   "unknown-blocked":{present:1,absent:0}
  },
  deletionAuthorized:false
 });

 assert.deepEqual(f.rows,before);

 const encoded=JSON.stringify(result);

 assert.ok(!encoded.includes(uid));
 assert.ok(!encoded.includes("private-fixture"));
 assert.ok(!encoded.includes("historical"));
 assert.ok(Object.isFrozen(result.dispositions));
});

test("AD5.15c.1 runtime drain lease and sweep gates deny inventory",async()=>{

 const disabled=storage();

 disabled.rows.set(CLEANUP,{enabled:false});

 await assert.rejects(
  disabled.make().inspect(disabled.ticket),
  /cleanup-unavailable/
 );

 const active=storage();

 active.rows.set(ADMISSIONS+"/"+uid,{
  schemaVersion:1,
  active:[{
   id:"pending",
   admittedAtMs:1000
  }]
 });

 await assert.rejects(
  active.make().inspect(active.ticket),
  /provider-drain-pending/
 );

 const expired=storage();

 expired.onSourceRead(()=>{
  expired.time(11000);
 });

 await assert.rejects(
  expired.make().inspect(expired.ticket),
  /cleanup-lease-lost/
 );

 const stale=storage();

 stale.onSourceRead(()=>{

  stale.rows.set(SWEEP_PATH,{
   ...stale.rows.get(SWEEP_PATH),
   leaseOwner:randomUUID(),
   fence:2
  });
 });

 await assert.rejects(
  stale.make().inspect(stale.ticket),
  /stale-acceptance-sweep/
 );
});
