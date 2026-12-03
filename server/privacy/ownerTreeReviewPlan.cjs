"use strict";

// AD5.15c.3a: immutable, non-executable demo review plan.
// No source mutation, public route or deletion authority.

const {createHash}=require("node:crypto");
const {isDeepStrictEqual:equal}=require("node:util");

const {
 ROOT:TRAVERSAL
}=require("./ownerTreeTraversal.cjs");

const {
 replayOwnerTreeMetadata,
 AUDIT_LIMIT
}=require("./ownerTreeAudit.cjs");

const {
 createAccountCleanupLease
}=require("./accountCleanupLease.cjs");

const PROJECT="demo-reflect-r139";

const ROOT=
 "_reflectAiPrivate/reflect-8fdc8/ownerTreeReviewPlans";

const MAX_PLAN_BYTES=256*1024;

const ROOTS=Object.freeze({
 owner:"artifacts/reflect-8fdc8/users",
 attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners",
 grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants"
});

const METADATA=Object.freeze([
 "tasks","pages","identities","tokens"
]);

function validId(value){
 return typeof value==="string"&&
  value.length>=1&&value.length<=128&&
  !/[^A-Za-z0-9_-]/.test(value);
}

// Canonical encoding independent of object key order.
// Only validated metadata and observation records are hashed.
function canonical(value){

 if(value===null||
    typeof value==="string"||
    typeof value==="boolean")
  return JSON.stringify(value);

 if(typeof value==="number"&&Number.isSafeInteger(value))
  return JSON.stringify(value);

 if(Array.isArray(value))
  return "["+Array.from(value,canonical).join(",")+"]";

 if(value&&Object.getPrototypeOf(value)===Object.prototype)
  return "{"+Object.keys(value).sort().map(key=>
   JSON.stringify(key)+":"+canonical(value[key])
  ).join(",")+"}";

 throw Error("invalid-owner-review-encoding");
}

function digest(value){
 return createHash("sha256")
  .update(canonical(value))
  .digest("hex");
}

function version(snapshot){

 const stamp=snapshot?.updateTime;

 if(
  !stamp||
  !Number.isSafeInteger(stamp.seconds)||
  stamp.seconds<0||
  !Number.isInteger(stamp.nanoseconds)||
  stamp.nanoseconds<0||
  stamp.nanoseconds>=1000000000
 )throw Error("invalid-owner-review-version");

 return {
  seconds:stamp.seconds,
  nanoseconds:stamp.nanoseconds
 };
}

function requireSnapshot(snapshot,path){

 if(
  typeof snapshot?.exists!=="boolean"||
  snapshot.ref?.path!==path
 )throw Error("invalid-owner-review-snapshot");
}

