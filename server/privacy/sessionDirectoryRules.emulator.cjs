"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const admin=require("firebase-admin/app");
const {getFirestore,FieldValue}=require("firebase-admin/firestore");
const {getAuth}=require("firebase-admin/auth");
const web=require("firebase/app"),auth=require("firebase/auth"),fs=require("firebase/firestore");
const {createProvenanceRetention,DELETION_FLAG,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
const privateRoot="_reflectAiPrivate/reflect-8fdc8/";
const root=uid=>"artifacts/reflect-8fdc8/users/"+uid;
const denied={code:"permission-denied"};
async function fixture(run){
 const app=admin.initializeApp({projectId:"demo-reflect-r139"},"directory-"+randomUUID());
 const db=getFirestore(app),refs=new Map(),clients=[],uids=new Set(),stops=[];
 const email="fixture-"+randomUUID()+"@example.invalid",password="fixture-only-password";
 async function client(kind){
   const app=web.initializeApp({projectId:"demo-reflect-r139",apiKey:"synthetic-only"},kind+"-"+randomUUID());
   const a=auth.getAuth(app),store=fs.getFirestore(app);
   auth.connectAuthEmulator(a,"http://127.0.0.1:19399",{disableWarnings:true});
   fs.connectFirestoreEmulator(store,"127.0.0.1",19381);
   clients.push({app,store});
   const user=(await (kind==="owner"?auth.createUserWithEmailAndPassword(a,email,password):
     kind==="second"?auth.signInWithEmailAndPassword(a,email,password):auth.signInAnonymously(a))).user;
   uids.add(user.uid);return {uid:user.uid,store};
 }
 function track(path){refs.set(path,db.doc(path));return path;}
 const ref=(client,path)=>fs.doc(client.store,path);
 const facade={projectId:"reflect-ai-staging",doc:p=>db.doc(p),collection:p=>db.collection(p),
   runTransaction:(...args)=>db.runTransaction(...args)};
 try{
   assert.equal(db.projectId,"demo-reflect-r139");
   const owner=await client("owner"),second=await client("second"),other=await client("foreign");
   assert.equal(owner.uid,second.uid);assert.notEqual(owner.uid,other.uid);
   const base=root(owner.uid),revision=track(base+"/sessionDirectoryControl/revision");
   const session=id=>track(base+"/sessions/"+id);
   const guard=id=>track(privateRoot+"attemptOwners/"+owner.uid+"/sessions/"+id);
   const create=(client,id,fields={},counter={version:fs.increment(1)})=>{
     const batch=fs.writeBatch(client.store);
     batch.set(ref(client,session(id)),fields);
     batch.set(ref(client,revision),counter);
     return batch.commit();
   };
   const retention=createProvenanceRetention({db:facade,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete(),
     requireDeletionFlag:true,accountFenceEnabled:true,isolateDerivedMemory:true});
   await run({db,owner,second,other,base,revision,session,guard,create,retention,track,ref,stops});
 }finally{
   for(const stop of stops)stop();
   try{
     const batch=db.batch();for(const r of refs.values())batch.delete(r);await batch.commit();
     for(const uid of uids)await getAuth(app).deleteUser(uid);
   }finally{
     await Promise.all(clients.map(async c=>{await fs.terminate(c.store);await web.deleteApp(c.app);}));
     await db.terminate();await admin.deleteApp(app);
   }
 }
}
test("candidate denies raw list and revoked roots, requires exact paired revision, retains legacy active reads and edits",{timeout:90000},async()=>{
 await fixture(async({db,owner,second,other,base,revision,session,guard,create,retention,track,ref})=>{
   const legacy=session("legacy"),active=session("active");
   await db.doc(legacy).set({title:"legacy fixture"});
   assert.equal((await fs.getDocFromServer(ref(owner,legacy))).data().title,"legacy fixture");
   assert.equal((await fs.getDocFromServer(ref(owner,revision))).exists(),false);
   await assert.rejects(fs.getDocFromServer(ref(other,legacy)),denied);
   await assert.rejects(fs.getDocsFromServer(fs.collection(owner.store,base+"/sessions")),denied);
   await assert.rejects(fs.getDocsFromServer(fs.query(fs.collection(owner.store,base+"/sessions"),fs.where(fs.documentId(),"==","legacy"))),denied);
   await assert.rejects(fs.setDoc(ref(owner,active),{synthetic:true}),denied);
   await assert.rejects(create(owner,"invalid-first",{}, {version:2}),denied);
   assert.equal((await db.doc(session("invalid-first")).get()).exists,false);
   await assert.rejects(create(owner,"invalid-extra",{}, {version:1,content:"synthetic"}),denied);
   await assert.rejects(create(owner,"foreign-binding",{ownerUid:other.uid}),denied);
   assert.equal((await db.doc(revision).get()).exists,false);
   await create(owner,"active",{ownerUid:owner.uid,title:"active fixture"});
   assert.deepEqual((await fs.getDocFromServer(ref(second,revision))).data(),{version:1});
   assert.equal((await fs.getDocFromServer(ref(second,active))).data().title,"active fixture");
   await fs.updateDoc(ref(second,active),{title:"edited"});
   assert.equal((await db.doc(active).get()).data().title,"edited");
   assert.deepEqual((await db.doc(revision).get()).data(),{version:1});
   await assert.rejects(create(second,"unchanged",{}, {version:1}),denied);
   await assert.rejects(create(second,"skipped",{}, {version:3}),denied);
   await assert.rejects(fs.setDoc(ref(other,revision),{version:2}),denied);
   for(const value of [{version:0},{version:1},{version:3},{version:2.5},{version:"2"},{version:2,extra:true}]){
     await assert.rejects(fs.setDoc(ref(owner,revision),value),denied);
   }
   await assert.rejects(fs.deleteDoc(ref(owner,revision)),denied);
   await assert.rejects(fs.getDocsFromServer(fs.collection(owner.store,base+"/sessionDirectoryControl")),denied);
   const unknown=track(base+"/sessionDirectoryControl/unknown");
   const nested=track(revision+"/nested/x");
   await assert.rejects(fs.setDoc(ref(owner,unknown),{version:2}),denied);
   await assert.rejects(fs.setDoc(ref(owner,nested),{version:2}),denied);
   await assert.rejects(fs.updateDoc(ref(owner,active),{ownerUid:other.uid}),denied);
   const foreign=session("foreign");
   await db.doc(foreign).set({ownerUid:other.uid,synthetic:true});
   await assert.rejects(fs.getDocFromServer(ref(owner,foreign)),denied);
   await assert.rejects(fs.updateDoc(ref(owner,foreign),{ownerUid:owner.uid}),denied);
   const tomb=guard("active");
   for(const data of [{},{provenanceRevoked:null},{provenanceRevoked:"false"},{provenanceRevoked:true}]){
     await db.doc(tomb).set(data);
     await assert.rejects(fs.getDocFromServer(ref(owner,active)),denied);
     await assert.rejects(fs.updateDoc(ref(owner,active),{edited:true}),denied);
   }
   await db.doc(tomb).set({provenanceRevoked:false});
   assert.equal((await fs.getDocFromServer(ref(owner,active))).exists(),true);
   assert.deepEqual(await retention.listReadableSessionIds({},{uid:owner.uid}),{ids:["active","legacy"],nextAfter:null});
   const revoked=track(privateRoot+"accountRevocations/"+owner.uid);
   await db.doc(revoked).set({synthetic:true});
   await assert.rejects(fs.getDocFromServer(ref(owner,revision)),denied);
   await assert.rejects(fs.getDocFromServer(ref(owner,legacy)),denied);
   await assert.rejects(create(owner,"after-revoke"),denied);
   assert.equal((await db.doc(session("after-revoke")).get()).exists,false);
   console.log("C1_S3_DIRECTORY_RULES_GET_LIST_CREATE_FENCE_PASS");
 });
});
test("two authenticated clients observe atomic create and delete revision; recreated root stays denied",{timeout:90000},async()=>{
 await fixture(async({db,owner,second,base,revision,session,guard,create,retention,track,ref,stops})=>{
   const sid="s1",path=session(sid),tomb=guard(sid),flag=track(DELETION_FLAG);
   track(JOB_ROOT+"/"+jobId(owner.uid,sid));track(base+"/memoryControl/sourceCleanup");
   await db.doc(flag).set({enabled:true});
   // One real listener stays attached across creation and trusted deletion.
   const seen=new Set();let failure=null,notify=()=>{};
   stops.push(fs.onSnapshot(ref(second,revision),{includeMetadataChanges:true},snap=>{
     if(snap.metadata.fromCache||snap.metadata.hasPendingWrites)return;
     seen.add(snap.exists()?snap.data().version:0);notify();
   },err=>{failure=err;notify();}));
   async function wait(version){
     let timer;
     try{await new Promise((resolve,reject)=>{
       notify=()=>{if(failure)reject(failure);else if(seen.has(version))resolve();};
       timer=setTimeout(()=>reject(Error("revision observation deadline "+version)),12000);notify();
     });}finally{clearTimeout(timer);notify=()=>{};}
   }
   await wait(0);
   await create(owner,sid,{title:"synthetic active"});
   await wait(1);
   assert.deepEqual(await retention.listReadableSessionIds({},{uid:owner.uid}),{ids:[sid],nextAfter:null});
   assert.equal((await fs.getDocFromServer(ref(second,path))).data().title,"synthetic active");
   await retention.revokeAndDeleteSession({confirmed:true,sessionId:sid},{uid:owner.uid});
   await wait(2);
   assert.equal((await db.doc(path).get()).exists,false);
   assert.equal((await db.doc(tomb).get()).data().provenanceRevoked,true);
   await assert.rejects(fs.getDocFromServer(ref(second,path)),denied);
   await db.doc(path).set({title:"synthetic resurrected"});
   await assert.rejects(fs.getDocFromServer(ref(owner,path)),denied);
   await assert.rejects(fs.getDocFromServer(ref(second,path)),denied);
   await assert.rejects(fs.getDocsFromServer(fs.collection(second.store,base+"/sessions")),denied);
   assert.deepEqual(await retention.listReadableSessionIds({},{uid:owner.uid}),{ids:[],nextAfter:null});
   // Paired client write cannot resurrect the revoked source.
   await assert.rejects(create(owner,sid,{synthetic:true}),denied);
   assert.deepEqual((await db.doc(revision).get()).data(),{version:2});
   console.log("C1_S3_DIRECTORY_RULES_DUAL_CLIENT_REVISION_PASS");
 });
});

test("queued offline edits and paired recreation cannot resurrect a source revoked by the other owner client",{timeout:90000},async()=>{
 await fixture(async({db,owner,second,base,revision,session,guard,create,retention,track,ref})=>{
   const sid="offline-source",path=session(sid),tomb=guard(sid),kept=session("unrelated");
   track(DELETION_FLAG);track(JOB_ROOT+"/"+jobId(owner.uid,sid));track(base+"/memoryControl/sourceCleanup");
   await db.doc(DELETION_FLAG).set({enabled:true});
   // Existing persisted roots and revision; paired creation was already
   // qualified by the preceding SDK tests.
   const seed=db.batch();
   seed.set(db.doc(path),{title:"before deletion",ownerUid:owner.uid});
   seed.set(db.doc(kept),{title:"keep",ownerUid:owner.uid});
   seed.set(db.doc(revision),{version:2});
   await seed.commit();
   const target=ref(second,path),keep=ref(second,kept);
   assert.equal((await fs.getDocFromServer(target)).data().title,"before deletion");
   assert.equal((await fs.getDocFromServer(keep)).data().title,"keep");
   let stop=()=>{},timer,offline=true;
   await fs.disableNetwork(second.store);
   try{
     // Observe actual local optimistic data, not just an attempted write.
     const locallyQueued=new Promise((resolve,reject)=>{
       timer=setTimeout(()=>reject(Error("offline mutation observation deadline")),12000);
       stop=fs.onSnapshot(target,{includeMetadataChanges:true},snap=>{
         if(snap.exists()&&snap.metadata.fromCache&&snap.metadata.hasPendingWrites&&
            snap.data().title==="queued recreation")resolve();
       },reject);
     });
     const edit=fs.updateDoc(target,{title:"queued edit"});
     const recreate=create(second,sid,{title:"queued recreation"});
     const independent=fs.updateDoc(keep,{title:"independent edit"});
     // Register rejection handlers before reconnect. A resolved drain does
     // not prove that any particular mutation was accepted.
     const outcomes=Promise.allSettled([edit,recreate,independent]);
     let drained=false;
     const drain=fs.waitForPendingWrites(second.store).then(()=>{drained=true;return true;},()=>false);
     await locallyQueued;
     clearTimeout(timer);stop();stop=()=>{};
     assert.equal(drained,false);
     assert.equal((await db.doc(path).get()).data().title,"before deletion");
     assert.equal((await db.doc(kept).get()).data().title,"keep");
     assert.deepEqual((await db.doc(revision).get()).data(),{version:2});
     // Trusted deletion races against the disconnected same-UID client.
     assert.deepEqual(await retention.revokeAndDeleteSession({confirmed:true,sessionId:sid},{uid:owner.uid}),{revoked:true,retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
     assert.equal((await db.doc(path).get()).exists,false);
     assert.equal((await db.doc(tomb).get()).data().provenanceRevoked,true);
     assert.deepEqual((await db.doc(revision).get()).data(),{version:3});
     await fs.enableNetwork(second.store);offline=false;
     const [editResult,recreateResult,keepResult]=await outcomes;
     assert.equal(await drain,true);
     assert.equal(drained,true);
     for(const result of [editResult,recreateResult]){
       assert.equal(result.status,"rejected");
       assert.equal(result.reason.code,"permission-denied");
     }
     assert.equal(keepResult.status,"fulfilled");
     assert.equal((await db.doc(path).get()).exists,false);
     assert.equal((await db.doc(tomb).get()).data().provenanceRevoked,true);
     assert.deepEqual((await db.doc(revision).get()).data(),{version:3});
     assert.equal((await db.doc(kept).get()).data().title,"independent edit");
     await assert.rejects(fs.getDocFromServer(target),denied);
     assert.deepEqual(await retention.listReadableSessionIds({},{uid:second.uid}),{ids:["unrelated"],nextAfter:null});
     console.log("C1_S3_DIRECTORY_OFFLINE_DRAIN_NO_RESURRECTION_PASS");
   }finally{
     clearTimeout(timer);stop();
     if(offline)await fs.enableNetwork(second.store);
   }
 });
});
