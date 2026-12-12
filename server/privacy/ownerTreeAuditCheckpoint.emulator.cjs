"use strict";

// AD5.18b: real Admin SDK transactions, synthetic version census only.
const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
const PROJECT="demo-reflect-r139";
if(process.env.GCLOUD_PROJECT!==PROJECT||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||
 process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");

const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createOwnerTreeAuditCheckpoint,ROOT:CHECKPOINTS,BATCH}=require("./ownerTreeAuditCheckpoint.cjs");
const {ROOT:TRAVERSAL}=require("./ownerTreeTraversal.cjs");
const {createAccountCleanupLease,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const {FLAG:SCHEDULER,SWEEP_PATH}=require("./accountAcceptanceSweepFence.cjs");
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const id=n=>String(n).padStart(5,"0");
const version=s=>[s.updateTime.seconds,s.updateTime.nanoseconds];
const streams=["pages","tasks","identities","tokens"];
function same(a,b){
 assert.equal(a.ref.path,b.ref.path);
 assert.equal(a.exists,b.exists);
 if(a.exists){
  assert.deepEqual(a.data(),b.data());
  assert.ok(a.updateTime.isEqual(b.updateTime));
 }
}

test("AD5.18b real SDK bounded version census, restart, fences and stale evidence",
 {timeout:300000},async()=>{
 const app=initializeApp({projectId:PROJECT},"census-"+randomUUID());
 const db=getFirestore(app);
 try{
  assert.equal(db.projectId,PROJECT);
  const cleanup=db.doc(CLEANUP),scheduler=db.doc(SCHEDULER),sweep=db.doc(SWEEP_PATH);
  for(const ref of [cleanup,scheduler,sweep])assert.equal((await ref.get()).exists,false);
  let now=10000;
  let claim={owner:randomUUID(),fence:1};
  const sweepValue=()=>({schemaVersion:1,cursor:null,fence:claim.fence,
   leaseOwner:claim.owner,leaseUntilMs:1000000,notBeforeMs:0});
  await cleanup.create({enabled:true});
  await scheduler.create({enabled:true});
  await sweep.create(sweepValue());
  const shared=db.doc("_reflectAiPrivate/reflect-8fdc8/globalDays/"+randomUUID());
  const foreign=db.doc("artifacts/reflect-8fdc8/users/foreign-"+randomUUID()+"/goals/g1");
  await shared.create({synthetic:true});await foreign.create({synthetic:true});
  const foreignBefore=await db.getAll(shared,foreign);
  const realLease=()=>createAccountCleanupLease({
   db:{projectId:"reflect-ai-staging",doc:db.doc.bind(db),runTransaction:db.runTransaction.bind(db)},
   projectId:"reflect-ai-staging",locallyEnabled:true,clock:()=>now,leaseMs:1000,sweepClaim:claim
  });

  async function fixture(n,tokenCount){
   const uid="census-"+randomUUID(),base=TRAVERSAL+"/"+uid;
   const state=db.doc(base),checkpoint=db.doc(CHECKPOINTS+"/"+uid);
   const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid);
   const admission=db.doc(ADMISSIONS+"/"+uid);
   const source=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/g1");
   const entries=[
    [state,{schemaVersion:1,uid,revision:n,head:n,tail:n,status:"traversal-exhausted"}],
    [marker,{schemaVersion:1,uid,revokedAtMs:1000}],
    [job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000}],
    [source,{synthetic:true,payload:"never-read-by-candidate"}]
   ];
   // Opaque metadata by design: semantic replay is a different gate.
   for(let i=0;i<n;i++){
    entries.push([db.doc(base+"/pages/"+id(i+1)),{opaque:true}]);
    entries.push([db.doc(base+"/tasks/"+id(i)),{opaque:true}]);
    entries.push([db.doc(base+"/identities/"+hash(i)),{opaque:true}]);
   }
   for(let i=0;i<tokenCount;i++)entries.push([db.doc(base+"/tokens/"+hash(i)),{opaque:true}]);
   for(let offset=0;offset<entries.length;offset+=200){
    const batch=db.batch();
    for(const [ref,data] of entries.slice(offset,offset+200))batch.create(ref,data);
    await batch.commit();
   }
   const ticket=await realLease().acquire(uid);assert.ok(ticket);
   let queries=0,maxRows=0,rollback=false,expire=false;
   const tagged=new WeakSet();
   const facade={
    projectId:PROJECT,
    doc(path){
     assert.ok(path===checkpoint.path||path===base||
      path===CLEANUP||path===SCHEDULER||path===SWEEP_PATH||
      path===marker.path||path===job.path||path===admission.path||
      path==="_reflectAiPrivate/reflect-8fdc8/accountCleanupLeases/"+uid);
     return db.doc(path);
    },
    collection(path){
     assert.ok(streams.some(k=>path===base+"/"+k));
     return {orderBy(field){
      assert.equal(field,"__name__");
      let query=db.collection(path).orderBy(field);
      return {startAfter(cursor){query=query.startAfter(cursor);return this;},
       limit(limit){assert.equal(limit,BATCH);query=query.limit(limit);tagged.add(query);return query;}};
     }};
    },
    runTransaction(fn){
     return db.runTransaction(async tx=>{
      let count=0;
      const result=await fn({
       async get(ref){
        const s=await tx.get(ref);
        if(!tagged.has(ref))return s;
        assert.equal(++count,1);
        queries++;maxRows=Math.max(maxRows,s.docs.length);
        assert.ok(s.docs.length<=BATCH);
        if(expire)now+=1000;
        // Preserve real SDK path/version, prevent payload inspection.
        return {docs:s.docs.map(row=>({id:row.id,ref:row.ref,exists:row.exists,
         updateTime:row.updateTime,data(){throw Error("metadata payload read forbidden");}}))};
       },
       create(ref,data){assert.equal(ref.path,checkpoint.path);tx.create(ref,data);},
       set(ref,data){assert.equal(ref.path,checkpoint.path);tx.set(ref,data);}
      });
      if(rollback)throw Error("real-checkpoint-rollback");
      return result;
     });
    }
   };
   const make=()=>createOwnerTreeAuditCheckpoint({db:facade,locallyEnabled:true,
    clock:()=>now,leaseMs:1000,sweepClaim:claim});
   return {uid,base,state,checkpoint,admission,entries,ticket,make,
    queries:()=>queries,maxRows:()=>maxRows,rollback:v=>{rollback=v;},expire:v=>{expire=v;}};
  }
  async function until(f,ticket,status){
   for(let i=0;i<200;i++){
    const result=await f.make().runOnce(ticket);
    if(result.status===status)return result;
   }
   throw Error("fixture did not finish");
  }
  async function independentDigest(f){
   const state=await f.state.get(),v=state.data();
   const anchor=hash([f.uid,v.schemaVersion,v.revision,v.head,v.tail,v.status,version(state)]);
   let digest=hash(["owner-audit-version-census-v1",anchor]);
   const counts=[];
   for(const kind of streams){
    const q=await db.collection(f.base+"/"+kind).get();
    const rows=q.docs.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    counts.push(rows.length);
    for(const s of rows)digest=hash([digest,kind,s.id,version(s)]);
   }
   return {anchor,digest,counts};
  }

  const f=await fixture(254,3);
  const expected=await independentDigest(f);
  const beforeSource=await f.entries.at(3)[0].get();
  assert.deepEqual(expected.counts,[254,254,254,3]);
  f.rollback(true);
  await assert.rejects(f.make().runOnce(f.ticket),/real-checkpoint-rollback/);
  assert.equal((await f.checkpoint.get()).exists,false);
  f.rollback(false);
  assert.equal((await f.make().runOnce(f.ticket)).status,"initialized");
  await f.make().runOnce(f.ticket);
  let saved=await f.checkpoint.get();
  assert.equal(saved.data().cursor,id(25));
  assert.equal(saved.data().counts[0],25);
  f.rollback(true);
  await assert.rejects(f.make().runOnce(f.ticket),/real-checkpoint-rollback/);
  same(saved,await f.checkpoint.get());f.rollback(false);
  await Promise.all([f.make().runOnce(f.ticket),f.make().runOnce(f.ticket)]);
  assert.equal((await f.checkpoint.get()).data().counts[0],75);
  console.log("AD5_18B_REAL_ROLLBACK_AND_CONCURRENCY_PASS");

  saved=await f.checkpoint.get();
  f.expire(true);
  await assert.rejects(f.make().runOnce(f.ticket),/cleanup-lease-lost/);
  f.expire(false);same(saved,await f.checkpoint.get());
  const next=await realLease().acquire(f.uid);assert.ok(next);
  assert.notEqual(next.id,f.ticket.id);
  await assert.rejects(f.make().runOnce(f.ticket),/cleanup-lease-lost/);
  await cleanup.set({enabled:false});
  await assert.rejects(f.make().runOnce(next),/cleanup-unavailable/);
  await cleanup.set({enabled:true});
  await f.admission.set({schemaVersion:1,active:[{id:"fixture-pending",admittedAtMs:1000}]});
  await assert.rejects(f.make().runOnce(next),/provider-drain-pending/);
  await f.admission.set({schemaVersion:1,active:[]});
  await scheduler.set({enabled:false});
  await assert.rejects(f.make().runOnce(next),/stale-acceptance-sweep/);
  await scheduler.set({enabled:true});
  same(saved,await f.checkpoint.get());
  console.log("AD5_18B_REAL_LEASE_FLAG_DRAIN_SWEEP_PASS");

  const result=await until(f,next,"historical-scans-matched");
  assert.deepEqual(result,{status:"historical-scans-matched",pass:2,stream:4,rowsObserved:765,
   semanticReplayVerified:false,pointInTimeVerified:false,deletionAuthorized:false});
  saved=await f.checkpoint.get();
  assert.equal(saved.data().anchor,expected.anchor);
  assert.equal(saved.data().digest,expected.digest);
  assert.deepEqual(saved.data().first,{digest:expected.digest,counts:expected.counts});
  assert.deepEqual(await independentDigest(f),expected);
  assert.equal(f.maxRows(),25);
  const q=f.queries();
  assert.deepEqual(await f.make().runOnce(next),result);
  assert.equal(f.queries(),q);same(saved,await f.checkpoint.get());
  same(beforeSource,await f.entries.at(3)[0].get());
  console.log("AD5_18B_REAL_PAGINATION_RESTART_PASS rows=765 maxBatch=25");

  const stale=await fixture(25,0);
  await stale.make().runOnce(stale.ticket);
  await stale.make().runOnce(stale.ticket);
  assert.equal((await stale.checkpoint.get()).data().cursor,id(25));
  await stale.make().runOnce(stale.ticket);
  assert.equal((await stale.checkpoint.get()).data().stream,1);
  await until(stale,stale.ticket,"first-scan-complete");
  const task=db.doc(stale.base+"/tasks/"+id(0)),old=await task.get();
  await task.set({opaque:true,changed:true});
  assert.ok(!old.updateTime.isEqual((await task.get()).updateTime));
  await assert.rejects(until(stale,stale.ticket,"historical-scans-matched"),/owner-audit-checkpoint-stale/);
  saved=await stale.checkpoint.get();
  await assert.rejects(stale.make().runOnce(stale.ticket),/owner-audit-checkpoint-stale/);
  same(saved,await stale.checkpoint.get());
  console.log("AD5_18B_REAL_VERSION_MISMATCH_PASS");

  // AD5.20b: recover a stale census without dropping source metadata.
  const staleMeta=await db.getAll(...stale.entries.map(e=>e[0]));
  const oldVersion=version(saved);
  stale.rollback(true);
  await assert.rejects(stale.make().restart(stale.ticket,oldVersion),/real-checkpoint-rollback/);
  same(saved,await stale.checkpoint.get());
  stale.rollback(false);
  const qBefore=stale.queries();
  const restarts=await Promise.allSettled([
   stale.make().restart(stale.ticket,oldVersion),
   stale.make().restart(stale.ticket,oldVersion)
  ]);
  assert.equal(restarts.filter(x=>x.status==="fulfilled").length,1);
  assert.equal(restarts.find(x=>x.status==="fulfilled").value.status,"checkpoint-restarted");
  assert.match(restarts.find(x=>x.status==="rejected").reason.message,/owner-audit-checkpoint-version-conflict/);
  assert.equal(stale.queries(),qBefore);
  const initial=await stale.checkpoint.get();
  assert.equal(initial.data().pass,1);
  assert.deepEqual(initial.data().counts,[0,0,0,0]);
  assert.equal(initial.data().first,null);
  assert.equal((await stale.make().restart(stale.ticket,version(initial))).status,"checkpoint-current");
  same(initial,await stale.checkpoint.get());
  console.log("AD5_20B_CHECKPOINT_REAL_CAS_ROLLBACK_NOOP_PASS");

  assert.equal((await until(stale,stale.ticket,"historical-scans-matched")).rowsObserved,75);
  const recensus=await stale.checkpoint.get();
  assert.equal(recensus.data().digest,(await independentDigest(stale)).digest);
  const staleMetaAfter=await db.getAll(...stale.entries.map(e=>e[0]));
  staleMeta.forEach((s,i)=>same(s,staleMetaAfter[i]));
  await assert.rejects(stale.make().restart(stale.ticket,oldVersion),/version-conflict/);
  await cleanup.set({enabled:false});
  await assert.rejects(stale.make().restart(stale.ticket,version(recensus)),/cleanup-unavailable/);
  await cleanup.set({enabled:true});
  same(recensus,await stale.checkpoint.get());
  console.log("AD5_20B_CHECKPOINT_REAL_RECENSUS_FENCE_PASS");

  const originalState=(await stale.state.get()).data();
  await stale.state.update({temporary:true});
  await stale.state.set(originalState);
  await assert.rejects(stale.make().runOnce(stale.ticket),/owner-audit-checkpoint-stale/);
  assert.equal((await stale.make().restart(stale.ticket,version(recensus))).status,"checkpoint-restarted");
  await until(stale,stale.ticket,"historical-scans-matched");
  const renewed=await stale.checkpoint.get();
  assert.equal(renewed.data().anchor,(await independentDigest(stale)).anchor);
  assert.notEqual(renewed.data().anchor,recensus.data().anchor);
  console.log("AD5_20B_CHECKPOINT_REAL_ANCHOR_RECOVERY_PASS");

  const bad=await fixture(3,0);
  await bad.make().runOnce(bad.ticket);
  saved=await bad.checkpoint.get();
  const extra=db.doc(bad.base+"/pages/"+id(4));
  await extra.create({opaque:true});
  await assert.rejects(bad.make().runOnce(bad.ticket),/invalid-owner-audit-checkpoint/);
  same(saved,await bad.checkpoint.get());
  await extra.delete();
  await db.doc(bad.base+"/pages/"+id(2)).delete();
  await assert.rejects(bad.make().runOnce(bad.ticket),/invalid-owner-audit-checkpoint/);
  same(saved,await bad.checkpoint.get());
  await bad.state.update({revision:4});
  await assert.rejects(bad.make().runOnce(bad.ticket),/owner-audit-checkpoint-stale/);
  same(saved,await bad.checkpoint.get());
  console.log("AD5_18B_REAL_MISSING_EXTRA_ANCHOR_PASS");
  const foreignAfter=await db.getAll(shared,foreign);
  foreignBefore.forEach((s,i)=>same(s,foreignAfter[i]));
  console.log("AD5_18B_REAL_FOREIGN_SHARED_PRESERVED");
  console.log("AD5_18B_REAL_SDK_CHECKPOINT_PASS");
 }finally{
  // Disposable isolated emulator only; no recursive deletion.
  try{await db.terminate();}finally{await deleteApp(app);}
 }
});
