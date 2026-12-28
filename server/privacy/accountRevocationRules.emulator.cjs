"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const admin=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {getAuth}=require("firebase-admin/auth");
const web=require("firebase/app"),auth=require("firebase/auth"),fs=require("firebase/firestore");
const {ROOT}=require("./accountRevocationFence.cjs");
const prototypeIsolation=process.env.SDK_SUITE==="prototypeIsolationRules";
test("account fence blocks revoked owner and composes active session and memory boundaries", {timeout:90000},async()=>{
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"ad3-rules");
 const db=getFirestore(app),clients=[],refs=[];
 async function client(name){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},name);
   const a=auth.getAuth(app),store=fs.getFirestore(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
   fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
   const item={app,store,uid:null};clients.push(item);
   item.uid=(await auth.signInAnonymously(a)).user.uid;return item;
 }
 const denied=e=>e.code==="permission-denied";
 const root=uid=>"artifacts/reflect-8fdc8/users/"+uid;
 const track=path=>{refs.push(db.doc(path));return path;};
 try{
   assert.equal(db.projectId,"demo-reflect-r139");
   const alice=await client("ad3-alice"),bob=await client("ad3-bob");
   const paths=["","/sessions/s1","/goals/g1","/moods/m1","/diaryNotes/n1","/profiles/userProfile","/goals/g1/nested/n1","/aiSettings/preferences","/historicalUnknown/missingParent/nested/child"];
   for(const suffix of paths){
     const path=track(root(alice.uid)+suffix);
     await fs.setDoc(fs.doc(alice.store,path),{synthetic:true});
     assert.equal((await fs.getDocFromServer(fs.doc(alice.store,path))).exists(),true);
     await assert.rejects(fs.getDocFromServer(fs.doc(bob.store,path)),denied);
   }
   // Exercise the two memory fences independently on separate synthetic
   // owners. No marker clearing/recycling is needed. A malformed marker
   // must deny by existence, not by trusting its fields.
   const derived=["/memoryTopics/t1","/memoryEvents/e1","/memoryProjections/t1"];
   const controls=["/memoryControl/erasure","/memoryControl/sourceCleanup"];
   const protectedPaths=[];
   for(const person of [alice,bob]){
     const other=person===alice?bob:alice;
     for(const suffix of controls){
       const p=track(root(person.uid)+suffix);
       if(person===alice)protectedPaths.push(p);
       const ref=fs.doc(person.store,p);
       assert.equal((await fs.getDocFromServer(ref)).exists(),false);
       await assert.rejects(fs.setDoc(ref,{synthetic:true}),denied);
       await assert.rejects(fs.getDocFromServer(fs.doc(other.store,p)),denied);
     }
     await assert.rejects(fs.getDocsFromServer(fs.collection(person.store,root(person.uid)+"/memoryControl")),denied);
     for(const suffix of derived){
       const p=track(root(person.uid)+suffix),child=track(p+"/nested/n1");
       if(person===alice)protectedPaths.push(p,child);
       await db.doc(p).set({synthetic:true});
       await db.doc(child).set({synthetic:true});
       const ref=fs.doc(person.store,p);
       const col=root(person.uid)+suffix.slice(0,suffix.lastIndexOf("/"));
       if(prototypeIsolation){
         await assert.rejects(fs.getDocFromServer(ref),denied);
         await assert.rejects(fs.getDocsFromServer(fs.collection(person.store,col)),denied);
       }else{
         assert.equal((await fs.getDocFromServer(ref)).exists(),true);
         assert.equal((await fs.getDocsFromServer(fs.collection(person.store,col))).size,1);
       }
       await assert.rejects(fs.getDocFromServer(fs.doc(other.store,p)),denied);
       await assert.rejects(fs.getDocsFromServer(fs.collection(other.store,col)),denied);
       await assert.rejects(fs.setDoc(fs.doc(person.store,col+"/new"),{}),denied);
       await assert.rejects(fs.updateDoc(ref,{changed:true}),denied);
       await assert.rejects(fs.deleteDoc(ref),denied);
       await assert.rejects(fs.getDocFromServer(fs.doc(person.store,child)),denied);
       await assert.rejects(fs.setDoc(fs.doc(person.store,child),{}),denied);
     }
     if(!prototypeIsolation){
       // Private-only legacy owner erasure must deny derived reads.
       // Public erasure/sourceCleanup are absent; the other owner stays readable.
       const privateFence=track("_reflectAiPrivate/reflect-8fdc8/memoryErasureFences/"+person.uid);
       await db.doc(privateFence).set({synthetic:true});
       for(const suffix of derived){
         const p=root(person.uid)+suffix;
         const col=root(person.uid)+suffix.slice(0,suffix.lastIndexOf("/"));
         await assert.rejects(fs.getDocFromServer(fs.doc(person.store,p)),denied);
         await assert.rejects(fs.getDocsFromServer(fs.collection(person.store,col)),denied);
         const otherPath=track(root(other.uid)+suffix);
         await db.doc(otherPath).set({synthetic:true});
         assert.equal((await fs.getDocFromServer(fs.doc(other.store,otherPath))).exists(),true);
         await assert.rejects(fs.getDocFromServer(fs.doc(other.store,p)),denied);
       }
       await db.doc(privateFence).delete();
     }
   }
   // Connect the accepted hosted deletion transaction to these actual
   // AD3 candidate Rules, using an isolated emulator-only staging facade.
   // Keep the original session fixture for the independent account fence.
   const {createProvenanceRetention,DELETION_FLAG,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
   const {FieldValue}=require("firebase-admin/firestore");
   const sourceId="hosted-delete",source=track(root(alice.uid)+"/sessions/"+sourceId);
   const tombstone=track("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+alice.uid+"/sessions/"+sourceId);
   const job=track(JOB_ROOT+"/"+jobId(alice.uid,sourceId)),flag=track(DELETION_FLAG);
   const revision=track(root(alice.uid)+"/sessionDirectoryControl/revision");
   assert.equal((await db.doc(flag).get()).exists,false);
   await db.doc(flag).set({enabled:true});
   if(prototypeIsolation){
     const batch=fs.writeBatch(alice.store);
     batch.set(fs.doc(alice.store,source),{synthetic:true});
     batch.set(fs.doc(alice.store,revision),{version:fs.increment(1)});
     await batch.commit();
     assert.deepEqual((await fs.getDocFromServer(fs.doc(alice.store,revision))).data(),{version:1});
     await assert.rejects(fs.getDocFromServer(fs.doc(bob.store,revision)),denied);
   }else await fs.setDoc(fs.doc(alice.store,source),{synthetic:true});
   const child=track(source+"/historical/c1"),deep=track(source+"/historical/missing/nested/c2");
   const activeChild=track(root(alice.uid)+"/sessions/s1/historical/c1");
   for(const p of [child,deep,activeChild]){
     await db.doc(p).set({synthetic:true});
     assert.equal((await fs.getDocFromServer(fs.doc(alice.store,p))).exists(),true);
     await assert.rejects(fs.getDocFromServer(fs.doc(bob.store,p)),denied);
   }
   assert.equal((await fs.getDocsFromServer(fs.collection(alice.store,source+"/historical"))).size,1);
   assert.equal((await fs.getDocsFromServer(fs.collection(alice.store,source+"/historical/missing/nested"))).size,1);
   const facade={projectId:"reflect-ai-staging",doc:p=>db.doc(p),collection:p=>db.collection(p),
     runTransaction:(...args)=>db.runTransaction(...args)};
   const retention=createProvenanceRetention({db:facade,projectId:"reflect-ai-staging",
     deleteField:()=>FieldValue.delete(),requireDeletionFlag:true,accountFenceEnabled:true,isolateDerivedMemory:true});
   assert.deepEqual(await retention.revokeAndDeleteSession({sessionId:sourceId,confirmed:true},{uid:alice.uid}),{revoked:true,retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
   assert.equal((await db.doc(source).get()).exists,false);
   assert.deepEqual((await db.doc(revision).get()).data(),{version:prototypeIsolation?2:1});
   assert.equal((await db.doc(tombstone).get()).data().provenanceRevoked,true);
   if(prototypeIsolation)console.log("C1_S3_DIRECTORY_REVISION_CREATE_DELETE_SDK_PASS");
   const pending={schemaVersion:1,uid:alice.uid,sessionId:sourceId,status:"pending",memoryCleanupRequired:true};
   assert.deepEqual((await db.doc(job).get()).data(),pending);
   const expectedFence={schemaVersion:1,ownerId:alice.uid,state:"source-cleanup-unverified"};
   assert.deepEqual((await db.doc(root(alice.uid)+controls[1]).get()).data(),expectedFence);
   await assert.rejects(fs.setDoc(fs.doc(alice.store,source),{synthetic:true}),denied);
   for(const p of [child,deep]){
     await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,p)),denied);
     assert.deepEqual((await db.doc(p).get()).data(),{synthetic:true});
   }
   for(const p of [source+"/historical",source+"/historical/missing/nested"]){
     await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,p)),denied);
   }
   assert.equal((await fs.getDocFromServer(fs.doc(alice.store,activeChild))).exists(),true);
   console.log("C1_S3_REVOKED_SESSION_DESCENDANT_READ_FENCE_PASS");
   // A privileged recreation cannot restore the revoked parent read path.
   // Rules deny direct get and list; the signed Admin directory remains the
   // only list surface and excludes the revoked ID.
   await db.doc(source).set({synthetic:true});
   await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,source)),denied);
   await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,root(alice.uid)+"/sessions")),denied);
   assert.equal((await fs.getDocFromServer(fs.doc(alice.store,root(alice.uid)+"/sessions/s1"))).exists(),true);
   await assert.rejects(fs.getDocFromServer(fs.doc(bob.store,source)),denied);
   await assert.rejects(fs.updateDoc(fs.doc(alice.store,source),{changed:true}),denied);
   const safe=await retention.listReadableSessionIds({},{uid:alice.uid});
   assert.deepEqual(safe,{ids:["s1"],nextAfter:null});
   await db.doc(source).delete();
   console.log("C1_S3_REVOKED_PARENT_READ_DENIAL_PASS");
   console.log("C1_S3_GUARDED_DIRECTORY_REVOKED_ID_EXCLUSION_PASS");
   const activeGuard=track("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+alice.uid+"/sessions/s1");
   const activeSession=fs.doc(alice.store,root(alice.uid)+"/sessions/s1");
   for(const state of [{},{provenanceRevoked:null},{provenanceRevoked:"false"}]){
     await db.doc(activeGuard).set(state);
     await assert.rejects(fs.updateDoc(activeSession,{synthetic:true}),denied);
     await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,activeChild)),denied);
     await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,activeChild.slice(0,activeChild.lastIndexOf("/")))),denied);
     assert.deepEqual((await db.doc(activeGuard).get()).data(),state);
   }
   await db.doc(activeGuard).set({provenanceRevoked:false});
   await fs.updateDoc(activeSession,{synthetic:true});
   assert.equal((await fs.getDocFromServer(fs.doc(alice.store,activeChild))).exists(),true);
   console.log("C1_S3_MALFORMED_SOURCE_GUARD_RULES_PASS");
   // The server-created sourceCleanup marker denies only Alice's derived
   // collections. Bob retains his rows until independent erasure.
   for(const [person,control] of [[alice,controls[1]],[bob,controls[0]]]){
     const p=root(person.uid)+control;
     const ref=fs.doc(person.store,p);
     if(person===bob)await db.doc(p).set({synthetic:true});
     assert.equal((await fs.getDocFromServer(ref)).exists(),true);
     await assert.rejects(fs.updateDoc(ref,{state:"clear"}),denied);
     await assert.rejects(fs.deleteDoc(ref),denied);
     for(const suffix of derived){
       const path=root(person.uid)+suffix;
       await assert.rejects(fs.getDocFromServer(fs.doc(person.store,path)),denied);
       await assert.rejects(fs.getDocsFromServer(fs.collection(person.store,root(person.uid)+suffix.slice(0,suffix.lastIndexOf("/")))),denied);
       assert.deepEqual((await db.doc(path).get()).data(),{synthetic:true});
       if(person===alice){
         const otherRef=fs.doc(bob.store,root(bob.uid)+suffix);
         if(prototypeIsolation)await assert.rejects(fs.getDocFromServer(otherRef),denied);
         else assert.equal((await fs.getDocFromServer(otherRef)).exists(),true);
       }
     }
   }
   // Ensure sourceCleanup alone does not block primary data, and account
   // revocation below also denies both otherwise-readable public markers.
   await fs.updateDoc(fs.doc(alice.store,root(alice.uid)+"/goals/g1"),{synthetic:true});
   assert.equal((await fs.getDocFromServer(fs.doc(alice.store,root(alice.uid)+"/goals/g1"))).exists(),true);
   assert.deepEqual((await db.doc(job).get()).data(),pending);
   assert.deepEqual((await db.doc(root(alice.uid)+controls[1]).get()).data(),expectedFence);
   console.log("C1_S3_HOSTED_DELETION_AD3_RULES_PASS");
   // Preserve the earlier malformed-marker regression independently:
   // only this synthetic Admin fixture overwrites it; never clear a fence.
   await db.doc(root(alice.uid)+controls[1]).set({synthetic:true});
   for(const suffix of derived){
     await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,root(alice.uid)+suffix)),denied);
     await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,root(alice.uid)+suffix.slice(0,suffix.lastIndexOf("/")))),denied);
   }
   await db.doc(root(alice.uid)+controls[0]).set({synthetic:true});
   const nested=track(root(alice.uid)+"/sessions/s1/nested/n1");
   await db.doc(nested).set({synthetic:true});
   // Missing parent must not exempt an existing descendant from the fence.
   assert.equal((await db.doc(root(alice.uid)+"/historicalUnknown/missingParent").get()).exists,false);
   const marker=track(ROOT+"/"+alice.uid);
   await assert.rejects(fs.setDoc(fs.doc(alice.store,marker),{}),denied);
   await assert.rejects(fs.getDocFromServer(fs.doc(alice.store,marker)),denied);
   await assert.rejects(fs.deleteDoc(fs.doc(alice.store,root(alice.uid)+"/sessions/s1")),denied);
   // Even a malformed marker must close every owner access path.
   await db.doc(marker).set({revoked:false});
   for(const path of [...paths.map(s=>root(alice.uid)+s),...protectedPaths,nested]){
     const ref=fs.doc(alice.store,path);
     await assert.rejects(fs.getDocFromServer(ref),denied);
     await assert.rejects(fs.setDoc(ref,{changed:true}),denied);
     await assert.rejects(fs.deleteDoc(ref),denied);
     assert.deepEqual((await db.doc(path).get()).data(),{synthetic:true});
   }
   await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,root(alice.uid)+"/goals")),denied);
   for(const suffix of derived)
     await assert.rejects(fs.getDocsFromServer(fs.collection(alice.store,root(alice.uid)+suffix.slice(0,suffix.lastIndexOf("/")))),denied);
   await assert.rejects(fs.setDoc(fs.doc(alice.store,root(alice.uid)+"/sessions/new"),{}),denied);
   await assert.rejects(fs.setDoc(fs.doc(alice.store,root(alice.uid)+"/historicalUnknown/new"),{}),denied);
   await assert.rejects(fs.setDoc(fs.doc(alice.store,root(alice.uid)+"/historicalUnknown/missingParent/nested/new"),{}),denied);
   // A transaction begun after the marker cannot restore an owner document.
   await assert.rejects(fs.runTransaction(alice.store,async tx=>{
     const ref=fs.doc(alice.store,root(alice.uid)+"/goals/g1");
     await tx.get(ref);tx.set(ref,{restored:true});
   }),denied);
   await assert.rejects(fs.deleteDoc(fs.doc(alice.store,marker)),denied);
   const active=track(root(bob.uid)+"/sessions/s1");
   const activeGoal=track(root(bob.uid)+"/goals/g1");
   await fs.setDoc(fs.doc(bob.store,active),{synthetic:true});
   await fs.setDoc(fs.doc(bob.store,activeGoal),{synthetic:true});
   await fs.updateDoc(fs.doc(bob.store,activeGoal),{edited:true});
   await assert.rejects(fs.deleteDoc(fs.doc(bob.store,active)),denied);
   const sessionMarker=track("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+bob.uid+"/sessions/s1");
   await db.doc(sessionMarker).set({provenanceRevoked:true});
   await assert.rejects(fs.updateDoc(fs.doc(bob.store,active),{edited:true}),denied);
   assert.equal((await fs.getDocFromServer(fs.doc(bob.store,activeGoal))).data().edited,true);
   console.log("AD3B_ACCOUNT_RULES_EMULATOR_PASS");
   console.log(prototypeIsolation?"C1_S3_PROTOTYPE_DERIVED_ISOLATION_RULES_PASS":"C1_S3_AD3_MEMORY_RULES_COMPOSITION_PASS");
 }finally{
   try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();
     for(const c of clients)if(c.uid)await getAuth(app).deleteUser(c.uid);
   }finally{
     await Promise.all(clients.map(async c=>{await fs.terminate(c.store);await web.deleteApp(c.app);}));
     await db.terminate();await admin.deleteApp(app);
   }
 }
});

