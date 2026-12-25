"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");

const {
 classifyOwnerDocument:classify,
 createOwnerRootPresence,
 DISPOSITIONS
}=require("./ownerTreeDisposition.cjs");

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

const paths={
 owner:"artifacts/reflect-8fdc8/users/"+uid,
 attempts:
  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid,
 grants:
  "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+uid
};

const disposition=(root,...relativePath)=>
 classify({root,relativePath});

function fixture(sweepClaim=null){

 let now=10000;
 let tail=Promise.resolve();
 let hook=null;

 const sourceReads=[];

 const sourcePaths=new Set(
  Object.values(paths)
 );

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

    const result=await fn({

     get:async ref=>{

      assert.equal(writes.size,0);

      if(sourcePaths.has(ref.path)){

       sourceReads.push(ref.path);

       if(hook)await hook(ref.path);

       return {
        exists:rows.has(ref.path),

        data(){
         throw Error(
          "source fields must not be accessed"
         );
        }
       };
      }

      return {
       exists:rows.has(ref.path),
       data:()=>structuredClone(
        rows.get(ref.path)
       )
      };
     },

     set(ref,value){

      writes.set(
       ref.path,structuredClone(value)
      );
     }
    });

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

 const make=(extra={})=>
  createOwnerRootPresence({
   ...common,
   db,
   env:{...env},
   ...extra
  });

 return {
  rows,
  db,
  lease,
  make,
  sourceReads,
  time:value=>{now=value;},
  onSourceRead:fn=>{hook=fn;}
 };
}

test("AD5.15a exact public document allowlist",()=>{

 for(const collection of [
  "sessions",
  "goals",
  "diaryNotes",
  "moods"
 ]){
  assert.equal(
   disposition("owner",collection,"id1"),
   "delete-candidate"
  );
 }

 assert.equal(
  disposition("owner","profiles","userProfile"),
  "delete-candidate"
 );

 assert.equal(
  disposition("owner","aiSettings","preferences"),
  "delete-candidate"
 );

 assert.equal(
  disposition("owner","profiles","historical"),
  "unknown-blocked"
 );

 assert.equal(
  disposition("owner","aiSettings","other"),
  "unknown-blocked"
 );
 assert.equal(disposition("owner","sessionDirectoryControl","revision"),"delete-candidate");
 assert.equal(disposition("attempts","directoryControl","quota"),"delete-candidate");
 assert.equal(disposition("attempts","directoryControl","unknown"),"unknown-blocked");
 assert.equal(disposition("attempts","directoryControl","quota","nested","x"),"unknown-blocked");
 assert.equal(disposition("owner","sessionDirectoryControl","other"),"unknown-blocked");
 assert.equal(disposition("owner","sessionDirectoryControl","revision","nested","other"),"unknown-blocked");
});

test("AD5.15a private disposition and memory fence contracts",()=>{

 assert.equal(
  disposition("attempts","sessions","s1"),
  "coordinate"
 );

 assert.equal(
  disposition(
   "attempts","sessions","s1","turns","t1"
  ),
  "policy-review"
 );

 assert.equal(
  disposition(
   "attempts","sessions","s1","acceptances","a1"
  ),
  "delete-candidate"
 );

 assert.equal(
  disposition("grants","grants","g1"),
  "delete-candidate"
 );

 assert.equal(
  disposition("owner","memoryControl","erasure"),
  "coordinate"
 );
 assert.equal(
  disposition("owner","memoryControl","sourceCleanup"),
  "coordinate"
 );

 for(const root of ["owner","attempts","grants"]){
  assert.equal(
   disposition(root),
   "root-review"
  );
 }

 for(const collection of ["memoryTopics","memoryEvents","memoryProjections"]){
  assert.equal(disposition("owner",collection,"id1"),"coordinate");
 }

 assert.equal(DISPOSITIONS.length,5);
});

test("AD5.15a unknown descendants never inherit deletion disposition",()=>{

 for(const [root,...path] of [

  ["owner","historical","id1"],

  ["owner","sessions","s1","turns","t1"],

  ["owner","goals","g1","archive","a1"],

  [
   "attempts","sessions","s1",
   "acceptances","a1","nested","n1"
  ],

  [
   "grants","grants","g1",
   "historical","h1"
  ],

  ["attempts","unknown","x1"],

  ["grants","sessions","s1"],

  ["owner","memoryControl","other"]

 ]){
  assert.equal(
   disposition(root,...path),
   "unknown-blocked"
  );
 }
});

