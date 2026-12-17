"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {randomUUID}=require("node:crypto");
const {createLegacyFirestorePageAdapter}=require("./legacyFirestorePageAdapter.cjs");
const {createLegacyDescendantsDiscovery}=require("./legacyDescendantsDiscovery.cjs");
test("AD5.3 real emulator paginates missing owner parents and inspects descendants read-only",{timeout:90000},async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"legacy-pipeline-"+randomUUID()),db=getFirestore(app);
 const uid="legacy-"+randomUUID(),projectId="reflect-ai-staging";
 const root="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions";
 const env={GCLOUD_PROJECT:"demo-reflect-r139",FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",REFLECT_R139_EMULATOR:"1"};
 const adapter=createLegacyFirestorePageAdapter({locallyEnabled:true,env});
 const facade={projectId,doc:db.doc.bind(db),collection:db.collection.bind(db),runTransaction:db.runTransaction.bind(db)};
 const discovery=createLegacyDescendantsDiscovery({db:facade,projectId,locallyEnabled:true});
 const refs=Array.from({length:27},(_,i)=>db.doc(root+"/session-"+String(i).padStart(2,"0")+"/turns/turn-1"));
 try{
  assert.equal(db.projectId,"demo-reflect-r139");
  const batch=db.batch();for(const ref of refs)batch.set(ref,{synthetic:true,privatePayload:"must-not-be-read"});await batch.commit();
  let pageToken=null,pages=0,scanned=0;const ids=new Set();
  do{
   const page=await adapter.readPage({uid,pageToken});
   assert.ok(page.targets.length<=25);
   pages++;scanned+=page.targets.length;
   for(const target of page.targets){
    assert.equal(target.uid,uid);assert.equal(ids.has(target.sessionId),false);ids.add(target.sessionId);
   }
   if(page.targets.length) {
    const result=await discovery.inspect(page.targets);
    assert.equal(result.missingWithDescendants,page.targets.length);
    assert.equal(result.missingPrivateParentWithDescendants,page.targets.length);
    assert.equal(result.liveWithDescendants,0);
   }
   pageToken=page.nextPageToken;
   assert.ok(pages<=3,"pagination must remain bounded");
  }while(pageToken!==null);
  assert.equal(scanned,27);assert.equal(ids.size,27);assert.equal(pages,2);
  for(const ref of refs)assert.deepEqual((await ref.get()).data(),{synthetic:true,privatePayload:"must-not-be-read"});
  console.log("AD5_3_BOUNDED_ORPHAN_DISCOVERY_PASS");
 }finally{
  try{const cleanup=db.batch();for(const ref of refs)cleanup.delete(ref);await cleanup.commit();}
  finally{await db.terminate();await deleteApp(app);}
 }
});
