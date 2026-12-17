"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");

const {
 createOwnerTreePageAdapter,
 LIMIT,
 MAX_RELATIVE_SEGMENTS
}=require("./ownerTreePageAdapter.cjs");

const env={
 GCLOUD_PROJECT:"demo-reflect-r139",
 FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",
 REFLECT_R139_EMULATOR:"1"
};

const resource=
 "projects/demo-reflect-r139/"+
 "databases/(default)/documents/";

const owner=resource+
 "artifacts/reflect-8fdc8/users/alice/";

const scope={
 uid:"alice",
 root:"owner",
 relativePath:["sessions"]
};

const response=body=>({
 ok:true,
 json:async()=>body
});

function make(transport,extra={}){
 return createOwnerTreePageAdapter({
  locallyEnabled:true,
  env:{...env,...extra},
  transport
 });
}

test("AD5.13a default off and strict demo binding",()=>{
 assert.equal(createOwnerTreePageAdapter(),null);

 for(const extra of [
  {GCLOUD_PROJECT:"reflect-ai-staging"},
  {FIRESTORE_EMULATOR_HOST:"example.invalid"},
  {REFLECT_R139_EMULATOR:"0"},
  {GOOGLE_APPLICATION_CREDENTIALS:"synthetic"}
 ]){
  assert.throws(
   ()=>make(async()=>{},extra),
   /unsafe-owner-tree-adapter/
  );
 }

 assert.equal(LIMIT,25);
});

test("AD5.13a all three exact roots use bounded collection ID pages",async()=>{
 const cases=[
  ["owner","artifacts/reflect-8fdc8/users/alice"],
  ["attempts","_reflectAiPrivate/reflect-8fdc8/attemptOwners/alice"],
  ["grants","_reflectAiPrivate/reflect-8fdc8/contextGrants/alice"]
 ];

 for(const [root,path] of cases){
  let calls=0;

  const api=make(async(raw,options)=>{
   const url=new URL(raw);

   assert.equal(url.origin,"http://127.0.0.1:19381");
   assert.equal(url.pathname,"/v1/"+resource+path+
    ":listCollectionIds");

   assert.equal(options.method,"POST");
   assert.equal(options.redirect,"error");

   calls++;

   assert.deepEqual(JSON.parse(options.body),
    calls===1
     ?{pageSize:25}
     :{pageSize:25,pageToken:"opaque+/="}
   );

   return response(
    calls===1
     ?{collectionIds:["sessions"],nextPageToken:"opaque+/="}
     :{collectionIds:["historicalCollection"]}
   );
  });

  assert.deepEqual(
   await api.readCollections({uid:"alice",root}),
   {collectionIds:["sessions"],nextPageToken:"opaque+/="}
  );

  assert.deepEqual(
   await api.readCollections({
    uid:"alice",root,pageToken:"opaque+/="
   }),
   {collectionIds:["historicalCollection"],nextPageToken:null}
  );

  assert.equal(calls,2);
 }
});

test("AD5.13a document pages include missing parents and preserve opaque token",async()=>{
 let calls=0;

 const api=make(async(raw,options)=>{
  const url=new URL(raw);

  assert.equal(url.origin,"http://127.0.0.1:19381");
  assert.ok(url.pathname.endsWith("/alice/sessions"));
  assert.equal(url.searchParams.get("showMissing"),"true");
  assert.equal(url.searchParams.get("mask.fieldPaths"),"__name__");
  assert.equal(url.searchParams.get("pageSize"),"25");
  assert.equal(options.method,"GET");

  calls++;

  assert.equal(
   url.searchParams.get("pageToken"),
   calls===1?null:"token+/="
  );

  return response(
   calls===1
    ?{
     documents:[{name:owner+"sessions/missing"}],
     nextPageToken:"token+/="
    }
    :{
     documents:[{
      name:owner+"sessions/live",
      fields:{privateFixture:"do-not-expose"}
     }]
    }
  );
 });

 assert.deepEqual(await api.readDocuments(scope),{
  documentIds:["missing"],
  nextPageToken:"token+/="
 });

 const result=await api.readDocuments({
  ...scope,pageToken:"token+/="
 });

 assert.deepEqual(result,{
  documentIds:["live"],
  nextPageToken:null
 });

 assert.ok(!JSON.stringify(result).includes("do-not-expose"));
 assert.ok(Object.isFrozen(result.documentIds));
 assert.equal(calls,2);
});

