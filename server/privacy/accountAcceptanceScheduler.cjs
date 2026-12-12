"use strict";
// Isolated one-page scheduler. No timer, automatic registration or exposed job identity.
const {randomUUID}=require("node:crypto");
const {createAccountAcceptanceWorker,LIMIT}=require("./accountAcceptanceWorker.cjs");
const {FLAG:ACCEPTANCE,LIMIT:DELETE_LIMIT}=require("./accountAcceptanceCleanup.cjs");
const {FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {SWEEP_PATH,FLAG,blank,checkState}=require("./accountAcceptanceSweepFence.cjs");
const {validCursor}=require("./provenanceRetentionCursor.cjs");
const HEALTH=["busy","waitingDiscovery","discoveryAdvanced","enqueued","batchDeleted","targetObserved","passObserved","backoff","cadenceWait","attention","reviewRequired","invalidOrStorageFailure"];
const SWEEP_LEASE_MS=300000,POLL_DELAY_MS=30000;
function createAccountAcceptanceScheduler({db,projectId,locallyEnabled=false,clock=Date.now,leaseMs=30000,sweepLeaseMs=SWEEP_LEASE_MS,demoDiscovery=false,demoTurnScrub=false,demoDrain=false}={}){
 if(typeof locallyEnabled!=="boolean"||typeof demoDiscovery!=="boolean")throw Error("unsafe-acceptance-scheduler");
 if(!locallyEnabled)return null;
 if(!Number.isSafeInteger(sweepLeaseMs)||sweepLeaseMs<1000||sweepLeaseMs>900000)throw Error("unsafe-acceptance-scheduler");
 const opts={db,projectId,locallyEnabled,clock,leaseMs,demoDiscovery,demoTurnScrub,demoDrain};
 const healthKeys=[...HEALTH,...(demoTurnScrub?["turnPageScrubbed"]:[]),...(demoDrain?["waitingDrain","drainObserved"]:[])];
 // Validate trusted composition eagerly; no caller-injected executor.
 createAccountAcceptanceWorker(opts);
 const ref=db.doc(SWEEP_PATH);
 function time(){
  const now=clock();
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(now+Math.max(sweepLeaseMs,POLL_DELAY_MS)))throw Error("invalid-acceptance-scheduler-clock");
  return now;
 }
 async function enabled(tx){
  for(const path of [FLAG,CLEANUP,ACCEPTANCE]){
   const snap=await tx.get(db.doc(path));
   if(snap.exists!==true||snap.data()?.enabled!==true)return false;
  }
  return true;
 }
 async function load(tx,allowMissing){
  const snap=await tx.get(ref);
  return checkState(snap.exists===false&&allowMissing?blank():snap.exists===true?snap.data():null);
 }
 function validateBatch(batch,after){
  if(!batch||batch.status!=="scanned"||!Number.isSafeInteger(batch.scanned)||batch.scanned<0||batch.scanned>LIMIT||
   !Number.isSafeInteger(batch.deleted)||batch.deleted<0||!validCursor(batch.nextCursor)||
   (batch.scanned===LIMIT)!==(batch.nextCursor!==null)||
   (batch.nextCursor!==null&&after!==null&&Buffer.compare(Buffer.from(batch.nextCursor),Buffer.from(after))<=0)||
   !batch.health||!healthKeys.every(k=>Number.isSafeInteger(batch.health[k])&&batch.health[k]>=0&&batch.health[k]<=LIMIT)||
   healthKeys.reduce((n,k)=>n+batch.health[k],0)!==batch.scanned||
   batch.deleted<batch.health.batchDeleted||batch.deleted>batch.health.batchDeleted*DELETE_LIMIT)
    throw Error("invalid-acceptance-scheduler-batch");
  return Object.freeze({scanned:batch.scanned,deleted:batch.deleted,health:Object.freeze(Object.fromEntries(healthKeys.map(k=>[k,batch.health[k]])))});
 }
 async function runOnce(){
  const owner=randomUUID();
  let claim;
  try{
   claim=await db.runTransaction(async tx=>{
    if(!await enabled(tx))return {status:"disabled"};
    const state=await load(tx,true),now=time();
    if(state.leaseOwner!==null&&state.leaseUntilMs>now)return {status:"busy"};
    if(state.notBeforeMs>now)return {status:"cadence-wait",notBeforeMs:state.notBeforeMs};
    if(state.fence===Number.MAX_SAFE_INTEGER)throw Error("acceptance-scheduler-fence-exhausted");
    const fence=state.fence+1;
    tx.set(ref,{...state,fence,leaseOwner:owner,leaseUntilMs:now+sweepLeaseMs});
    return {fence,after:state.cursor};
   });
  }catch{throw Error("acceptance-scheduler-unavailable");}
  if(!Object.hasOwn(claim,"fence"))return Object.freeze(claim);
  let batch=null,summary=null;
  try{
   batch=await createAccountAcceptanceWorker({...opts,sweepClaim:{owner,fence:claim.fence}}).runPage({after:claim.after});
   if(batch.status==="scanned")summary=validateBatch(batch,claim.after);
   else if(batch.status!=="disabled")throw Error("invalid-acceptance-scheduler-batch");
  }catch{batch=null;summary=null;}
  try{
   const status=await db.runTransaction(async tx=>{
    const state=await load(tx,false),on=await enabled(tx),now=time();
    if(state.fence!==claim.fence||state.leaseOwner!==owner||state.leaseUntilMs<=now)return "stale";
    const processed=on&&summary!==null;
    tx.set(ref,{...state,cursor:processed?batch.nextCursor:state.cursor,leaseOwner:null,leaseUntilMs:0,notBeforeMs:now+POLL_DELAY_MS});
    return processed?"processed":!on||batch?.status==="disabled"?"disabled":"failed";
   });
   return Object.freeze(status==="processed"?{status,...summary}:{status});
  }catch{throw Error("acceptance-scheduler-unavailable");}
 }
 return Object.freeze({runOnce});
}
module.exports={createAccountAcceptanceScheduler,SWEEP_PATH,FLAG,SWEEP_LEASE_MS,POLL_DELAY_MS};
