"use strict";
// Isolated first destructive candidate: exact legacy acceptance collection only.
// Never marks an entire session or account complete.
const {createAccountCleanupLease}=require("./accountCleanupLease.cjs");
const {ROOT}=require("./accountDiscoveryCheckpoint.cjs");
const {privateTurnProvenancePatch}=require("./provenanceRetention.cjs");
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const LIMIT=25;
const MAX_MANAGED_STEPS=10000,MAX_PASSES=3,PASS_DELAY_MS=60000;
const {MAX_FAILURES,readRetry,afterFailure,afterSuccess}=require("./provenanceRetentionRetry.cjs");
const FLAG="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/accountAcceptanceCleanup";
function createAccountAcceptanceCleanup(options={}){
 const lease=createAccountCleanupLease(options);
 if(!lease)return null;
 const {db,managedOnly=false,boundedCadence=false,turnScrubDeleteField=null}=options;
 if(turnScrubDeleteField!==null&&(typeof turnScrubDeleteField!=="function"||!managedOnly||!boundedCadence))throw Error("unsafe-account-turn-scrub");
 if(typeof boundedCadence!=="boolean"||(boundedCadence&&!managedOnly))throw Error("unsafe-acceptance-cleanup");
 if(typeof managedOnly!=="boolean")throw Error("unsafe-acceptance-cleanup");
 if(typeof db.collection!=="function")throw Error("unsafe-acceptance-cleanup");
 async function runBatch(ticket,sessionId){
  if(typeof ticket?.uid!=="string"||!ID.test(ticket.uid)||typeof sessionId!=="string"||!ID.test(sessionId))throw Error("invalid-acceptance-scope");
  return db.runTransaction(async tx=>{
   const retry=await tx.get(db.doc(ROOT+"/"+ticket.uid+"/control/acceptanceRetry"));
   if(retry.exists!==false)throw Error("acceptance-managed-attempt-required");
   return processBatch(tx,ticket,sessionId);
  });
 }
 async function processBatch(tx,ticket,sessionId,frontier=null){
  const uid=ticket.uid,base=ROOT+"/"+uid;
  const path="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sessionId+"/acceptances";
  const target=db.doc(base+"/targets/"+sessionId);
  const receipt=db.doc(base+"/acceptanceReceipts/"+sessionId);
   const flag=await tx.get(db.doc(FLAG));
   if(flag.exists!==true||flag.data()?.enabled!==true)throw Error("acceptance-cleanup-disabled");
   const snap=await tx.get(target),row=snap.data();
   if(snap.exists!==true||!row||Object.keys(row).length!==4||row.schemaVersion!==1||row.uid!==uid||row.stream!=="legacy-sessions"||row.sessionId!==sessionId)throw Error("invalid-acceptance-target");
   const saved=await tx.get(receipt);
   const initial={schemaVersion:1,uid,sessionId,batches:0,deleted:0,status:"pending"};
   const prior=saved.exists===false?initial:saved.data();
   if(typeof saved.exists!=="boolean"||!prior||Object.getPrototypeOf(prior)!==Object.prototype||Object.keys(prior).length!==6||prior.schemaVersion!==1||prior.uid!==uid||prior.sessionId!==sessionId||!Number.isSafeInteger(prior.batches)||prior.batches<0||!Number.isSafeInteger(prior.deleted)||prior.deleted<0||prior.deleted<prior.batches||prior.deleted>prior.batches*LIMIT||!["pending","direct-collection-empty"].includes(prior.status))throw Error("invalid-acceptance-receipt");
   const page=await tx.get(db.collection(path).orderBy("__name__").limit(LIMIT));
   if(!Array.isArray(page.docs)||page.docs.length>LIMIT||page.docs.some(d=>typeof d.id!=="string"||!ID.test(d.id)||d.ref?.path!==path+"/"+d.id)||new Set(page.docs.map(d=>d.id)).size!==page.docs.length)throw Error("invalid-acceptance-page");
   const count=page.docs.length;
   // Only the demo discovery composition opts in. Reuse the sealed target,
   // drained-account lease, managed retry and pass cadence; no public route.
   let turnPage=null,turnProgress=null,turnCursor=null;
   if(turnScrubDeleteField!==null&&count===0){
    if(!frontier)throw Error("account-turn-scrub-managed-only");
    turnCursor=db.doc(base+"/control/turnScrub");
    const savedCursor=await tx.get(turnCursor);
    turnProgress=savedCursor.exists===false?null:savedCursor.data();
    if(typeof savedCursor.exists!=="boolean"||(savedCursor.exists&&
      (!turnProgress||Object.keys(turnProgress).length!==4||turnProgress.schemaVersion!==1||
       turnProgress.uid!==uid||turnProgress.sessionId!==sessionId||
       typeof turnProgress.after!=="string"||!ID.test(turnProgress.after))))throw Error("invalid-account-turn-scrub-cursor");
    const turnPath=path.replace(/\/acceptances$/,"/turns");
    let q=db.collection(turnPath).orderBy("__name__");
    if(turnProgress)q=q.startAfter(turnProgress.after);
    turnPage=await tx.get(q.limit(LIMIT));
    if(!Array.isArray(turnPage.docs)||turnPage.docs.length>LIMIT)throw Error("invalid-account-turn-scrub-page");
    let previous=turnProgress?.after??null;
    for(const doc of turnPage.docs){
     if(typeof doc.id!=="string"||!ID.test(doc.id)||doc.ref?.path!==turnPath+"/"+doc.id||
        (previous!==null&&doc.id<=previous))throw Error("invalid-account-turn-scrub-page");
     previous=doc.id;
    }
   }
   await lease.requireCurrent(tx,ticket);
   if(turnPage){
    let scrubbed=0;
    for(const doc of turnPage.docs){
     const patch=privateTurnProvenancePatch(doc.data(),turnScrubDeleteField);
     if(Object.keys(patch).length){tx.update(doc.ref,patch);scrubbed++;}
    }
    if(turnPage.docs.length===LIMIT){
     tx.set(turnCursor,{schemaVersion:1,uid,sessionId,after:turnPage.docs.at(-1).id});
     return Object.freeze({deleted:0,status:"turn-page-scrubbed",scrubbed});
    }
    if(turnProgress)tx.delete(turnCursor);
    // Short page is only a scoped observation; future managed passes
    // revisit the collection. Never delete receipts or mark account complete.
   }
   // Recheck even a previously empty stream: late direct documents invalidate the observation.
   const next={...prior,batches:prior.batches+(count?1:0),deleted:prior.deleted+count,status:count?"pending":"direct-collection-empty"};
   if(!Number.isSafeInteger(next.batches)||!Number.isSafeInteger(next.deleted))throw Error("acceptance-receipt-overflow");
   for(const d of page.docs)tx.delete(db.doc(path+"/"+d.id));
   if(!saved.exists||count||prior.status!==next.status)tx.set(receipt,next);
   if(frontier&&count===0)tx.set(frontier.ref,{...frontier.state,after:sessionId,visited:frontier.state.visited+1});
   return Object.freeze({deleted:count,status:count?"batch-deleted":"direct-collection-empty"});
 }
 // Only scan a sealed discovery queue. One target and at most LIMIT deletes per transaction.
 // The cursor records a single pass, not a proof of erasure or permanent emptiness.
 async function runNext(ticket){
  return executeNext(ticket,false);
 }
 // Managed mode counts started attempts durably before execution. A crash leaves a
 // conservative backoff reservation; success clears it in the same transaction.
 async function runManaged(ticket){
  return executeNext(ticket,true);
 }
 async function executeNext(ticket,managed){
  if(typeof ticket?.uid!=="string"||!ID.test(ticket.uid))throw Error("invalid-acceptance-scope");
  const uid=ticket.uid,base=ROOT+"/"+uid;
  const control=db.doc(base+"/control/acceptancePass");
  const retryRef=db.doc(base+"/control/acceptanceRetry");
  const clock=options.clock||Date.now;
  const cadenceRef=db.doc(base+"/control/acceptanceCadence");
  async function readCadence(tx){
   const snap=await tx.get(cadenceRef);
   const v=snap.exists===false?{schemaVersion:1,uid,steps:0,passes:0,notBeforeMs:0}:snap.data();
   if(typeof snap.exists!=="boolean"||!v||Object.keys(v).length!==5||v.schemaVersion!==1||v.uid!==uid||!Number.isSafeInteger(v.steps)||v.steps<0||v.steps>MAX_MANAGED_STEPS||!Number.isSafeInteger(v.passes)||v.passes<0||v.passes>MAX_PASSES||v.passes>v.steps||!Number.isSafeInteger(v.notBeforeMs)||v.notBeforeMs<0)throw Error("invalid-acceptance-cadence");
   return v;
  }
  async function readState(tx){
   const snap=await tx.get(retryRef);
   if(snap.exists===false)return {schemaVersion:1,uid,sequence:0,retry:afterSuccess()};
   const v=snap.data();
   if(snap.exists!==true||!v||Object.keys(v).length!==4||v.schemaVersion!==1||v.uid!==uid||!Number.isSafeInteger(v.sequence)||v.sequence<1||!v.retry||Object.keys(v.retry).length!==2)throw Error("invalid-acceptance-retry");
   readRetry(v);return v;
  }
  let reserved=null;
  if(managed){
   const claim=await db.runTransaction(async tx=>{
    const flag=await tx.get(db.doc(FLAG));
    if(flag.exists!==true||flag.data()?.enabled!==true)throw Error("acceptance-cleanup-disabled");
    const state=await readState(tx),now=clock();
    if(!Number.isSafeInteger(now)||now<0)throw Error("invalid-acceptance-clock");
    await lease.requireCurrent(tx,ticket);
    if(state.retry.failures===MAX_FAILURES)return {status:"attention"};
    if(state.retry.notBeforeMs>now)return {status:"backoff",notBeforeMs:state.retry.notBeforeMs};
    const cadence=await readCadence(tx);
    if(!boundedCadence&&cadence.steps!==0)throw Error("acceptance-bounded-cadence-required");
    if(boundedCadence){
     if(cadence.steps>=MAX_MANAGED_STEPS||cadence.passes>=MAX_PASSES)return {status:"review-required"};
     if(cadence.notBeforeMs>now)return {status:"cadence-wait",notBeforeMs:cadence.notBeforeMs};
    }
    const sequence=state.sequence+1;
    if(!Number.isSafeInteger(sequence))throw Error("acceptance-retry-overflow");
    const next={...state,sequence,retry:afterFailure(state,now).retry};
    await lease.requireCurrent(tx,ticket);
    if(boundedCadence)tx.set(cadenceRef,{...cadence,steps:cadence.steps+1});
    tx.set(retryRef,next);return {sequence};
   });
   if(!Object.hasOwn(claim,"sequence"))return Object.freeze(claim);
   reserved=claim.sequence;
  }
  return db.runTransaction(async tx=>{
   const flag=await tx.get(db.doc(FLAG));
   if(flag.exists!==true||flag.data()?.enabled!==true)throw Error("acceptance-cleanup-disabled");
   const state=await readState(tx);
   if(managed?state.sequence!==reserved:state.sequence!==0)throw Error("acceptance-managed-attempt-required");
   const cadence=await readCadence(tx);
   if(!boundedCadence&&cadence.steps!==0)throw Error("acceptance-bounded-cadence-required");
   const settle=()=>{if(managed)tx.set(retryRef,{...state,retry:afterSuccess()});};
   const discovery=await tx.get(db.doc(base)),enqueue=await tx.get(db.doc(base+"/control/enqueue"));
   const p=discovery.data(),e=enqueue.data();
   if(discovery.exists!==true||enqueue.exists!==true||!p||!e||Object.keys(p).length!==7||Object.keys(e).length!==6||
    p.schemaVersion!==2||e.schemaVersion!==1||p.uid!==uid||e.uid!==uid||p.stream!=="legacy-sessions"||e.stream!==p.stream||
    p.status!=="exhausted"||p.pageToken!==null||!Number.isSafeInteger(p.revision)||p.revision<1||p.revision>10000||
    !Number.isSafeInteger(p.scanned)||p.scanned<0||p.scanned>p.revision*25||
    e.revision!==p.revision||e.seen!==p.scanned||!Number.isSafeInteger(e.unique)||e.unique<0||e.unique>e.seen)
     throw Error("acceptance-queue-not-sealed");
   const snap=await tx.get(control);
   const init={schemaVersion:1,uid,revision:p.revision,expected:e.unique,after:null,visited:0};
   const f=snap.exists===false?init:snap.data();
   if(typeof snap.exists!=="boolean"||!f||Object.keys(f).length!==6||f.schemaVersion!==1||f.uid!==uid||
    f.revision!==p.revision||f.expected!==e.unique||!Number.isSafeInteger(f.visited)||f.visited<0||f.visited>f.expected||
    (f.after!==null&&(typeof f.after!=="string"||!ID.test(f.after)))||(f.after===null)!==(f.visited===0))
     throw Error("invalid-acceptance-frontier");
   let query=db.collection(base+"/targets").orderBy("__name__");
   if(f.after!==null)query=query.startAfter(f.after);
   const page=await tx.get(query.limit(1));
   if(!Array.isArray(page.docs)||page.docs.length>1)throw Error("invalid-acceptance-target-page");
   if(page.docs.length===0){
    if(f.visited!==f.expected)throw Error("acceptance-target-count-mismatch");
    await lease.requireCurrent(tx,ticket);
    if(managed){
     const cycleRef=db.doc(base+"/control/acceptanceCycle"),cycle=await tx.get(cycleRef);
     const old=cycle.exists===false?{schemaVersion:1,uid,revision:p.revision,passes:0}:cycle.data();
     if(typeof cycle.exists!=="boolean"||!old||Object.keys(old).length!==4||old.schemaVersion!==1||old.uid!==uid||old.revision!==p.revision||!Number.isSafeInteger(old.passes)||old.passes<0||old.passes>=Number.MAX_SAFE_INTEGER)throw Error("invalid-acceptance-cycle");
     await lease.requireCurrent(tx,ticket);
     if(boundedCadence){
      const now=clock();
      if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+PASS_DELAY_MS)||cadence.passes>=MAX_PASSES)throw Error("invalid-acceptance-cadence");
      tx.set(cadenceRef,{...cadence,passes:cadence.passes+1,notBeforeMs:now+PASS_DELAY_MS});
     }
     tx.set(cycleRef,{...old,passes:old.passes+1});
     tx.set(control,init);
    }
    settle();
    return Object.freeze({status:"pass-observed-empty",visited:f.visited,deleted:0});
   }
   const doc=page.docs[0],sid=doc.id;
   if(typeof sid!=="string"||!ID.test(sid)||doc.ref?.path!==base+"/targets/"+sid||(f.after!==null&&sid<=f.after)||f.visited>=f.expected)
    throw Error("invalid-acceptance-target-page");
   const result=await processBatch(tx,ticket,sid,{ref:control,state:f});
   settle();
   return Object.freeze({...result,visited:f.visited+(result.status==="direct-collection-empty"?1:0)});
  });
 }
 return Object.freeze(managedOnly?{runManaged}:{runBatch,runNext,runManaged});
}
module.exports={createAccountAcceptanceCleanup,FLAG,LIMIT,MAX_MANAGED_STEPS,MAX_PASSES,PASS_DELAY_MS};
