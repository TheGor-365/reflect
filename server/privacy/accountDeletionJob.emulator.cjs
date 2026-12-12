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

test("AD4.6 loopback HTTP and real SDK recover accepted intake without repeating mutation",{timeout:90000},async()=>{
 const http=require("node:http");
 const {createAccountDeletionHttp,PATH,STATUS_PATH}=require("./accountDeletionHttp.cjs");
 const {ORIGIN}=require("./provenanceRetentionDeletionHttp.cjs");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad46-"+randomUUID()),db=getFirestore(actual);
 assert.equal(db.projectId,"demo-reflect-r139");
 const projectId="reflect-ai-staging",app={options:{projectId}},uid="fixture-"+randomUUID(),foreign="fixture-"+randomUUID(),now=Date.now();
 const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),flag=db.doc(FLAG);
 const foreignGoal=db.doc("artifacts/reflect-8fdc8/users/"+foreign+"/goals/g1");
 const refs=[marker,job,flag,foreignGoal];
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),runTransaction:(...args)=>db.runTransaction(...args)};
 let revoked=false;
 const auth={app,verifyIdToken:async(token,check)=>{assert.equal(check,true);if(revoked)throw Error("auth/id-token-revoked");const owner=token==="a".repeat(30)?uid:token==="b".repeat(30)?foreign:null;if(!owner)throw Error("invalid");return {uid:owner,auth_time:Math.floor(now/1000),firebase:{sign_in_provider:"password"}};},getUser:async owner=>({uid:owner,disabled:false})};
 const appCheck={app,verifyToken:async(_,opts)=>{assert.equal(opts.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+60}};}};
 const handler=createAccountDeletionHttp({db:facade,projectId,auth,appCheck,locallyEnabled:true,clock:()=>now});
 // Test transport only: discard exactly one committed intake response on
 // the loopback socket. The actual handler, Auth adapters and SDK stay unchanged.
 let dropNext=false,dropped=null,dropDone=null;
 const server=http.createServer((req,res)=>{
  if(dropNext&&req.url===PATH&&req.method==="POST"){
   dropNext=false;
   const capture={writeHead(status,headers){this.status=status;this.headers=headers;},
    end(raw){dropped={status:this.status,body:JSON.parse(raw),cache:this.headers["cache-control"]};res.destroy();}};
   handler(req,capture).then(()=>dropDone.resolve(),error=>{res.destroy();dropDone.reject(error);});
   return;
  }
  handler(req,res).catch(()=>{res.destroy();});
 });
 server.requestTimeout=10000;server.headersTimeout=10000;
 function token(){const value="fixture-"+randomUUID();refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(value).digest("hex")));return value;}
 async function post(path,body,{appToken=token(),idToken="a".repeat(30),origin=ORIGIN}={}){
  const response=await fetch("http://127.0.0.1:"+server.address().port+path,{method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),headers:{origin,authorization:"Bearer "+idToken,"x-firebase-appcheck":appToken,"content-type":"application/json"},body:JSON.stringify(body)});
  return {status:response.status,body:await response.json(),cache:response.headers.get("cache-control")};
 }
 try{
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  await flag.set({enabled:true});await foreignGoal.set({synthetic:true});
  assert.deepEqual((await post(STATUS_PATH,{})).body,{status:"not-requested"});
  assert.equal((await post(PATH,{confirmed:true,uid:foreign})).status,400);
  assert.equal((await post(PATH,{confirmed:true},{origin:"https://foreign.invalid"})).status,403);
  const firstToken=token();
  const completion=new Promise((resolve,reject)=>{dropDone={resolve,reject};});
  dropNext=true;
  // Fetch sees a transport failure, not a 202. The capture proves the
  // server reached its accepted response after the SDK transaction committed.
  await Promise.all([assert.rejects(post(PATH,{confirmed:true},{appToken:firstToken}),TypeError),completion]);
  assert.equal(dropNext,false);
  assert.deepEqual(dropped,{status:202,body:{status:"accepted"},cache:"no-store, private"});
  const beforeJob=await job.get(),beforeMarker=await marker.get();
  assert.equal(beforeJob.exists,true);assert.equal(beforeMarker.exists,true);
  const before=beforeJob.data();
  assert.equal(before.status,"waiting-drain");
  assert.equal(before.uid,uid);
  assert.deepEqual(beforeMarker.data(),{schemaVersion:1,uid,revokedAtMs:now});
  assert.equal((await post(STATUS_PATH,{},{appToken:firstToken})).status,401);
  assert.deepEqual((await post(STATUS_PATH,{})).body,{status:"accepted"});
  assert.equal((await post(PATH,{confirmed:true})).status,202);
  const afterJob=await job.get(),afterMarker=await marker.get();
  assert.deepEqual(afterJob.data(),before);
  assert.deepEqual(afterMarker.data(),beforeMarker.data());
  assert.equal(afterJob.updateTime.isEqual(beforeJob.updateTime),true);
  assert.equal(afterMarker.updateTime.isEqual(beforeMarker.updateTime),true);
  console.log("B1_LOST_RESPONSE_REAL_SDK_RECOVERY_PASS");
  assert.deepEqual((await post(STATUS_PATH,{},{idToken:"b".repeat(30)})).body,{status:"not-requested"});
  await flag.set({enabled:false});
  assert.equal((await post(PATH,{confirmed:true})).status,503);
  assert.deepEqual((await post(STATUS_PATH,{})).body,{status:"accepted"});
  revoked=true;
  assert.equal((await post(STATUS_PATH,{})).status,401);
  assert.deepEqual((await foreignGoal.get()).data(),{synthetic:true});
  assert.equal((await db.doc(JOBS+"/"+foreign).get()).exists,false);
  console.log("AD4_6_LOOPBACK_HTTP_SDK_PASS");
 }finally{
  try{if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
   const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();}
  finally{await db.terminate();await deleteApp(actual);}
 }
});

