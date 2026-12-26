"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||process.env.GOOGLE_APPLICATION_CREDENTIALS)
 throw Error("unsafe emulator environment");
const {initializeApp,deleteApp}=require("firebase-admin/app");
const {getFirestore}=require("firebase-admin/firestore");
const {randomUUID}=require("node:crypto");
const {createLegacyQueueRepair}=require("./legacyQueueRepair.cjs");
const {JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
test("real demo concurrent repair creates exactly one job and preserves blocked targets",async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"legacy-queue-repair");
 const db=getFirestore(app),uid="repair-"+randomUUID(),foreign="repair-"+randomUUID();
 const projectId="reflect-ai-staging";
 const marker=(id,owner=uid)=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+owner+"/sessions/"+id);
 const live=id=>db.doc("artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+id);
 const job=(id,owner=uid)=>db.doc(JOB_ROOT+"/"+jobId(owner,id));
 const row=(id,status="pending")=>({schemaVersion:1,uid,sessionId:id,status});
 const accountMarker=db.doc("_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid);
 const ids=["eligible","missing","live","conflict","progress","pending","complete","attention","badjob","stale","account-race","account-revoked"];
 const entries=[
   [marker("eligible"),{provenanceRevoked:true}],
   [db.doc(marker("eligible").path+"/turns/t1"),{provenance:{synthetic:true},billedPossible:true}],
   [db.doc(marker("missing").path+"/turns/t1"),{synthetic:true}],
   [live("live"),{archivedAt:1}],
   [marker("conflict"),{provenanceRevoked:true}],[live("conflict"),{}],
   [marker("progress"),{provenanceRevoked:true,turnCleanup:{done:true,cursor:null}}],
   ...["pending","complete","attention"].flatMap(id=>[[marker(id),{provenanceRevoked:true}],[job(id),row(id,id)]]),
   [marker("badjob"),{provenanceRevoked:true}],[job("badjob"),{...row("badjob"),uid:foreign}],
   [marker("stale"),{provenanceRevoked:true}],
   [marker("account-race"),{provenanceRevoked:true}],
   [marker("account-revoked"),{provenanceRevoked:true}],
   [marker("eligible",foreign),{provenanceRevoked:true}]
 ];
 const refs=[...new Set([...entries.map(([r])=>r.path),...ids.flatMap(id=>[marker(id).path,live(id).path,job(id).path]),job("eligible",foreign).path,accountMarker.path])].map(path=>db.doc(path));
 try{
   assert.equal(db.projectId,"demo-reflect-r139");
   assert.throws(()=>createLegacyQueueRepair({db,projectId,locallyEnabled:true}),/unsafe-legacy-repair/);
   const seed=db.batch();for(const [ref,data] of entries)seed.set(ref,data);await seed.commit();
   const capture=async()=>Promise.all(refs.map(async ref=>{
     const snap=await ref.get();
     return {path:ref.path,exists:snap.exists,data:snap.data(),updateTime:snap.updateTime?.toMillis()};
   }));
   const before=await capture();
   // Test-only staging metadata; all IO stays bound to demo SDK.
   const facade={projectId,doc:db.doc.bind(db),runTransaction:db.runTransaction.bind(db)};
   const repair=createLegacyQueueRepair({db:facade,projectId,locallyEnabled:true});
   const run=sessionId=>repair.repair({uid,sessionId,confirmed:true});
   const outcomes=await Promise.all(Array.from({length:5},()=>run("eligible")));
   assert.equal(outcomes.filter(r=>r.created&&r.status==="queued").length,1);
   assert.equal(outcomes.filter(r=>!r.created&&r.status==="alreadyQueued").length,4);
   assert.deepEqual((await job("eligible").get()).data(),row("eligible"));
   assert.deepEqual(await run("eligible"),{status:"alreadyQueued",created:false});
   for(const [id,status] of [["missing","unproven"],["live","live"],["conflict","conflict"],["progress","reviewProgress"],["pending","alreadyQueued"],["complete","alreadyQueued"],["attention","alreadyQueued"],["badjob","conflict"]])
     assert.deepEqual(await run(id),{status,created:false});
   // A stale external observation is not authority: re-read live state inside repair.
   assert.equal((await live("stale").get()).exists,false);
   await live("stale").set({synthetic:true});
   assert.deepEqual(await run("stale"),{status:"conflict",created:false});
   const except=new Set([job("eligible").path,live("stale").path]);
   assert.deepEqual((await capture()).filter(r=>!except.has(r.path)),before.filter(r=>!except.has(r.path)));
   assert.equal((await job("stale").get()).exists,false);
   assert.equal((await job("eligible",foreign).get()).exists,false);
   const [race,revoke]=await Promise.allSettled([
     run("account-race"),accountMarker.set({schemaVersion:1})
   ]);
   assert.equal(revoke.status,"fulfilled");
   const revoked=await accountMarker.get(),racedJob=await job("account-race").get();
   assert.equal(revoked.exists,true);
   if(race.status==="fulfilled"){
     assert.deepEqual(race.value,{status:"queued",created:true});
     assert.equal(racedJob.exists,true);
     const a=racedJob.updateTime,b=revoked.updateTime;
     assert.ok(a.seconds<b.seconds||(a.seconds===b.seconds&&a.nanoseconds<b.nanoseconds));
   }else{
     assert.equal(race.reason.message,"legacy-repair-unavailable");
     assert.equal(racedJob.exists,false);
   }
   console.log("AD5_23B_REPAIR_REVOCATION_CONTENTION_PASS");
   const afterRevocation=await capture();
   for(const id of ["account-revoked","account-race","eligible"])
     await assert.rejects(run(id),{message:"legacy-repair-unavailable"});
   assert.deepEqual(await capture(),afterRevocation);
   assert.equal((await job("account-revoked").get()).exists,false);
   console.log("AD5_23B_REPAIR_REVOKED_NO_WRITE_PASS");
   console.log("R139_LEGACY_QUEUE_REPAIR_EMULATOR_PASS");
 }finally{
   try{const cleanup=db.batch();for(const ref of refs)cleanup.delete(ref);await cleanup.commit();}
   finally{await db.terminate();await deleteApp(app);}
 }
});