test("AD5.15a malformed scope rejected and shared paths excluded",()=>{

 for(const input of [

  null,

  {},

  {
   root:"globalDays",
   relativePath:["day","id"]
  },

  {
   root:"__proto__",
   relativePath:[]
  },

  {
   root:"owner",
   relativePath:["sessions"]
  },

  {
   root:"owner",
   relativePath:["..","id"]
  },

  {
   root:"owner",
   relativePath:["sessions","a/b"]
  },

  {
   root:"owner",
   relativePath:["sessions","id\n"]
  },

  {
   root:"owner",
   relativePath:[,"id"]
  },

  {
   root:"owner",
   relativePath:Array(18).fill("x")
  },

  {
   root:"owner",
   relativePath:[],
   uid:"unexpected"
  }

 ]){
  assert.throws(
   ()=>classify(input),
   /invalid-owner-disposition-scope/
  );
 }
});

test("AD5.15a root inspection defaults off and rejects unsafe project",()=>{

 assert.equal(
  createOwnerRootPresence(),
  null
 );

 const f=fixture();

 assert.throws(
  ()=>f.make({
   db:{
    ...f.db,
    projectId:"reflect-ai-staging"
   }
  }),
  /unsafe-owner-root-presence/
 );

 for(const extra of [
  {GCLOUD_PROJECT:"reflect-ai-staging"},
  {FIRESTORE_EMULATOR_HOST:"example.invalid"},
  {REFLECT_R139_EMULATOR:"0"},
  {GOOGLE_APPLICATION_CREDENTIALS:"synthetic"}
 ]){
  assert.throws(
   ()=>f.make({env:{...env,...extra}}),
   /unsafe-owner-root-presence/
  );
 }

 assert.equal(f.sourceReads.length,0);
});

test("AD5.15a root presence is independent of descendants and content",async()=>{

 const f=fixture();

 const ticket=await f.lease.acquire(uid);

 f.rows.set(paths.owner,{
  synthetic:true,
  payload:"private-fixture"
 });

 f.rows.set(
  paths.grants+"/grants/g1",
  {synthetic:true}
 );

 const before=structuredClone(f.rows);

 const result=await f.make().inspect(ticket);

 assert.deepEqual(result,{
  status:"root-presence-observed",
  roots:{
   owner:"present",
   attempts:"absent",
   grants:"absent"
  }
 });

 assert.deepEqual(
  f.sourceReads,
  Object.values(paths)
 );

 assert.ok(Object.isFrozen(result));
 assert.ok(Object.isFrozen(result.roots));

 assert.ok(
  !JSON.stringify(result)
   .includes("private-fixture")
 );

 assert.ok(
  !JSON.stringify(result).includes(uid)
 );

 assert.deepEqual(f.rows,before);
});

test("AD5.15a disabled cleanup and active provider deny root inspection",async()=>{

 const f=fixture();

 const ticket=await f.lease.acquire(uid);

 f.rows.set(FLAG,{enabled:false});

 await assert.rejects(
  f.make().inspect(ticket),
  /cleanup-unavailable/
 );

 assert.equal(f.sourceReads.length,0);

 f.rows.set(FLAG,{enabled:true});

 f.rows.set(ADMISSIONS+"/"+uid,{
  schemaVersion:1,
  active:[{
   id:"pending",
   admittedAtMs:1000
  }]
 });

 await assert.rejects(
  f.make().inspect(ticket)
 );

 assert.equal(f.sourceReads.length,0);
});

test("AD5.15a expired lease denies inspection result",async()=>{

 const f=fixture();

 const ticket=await f.lease.acquire(uid);

 f.onSourceRead(()=>{
  f.time(11000);
 });

 await assert.rejects(
  f.make().inspect(ticket),
  /cleanup-lease-lost/
 );
});

test("AD5.15a replaced sweep denies root inspection result",async()=>{

 const claim={
  owner:randomUUID(),
  fence:1
 };

 const f=fixture(claim);

 const ticket=await f.lease.acquire(uid);

 f.onSourceRead(()=>{

  f.rows.set(SWEEP_PATH,{
   ...f.rows.get(SWEEP_PATH),
   leaseOwner:randomUUID(),
   fence:2
  });
 });

 await assert.rejects(
  f.make().inspect(ticket),
  /stale-acceptance-sweep/
 );
});
