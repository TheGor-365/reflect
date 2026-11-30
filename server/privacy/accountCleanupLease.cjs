"use strict";
// AD5.1: isolated cleanup lease only. No deletion, scheduler or public route.
// Separate document preserves the strict AD4 marker/job schema.
const {randomUUID}=require("node:crypto");
const {validateClaim,requireSweep}=require("./accountAcceptanceSweepFence.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {createProviderAdmission}=require("./providerAdmission.cjs");
const ROOT="_reflectAiPrivate/reflect-8fdc8/accountCleanupLeases";
const FLAG="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/accountCleanup";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const timeOk=n=>Number.isSafeInteger(n)&&n>=0;
const exact=(v,keys)=>v!==null&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function createAccountCleanupLease({db,projectId,locallyEnabled=false,clock=Date.now,leaseMs=30000,sweepClaim=null}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-cleanup-lease");
 if(!locallyEnabled)return null;
 if(!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>60000||typeof clock!=="function")throw Error("unsafe-cleanup-lease");
 const sweep=sweepClaim===null?null:validateClaim(sweepClaim);
 const admission=createProviderAdmission({db,projectId,locallyEnabled:true,clock});
 function time(){const now=clock();if(!timeOk(now)||!timeOk(now+leaseMs))throw Error("invalid-cleanup-clock");return now;}
 function ref(uid){if(typeof uid!=="string"||!ID.test(uid))throw Error("invalid-cleanup-scope");return db.doc(ROOT+"/"+uid);}
 async function read(tx,uid){
  const flag=await tx.get(db.doc(FLAG));
  if(flag?.exists!==true||flag.data()?.enabled!==true)throw Error("cleanup-unavailable");
  const marker=await tx.get(db.doc(MARKERS+"/"+uid)),job=await tx.get(db.doc(JOBS+"/"+uid));
  const m=marker.data(),j=job.data();
  if(marker.exists!==true||job.exists!==true||!exact(m,["schemaVersion","uid","revokedAtMs"])||m.schemaVersion!==1||m.uid!==uid||!timeOk(m.revokedAtMs)||
   !exact(j,["schemaVersion","uid","createdAtMs","status","drainedAtMs"])||j.schemaVersion!==1||j.uid!==uid||j.createdAtMs!==m.revokedAtMs||j.status!=="drained"||!timeOk(j.drainedAtMs)||j.drainedAtMs<j.createdAtMs)throw Error("invalid-cleanup-job");
  await admission.requireDrained(tx,uid);
  const snap=await tx.get(ref(uid));
  await requireSweep(tx,db,sweep,clock);
  const now=time();
  if(now<j.drainedAtMs)throw Error("invalid-cleanup-clock");
  if(snap.exists===false)return {now,lease:null};
  const l=snap.data();
  if(snap.exists!==true||!exact(l,["schemaVersion","uid","id","issuedAtMs","expiresAtMs"])||l.schemaVersion!==1||l.uid!==uid||typeof l.id!=="string"||!ID.test(l.id)||!timeOk(l.issuedAtMs)||!timeOk(l.expiresAtMs)||l.expiresAtMs-l.issuedAtMs<1000||l.expiresAtMs-l.issuedAtMs>60000||now<l.issuedAtMs)throw Error("invalid-cleanup-lease");
  return {now,lease:l};
 }
 async function acquire(uid){
  const target=ref(uid),id=randomUUID();
  return db.runTransaction(async tx=>{
   const {now,lease}=await read(tx,uid);
   if(lease&&now<lease.expiresAtMs)return null;
   tx.set(target,{schemaVersion:1,uid,id,issuedAtMs:now,expiresAtMs:now+leaseMs});
   return Object.freeze({uid,id});
  });
 }
 async function requireCurrent(tx,ticket){
  ref(ticket?.uid);
  if(typeof ticket?.id!=="string"||!ID.test(ticket.id))throw Error("invalid-cleanup-scope");
  const {now,lease}=await read(tx,ticket.uid);
  if(!lease||lease.id!==ticket.id||now>=lease.expiresAtMs)throw Error("cleanup-lease-lost");
  return true;
 }
 return Object.freeze({acquire,requireCurrent});
}
module.exports={createAccountCleanupLease,ROOT,FLAG};
