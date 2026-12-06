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
       if(status!=="eligibleExistingMarker"){
         // Do not relabel existing private-only jobs or completed cleanup as
         // derived isolation. The historical job needs separate review.
         if(isolateDerivedMemory&&status==="alreadyQueued")
           return Object.freeze({status:"reviewExistingJob",created:false});
         return Object.freeze({status,created:false});
       }
       if(isolateDerivedMemory){
         const fence=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/sourceCleanup");
         const erasure=await tx.get(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/erasure"));
         const snap=await tx.get(fence);
         if(erasure.exists!==false)throw Error("owner-memory-erasure-fenced");
         if(snap.exists===false){
           tx.create(fence,{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
         }else{
           const value=snap.exists===true?snap.data():null;
           if(!value||value.schemaVersion!==1||value.ownerId!==uid||
              value.state!=="source-cleanup-unverified")
             throw Error("memory-source-cleanup-fence-required");
         }
       }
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
