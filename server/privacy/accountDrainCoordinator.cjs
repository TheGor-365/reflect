"use strict";
// Isolated account cleanup coordination. Not a public endpoint or worker.
// Only a trusted future AD.4 caller may create the revocation marker/job.
// A drained checkpoint is not a substitute for the worker's transactional
// requireDrained check before each destructive batch.
const {createProviderAdmission}=require("./providerAdmission.cjs");
const ROOT="_reflectAiPrivate/reflect-8fdc8/accountDeletionJobs";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
function createAccountDrainCoordinator({db,projectId,locallyEnabled=false,clock=Date.now}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-drain-coordinator");
 if(!locallyEnabled)return null;
 const admission=createProviderAdmission({db,projectId,locallyEnabled:true,clock});
 function time(){const n=clock();if(!Number.isSafeInteger(n)||n<0)throw Error("invalid-drain-clock");return n;}
 async function advance(uid){
  if(typeof uid!=="string"||!ID.test(uid))throw Error("invalid-drain-scope");
  const ref=db.doc(ROOT+"/"+uid);
  return db.runTransaction(async tx=>{
   const snap=await tx.get(ref),job=snap?.data?.();
   if(snap?.exists!==true||job?.schemaVersion!==1||job.uid!==uid||
    !["waiting-drain","drained"].includes(job.status)||
    !Number.isSafeInteger(job.createdAtMs)||job.createdAtMs<0||
    (job.status==="waiting-drain"&&Object.hasOwn(job,"drainedAtMs"))||
    (job.status==="drained"&&(!Number.isSafeInteger(job.drainedAtMs)||job.drainedAtMs<job.createdAtMs)))throw Error("invalid-drain-job");
   try{await admission.requireDrained(tx,uid);}
   catch(error){
    if(error?.message==="provider-drain-pending"&&job.status==="waiting-drain")return Object.freeze({status:"waiting-drain"});
    throw error;
   }
   if(job.status==="drained")return Object.freeze({status:"drained"});
   const now=time();if(now<job.createdAtMs)throw Error("invalid-drain-clock");
   tx.update(ref,{status:"drained",drainedAtMs:now});
   return Object.freeze({status:"drained"});
  });
 }
 return Object.freeze({advance});
}
module.exports={createAccountDrainCoordinator,ROOT};
