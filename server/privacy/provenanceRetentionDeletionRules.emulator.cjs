"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const admin=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const web=require("firebase/app"),auth=require("firebase/auth"),fs=require("firebase/firestore");
const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
test("candidate rules block direct session delete and revoked ID reuse; preserve owner operations",async()=>{
 const app=admin.initializeApp({projectId:"demo-reflect-r139"});
 const db=getFirestore(app),clients=[];
 async function client(name){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},name);
   const a=auth.getAuth(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
   const store=fs.getFirestore(app);
   fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
   clients.push({app,store});
   return {store,uid:(await auth.signInAnonymously(a)).user.uid};
 }
 const denied=e=>e.code==="permission-denied";
 try{
   const alice=await client("deletion-alice"),bob=await client("deletion-bob");
   const root="artifacts/reflect-8fdc8/users/"+alice.uid;
   const session=fs.doc(alice.store,root,"sessions","s1");
   const goal=fs.doc(alice.store,root,"goals","g1");
   const guard=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+alice.uid+"/sessions/s1");
   await fs.setDoc(session,{chatHistory:[]});
   const child=db.doc(session.path+"/historical/c1");
   const deep=db.doc(session.path+"/historical/missing/nested/c2");
   const active=db.doc(root+"/sessions/s2/historical/c1");
   for(const ref of [child,deep,active]){
     await ref.set({synthetic:true});
     assert.equal((await fs.getDocFromServer(fs.doc(alice.store,ref.path))).exists(),true);
     await assert.rejects(fs.getDocFromServer(fs.doc(bob.store,ref.path)),denied);
   }
   assert.equal((await fs.getDocsFromServer(fs.collection(alice.store,session.path+"/historical"))).size,1);
   await fs.setDoc(goal,{text:"synthetic",sessionId:"s1"});
   await fs.updateDoc(session,{archivedAt:fs.serverTimestamp()});
   await fs.updateDoc(session,{archivedAt:fs.deleteField()});
   await assert.rejects(fs.deleteDoc(session),denied);
   await assert.rejects(fs.runTransaction(alice.store,async tx=>{await tx.get(session);tx.delete(session);}),denied);
   await assert.rejects(fs.deleteDoc(fs.doc(bob.store,root,"sessions","s1")),denied);
   await assert.rejects(fs.getDoc(fs.doc(alice.store,guard.path)),denied);
   await assert.rejects(fs.setDoc(fs.doc(alice.store,guard.path),{provenanceRevoked:false}),denied);
   const retention=createProvenanceRetention({db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete()});
   assert.deepEqual(await retention.revokeAndDeleteSession({sessionId:"s1",confirmed:true},{uid:alice.uid}),{revoked:true,retentionStatus:"pending",derivedDataStatus:"not-scheduled",providerSettlement:"unverified"});
   // A revoked root must be inaccessible even when physically absent.
   // Admin read proves absence; owner SDK must fail closed, not return a snapshot.
   assert.equal((await db.doc(session.path).get()).exists,false);
   await assert.rejects(fs.getDocFromServer(session),denied);
   assert.equal((await guard.get()).data().provenanceRevoked,true);
   assert.equal((await db.doc(JOB_ROOT+"/"+jobId(alice.uid,"s1")).get()).data().status,"pending");
   await assert.rejects(fs.setDoc(session,{chatHistory:[]}),denied);
   for(const ref of [child,deep]){
     await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,ref.path)),denied);
     assert.deepEqual((await ref.get()).data(),{synthetic:true});
   }
   for(const p of [session.path+"/historical",session.path+"/historical/missing/nested"]){
     await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,p)),denied);
   }
   assert.equal((await fs.getDocFromServer(fs.doc(alice.store,active.path))).exists(),true);
   console.log("R139_REVOKED_SESSION_DESCENDANT_READ_FENCE_PASS");
   const activeGuard=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+alice.uid+"/sessions/s2");
   const activeSession=fs.doc(alice.store,root,"sessions","s2");
   for(const state of [{},{provenanceRevoked:null},{provenanceRevoked:"false"}]){
     await activeGuard.set(state);
     await assert.rejects(fs.setDoc(activeSession,{chatHistory:[]}),denied);
     await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,active.path)),denied);
     assert.deepEqual((await activeGuard.get()).data(),state);
   }
   await activeGuard.set({provenanceRevoked:false});
   assert.equal((await fs.getDocFromServer(fs.doc(alice.store,active.path))).exists(),true);
   console.log("R139_MALFORMED_SOURCE_GUARD_RULES_PASS");
   assert.equal((await fs.getDoc(goal)).data().text,"synthetic");
   await fs.updateDoc(goal,{text:"edited"});
   await fs.setDoc(fs.doc(alice.store,root,"sessions","s2"),{chatHistory:[]});
   assert.equal((await fs.getDocFromServer(activeSession)).exists(),true);
   // Admin recreation cannot restore direct client reads or writes.
   await db.doc(session.path).set({chatHistory:[]});
   await assert.rejects(fs.getDocFromServer(session),denied);
   await assert.rejects(fs.getDocFromServer(fs.doc(bob.store,session.path)),denied);
   await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,root,"sessions")),denied);
   await assert.rejects(fs.updateDoc(session,{title:"blocked"}),denied);
   console.log("R139_DELETION_RULES_CANDIDATE_PASS");
 }finally{
   await Promise.all(clients.map(async ({app,store})=>{await fs.terminate(store);await web.deleteApp(app);}));
   await db.terminate();await admin.deleteApp(app);
 }
});