test("B1 trusted guest intake with real demo Auth and Firestore",{timeout:90000},async()=>{
 // No client SDK dependency or live Firebase credential. Auth REST is
 // explicitly loopback-only; the actual Admin verifier checks revocation.
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19399");
 assert.equal(process.env.GCLOUD_PROJECT,"demo-reflect-r139");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"b1-guest-"+randomUUID());
 const db=getFirestore(actual),realAuth=require("firebase-admin/auth").getAuth(actual);
 const projectId="reflect-ai-staging",app={options:{projectId}};
 let now=Date.now();
 const flag=db.doc(FLAG),refs=[flag],users=[];
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),
   batch:()=>db.batch(),runTransaction:(...args)=>db.runTransaction(...args)};
 const auth={app,verifyIdToken:(token,check)=>{assert.equal(check,true);return realAuth.verifyIdToken(token,true);},
   getUser:uid=>realAuth.getUser(uid)};
 const appCheck={app,verifyToken:async(_,options)=>{
   assert.equal(options.consume,true);
   return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+600}};
 }};
 const opts={db:facade,projectId,auth,appCheck,locallyEnabled:true,clock:()=>now};
 async function guest(){
   const res=await fetch("http://127.0.0.1:19399/identitytoolkit.googleapis.com/v1/accounts:signUp?key=synthetic-only",
     {method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
       headers:{"content-type":"application/json"},body:JSON.stringify({returnSecureToken:true})});
   assert.equal(res.ok,true);
   const data=await res.json();
   assert.equal(typeof data.localId,"string");users.push(data.localId);
   assert.equal(typeof data.idToken,"string");
   const marker=db.doc(MARKERS+"/"+data.localId),job=db.doc(JOBS+"/"+data.localId);
   refs.push(marker,job);
   const claims=await realAuth.verifyIdToken(data.idToken,true);
   assert.equal(claims.uid,data.localId);
   assert.equal(claims.firebase.sign_in_provider,"anonymous");
   return {uid:data.localId,token:data.idToken,marker,job,iat:claims.iat,authTime:claims.auth_time};
 }
 function input(g){
   const appCheckToken="fixture-"+randomUUID();
   refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(appCheckToken).digest("hex")));
   return {body:{confirmed:true},idToken:g.token,appCheckToken};
 }
 async function absent(g){assert.equal((await g.marker.get()).exists,false);assert.equal((await g.job.get()).exists,false);}
 try{
   assert.equal(db.projectId,"demo-reflect-r139");
   await flag.set({enabled:true});
   const owner=await guest(),foreign=await guest(),disabled=await guest(),linked=await guest();
   // Freeze the test clock only AFTER real tokens have been issued.
   // A clock captured before signup can make later tokens appear future-dated.
   now=Date.now();
   for(const g of [owner,foreign,disabled,linked]){
     assert.ok(Number.isSafeInteger(g.authTime)&&Number.isSafeInteger(g.iat));
     assert.ok(g.iat>=g.authTime);
     const age=Math.floor(now/1000)-g.iat;
     assert.ok(age>=0&&age<=300,"fixture token must be fresh before policy checks");
   }
   console.log("B1_GUEST_FIXTURE_FRESHNESS_PASS");
   const defaultOff=createAccountDeletionJob(opts);
   const enabled=createAccountDeletionJob({...opts,allowGuest:true});
   await assert.rejects(defaultOff.request(input(owner)),{message:"account-deletion-guest-policy-required"});
   await absent(owner);
   // A real disabled identity and a formerly anonymous account with linked
   // credentials must not create a deletion pair via the guest policy.
   await realAuth.updateUser(disabled.uid,{disabled:true});
   await assert.rejects(enabled.request(input(disabled)),/account-deletion-unauthenticated|account-deletion-permission-denied/);
   await absent(disabled);
   await realAuth.updateUser(linked.uid,{email:"fixture-"+randomUUID()+"@example.invalid",password:"synthetic-"+randomUUID()});
   assert.ok((await realAuth.getUser(linked.uid)).email);
   await assert.rejects(enabled.request(input(linked)),/account-deletion-unauthenticated|account-deletion-permission-denied/);
   await absent(linked);
   const first=input(owner);
   assert.deepEqual(await enabled.request(first),{status:"accepted"});
   const m=await owner.marker.get(),j=await owner.job.get();
   assert.deepEqual(m.data(),{schemaVersion:1,uid:owner.uid,revokedAtMs:now});
   assert.deepEqual(j.data(),{schemaVersion:1,uid:owner.uid,createdAtMs:now,status:"waiting-drain"});
   await assert.rejects(enabled.request(first),{message:"account-deletion-unauthenticated"});
   assert.deepEqual(await enabled.status(input(owner)),{status:"accepted"});
   assert.deepEqual(await enabled.request(input(owner)),{status:"accepted"});
   assert.equal((await owner.marker.get()).updateTime.isEqual(m.updateTime),true);
   assert.equal((await owner.job.get()).updateTime.isEqual(j.updateTime),true);
   assert.deepEqual(await enabled.status(input(foreign)),{status:"not-requested"});
   await absent(foreign);
   assert.equal((await realAuth.getUser(owner.uid)).disabled,false);
   console.log("B1_GUEST_REAL_AUTH_FIRESTORE_PASS");
 }finally{
   try{
     const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();
     for(const uid of users)await realAuth.deleteUser(uid);
   }finally{await db.terminate();await deleteApp(actual);}
 }
});

