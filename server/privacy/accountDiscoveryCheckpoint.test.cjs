"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createAccountCleanupLease,ROOT,FLAG}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const {createAccountDiscoveryCheckpoint,ROOT:PROGRESS}=require("./accountDiscoveryCheckpoint.cjs");
const projectId="reflect-ai-staging",uid="fixture-owner";
const marker=MARKERS+"/"+uid,job=JOBS+"/"+uid,lease=ROOT+"/"+uid;
function fixture(){
 let now=10000,tail=Promise.resolve(),abort=false;
 const state=new Map([[FLAG,{enabled:true}],[marker,{schemaVersion:1,uid,revokedAtMs:1000}],[job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000}]]);
 const db={projectId,doc:path=>({path}),runTransaction(fn){
  const task=tail.then(async()=>{const pending=new Map();let wrote=false;
   const result=await fn({get:async ref=>{assert.equal(wrote,false);return {exists:state.has(ref.path),data:()=>state.get(ref.path)};},set(ref,value){wrote=true;pending.set(ref.path,value);},create(ref,value){assert.equal(state.has(ref.path),false);wrote=true;pending.set(ref.path,value);}});
   if(abort&&[...pending.keys()].some(p=>(p.includes("/pages/")||p.includes("/targets/")||p.endsWith("/control/enqueue"))))throw Error("synthetic-rollback");
   for(const [path,value] of pending)state.set(path,value);return result;
  });tail=task.catch(()=>{});return task;
 }};
 const opts={db,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const api=createAccountCleanupLease(opts);
 return {state,db,opts,api,abort:()=>{abort=true;},time:n=>{now=n;},check:ticket=>db.runTransaction(tx=>api.requireCurrent(tx,ticket))};
}

const page=(expectedRevision,pageToken,nextPageToken,targets=[])=>({expectedRevision,pageToken,nextPageToken,targets});
test("AD5.4a default off and resume across worker takeover",async()=>{
 assert.equal(createAccountDiscoveryCheckpoint(),null);
 const f=fixture(),a=createAccountDiscoveryCheckpoint(f.opts),first=await f.api.acquire(uid);
 assert.equal((await a.load(first)).revision,0);
 assert.equal(f.state.has(PROGRESS+"/"+uid),false);
 await a.advance(first,page(0,null,"opaque+/=", [{uid,sessionId:"s1"}]));
 f.time(11000);
 const second=await f.api.acquire(uid),b=createAccountDiscoveryCheckpoint(f.opts);
 await assert.rejects(a.load(first),/cleanup-lease-lost/);
 const saved=await b.load(second);assert.equal(saved.pageToken,"opaque+/=");assert.equal(saved.scanned,1);
 const done=await b.advance(second,page(1,saved.pageToken,null,[{uid,sessionId:"s2"}]));
 assert.equal(done.status,"exhausted");assert.equal(done.scanned,2);
});
test("AD5.4a short empty pages with tokens do not imply exhaustion",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 const result=await api.advance(ticket,page(0,null,"next"));
 assert.equal(result.status,"pending");assert.equal(result.scanned,0);
 assert.equal((await api.advance(ticket,page(1,"next",null))).status,"exhausted");
 await assert.rejects(api.advance(ticket,page(2,null,null)),/stale-discovery-page/);
});
test("AD5.4a concurrent duplicate advance commits only once",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 const input=page(0,null,"next",[{uid,sessionId:"s1"}]);
 const results=await Promise.allSettled([api.advance(ticket,input),api.advance(ticket,input)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.message,/stale-discovery-page/);
 assert.equal((await api.load(ticket)).scanned,1);
});
test("AD5.4a invalid scope and page reject without advancing",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 for(const input of [page(0,null,"next",[{uid:"foreign",sessionId:"s1"}]),page(0,null,"next",[{uid,sessionId:"a/b"}]),page(0,null,"next",[{uid,sessionId:"s1"},{uid,sessionId:"s1"}]),page(0,null,"x".repeat(4097)),page(1,"same","same")])
  await assert.rejects(api.advance(ticket,input),/invalid-discovery-page/);
 assert.equal(f.state.has(PROGRESS+"/"+uid),false);
});
test("AD5.4a malformed saved checkpoint and disabled cleanup fail closed",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 await api.advance(ticket,page(0,null,"next"));
 const key=PROGRESS+"/"+uid,original=f.state.get(key);
 f.state.set(key,{...original,uid:"foreign"});
 await assert.rejects(api.load(ticket),/invalid-discovery-checkpoint/);
 f.state.set(key,original);f.state.delete(FLAG);
 await assert.rejects(api.advance(ticket,page(1,"next",null)),/cleanup-unavailable/);
 assert.deepEqual(f.state.get(key),original);
});

