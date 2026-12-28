"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { createMemoryErasureWorker, MAX_PAGE } = require("./memoryErasureWorker.cjs");

if (process.env.GCLOUD_PROJECT !== "demo-reflect-r139" ||
    process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:19381" ||
    process.env.REFLECT_R139_EMULATOR !== "1" || process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    process.env.REFLECT_FIREBASE_SERVICE_ACCOUNT_JSON || process.env.REFLECT_XAI_KEY) {
  throw Error("unsafe memory erasure emulator");
}
const { initializeApp, deleteApp } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

test("C1 S3 real SDK memory-only erasure: scope, rollback, bounded retry and foreign isolation", { timeout: 90000 }, async () => {
  const app = initializeApp({projectId:"demo-reflect-r139"}, "memory-erasure-"+randomUUID());
  const db = getFirestore(app), ownerId = "memory-"+randomUUID(), foreignId = "memory-"+randomUUID();
  const root = uid => "artifacts/reflect-8fdc8/users/"+uid;
  const marker = db.doc(root(ownerId)+"/memoryControl/erasure");
  const foreignMarker = db.doc(root(foreignId)+"/memoryControl/erasure");
  const scope = {ownerId,scope:"owner-derived-memory",confirmed:true,batchSize:2};
  const fence = {schemaVersion:1,ownerId,state:"erasure-fenced",createdAtMs:1790000000000};
  const rows = ["memoryProjections/p1","memoryProjections/p2","memoryEvents/e1","memoryEvents/e2","memoryEvents/e3","memoryTopics/t1","memoryTopics/t2"]
    .map(path => db.doc(root(ownerId)+"/"+path));
  const preserve = [
    ...["sessions/s1","sessions/s2","diaryNotes/d1","goals/g1","moods/m1","profiles/userProfile","aiSettings/preferences","memoryTopicsExtra/t1","memoryEvents/e1/unknownNested/x1"].map(path => db.doc(root(ownerId)+"/"+path)),
    ...["memoryProjections/p1","memoryEvents/e1","memoryTopics/t1","sessions/s1"].map(path => db.doc(root(foreignId)+"/"+path)),
    foreignMarker,
    db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/s1/turns/t1"),
    db.doc("_reflectAiPrivate/reflect-8fdc8/contextGrants/"+ownerId+"/grants/g1")
  ];
  const fixture = {synthetic:"memory-erasure-fixture"};
  const snapshot = async refs => Promise.all(refs.map(async ref => {
    const snap = await ref.get(); return {exists:snap.exists,data:snap.data(),updated:snap.updateTime?.toMillis()};
  }));
  try {
    assert.equal(db.projectId,"demo-reflect-r139");
    assert.equal(createMemoryErasureWorker({db}),null);
    assert.throws(()=>createMemoryErasureWorker({db,locallyEnabled:true,env:{}}),/unsafe-memory-erasure/);
    const make = () => createMemoryErasureWorker({db,locallyEnabled:true});
    const first = make();
    const seed = db.batch();
    for (const ref of [...rows,...preserve]) seed.set(ref,fixture);
    await seed.commit();
    const priorRows = await snapshot(rows), priorPreserve = await snapshot(preserve);
    await assert.rejects(first.runPage(scope),/memory-erasure-fence-required/);
    await marker.set({...fence,ownerId:foreignId});
    await assert.rejects(first.runPage(scope),/memory-erasure-fence-required/);
    await marker.set(fence);
    for (const input of [{...scope,confirmed:false},{...scope,scope:"session"},{...scope,batchSize:MAX_PAGE+1},{...scope,ownerId:"bad/path"},{...scope,extra:true}]) {
      await assert.rejects(first.runPage(input),/invalid-memory-erasure-scope/);
    }
    assert.deepEqual(await snapshot(rows),priorRows);
    assert.deepEqual(await snapshot(preserve),priorPreserve);

    // Abort after real transactional delete scheduling, before commit.
    const aborting = {projectId:db.projectId,doc:db.doc.bind(db),
      collection:db.collection.bind(db),runTransaction: callback =>
        db.runTransaction(async tx => { await callback(tx); throw Error("synthetic-abort"); })};
    await assert.rejects(createMemoryErasureWorker({db:aborting,locallyEnabled:true}).runPage(scope),/synthetic-abort/);
    assert.deepEqual(await snapshot(rows),priorRows);
    const markerBefore = await snapshot([marker]);

    const page = await first.runPage(scope);
    assert.deepEqual(page,{status:"page-deleted",deleted:2,deletedByCollection:{memoryProjections:2,memoryEvents:0,memoryTopics:0}});
    assert.equal((await db.getAll(...rows)).filter(s=>s.exists).length,5);
    // Independent instances, concurrent real transactions and bounded retries.
    const outcomes = await Promise.all([make().runPage(scope),make().runPage(scope)]);
    assert.ok(outcomes.every(x=>x.status==="page-deleted" && x.deleted===2));
    assert.equal((await db.getAll(...rows)).filter(s=>s.exists).length,1);
    const final = await make().runPage(scope);
    assert.equal(final.deleted,1);
    const empty = await make().runPage(scope);
    assert.deepEqual(empty,{status:"direct-memory-empty",deleted:0,deletedByCollection:{memoryProjections:0,memoryEvents:0,memoryTopics:0}});
    assert.deepEqual(await make().runPage(scope),empty);
    assert.ok((await db.getAll(...rows)).every(s=>!s.exists));
    for (const col of ["memoryProjections","memoryEvents","memoryTopics"]) {
      assert.equal((await db.collection(root(ownerId)+"/"+col).get()).size,0);
    }
    assert.deepEqual(await snapshot(preserve),priorPreserve);
    assert.deepEqual(await snapshot([marker]),markerBefore);
    console.log("C1_S3_OWNER_DERIVED_MEMORY_ERASURE_PASS");
  } finally {
    try {
      const cleanup = db.batch();
      for (const ref of [...rows,...preserve,marker]) cleanup.delete(ref);
      await cleanup.commit();
    } finally { await db.terminate(); await deleteApp(app); }
  }
});