test("A5.2 client transaction crossing marker commit cannot restore data; earlier commit remains", {timeout:30000},async()=>{
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"ad3-race-admin");
 const db=getFirestore(app),client=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},"ad3-race-client");
 const a=auth.getAuth(client),store=fs.getFirestore(client);
 auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
 fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
 let uid,marker,goal,release;
 try{
  assert.equal(db.projectId,"demo-reflect-r139");
  uid=(await auth.signInAnonymously(a)).user.uid;
  marker=db.doc(ROOT+"/"+uid);
  goal=db.doc("artifacts/reflect-8fdc8/users/"+uid+"/goals/race");
  const ref=fs.doc(store,goal.path);
  await fs.setDoc(ref,{value:0});
  // Writer wins first: acknowledged transaction before revocation.
  await fs.runTransaction(store,async tx=>{await tx.get(ref);tx.update(ref,{value:1});});
  assert.equal((await goal.get()).data().value,1);
  // Marker wins while an old client transaction is still in progress.
  let readReady;
  const ready=new Promise(resolve=>{readReady=resolve;});
  const resume=new Promise(resolve=>{release=resolve;});
  const pending=fs.runTransaction(store,async tx=>{
   await tx.get(ref);readReady();await resume;tx.update(ref,{value:2});
  });
  const outcome=pending.then(()=>({ok:true}),error=>({ok:false,code:error.code}));
  await Promise.race([ready,outcome.then(()=>{throw Error("transaction ended before barrier");})]);
  await db.runTransaction(async tx=>{assert.equal((await tx.get(marker)).exists,false);tx.create(marker,{schemaVersion:1});});
  release();
  assert.deepEqual(await outcome,{ok:false,code:"permission-denied"});
  assert.equal((await goal.get()).data().value,1);
  await assert.rejects(fs.setDoc(ref,{value:3}),{code:"permission-denied"});
  console.log("A5_2_CLIENT_COMMIT_ORDERS_PASS");
 }finally{
  release?.();
  try{if(goal)await goal.delete();if(marker)await marker.delete();if(uid)await getAuth(app).deleteUser(uid);}
  finally{await fs.terminate(store);await web.deleteApp(client);await db.terminate();await admin.deleteApp(app);}
 }
});