test("AD6.2a real Auth identity binding and atomic intake triple",{timeout:90000},async()=>{
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19399");
 assert.equal(process.env.GCLOUD_PROJECT,"demo-reflect-r139");
 const {ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad62-"+randomUUID());
 const db=getFirestore(actual),realAuth=require("firebase-admin/auth").getAuth(actual);
 const projectId="reflect-ai-staging",app={options:{projectId}},key=Buffer.alloc(32,17);
 let now=Date.now(),rollback=false;
 const flag=db.doc(FLAG),refs=[flag],users=[];
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),
  runTransaction:fn=>db.runTransaction(async tx=>{
   let intake=false;
   const wrapped={get:r=>tx.get(r),create(r,d){if(r.path.startsWith(BINDINGS+"/"))intake=true;return tx.create(r,d);},
    set:(...a)=>tx.set(...a),update:(...a)=>tx.update(...a),delete:(...a)=>tx.delete(...a)};
   const result=await fn(wrapped);
   if(rollback&&intake)throw Error("synthetic-binding-rollback");
   return result;
  })};
 const auth={app,verifyIdToken:(token,check)=>{assert.equal(check,true);return realAuth.verifyIdToken(token,true);},getUser:uid=>realAuth.getUser(uid)};
 const appCheck={app,verifyToken:async(_,opts)=>{assert.equal(opts.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+600}};}};
 const opts={db:facade,projectId,auth,appCheck,locallyEnabled:true,allowGuest:true,clock:()=>now};
 async function identity(guest){
  const email=guest?null:"fixture-"+randomUUID()+"@example.invalid";
  const res=await fetch("http://127.0.0.1:19399/identitytoolkit.googleapis.com/v1/accounts:signUp?key=synthetic-only",
   {method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),headers:{"content-type":"application/json"},
    body:JSON.stringify({returnSecureToken:true,...(guest?{}:{email,password:"synthetic-"+randomUUID()})})});
  assert.equal(res.ok,true);const data=await res.json();
  assert.equal(typeof data.localId,"string");users.push(data.localId);
  const uid=data.localId,claims=await realAuth.verifyIdToken(data.idToken,true),user=await realAuth.getUser(uid);
  assert.equal(claims.uid,uid);assert.equal(claims.firebase.sign_in_provider,guest?"anonymous":"password");
  assert.equal(user.uid,uid);assert.equal(user.disabled,false);
  assert.equal(user.providerData.length,guest?0:1);
  const createdAtMs=Date.parse(user.metadata.creationTime);
  assert.ok(Number.isSafeInteger(createdAtMs));assert.ok(Math.floor(createdAtMs/1000)<=claims.auth_time);
  const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),binding=db.doc(BINDINGS+"/"+uid);
  refs.push(marker,job,binding);
  return {uid,token:data.idToken,claims,createdAtMs,email,marker,job,binding};
 }
 function input(g){
  const appCheckToken="fixture-"+randomUUID();
  refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(appCheckToken).digest("hex")));
  return {body:{confirmed:true},idToken:g.token,appCheckToken};
 }
 async function absent(g){for(const ref of [g.marker,g.job,g.binding])assert.equal((await ref.get()).exists,false);}
 async function snapshot(g){return Promise.all([g.marker.get(),g.job.get(),g.binding.get()]);}
 async function unchanged(g,before){
  const after=await snapshot(g);
  for(let i=0;i<3;i++){assert.deepEqual(after[i].data(),before[i].data());assert.equal(after[i].updateTime.isEqual(before[i].updateTime),true);}
 }
 try{
  assert.equal(db.projectId,"demo-reflect-r139");
  await flag.set({enabled:true});
  const guest=await identity(true),registered=await identity(false),legacy=await identity(true),foreign=await identity(true);
  now=Date.now();
  for(const g of [guest,registered,legacy,foreign]){
   const age=Math.floor(now/1000)-g.claims.iat;
   assert.ok(age>=0&&age<=300&&g.claims.iat>=g.claims.auth_time);
  }
  const api=createAccountDeletionJob({...opts,identityBindingEnabled:true,identityBindingKey:key});
  assert.deepEqual(await api.status(input(guest)),{status:"not-requested"});
  await absent(guest);
  rollback=true;
  await assert.rejects(api.request(input(guest)),/synthetic-binding-rollback/);
  await absent(guest);rollback=false;
  console.log("AD6_2A_SDK_TRIPLE_ROLLBACK_PASS");
  for(const g of [guest,registered]){
   assert.deepEqual(await Promise.all([api.request(input(g)),api.request(input(g))]),[{status:"accepted"},{status:"accepted"}]);
   const before=await snapshot(g);
   assert.deepEqual(before[0].data(),{schemaVersion:1,uid:g.uid,revokedAtMs:now});
   assert.deepEqual(before[1].data(),{schemaVersion:1,uid:g.uid,createdAtMs:now,status:"waiting-drain"});
   const binding=before[2].data();
   assert.deepEqual(Object.keys(binding).sort(),["identity","revokedAtMs","schemaVersion","uid"]);
   assert.equal(binding.schemaVersion,1);assert.equal(binding.uid,g.uid);assert.equal(binding.revokedAtMs,now);
   assert.deepEqual(Object.keys(binding.identity).sort(),["createdAtMs","fingerprint","kind"]);
   assert.equal(binding.identity.kind,g===guest?"guest":"password");
   assert.equal(binding.identity.createdAtMs,g.createdAtMs);
   assert.match(binding.identity.fingerprint,/^[0-9a-f]{64}$/);
   if(g.email)assert.equal(JSON.stringify(binding).includes(g.email),false);
   assert.equal(JSON.stringify(binding).includes(g.token),false);
   assert.deepEqual(await api.status(input(g)),{status:"accepted"});
   assert.deepEqual(await api.request(input(g)),{status:"accepted"});await unchanged(g,before);
   const wrong=createAccountDeletionJob({...opts,identityBindingEnabled:true,identityBindingKey:Buffer.alloc(32,18)});
   await assert.rejects(wrong.status(input(g)),/account-identity-attention/);await unchanged(g,before);
   assert.equal((await realAuth.getUser(g.uid)).disabled,false);
  }
  console.log("AD6_2A_SDK_IDENTITY_TRIPLE_PASS");
  await createAccountDeletionJob(opts).request(input(legacy));
  const legacyJob=await legacy.job.get();
  await assert.rejects(api.request(input(legacy)),/account-identity-attention/);
  assert.equal((await legacy.binding.get()).exists,false);
  assert.equal((await legacy.job.get()).updateTime.isEqual(legacyJob.updateTime),true);
  assert.deepEqual(await api.status(input(foreign)),{status:"not-requested"});await absent(foreign);
  const prior=await snapshot(registered);
  await realAuth.updateUser(registered.uid,{emailVerified:true});
  await assert.rejects(api.request(input(registered)),/account-identity-attention|account-deletion-unauthenticated/);
  await unchanged(registered,prior);
  console.log("AD6_2A_SDK_IDENTITY_MISMATCH_PASS");
 }finally{
  try{const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();
   for(const uid of users)await realAuth.deleteUser(uid);
  }finally{await db.terminate();await deleteApp(actual);}
 }
});