test("isolated historical repair creates flagged pending job and public fence atomically",async()=>{
 const app=initializeApp({projectId:"demo-reflect-r139"},"legacy-isolated-repair");
 const db=getFirestore(app),uid="isolated-"+randomUUID(),projectId="reflect-ai-staging";
 const root="artifacts/reflect-8fdc8/users/"+uid;
 const fence=db.doc(root+"/memoryControl/sourceCleanup"),erasure=db.doc(root+"/memoryControl/erasure");
 const account=db.doc("_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid);
 const marker=id=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+id);
 const job=id=>db.doc(JOB_ROOT+"/"+jobId(uid,id));
 const ids=["first","second","malformed","old","old-pending","old-attention","progress","erased","private-erased","revoked","bad-guard"];
 const privateOwnerErasure=db.doc("_reflectAiPrivate/reflect-8fdc8/memoryErasureFences/"+uid);
 const refs=[fence,erasure,privateOwnerErasure,account,...ids.flatMap(id=>[marker(id),job(id)])];
 try{
   const seed=db.batch();
   for(const id of ids)seed.set(marker(id),id==="bad-guard"?{}:id==="progress"?{provenanceRevoked:true,turnCleanup:{done:true,cursor:null}}:{provenanceRevoked:true});
   const prior={schemaVersion:1,uid,sessionId:"old",status:"complete"};
   seed.set(job("old"),prior);
   seed.set(job("old-pending"),{...prior,sessionId:"old-pending",status:"pending"});
   seed.set(job("old-attention"),{...prior,sessionId:"old-attention",status:"attention"});
   await seed.commit();
   const facade={projectId,doc:db.doc.bind(db),runTransaction:db.runTransaction.bind(db)};
   const repair=createLegacyQueueRepair({db:facade,projectId,locallyEnabled:true,isolateDerivedMemory:true});
   const run=sessionId=>repair.repair({uid,sessionId,confirmed:true});
   assert.deepEqual(await run("bad-guard"),{status:"conflict",created:false});
   assert.equal((await fence.get()).exists,false);
   const malformed={schemaVersion:1,ownerId:"foreign",state:"source-cleanup-unverified"};
   await fence.set(malformed);
   await assert.rejects(run("malformed"),{message:"legacy-repair-unavailable"});
   assert.deepEqual((await fence.get()).data(),malformed);
   assert.equal((await job("malformed").get()).exists,false);
   await assert.rejects(run("old"),{message:"legacy-repair-unavailable"});
   assert.deepEqual((await job("old").get()).data(),prior);
   // Synthetic fixtures only: reset the fence between distinct legacy cases
   // to prove each one establishes isolation independently.
   const expectedLegacyFence={schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"};
   for(const id of ["old","old-pending","old-attention","progress"]){
     await fence.delete();
     const jobBefore=await job(id).get(),markerBefore=await marker(id).get();
     const expectedStatus=id==="progress"?"reviewProgress":"reviewExistingJob";
     assert.deepEqual(await run(id),{status:expectedStatus,created:false});
     const observedFence=await fence.get();
     assert.deepEqual(observedFence.data(),expectedLegacyFence);
     assert.deepEqual(await run(id),{status:expectedStatus,created:false});
     assert.equal((await fence.get()).updateTime.isEqual(observedFence.updateTime),true);
     const jobAfter=await job(id).get(),markerAfter=await marker(id).get();
     assert.equal(jobAfter.exists,jobBefore.exists);
     assert.deepEqual(jobAfter.data(),jobBefore.data());
     if(jobBefore.exists)assert.equal(jobAfter.updateTime.isEqual(jobBefore.updateTime),true);
     assert.deepEqual(markerAfter.data(),markerBefore.data());
     assert.equal(markerAfter.updateTime.isEqual(markerBefore.updateTime),true);
   }
   console.log("C1_S3_LEGACY_EXISTING_JOB_READ_ISOLATION_PASS");
   await fence.delete();
   const outcomes=await Promise.all(Array.from({length:3},()=>run("first")));
   assert.equal(outcomes.filter(x=>x.created&&x.status==="queued").length,1);
   assert.equal(outcomes.filter(x=>!x.created&&x.status==="reviewExistingJob").length,2);
   const expected={schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"};
   const observed=await fence.get();
   assert.deepEqual(observed.data(),expected);
   assert.deepEqual((await job("first").get()).data(),{schemaVersion:1,uid,sessionId:"first",status:"pending",memoryCleanupRequired:true});
   assert.deepEqual(await run("second"),{status:"queued",created:true});
   assert.equal((await fence.get()).updateTime.isEqual(observed.updateTime),true);
   await erasure.set({synthetic:true});
   await assert.rejects(run("erased"),{message:"legacy-repair-unavailable"});
   assert.equal((await job("erased").get()).exists,false);
   await erasure.delete();
   await privateOwnerErasure.set({schemaVersion:1,ownerId:uid});
   const fenceBeforePrivateErasure=await fence.get();
   await assert.rejects(run("private-erased"),{message:"legacy-repair-unavailable"});
   assert.equal((await job("private-erased").get()).exists,false);
   assert.equal((await fence.get()).updateTime.isEqual(fenceBeforePrivateErasure.updateTime),true);
   await privateOwnerErasure.delete();
   await erasure.set({synthetic:true});
   await assert.rejects(run("old"),{message:"legacy-repair-unavailable"});
   await account.set({schemaVersion:1});
   await assert.rejects(run("revoked"),{message:"legacy-repair-unavailable"});
   assert.equal((await job("revoked").get()).exists,false);
   await assert.rejects(run("old"),{message:"legacy-repair-unavailable"});
   assert.deepEqual((await fence.get()).data(),expected);
   console.log("C1_S3_LEGACY_ISOLATED_REPAIR_PASS");
 }finally{
   try{const batch=db.batch();for(const ref of refs)batch.delete(ref);await batch.commit();}
   finally{await db.terminate();await deleteApp(app);}
 }
});
