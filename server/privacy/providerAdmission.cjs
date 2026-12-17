"use strict";
// A3.3 durable admission primitive. Isolated, explicit opt-in only.
// Never infer drain completion from a lease timeout: a crashed/paused worker
// or an upstream provider may still have received data. Manual reconciliation
// is required for ambiguous operations; no automatic cleanup or retry.
const {randomUUID}=require("node:crypto");
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");
const ROOT="_reflectAiPrivate/reflect-8fdc8/providerAdmissions";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const LIMIT=16;
function createProviderAdmission({db,projectId,locallyEnabled=false,clock=Date.now}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-provider-admission");
 if(!locallyEnabled)return null;
 const fence=createAccountRevocationFence({db,projectId,locallyEnabled:true});
 if(typeof db.runTransaction!=="function"||typeof clock!=="function")throw Error("unsafe-provider-admission");
 function ref(uid){if(typeof uid!=="string"||!ID.test(uid))throw Error("invalid-admission-scope");return db.doc(ROOT+"/"+uid);}
 function time(){const n=clock();if(!Number.isSafeInteger(n)||n<0)throw Error("invalid-admission-clock");return n;}
 function read(snap){
  if(snap?.exists===false)return [];
  const d=snap?.data?.();
  if(snap?.exists!==true||d?.schemaVersion!==1||!Array.isArray(d.active)||d.active.length>LIMIT||
   d.active.some(x=>!x||typeof x.id!=="string"||!ID.test(x.id)||!Number.isSafeInteger(x.admittedAtMs)||x.admittedAtMs<0)||
   new Set(d.active.map(x=>x.id)).size!==d.active.length)throw Error("invalid-admission-state");
  return d.active;
 }
 async function admit(uid,{exclusive=false}={}){
  if(typeof exclusive!=="boolean")throw Error("invalid-admission-scope");
  const target=ref(uid),id=randomUUID();
  await db.runTransaction(async tx=>{
   await fence.requireActive(tx,uid);
   const active=read(await tx.get(target));
   if(active.length>=(exclusive?1:LIMIT))throw Error("admission-capacity");
   tx.set(target,{schemaVersion:1,active:[...active,{id,admittedAtMs:time()}]});
  });
  return Object.freeze({uid,id});
 }
 async function release(ticket){
  const target=ref(ticket?.uid);
  if(typeof ticket?.id!=="string"||!ID.test(ticket.id))throw Error("invalid-admission-scope");
  // Settlement deliberately remains available after account revocation.
  return db.runTransaction(async tx=>{
   const active=read(await tx.get(target));
   if(!active.some(x=>x.id===ticket.id))return false;
   tx.set(target,{schemaVersion:1,active:active.filter(x=>x.id!==ticket.id)});
   return true;
  });
 }
 // The deletion coordinator MUST call this in its own transaction after
 // confirming an existing irreversible account marker. No time-based expiry.
 async function requireDrained(tx,uid){
  const target=ref(uid);
  const marker=await tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid));
  if(marker?.exists!==true)throw Error("account-not-revoked");
  if(read(await tx.get(target)).length!==0)throw Error("provider-drain-pending");
  return true;
 }
 // Trusted operational inspection only. An old ticket is not evidence of
 // completion. No public route, no mutation, no automatic release.
 async function inspectRevoked(uid){
  const target=ref(uid);
  return db.runTransaction(async tx=>{
   const marker=await tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid));
   if(marker?.exists!==true)throw Error("account-not-revoked");
   const active=read(await tx.get(target));
   return Object.freeze({status:active.length?"attention":"drained",pendingCount:active.length,
    tickets:Object.freeze(active.map(x=>Object.freeze({id:x.id,admittedAtMs:x.admittedAtMs})))});
  });
 }
 return Object.freeze({admit,release,requireDrained,inspectRevoked});
}
module.exports={createProviderAdmission,ROOT,LIMIT};
