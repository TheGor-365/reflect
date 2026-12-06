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