test("AD5.4b durable page and cursor commit together, including empty page",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;
 await api.advance(ticket,page(0,null,"next",[{uid,sessionId:"s1"}]));
 assert.deepEqual(f.state.get(root+"/pages/00001"),{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,sessionIds:["s1"]});
 await api.advance(ticket,page(1,"next",null));
 assert.deepEqual(f.state.get(root+"/pages/00002").sessionIds,[]);
 assert.equal(f.state.get(root).revision,2);
});
test("AD5.4b rollback leaves both page and checkpoint absent",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 f.abort();await assert.rejects(api.advance(ticket,page(0,null,"next",[{uid,sessionId:"s1"}])),/synthetic-rollback/);
 assert.equal(f.state.has(PROGRESS+"/"+uid),false);
 assert.equal(f.state.has(PROGRESS+"/"+uid+"/pages/00001"),false);
});
test("AD5.4b conflicting page and legacy checkpoint fail closed",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid),root=PROGRESS+"/"+uid;
 f.state.set(root+"/pages/00001",{unexpected:true});
 await assert.rejects(api.advance(ticket,page(0,null,null)),/invalid-discovery-page-state/);
 assert.equal(f.state.has(root),false);
 f.state.set(root,{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,pageToken:"next",scanned:1,status:"pending"});
 await assert.rejects(api.load(ticket),/invalid-discovery-checkpoint/);
});

test("AD5.4c reads bounded immutable pages without advancing or deleting",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 await api.advance(ticket,page(0,null,"next",[{uid,sessionId:"s1"}]));
 await api.advance(ticket,page(1,"next",null));
 const before=structuredClone(f.state);
 const result=await api.readPage(ticket,1);
 assert.deepEqual(result,{revision:1,sessionIds:["s1"]});
 assert.ok(Object.isFrozen(result.sessionIds));
 assert.deepEqual(await api.readPage(ticket,2),{revision:2,sessionIds:[]});
 assert.deepEqual(f.state,before);
});
test("AD5.4c rejects unavailable revisions and invalid indices",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 await assert.rejects(api.readPage(ticket,1),/discovery-page-not-ready/);
 for(const revision of [0,-1,1.5,10001,"1","../1"])await assert.rejects(api.readPage(ticket,revision),/invalid-discovery-revision/);
});
test("AD5.4c missing or malformed durable page fails closed",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 await api.advance(ticket,page(0,null,null,[{uid,sessionId:"s1"}]));
 const key=PROGRESS+"/"+uid+"/pages/00001",original=f.state.get(key);
 for(const patch of [{uid:"foreign"},{revision:2},{sessionIds:["a/b"]},{sessionIds:["s1","s1"]},{sessionIds:["s1","s2"]},{extra:true}]){
  f.state.set(key,{...original,...patch});await assert.rejects(api.readPage(ticket,1),/invalid-discovery-page-state/);
 }
 f.state.delete(key);await assert.rejects(api.readPage(ticket,1),/invalid-discovery-page-state/);
});
test("AD5.4c read requires current lease even after discovery exhausted",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),first=await f.api.acquire(uid);
 await api.advance(first,page(0,null,null,[{uid,sessionId:"s1"}]));
 f.time(11000);const second=await f.api.acquire(uid);
 await assert.rejects(api.readPage(first,1),/cleanup-lease-lost/);
 assert.deepEqual(await api.readPage(second,1),{revision:1,sessionIds:["s1"]});
 f.state.delete(FLAG);await assert.rejects(api.readPage(second,1),/cleanup-unavailable/);
});