test("C1 S3 real SDK source-specific shared-topic erasure preserves other evidence and order", {timeout:90000}, async () => {
  const {createProvenanceRetention,JOB_ROOT,jobId} = require("./provenanceRetention.cjs");
  const {FieldValue} = require("firebase-admin/firestore");
  const {projectTopicMemory} = await import("../../src/features/Memory/topicMemoryProjection.js");
  const {auditTopicMemorySnapshot} = await import("../../src/features/Memory/topicMemoryAudit.r102c.js");
  const app = initializeApp({projectId:"demo-reflect-r139"},"source-erasure-"+randomUUID());
  const db = getFirestore(app), ownerId = "source-"+randomUUID(), foreignId = "source-"+randomUUID();
  const root = uid=>"artifacts/reflect-8fdc8/users/"+uid;
  const own = path=>db.doc(root(ownerId)+"/"+path);
  const sid="remove", keep="keep", topicId="shared";
  const input={ownerId,sessionId:sid,topicId,scope:"deleted-session-derived-memory",confirmed:true};
  const make=()=>createMemoryErasureWorker({db,locallyEnabled:true});
  const retention=createProvenanceRetention({db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete()});
  function event(id,sessionId,sequence,topic=topicId) {
    const note="synthetic-"+id;
    return {schemaVersion:1,eventId:id,ownerId,topicId:topic,sessionId,sequence,
      kind:"owner.topic.return",origin:"owner",verification:"owner-observed",text:note,
      source:{collection:"sessions",documentId:sessionId,recordId:"visit-"+id},
      topicScope:"explicit",payload:{note}};
  }
  const events=[event("e1",sid,1),event("e2",keep,2),event("e3",sid,3),event("e4",keep,4)];
  const sourceFor=(id,items,topic=topicId)=>({topicId:topic,chatHistory:[],
    returnCheckIns:items.filter(e=>e.sessionId===id).map(e=>({id:e.source.recordId,
      author:"user",type:"return-check-in",memoryEventId:e.eventId,text:e.payload.note}))});
  const head={ownerId,topicId,scopeMode:"explicit",lastSequence:4,lastEventId:"e4"};
  const cache={checkpointVersion:1,ownerId,topicId,asOfSequence:4,asOfEventId:"e4",
    clientComputed:true,providerUseAllowed:false,projection:projectTopicMemory({ownerId,topicId,events})};
  const headRef=own("memoryTopics/"+topicId),cacheRef=own("memoryProjections/"+topicId);
  const eventRefs=events.map(e=>own("memoryEvents/"+e.eventId));
  const source=own("sessions/"+sid),survivor=own("sessions/"+keep);
  const marker=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sid);
  const survivorGuard=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+keep);
  const job=db.doc(JOB_ROOT+"/"+jobId(ownerId,sid));
  const extra=[own("goals/g1"),own("diaryNotes/d1"),own("memoryEvents/other-topic-event"),
    own("memoryTopics/other"),db.doc(root(foreignId)+"/memoryEvents/e1")];
  const fixture={synthetic:true};
  const capture=async refs=>Promise.all(refs.map(async ref=>{
    const snap=await ref.get();return {data:snap.data(),exists:snap.exists,updated:snap.updateTime?.toMillis()};
  }));
  const all=[headRef,cacheRef,...eventRefs,source,survivor,marker,survivorGuard,job,...extra];
  try {
    const seed=db.batch();
    seed.set(headRef,head);seed.set(cacheRef,cache);
    events.forEach((e,i)=>seed.set(eventRefs[i],e));
    seed.set(source,sourceFor(sid,events));seed.set(survivor,sourceFor(keep,events));
    for (const ref of extra) seed.set(ref,fixture);
    await seed.commit();
    const before=await capture([headRef,cacheRef,...eventRefs]);
    const preserved=await capture([survivor,...extra]);
    await assert.rejects(make().eraseDeletedSessionTopic(input),/deleted-source-fence-required/);
    assert.deepEqual(await capture([headRef,cacheRef,...eventRefs]),before);
    await retention.revokeAndDeleteSession({sessionId:sid,confirmed:true},{uid:ownerId});
    assert.equal((await source.get()).exists,false);
    assert.equal((await marker.get()).data().provenanceRevoked,true);
    const fenceBefore=await capture([marker,job]);
    // A malformed or incomplete topic cannot be partially repaired.
    await headRef.update({lastSequence:5});
    await assert.rejects(make().eraseDeletedSessionTopic(input),/memory-source-erasure-incomplete-topic/);
    await headRef.set(head);
    await survivor.update({returnCheckIns:[]});
    await assert.rejects(make().eraseDeletedSessionTopic(input),/memory-audit-source-mismatch/);
    await survivor.set(sourceFor(keep,events));
    // Indirect Admin/legacy writers can leave a malformed guard or a
    // conflicting owner identity on a surviving source. No partial topic
    // compaction or cache invalidation may follow either condition.
    const stableDerived=await capture([headRef,cacheRef,...eventRefs]);
    await survivorGuard.set({provenanceRevoked:"false"});
    await assert.rejects(make().eraseDeletedSessionTopic(input),/memory-source-erasure-survivor-unavailable/);
    assert.deepEqual(await capture([headRef,cacheRef,...eventRefs]),stableDerived);
    await survivorGuard.delete();
    await survivor.update({ownerUid:foreignId});
    await assert.rejects(make().eraseDeletedSessionTopic(input),/memory-source-erasure-survivor-unavailable/);
    assert.deepEqual(await capture([headRef,cacheRef,...eventRefs]),stableDerived);
    await survivor.set(sourceFor(keep,events));
    const stableSurvivor=await capture([survivor,...extra]);
    assert.deepEqual(stableSurvivor.map(x=>x.data),preserved.map(x=>x.data));
    const aborting={projectId:db.projectId,doc:db.doc.bind(db),collection:db.collection.bind(db),
      runTransaction:fn=>db.runTransaction(async tx=>{await fn(tx);throw Error("synthetic-abort");})};
    const preAbort=await capture([headRef,cacheRef,...eventRefs]);
    await assert.rejects(createMemoryErasureWorker({db:aborting,locallyEnabled:true}).eraseDeletedSessionTopic(input),/synthetic-abort/);
    assert.deepEqual(await capture([headRef,cacheRef,...eventRefs]),preAbort);
    const outcomes=await Promise.all([make().eraseDeletedSessionTopic(input),make().eraseDeletedSessionTopic(input)]);
    assert.deepEqual(outcomes.map(x=>x.status).sort(),["source-not-in-topic","topic-source-erased"]);
    assert.equal(outcomes.reduce((n,x)=>n+x.deleted,0),2);
    const saved=(await db.getAll(...eventRefs));
    assert.equal(saved[0].exists,false);assert.equal(saved[2].exists,false);
    const remaining=[{...events[1],sequence:1},{...events[3],sequence:2}];
    assert.deepEqual([saved[1].data(),saved[3].data()],remaining);
    assert.equal((await cacheRef.get()).exists,false);
    assert.deepEqual((await headRef.get()).data(),{...head,lastSequence:2,lastEventId:"e4"});
    const rebuilt=auditTopicMemorySnapshot({ownerId,topicId,topic:(await headRef.get()).data(),
      events:remaining,sessionsById:{[keep]:(await survivor.get()).data()}});
    assert.equal(rebuilt.status,"checkpoint-missing");
    assert.equal(rebuilt.expectedProjection.counts.explicitReturns,2);
    assert.deepEqual(rebuilt.expectedProjection.recentReturns.map(x=>x.eventId),["e2","e4"]);
    assert.equal(JSON.stringify(rebuilt.expectedProjection).includes("synthetic-e1"),false);
    assert.equal(JSON.stringify(rebuilt.expectedProjection).includes("synthetic-e3"),false);
    assert.deepEqual(await capture([survivor,...extra]),stableSurvivor);
    assert.deepEqual(await capture([marker,job]),fenceBefore);
    assert.deepEqual(await make().eraseDeletedSessionTopic(input),{status:"source-not-in-topic",deleted:0,retained:2});
    console.log("C1_S3_SHARED_TOPIC_SOURCE_ERASURE_PASS");
  } finally {
    try {const batch=db.batch();for(const ref of all)batch.delete(ref);await batch.commit();}
    finally {await db.terminate();await deleteApp(app);}
  }
});

