"use strict";
// AD6.2b demo-only quarantine candidate. No scheduler, route, live Auth or delete.
// Single instance invocation guard is NOT a distributed lock. Real identity
// mutation exclusion and deployment coordination remain separate release gates.
const {createAccountIdentityBinding,ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const PROJECT="demo-reflect-r139";
const ROOT="_reflectAiPrivate/reflect-8fdc8/accountAuthQuarantine";
const FLAG="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/accountAuthQuarantine";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const timeOk=n=>Number.isSafeInteger(n)&&n>=0;
const exact=(v,keys)=>v!==null&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const PHASES=["disable-pending","revoke-pending","quarantined"];
const failure=()=>Error("account-quarantine-attention");
function createDemoAccountAuthQuarantine({db,auth,key,locallyEnabled=false,env=process.env,clock=Date.now}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-account-quarantine");
 if(!locallyEnabled)return null;
 function requireDemo(){
  if(db?.projectId!==PROJECT||auth?.app?.options?.projectId!==PROJECT||
   env.GCLOUD_PROJECT!==PROJECT||env.REFLECT_R139_EMULATOR!=="1"||
   env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
   env.GOOGLE_APPLICATION_CREDENTIALS||typeof db.doc!=="function"||typeof db.runTransaction!=="function"||
   ["getUser","updateUser","revokeRefreshTokens"].some(k=>typeof auth[k]!=="function")||typeof clock!=="function")
   throw Error("unsafe-account-quarantine");
 }
 requireDemo();
 const identity=createAccountIdentityBinding({key}),busy=new Set();
 function now(){const n=clock();if(!timeOk(n))throw failure();return n;}
 function same(a,b){return a?.phase===b?.phase&&a?.startedAtMs===b?.startedAtMs&&a?.updatedAtMs===b?.updatedAtMs&&a?.tokensValidAfterMs===b?.tokensValidAfterMs;}
 async function state(tx,uid){
  requireDemo();
  const flag=await tx.get(db.doc(FLAG));
  if(flag?.exists!==true||!exact(flag.data(),["enabled"])||flag.data().enabled!==true)throw failure();
  const m=await tx.get(db.doc(MARKERS+"/"+uid)),j=await tx.get(db.doc(JOBS+"/"+uid)),
   b=await tx.get(db.doc(BINDINGS+"/"+uid)),ref=db.doc(ROOT+"/"+uid),s=await tx.get(ref);
  if(m?.exists!==true||j?.exists!==true||b?.exists!==true||typeof s?.exists!=="boolean")throw failure();
  const marker=m.data(),job=j.data(),binding=b.data(),t=now();
  if(!exact(marker,["schemaVersion","uid","revokedAtMs"])||marker.schemaVersion!==1||marker.uid!==uid||
   !timeOk(marker.revokedAtMs)||marker.revokedAtMs>t||
   !exact(job,job?.status==="drained"?["schemaVersion","uid","createdAtMs","status","drainedAtMs"]:["schemaVersion","uid","createdAtMs","status"])||
   job.schemaVersion!==1||job.uid!==uid||job.createdAtMs!==marker.revokedAtMs||
   !["waiting-drain","drained"].includes(job.status)||
   (job.status==="drained"&&(!timeOk(job.drainedAtMs)||job.drainedAtMs<job.createdAtMs||job.drainedAtMs>t)))throw failure();
  // Validate the full immutable binding even before reading Auth.
  identity.requireMatch(binding,uid,marker.revokedAtMs,binding?.identity);
  const receipt=s.exists?s.data():null;
  if(s.exists&&(!exact(receipt,receipt?.phase==="quarantined"?["schemaVersion","uid","revokedAtMs","fingerprint","phase","startedAtMs","updatedAtMs","tokensValidAfterMs"]:["schemaVersion","uid","revokedAtMs","fingerprint","phase","startedAtMs","updatedAtMs"])||
    receipt.schemaVersion!==1||receipt.uid!==uid||receipt.revokedAtMs!==marker.revokedAtMs||
    receipt.fingerprint!==binding.identity.fingerprint||!PHASES.includes(receipt.phase)||
    !timeOk(receipt.startedAtMs)||!timeOk(receipt.updatedAtMs)||receipt.startedAtMs<marker.revokedAtMs||
    receipt.updatedAtMs<receipt.startedAtMs||receipt.updatedAtMs>t||
    (receipt.phase==="quarantined"&&(!timeOk(receipt.tokensValidAfterMs)||receipt.tokensValidAfterMs<Math.floor(receipt.startedAtMs/1000)*1000||receipt.tokensValidAfterMs>t))))throw failure();
  return {marker,binding,receipt,ref};
 }
 function match(current,prior,uid,user){
  if(current.marker.revokedAtMs!==prior.marker.revokedAtMs||!same(current.receipt,prior.receipt))throw failure();
  const observed=identity.observeCurrent(user,{uid,kind:prior.binding.identity.kind,revokedAtMs:prior.marker.revokedAtMs});
  identity.requireMatch(prior.binding,uid,prior.marker.revokedAtMs,observed);
  identity.requireMatch(current.binding,uid,current.marker.revokedAtMs,observed);
 }
 async function read(uid){return db.runTransaction(tx=>state(tx,uid));}
 async function currentUser(uid){requireDemo();return auth.getUser(uid);}
 async function step(uid){
  const prior=await read(uid);
  const user=await currentUser(uid);
  match(prior,prior,uid,user);
  if(!prior.receipt){
   if(user.disabled!==false)throw failure();
   await db.runTransaction(async tx=>{
    const current=await state(tx,uid);match(current,prior,uid,user);
    const t=now();
    tx.create(current.ref,{schemaVersion:1,uid,revokedAtMs:prior.marker.revokedAtMs,
     fingerprint:prior.binding.identity.fingerprint,phase:"disable-pending",startedAtMs:t,updatedAtMs:t});
   });
   return Object.freeze({status:"disable-pending"});
  }
  // Read durable authority again before external calls. This cannot make
  // Firebase Auth and Firestore atomic; demo fixture identities only.
  const checked=await read(uid);match(checked,prior,uid,user);
  if(prior.receipt.phase==="quarantined"){
   const value=Date.parse(user.tokensValidAfterTime);
   if(user.disabled!==true||!timeOk(value)||value<prior.receipt.tokensValidAfterMs||value>now())throw failure();
   return Object.freeze({status:"auth-quarantined"});
  }
  let next,validAfter;
  if(prior.receipt.phase==="disable-pending"){
   if(user.disabled===false){requireDemo();await auth.updateUser(uid,{disabled:true});}
   next="revoke-pending";
  }else{
   if(user.disabled!==true)throw failure();
   // A failed/ambiguous revoke is retryable; never infer success from time
   // or from the account being disabled. Revoke can be repeated safely.
   const floor=Math.floor(now()/1000)*1000;
   requireDemo();await auth.revokeRefreshTokens(uid);
   const observed=await currentUser(uid);
   match(prior,prior,uid,observed);
   validAfter=Date.parse(observed.tokensValidAfterTime);
   if(observed.disabled!==true||!timeOk(validAfter)||validAfter<floor||validAfter>now())throw failure();
   next="quarantined";
  }
  const after=await currentUser(uid);
  match(prior,prior,uid,after);
  if(after.disabled!==true)throw failure();
  if(next==="quarantined"){
   const final=Date.parse(after.tokensValidAfterTime);
   if(!timeOk(final)||final<validAfter||final>now())throw failure();
   validAfter=final;
  }
  await db.runTransaction(async tx=>{
   const current=await state(tx,uid);match(current,prior,uid,after);
   const t=now();if(t<prior.receipt.updatedAtMs)throw failure();
   tx.set(current.ref,{...prior.receipt,phase:next,updatedAtMs:t,...(next==="quarantined"?{tokensValidAfterMs:validAfter}:{})});
  });
  return Object.freeze({status:next==="quarantined"?"auth-quarantined":next});
 }
 async function advance(uid){
  if(typeof uid!=="string"||!ID.test(uid))throw failure();
  if(busy.has(uid))return Object.freeze({status:"busy"});
  busy.add(uid);
  try{return await step(uid);}catch{throw failure();}finally{busy.delete(uid);}
 }
 return Object.freeze({advance});
}
module.exports={createDemoAccountAuthQuarantine,ROOT,FLAG};
