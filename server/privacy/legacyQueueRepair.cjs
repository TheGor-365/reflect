"use strict";
// Internal candidate only. No runtime registration or automatic migration.
// Existing trusted source tombstone required; never invents revocation or deletes sessions.
// Explicit isolation mode may create the existing public sourceCleanup fence.
const {assessLegacyRevocation}=require("./legacyRevocationEvidence.cjs");
const {JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
const {createAccountRevocationFence}=require("./accountRevocationFence.cjs");
const ID=/^[A-Za-z0-9_-]{1,128}$/;
function createLegacyQueueRepair({db,projectId,locallyEnabled=false,isolateDerivedMemory=false}={}){
 if(typeof locallyEnabled!=="boolean"||typeof isolateDerivedMemory!=="boolean")throw Error("unsafe-legacy-repair");
 if(!locallyEnabled)return null;
 if(projectId!=="reflect-ai-staging"||db?.projectId!==projectId||
    typeof db.doc!=="function"||typeof db.runTransaction!=="function")
   throw Error("unsafe-legacy-repair");
 const accountFence=createAccountRevocationFence({db,projectId,locallyEnabled:true});
 async function repair({uid,sessionId,confirmed=false}={}){
   if(confirmed!==true||typeof uid!=="string"||!ID.test(uid)||
      typeof sessionId!=="string"||!ID.test(sessionId))
     throw Error("invalid-legacy-repair-target");
   try{
     return await db.runTransaction(async tx=>{
       // Mandatory account fence in the same transaction as queue creation.
       await accountFence.requireActive(tx,uid);
       const status=await assessLegacyRevocation({db,tx,projectId,uid,sessionId});
       // A trusted tombstone with no live source remains evidence even when
       // a historical job or cleanup progress already exists. In isolation
       // mode fence derived reads without resetting or relabeling that work.
       const isolationOnly=isolateDerivedMemory&&
         (status==="alreadyQueued"||status==="reviewProgress");
       if(status!=="eligibleExistingMarker"&&!isolationOnly)
         return Object.freeze({status,created:false});
       if(isolateDerivedMemory){
         const fence=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/sourceCleanup");
         const [erasure,privateErasure,snap]=await Promise.all([
           tx.get(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/erasure")),
           tx.get(db.doc("_reflectAiPrivate/reflect-8fdc8/memoryErasureFences/"+uid)),
           tx.get(fence)
         ]);
         if(erasure.exists!==false||privateErasure.exists!==false)
           throw Error("owner-memory-erasure-fenced");
         if(snap.exists===false){
           tx.create(fence,{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
         }else{
           const value=snap.exists===true?snap.data():null;
           if(!value||value.schemaVersion!==1||value.ownerId!==uid||
              value.state!=="source-cleanup-unverified")
             throw Error("memory-source-cleanup-fence-required");
         }
       }
       // "created" refers only to the retention job. Existing jobs and
       // private progress remain byte-for-byte unchanged; no cleanup claim.
       if(isolationOnly)
         return Object.freeze({status:status==="alreadyQueued"?"reviewExistingJob":status,created:false});
       // Create-only precondition and transaction read protect against races.
       // The ordinary worker skips flagged jobs; no hosted cleanup implied.
       tx.create(db.doc(JOB_ROOT+"/"+jobId(uid,sessionId)),{
         schemaVersion:1,uid,sessionId,status:"pending",
         ...(isolateDerivedMemory?{memoryCleanupRequired:true}:{})
       });
       return Object.freeze({status:"queued",created:true});
     });
   }catch{throw Error("legacy-repair-unavailable");}
 }
 return Object.freeze({repair});
}
module.exports={createLegacyQueueRepair};