test("C1 S3 real SDK source discovery across topics without caller topic list", {timeout:90000}, async()=>{
  const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
  const {FieldValue}=require("firebase-admin/firestore");
  const {projectTopicMemory}=await import("../../src/features/Memory/topicMemoryProjection.js");
  const app=initializeApp({projectId:"demo-reflect-r139"},"source-discovery-"+randomUUID());
  const db=getFirestore(app),ownerId="discovery-"+randomUUID(),foreignId="discovery-"+randomUUID();
  const root=uid=>"artifacts/reflect-8fdc8/users/"+uid,own=p=>db.doc(root(ownerId)+"/"+p);
  const sid="deleted",scope={ownerId,sessionId:sid,scope:"deleted-session-derived-memory",confirmed:true};
  const make=()=>createMemoryErasureWorker({db,locallyEnabled:true});
  const retention=createProvenanceRetention({db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete()});
  const source=own("sessions/"+sid),marker=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sid);
  const job=db.doc(JOB_ROOT+"/"+jobId(ownerId,sid));
  const ownerFence=own("memoryControl/erasure");
  const all=[source,marker,job,ownerFence],seed=db.batch(),records=[];
  function event(id,topicId,sequence,uid=ownerId,sessionId=sid){
    const note="synthetic-"+id;
    return {schemaVersion:1,eventId:id,ownerId:uid,topicId,sessionId,sequence,
      kind:"owner.topic.return",origin:"owner",verification:"owner-observed",text:note,
      source:{collection:"sessions",documentId:sessionId,recordId:"visit-"+id},
      topicScope:"explicit",payload:{note}};
  }
  function add(ref,data){all.push(ref);seed.set(ref,data);}
  for(const [topicId,ids] of [["topic-z",["z1","z2"]],["topic-a",["a1"]]]){
    const events=ids.map((id,i)=>event(id,topicId,i+1));
    events.forEach(e=>{records.push(e);add(own("memoryEvents/"+e.eventId),e);});
    add(own("memoryTopics/"+topicId),{ownerId,topicId,scopeMode:"explicit",lastSequence:events.length,lastEventId:ids.at(-1)});
    add(own("memoryProjections/"+topicId),{checkpointVersion:1,ownerId,topicId,asOfSequence:events.length,asOfEventId:ids.at(-1),clientComputed:true,providerUseAllowed:false,projection:projectTopicMemory({ownerId,topicId,events})});
  }
  const unrelated=own("memoryEvents/unrelated"),foreign=db.doc(root(foreignId)+"/memoryEvents/a1");
  add(unrelated,event("unrelated","unrelated-topic",1,ownerId,"other-session"));
  add(foreign,event("a1","foreign-topic",1,foreignId));
  const malformed=own("memoryEvents/malformed");all.push(malformed);
  const overflow=Array.from({length:51},(_,i)=>own("memoryEvents/overflow-"+i));all.push(...overflow);
  try{
    seed.set(source,{topicId:"topic-a",chatHistory:[]});await seed.commit();
    await assert.rejects(make().discoverDeletedSessionTopics(scope),/deleted-source-fence-required/);
    await assert.rejects(make().discoverDeletedSessionTopics({...scope,topicId:"topic-a"}),/invalid-memory-source-discovery-scope/);
    await retention.revokeAndDeleteSession({sessionId:sid,confirmed:true},{uid:ownerId});
    const expected={status:"direct-event-topics-found",eventCount:3,topicIds:["topic-a","topic-z"]};
    const before=await db.getAll(...records.map(e=>own("memoryEvents/"+e.eventId)));
    assert.deepEqual(await make().discoverDeletedSessionTopics(scope),expected);
    assert.deepEqual(await make().discoverDeletedSessionTopics(scope),expected);
    const after=await db.getAll(...records.map(e=>own("memoryEvents/"+e.eventId)));
    assert.deepEqual(after.map(s=>s.updateTime.toMillis()),before.map(s=>s.updateTime.toMillis()));
    // Mismatch in either direction is a blocker, not a partial success.
    for(const broken of [
      {...event("malformed","bad",1),sessionId:"other-session"},
      {...event("malformed","bad",1),source:{collection:"sessions",documentId:"other-session",recordId:"v"}}
    ]){
      await malformed.set(broken);
      await assert.rejects(make().discoverDeletedSessionTopics(scope),/invalid-memory-source-discovery-event/);
    }
    await malformed.delete();
    const bulk=db.batch();overflow.forEach((ref,i)=>bulk.set(ref,event("overflow-"+i,"too-large",i+1)));await bulk.commit();
    await assert.rejects(make().discoverDeletedSessionTopics(scope),/memory-source-discovery-limit/);
    const clear=db.batch();overflow.forEach(ref=>clear.delete(ref));await clear.commit();
    await ownerFence.set({schemaVersion:1,ownerId,state:"erasure-fenced",createdAtMs:1790000000000});
    await assert.rejects(make().discoverDeletedSessionTopics(scope),/owner-memory-erasure-fenced/);
    await ownerFence.delete(); // synthetic fixture reset only
    const preserved=(await db.getAll(unrelated,foreign)).map(s=>({data:s.data(),updated:s.updateTime.toMillis()}));
    // Process each discovered topic with the accepted atomic erasure path.
    for(const topicId of (await make().discoverDeletedSessionTopics(scope)).topicIds){
      const result=await make().eraseDeletedSessionTopic({...scope,topicId});
      assert.equal(result.status,"topic-source-erased");assert.equal(result.retained,0);
      assert.equal((await own("memoryTopics/"+topicId).get()).exists,false);
      assert.equal((await own("memoryProjections/"+topicId).get()).exists,false);
    }
    const empty={status:"no-direct-event-references",eventCount:0,topicIds:[]};
    assert.deepEqual(await make().discoverDeletedSessionTopics(scope),empty);
    assert.deepEqual(await make().discoverDeletedSessionTopics(scope),empty);
    assert.ok((await db.getAll(...records.map(e=>own("memoryEvents/"+e.eventId)))).every(s=>!s.exists));
    assert.deepEqual((await db.getAll(unrelated,foreign)).map(s=>({data:s.data(),updated:s.updateTime.toMillis()})),preserved);
    assert.equal((await marker.get()).data().provenanceRevoked,true);
    console.log("C1_S3_SOURCE_TOPIC_DISCOVERY_PASS");
  }finally{
    try{const cleanup=db.batch();for(const ref of all)cleanup.delete(ref);await cleanup.commit();}
    finally{await db.terminate();await deleteApp(app);}
  }
});

