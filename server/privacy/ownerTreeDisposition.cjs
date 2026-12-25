"use strict";

// AD5.15a: proposed dispositions, not deletion authorization.
// Pure path classification and demo-only root presence inspection.
// Never mutate source data or infer complete erasure.

const {
 createAccountCleanupLease
}=require("./accountCleanupLease.cjs");

const {
 MAX_RELATIVE_SEGMENTS
}=require("./ownerTreePageAdapter.cjs");

const PROJECT="demo-reflect-r139";

const ROOTS=Object.freeze({
 owner:"artifacts/reflect-8fdc8/users",
 attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners",
 grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants"
});

const ROOT_NAMES=Object.freeze(
 Object.keys(ROOTS)
);

const DIRECT_OWNER=Object.freeze([
 "sessions",
 "goals",
 "diaryNotes",
 "moods"
]);

const DISPOSITIONS=Object.freeze([
 "delete-candidate",
 "coordinate",
 "policy-review",
 "root-review",
 "unknown-blocked"
]);

function validId(value){
 return typeof value==="string"&&
  value.length>=1&&value.length<=128&&
  !/[^A-Za-z0-9_-]/.test(value);
}

function validPath(value){
 return Array.isArray(value)&&
  value.length<=MAX_RELATIVE_SEGMENTS&&
  value.length%2===0&&
  Array.from(value).every(validId);
}

function exact(value,keys){
 return value!==null&&
  typeof value==="object"&&
  Object.getPrototypeOf(value)===Object.prototype&&
  Object.keys(value).length===keys.length&&
  keys.every(key=>Object.hasOwn(value,key));
}

function classifyOwnerDocument(input){

 if(
  !exact(input,["root","relativePath"])||
  typeof input.root!=="string"||
  !Object.hasOwn(ROOTS,input.root)||
  !validPath(input.relativePath)
 )throw Error("invalid-owner-disposition-scope");

 const {root,relativePath:path}=input;

 if(path.length===0)
  return "root-review";

 if(root==="owner"&&path.length===2){

  const [collection,id]=path;

  if(["memoryTopics","memoryEvents","memoryProjections"].includes(collection))
   return "coordinate";

  if(DIRECT_OWNER.includes(collection))
   return "delete-candidate";

  if(
   collection==="profiles"&&
   id==="userProfile"
  )return "delete-candidate";

  if(
   collection==="aiSettings"&&
   id==="preferences"
  )return "delete-candidate";

  if(collection==="sessionDirectoryControl"&&id==="revision")
   return "delete-candidate";

  if(
   collection==="memoryControl"&&
   ["erasure","sourceCleanup"].includes(id)
  )return "coordinate";
 }

 if(root==="attempts"&&path.length===2&&path[0]==="directoryControl"&&path[1]==="quota")
  return "delete-candidate";

 if(root==="attempts"&&
    path[0]==="sessions"){

  if(path.length===2)
   return "coordinate";

  if(path.length===4){

   if(path[2]==="acceptances")
    return "delete-candidate";

   if(path[2]==="turns")
    return "policy-review";
  }
 }

 if(
  root==="grants"&&
  path.length===2&&
  path[0]==="grants"
 )return "delete-candidate";

 // No inheritance of a parent's disposition.
 // Unknown descendants remain blocked.
 return "unknown-blocked";
}

function createOwnerRootPresence({
 db,
 locallyEnabled=false,
 env=process.env,
 clock=Date.now,
 leaseMs=30000,
 sweepClaim=null
 }={}){

 if(typeof locallyEnabled!=="boolean")
  throw Error("unsafe-owner-root-presence");

 if(!locallyEnabled)return null;

 function requireDemo(){

  if(
   db?.projectId!==PROJECT||
   typeof db.doc!=="function"||
   typeof db.runTransaction!=="function"||
   env.GCLOUD_PROJECT!==PROJECT||
   env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||
   env.GOOGLE_APPLICATION_CREDENTIALS
  )throw Error("unsafe-owner-root-presence");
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

 async function inspect(ticket){

  requireDemo();

  if(!validId(ticket?.uid))
   throw Error("invalid-owner-root-ticket");

  return db.runTransaction(async tx=>{

   requireDemo();

   await lease.requireCurrent(tx,ticket);

   const roots={};

   for(const root of ROOT_NAMES){

    const ref=db.doc(
     ROOTS[root]+"/"+ticket.uid
    );

    const snap=await tx.get(ref);

    if(typeof snap?.exists!=="boolean")
     throw Error("invalid-owner-root-presence");

    // Never access or expose source document fields.
    roots[root]=snap.exists
     ?"present"
     :"absent";
   }

   await lease.requireCurrent(tx,ticket);

   requireDemo();

   return Object.freeze({
    status:"root-presence-observed",
    roots:Object.freeze(roots)
   });
  });
 }

 return Object.freeze({inspect});
}

module.exports={
 classifyOwnerDocument,
 createOwnerRootPresence,
 DISPOSITIONS
};
