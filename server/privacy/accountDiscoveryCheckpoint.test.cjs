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
   if(abort&&[...pending.keys()].some(p=>p.includes("/pages/")))throw Error("synthetic-rollback");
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
