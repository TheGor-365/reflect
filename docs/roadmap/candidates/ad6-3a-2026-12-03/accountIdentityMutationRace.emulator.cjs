"use strict";
// Diagnostic only: characterize an unresolved cross-service race, not a release gate.
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID,createHash}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||process.env.REFLECT_R139_EMULATOR!=="1"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.GOOGLE_APPLICATION_CREDENTIALS)throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {getAuth}=require("firebase-admin/auth");
const {createAccountDeletionJob,FLAG}=require("./accountDeletionJob.cjs");
const {createDemoAccountAuthQuarantine,ROOT:QUARANTINE,FLAG:QUARANTINE_FLAG}=require("./accountAuthQuarantine.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
const {APP_ID}=require("./provenanceRetentionDeletionHttp.cjs");
test("AD6.3a characterize guest linking around quarantine observation",{timeout:90000},async()=>{
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad63a-"+randomUUID());
 const db=getFirestore(actual),realAuth=getAuth(actual),key=Buffer.alloc(32,31);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",app={options:{projectId}},refs=[db.doc(FLAG),db.doc(QUARANTINE_FLAG)],users=[];
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),runTransaction:(...args)=>db.runTransaction(...args)};
 const auth={app,verifyIdToken:(t,check)=>{assert.equal(check,true);return realAuth.verifyIdToken(t,true);},getUser:uid=>realAuth.getUser(uid)};
 const appCheck={app,verifyToken:async(_,o)=>{assert.equal(o.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(Date.now()/1000)+600}};}};
 const intake=createAccountDeletionJob({db:facade,projectId,auth,appCheck,locallyEnabled:true,allowGuest:true,identityBindingEnabled:true,identityBindingKey:key});
 const attention={message:"account-quarantine-attention"};
 async function rest(method,body){
  const res=await fetch("http://127.0.0.1:19399/identitytoolkit.googleapis.com/v1/accounts:"+method+"?key=synthetic-only",
   {method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  if(!res.ok)throw Error("demo-auth-"+method+"-http-"+res.status);
  return res.json();
 }
 async function fixture(){
  const data=await rest("signUp",{returnSecureToken:true});
  const uid=data.localId;assert.equal(typeof uid,"string");users.push(uid);
  const claims=await realAuth.verifyIdToken(data.idToken,true);
  assert.equal(claims.uid,uid);assert.equal(claims.firebase.sign_in_provider,"anonymous");
  const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),binding=db.doc(BINDINGS+"/"+uid),receipt=db.doc(QUARANTINE+"/"+uid);
  refs.push(marker,job,binding,receipt);
  const appCheckToken="fixture-"+randomUUID();
  refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(appCheckToken).digest("hex")));
  assert.deepEqual(await intake.request({body:{confirmed:true},idToken:data.idToken,appCheckToken}),{status:"accepted"});
  return {uid,token:data.idToken,marker,job,binding,receipt};
 }
 async function link(g){
  assert.ok(users.includes(g.uid));
  const email="fixture-"+randomUUID()+"@example.invalid";
  const result=await rest("update",{idToken:g.token,email,password:"synthetic-"+randomUUID(),returnSecureToken:true});
  assert.equal(result.localId,g.uid);
  const user=await realAuth.getUser(g.uid);
  assert.equal(user.email,email);assert.equal(user.disabled,false);
  assert.ok(user.providerData.some(p=>p.providerId==="password"));
 }
 let calls=0,late=null;
 const workerAuth={app:actual,getUser:uid=>realAuth.getUser(uid),
  async updateUser(uid,delta){
   assert.ok(users.includes(uid));assert.deepEqual(delta,{disabled:true});
   // Deterministic interleaving after the worker's final pre-call check,
   // before the actual Auth mutation. Both operations use real demo Auth.
   if(late?.uid===uid)await link(late);
   calls++;return realAuth.updateUser(uid,delta);
  },
  async revokeRefreshTokens(){throw Error("unexpected revoke in race diagnostic");}};
 const worker=createDemoAccountAuthQuarantine({db,auth:workerAuth,key,locallyEnabled:true});
 async function snapshots(g){return Promise.all([g.marker,g.job,g.binding,g.receipt].map(r=>r.get()));}
 async function unchanged(g,before){const after=await snapshots(g);for(let i=0;i<4;i++){assert.deepEqual(after[i].data(),before[i].data());assert.equal(after[i].updateTime.isEqual(before[i].updateTime),true);}}
 try{
  await refs[0].set({enabled:true});await refs[1].set({enabled:true});
  const early=await fixture();assert.deepEqual(await worker.advance(early.uid),{status:"disable-pending"});
  const beforeEarly=await snapshots(early);
  // Client-level direct link still has valid Auth token despite marker.
  await link(early);
  await assert.rejects(worker.advance(early.uid),attention);
  assert.equal(calls,0);assert.equal((await realAuth.getUser(early.uid)).disabled,false);
  await unchanged(early,beforeEarly);
  console.log("AD6_3A_EARLY_IDENTITY_CHANGE_DENIED");
  late=await fixture();assert.deepEqual(await worker.advance(late.uid),{status:"disable-pending"});
  const beforeLate=await snapshots(late);
  await assert.rejects(worker.advance(late.uid),attention);
  const changed=await realAuth.getUser(late.uid);
  assert.equal(calls,1);assert.equal(changed.disabled,true);
  assert.ok(changed.providerData.some(p=>p.providerId==="password"));
  await unchanged(late,beforeLate);
  await assert.rejects(worker.advance(late.uid),attention);
  assert.equal(calls,1);await unchanged(late,beforeLate);
  console.log("AD6_3A_LATE_LINK_RACE_REPRODUCED");
  console.log("AD6_3A_RELEASE_BLOCKER_CONFIRMED_NOT_RESOLVED");
 }finally{
  try{const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();
   for(const uid of users)await realAuth.deleteUser(uid);
  }finally{await db.terminate();await deleteApp(actual);}
 }
});