test("C1 S3 real SDK paged discovery and atomic larger-topic erasure", {timeout:90000}, async()=>{
  const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
  const {MAX_TOPIC_EVENTS}=require("./memoryErasureWorker.cjs");
  const {FieldValue}=require("firebase-admin/firestore");
  const {projectTopicMemory}=await import("../../src/features/Memory/topicMemoryProjection.js");
  const {auditTopicMemorySnapshot}=await import("../../src/features/Memory/topicMemoryAudit.r102c.js");
  const app=initializeApp({projectId:"demo-reflect-r139"},"paged-memory-"+randomUUID());
  const db=getFirestore(app),ownerId="paged-"+randomUUID(),foreignId="paged-"+randomUUID();
  const root=uid=>"artifacts/reflect-8fdc8/users/"+uid,own=p=>db.doc(root(ownerId)+"/"+p);
  const sid="removed",keep="survives",topicId="large",scope={ownerId,sessionId:sid,scope:"deleted-session-derived-memory",confirmed:true};
  const make=()=>createMemoryErasureWorker({db,locallyEnabled:true});
  const retention=createProvenanceRetention({db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete()});
  const source=own("sessions/"+sid),survivor=own("sessions/"+keep),head=own("memoryTopics/"+topicId),cache=own("memoryProjections/"+topicId);
  const marker=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sid);
  const job=db.doc(JOB_ROOT+"/"+jobId(ownerId,sid));
  const foreign=db.doc(root(foreignId)+"/memoryEvents/e001"),unrelated=own("goals/g1");
  const rows=Array.from({length:60},(_,i)=>{
    const n=i+1,eventId="e"+String(n).padStart(3,"0"),sessionId=n%12===0?keep:sid;
    const note="synthetic-"+eventId;
    return {schemaVersion:1,eventId,ownerId,topicId,sessionId,sequence:n,kind:"owner.topic.return",
      origin:"owner",verification:"owner-observed",text:note,
      source:{collection:"sessions",documentId:sessionId,recordId:"v-"+eventId},topicScope:"explicit",payload:{note}};
  });
  const refs=rows.map(e=>own("memoryEvents/"+e.eventId));
  const headData={ownerId,topicId,scopeMode:"explicit",lastSequence:60,lastEventId:"e060"};
  const sourceData=id=>({topicId,chatHistory:[],returnCheckIns:rows.filter(e=>e.sessionId===id).map(e=>({
    id:e.source.recordId,author:"user",type:"return-check-in",memoryEventId:e.eventId,text:e.payload.note}))});
  const overflow=Array.from({length:MAX_TOPIC_EVENTS-59},(_,i)=>own("memoryEvents/z"+String(i).padStart(3,"0")));
  const bad=own("memoryEvents/zz-mismatch");
  const all=[source,survivor,head,cache,marker,job,foreign,unrelated,bad,...refs,...overflow];
  const capture=async refs=>(await db.getAll(...refs)).map(s=>({data:s.data(),exists:s.exists,updated:s.updateTime?.toMillis()}));
  try{
    const seed=db.batch();
    rows.forEach((e,i)=>seed.set(refs[i],e));
    seed.set(source,sourceData(sid));seed.set(survivor,sourceData(keep));seed.set(head,headData);
    seed.set(cache,{checkpointVersion:1,ownerId,topicId,asOfSequence:60,asOfEventId:"e060",
      clientComputed:true,providerUseAllowed:false,projection:projectTopicMemory({ownerId,topicId,events:rows})});
    seed.set(foreign,{...rows[0],ownerId:foreignId});seed.set(unrelated,{synthetic:true});await seed.commit();
    await retention.revokeAndDeleteSession({sessionId:sid,confirmed:true},{uid:ownerId});
    const preserved=await capture([survivor,foreign,unrelated,marker,job]);
    const before=await capture([head,cache,...refs]);
    await assert.rejects(make().discoverDeletedSessionTopics(scope),/memory-source-discovery-limit/);
    const discovery={status:"direct-event-topics-found",eventCount:55,topicIds:[topicId]};
    assert.deepEqual(await make().discoverDeletedSessionTopicsPaged(scope),discovery);
    // A mismatched pointer after the first page must block the whole read.
    await bad.set({...rows[0],eventId:bad.id,source:{...rows[0].source,documentId:"other"}});
    await assert.rejects(make().discoverDeletedSessionTopicsPaged(scope),/invalid-memory-source-discovery-event/);
    await bad.delete();
    // Reach the exact topic ceiling, then exceed it by one. No partial
    // deletes even if the target events are all in the first page.
    const bulk=db.batch();
    overflow.forEach((ref,i)=>bulk.set(ref,{...rows[0],eventId:ref.id,sequence:61+i}));
    await bulk.commit();
    await assert.rejects(make().eraseDeletedSessionTopic({...scope,topicId}),/memory-source-erasure-topic-limit/);
    // Add five more source hits to exercise the independent discovery cap.
    const extra=Array.from({length:5},(_,i)=>own("memoryEvents/zz-overflow-"+i));
    all.push(...extra);const extraBatch=db.batch();
    extra.forEach((ref,i)=>extraBatch.set(ref,{...rows[0],eventId:ref.id,sequence:300+i}));
    await extraBatch.commit();
    await assert.rejects(make().discoverDeletedSessionTopicsPaged(scope),/memory-source-discovery-limit/);
    assert.deepEqual(await capture([head,cache,...refs]),before);
    const clear=db.batch();[...overflow,...extra].forEach(ref=>clear.delete(ref));await clear.commit();
    assert.deepEqual(await make().discoverDeletedSessionTopicsPaged(scope),discovery);
    const aborting={projectId:db.projectId,doc:db.doc.bind(db),collection:db.collection.bind(db),
      runTransaction:fn=>db.runTransaction(async tx=>{await fn(tx);throw Error("synthetic-abort");})};
    await assert.rejects(createMemoryErasureWorker({db:aborting,locallyEnabled:true}).eraseDeletedSessionTopic({...scope,topicId}),/synthetic-abort/);
    assert.deepEqual(await capture([head,cache,...refs]),before);
    assert.deepEqual(await make().eraseDeletedSessionTopic({...scope,topicId}),{status:"topic-source-erased",deleted:55,retained:5});
    const saved=await db.getAll(...refs),retained=rows.filter(e=>e.sessionId===keep).map((e,i)=>({...e,sequence:i+1}));
    assert.deepEqual(saved.filter(s=>s.exists).map(s=>s.data()),retained);
    assert.equal((await cache.get()).exists,false);
    const newHead=(await head.get()).data();
    assert.deepEqual(newHead,{...headData,lastSequence:5});
    const audit=auditTopicMemorySnapshot({ownerId,topicId,topic:newHead,events:retained,sessionsById:{[keep]:(await survivor.get()).data()}});
    assert.equal(audit.expectedProjection.counts.explicitReturns,5);
    assert.deepEqual(await make().discoverDeletedSessionTopicsPaged(scope),{status:"no-direct-event-references",eventCount:0,topicIds:[]});
    assert.deepEqual(await make().eraseDeletedSessionTopic({...scope,topicId}),{status:"source-not-in-topic",deleted:0,retained:5});
    assert.deepEqual(await capture([survivor,foreign,unrelated,marker,job]),preserved);
    console.log("C1_S3_PAGED_SOURCE_ERASURE_PASS");
  }finally{
    try{const cleanup=db.batch();for(const ref of all)cleanup.delete(ref);await cleanup.commit();}
    finally{await db.terminate();await deleteApp(app);}
  }
});