test("AD5.4c.2 sequential enqueue deduplicates across pages and resumes",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),first=await f.api.acquire(uid),root=PROGRESS+"/"+uid;
 assert.equal((await api.enqueueNext(first)).status,"waiting-page");
 await api.advance(first,page(0,null,"next",[{uid,sessionId:"s1"}]));
 assert.deepEqual(await api.enqueueNext(first),{status:"page-enqueued",revision:1,unique:1});
 await api.advance(first,page(1,"next",null,[{uid,sessionId:"s1"},{uid,sessionId:"s2"}]));
 f.time(11000);const second=await f.api.acquire(uid);
 await assert.rejects(api.enqueueNext(first),/cleanup-lease-lost/);
 assert.deepEqual(await api.enqueueNext(second),{status:"page-enqueued",revision:2,unique:2});
 assert.deepEqual(await api.enqueueNext(second),{status:"stream-enqueued",revision:2,unique:2});
 assert.deepEqual(f.state.get(root+"/targets/s1"),{schemaVersion:1,uid,stream:"legacy-sessions",sessionId:"s1"});
 assert.equal(f.state.get(root+"/control/enqueue").seen,3);
});
test("AD5.4c.2 rollback leaves target and frontier absent",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid),root=PROGRESS+"/"+uid;
 await api.advance(ticket,page(0,null,null,[{uid,sessionId:"s1"}]));
 f.abort();await assert.rejects(api.enqueueNext(ticket),/synthetic-rollback/);
 assert.equal(f.state.has(root+"/targets/s1"),false);
 assert.equal(f.state.has(root+"/control/enqueue"),false);
});
test("AD5.4c.2 concurrent enqueue converges and empty page advances",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid);
 await api.advance(ticket,page(0,null,null));
 const results=await Promise.all([api.enqueueNext(ticket),api.enqueueNext(ticket)]);
 assert.deepEqual(results,[{status:"page-enqueued",revision:1,unique:0},{status:"stream-enqueued",revision:1,unique:0}]);
});
test("AD5.4c.2 malformed target or frontier blocks mutation",async()=>{
 const f=fixture(),api=createAccountDiscoveryCheckpoint(f.opts),ticket=await f.api.acquire(uid),root=PROGRESS+"/"+uid;
 await api.advance(ticket,page(0,null,null,[{uid,sessionId:"s1"}]));
 f.state.set(root+"/targets/s1",{uid:"foreign"});
 await assert.rejects(api.enqueueNext(ticket),/invalid-enqueue-target/);
 assert.equal(f.state.has(root+"/control/enqueue"),false);
 f.state.delete(root+"/targets/s1");
 f.state.set(root+"/control/enqueue",{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,seen:0,unique:0});
 await assert.rejects(api.enqueueNext(ticket),/invalid-enqueue-frontier/);
 assert.equal(f.state.has(root+"/targets/s1"),false);
});


// AD5.11a: composition with the existing durable checkpoint
// and the demo-only Firestore REST adapter.

const {
 createAccountDiscoveryDriver
}=require("./accountDiscoveryDriver.cjs");

const DEMO_PROJECT="demo-reflect-r139";

function driverFixture(f,transport,overrides={}){
 return createAccountDiscoveryDriver({
  db:{...f.db,projectId:DEMO_PROJECT},
  locallyEnabled:true,
  env:{
   GCLOUD_PROJECT:DEMO_PROJECT,
   FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",
   REFLECT_R139_EMULATOR:"1"
  },
  clock:f.opts.clock,
  leaseMs:f.opts.leaseMs,
  transport,
  ...overrides
 });
}

function discoveryResponse(ids=[],token=null,owner=uid){
 const prefix="projects/"+DEMO_PROJECT+
  "/databases/(default)/documents/"+
  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
  owner+"/sessions/";

 return {
  ok:true,
  json:async()=>({
   documents:ids.map(id=>({name:prefix+id})),
   ...(token===null?{}:{nextPageToken:token})
  })
 };
}

test("AD5.11a default off and rejects non-demo binding",()=>{
 const f=fixture();

 assert.equal(createAccountDiscoveryDriver(),null);

 assert.throws(
  ()=>driverFixture(f,async()=>{},
   {db:f.db}),
  /unsafe-discovery-driver/
 );

 assert.throws(
  ()=>driverFixture(f,async()=>{},
   {env:{GCLOUD_PROJECT:"reflect-ai-staging"}}),
  /unsafe-legacy-page-adapter/
 );
});

