"use strict";
// Isolated first destructive candidate: exact legacy acceptance collection only.
// Never marks an entire session or account complete.
const {createAccountCleanupLease}=require("./accountCleanupLease.cjs");
const {ROOT}=require("./accountDiscoveryCheckpoint.cjs");
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const LIMIT=25;
const FLAG="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/accountAcceptanceCleanup";
function createAccountAcceptanceCleanup(options={}){
 const lease=createAccountCleanupLease(options);
 if(!lease)return null;
 const {db}=options;
 if(typeof db.collection!=="function")throw Error("unsafe-acceptance-cleanup");
 async function runBatch(ticket,sessionId){
  if(typeof ticket?.uid!=="string"||!ID.test(ticket.uid)||typeof sessionId!=="string"||!ID.test(sessionId))throw Error("invalid-acceptance-scope");
  return db.runTransaction(tx=>processBatch(tx,ticket,sessionId));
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
   await lease.requireCurrent(tx,ticket);
   const count=page.docs.length;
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
  if(typeof ticket?.uid!=="string"||!ID.test(ticket.uid))throw Error("invalid-acceptance-scope");
  const uid=ticket.uid,base=ROOT+"/"+uid;
  const control=db.doc(base+"/control/acceptancePass");
  return db.runTransaction(async tx=>{
   const flag=await tx.get(db.doc(FLAG));
   if(flag.exists!==true||flag.data()?.enabled!==true)throw Error("acceptance-cleanup-disabled");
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
    return Object.freeze({status:"pass-observed-empty",visited:f.visited,deleted:0});
   }
   const doc=page.docs[0],sid=doc.id;
   if(typeof sid!=="string"||!ID.test(sid)||doc.ref?.path!==base+"/targets/"+sid||(f.after!==null&&sid<=f.after)||f.visited>=f.expected)
    throw Error("invalid-acceptance-target-page");
   const result=await processBatch(tx,ticket,sid,{ref:control,state:f});
   return Object.freeze({...result,visited:f.visited+(result.deleted===0?1:0)});
  });
 }
 return Object.freeze({runBatch,runNext});
}
module.exports={createAccountAcceptanceCleanup,FLAG,LIMIT};
