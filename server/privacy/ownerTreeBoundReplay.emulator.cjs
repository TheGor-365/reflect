"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
const PROJECT="demo-reflect-r139";
if(process.env.GCLOUD_PROJECT!==PROJECT||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createOwnerTreeBoundReplay}=require("./ownerTreeBoundReplay.cjs");
const {createOwnerTreeAuditCheckpoint,ROOT:CHECKPOINTS,BATCH}=require("./ownerTreeAuditCheckpoint.cjs");
const {ROOT:TRAVERSAL}=require("./ownerTreeTraversal.cjs");
const {createAccountCleanupLease,ROOT:LEASES,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const {FLAG:SCHEDULER,SWEEP_PATH}=require("./accountAcceptanceSweepFence.cjs");
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const id=n=>String(n).padStart(5,"0");
const streams=["pages","tasks","identities","tokens"];
const sourceRoots={owner:"artifacts/reflect-8fdc8/users",attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners",
 grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants"};
function same(a,b){
 assert.equal(a.ref.path,b.ref.path);assert.equal(a.exists,b.exists);
 if(a.exists){assert.deepEqual(a.data(),b.data());assert.ok(a.updateTime.isEqual(b.updateTime));}
}

test("AD5.19b real SDK version-bound semantic replay and stale rejection",{timeout:300000},async()=>{
 const app=initializeApp({projectId:PROJECT},"bound-"+randomUUID()),db=getFirestore(app);
 try{
  assert.equal(db.projectId,PROJECT);
  let now=10000;
  const claim={owner:randomUUID(),fence:1};
  const cleanup=db.doc(CLEANUP),scheduler=db.doc(SCHEDULER),sweep=db.doc(SWEEP_PATH);
  await cleanup.create({enabled:true});await scheduler.create({enabled:true});
  await sweep.create({schemaVersion:1,cursor:null,fence:1,leaseOwner:claim.owner,leaseUntilMs:1000000,notBeforeMs:0});
  const foreign=db.doc("artifacts/reflect-8fdc8/users/foreign-"+randomUUID()+"/goals/g1");
  const shared=db.doc("_reflectAiPrivate/reflect-8fdc8/globalDays/"+randomUUID());
  await foreign.create({synthetic:true});await shared.create({synthetic:true});
  const foreignBefore=await db.getAll(foreign,shared);
  const opts={db,locallyEnabled:true,clock:()=>now,leaseMs:1000,sweepClaim:claim};
  const lease=createAccountCleanupLease({...opts,projectId:"reflect-ai-staging",
   db:{projectId:"reflect-ai-staging",doc:db.doc.bind(db),runTransaction:db.runTransaction.bind(db)}});

  // Independent, valid synthetic FIFO fixture. No traversal REST acquisition
  // or user payload inspection is claimed by this integration gate.
  async function fixture(width){
   const uid="bound-"+randomUUID(),base=TRAVERSAL+"/"+uid,queue=[],entries=[];
   const state=db.doc(base),checkpoint=db.doc(CHECKPOINTS+"/"+uid);
   const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),admission=db.doc(ADMISSIONS+"/"+uid);
   const source=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/g0");
   function put(path,value){entries.push([db.doc(path),value]);}
   function add(root,path){
    const identity={schemaVersion:1,uid,index:queue.length,root,relativePath:path};
    queue.push({...identity,pageToken:null});
    put(base+"/identities/"+hash([root,path]),identity);
   }
   for(const root of ["owner","attempts","grants"])add(root,[]);
   let revision=0;
   for(let head=0;head<queue.length;head++){
    const task=queue[head];
    const children=task.root==="owner"&&task.relativePath.length===0?["goals"]:
     task.root==="owner"&&task.relativePath.length===1?Array.from({length:width},(_,i)=>"g"+i):[];
    let offset=0;
    do{
     const ids=children.slice(offset,offset+25),next=offset+25<children.length?"page-"+(offset+25):null;
     revision++;
     put(base+"/pages/"+id(revision),{schemaVersion:1,uid,revision,taskIndex:head,
      root:task.root,relativePath:task.relativePath,kind:task.relativePath.length%2===0?"collections":"documents",
      pageToken:task.pageToken,ids,nextPageToken:next});
     for(const child of ids)add(task.root,[...task.relativePath,child]);
     if(next!==null){
      put(base+"/tokens/"+hash([head,next]),{schemaVersion:1,uid,index:head,tokenDigest:hash(next)});
      task.pageToken=next;
     }
     offset+=25;
    }while(offset<children.length);
    put(base+"/tasks/"+id(head),task);
   }
   put(base,{schemaVersion:1,uid,revision,head:queue.length,tail:queue.length,status:"traversal-exhausted"});
   put(marker.path,{schemaVersion:1,uid,revokedAtMs:1000});
   put(job.path,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
   put(source.path,{synthetic:true,payload:"not inspected"});
   for(let i=0;i<entries.length;i+=200){
    const batch=db.batch();
    for(const [ref,data] of entries.slice(i,i+200))batch.create(ref,data);
    await batch.commit();
   }
   const ticket=await lease.acquire(uid);assert.ok(ticket);
   const sourcePaths=new Set(queue.filter(t=>t.relativePath.length%2===0)
    .map(t=>[sourceRoots[t.root],uid,...t.relativePath].join("/")));
   let queries=0,maxRows=0,afterQuery=null,expire=false;
   let sourceReads=0,maxSourceReads=0,committedSourceReads=0,afterSource=null;
   const tagged=new WeakSet();
   // Instrument genuine SDK transactions; no candidate write method exists.
   const facade={projectId:PROJECT,
    doc(path){
     assert.ok([base,checkpoint.path,marker.path,job.path,admission.path,CLEANUP,SCHEDULER,SWEEP_PATH,LEASES+"/"+uid].includes(path)||sourcePaths.has(path));
     return db.doc(path);
    },
    collection(path){
     assert.ok(streams.some(k=>path===base+"/"+k));
     return {orderBy(field){
      assert.equal(field,"__name__");let query=db.collection(path).orderBy(field);
      return {startAfter(cursor){query=query.startAfter(cursor);return this;},
       limit(n){assert.equal(n,BATCH);query=query.limit(n);tagged.add(query);return query;}};
     }};
    },
    async runTransaction(fn){
     let queried=false,sourceCount=0;
     const result=await db.runTransaction(async tx=>{
      let count=0;
      sourceCount=0;
      return fn({async get(ref){
       const s=await tx.get(ref);
       if(sourcePaths.has(ref.path)){
        assert.ok(++sourceCount<=BATCH);
        sourceReads++;maxSourceReads=Math.max(maxSourceReads,sourceCount);
        if(expire)now+=1000;
        return {exists:s.exists,ref:s.ref,updateTime:s.updateTime,
         data(){throw Error("source payload read forbidden");}};
       }
       if(tagged.has(ref)){
        assert.equal(++count,1);queries++;queried=true;
        assert.ok(s.docs.length<=25);maxRows=Math.max(maxRows,s.docs.length);
        if(expire)now+=1000;
       }
       return s;
      }});
     });
     // Deterministic mutation after committed batch, outside transaction locks.
     if(queried&&afterQuery){const hook=afterQuery;afterQuery=null;await hook();}
     committedSourceReads+=sourceCount;
     if(sourceCount&&afterSource)await afterSource(committedSourceReads);
     return result;
    }};
   const make=()=>createOwnerTreeBoundReplay({...opts,db:facade});
   async function census(){
    const api=createOwnerTreeAuditCheckpoint(opts);
    for(let i=0;i<200;i++)if((await api.runOnce(ticket)).status==="historical-scans-matched")return;
    throw Error("census not complete");
   }
   return {uid,base,state,checkpoint,admission,source,entries,ticket,make,census,
    queries:()=>queries,maxRows:()=>maxRows,hook:v=>{afterQuery=v;},expire:v=>{expire=v;},
    sourceReads:()=>sourceReads,committedSourceReads:()=>committedSourceReads,
    maxSourceReads:()=>maxSourceReads,sourcePaths,sourceHook:v=>{afterSource=v;}};
  }

  const f=await fixture(250);
  await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-not-ready/);
  await f.census();
  const refs=[...f.entries.map(e=>e[0]),f.checkpoint];
  // Test-side evidence reads only, outside the candidate's bounded adapter.
  async function inspect(){
   const result=[];
   for(let i=0;i<refs.length;i+=100)result.push(...await db.getAll(...refs.slice(i,i+100)));
   return result;
  }
  const before=await inspect();
  const result=await f.make().verify(f.ticket);
  assert.equal(result.status,"version-bound-metadata-replayed");
  for(const [k,v] of Object.entries({taskCount:254,pageCount:263,tokenCount:9,documentCount:253,
   rowsObserved:780,batches:34,metadataVersionMatch:true,semanticReplayVerified:true,
   pointInTimeVerified:false,deletionAuthorized:false}))assert.equal(result[k],v,k);
  assert.equal(result.dispositions["delete-candidate"],250);
  assert.equal(f.maxRows(),25);assert.equal(f.queries(),34);
  assert.ok(!JSON.stringify(result).includes(f.uid));
  const second=await f.make().verify(f.ticket);assert.deepEqual(second,result);
  const after=await inspect();before.forEach((s,i)=>same(s,after[i]));
  console.log("AD5_19B_REAL_BOUND_REPLAY_PASS rows=780 batches=34 maxBatch=25");
  console.log("AD5_19B_REAL_READ_ONLY_RESTART_PASS");

  // AD5.21b: exact large synthetic metadata fixture, actual source snapshots.
  assert.equal(f.sourceReads(),0);
  const root=db.doc(sourceRoots.owner+"/"+f.uid);
  const goal=i=>db.doc(root.path+"/goals/g"+i);
  const batch=db.batch();
  batch.create(root,{synthetic:true});
  for(let i=1;i<125;i++)batch.create(goal(i),{synthetic:true});
  await batch.commit();
  const sourceRefs=[...f.sourcePaths].map(p=>db.doc(p));
  async function inspectSources(){
   const result=[];
   for(let i=0;i<sourceRefs.length;i+=100)result.push(...await db.getAll(...sourceRefs.slice(i,i+100)));
   return result;
  }
  const sourceBefore=await inspectSources(),metaBefore=await inspect();
  const observed=await f.make().observeSources(f.ticket);
  for(const [k,v] of Object.entries({status:"version-bound-source-observations-matched",
   documentCount:253,present:126,absent:127,sourceBatches:22,sourceObservationsMatched:true,
   metadataVersionMatch:true,semanticReplayVerified:true,pointInTimeVerified:false,deletionAuthorized:false}))
   assert.equal(observed[k],v,k);
  assert.deepEqual(observed.sourceDispositions["delete-candidate"],{present:125,absent:125});
  assert.deepEqual(observed.sourceDispositions["root-review"],{present:1,absent:2});
  assert.equal(f.committedSourceReads(),506);assert.equal(f.maxSourceReads(),25);
  assert.ok(!JSON.stringify(observed).includes(f.uid));
  const sourceAfter=await inspectSources();sourceBefore.forEach((v,i)=>same(v,sourceAfter[i]));
  console.log("AD5_21B_REAL_LARGE_SOURCE_OBSERVATIONS_PASS docs=253 present=126 absent=127 reads=506 batches=22");
  const metaAfter=await inspect();metaBefore.forEach((v,i)=>same(v,metaAfter[i]));
  console.log("AD5_21B_REAL_READ_ONLY_PRESERVATION_PASS");

  // Valid metadata restored after a change still carries a different version.
  const task=db.doc(f.base+"/tasks/"+id(0)),old=await task.get();
  await task.set({...old.data(),temporary:true});await task.set(old.data());
  assert.ok(!old.updateTime.isEqual((await task.get()).updateTime));
  await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-stale/);
  same(before.at(-1),await f.checkpoint.get());
  console.log("AD5_19B_REAL_VERSION_DIGEST_MISMATCH_PASS");
  const sourceReadBaseline=f.sourceReads();
  await assert.rejects(f.make().observeSources(f.ticket),/owner-bound-replay-stale/);
  assert.equal(f.sourceReads(),sourceReadBaseline);
  console.log("AD5_21B_REAL_STALE_METADATA_NO_SOURCE_READ_PASS");

  const bad=await fixture(3);
  const page=db.doc(bad.base+"/pages/"+id(1));
  await page.update({uid:"foreign"});
  await bad.census();
  await assert.rejects(bad.make().verify(bad.ticket),/invalid-owner-tree-stream-audit/);
  console.log("AD5_19B_REAL_CORRUPT_SEMANTICS_DENIED");
  await assert.rejects(bad.make().observeSources(bad.ticket),/invalid-owner-tree-stream-audit/);
  assert.equal(bad.sourceReads(),0);

  const changing=await fixture(3);await changing.census();
  const existing=changing.source,missing=db.doc(sourceRoots.owner+"/"+changing.uid+"/goals/g1");
  for(const mutate of [
   ()=>missing.create({synthetic:true}),
   ()=>missing.delete(),
   async()=>{const old=await existing.get();await existing.update({temporary:true});await existing.set(old.data());
    assert.ok(!old.updateTime.isEqual((await existing.get()).updateTime));}
  ]){
   const boundary=changing.committedSourceReads()+changing.sourcePaths.size;
   changing.sourceHook(async n=>{if(n===boundary){changing.sourceHook(null);await mutate();}});
   await assert.rejects(changing.make().observeSources(changing.ticket),/owner-source-observations-stale/);
   changing.sourceHook(null);
  }
  console.log("AD5_21B_REAL_SOURCE_PRESENCE_VERSION_MISMATCH_PASS");

  const sourceFence=await fixture(3);await sourceFence.census();
  const fenceSaved=await sourceFence.checkpoint.get();
  for(const [mutate,restore,error] of [
   [()=>cleanup.set({enabled:false}),()=>cleanup.set({enabled:true}),/cleanup-unavailable/],
   [()=>sourceFence.admission.set({schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]}),
    ()=>sourceFence.admission.set({schemaVersion:1,active:[]}),/provider-drain-pending/],
   [()=>scheduler.set({enabled:false}),()=>scheduler.set({enabled:true}),/stale-acceptance-sweep/]
  ]){
   sourceFence.sourceHook(async()=>{sourceFence.sourceHook(null);await mutate();});
   await assert.rejects(sourceFence.make().observeSources(sourceFence.ticket),error);
   await restore();same(fenceSaved,await sourceFence.checkpoint.get());
  }
  sourceFence.sourceHook(async()=>{
   sourceFence.sourceHook(null);
   const old=(await sourceFence.checkpoint.get()).data();
   await sourceFence.checkpoint.update({temporary:true});
   await sourceFence.checkpoint.set(old);
  });
  await assert.rejects(sourceFence.make().observeSources(sourceFence.ticket),/owner-bound-replay-stale/);
  console.log("AD5_21B_REAL_SOURCE_PHASE_FENCES_PASS");

  const stale=await fixture(30);await stale.census();
  for(const ref of [stale.checkpoint,stale.state]){
   const original=(await ref.get()).data();
   stale.hook(async()=>{await ref.set({...original,temporary:true});await ref.set(original);});
   await assert.rejects(stale.make().verify(stale.ticket),/owner-bound-replay-stale/);
  }
  console.log("AD5_19B_REAL_PINNED_VERSION_CHANGE_DENIED");

  const fenced=await fixture(3);await fenced.census();
  const saved=await fenced.checkpoint.get();
  for(const [ref,value,error] of [
   [cleanup,{enabled:false},/cleanup-unavailable/],
   [fenced.admission,{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]},/provider-drain-pending/],
   [scheduler,{enabled:false},/stale-acceptance-sweep/]
  ]){
   fenced.hook(()=>ref.set(value));
   await assert.rejects(fenced.make().verify(fenced.ticket),error);
   if(ref===fenced.admission)await ref.set({schemaVersion:1,active:[]});
   else await ref.set({enabled:true});
  }
  fenced.expire(true);
  await assert.rejects(fenced.make().verify(fenced.ticket),/cleanup-lease-lost/);
  fenced.expire(false);
  same(saved,await fenced.checkpoint.get());
  console.log("AD5_19B_REAL_LEASE_FLAG_DRAIN_SWEEP_DENIED");
  const foreignAfter=await db.getAll(foreign,shared);
  foreignBefore.forEach((s,i)=>same(s,foreignAfter[i]));
  console.log("AD5_19B_REAL_FOREIGN_SHARED_PRESERVED");
  console.log("AD5_21B_REAL_SOURCE_OBSERVATIONS_SDK_PASS");
  console.log("AD5_19B_REAL_SDK_BOUND_REPLAY_PASS");
 }finally{try{await db.terminate();}finally{await deleteApp(app);}}
});