test("AD5.13a nested paths and unknown collection names remain owner scoped",async()=>{
 const api=make(async(raw,options)=>{
  const url=new URL(raw);

  assert.ok(url.pathname.endsWith(
   "/alice/sessions/missing:listCollectionIds"
  ));

  assert.equal(options.method,"POST");

  return response({
   collectionIds:["turns","historicalNested"]
  });
 });

 assert.deepEqual(await api.readCollections({
  uid:"alice",
  root:"owner",
  relativePath:["sessions","missing"]
 }),{
  collectionIds:["turns","historicalNested"],
  nextPageToken:null
 });
});

test("AD5.13a empty page with continuation is not exhaustion",async()=>{
 const api=make(async()=>response({
  nextPageToken:"next"
 }));

 assert.deepEqual(await api.readDocuments(scope),{
  documentIds:[],
  nextPageToken:"next"
 });

 assert.deepEqual(await api.readCollections({
  uid:"alice",root:"owner"
 }),{
  collectionIds:[],
  nextPageToken:"next"
 });
});

test("AD5.13a invalid input denied before transport",async()=>{
 let calls=0;
 const api=make(async()=>{calls++;});

 for(const patch of [
  {uid:"../alice"},
  {uid:"alice\n"},
  {root:"globalDays"},
  {root:"__proto__"},
  {relativePath:["sessions","s1"]},
  {relativePath:["sessions/foreign"]},
  {relativePath:["%2Fbob"]},
  {relativePath:[".."]},
  {relativePath:["x\n"]},
  {relativePath:[,"x","y"]},
  {relativePath:Array(17).fill("x")},
  {pageToken:""},
  {pageToken:"я".repeat(2049)}
 ]){
  await assert.rejects(
   api.readDocuments({...scope,...patch}),
   /invalid-owner-tree-scope/
  );
 }

 await assert.rejects(
  api.readCollections(scope),
  /invalid-owner-tree-scope/
 );

 assert.equal(calls,0);
});

test("AD5.13a foreign nested duplicate oversized and malformed pages denied",async()=>{
 const invalid=[
  {documents:[{name:owner.replace("/alice/","/bob/")+"sessions/s1"}]},
  {documents:[{name:owner+"sessions/s1/turns/t1"}]},
  {documents:[{name:owner+"sessions/s1"},{name:owner+"sessions/s1"}]},
  {documents:[{name:owner+"sessions/unsupported.id"}]},
  {documents:Array.from({length:26},(_,i)=>({
   name:owner+"sessions/s"+i
  }))},
  {nextPageToken:"same"},
  {nextPageToken:"я".repeat(2049)},
  {error:{message:"private"}},
  null
 ];

 for(const body of invalid){
  await assert.rejects(
   make(async()=>response(body))
    .readDocuments({...scope,pageToken:"same"}),
   {message:"owner-tree-page-unavailable"}
  );
 }

 for(const ids of [
  ["a","a"],
  ["a/b"],
  ["a\n"],
  Array.from({length:26},(_,i)=>"c"+i),
  null
 ]){
  await assert.rejects(
   make(async()=>response({collectionIds:ids}))
    .readCollections({uid:"alice",root:"owner"}),
   {message:"owner-tree-page-unavailable"}
  );
 }
});

test("AD5.13a depth limit is not silently reported as exhaustion",async()=>{
 const input={
  uid:"alice",
  root:"owner",
  relativePath:Array(MAX_RELATIVE_SEGMENTS).fill("x")
 };

 for(const body of [
  {collectionIds:["deeper"]},
  {nextPageToken:"next"}
 ]){
  await assert.rejects(
   make(async()=>response(body)).readCollections(input),
   /owner-tree-page-unavailable/
  );
 }

 assert.deepEqual(
  await make(async()=>response({})).readCollections(input),
  {collectionIds:[],nextPageToken:null}
 );
});

test("AD5.13a transport failures redacted and demo binding rechecked",async()=>{
 await assert.rejects(
  make(async()=>{throw Error("private-transport-error");})
   .readDocuments(scope),
  {message:"owner-tree-page-unavailable"}
 );

 await assert.rejects(
  make(async()=>({ok:false})).readDocuments(scope),
  {message:"owner-tree-page-unavailable"}
 );

 const mutableEnv={...env};
 let calls=0;

 const api=createOwnerTreePageAdapter({
  locallyEnabled:true,
  env:mutableEnv,
  transport:async()=>{calls++;}
 });

 mutableEnv.GCLOUD_PROJECT="reflect-ai-staging";

 await assert.rejects(
  api.readDocuments(scope),
  /unsafe-owner-tree-adapter/
 );

 assert.equal(calls,0);
});
