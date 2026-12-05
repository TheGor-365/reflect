"use strict";
// AD6.2a isolated identity observation/binding. No Auth mutation or runtime wiring.
// HMAC is pseudonymous personal metadata, not anonymous data or an Auth lock.
const {createHmac}=require("node:crypto");
const ROOT="_reflectAiPrivate/reflect-8fdc8/accountDeletionIdentityBindings";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const exact=(v,keys)=>v!==null&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const timeOk=n=>Number.isSafeInteger(n)&&n>=0;
const validText=s=>typeof s==="string"&&s.length>0&&s.length<=1024;
function createAccountIdentityBinding({key}={}){
 if(!Buffer.isBuffer(key)||key.length!==32)throw Error("unsafe-account-identity-binding");
 const secret=Buffer.from(key);
 function fingerprintFor(user,{uid,provider,authTime,email},allowDisabled){
  // Narrow candidate scope: current client supports anonymous and password.
  // Never infer identity from absence of metadata or an unsupported provider.
  if(typeof uid!=="string"||!ID.test(uid)||user?.uid!==uid||(allowDisabled?typeof user.disabled!=="boolean":user.disabled!==false)||
   !Array.isArray(user.providerData)||user.tenantId||
   (user.multiFactor!==undefined&&(!Array.isArray(user.multiFactor?.enrolledFactors)||user.multiFactor.enrolledFactors.length!==0))||
   !timeOk(authTime)||typeof user.metadata?.creationTime!=="string")
   throw Error("account-identity-attention");
  const createdAtMs=Date.parse(user.metadata.creationTime);
  if(!timeOk(createdAtMs)||Math.floor(createdAtMs/1000)>authTime)throw Error("account-identity-attention");
  let kind,credential;
  if(provider==="anonymous"&&user.providerData.length===0&&!user.email&&!user.phoneNumber){
   kind="guest";credential=[];
  }else if(provider==="password"&&user.providerData.length===1&&
   user.providerData[0]?.providerId==="password"&&validText(user.providerData[0].uid)&&
   validText(user.email)&&email===user.email&&!user.phoneNumber&&
   typeof user.emailVerified==="boolean"){
   kind="password";credential=[user.email,user.providerData[0].uid,user.emailVerified];
  }else throw Error("account-identity-attention");
  const fingerprint=createHmac("sha256",secret).update(JSON.stringify(["reflect-account-binding-v1",uid,kind,createdAtMs,credential])).digest("hex");
  return Object.freeze({kind,createdAtMs,fingerprint});
 }
 function observe(user,claims){return fingerprintFor(user,claims,false);}
 // Only for internal lifecycle comparison. Does not authorize requests or
 // treat a disabled account as active. The original intake observer is unchanged.
 function observeCurrent(user,{uid,kind,revokedAtMs}){
  if(!timeOk(revokedAtMs)||!["guest","password"].includes(kind))throw Error("account-identity-attention");
  return fingerprintFor(user,{uid,provider:kind==="guest"?"anonymous":"password",
   authTime:Math.floor(revokedAtMs/1000),email:user?.email},true);
 }
 function record(uid,revokedAtMs,identity){
  const row={schemaVersion:1,uid,revokedAtMs,identity};
  if(!valid(row,uid,revokedAtMs))throw Error("account-identity-attention");
  return Object.freeze(row);
 }
 function valid(row,uid,revokedAtMs){
  return typeof uid==="string"&&ID.test(uid)&&timeOk(revokedAtMs)&&
   exact(row,["schemaVersion","uid","revokedAtMs","identity"])&&row.schemaVersion===1&&row.uid===uid&&row.revokedAtMs===revokedAtMs&&
   exact(row.identity,["kind","createdAtMs","fingerprint"])&&["guest","password"].includes(row.identity.kind)&&
   timeOk(row.identity.createdAtMs)&&row.identity.createdAtMs<=revokedAtMs&&
   typeof row.identity.fingerprint==="string"&&/^[0-9a-f]{64}$/.test(row.identity.fingerprint);
 }
 function requireMatch(row,uid,revokedAtMs,identity){
  if(!valid(row,uid,revokedAtMs)||!valid({schemaVersion:1,uid,revokedAtMs,identity},uid,revokedAtMs)||
   row.identity.kind!==identity.kind||row.identity.createdAtMs!==identity.createdAtMs||
   row.identity.fingerprint!==identity.fingerprint)throw Error("account-identity-attention");
 }
 return Object.freeze({observe,observeCurrent,record,requireMatch});
}
module.exports={createAccountIdentityBinding,ROOT};