test("C1 S3 SDK cache-only source invalidation preserves ledger and unrelated caches", {timeout:90000}, async()=>{
  const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
  const {FieldValue}=require("firebase-admin/firestore");
  const {projectTopicMemory}=await import("../../src/features/Memory/topicMemoryProjection.js");
  const app=initializeApp({projectId:"demo-reflect-r139"},"cache-erasure-"+randomUUID());
  const db=getFirestore(app),ownerId="cache-"+randomUUID(),foreignId="cache-"+randomUUID();
  const root=uid=>"artifacts/reflect-8fdc8/users/"+uid,own=p=>db.doc(root(ownerId)+"/"+p);
  const sid="deleted",scope={ownerId,sessionId:sid,scope:"deleted-session-derived-memory",confirmed:true};
  const make=()=>createMemoryErasureWorker({db,locallyEnabled:true});
  const retention=createProvenanceRetention({db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete()});
  const source=own("sessions/"+sid),marker=db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+ownerId+"/sessions/"+sid);
  const job=db.doc(JOB_ROOT+"/"+jobId(ownerId,sid));
  const head=own("memoryTopics/shared"),ledger=own("memoryEvents/keep-event"),survivor=own("sessions/keep"),goal=own("goals/g1");
  const direct=own("memoryProjections/direct"),finger=own("memoryProjections/fingerprint"),safe=own("memoryProjections/shared");
  const malformed=own("memoryProjections/zz-malformed"),foreign=db.doc(root(foreignId)+"/memoryProjections/direct");
  const all=[source,marker,job,head,ledger,survivor,goal,direct,finger,safe,malformed,foreign];
  function event(uid,topicId,sessionId,eventId){
    const note="synthetic-"+eventId;
    return {schemaVersion:1,eventId,ownerId:uid,topicId,sessionId,sequence:1,kind:"owner.topic.return",
      origin:"owner",verification:"owner-observed",text:note,source:{collection:"sessions",documentId:sessionId,recordId:"v-"+eventId},topicScope:"explicit",payload:{note}};
  }
  function cache(uid,topicId,e){
    return {checkpointVersion:1,ownerId:uid,topicId,asOfSequence:1,asOfEventId:e.eventId,clientComputed:true,
      providerUseAllowed:false,projection:projectTopicMemory({ownerId:uid,topicId,events:[e]})};
  }
  const kept=event(ownerId,"shared","keep","keep-event"),onlyFingerprint=cache(ownerId,"fingerprint",event(ownerId,"fingerprint",sid,"finger-event"));
  onlyFingerprint.projection.recentReturns=[]; // synthetic corrupted cache with residual serialized reference
  const capture=async refs=>(await db.getAll(...refs)).map(s=>({exists:s.exists,data:s.data(),updated:s.updateTime?.toMillis()}));
  try{
    const seed=db.batch();
    seed.set(source,{chatHistory:[]});seed.set(direct,cache(ownerId,"direct",event(ownerId,"direct",sid,"direct-event")));
    seed.set(finger,onlyFingerprint);seed.set(safe,cache(ownerId,"shared",kept));
    seed.set(foreign,cache(foreignId,"direct",event(foreignId,"direct",sid,"direct-event")));
    seed.set(head,{ownerId,topicId:"shared",scopeMode:"explicit",lastSequence:1,lastEventId:kept.eventId});
    seed.set(ledger,kept);seed.set(survivor,{topicId:"shared",chatHistory:[]});seed.set(goal,{synthetic:true});
    await seed.commit();
    await assert.rejects(make().invalidateDeletedSessionCaches(scope),/deleted-source-fence-required/);
    await retention.revokeAndDeleteSession({sessionId:sid,confirmed:true},{uid:ownerId});
    assert.deepEqual(await make().discoverDeletedSessionTopicsPaged(scope),{status:"no-direct-event-references",eventCount:0,topicIds:[]});
    const before=await capture([direct,finger]),preserved=await capture([safe,foreign,head,ledger,survivor,goal,marker,job]);
    await malformed.set({checkpointVersion:99,ownerId,topicId:"zz-malformed"});
    await assert.rejects(make().invalidateDeletedSessionCaches(scope),/invalid-memory-cache-erasure-document/);
    assert.deepEqual(await capture([direct,finger]),before);
    await malformed.delete();
    const broken=cache(ownerId,"zz-malformed",event(ownerId,"zz-malformed",sid,"bad-event"));
    broken.projection.lastEventFingerprint="not-json";
    await malformed.set(broken);
    await assert.rejects(make().invalidateDeletedSessionCaches(scope),/invalid-memory-cache-fingerprint/);
    assert.deepEqual(await capture([direct,finger]),before);
    await malformed.delete();
    const aborting={projectId:db.projectId,doc:db.doc.bind(db),collection:db.collection.bind(db),
      runTransaction:fn=>db.runTransaction(async tx=>{await fn(tx);throw Error("synthetic-abort");})};
    await assert.rejects(createMemoryErasureWorker({db:aborting,locallyEnabled:true}).invalidateDeletedSessionCaches(scope),/synthetic-abort/);
    assert.deepEqual(await capture([direct,finger]),before);
    assert.deepEqual(await make().invalidateDeletedSessionCaches(scope),{status:"source-linked-caches-invalidated",scanned:3,invalidated:2});
    assert.ok((await db.getAll(direct,finger)).every(s=>!s.exists));
    assert.deepEqual(await make().invalidateDeletedSessionCaches(scope),{status:"no-known-direct-cache-references",scanned:1,invalidated:0});
    assert.deepEqual(await capture([safe,foreign,head,ledger,survivor,goal,marker,job]),preserved);
    console.log("C1_S3_CACHE_ONLY_SOURCE_ERASURE_PASS");
  }finally{
    try{const cleanup=db.batch();for(const ref of all)cleanup.delete(ref);await cleanup.commit();}
    finally{await db.terminate();await deleteApp(app);}
  }
});