test("real Admin SDK privacy quota concurrent boundary and durable window reset",async()=>{
 const {randomUUID}=require("node:crypto");
 const {DELETION_FLAG}=require("./provenanceRetention.cjs");
 const {createSessionDeletionRuntime,QUOTA_ROOT,LIMIT,WINDOW_MS}=require("./provenanceRetentionDeletionRuntime.cjs");
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"privacy-quota");
 const db=getFirestore(app),uid="quota-"+randomUUID(),other="quota-"+randomUUID();
 const flag=db.doc(DELETION_FLAG),ref=db.doc(QUOTA_ROOT+"/"+uid),foreign=db.doc(QUOTA_ROOT+"/"+other);
 let time=1000;
 const make=()=>createSessionDeletionRuntime({db,projectId:"reflect-ai-staging",locallyEnabled:true,clock:()=>time});
 let original;
 try{
   original=await flag.get();
   await flag.set({enabled:false});
   await assert.rejects(make().rateLimit(uid),{code:"unavailable"});
   assert.equal((await ref.get()).exists,false);
   await flag.set({enabled:false,ownerEnabled:true,scope:"owner-only-v1",ownerUid:uid});
   await assert.rejects(make().rateLimit(other),{code:"unavailable"});
   assert.equal((await foreign.get()).exists,false);
   await flag.set({enabled:true});
   await ref.set({schemaVersion:1,window:0,count:LIMIT-1});
   const outcomes=await Promise.allSettled([make().rateLimit(uid),make().rateLimit(uid)]);
   assert.equal(outcomes.filter(r=>r.status==="fulfilled"&&r.value===true).length,1);
   assert.equal(outcomes.filter(r=>r.status==="rejected"&&r.reason.code==="resource-exhausted").length,1);
   assert.deepEqual((await ref.get()).data(),{schemaVersion:1,window:0,count:LIMIT});
   assert.equal(await make().rateLimit(other),true);
   assert.deepEqual((await foreign.get()).data(),{schemaVersion:1,window:0,count:1});
   time=WINDOW_MS;
   assert.equal(await make().rateLimit(uid),true);
   assert.deepEqual((await ref.get()).data(),{schemaVersion:1,window:1,count:1});
   await flag.set({enabled:false});
   await assert.rejects(make().rateLimit(uid),{code:"unavailable"});
   assert.deepEqual((await ref.get()).data(),{schemaVersion:1,window:1,count:1});
   console.log("R139_PRIVACY_QUOTA_CONCURRENCY_PASS");
 }finally{
   try{
     const cleanup=db.batch();
     cleanup.delete(ref);cleanup.delete(foreign);
     if(original?.exists) cleanup.set(flag,original.data());else if(original) cleanup.delete(flag);
     await cleanup.commit();
   }finally{await db.terminate();await admin.deleteApp(app);}
 }
});

