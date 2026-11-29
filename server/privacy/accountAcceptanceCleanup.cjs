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
  const uid=ticket.uid,base=ROOT+"/"+uid;
  const path="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sessionId+"/acceptances";
  const target=db.doc(base+"/targets/"+sessionId);
  return db.runTransaction(async tx=>{
   const flag=await tx.get(db.doc(FLAG));
   if(flag.exists!==true||flag.data()?.enabled!==true)throw Error("acceptance-cleanup-disabled");
   const snap=await tx.get(target),row=snap.data();
   if(snap.exists!==true||!row||Object.keys(row).length!==4||row.schemaVersion!==1||row.uid!==uid||row.stream!=="legacy-sessions"||row.sessionId!==sessionId)throw Error("invalid-acceptance-target");
   const page=await tx.get(db.collection(path).orderBy("__name__").limit(LIMIT));
   if(!Array.isArray(page.docs)||page.docs.length>LIMIT||page.docs.some(d=>typeof d.id!=="string"||!ID.test(d.id)||d.ref?.path!==path+"/"+d.id)||new Set(page.docs.map(d=>d.id)).size!==page.docs.length)throw Error("invalid-acceptance-page");
   await lease.requireCurrent(tx,ticket);
   for(const d of page.docs)tx.delete(db.doc(path+"/"+d.id));
   return Object.freeze({deleted:page.docs.length,status:page.docs.length===0?"direct-collection-empty":"batch-deleted"});
  });
 }
 return Object.freeze({runBatch});
}
module.exports={createAccountAcceptanceCleanup,FLAG,LIMIT};