test("AD6.2b real demo Auth quarantine recovery and post-Auth denial",{timeout:90000},async()=>{
 const {createDemoAccountAuthQuarantine,ROOT:QUARANTINE,FLAG:QUARANTINE_FLAG}=require("./accountAuthQuarantine.cjs");
 const {ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
 const {createAccountDeletionHttp,PATH,STATUS_PATH}=require("./accountDeletionHttp.cjs");
 const {ORIGIN}=require("./provenanceRetentionDeletionHttp.cjs");
 const http=require("node:http");
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19399");
 assert.equal(process.env.GCLOUD_PROJECT,"demo-reflect-r139");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad62b-"+randomUUID());
 const db=getFirestore(actual),realAuth=require("firebase-admin/auth").getAuth(actual);
 const projectId="reflect-ai-staging",app={options:{projectId}},key=Buffer.alloc(32,19);
 const refs=[db.doc(FLAG),db.doc(QUARANTINE_FLAG)],users=[],events=[];
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),runTransaction:(...args)=>db.runTransaction(...args)};
 const auth={app,verifyIdToken:(token,check)=>{assert.equal(check,true);return realAuth.verifyIdToken(token,true);},getUser:uid=>realAuth.getUser(uid)};
 const appCheck={app,verifyToken:async(_,opts)=>{assert.equal(opts.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(Date.now()/1000)+600}};}};
 const handler=createAccountDeletionHttp({db:facade,projectId,auth,appCheck,locallyEnabled:true,allowGuest:true,identityBindingEnabled:true,identityBindingKey:key});
 const server=http.createServer((req,res)=>{handler(req,res).catch(()=>res.destroy());});
 server.requestTimeout=10000;server.headersTimeout=10000;
 let loseDisable=false,loseRevoke=false;
 // The external operation really completes in the Auth emulator; only
 // its response to the worker is discarded. No real account is involved.
 const workerAuth={app:actual,getUser:uid=>realAuth.getUser(uid),
  async updateUser(uid,delta){assert.deepEqual(delta,{disabled:true});assert.ok(users.includes(uid));events.push(["disable",uid]);
   const result=await realAuth.updateUser(uid,delta);
   if(loseDisable){loseDisable=false;throw Error("synthetic lost disable response");}return result;},
  async revokeRefreshTokens(uid){assert.ok(users.includes(uid));events.push(["revoke",uid]);await realAuth.revokeRefreshTokens(uid);
   if(loseRevoke){loseRevoke=false;throw Error("synthetic lost revoke response");}}};
 const worker=()=>createDemoAccountAuthQuarantine({db,auth:workerAuth,key,locallyEnabled:true});
 async function identity(guest){
  const email=guest?null:"fixture-"+randomUUID()+"@example.invalid";
  const res=await fetch("http://127.0.0.1:19399/identitytoolkit.googleapis.com/v1/accounts:signUp?key=synthetic-only",
   {method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),headers:{"content-type":"application/json"},
    body:JSON.stringify({returnSecureToken:true,...(guest?{}:{email,password:"synthetic-"+randomUUID()})})});
  assert.equal(res.ok,true);const data=await res.json();const uid=data.localId;assert.equal(typeof uid,"string");users.push(uid);
  const claims=await realAuth.verifyIdToken(data.idToken,true);
  assert.equal(claims.uid,uid);assert.equal(claims.firebase.sign_in_provider,guest?"anonymous":"password");
  const marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),binding=db.doc(BINDINGS+"/"+uid),receipt=db.doc(QUARANTINE+"/"+uid);
  refs.push(marker,job,binding,receipt);
  return {uid,token:data.idToken,claims,marker,job,binding,receipt};
 }
 async function post(path,body,g){
  const token="fixture-"+randomUUID();
  refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(token).digest("hex")));
  const res=await fetch("http://127.0.0.1:"+server.address().port+path,{method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),
   headers:{origin:ORIGIN,authorization:"Bearer "+g.token,"x-firebase-appcheck":token,"content-type":"application/json"},body:JSON.stringify(body)});
  return {status:res.status,body:await res.json(),cache:res.headers.get("cache-control")};
 }
 async function snapshot(g){return Promise.all([g.marker.get(),g.job.get(),g.binding.get()]);}
 async function unchanged(g,before){
  const after=await snapshot(g);
  for(let i=0;i<3;i++){assert.deepEqual(after[i].data(),before[i].data());assert.equal(after[i].updateTime.isEqual(before[i].updateTime),true);}
 }
 const accepted={status:200,body:{status:"accepted"},cache:"no-store, private"};
 const denied={status:401,body:{error:"unauthenticated"},cache:"no-store, private"};
 const attention={message:"account-quarantine-attention"};
 try{
  assert.equal(db.projectId,"demo-reflect-r139");
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  await refs[0].set({enabled:true});await refs[1].set({enabled:true});
  const guest=await identity(true),registered=await identity(false),foreign=await identity(true);
  await assert.rejects(worker().advance(foreign.uid),attention);
  assert.equal((await foreign.receipt.get()).exists,false);assert.deepEqual(events,[]);
  for(const g of [guest,registered]){
   assert.deepEqual(await post(PATH,{confirmed:true},g),{...accepted,status:202});
   assert.deepEqual(await post(STATUS_PATH,{},g),accepted);
   const before=await snapshot(g);
   assert.deepEqual(await worker().advance(g.uid),{status:"disable-pending"});
   assert.equal((await g.receipt.get()).data().phase,"disable-pending");
   assert.equal((await realAuth.getUser(g.uid)).disabled,false);
   assert.equal(events.filter(e=>e[1]===g.uid).length,0);
   // Fault injection is deliberate for guest; registered exercises normal path.
   if(g===guest){
    loseDisable=true;await assert.rejects(worker().advance(g.uid),attention);
    assert.equal((await g.receipt.get()).data().phase,"disable-pending");
    assert.equal((await realAuth.getUser(g.uid)).disabled,true);
   }
   assert.deepEqual(await worker().advance(g.uid),{status:"revoke-pending"});
   assert.equal((await realAuth.getUser(g.uid)).disabled,true);
   assert.equal(events.filter(e=>e[0]==="disable"&&e[1]===g.uid).length,1);
   await assert.rejects(realAuth.verifyIdToken(g.token,true),{code:"auth/user-disabled"});
   assert.deepEqual(await post(STATUS_PATH,{},g),denied);
   // Revoke in a later second than original auth_time. A timestamp equal
   // to auth_time is not proof of invalidation of that older token.
   const delay=(g.claims.auth_time+1)*1000-Date.now()+50;
   if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
   if(g===guest){
    loseRevoke=true;await assert.rejects(worker().advance(g.uid),attention);
    assert.equal((await g.receipt.get()).data().phase,"revoke-pending");
   }
   assert.deepEqual(await worker().advance(g.uid),{status:"auth-quarantined"});
   const receipt=await g.receipt.get(),row=receipt.data(),current=await realAuth.getUser(g.uid);
   assert.equal(row.phase,"quarantined");assert.equal(row.uid,g.uid);
   assert.equal(row.fingerprint,before[2].data().identity.fingerprint);
   assert.equal(current.disabled,true);assert.equal(row.tokensValidAfterMs,Date.parse(current.tokensValidAfterTime));
   assert.ok(row.tokensValidAfterMs>g.claims.auth_time*1000);
   assert.equal(events.filter(e=>e[0]==="revoke"&&e[1]===g.uid).length,g===guest?2:1);
   assert.deepEqual(await post(STATUS_PATH,{},g),denied);
   assert.deepEqual(await post(PATH,{confirmed:true},g),denied);
   const count=events.length;
   assert.deepEqual(await worker().advance(g.uid),{status:"auth-quarantined"});
   assert.equal(events.length,count);
   assert.equal((await g.receipt.get()).updateTime.isEqual(receipt.updateTime),true);
   await unchanged(g,before);
   // Quarantine never deletes the user or implies completion of data cleanup.
   assert.equal((await realAuth.getUser(g.uid)).uid,g.uid);
  }
  assert.deepEqual(await post(STATUS_PATH,{},foreign),{status:200,body:{status:"not-requested"},cache:"no-store, private"});
  assert.equal((await realAuth.getUser(foreign.uid)).disabled,false);
  for(const ref of [foreign.marker,foreign.job,foreign.binding,foreign.receipt])assert.equal((await ref.get()).exists,false);
  console.log("AD6_2B_SDK_QUARANTINE_RECEIPT_PASS");
  console.log("AD6_2B_SDK_AMBIGUOUS_AUTH_RECOVERY_PASS");
  console.log("AD6_2B_SDK_POST_AUTH_DENIAL_PASS");
 }finally{
  try{if(server.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
   const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();
   for(const uid of users)await realAuth.deleteUser(uid);
  }finally{await db.terminate();await deleteApp(actual);}
 }
});


