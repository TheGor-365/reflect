"use strict";
// AD.4 isolated intake. No public route, Auth mutation or destructive worker.
const {createTrustedAccountDeletionAuthorization}=require("./accountDeletionAuthorization.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {createAccountIdentityBinding,ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
const FLAG="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/accountDeletion";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const timeOk=n=>Number.isSafeInteger(n)&&n>=0;
const exact=(v,keys)=>v!==null&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
function createAccountDeletionJob({db,projectId,auth,appCheck,locallyEnabled=false,allowGuest=false,identityBindingEnabled=false,identityBindingKey=null,clock=Date.now}={}){
 if(typeof locallyEnabled!=="boolean"||typeof allowGuest!=="boolean"||typeof identityBindingEnabled!=="boolean")throw Error("unsafe-account-deletion-job");
 if(!locallyEnabled)return null;
 if(projectId!=="reflect-ai-staging"||db?.projectId!==projectId||typeof db.runTransaction!=="function"||typeof clock!=="function")
  throw Error("unsafe-account-deletion-job");
 if(!identityBindingEnabled&&identityBindingKey!==null)throw Error("unsafe-account-identity-binding");
 const identityBinding=identityBindingEnabled?createAccountIdentityBinding({key:identityBindingKey}):null;
 const authorization=createTrustedAccountDeletionAuthorization({db,projectId,auth,appCheck,locallyEnabled:true,allowGuest,identityBinding,clock});
 async function perform(input,readOnly=false){
  const {uid,requireFresh,identity}=await authorization.authorize(input,true);
  if(typeof uid!=="string"||!ID.test(uid))throw Error("account-deletion-permission-denied");
  const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),flag=db.doc(FLAG);
  return db.runTransaction(async tx=>{
   requireFresh();
   const enabled=await tx.get(flag);
   if(!readOnly&&(enabled?.exists!==true||enabled.data()?.enabled!==true))throw Error("account-deletion-unavailable");
   const m=await tx.get(marker),j=await tx.get(job);
   const bindingRef=identityBinding?db.doc(BINDINGS+"/"+uid):null;
   const binding=bindingRef?await tx.get(bindingRef):null;
   if(identityBinding&&(typeof binding?.exists!=="boolean"||binding.exists!==m?.exists))
    throw Error("account-identity-attention");
   if(typeof m?.exists!=="boolean"||typeof j?.exists!=="boolean"||m.exists!==j.exists)
    throw Error("invalid-account-deletion-state");
   requireFresh();
   if(m.exists){
    const a=m.data(),b=j.data();
    if(!exact(a,["schemaVersion","uid","revokedAtMs"])||!exact(b,b?.status==="drained"?["schemaVersion","uid","createdAtMs","status","drainedAtMs"]:["schemaVersion","uid","createdAtMs","status"])||a?.schemaVersion!==1||a.uid!==uid||!timeOk(a.revokedAtMs)||
     b?.schemaVersion!==1||b.uid!==uid||b.createdAtMs!==a.revokedAtMs||
     !["waiting-drain","drained"].includes(b.status)||
     (b.status==="waiting-drain"&&Object.hasOwn(b,"drainedAtMs"))||
     (b.status==="drained"&&(!timeOk(b.drainedAtMs)||b.drainedAtMs<b.createdAtMs)))
      throw Error("invalid-account-deletion-state");
    if(identityBinding)identityBinding.requireMatch(binding.data(),uid,a.revokedAtMs,identity);
    return Object.freeze({status:"accepted"});
   }
   if(readOnly)return Object.freeze({status:"not-requested"});
   const now=clock();requireFresh();if(!timeOk(now))throw Error("invalid-account-deletion-clock");
   if(identityBinding)tx.create(bindingRef,identityBinding.record(uid,now,identity));
   tx.create(marker,{schemaVersion:1,uid,revokedAtMs:now});
   tx.create(job,{schemaVersion:1,uid,createdAtMs:now,status:"waiting-drain"});
   return Object.freeze({status:"accepted"});
  });
 }
 // Status requires the same trusted fresh identity and a new consumed App Check.
 // No public identifiers, no bypass after Auth revocation, no job mutation.
 return Object.freeze({request:input=>perform(input),status:input=>perform(input,true)});
}
module.exports={createAccountDeletionJob,FLAG};
