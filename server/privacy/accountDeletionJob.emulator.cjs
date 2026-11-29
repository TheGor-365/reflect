"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {createAccountDeletionJob,FLAG}=require("./accountDeletionJob.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS,createAccountDrainCoordinator}=require("./accountDrainCoordinator.cjs");
const {createProviderAdmission,ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const {APP_ID}=require("./provenanceRetentionDeletionHttp.cjs");
test("AD4 real SDK atomic intake, rollback, concurrent retry and drain",{timeout:90000},async()=>{
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad4-"+randomUUID()),db=getFirestore(actual);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",app={options:{projectId}},uid="fixture-"+randomUUID(),now=Date.now();
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),flag=db.doc(FLAG),registry=db.doc(ADMISSIONS+"/"+uid);
 const refs=[marker,job,flag,registry];
 let rollback=false;
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),
 runTransaction:fn=>db.runTransaction(async tx=>{
  let intake=false;
  const wrapped={get:r=>tx.get(r),create(r,d){if(r.path===job.path)intake=true;return tx.create(r,d);},update:(...a)=>tx.update(...a),set:(...a)=>tx.set(...a)};
  const result=await fn(wrapped);
  if(rollback&&intake)throw Error("synthetic-rollback");
  return result;
 })};
 const auth={app,verifyIdToken:async(_,revoked)=>{assert.equal(revoked,true);return {uid,auth_time:Math.floor(now/1000),firebase:{sign_in_provider:"password"}};},getUser:async()=>({uid,disabled:false})};
 const appCheck={app,verifyToken:async(_,opts)=>{assert.equal(opts.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+60}};}};
 const opts={db:facade,projectId,auth,appCheck,locallyEnabled:true,clock:()=>now};
 const input=()=>{const appCheckToken="fixture-"+randomUUID();refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(appCheckToken).digest("hex")));return {body:{confirmed:true},idToken:"i".repeat(30),appCheckToken};};
 try{
  const api=createAccountDeletionJob(opts),admission=createProviderAdmission(opts),drain=createAccountDrainCoordinator(opts);
  await flag.set({enabled:false});
  await assert.rejects(api.request(input()),/account-deletion-unavailable/);
  assert.equal((await marker.get()).exists,false);assert.equal((await job.get()).exists,false);
  await flag.set({enabled:true});
  rollback=true;
  await assert.rejects(api.request(input()),/synthetic-rollback/);
  assert.equal((await marker.get()).exists,false);assert.equal((await job.get()).exists,false);
  rollback=false;
  const ticket=await admission.admit(uid);
  const a=input(),b=input();
  assert.deepEqual(await Promise.all([api.request(a),api.request(b)]),[{status:"accepted"},{status:"accepted"}]);
  assert.deepEqual((await marker.get()).data(),{schemaVersion:1,uid,revokedAtMs:now});
  assert.deepEqual((await job.get()).data(),{schemaVersion:1,uid,createdAtMs:now,status:"waiting-drain"});
  await assert.rejects(api.request(a),/account-deletion-unauthenticated/);
  await assert.rejects(admission.admit(uid),/account-revoked/);
  assert.deepEqual(await drain.advance(uid),{status:"waiting-drain"});
  assert.equal(await admission.release(ticket),true);
  assert.deepEqual(await drain.advance(uid),{status:"drained"});
  assert.deepEqual(await api.request(input()),{status:"accepted"});
  assert.equal((await job.get()).data().status,"drained");
  console.log("AD4_REAL_SDK_ATOMIC_INTAKE_PASS");
 }finally{try{const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();}finally{await db.terminate();await deleteApp(actual);}}
});