// AD6.3a feasibility, not an application auth implementation. Real demo
// Auth, session cookie and Firestore Admin only. No live credentials, no
// public route, no actual user migration, no claim about deployed provider.
test("AD6.3a server-exclusive identity credential boundary feasibility", {timeout:90000},async()=>{
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19399");
 assert.equal(process.env.GCLOUD_PROJECT,"demo-reflect-r139");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad63-authority-"+randomUUID());
 const db=getFirestore(actual),auth=require("firebase-admin/auth").getAuth(actual);
 const {randomBytes,scryptSync,timingSafeEqual}=require("node:crypto");
 const users=[],refs=[];
 const newSecret=()=>randomBytes(32).toString("base64url");
 const email=()=>randomUUID()+"@example.invalid";
 async function authRest(action,body){
  assert.ok(["signInWithPassword","update","lookup"].includes(action));
  const response=await fetch("http://127.0.0.1:19399/identitytoolkit.googleapis.com/v1/accounts:"+action+"?key=synthetic-only",{
   method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
   headers:{"content-type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();
  return {ok:response.ok,data};
 }
 async function readAs(token,path){
  const response=await fetch("http://127.0.0.1:19381/v1/projects/demo-reflect-r139/databases/(default)/documents/"+path,{
   redirect:"error",signal:AbortSignal.timeout(10000),
   headers:token===null?{}:{authorization:"Bearer "+token}});
  let data;
  try{data=await response.json();}catch{/* redacted classification only */}
  const error=data?.error;
  const canonical=["UNAUTHENTICATED","PERMISSION_DENIED","INVALID_ARGUMENT","UNKNOWN","INTERNAL"];
  const category=canonical.includes(error?.status)?error.status:"other";
  const tokenRejected=typeof error?.message==="string"&&/token|jwt|authenticat|credential|bearer/i.test(error.message);
  // Retain only fixed categories and booleans, never document text, raw
  // error messages, credentials or request headers.
  return {status:response.status,category,tokenRejected,
   errorOnly:!!data&&typeof data==="object"&&Object.keys(data).length===1&&
    !!error&&typeof error==="object"&&error.code===response.status,
   document:!!data&&typeof data==="object"&&
    (Object.hasOwn(data,"name")||Object.hasOwn(data,"fields")),
   baseline:data?.fields?.value?.stringValue==="synthetic-owner-baseline"};
 }
 function assertDenied(label,result){
  console.log("AD6_3A_FIRESTORE_BOUNDARY "+label+" "+JSON.stringify(result));
  assert.equal(result.document,false,label+": no document returned");
  assert.equal(result.baseline,false,label+": no baseline returned");
  assert.equal(result.errorOnly,true,label+": structured error required");
  // A syntactically malformed bearer may be rejected before Rules.
  // Do not accept arbitrary 400, 5xx, missing documents or redirect.
  const rejected=(result.status===401&&result.category==="UNAUTHENTICATED")||
   (result.status===403&&result.category==="PERMISSION_DENIED")||
   (result.status===400&&result.category==="INVALID_ARGUMENT"&&result.tokenRejected);
  assert.equal(rejected,true,label+": explicit auth or malformed-token rejection required");
 }
 async function addOwner(properties={}){
  const uid="fixture-"+randomUUID();
  await auth.createUser({uid,...properties});users.push(uid);
  const ref=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/diaryNotes/authority-baseline");
  refs.push(ref);await ref.set({value:"synthetic-owner-baseline"});
  return {uid,ref};
 }
 async function passwordLogin(address,password){
  const result=await authRest("signInWithPassword",{email:address,password,returnSecureToken:true});
  assert.equal(result.ok,true,"synthetic provider login must succeed");
  assert.equal(typeof result.data.idToken,"string");
  return result.data.idToken;
 }
 async function cookieFor(token,uid){
  const cookie=await auth.createSessionCookie(token,{expiresIn:300000});
  const claims=await auth.verifySessionCookie(cookie,true);
  assert.equal(claims.uid===uid,true,"server session verified for original UID");
  return cookie;
 }
 try{
  assert.equal(db.projectId,"demo-reflect-r139");
  // Negative control: moving the login and session cookie to the server
  // does not stop a client that still knows a valid provider password.
  const oldEmail=email(),oldPassword=newSecret();
  const legacy=await addOwner({email:oldEmail,password:oldPassword});
  const serverToken=await passwordLogin(oldEmail,oldPassword);
  await cookieFor(serverToken,legacy.uid);
  const direct=await passwordLogin(oldEmail,oldPassword);
  assert.equal((await auth.verifyIdToken(direct,true)).uid===legacy.uid,true,
   "public password still grants direct Firebase identity token");
  const positive=await readAs(direct,legacy.ref.path);
  assert.equal(positive.status===200&&positive.document&&positive.baseline,true,"positive control direct Firestore access");
  console.log("AD6_3A_COOKIE_ONLY_PUBLIC_PASSWORD_BYPASS_CONFIRMED");

  // New, never-exposed identity fixture. Start with server-created
  // providerless UID and existing data, then server-owned credential
  // enrollment preserves the UID. The user-facing password/address
  // are deliberately not Firebase provider credentials. This is NOT
  // a migration of a previously issued browser Auth token.
  const owner=await addOwner(),foreign=await addOwner();
  const before=await auth.getUser(owner.uid);
  assert.equal(before.providerData.length,0);
  const appEmail=email(),appPassword=newSecret(),privateEmail=email(),privatePassword=newSecret();
  const salt=randomBytes(16),digest=scryptSync(appPassword,salt,32);
  await auth.updateUser(owner.uid,{email:privateEmail,password:privatePassword});
  const upgraded=await auth.getUser(owner.uid);
  assert.equal(upgraded.uid===owner.uid,true,"server enrollment preserves UID");
  assert.equal(upgraded.providerData.some(p=>p.providerId==="password"),true);
  assert.deepEqual((await owner.ref.get()).data(),{value:"synthetic-owner-baseline"});

  // Fixture server verifies a distinct synthetic app credential and
  // stores the real Firebase session server-side behind an opaque key.
  // In-memory session map here is deliberate; durability/CSRF/rate limits,
  // recovery, verification and credential rotation are separate gates.
  const sessions=new Map();
  async function login(address,password){
   if(address!==appEmail||!timingSafeEqual(scryptSync(password,salt,32),digest))return null;
   const token=await passwordLogin(privateEmail,privatePassword);
   const cookie=await cookieFor(token,owner.uid),opaque=newSecret();
   sessions.set(opaque,cookie);
   return {session:opaque};
  }
  async function readNote(session){
   const cookie=sessions.get(session);
   if(!cookie)return null;
   const claims=await auth.verifySessionCookie(cookie,true);
   const path="artifacts/reflect-8fdc8/users/"+claims.uid+"/diaryNotes/authority-baseline";
   return (await db.doc(path).get()).data();
  }
  assert.equal(await login(appEmail,newSecret()),null);
  const client=await login(appEmail,appPassword);
  assert.deepEqual(Object.keys(client),["session"]);
  assert.equal(typeof client.session,"string");
  assert.deepEqual(await readNote(client.session),{value:"synthetic-owner-baseline"});
  assert.equal(await readNote(newSecret()),null);
  // Actual provider and Firestore endpoints, not synthetic HTTP results.
  // Even knowledge of the provider email is insufficient with the app password.
  for(const address of [appEmail,privateEmail]){
   const result=await authRest("signInWithPassword",{email:address,password:appPassword,returnSecureToken:true});
   assert.equal(result.ok,false,"app credential cannot mint owner provider token");
   assert.equal(Boolean(result.data.idToken),false);
  }
  const denied=await authRest("update",{idToken:client.session,displayName:"unexpected-fixture-change",returnSecureToken:true});
  assert.equal(denied.ok,false,"opaque application session cannot mutate Firebase identity");
  // First prove that the target exists and the same REST endpoint
  // enforces Rules for a valid foreign token and absent credentials.
  const targetToken=await passwordLogin(privateEmail,privatePassword);
  const own=await readAs(targetToken,owner.ref.path);
  assert.equal(own.status===200&&own.document&&own.baseline,true,"target positive control");
  assertDenied("foreign-valid-token",await readAs(direct,owner.ref.path));
  assertDenied("no-bearer",await readAs(null,owner.ref.path));
  assertDenied("opaque-session",await readAs(client.session,owner.ref.path));
  assert.equal((await auth.getUser(owner.uid)).displayName===upgraded.displayName,true);
  assert.deepEqual((await foreign.ref.get()).data(),{value:"synthetic-owner-baseline"});
  sessions.delete(client.session);
  assert.equal(await readNote(client.session),null,"application session removal blocks server read");
  console.log("AD6_3A_FRESH_SERVER_HELD_CREDENTIAL_BOUNDARY_PASS");
  // No assertion about legacy token expiry, provider reset channels,
  // externally issued tokens, distributed operation fencing or production.
  console.log("AD6_3A_FEASIBILITY_FIRST_BOUNDARY_COMPLETE");
 }finally{
  try{
   const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();
   for(const uid of users)await auth.deleteUser(uid);
  }finally{await db.terminate();await deleteApp(actual);}
 }
});


// AD6.3a legacy cutover diagnostic: deliberately measure residual provider
// powers after Admin credential rotation/revocation. Success means the
// experiment obtained and checked outcomes, NOT that cutover is safe.
// All accounts and out-of-band codes are generated inside the demo emulator.
test("AD6.3a legacy credential cutover and pre-issued reset code feasibility", {timeout:90000},async()=>{
 assert.equal(process.env.FIREBASE_AUTH_EMULATOR_HOST,"127.0.0.1:19399");
 assert.equal(process.env.GCLOUD_PROJECT,"demo-reflect-r139");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"ad63-cutover-"+randomUUID());
 const db=getFirestore(actual),auth=require("firebase-admin/auth").getAuth(actual);
 const {randomBytes}=require("node:crypto");
 const secret=()=>randomBytes(32).toString("base64url");
 const address=()=>randomUUID()+"@example.invalid";
 const uid="fixture-"+randomUUID(),oldEmail=address(),oldPassword=secret(),newEmail=address(),newPassword=secret();
 const ref=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/diaryNotes/cutover-baseline");
 let created=false;
 const allowedErrors=new Set(["EMAIL_NOT_FOUND","INVALID_PASSWORD","INVALID_LOGIN_CREDENTIALS","INVALID_ID_TOKEN","TOKEN_EXPIRED","USER_DISABLED","USER_NOT_FOUND","INVALID_REFRESH_TOKEN","INVALID_GRANT","INVALID_OOB_CODE","EXPIRED_OOB_CODE","CREDENTIAL_TOO_OLD_LOGIN_AGAIN","INVALID_EMAIL","INVALID_CREDENTIAL"]);
 async function post(url,body,form=false){
  const res=await fetch("http://127.0.0.1:19399/"+url,{method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),headers:{"content-type":form?"application/x-www-form-urlencoded":"application/json"},body:form?new URLSearchParams(body).toString():JSON.stringify(body)});
  const data=await res.json();
  return {ok:res.ok,status:res.status,data};
 }
 const rest=(action,body)=>post("identitytoolkit.googleapis.com/v1/accounts:"+action+"?key=synthetic-only",body);
 const login=(email,password)=>rest("signInWithPassword",{email,password,returnSecureToken:true});
 function rejected(label,r){
  const raw=r.data?.error?.message;
  const code=typeof raw==="string"?raw.split(" : ")[0]:"";
  assert.equal(!r.ok&&[400,401,403].includes(r.status)&&allowedErrors.has(code),true,label+": expected explicit provider rejection");
  assert.equal(Boolean(r.data?.idToken||r.data?.id_token),false,label+": no token");
  return code;
 }
 function mark(label,value){console.log("AD6_3A_LEGACY_CUTOVER "+label+" "+JSON.stringify(value));}
 try{
  assert.equal(db.projectId,"demo-reflect-r139");
  await auth.createUser({uid,email:oldEmail,password:oldPassword});created=true;
  await ref.set({value:"synthetic-cutover-baseline"});
  const old=await login(oldEmail,oldPassword);
  assert.equal(old.ok,true);assert.equal(typeof old.data.idToken,"string");assert.equal(typeof old.data.refreshToken,"string");
  const claims=await auth.verifyIdToken(old.data.idToken,true);
  assert.equal(claims.uid===uid,true);
  // Create a real password-reset action code BEFORE cutover. The emulator
  // admin inspection API is used only to retrieve this synthetic code.
  const requested=await rest("sendOobCode",{requestType:"PASSWORD_RESET",email:oldEmail});
  assert.equal(requested.ok,true,"pre-cutover reset code requested");
  const codesResponse=await fetch("http://127.0.0.1:19399/emulator/v1/projects/demo-reflect-r139/oobCodes",{redirect:"error",signal:AbortSignal.timeout(10000)});
  assert.equal(codesResponse.ok,true);
  const codes=(await codesResponse.json()).oobCodes;
  const matches=codes.filter(c=>c.email===oldEmail&&c.requestType==="PASSWORD_RESET");
  assert.equal(matches.length,1,"one synthetic pre-issued reset code");
  const code=matches[0].oobCode;
  assert.equal(typeof code,"string");
  // Use a later whole second so revocation cannot be mistaken for a
  // boundary equal to the original authentication timestamp.
  const delay=(claims.auth_time+1)*1000-Date.now()+50;
  if(delay>0)await new Promise(resolve=>setTimeout(resolve,delay));
  await auth.updateUser(uid,{email:newEmail,password:newPassword});
  await auth.revokeRefreshTokens(uid);
  const migrated=await auth.getUser(uid);
  assert.equal(migrated.uid===uid&&migrated.email===newEmail,true);
  assert.ok(Date.parse(migrated.tokensValidAfterTime)>claims.auth_time*1000);
  assert.deepEqual((await ref.get()).data(),{value:"synthetic-cutover-baseline"});
  for(const [label,email,password] of [["old-pair",oldEmail,oldPassword],["new-email-old-password",newEmail,oldPassword]]){
   const r=await login(email,password);mark(label,{denied:rejected(label,r)});
  }
  const fresh=await login(newEmail,newPassword);
  assert.equal(fresh.ok,true);assert.equal((await auth.verifyIdToken(fresh.data.idToken,true)).uid===uid,true);
  let oldAdminRejected=false;
  try{await auth.verifyIdToken(old.data.idToken,true);}catch(e){assert.equal(e.code,"auth/id-token-revoked");oldAdminRejected=true;}
  assert.equal(oldAdminRejected,true,"revocation-aware Admin verifies old token rejected");
  mark("admin-revocation",{rejected:true});
  const refresh=await post("securetoken.googleapis.com/v1/token?key=synthetic-only",{grant_type:"refresh_token",refresh_token:old.data.refreshToken},true);
  if(refresh.ok){
   assert.equal(typeof refresh.data.id_token,"string");
   assert.equal((await auth.verifyIdToken(refresh.data.id_token,false)).uid===uid,true);
   mark("old-refresh",{accepted:true});
   // Token minting alone does not establish usable identity authority.
   const renewed=await auth.verifyIdToken(refresh.data.id_token,false);
   let adminAccepted=true;
   try{await auth.verifyIdToken(refresh.data.id_token,true);}catch(e){
    assert.equal(e.code,"auth/id-token-revoked");adminAccepted=false;
   }
   mark("old-refresh-new-id-admin",{accepted:adminAccepted,
    authTimePreserved:renewed.auth_time===claims.auth_time,
    issuedAfterRevocation:renewed.iat>=Math.floor(Date.parse(migrated.tokensValidAfterTime)/1000)});
   // Use an idempotent benign lookup, not a mutation that would alter the
   // remaining accepted stale-token diagnostic's baseline.
   const lookup=await rest("lookup",{idToken:refresh.data.id_token});
   if(lookup.ok){
    assert.equal(lookup.data.users?.length===1&&lookup.data.users[0].localId===uid,true);
    mark("old-refresh-new-id-lookup",{accepted:true});
   }else mark("old-refresh-new-id-lookup",{accepted:false,reason:rejected("old-refresh-new-id-lookup",lookup)});
  }else mark("old-refresh",{accepted:false,reason:rejected("old-refresh",refresh)});
  // Auth REST and Firestore do not necessarily use Admin's revocation
  // check. Probe benign profile mutation, not deletion or real user data.
  const change=await rest("update",{idToken:old.data.idToken,displayName:"synthetic-stale-token-change",returnSecureToken:true});
  if(change.ok){
   assert.equal((await auth.getUser(uid)).displayName==="synthetic-stale-token-change",true);
   mark("old-id-mutation",{accepted:true});
  }else{
   assert.equal((await auth.getUser(uid)).displayName===migrated.displayName,true);
   mark("old-id-mutation",{accepted:false,reason:rejected("old-id-mutation",change)});
  }
  const read=await fetch("http://127.0.0.1:19381/v1/projects/demo-reflect-r139/databases/(default)/documents/"+ref.path,{redirect:"error",signal:AbortSignal.timeout(10000),headers:{authorization:"Bearer "+old.data.idToken}});
  const payload=await read.json();
  if(read.ok){
   assert.equal(payload?.fields?.value?.stringValue==="synthetic-cutover-baseline",true);
   mark("old-id-firestore",{accepted:true,status:read.status});
  }else{
   assert.equal([401,403].includes(read.status)&&["UNAUTHENTICATED","PERMISSION_DENIED"].includes(payload?.error?.status)&&!payload?.fields,true);
   mark("old-id-firestore",{accepted:false,status:read.status});
  }
  // Apply exactly the code generated before rotation. If it still works,
  // prove whether it restores a usable password for the SAME UID.
  const resetPassword=secret();
  const reset=await rest("resetPassword",{oobCode:code,newPassword:resetPassword});
  if(reset.ok){
   const observed=await auth.getUser(uid);
   const regained=await login(observed.email,resetPassword);
   assert.equal(regained.ok,true,"accepted reset must grant usable credential");
   assert.equal((await auth.verifyIdToken(regained.data.idToken,false)).uid===uid,true);
   mark("preissued-reset",{accepted:true,sameUid:true});
  }else mark("preissued-reset",{accepted:false,reason:rejected("preissued-reset",reset)});
  assert.deepEqual((await ref.get()).data(),{value:"synthetic-cutover-baseline"});
  console.log("AD6_3A_LEGACY_CUTOVER_DIAGNOSTIC_COMPLETE");
  // The prior PASSWORD_RESET code was only one recovery channel.
  // Generate a genuine RECOVER_EMAIL action via the synthetic client
  // email change, then rotate credentials via Admin as before.
  // No assumption that the emulator generates this code or matches live.
  const recoveryOld=address(),recoveryChanged=address(),recoveryPrivate=address();
  const recoveryPassword=secret(),recoveryPrivatePassword=secret();
  const recoveryUid="fixture-"+randomUUID();
  await auth.createUser({uid:recoveryUid,email:recoveryOld,password:recoveryPassword,emailVerified:true});
  try{
   const original=await login(recoveryOld,recoveryPassword);
   assert.equal(original.ok,true);
   const changed=await rest("update",{idToken:original.data.idToken,email:recoveryChanged,returnSecureToken:true});
   assert.equal(changed.ok,true,"synthetic email change must succeed");
   assert.equal((await auth.getUser(recoveryUid)).email===recoveryChanged,true);
   const response=await fetch("http://127.0.0.1:19399/emulator/v1/projects/demo-reflect-r139/oobCodes",{redirect:"error",signal:AbortSignal.timeout(10000)});
   assert.equal(response.ok,true);
   const rows=(await response.json()).oobCodes;
   assert.ok(Array.isArray(rows));
   const recoveryCodes=rows.filter(row=>row.requestType==="RECOVER_EMAIL"&&(row.email===recoveryOld||row.email===recoveryChanged||row.newEmail===recoveryOld));
   assert.ok(recoveryCodes.length<=1,"ambiguous synthetic recover-email codes");
   await auth.updateUser(recoveryUid,{email:recoveryPrivate,password:recoveryPrivatePassword});
   await auth.revokeRefreshTokens(recoveryUid);
   assert.equal((await auth.getUser(recoveryUid)).email===recoveryPrivate,true);
   if(recoveryCodes.length===0){
    mark("recover-email",{generated:false,conclusion:"emulator-coverage-unproven"});
   }else{
    assert.equal(typeof recoveryCodes[0].oobCode,"string");
    const recovered=await rest("update",{oobCode:recoveryCodes[0].oobCode});
    const observed=await auth.getUser(recoveryUid);
    if(recovered.ok){
     assert.equal(observed.uid===recoveryUid,true);
     const restoredOld=observed.email===recoveryOld;
     const restoredIntermediate=observed.email===recoveryChanged;
     assert.equal(restoredOld||restoredIntermediate||observed.email===recoveryPrivate,true);
     mark("recover-email",{generated:true,accepted:true,restoredOld,restoredIntermediate,privateEmailRetained:observed.email===recoveryPrivate});
    }else{
     assert.equal(observed.email===recoveryPrivate,true);
     mark("recover-email",{generated:true,accepted:false,reason:rejected("recover-email",recovered)});
    }
   }
   console.log("AD6_3A_RESIDUAL_AUTH_RECOVERY_DIAGNOSTIC_COMPLETE");
  }finally{await auth.deleteUser(recoveryUid);}
 }finally{
  try{await ref.delete();if(created)await auth.deleteUser(uid);}
  finally{await db.terminate();await deleteApp(actual);}
 }
});

test("A6 composed account deletion demo intake/status, real guest identity and drain", {timeout:90000},async()=>{
 const http=require("node:http");
 const {createAccountDeletionDemoRuntime,createAccountRuntimeCandidate}=require("../railway/accountRuntimeCandidate.cjs");
 const {PATH,STATUS_PATH}=require("./accountDeletionHttp.cjs");
 const {ORIGIN}=require("./provenanceRetentionDeletionHttp.cjs");
 const {ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
 const {FieldValue}=require("firebase-admin/firestore");
 const {createAccountAcceptanceScheduler,SWEEP_PATH,FLAG:SCHEDULER,POLL_DELAY_MS}=require("./accountAcceptanceScheduler.cjs");
 const {FLAG:CLEANUP,ROOT:LEASES}=require("./accountCleanupLease.cjs");
 const {FLAG:ACCEPTANCE}=require("./accountAcceptanceCleanup.cjs");
 const {ROOT:PROGRESS}=require("./accountDiscoveryCheckpoint.cjs");
 const actual=initializeApp({projectId:"demo-reflect-r139"},"a6-compose-"+randomUUID()),db=getFirestore(actual);
 const realAuth=require("firebase-admin/auth").getAuth(actual);
 const projectId="reflect-ai-staging",app={options:{projectId}};
 let now=Date.now(),server,dispatch;
 const flag=db.doc(FLAG),refs=[flag],users=[];
 const facade={projectId,doc:p=>db.doc(p),collection:p=>db.collection(p),batch:()=>db.batch(),
   runTransaction:(...args)=>db.runTransaction(...args)};
 const auth={app,verifyIdToken:(token,check)=>realAuth.verifyIdToken(token,check),getUser:uid=>realAuth.getUser(uid)};
 const verifyToken=async(_,opts)=>{assert.equal(opts.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+600}};};
 const provenance={activeKeyId:"fixture",keys:[{keyId:"fixture",key:Buffer.alloc(32,7)}]};
 const opts={emulatorDb:db,emulatorAuth:realAuth,fixtureAppCheck:verifyToken,identityBindingKey:Buffer.alloc(32,9),provenance,clock:()=>now};
 async function guest(){
  const res=await fetch("http://127.0.0.1:19399/identitytoolkit.googleapis.com/v1/accounts:signUp?key=synthetic-only",
    {method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),headers:{"content-type":"application/json"},body:JSON.stringify({returnSecureToken:true})});
  assert.equal(res.ok,true);const data=await res.json();users.push(data.localId);
  const uid=data.localId,marker=db.doc(MARKERS+"/"+uid),job=db.doc(JOBS+"/"+uid),binding=db.doc(BINDINGS+"/"+uid);
  refs.push(marker,job,binding,db.doc(ADMISSIONS+"/"+uid));
  return {uid,token:data.idToken,marker,job,binding};
 }
 function token(){const value="fixture-"+randomUUID();refs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(value).digest("hex")));return value;}
 async function post(path,body,owner,appToken=token()){
  const response=await fetch("http://127.0.0.1:"+server.address().port+path,{method:"POST",redirect:"error",signal:AbortSignal.timeout(15000),headers:{origin:ORIGIN,authorization:"Bearer "+owner.token,"x-firebase-appcheck":appToken,"content-type":"application/json"},body:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 }
 try{
  const owner=await guest(),foreign=await guest();now=Date.now();
  const shared={db:facade,projectId,locallyEnabled:true,clock:()=>now};
  const admission=createProviderAdmission(shared),drain=createAccountDrainCoordinator(shared);
  const ticket=await admission.admit(owner.uid);
  // Same owner and same durable job drive the existing worker. Seed only
  // synthetic direct turns/acceptances, including a missing session parent.
  const parent=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner.uid+"/sessions/s1");
  const turn=parent.collection("turns").doc("t1"),event=parent.collection("acceptances").doc("a1");
  const unknown=turn.collection("unknown").doc("child");
  const foreignTurn=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+foreign.uid+"/sessions/s1/turns/t1");
  const progress=db.doc(PROGRESS+"/"+owner.uid);
  const flags=[SCHEDULER,CLEANUP,ACCEPTANCE].map(p=>db.doc(p));
  refs.push(parent,turn,event,unknown,foreignTurn,progress,db.doc(LEASES+"/"+owner.uid),db.doc(SWEEP_PATH),...flags,
   progress.collection("pages").doc("00001"),progress.collection("targets").doc("s1"),progress.collection("acceptanceReceipts").doc("s1"),
   ...["enqueue","acceptanceRetry","acceptanceCadence","acceptancePass","acceptanceCycle","turnScrub"].map(id=>progress.collection("control").doc(id)));
  const privateTurn={synthetic:true,billedPossible:true,provenance:{source:"fixture"},executionIdentity:{method:"support"},executionDispatchDigest:"a".repeat(64)};
  const seed=db.batch();
  for(const ref of flags)seed.create(ref,{enabled:true});
  seed.create(turn,privateTurn);seed.create(foreignTurn,privateTurn);
  seed.create(event,{synthetic:true});seed.create(unknown,{synthetic:true});
  await seed.commit();
  assert.equal((await parent.get()).exists,false);
  const scheduler=()=>createAccountAcceptanceScheduler({db,projectId:"demo-reflect-r139",locallyEnabled:true,clock:()=>now,
   leaseMs:30000,demoDiscovery:true,demoTurnScrub:true,demoDrain:true});
  async function nextPoll(key,deleted=0){
   now+=POLL_DELAY_MS;
   const result=await scheduler().runOnce();
   assert.equal(result.status,"processed");assert.equal(result.scanned,1);assert.equal(result.deleted,deleted);
   assert.equal(result.health[key],1);assert.equal(Object.values(result.health).reduce((a,b)=>a+b,0),1);
  }
  await flag.set({enabled:true});
  assert.throws(()=>createAccountDeletionDemoRuntime({...opts,emulatorDb:{projectId}}),/unsafe-account-deletion-demo-runtime/);
  dispatch=createAccountRuntimeCandidate({...shared,appId:APP_ID,origin:ORIGIN,auth,appCheck:{app,verifyToken},deleteField:()=>FieldValue.delete(),provenance});
  server=http.createServer((req,res)=>Promise.resolve(dispatch(req,res)).catch(()=>res.destroy()));
  await new Promise((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve);});
  assert.equal((await post(PATH,{confirmed:true},owner)).status,404,"ordinary candidate keeps account route unregistered");
  assert.equal((await owner.marker.get()).exists,false);
  dispatch=createAccountDeletionDemoRuntime(opts);
  assert.deepEqual(await post(STATUS_PATH,{},owner),{status:200,body:{status:"not-requested"}});
  assert.equal((await post(PATH,{confirmed:true,uid:foreign.uid},owner)).status,400);
  const appToken=token();
  assert.deepEqual(await post(PATH,{confirmed:true},owner,appToken),{status:202,body:{status:"accepted"}});
  assert.equal((await owner.binding.get()).data().identity.kind,"guest");
  assert.equal((await owner.job.get()).data().status,"waiting-drain");
  assert.equal((await post(STATUS_PATH,{},owner,appToken)).status,401);
  assert.deepEqual(await post(STATUS_PATH,{},owner),{status:200,body:{status:"accepted"}});
  const prior=await owner.job.get();
  assert.deepEqual(await post(PATH,{confirmed:true},owner),{status:202,body:{status:"accepted"}});
  assert.ok((await owner.job.get()).updateTime.isEqual(prior.updateTime));
  assert.deepEqual(await post(STATUS_PATH,{},foreign),{status:200,body:{status:"not-requested"}});
  assert.equal((await foreign.marker.get()).exists,false);
  await assert.rejects(admission.admit(owner.uid),/account-revoked/);
  assert.deepEqual(await drain.advance(owner.uid),{status:"waiting-drain"});
  const waiting=await scheduler().runOnce();
  assert.equal(waiting.status,"processed");assert.equal(waiting.scanned,1);
  assert.equal(waiting.health.waitingDrain,1);assert.equal(waiting.deleted,0);
  assert.equal((await owner.job.get()).data().status,"waiting-drain");
  assert.equal((await progress.get()).exists,false);
  assert.deepEqual((await turn.get()).data(),privateTurn);
  assert.equal((await event.get()).exists,true);
  assert.equal(await admission.release(ticket),true);
  // The scheduler advances the existing durable job after settlement,
  // without an operator calling drain.advance or a cleanup in the same poll.
  await nextPoll("drainObserved");
  assert.equal((await owner.job.get()).data().status,"drained");
  assert.equal((await progress.get()).exists,false);
  assert.deepEqual((await turn.get()).data(),privateTurn);
  console.log("A6_ACCOUNT_SCHEDULER_DRAIN_DEMO_PASS");
  await nextPoll("discoveryAdvanced");
  await nextPoll("enqueued");
  await nextPoll("batchDeleted",1);
  await nextPoll("targetObserved");
  await nextPoll("passObserved");
  assert.equal((await event.get()).exists,false);
  assert.deepEqual((await turn.get()).data(),{synthetic:true,billedPossible:true});
  assert.deepEqual((await foreignTurn.get()).data(),privateTurn);
  assert.deepEqual((await unknown.get()).data(),{synthetic:true});
  assert.equal((await parent.get()).exists,false);
  assert.equal((await owner.job.get()).data().status,"drained");
  // Intake status is deliberately accepted, not physical erasure.
  assert.deepEqual(await post(STATUS_PATH,{},owner),{status:200,body:{status:"accepted"}});
  console.log("A6_ACCOUNT_INTAKE_TO_SCRUB_DEMO_PASS");
  assert.equal((await realAuth.getUser(owner.uid)).disabled,false);
  await flag.set({enabled:false});
  assert.equal((await post(PATH,{confirmed:true},foreign)).status,503);
  assert.equal((await foreign.job.get()).exists,false);
  console.log("A6_ACCOUNT_DELETION_DEMO_DISPATCH_DRAIN_PASS");
 }finally{
  try{
   if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
   const batch=db.batch();for(const ref of new Map(refs.map(r=>[r.path,r])).values())batch.delete(ref);await batch.commit();
   for(const uid of users)await realAuth.deleteUser(uid);
  }finally{await db.terminate();await deleteApp(actual);}
 }
});
