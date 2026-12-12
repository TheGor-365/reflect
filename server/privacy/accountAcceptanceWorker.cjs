"use strict";
// Isolated trusted acceptance worker. No timer, HTTP route, credentials or live registration.
// Only the private deletion-job queue is scanned; owner data is addressed by validated job ID.
const {createAccountCleanupLease,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {createAccountDiscoveryCheckpoint}=require("./accountDiscoveryCheckpoint.cjs");
const {createAccountDiscoveryDriver}=require("./accountDiscoveryDriver.cjs");
const {createAccountAcceptanceCleanup,FLAG,LIMIT:DELETE_LIMIT}=require("./accountAcceptanceCleanup.cjs");
const {ROOT:JOBS,createAccountDrainCoordinator}=require("./accountDrainCoordinator.cjs");
const {validCursor}=require("./provenanceRetentionCursor.cjs");
const {validateClaim,requireSweep}=require("./accountAcceptanceSweepFence.cjs");
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const LIMIT=5;

// AD5.12d.1: acceptance-owned discovery must read the
// independent acceptance flag inside every transaction.
// Firestore transaction serialization protects the flag
// read together with checkpoint and enqueue writes.
//
// The underlying standalone discovery contract is unchanged.
function acceptanceDiscoveryDb(db){
 return {
  projectId:db.projectId,
  doc:db.doc.bind(db),

  runTransaction(fn){
   return db.runTransaction(async tx=>{
    const flag=await tx.get(db.doc(FLAG));

    if(flag?.exists!==true||
       flag.data()?.enabled!==true)
     throw Error("acceptance-discovery-disabled");

    return fn(tx);
   });
  }
 };
}
function createAccountAcceptanceWorker({db,projectId,locallyEnabled=false,clock=Date.now,leaseMs=30000,sweepClaim=null,demoDiscovery=false,demoTurnScrub=false,demoDrain=false}={}){
 if(typeof demoDrain!=="boolean"||(demoDrain&&(!demoTurnScrub||!demoDiscovery||projectId!=="demo-reflect-r139"||db?.projectId!==projectId)))throw Error("unsafe-account-demo-drain");
 if(typeof demoTurnScrub!=="boolean"||(demoTurnScrub&&(!demoDiscovery||projectId!=="demo-reflect-r139"||db?.projectId!==projectId)))throw Error("unsafe-account-turn-scrub");
 if(typeof demoDiscovery!=="boolean")
  throw Error("unsafe-acceptance-discovery");

 let driver=null;

 // AD5.12a: explicit demo-only composition.
 // Both checkpoint and REST adapter use the same demo project.
 if(demoDiscovery&&locallyEnabled===true){
  if(projectId!=="demo-reflect-r139"||
     db?.projectId!==projectId||
     typeof db.collection!=="function")
   throw Error("unsafe-acceptance-discovery");

  driver=createAccountDiscoveryDriver({
   db:acceptanceDiscoveryDb(db),
   locallyEnabled:true,
   clock,leaseMs,sweepClaim
  });

  db={
   projectId:"reflect-ai-staging",
   doc:db.doc.bind(db),
   collection:db.collection.bind(db),
   runTransaction:db.runTransaction.bind(db)
  };

  projectId="reflect-ai-staging";
 }

 const opts={db,projectId,locallyEnabled,clock,leaseMs,sweepClaim};
 const lease=createAccountCleanupLease(opts);
 if(!lease)return null;
 const sweep=sweepClaim===null?null:validateClaim(sweepClaim);
 // Reuse the existing drain transaction, fenced by the same scheduler
 // claim and cleanup flags. This step never starts cleanup or releases tickets.
 const drain=demoDrain?createAccountDrainCoordinator({db:{
  projectId,doc:db.doc.bind(db),
  runTransaction(fn){
   return db.runTransaction(async tx=>{
    for(const path of [FLAG,CLEANUP]){
     const flag=await tx.get(db.doc(path));
     if(flag.exists!==true||flag.data()?.enabled!==true)throw Error("account-demo-drain-disabled");
    }
    await requireSweep(tx,db,sweep,clock);
    return fn(tx);
   });
  }
 },projectId,locallyEnabled:true,clock}):null;
 const discovery=createAccountDiscoveryCheckpoint({
  ...opts,
  db:acceptanceDiscoveryDb(db)
 });
 const cleanup=createAccountAcceptanceCleanup({...opts,managedOnly:true,boundedCadence:true,
  ...(demoTurnScrub?{turnScrubDeleteField:()=>require('firebase-admin/firestore').FieldValue.delete()}:{})});
 async function runPage({after=null}={}){
  if(!validCursor(after))throw Error("invalid-acceptance-worker-cursor");
  let page;
  try{
   page=await db.runTransaction(async tx=>{
    const flag=await tx.get(db.doc(FLAG));
    if(flag.exists!==true||flag.data()?.enabled!==true)return null;
    const jobs=db.collection(JOBS);
    let query=(demoDrain?jobs:jobs.where("status","==","drained")).orderBy("__name__");
    if(after!==null)query=query.startAfter(after);
    const result=await tx.get(query.limit(LIMIT));
    await requireSweep(tx,db,sweep,clock);
    return result;
   });
  }catch{throw Error("acceptance-worker-unavailable");}
  const health={busy:0,waitingDiscovery:0,discoveryAdvanced:0,enqueued:0,batchDeleted:0,targetObserved:0,passObserved:0,backoff:0,cadenceWait:0,attention:0,reviewRequired:0,invalidOrStorageFailure:0};
  if(demoTurnScrub)health.turnPageScrubbed=0;
  if(demoDrain){health.waitingDrain=0;health.drainObserved=0;}
  if(page===null)return Object.freeze({status:"disabled",scanned:0,deleted:0,nextCursor:after,health:Object.freeze(health)});
  if(!Array.isArray(page.docs)||page.docs.length>LIMIT)throw Error("acceptance-worker-invalid-page");
  let previous=after;
  for(const snap of page.docs){
   if(typeof snap.id!=="string"||!validCursor(snap.id)||snap.ref?.path!==JOBS+"/"+snap.id||
      (previous!==null&&Buffer.compare(Buffer.from(snap.id),Buffer.from(previous))<=0))throw Error("acceptance-worker-invalid-page");
   previous=snap.id;
  }
  let deleted=0;
  for(const snap of page.docs){
   try{
    const uid=snap.id,row=snap.data();
    if(!ID.test(uid)||!row||row.schemaVersion!==1||row.uid!==uid||
       !Number.isSafeInteger(row.createdAtMs)||row.createdAtMs<0)throw Error("invalid-job");
    if(row.status==="waiting-drain"&&demoDrain){
     if(Object.keys(row).length!==4||Object.hasOwn(row,"drainedAtMs"))throw Error("invalid-job");
     const result=await drain.advance(uid);
     if(!["waiting-drain","drained"].includes(result?.status))throw Error("invalid-drain-result");
     health[result.status==="waiting-drain"?"waitingDrain":"drainObserved"]++;
     continue;
    }
    if(Object.keys(row).length!==5||row.status!=="drained"||
       !Number.isSafeInteger(row.drainedAtMs)||row.drainedAtMs<row.createdAtMs)throw Error("invalid-job");
    const ticket=await lease.acquire(uid);
    if(!ticket){health.busy++;continue;}
    const checkpoint=await discovery.load(ticket);
    if(checkpoint.status!=="exhausted"){
     if(!driver){
      health.waitingDiscovery++;
      continue;
     }

     const advanced=await driver.runOnce(ticket);

     if(!["page-advanced","stream-exhausted"].includes(advanced.status)||
        advanced.revision!==checkpoint.revision+1||
        !Number.isSafeInteger(advanced.scanned)||
        advanced.scanned<checkpoint.scanned||
        advanced.scanned>checkpoint.scanned+25)
      throw Error("invalid-worker-discovery-result");

     health.discoveryAdvanced++;

     // A discovery step never performs enqueue or deletion.
     continue;
    }
    // Enqueue at most one immutable discovery page; never spend deletion retry on unfinished discovery.
    const queued=await discovery.enqueueNext(ticket);
    if(queued.status==="page-enqueued"){health.enqueued++;continue;}
    if(queued.status!=="stream-enqueued")throw Error("invalid-enqueue-result");
    const result=await cleanup.runManaged(ticket);
    const keys={"turn-page-scrubbed":"turnPageScrubbed","batch-deleted":"batchDeleted","direct-collection-empty":"targetObserved","pass-observed-empty":"passObserved",backoff:"backoff","cadence-wait":"cadenceWait",attention:"attention","review-required":"reviewRequired"};
    const key=Object.hasOwn(keys,result.status)?keys[result.status]:null;
    if(!key||(key==="turnPageScrubbed"&&(!demoTurnScrub||result.deleted!==0||!Number.isSafeInteger(result.scrubbed)||result.scrubbed<0||result.scrubbed>DELETE_LIMIT)))throw Error("invalid-worker-result");
    if(key==="batchDeleted"){
     if(!Number.isSafeInteger(result.deleted)||result.deleted<1||result.deleted>DELETE_LIMIT)throw Error("invalid-worker-result");
     deleted+=result.deleted;
    }
    health[key]++;
   }catch{health.invalidOrStorageFailure++;}
  }
  return Object.freeze({status:"scanned",scanned:page.docs.length,deleted,nextCursor:page.docs.length===LIMIT?previous:null,health:Object.freeze(health)});
 }
 // nextCursor is private scheduling metadata, not public diagnostics.
 return Object.freeze({runPage});
}
module.exports={createAccountAcceptanceWorker,LIMIT};