// Actual SDK offline queue crossing a durable server marker. Unlike the
// browser cooperative-lock case, this writer uses the SDK directly; it
// must be refused by Rules even though it was enqueued before revocation.
// No assertion that all internal SDK work or persistent crash queues drain.
test("C1 actual offline SDK queue cannot commit after server revocation", {timeout:60000},async()=>{
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"c1-offline-rules-admin");
 const db=getFirestore(app),clients=[],refs=[];
 async function client(name){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},name);
   const a=auth.getAuth(app),store=fs.getFirestore(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
   fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
   const item={app,store,uid:null};clients.push(item);
   item.uid=(await auth.signInAnonymously(a)).user.uid;
   return item;
 }
 const track=path=>{const ref=db.doc(path);refs.push(ref);return ref;};
 const root=uid=>"artifacts/reflect-8fdc8/users/"+uid;
 let stop;
 try{
   assert.equal(db.projectId,"demo-reflect-r139");
   const owner=await client("c1-offline-rules-owner"),foreign=await client("c1-offline-rules-foreign");
   const old=track(root(owner.uid)+"/diaryNotes/existing"),fresh=track(root(owner.uid)+"/diaryNotes/queued");
   const other=track(root(foreign.uid)+"/diaryNotes/independent");
   const marker=track(ROOT+"/"+owner.uid);
   const oldRef=fs.doc(owner.store,old.path),freshRef=fs.doc(owner.store,fresh.path);
   await fs.setDoc(oldRef,{value:"baseline"});
   await fs.setDoc(fs.doc(foreign.store,other.path),{value:"foreign-baseline"});
   // Pin an actual server-confirmed query before disconnecting. The
   // Node SDK uses memory cache; an acknowledged setDoc without a live
   // listener need not retain the base document for offline updateDoc.
   // Keep the same listener across disconnect and both pending mutations.
   const seen=new Set();
   let resolveOnline,rejectOnline,resolvePending,rejectPending,timer;
   let snapshots=0,onlineBaseline=false,offlineBaseline=false;
   const online=new Promise((resolve,reject)=>{resolveOnline=resolve;rejectOnline=reject;});
   // Create the pending gate only after the online gate has resolved.
   stop=fs.onSnapshot(fs.collection(owner.store,root(owner.uid)+"/diaryNotes"),
     {includeMetadataChanges:true},snapshot=>{
       snapshots++;
       for(const row of snapshot.docs){
         if(row.id==="existing"&&row.data().value==="baseline"&&!row.metadata.hasPendingWrites){
           if(!snapshot.metadata.fromCache){onlineBaseline=true;resolveOnline();}
           else offlineBaseline=true;
         }
         if(row.metadata.hasPendingWrites &&
           ((row.id==="existing"&&row.data().value==="offline-update")||
            (row.id==="queued"&&row.data().value==="offline-create")))seen.add(row.id);
       }
       if(seen.size===2)resolvePending?.();
     },error=>{rejectOnline(error);rejectPending?.(error);});
   timer=setTimeout(()=>rejectOnline(Error("online baseline metadata deadline")),10000);
   try{await online;}finally{clearTimeout(timer);}
   await fs.disableNetwork(owner.store);
   const pending=new Promise((resolve,reject)=>{resolvePending=resolve;rejectPending=reject;});
   timer=setTimeout(()=>rejectPending(Error("offline SDK metadata deadline: "+
     JSON.stringify({snapshots,onlineBaseline,offlineBaseline,updateSeen:seen.has("existing"),createSeen:seen.has("queued")}))),10000);
   let settled=0;
   const outcome=promise=>promise.then(()=>({ok:true}),error=>({ok:false,code:error.code}))
     .then(value=>{settled++;return value;});
   const update=outcome(fs.updateDoc(oldRef,{value:"offline-update"}));
   const create=outcome(fs.setDoc(freshRef,{value:"offline-create"}));
   try{await pending;}finally{clearTimeout(timer);stop();stop=undefined;}
   assert.equal(settled,0,"actual offline SDK promises are still pending");
   assert.deepEqual((await old.get()).data(),{value:"baseline"});
   assert.equal((await fresh.get()).exists,false);
   // Commit the trusted Admin fence while both real SDK mutations are
   // queued. This is not synthetic browser localStorage or a fake lock.
   await db.runTransaction(async tx=>{
     assert.equal((await tx.get(marker)).exists,false);
     tx.create(marker,{schemaVersion:1});
   });
   assert.equal((await marker.get()).exists,true);
   assert.equal(settled,0,"offline mutations not settled at marker commit");
   await fs.enableNetwork(owner.store);
   assert.deepEqual(await Promise.all([update,create]),[
     {ok:false,code:"permission-denied"},{ok:false,code:"permission-denied"}
   ]);
   assert.deepEqual((await old.get()).data(),{value:"baseline"});
   assert.equal((await fresh.get()).exists,false,"offline create must not resurrect owner data");
   await assert.rejects(fs.getDocFromServer(oldRef),{code:"permission-denied"});
   await assert.rejects(fs.setDoc(freshRef,{value:"late"}),{code:"permission-denied"});
   await fs.updateDoc(fs.doc(foreign.store,other.path),{value:"foreign-updated"});
   assert.deepEqual((await other.get()).data(),{value:"foreign-updated"});
   console.log("C1_SDK_OFFLINE_SERVER_FENCE_PASS");
 }finally{
   stop?.();
   try{
     const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();
     for(const c of clients)if(c.uid)await getAuth(app).deleteUser(c.uid);
   }finally{
     await Promise.all(clients.map(async c=>{await fs.terminate(c.store);await web.deleteApp(c.app);}));
     await db.terminate();await admin.deleteApp(app);
   }
 }
});