test("C1 S3 trusted retention queue composes bounded memory cleanup without false completion", {timeout:90000}, async()=>{
 const {createProvenanceRetention,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
 const {createProvenanceRetentionWorker}=require("./provenanceRetentionWorker.cjs");
 const {createProvenanceRetentionScheduler,SWEEP_PATH}=require("./provenanceRetentionScheduler.cjs");
 const {createSessionDeletionComposition,PATH,ORIGIN,APP_ID}=require("./provenanceRetentionDeletionHttp.cjs");
 const {DELETION_FLAG}=require("./provenanceRetention.cjs");
 const {QUOTA_ROOT}=require("./provenanceRetentionDeletionRuntime.cjs");
 const {Readable}=require("node:stream");
 const {FieldValue}=require("firebase-admin/firestore");
 const {projectTopicMemory}=await import("../../src/features/Memory/topicMemoryProjection.js");
 const app=initializeApp({projectId:"demo-reflect-r139"},"composed-memory-"+randomUUID());
 const db=getFirestore(app),uid="composed-"+randomUUID(),sid="deleted",blockedSid="oversized";
 const root="artifacts/reflect-8fdc8/users/"+uid,own=p=>db.doc(root+"/"+p);
 const opts={db,projectId:"reflect-ai-staging",deleteField:()=>FieldValue.delete()};
 const retention=createProvenanceRetention({...opts,demoMemoryCleanup:true});
 const make=()=>createProvenanceRetentionWorker({...opts,demoMemoryCleanup:true});
 const jobFor=id=>db.doc(JOB_ROOT+"/"+jobId(uid,id));
 const guardFor=id=>db.doc("_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+id);
 const source=own("sessions/"+sid),job=jobFor(sid),guard=guardFor(sid);
 const blockedSource=own("sessions/"+blockedSid),blockedJob=jobFor(blockedSid),blockedGuard=guardFor(blockedSid);
 const turn=guard.collection("turns").doc("t1"),acceptance=guard.collection("acceptances").doc("a1");
 const diary=own("diaryNotes/d1"),goal=own("goals/g1"),unknown=own("memoryEvents/e1/nested/x1");
 const cleanSid="clean",cleanSource=own("sessions/"+cleanSid),cleanJob=jobFor(cleanSid),cleanGuard=guardFor(cleanSid);
 const foreignNested=db.doc("artifacts/reflect-8fdc8/users/foreign-"+uid+"/memoryEvents/absent/nested/x1");
 const sourceCleanup=own("memoryControl/sourceCleanup");
 const privateOwnerErasure=db.doc("_reflectAiPrivate/reflect-8fdc8/memoryErasureFences/"+uid);
 const fixtures=[source,job,guard,blockedSource,blockedJob,blockedGuard,turn,acceptance,diary,goal,unknown,cleanSource,cleanJob,cleanGuard,foreignNested,sourceCleanup,privateOwnerErasure];
 const seed=db.batch();
 const event=(eventId,topicId,sessionId,sequence=1)=>({schemaVersion:1,eventId,ownerId:uid,topicId,sessionId,sequence,
  kind:"owner.topic.return",origin:"owner",verification:"owner-observed",text:"synthetic-"+eventId,
  source:{collection:"sessions",documentId:sessionId,recordId:"v-"+eventId},topicScope:"explicit",payload:{note:"synthetic-"+eventId}});
 const cache=(topicId,e)=>({checkpointVersion:1,ownerId:uid,topicId,asOfSequence:1,asOfEventId:e.eventId,
  clientComputed:true,providerUseAllowed:false,projection:projectTopicMemory({ownerId:uid,topicId,events:[e]})});
 const direct=[];
 for(const [topicId,eventId] of [["a","e1"],["b","e2"]]){
   const e=event(eventId,topicId,sid),refs=[own("memoryEvents/"+eventId),own("memoryTopics/"+topicId),own("memoryProjections/"+topicId)];
   fixtures.push(...refs);direct.push(...refs);
   seed.set(refs[0],e);seed.set(refs[1],{ownerId:uid,topicId,scopeMode:"explicit",lastSequence:1,lastEventId:eventId});seed.set(refs[2],cache(topicId,e));
 }
 const residual=own("memoryProjections/cache-only");fixtures.push(residual);seed.set(residual,cache("cache-only",event("old","cache-only",sid)));
 const overflow=Array.from({length:251},(_,i)=>own("memoryEvents/oversized-"+String(i).padStart(3,"0")));
 fixtures.push(...overflow);
 // Keep fixtures isolated; starting immediately before target is a valid
 // existing queue cursor, not a client-chosen cleanup target.
 const before=id=>(BigInt("0x"+jobId(uid,id))-1n).toString(16).padStart(64,"0");
 try{
   seed.set(source,{chatHistory:[]});seed.set(blockedSource,{chatHistory:[]});seed.set(cleanSource,{chatHistory:[]});seed.set(foreignNested,{synthetic:true});
   seed.set(turn,{billedPossible:true,provenance:{synthetic:true}});seed.set(acceptance,{synthetic:true});
   for(const ref of [diary,goal,unknown])seed.set(ref,{synthetic:true});
   await seed.commit();
   assert.deepEqual(await retention.revokeAndDeleteSession({sessionId:sid,confirmed:true},{uid}),{revoked:true,retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
   assert.equal((await source.get()).exists,false);
   assert.deepEqual((await job.get()).data(),{schemaVersion:1,uid,sessionId:sid,status:"pending",memoryCleanupRequired:true});
   await createProvenanceRetentionWorker(opts).runBatch({after:before(sid)});
   assert.equal((await job.get()).data().status,"pending");
   assert.equal((await direct[0].get()).exists,true);
   // Model a pre-marker flagged job. Invalid present state must never be
   // overwritten, and the job must not be claimed or its data scrubbed.
   const expectedPublic={schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"};
   const corruptPublic={...expectedPublic,ownerId:"foreign-"+uid};
   // A surviving private legacy whole-owner marker independently fences
   // the source-only claim, even with no public owner-wide erasure marker.
   await privateOwnerErasure.set({schemaVersion:1,ownerId:uid});
   const ownerBlocked=await make().runBatch({after:before(sid),diagnostics:true});
   assert.ok(ownerBlocked.health.invalidOrStorageFailure>=1);
   assert.deepEqual((await job.get()).data(),{schemaVersion:1,uid,sessionId:sid,status:"pending",memoryCleanupRequired:true});
   assert.deepEqual((await turn.get()).data(),{billedPossible:true,provenance:{synthetic:true}});
   assert.equal((await acceptance.get()).exists,true);
   assert.ok((await db.getAll(...direct)).every(s=>s.exists));
   await privateOwnerErasure.delete(); // synthetic fixture reset only
   await sourceCleanup.set(corruptPublic);
   const invalidClaim=await make().runBatch({after:before(sid),diagnostics:true});
   assert.ok(invalidClaim.health.invalidOrStorageFailure>=1);
   assert.deepEqual((await sourceCleanup.get()).data(),corruptPublic);
   assert.deepEqual((await job.get()).data(),{schemaVersion:1,uid,sessionId:sid,status:"pending",memoryCleanupRequired:true});
   assert.ok((await db.getAll(...direct)).every(s=>s.exists));
   assert.deepEqual((await turn.get()).data(),{billedPossible:true,provenance:{synthetic:true}});
   // Synthetic reset only: simulate an old job with a missing fence.
   await sourceCleanup.delete();
   await source.set({chatHistory:[]});
   const liveClaim=await make().runBatch({after:before(sid),diagnostics:true});
   assert.ok(liveClaim.health.invalidOrStorageFailure>=1);
   assert.equal((await sourceCleanup.get()).exists,false);
   assert.ok((await db.getAll(...direct)).every(s=>s.exists));
   await source.delete();
   await make().runBatch({after:before(sid)});
   assert.deepEqual((await sourceCleanup.get()).data(),expectedPublic);
   const first=(await job.get()).data();
   assert.equal(first.status,"pending");
   assert.deepEqual(first.memoryCleanup,{scope:"known-direct-v1",status:"topic-processed"});
   assert.equal(first.attempt,null);
   assert.equal((await direct[0].get()).exists,false);
   assert.equal((await direct[3].get()).exists,true);
   assert.deepEqual((await turn.get()).data(),{billedPossible:true});
   assert.equal((await acceptance.get()).exists,false);
   // Fresh instance resumes without a volatile topic cursor.
   await make().runBatch({after:before(sid)});
   assert.equal((await job.get()).data().status,"pending");
   assert.ok((await db.getAll(...direct)).every(x=>!x.exists));
   assert.equal((await residual.get()).exists,true);
   await make().runBatch({after:before(sid)});
   const final=(await job.get()).data();
   assert.equal(final.status,"attention");
   assert.deepEqual(final.memoryCleanup,{scope:"known-direct-v1",status:"known-direct-pass-observed",reason:"unknown-descendants-blocked"});
   assert.equal(final.attempt,null);
   assert.equal((await residual.get()).exists,false);
   for(const ref of [diary,goal,unknown])assert.deepEqual((await ref.get()).data(),{synthetic:true});
   await retention.revokeAndDeleteSession({sessionId:sid,confirmed:true},{uid});
   assert.deepEqual((await job.get()).data(),final);
   // Missing parent still exposes an unknown subtree; remove only the
   // synthetic fixture to exercise the independent negative observation.
   assert.equal((await own("memoryEvents/e1").get()).exists,false);
   assert.equal((await foreignNested.get()).exists,true);
   const retry={uid,sessionId:sid,confirmed:true,expectedRevision:0,expectedReason:"unknown-descendants-blocked"};
   await assert.rejects(createProvenanceRetentionWorker(opts).retryMemoryAttention(retry),/unsafe-memory-attention-retry/);
   await assert.rejects(make().retryMemoryAttention({...retry,confirmed:false}),/invalid-memory-attention-retry/);
   assert.deepEqual(await make().retryMemoryAttention({...retry,expectedReason:"bounded-scope-exceeded"}),{status:"conflict"});
   await source.set({chatHistory:[]});
   await assert.rejects(make().retryMemoryAttention(retry),/deleted-source-fence-required/);
   await source.delete();
   const ownerFence=own("memoryControl/erasure");fixtures.push(ownerFence);
   await ownerFence.set({schemaVersion:1,ownerId:uid,state:"erasure-fenced",createdAtMs:1});
   await assert.rejects(make().retryMemoryAttention(retry),/owner-memory-erasure-fenced/);
   await ownerFence.delete();
   const markerBefore=(await guard.get()).data(),receiptBefore=(await turn.get()).data();
   assert.deepEqual((await job.get()).data(),final);
   // Only fixture setup removes the known synthetic orphan. Maintenance
   // itself must not delete it or mark it complete.
   await unknown.delete();
   await sourceCleanup.set(corruptPublic);
   await assert.rejects(make().retryMemoryAttention(retry),/memory-source-cleanup-fence-required/);
   assert.deepEqual((await job.get()).data(),final);
   assert.deepEqual((await sourceCleanup.get()).data(),corruptPublic);
   // Synthetic reset only: the successful retry must establish the fence
   // atomically with requeue; the losing compare-and-set cannot alter it.
   await sourceCleanup.delete();
   const retries=await Promise.all([make().retryMemoryAttention(retry),make().retryMemoryAttention(retry)]);
   assert.equal(retries.filter(x=>x.status==="requeued"&&x.revision===1).length,1);
   assert.equal(retries.filter(x=>x.status==="conflict").length,1);
   const requeued=(await job.get()).data();
   assert.equal(requeued.status,"pending");assert.equal(requeued.manualRetryRevision,1);
   assert.deepEqual((await sourceCleanup.get()).data(),expectedPublic);
   assert.deepEqual(requeued.memoryCleanup,{scope:"known-direct-v1",status:"retry-requested"});
   assert.deepEqual((await guard.get()).data(),markerBefore);
   assert.deepEqual((await turn.get()).data(),receiptBefore);
   await make().runBatch({after:before(sid)});
   const observedRetry=(await job.get()).data();
   assert.equal(observedRetry.status,"attention");
   assert.equal(observedRetry.manualRetryRevision,1);
   assert.deepEqual(observedRetry.memoryCleanup,{scope:"known-direct-v1",status:"known-direct-pass-observed",reason:"residual-scope-unverified"});
   assert.deepEqual(await make().retryMemoryAttention(retry),{status:"conflict"});
   assert.deepEqual((await turn.get()).data(),receiptBefore);
   assert.deepEqual((await foreignNested.get()).data(),{synthetic:true});
   assert.deepEqual((await sourceCleanup.get()).data(),{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
   console.log("C1_S3_MEMORY_ATTENTION_RETRY_PASS");
   console.log("C1_S3_FLAGGED_QUEUE_SOURCE_CLEANUP_FENCE_PASS");
   // Exercise the actual existing HTTP composition and scheduler instead of
   // manually calling the retention service/worker for this clean-source case.
   // No live credentials, routes, or provider; auth adapters are synthetic.
   const flag=db.doc(DELETION_FLAG),sweep=db.doc(SWEEP_PATH),quota=db.doc(QUOTA_ROOT+"/"+uid);
   fixtures.push(quota);
   const [priorFlag,priorSweep]=await db.getAll(flag,sweep);
   try{
     const trust={verifyAuth:async()=>({uid}),verifyAppCheck:async()=>({appId:APP_ID,alreadyConsumed:false}),authorizeAccount:async()=>true};
     const composition={...opts,...trust,locallyEnabled:true,demoMemoryCleanup:true};
     assert.throws(()=>createSessionDeletionComposition({...composition,db:{projectId:"reflect-ai-staging",doc:db.doc.bind(db),collection:db.collection.bind(db),runTransaction:db.runTransaction.bind(db)}}),/unsafe-memory-erasure/);
     assert.throws(()=>createProvenanceRetentionScheduler({...opts,demoMemoryCleanup:true,worker:{runBatch(){}}}),/unsafe-scheduler-environment/);
     const listener=createSessionDeletionComposition(composition);
     const request=Readable.from([Buffer.from(JSON.stringify({sessionId:cleanSid,confirmed:true}))]);
     Object.assign(request,{url:PATH,method:"POST",headers:{origin:ORIGIN,"content-type":"application/json",authorization:"Bearer "+"a".repeat(32),"x-firebase-appcheck":"b".repeat(32)}});
     let status,body;
     await flag.set({enabled:true});
     await listener(request,{writeHead(code){status=code;},end(value){body=JSON.parse(value);}});
     assert.equal(status,200);assert.deepEqual(body,{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
     assert.equal((await cleanSource.get()).exists,false);
     assert.equal((await cleanGuard.get()).data().provenanceRevoked,true);
     assert.deepEqual((await cleanJob.get()).data(),{schemaVersion:1,uid,sessionId:cleanSid,status:"pending",memoryCleanupRequired:true});
     // The shared sweep is synthetic and files run serially in this workflow.
     // Seed only its cursor for this fixture, restore it afterwards.
     assert.ok(!priorSweep.exists||priorSweep.data().leaseOwner===null);
     await sweep.set({schemaVersion:1,cursor:before(cleanSid),fence:priorSweep.exists?priorSweep.data().fence:0,leaseOwner:null,leaseUntilMs:0});
     const old=await createProvenanceRetentionScheduler(opts).runOnce();
     assert.equal(old.status,"processed");assert.ok(old.health.stale>=1);
     assert.equal((await cleanJob.get()).data().status,"pending");
     await sweep.update({cursor:before(cleanSid)});
     const result=await createProvenanceRetentionScheduler({...opts,demoMemoryCleanup:true}).runOnce();
     assert.equal(result.status,"processed");assert.ok(result.health.attention>=1);
     assert.equal((await sweep.get()).data().leaseOwner,null);
     assert.equal((await cleanJob.get()).data().attempt,null);
     console.log("C1_S3_HTTP_SCHEDULER_MEMORY_SCOPE_PASS");
   }finally{
     if(priorFlag.exists)await flag.set(priorFlag.data());else await flag.delete();
     if(priorSweep.exists)await sweep.set(priorSweep.data());else await sweep.delete();
   }
   assert.equal((await cleanJob.get()).data().status,"attention");
   assert.deepEqual((await cleanJob.get()).data().memoryCleanup,{scope:"known-direct-v1",status:"known-direct-pass-observed",reason:"residual-scope-unverified"});
   assert.deepEqual((await foreignNested.get()).data(),{synthetic:true});
   // Read-only bounded observation must not imply exhaustion at its cap.
   const parents=Array.from({length:20},(_,i)=>own("memoryTopics/diagnostic-"+i));
   fixtures.push(...parents);
   const sample=db.batch();parents.forEach(ref=>sample.set(ref,{synthetic:true}));await sample.commit();
   const inspector=createMemoryErasureWorker({db,locallyEnabled:true});
   const observed=await inspector.inspectDeletedSessionMemoryDescendants({ownerId:uid,sessionId:cleanSid,scope:"deleted-session-derived-memory",confirmed:true});
   assert.deepEqual(observed,{status:"inspection-limit",requests:20});
   assert.ok((await db.getAll(...parents)).every(s=>s.exists));
   console.log("C1_S3_MEMORY_DESCENDANT_ATTENTION_PASS");
   // Overflow is durable attention, never a truncated success.
   const bulk=db.batch();overflow.forEach((ref,i)=>bulk.set(ref,event(ref.id,"oversized",blockedSid,i+1)));await bulk.commit();
   await retention.revokeAndDeleteSession({sessionId:blockedSid,confirmed:true},{uid});
   await make().runBatch({after:before(blockedSid)});
   const blocked=(await blockedJob.get()).data();
   assert.equal(blocked.status,"attention");
   assert.deepEqual(blocked.memoryCleanup,{scope:"known-direct-v1",status:"blocked",reason:"bounded-scope-exceeded"});
   assert.ok((await db.getAll(...overflow)).every(x=>x.exists));
   assert.equal((await sourceCleanup.get()).data().state,"source-cleanup-unverified");
   console.log("C1_S3_RETENTION_MEMORY_COMPOSITION_PASS");
 }finally{
   try{const cleanup=db.batch();for(const ref of fixtures)cleanup.delete(ref);await cleanup.commit();}
   finally{await db.terminate();await deleteApp(app);}
 }
});