test("trusted deletion composition with real demo Auth and Firestore, synthetic App Check",async()=>{
 const {getAuth}=require("firebase-admin/auth");
 const {getAppCheck}=require("firebase-admin/app-check");
 const {randomUUID,createHash}=require("node:crypto");
 const {Readable}=require("node:stream");
 const {DELETION_FLAG}=require("./provenanceRetention.cjs");
 const {QUOTA_ROOT}=require("./provenanceRetentionDeletionRuntime.cjs");
 const {createTrustedSessionDeletion}=require("./provenanceRetentionDeletionAuth.cjs");
 const {PATH,ORIGIN,APP_ID}=require("./provenanceRetentionDeletionHttp.cjs");
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"trusted-deletion");
 const db=getFirestore(app),realAuth=getAuth(app);
 const client=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},"trusted-deletion-web");
 const a=auth.getAuth(client);
 auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
 const flag=db.doc(DELETION_FLAG);
 let original,uid;
 const replayRefs=[];
 try{
   assert.equal(realAuth.app.options.projectId,"demo-reflect-r139");
   assert.equal(getAppCheck(app).app.options.projectId,"demo-reflect-r139");
   assert.equal(db.projectId,"demo-reflect-r139");
   // Explicit fixture facade: all actual I/O remains bound to demo SDKs.
   // Production constructors still reject demo or mismatched project metadata.
   const projectId="reflect-ai-staging",metadata={options:{projectId}};
   const facade={projectId,doc:db.doc.bind(db),collection:db.collection.bind(db),
     batch:db.batch.bind(db),runTransaction:db.runTransaction.bind(db)};
   const authAdapter={app:metadata,verifyIdToken:realAuth.verifyIdToken.bind(realAuth),getUser:realAuth.getUser.bind(realAuth)};
   const now=Date.now();
   const syntheticAppCheck={app:metadata,async verifyToken(_token,options){
     assert.deepEqual(options,{consume:true});
     return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+600}};
   }};
   assert.throws(()=>createTrustedSessionDeletion({db,projectId,auth:realAuth,appCheck:getAppCheck(app),
     deleteField:()=>FieldValue.delete(),locallyEnabled:true}),/unsafe-privacy-auth-environment/);
   const user=(await auth.signInAnonymously(a)).user;
   uid=user.uid;
   const idToken=await user.getIdToken();
   const session=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/s1");
   const marker=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/s1");
   const job=db.doc(JOB_ROOT+"/"+jobId(uid,"s1"));
   const sourceCleanup=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/sourceCleanup");
   original=await flag.get();
   await session.set({chatHistory:[]});
   await flag.set({enabled:false});
   const listener=createTrustedSessionDeletion({db:facade,projectId,auth:authAdapter,appCheck:syntheticAppCheck,
     deleteField:()=>FieldValue.delete(),locallyEnabled:true,accountFenceEnabled:true,clock:()=>now});
   const fresh=()=>{
     const token="synthetic-app-check-"+randomUUID();
     replayRefs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(token).digest("hex")));
     return token;
   };
   async function invoke(token,body={confirmed:true,sessionId:"s1"},bearer=idToken){
     const req=Readable.from([JSON.stringify(body)]);
     Object.assign(req,{url:PATH,method:"POST",headers:{origin:ORIGIN,authorization:"Bearer "+bearer,
       "x-firebase-appcheck":token,"content-type":"application/json"}});
     let status,output;
     await listener(req,{writeHead(code){status=code;},end(raw){output=JSON.parse(raw);}});
     return {status,output};
   }
   assert.equal((await invoke(fresh())).status,503);
   assert.equal((await session.get()).exists,true);
   await flag.set({enabled:false,ownerEnabled:true,scope:"owner-only-v1",ownerUid:uid});
   const token=fresh();
   assert.deepEqual(await invoke(token),{status:200,output:{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"}});
   assert.equal((await invoke(token)).status,401);
   assert.equal((await session.get()).exists,false);
   assert.equal((await marker.get()).data().provenanceRevoked,true);
   assert.deepEqual((await sourceCleanup.get()).data(),{
     schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"
   });
   assert.equal((await job.get()).data().status,"pending");
   assert.deepEqual(await invoke(fresh()),{status:200,output:{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"}});
   assert.equal((await db.doc(QUOTA_ROOT+"/"+uid).get()).data().count,2);
   await realAuth.updateUser(uid,{disabled:true});
   assert.equal((await invoke(fresh())).status,401);
   console.log("R139_TRUSTED_DELETION_COMPOSITION_PASS");
 }finally{
   try{
     const batch=db.batch();
     for(const ref of replayRefs) batch.delete(ref);
     if(uid){
       batch.delete(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/s1"));
       batch.delete(db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/s1"));
       batch.delete(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/memoryControl/sourceCleanup"));
       batch.delete(db.doc(JOB_ROOT+"/"+jobId(uid,"s1")));
       batch.delete(db.doc(QUOTA_ROOT+"/"+uid));
     }
     if(original?.exists) batch.set(flag,original.data());else if(original) batch.delete(flag);
     await batch.commit();
     if(uid) await realAuth.deleteUser(uid);
   }finally{
     await web.deleteApp(client);await db.terminate();await admin.deleteApp(app);
   }
 }
});

test("async dispatcher candidate with real demo Auth and Firestore, synthetic App Check",async()=>{
 const {getAuth}=require("firebase-admin/auth");
 const {getAppCheck}=require("firebase-admin/app-check");
 const {randomUUID,createHash}=require("node:crypto");
 const {Readable}=require("node:stream");
 const {DELETION_FLAG}=require("./provenanceRetention.cjs");
 const {QUOTA_ROOT}=require("./provenanceRetentionDeletionRuntime.cjs");
 const {createTrustedSessionDeletion}=require("./provenanceRetentionDeletionAuth.cjs");
 const {PATH,ORIGIN,APP_ID}=require("./provenanceRetentionDeletionHttp.cjs");
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"dispatcher-deletion");
 const db=getFirestore(app),realAuth=getAuth(app);
 const client=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},"dispatcher-deletion-web");
 const a=auth.getAuth(client);
 auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
 const flag=db.doc(DELETION_FLAG);
 let original,uid,runtime,disposals=0,aiCalls=0;
 const replayRefs=[];
 try{
   assert.equal(realAuth.app.options.projectId,"demo-reflect-r139");
   assert.equal(getAppCheck(app).app.options.projectId,"demo-reflect-r139");
   assert.equal(db.projectId,"demo-reflect-r139");
   // Explicit fixture facade: all actual I/O remains bound to demo SDKs.
   // Production constructors still reject demo or mismatched project metadata.
   const projectId="reflect-ai-staging",metadata={options:{projectId}};
   const facade={projectId,doc:db.doc.bind(db),collection:db.collection.bind(db),
     batch:db.batch.bind(db),runTransaction:db.runTransaction.bind(db)};
   const authAdapter={app:metadata,verifyIdToken:realAuth.verifyIdToken.bind(realAuth),getUser:realAuth.getUser.bind(realAuth)};
   const now=Date.now();
   const syntheticAppCheck={app:metadata,async verifyToken(_token,options){
     assert.deepEqual(options,{consume:true});
     return {appId:APP_ID,alreadyConsumed:false,token:{exp:Math.floor(now/1000)+600}};
   }};
   assert.throws(()=>createTrustedSessionDeletion({db,projectId,auth:realAuth,appCheck:getAppCheck(app),
     deleteField:()=>FieldValue.delete(),locallyEnabled:true}),/unsafe-privacy-auth-environment/);
   const user=(await auth.signInAnonymously(a)).user;
   uid=user.uid;
   const idToken=await user.getIdToken();
   const session=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/s1");
   const marker=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/s1");
   const job=db.doc(JOB_ROOT+"/"+jobId(uid,"s1"));
   original=await flag.get();
   await session.set({chatHistory:[]});
   await flag.set({enabled:false});
   const {createPrivacyDispatcherCandidate}=require("../railway/privacyDispatcherCandidate.cjs");
   runtime=await createPrivacyDispatcherCandidate({
     locallyEnabled:true,projectId,appId:APP_ID,origin:ORIGIN,
     readCredential:()=>JSON.stringify({type:"service_account",project_id:projectId,client_email:"synthetic@example.invalid",private_key:"synthetic-only"}),
     initializeClients:async()=>({db:facade,auth:authAdapter,appCheck:syntheticAppCheck,
       deleteField:()=>FieldValue.delete(),dispose:async()=>{disposals++;}}),
     aiRoute:()=>{aiCalls++;throw Error("unexpected AI route");}
   });
   const fresh=()=>{
     const token="synthetic-app-check-"+randomUUID();
     replayRefs.push(db.doc("_reflectAiPrivate/reflect-8fdc8/appCheckReplayTokens/"+createHash("sha256").update(token).digest("hex")));
     return token;
   };
   async function invoke(token,body={confirmed:true,sessionId:"s1"},bearer=idToken){
     const req=Readable.from([JSON.stringify(body)]);
     Object.assign(req,{url:PATH,method:"POST",headers:{origin:ORIGIN,authorization:"Bearer "+bearer,
       "x-firebase-appcheck":token,"content-type":"application/json"}});
     let status,output;
     await runtime.dispatch(req,{writeHead(code){status=code;},end(raw){output=JSON.parse(raw);}});
     return {status,output};
   }
   assert.equal((await invoke(fresh())).status,503);
   assert.equal((await session.get()).exists,true);
   await flag.set({enabled:true});
   const token=fresh();
   assert.deepEqual(await invoke(token),{status:200,output:{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"}});
   assert.equal((await invoke(token)).status,401);
   assert.equal((await session.get()).exists,false);
   assert.equal((await marker.get()).data().provenanceRevoked,true);
   assert.equal((await job.get()).data().status,"pending");
   assert.deepEqual(await invoke(fresh()),{status:200,output:{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"}});
   assert.equal((await db.doc(QUOTA_ROOT+"/"+uid).get()).data().count,2);
   await realAuth.updateUser(uid,{disabled:true});
   assert.equal((await invoke(fresh())).status,401);
   assert.equal(aiCalls,0);
   await runtime.dispose();
   await runtime.dispose();
   assert.equal(disposals,1);
   assert.equal((await invoke(fresh())).status,503);
   console.log("R139_COMPOSED_DISPATCHER_EMULATOR_PASS");
 }finally{
   try{
     if(runtime) await runtime.dispose();
     const batch=db.batch();
     for(const ref of replayRefs) batch.delete(ref);
     if(uid){
       batch.delete(db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/s1"));
       batch.delete(db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/s1"));
       batch.delete(db.doc(JOB_ROOT+"/"+jobId(uid,"s1")));
       batch.delete(db.doc(QUOTA_ROOT+"/"+uid));
     }
     if(original?.exists) batch.set(flag,original.data());else if(original) batch.delete(flag);
     await batch.commit();
     if(uid) await realAuth.deleteUser(uid);
   }finally{
     await web.deleteApp(client);await db.terminate();await admin.deleteApp(app);
   }
 }
});

test("C1 S3 deletion candidate excludes memory writers and protects erasure marker", {timeout:90000}, async()=>{
 const {randomUUID}=require("node:crypto");
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"memory-boundary-"+randomUUID());
 const db=getFirestore(app),clients=[],fixtures=[];
 async function client(name){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},name+"-"+randomUUID());
   const a=auth.getAuth(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
   const store=fs.getFirestore(app);
   fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
   clients.push({app,store});
   return {store,uid:(await auth.signInAnonymously(a)).user.uid};
 }
 const denied=e=>e.code==="permission-denied";
 try{
   const owner=await client("memory-owner"),foreign=await client("memory-foreign");
   const root="artifacts/reflect-8fdc8/users/"+owner.uid,other="artifacts/reflect-8fdc8/users/"+foreign.uid;
   const ref=(p,store=owner.store)=>fs.doc(store,p);
   const seed=async(p,data)=>{const d=db.doc(p);fixtures.push(d);await d.set(data);};
   const marker=root+"/memoryControl/erasure";
   const fixture={synthetic:true};
   const cols=["memoryTopics","memoryEvents","memoryProjections"];
   const goal=root+"/goals/g1",diary=root+"/diaryNotes/d1",session=root+"/sessions/s1";
   for(const p of [goal,diary,session])await seed(p,fixture);
   assert.equal((await fs.getDocFromServer(ref(marker))).exists(),false);
   await assert.rejects(fs.setDoc(ref(marker),fixture),denied);
   await assert.rejects(fs.getDocsFromServer(fs.collection(owner.store,root+"/memoryControl")),denied);
   await assert.rejects(fs.setDoc(ref(root+"/memoryControl/other"),fixture),denied);
   for(const col of cols){
     const path=root+"/"+col+"/existing",otherPath=other+"/"+col+"/existing";
     await seed(path,fixture);await seed(otherPath,fixture);
     const nested=path+"/nested/n1";await seed(nested,fixture);
     assert.equal((await fs.getDocFromServer(ref(path))).exists(),true);
     assert.equal((await fs.getDocsFromServer(fs.collection(owner.store,root+"/"+col))).size,1);
     await assert.rejects(fs.getDocFromServer(ref(path,foreign.store)),denied);
     await assert.rejects(fs.setDoc(ref(root+"/"+col+"/new"),fixture),denied);
     await assert.rejects(fs.updateDoc(ref(path),{synthetic:false}),denied);
     await assert.rejects(fs.deleteDoc(ref(path)),denied);
     await assert.rejects(fs.getDocFromServer(ref(nested)),denied);
     await assert.rejects(fs.setDoc(ref(nested),fixture),denied);
   }
   // A mixed batch or transaction must not smuggle an unauthorized memory
   // write in with a legitimate primary data write.
   const batch=fs.writeBatch(owner.store);
   batch.update(ref(goal),{synthetic:false});
   batch.set(ref(root+"/memoryEvents/batch"),fixture);
   await assert.rejects(batch.commit(),denied);
   await assert.rejects(fs.runTransaction(owner.store,async tx=>{
     await tx.get(ref(diary));tx.update(ref(diary),{synthetic:false});
     tx.set(ref(root+"/memoryProjections/transaction"),fixture);
   }),denied);
   assert.deepEqual((await db.doc(goal).get()).data(),fixture);
   assert.deepEqual((await db.doc(diary).get()).data(),fixture);
   // Atomic source deletion fences ALL derived reads for this owner until
   // full source cleanup is proven. This conservative demo candidate cannot
   // infer source completeness from a shared topic head or a bounded scan.
   const pending=root+"/memoryControl/sourceCleanup",deleted=root+"/sessions/deleted-source";
   await seed(deleted,{chatHistory:[]});
   fixtures.push(db.doc(pending),db.doc(JOB_ROOT+"/"+jobId(owner.uid,"deleted-source")),db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner.uid+"/sessions/deleted-source"));
   assert.equal((await fs.getDocFromServer(ref(pending))).exists(),false);
   await assert.rejects(fs.setDoc(ref(pending),fixture),denied);
   const retention=createProvenanceRetention({db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete(),demoMemoryCleanup:true});
   await assert.rejects(retention.revokeAndDeleteSession({sessionId:"missing",confirmed:true},{uid:owner.uid}),/session-not-found/);
   assert.equal((await db.doc(pending).get()).exists,false);
   // Pin the existing event via a live SDK target. With the default eager
   // memory GC, earlier one-shot reads/rejected writes need not retain it.
   // Require a fresh server snapshot AND cached positive data before going
   // offline, so the stale-cache challenge cannot pass vacuously.
   const staleRef=ref(root+"/memoryEvents/existing");
   let stopPinned=()=>{};
   try{
     await new Promise((resolve,reject)=>{
       stopPinned=fs.onSnapshot(staleRef,{includeMetadataChanges:true},snap=>{
         if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
         if(!snap.exists()){reject(Error("offline-fixture-missing-server-event"));return;}
         resolve();
       },reject);
     });
     const beforeOffline=await fs.getDocFromCache(staleRef);
     assert.equal(beforeOffline.exists(),true);
     assert.deepEqual(beforeOffline.data(),fixture);
     await fs.disableNetwork(owner.store);
     try{
       await retention.revokeAndDeleteSession({sessionId:"deleted-source",confirmed:true},{uid:owner.uid});
       const cached=await fs.getDocFromCache(staleRef);
       assert.equal(cached.exists(),true);assert.equal(cached.metadata.fromCache,true);
       assert.deepEqual(cached.data(),fixture);
       await assert.rejects(fs.getDocFromServer(ref(pending)),e=>e.code==="unavailable");
       await assert.rejects(fs.getDocFromServer(staleRef),e=>e.code==="unavailable");
     }finally{await fs.enableNetwork(owner.store);}
   }finally{stopPinned();}
   assert.equal((await db.doc(deleted).get()).exists,false);
   assert.equal((await db.doc(marker).get()).exists,false);
   assert.deepEqual((await fs.getDocFromServer(ref(pending))).data(),{schemaVersion:1,ownerId:owner.uid,state:"source-cleanup-unverified"});
   await assert.rejects(fs.getDocFromServer(ref(pending,foreign.store)),denied);
   await assert.rejects(fs.updateDoc(ref(pending),{state:"clear"}),denied);
   await assert.rejects(fs.deleteDoc(ref(pending)),denied);
   for(const col of cols){
     const path=root+"/"+col+"/existing";
     await assert.rejects(fs.getDocFromServer(ref(path)),denied);
     await assert.rejects(fs.getDocsFromServer(fs.collection(owner.store,root+"/"+col)),denied);
     assert.equal((await db.doc(path).get()).exists,true);
     assert.equal((await fs.getDocFromServer(ref(other+"/"+col+"/existing",foreign.store))).exists(),true);
   }
   for(const p of [goal,diary,session])assert.equal((await fs.getDocFromServer(ref(p))).exists(),true);
   await fs.updateDoc(ref(goal),{sourceFenceIndependent:true});
   await retention.revokeAndDeleteSession({sessionId:"deleted-source",confirmed:true},{uid:owner.uid});
   assert.equal((await db.doc(pending).get()).data().state,"source-cleanup-unverified");
   console.log("C1_S3_SOURCE_CLEANUP_RULES_FENCE_PASS");
   console.log("C1_S3_SOURCE_CLEANUP_OFFLINE_SDK_PASS");
   // Keep the source-cleanup marker intact; do not recycle its owner after
   // a live listener has observed revocation. Close that SDK instance first.
   const pinnedClient=clients.find(c=>c.store===owner.store);
   await fs.terminate(pinnedClient.store);
   await web.deleteApp(pinnedClient.app);
   clients.splice(clients.indexOf(pinnedClient),1);
   // Independent owner for the previously accepted whole-owner scenario.
   const whole=await client("whole-owner");
   const wholeRoot="artifacts/reflect-8fdc8/users/"+whole.uid;
   const wholeRef=p=>fs.doc(whole.store,p);
   const wholeMarker=wholeRoot+"/memoryControl/erasure";
   const primary=["goals/g1","diaryNotes/d1","sessions/s1"].map(p=>wholeRoot+"/"+p);
   for(const p of primary)await seed(p,fixture);
   for(const col of cols){
     const p=wholeRoot+"/"+col+"/existing";
     await seed(p,fixture);
     assert.equal((await fs.getDocFromServer(wholeRef(p))).exists(),true);
   }
   await seed(wholeMarker,{schemaVersion:1,ownerId:whole.uid,state:"erasure-fenced",createdAtMs:1790000000000});
   assert.equal((await fs.getDocFromServer(wholeRef(wholeMarker))).exists(),true);
   await assert.rejects(fs.getDocFromServer(ref(wholeMarker,foreign.store)),denied);
   await assert.rejects(fs.updateDoc(wholeRef(wholeMarker),{state:"active"}),denied);
   await assert.rejects(fs.deleteDoc(wholeRef(wholeMarker)),denied);
   for(const col of cols){
     const path=wholeRoot+"/"+col+"/existing";
     await assert.rejects(fs.getDocFromServer(wholeRef(path)),denied);
     await assert.rejects(fs.getDocsFromServer(fs.collection(whole.store,wholeRoot+"/"+col)),denied);
     await assert.rejects(fs.setDoc(wholeRef(path),fixture),denied);
     assert.equal((await fs.getDocFromServer(ref(other+"/"+col+"/existing",foreign.store))).exists(),true);
     // Retain the exact Admin deletion and client resurrection checks.
     try{await db.doc(path).delete();}
     catch(error){throw Error("whole-owner-admin-delete-failed:"+col,{cause:error});}
     await assert.rejects(fs.setDoc(wholeRef(path),fixture),denied);
     assert.equal((await db.doc(path).get()).exists,false);
   }
   for(const p of primary){
     await fs.updateDoc(wholeRef(p),{edited:true});
     assert.equal((await fs.getDocFromServer(wholeRef(p))).data().edited,true);
   }
   assert.equal((await db.doc(wholeMarker).get()).data().state,"erasure-fenced");
   assert.equal((await db.doc(pending).get()).data().state,"source-cleanup-unverified");
   console.log("C1_S3_DELETION_CANDIDATE_MEMORY_WRITER_FENCE_PASS");
 }finally{
   try{
     await Promise.all(clients.map(async({app,store})=>{await fs.terminate(store);await web.deleteApp(app);}));
     const batch=db.batch();for(const d of fixtures)batch.delete(d);
     try{await batch.commit();}catch(error){throw Error("memory-boundary-fixture-cleanup-failed",{cause:error});}
   }finally{await db.terminate();await admin.deleteApp(app);}
 }
});