test("AD5.11a one page per call and resumes opaque cursor",async()=>{
 const f=fixture();
 const calls=[];
 const transport=async raw=>{
  const url=new URL(raw);
  calls.push(url.searchParams.get("pageToken"));

  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.port,"19381");
  assert.equal(url.searchParams.get("pageSize"),"25");
  assert.equal(url.searchParams.get("showMissing"),"true");

  if(calls.length===1)
   return discoveryResponse(["s1"],"opaque+/=");

  if(calls.length===2)
   return discoveryResponse([],"next");

  return discoveryResponse(["s2"]);
 };

 const first=await f.api.acquire(uid);

 const a=driverFixture(f,transport);

 assert.deepEqual(await a.runOnce(first),{
  status:"page-advanced",revision:1,scanned:1
 });

 assert.equal(calls.length,1);

 f.time(11000);
 const second=await f.api.acquire(uid);
 const b=driverFixture(f,transport);

 assert.deepEqual(await b.runOnce(second),{
  status:"page-advanced",revision:2,scanned:1
 });

 assert.deepEqual(await b.runOnce(second),{
  status:"stream-exhausted",revision:3,scanned:2
 });

 assert.deepEqual(calls,[null,"opaque+/=","next"]);

 // Exhausted stream must not fetch or write another page.
 const before=structuredClone(f.state);

 assert.deepEqual(await b.runOnce(second),{
  status:"stream-exhausted",revision:3,scanned:2
 });

 assert.equal(calls.length,3);
 assert.deepEqual(f.state,before);
});

test("AD5.11a storage response failure preserves checkpoint",async()=>{
 const f=fixture();
 const ticket=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;

 const driver=driverFixture(f,async()=>({ok:false}));

 await assert.rejects(
  driver.runOnce(ticket),
  /legacy-page-unavailable/
 );

 assert.equal(f.state.has(root),false);
 assert.equal(f.state.has(root+"/pages/00001"),false);
});

test("AD5.11a rejects foreign owner and oversized page",async()=>{
 const f=fixture();
 const ticket=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;

 const responses=[
  discoveryResponse(["s1"],null,"foreign-owner"),
  discoveryResponse(Array.from({length:26},
   (_,i)=>"s"+i))
 ];

 for(const response of responses){
  const driver=driverFixture(f,async()=>response);

  await assert.rejects(
   driver.runOnce(ticket),
   /legacy-page-unavailable/
  );

  assert.equal(f.state.has(root),false);
 }
});

test("AD5.11a stale lease cannot commit fetched page",async()=>{
 const f=fixture();
 const first=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;

 let second;

 const driver=driverFixture(f,async()=>{
  f.time(11000);
  second=await f.api.acquire(uid);
  return discoveryResponse(["s1"]);
 });

 await assert.rejects(
  driver.runOnce(first),
  /cleanup-lease-lost/
 );

 assert.ok(second);
 assert.equal(f.state.has(root),false);

 const resumed=driverFixture(f,
  async()=>discoveryResponse(["s1"]));

 assert.deepEqual(await resumed.runOnce(second),{
  status:"stream-exhausted",revision:1,scanned:1
 });
});

test("AD5.11a repeated continuation token fails closed",async()=>{
 const f=fixture();
 const ticket=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;

 const driver=driverFixture(f,
  async()=>discoveryResponse(["s1"],"same-token"));

 await driver.runOnce(ticket);

 const before=structuredClone(f.state);

 await assert.rejects(
  driver.runOnce(ticket),
  /legacy-page-unavailable/
 );

 assert.deepEqual(f.state,before);
 assert.equal(f.state.has(root+"/pages/00002"),false);
});

test("AD5.11a transaction rollback preserves cursor and page",async()=>{
 const f=fixture();
 const ticket=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;

 const driver=driverFixture(f,
  async()=>discoveryResponse(["s1"],"next"));

 f.abort();

 await assert.rejects(
  driver.runOnce(ticket),
  /synthetic-rollback/
 );

 assert.equal(f.state.has(root),false);
 assert.equal(f.state.has(root+"/pages/00001"),false);
});

test("AD5.11a page cap blocks additional acquisition",async()=>{
 const f=fixture();
 const ticket=await f.api.acquire(uid);
 const root=PROGRESS+"/"+uid;

 f.state.set(root,{
  schemaVersion:2,
  uid,
  stream:"legacy-sessions",
  revision:10000,
  pageToken:"still-pending",
  scanned:0,
  status:"pending"
 });

 let reads=0;

 const driver=driverFixture(f,async()=>{
  reads++;
  return discoveryResponse([]);
 });

 await assert.rejects(
  driver.runOnce(ticket),
  /discovery-page-limit/
 );

 assert.equal(reads,0);
 assert.equal(f.state.get(root).status,"pending");
});
