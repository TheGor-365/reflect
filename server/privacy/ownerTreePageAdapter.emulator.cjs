"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const {randomUUID}=require("node:crypto");

const PROJECT="demo-reflect-r139";

if(
 process.env.GCLOUD_PROJECT!==PROJECT||
 process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
 process.env.REFLECT_R139_EMULATOR!=="1"||
 process.env.GOOGLE_APPLICATION_CREDENTIALS
)throw Error("unsafe emulator environment");

const {
 initializeApp,deleteApp
}=require("firebase-admin/app");

const {
 getFirestore
}=require("firebase-admin/firestore");

const {
 createOwnerTreePageAdapter,
 LIMIT
}=require("./ownerTreePageAdapter.cjs");

test(
 "AD5.13b real SDK paginates three owner roots and nested missing parents read-only",
 {timeout:180000},
 async()=>{

 const app=initializeApp(
  {projectId:PROJECT},
  "ad513b-"+randomUUID()
 );

 const db=getFirestore(app);

 assert.equal(db.projectId,PROJECT);

 const uid="ad513b-"+randomUUID();
 const other="foreign-"+randomUUID();

 const publicRoot=db.doc(
  "artifacts/reflect-8fdc8/users/"+uid
 );

 const attemptRoot=db.doc(
  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid
 );

 const grantRoot=db.doc(
  "_reflectAiPrivate/reflect-8fdc8/contextGrants/"+uid
 );

 const knownCollections=[
  "sessions",
  "goals",
  "diaryNotes",
  "moods",
  "profiles",
  "aiSettings",
  "memoryTopics",
  "memoryEvents",
  "memoryProjections",
  "memoryControl"
 ];

 const historical=Array.from(
  {length:17},
  (_,i)=>"historical-"+String(i).padStart(2,"0")
 );

 const expectedCollections=[
  ...knownCollections,...historical
 ].sort();

 const ids=Array.from(
  {length:27},
  (_,i)=>"session-"+String(i).padStart(2,"0")
 );

 const missingSessions=ids.map(id=>
  publicRoot.collection("sessions").doc(id)
 );

 const turns=missingSessions.map(ref=>
  ref.collection("turns").doc("t1")
 );

 const knownDocs=knownCollections
  .filter(id=>id!=="sessions")
  .map(id=>publicRoot.collection(id).doc("fixture"));

 const historicalDocs=historical.map(id=>
  publicRoot.collection(id).doc("fixture")
 );

 const missingNested=missingSessions[0]
  .collection("historicalNested").doc("missing");

 const deepLeaf=missingNested
  .collection("archive").doc("leaf");

 const privateSession=attemptRoot
  .collection("sessions").doc("private-session");

 const privateTurn=privateSession
  .collection("turns").doc("turn-1");

 const privateAcceptance=privateSession
  .collection("acceptances").doc("acceptance-1");

 const grant=grantRoot
  .collection("grants").doc("grant-1");

 const grantMissing=grant
  .collection("historical").doc("missing");

 const grantLeaf=grantMissing
  .collection("archive").doc("leaf");

 const foreign=db.doc(
  "artifacts/reflect-8fdc8/users/"+other+
  "/foreignOnly/foreign-document"
 );

 const privateForeign=db.doc(
  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
  other+"/foreignOnly/foreign-document"
 );

 const shared=db.doc(
  "_reflectAiPrivate/reflect-8fdc8/globalDays/"+
  "synthetic-"+randomUUID()
 );

 const fixture={
  synthetic:true,
  privatePayload:"must-not-be-returned"
 };

 const liveRefs=[
  ...turns,
  ...knownDocs,
  ...historicalDocs,
  deepLeaf,
  privateTurn,
  privateAcceptance,
  grant,
  grantLeaf,
  foreign,
  privateForeign,
  shared
 ];

 const absentRefs=[
  publicRoot,
  attemptRoot,
  grantRoot,
  ...missingSessions,
  missingNested,
  privateSession,
  grantMissing
 ];

 let seeded=false;
 let requests=0;

 const realFetch=globalThis.fetch.bind(globalThis);

 const adapter=createOwnerTreePageAdapter({
  locallyEnabled:true,
  transport:async(raw,options)=>{

   const url=new URL(raw);

   assert.equal(
    url.origin,
    "http://127.0.0.1:19381"
   );

   assert.ok(url.pathname.includes(
    "/"+uid+"/"
   )||url.pathname.includes(
    "/"+uid+":listCollectionIds"
   ));

   assert.ok(!url.pathname.includes(other));

   assert.equal(options.redirect,"error");

   if(options.method==="POST"){
    assert.ok(url.pathname.endsWith(
     ":listCollectionIds"
    ));

    assert.equal(
     JSON.parse(options.body).pageSize,
     LIMIT
    );
   }else{
    assert.equal(options.method,"GET");

    assert.equal(
     url.searchParams.get("pageSize"),
     String(LIMIT)
    );

    assert.equal(
     url.searchParams.get("showMissing"),
     "true"
    );

    assert.equal(
     url.searchParams.get("mask.fieldPaths"),
     "__name__"
    );
   }

   requests++;

   return realFetch(raw,options);
  }
 });

 async function collect(
  method,key,root,relativePath=[]
 ){
  const seen=new Set();
  const tokens=new Set();

  let pageToken=null;
  let pages=0;

  do{
   assert.ok(pages<10,"fixture page limit");

   const page=await adapter[method]({
    uid,root,relativePath,pageToken
   });

   assert.ok(page[key].length<=LIMIT);

   assert.ok(!JSON.stringify(page).includes(
    "must-not-be-returned"
   ));

   for(const id of page[key]){
    assert.equal(seen.has(id),false);
    seen.add(id);
   }

   pages++;
   pageToken=page.nextPageToken;

   if(pageToken!==null){
    assert.equal(typeof pageToken,"string");
    assert.equal(tokens.has(pageToken),false);
    tokens.add(pageToken);
   }

  }while(pageToken!==null);

  return {
   ids:[...seen].sort(),
   pages
  };
 }

 const collections=(root,path=[])=>
  collect(
   "readCollections","collectionIds",
   root,path
  );

 const documents=(root,path)=>
  collect(
   "readDocuments","documentIds",
   root,path
  );

 try{
  // Explicitly synthetic data only.
  for(const ref of [...liveRefs,...absentRefs])
   assert.equal((await ref.get()).exists,false);

  const seed=db.batch();

  for(const ref of liveRefs)
   seed.create(ref,fixture);

  await seed.commit();

  seeded=true;

  const before=await db.getAll(...liveRefs);

  for(const snap of before){
   assert.equal(snap.exists,true);
   assert.deepEqual(snap.data(),fixture);
  }

  // Owner root itself is missing, descendants exist.
  assert.equal((await publicRoot.get()).exists,false);

  const top=await collections("owner");

  assert.deepEqual(top.ids,expectedCollections);
  assert.ok(top.pages>=2);

  console.log("AD5_13B_REAL_COLLECTION_IDS_27_OF_27_PASS");
  console.log("COLLECTION_PAGES="+top.pages);

  const sessions=await documents(
   "owner",["sessions"]
  );

  assert.deepEqual(sessions.ids,ids);
  assert.ok(sessions.pages>=2);

  for(const ref of missingSessions)
   assert.equal((await ref.get()).exists,false);

  console.log("AD5_13B_REAL_MISSING_SESSIONS_27_OF_27_PASS");
  console.log("DOCUMENT_PAGES="+sessions.pages);

  const nested=await collections(
   "owner",["sessions",ids[0]]
  );

  assert.deepEqual(nested.ids,[
   "historicalNested","turns"
  ]);

  assert.deepEqual(
   (await documents(
    "owner",
    ["sessions",ids[0],"historicalNested"]
   )).ids,
   ["missing"]
  );

  assert.equal(
   (await missingNested.get()).exists,false
  );

  const deepPath=[
   "sessions",ids[0],
   "historicalNested","missing"
  ];

  assert.deepEqual(
   (await collections("owner",deepPath)).ids,
   ["archive"]
  );

  assert.deepEqual(
   (await documents(
    "owner",[...deepPath,"archive"]
   )).ids,
   ["leaf"]
  );

  assert.deepEqual(
   (await collections(
    "owner",[...deepPath,"archive","leaf"]
   )).ids,
   []
  );

  console.log("AD5_13B_REAL_DEEP_ORPHAN_DISCOVERY_PASS");

  // Known and historical top-level collections.
  for(const id of expectedCollections){
   if(id==="sessions")continue;

   assert.deepEqual(
    (await documents("owner",[id])).ids,
    ["fixture"]
   );
  }

  console.log("AD5_13B_REAL_PUBLIC_ROOT_PASS");

  assert.deepEqual(
   (await collections("attempts")).ids,
   ["sessions"]
  );

  assert.deepEqual(
   (await documents(
    "attempts",["sessions"]
   )).ids,
   ["private-session"]
  );

  assert.equal(
   (await privateSession.get()).exists,false
  );

  const privatePath=[
   "sessions","private-session"
  ];

  assert.deepEqual(
   (await collections("attempts",privatePath)).ids,
   ["acceptances","turns"]
  );

  assert.deepEqual(
   (await documents(
    "attempts",[...privatePath,"turns"]
   )).ids,
   ["turn-1"]
  );

  assert.deepEqual(
   (await documents(
    "attempts",[...privatePath,"acceptances"]
   )).ids,
   ["acceptance-1"]
  );

  console.log("AD5_13B_REAL_PRIVATE_ATTEMPT_ROOT_PASS");

  assert.deepEqual(
   (await collections("grants")).ids,
   ["grants"]
  );

  assert.deepEqual(
   (await documents("grants",["grants"])).ids,
   ["grant-1"]
  );

  const grantPath=["grants","grant-1"];

  assert.deepEqual(
   (await collections("grants",grantPath)).ids,
   ["historical"]
  );

  assert.deepEqual(
   (await documents(
    "grants",[...grantPath,"historical"]
   )).ids,
   ["missing"]
  );

  const grantDeep=[
   ...grantPath,"historical","missing"
  ];

  assert.deepEqual(
   (await collections("grants",grantDeep)).ids,
   ["archive"]
  );

  assert.deepEqual(
   (await documents(
    "grants",[...grantDeep,"archive"]
   )).ids,
   ["leaf"]
  );

  console.log("AD5_13B_REAL_CONTEXT_GRANTS_ROOT_PASS");

  // Refuse attempts to escape the owner roots.
  const requestCount=requests;

  for(const scope of [
   {uid,root:"globalDays"},
   {uid,root:"owner",relativePath:["..","foreign"]},
   {uid:uid+"/../"+other,root:"owner"}
  ]){
   await assert.rejects(
    adapter.readCollections(scope),
    /invalid-owner-tree-scope/
   );
  }

  assert.equal(requests,requestCount);

  assert.ok(!top.ids.includes("foreignOnly"));

  console.log("AD5_13B_SCOPE_ISOLATION_PASS");

  // Read-only traversal must preserve content and write times.
  const after=await db.getAll(...liveRefs);

  assert.equal(after.length,before.length);

  for(let i=0;i<before.length;i++){
   assert.equal(after[i].exists,true);

   assert.deepEqual(
    after[i].data(),
    before[i].data()
   );

   assert.ok(
    after[i].updateTime.isEqual(before[i].updateTime)
   );
  }

  for(const ref of absentRefs)
   assert.equal((await ref.get()).exists,false);

  console.log("AD5_13B_READ_ONLY_PRESERVATION_PASS");
  console.log("AD5_13B_FIXTURE_DOCUMENTS="+liveRefs.length);
  console.log("AD5_13B_BOUNDED_REQUESTS="+requests);

 }finally{
  try{
   if(seeded){
    const cleanup=db.batch();

    for(const ref of liveRefs)
     cleanup.delete(ref);

    await cleanup.commit();
   }
  }finally{
   await db.terminate();
   await deleteApp(app);
  }
 }
});