function createOwnerTreeReviewPlan({
 db,
 locallyEnabled=false,
 env=process.env,
 clock=Date.now,
 leaseMs=30000,
 sweepClaim=null
}={}){

 if(typeof locallyEnabled!=="boolean")
  throw Error("unsafe-owner-review-plan");

 if(!locallyEnabled)return null;

 function requireDemo(){

  if(
   db?.projectId!==PROJECT||
   typeof db.doc!=="function"||
   typeof db.collection!=="function"||
   typeof db.runTransaction!=="function"||
   env.GCLOUD_PROJECT!==PROJECT||
   env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||
   env.GOOGLE_APPLICATION_CREDENTIALS
  )throw Error("unsafe-owner-review-plan");
 }

 requireDemo();

 const facade={
  projectId:"reflect-ai-staging",
  doc:db.doc.bind(db),
  runTransaction:db.runTransaction.bind(db)
 };

 const lease=createAccountCleanupLease({
  db:facade,
  projectId:"reflect-ai-staging",
  locallyEnabled:true,
  clock,
  leaseMs,
  sweepClaim
 });

 async function readMetadata(tx,path){

  const query=db.collection(path)
   .limit(AUDIT_LIMIT+1);

  const result=await tx.get(query);

  if(!Array.isArray(result?.docs))
   throw Error("invalid-owner-review-metadata");

  if(result.docs.length>AUDIT_LIMIT)
   throw Error("owner-tree-audit-limit");

  const values=new Map();
  const observations=[];

  for(const snap of result.docs){

   if(
    typeof snap.id!=="string"||
    snap.id.length===0||
    snap.id.includes("/")||
    values.has(snap.id)
   )throw Error("invalid-owner-review-metadata");

   requireSnapshot(
    snap,path+"/"+snap.id
   );

   if(snap.exists!==true)
    throw Error("invalid-owner-review-metadata");

   const data=snap.data();

   values.set(snap.id,data);

   observations.push({
    id:snap.id,
    version:version(snap),
    data
   });
  }

  observations.sort(
   (a,b)=>a.id<b.id?-1:a.id>b.id?1:0
  );

  return {values,observations};
 }

 async function derive(tx,ticket){

  const base=TRAVERSAL+"/"+ticket.uid;

  const stateSnap=await tx.get(db.doc(base));

  requireSnapshot(stateSnap,base);

  if(stateSnap.exists!==true)
   throw Error("owner-tree-audit-not-ready");

  const state=stateSnap.data();

  if(
   state?.tail>AUDIT_LIMIT||
   state?.revision>AUDIT_LIMIT
  )throw Error("owner-tree-audit-limit");

  if(state?.status==="pending")
   throw Error("owner-tree-audit-not-ready");

  const metadata={};

  const observations={
   state:{
    data:state,
    version:version(stateSnap)
   }
  };

  for(const name of METADATA){

   const result=await readMetadata(
    tx,base+"/"+name
   );

   metadata[name]=result.values;
   observations[name]=result.observations;
  }

  // Reuse independently verified FIFO replay.
  // Do not trust a previously returned aggregate summary.
  const replay=replayOwnerTreeMetadata({
   uid:ticket.uid,
   state,
   ...metadata
  });

  const entries=[];

  for(const doc of replay.documents){

   const path=[
    ROOTS[doc.root],
    ticket.uid,
    ...doc.relativePath
   ].join("/");

   const snap=await tx.get(db.doc(path));

   requireSnapshot(snap,path);

   // Never call source snapshot.data().
   entries.push({
    root:doc.root,
    relativePath:[...doc.relativePath],
    disposition:doc.disposition,
    exists:snap.exists,
    version:snap.exists
     ?version(snap)
     :null
   });
  }

  const payload={
   schemaVersion:1,
   policyVersion:"a4-proposed-v1",
   uid:ticket.uid,
   status:"review-only",
   deletionAuthorized:false,
   traversalRevision:state.revision,
   taskCount:replay.taskCount,
   pageCount:replay.pageCount,
   metadataFingerprint:digest(observations),
   documentCount:entries.length,
   entries
  };

  const plan={
   ...payload,
   planFingerprint:digest(payload)
  };

  if(
   Buffer.byteLength(JSON.stringify(plan),"utf8")>
   MAX_PLAN_BYTES
  )throw Error("owner-review-plan-size-limit");

  return plan;
 }

 function summary(plan,status){

  const present=plan.entries.filter(
   entry=>entry.exists
  ).length;

  return Object.freeze({
   status,
   documentCount:plan.documentCount,
   present,
   absent:plan.documentCount-present,
   deletionAuthorized:false
  });
 }

 // Replacement is explicit, version-CAS guarded, and review-only.
 // Ordinary prepare/verify retain the original immutable semantics.
 async function run(input,allowCreate,expectedVersion=null){

  requireDemo();

  if(!validId(input?.uid)||!validId(input?.id))
   throw Error("invalid-owner-review-ticket");

  const ticket=Object.freeze({
   uid:input.uid,
   id:input.id
  });

  const replacement=expectedVersion!==null;
  if(replacement&&(!expectedVersion||Object.getPrototypeOf(expectedVersion)!==Object.prototype||
   Object.keys(expectedVersion).length!==2||
   !Number.isSafeInteger(expectedVersion.seconds)||expectedVersion.seconds<0||
   !Number.isInteger(expectedVersion.nanoseconds)||expectedVersion.nanoseconds<0||
   expectedVersion.nanoseconds>=1000000000))
   throw Error("invalid-owner-review-version");
  const expected=replacement?{seconds:expectedVersion.seconds,nanoseconds:expectedVersion.nanoseconds}:null;
  const targetPath=ROOT+"/"+ticket.uid;
  const target=db.doc(targetPath);

  return db.runTransaction(async tx=>{

   requireDemo();

   await lease.requireCurrent(tx,ticket);

   const plan=await derive(tx,ticket);

   const existing=await tx.get(target);

   requireSnapshot(existing,targetPath);

   if(replacement){
    if(!existing.exists)throw Error("owner-review-plan-not-ready");
    if(!equal(version(existing),expected))throw Error("owner-review-plan-version-conflict");
    const old=existing.data();
    // Never silently overwrite corrupt/escalated or foreign plan evidence.
    // The fingerprint detects inconsistency, not malicious Admin forgery.
    if(!old||Object.getPrototypeOf(old)!==Object.prototype||
     !equal(Object.keys(old).sort(),Object.keys(plan).sort())||
     old.schemaVersion!==1||old.policyVersion!=="a4-proposed-v1"||
     old.uid!==ticket.uid||old.status!=="review-only"||old.deletionAuthorized!==false||
     !Array.isArray(old.entries)||old.documentCount!==old.entries.length||
     Buffer.byteLength(JSON.stringify(old),"utf8")>MAX_PLAN_BYTES)
     throw Error("owner-review-plan-stale-or-corrupt");
    const {planFingerprint,...payload}=old;
    if(typeof planFingerprint!=="string"||digest(payload)!==planFingerprint)
     throw Error("owner-review-plan-stale-or-corrupt");
    await lease.requireCurrent(tx,ticket);requireDemo();
    if(equal(old,plan))return summary(plan,"plan-current");
    // Only the current review artifact is replaced; no old payload retained.
    tx.set(target,plan);
    return summary(plan,"plan-replaced");
   }

   if(existing.exists){

    // Exact comparison rejects changed observations,
    // unknown extra fields and tampered fingerprints.
    if(!equal(existing.data(),plan))
     throw Error("owner-review-plan-stale-or-corrupt");

   }else if(!allowCreate){

    throw Error("owner-review-plan-not-ready");
   }

   await lease.requireCurrent(tx,ticket);

   requireDemo();

   // All reads completed before the only permitted write.
   if(!existing.exists){

    tx.create(target,plan);

    return summary(plan,"plan-created");
   }

   return summary(plan,"plan-current");
  });
 }

 return Object.freeze({

  prepare(ticket){
   return run(ticket,true);
  },

  verify(ticket){
   return run(ticket,false);
  },

  replaceStale(ticket,expectedVersion){
   if(expectedVersion==null)throw Error("invalid-owner-review-version");
   return run(ticket,false,expectedVersion);
  }
 });
}

module.exports={
 createOwnerTreeReviewPlan,
 ROOT,
 MAX_PLAN_BYTES
};
