"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createAccountRevocationFence,ROOT}=require("./accountRevocationFence.cjs");
const {createProviderAdmission,ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const app=initializeApp({projectId:"demo-reflect-r139"},"a53-admin");
const db=getFirestore(app);
assert.equal(db.projectId,"demo-reflect-r139");
// Test-only facade maps the logical staging policy to the verified demo SDK.
// No production factory or metadata validation is weakened.
const facade={projectId:"reflect-ai-staging",doc:p=>db.doc(p),runTransaction:(...args)=>db.runTransaction(...args)};
const options={db:facade,projectId:facade.projectId,locallyEnabled:true};
const fence=createAccountRevocationFence(options);
const admission=createProviderAdmission(options);
test.after(async()=>{await db.terminate();await deleteApp(app);});
test("A5.3 real Admin SDK serializes fenced writes and revocation", {timeout:60000},async()=>{
 for(const order of ["writer-first","marker-first"]){
  const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid);
  const goal=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/g1");
  const write=()=>db.runTransaction(async tx=>{await fence.requireActive(tx,uid);tx.set(goal,{synthetic:true});});
  const revoke=()=>db.runTransaction(async tx=>{await tx.get(marker);tx.create(marker,{schemaVersion:1});});
  try{
   if(order==="writer-first"){await write();await revoke();}
   else{await revoke();await assert.rejects(write(),/account-revoked/);}
   await assert.rejects(write(),/account-revoked/);
   assert.equal((await goal.get()).exists,order==="writer-first");
  }finally{await goal.delete();await marker.delete();}
 }
});
test("A5.3 concurrent admission and revocation converge without late tickets", {timeout:60000},async()=>{
 const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid),registry=db.doc(ADMISSIONS+"/"+uid);
 try{
  const [a,b]=await Promise.allSettled([admission.admit(uid),db.runTransaction(async tx=>{await tx.get(marker);tx.create(marker,{schemaVersion:1});})]);
  assert.equal(b.status,"fulfilled");
  if(a.status==="fulfilled"){
   assert.equal((await admission.inspectRevoked(uid)).pendingCount,1);
   await assert.rejects(db.runTransaction(tx=>admission.requireDrained(tx,uid)),/provider-drain-pending/);
   assert.equal(await admission.release(a.value),true);
  }else assert.match(a.reason.message,/account-revoked/);
  await assert.rejects(admission.admit(uid),/account-revoked/);
  assert.equal(await db.runTransaction(tx=>admission.requireDrained(tx,uid)),true);
  console.log("A5_3_ADMIN_CONTENTION_PASS");
 }finally{await registry.delete();await marker.delete();}
});

test("A5.6 overlapping Admin writer and revocation serialize without resurrection",{timeout:90000},async()=>{
 const uid="fixture-"+randomUUID(),marker=db.doc(ROOT+"/"+uid);
 const goal=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/overlap");
 let ready,release;
 const entered=new Promise(resolve=>{ready=resolve;});
 const resume=new Promise(resolve=>{release=resolve;});
 let writer,revoker;
 try{
  writer=db.runTransaction(async tx=>{
   await fence.requireActive(tx,uid);
   ready();
   await resume;
   tx.set(goal,{synthetic:true});
  }).then(()=>({ok:true}),error=>({ok:false,error}));
  await Promise.race([entered,writer.then(()=>{throw Error("writer ended before barrier");})]);
  // Start competing commit while writer transaction is open. Never wait
  // for marker commit while holding a pessimistic transaction read lock.
  revoker=db.runTransaction(async tx=>{
   assert.equal((await tx.get(marker)).exists,false);
   tx.create(marker,{schemaVersion:1});
  }).then(()=>({ok:true}),error=>({ok:false,error}));
  release();
  const [w,r]=await Promise.all([writer,revoker]);
  assert.equal(r.ok,true,r.error?.message);
  if(w.ok)assert.equal((await goal.get()).exists,true);
  else {assert.match(w.error.message,/account-revoked/);assert.equal((await goal.get()).exists,false);}
  assert.equal((await marker.get()).exists,true);
  await goal.delete();
  await assert.rejects(db.runTransaction(async tx=>{
   await fence.requireActive(tx,uid);tx.set(goal,{synthetic:true});
  }),/account-revoked/);
  assert.equal((await goal.get()).exists,false);
  console.log("A5_6_ADMIN_OVERLAP_PASS");
 }finally{
  release();
  await Promise.allSettled([writer,revoker].filter(Boolean));
  await goal.delete();await marker.delete();
 }
});
