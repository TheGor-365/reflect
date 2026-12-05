"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createAccountCleanupLease,ROOT,FLAG}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const projectId="reflect-ai-staging",uid="fixture-owner";
const marker=MARKERS+"/"+uid,job=JOBS+"/"+uid,lease=ROOT+"/"+uid;
function fixture(){
 let now=10000,tail=Promise.resolve();
 const state=new Map([[FLAG,{enabled:true}],[marker,{schemaVersion:1,uid,revokedAtMs:1000}],[job,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000}]]);
 const db={projectId,doc:path=>({path}),runTransaction(fn){
  const task=tail.then(async()=>{const pending=new Map();let wrote=false;
   const result=await fn({get:async ref=>{assert.equal(wrote,false);return {exists:state.has(ref.path),data:()=>state.get(ref.path)};},set(ref,value){wrote=true;pending.set(ref.path,value);}});
   for(const [path,value] of pending)state.set(path,value);return result;
  });tail=task.catch(()=>{});return task;
 }};
 const opts={db,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 const api=createAccountCleanupLease(opts);
 return {state,db,opts,api,time:n=>{now=n;},check:ticket=>db.runTransaction(tx=>api.requireCurrent(tx,ticket))};
}
test("AD5.1 default off and unsafe environment denied",()=>{
 assert.equal(createAccountCleanupLease(),null);
 const f=fixture();assert.throws(()=>createAccountCleanupLease({...f.opts,projectId:"foreign"}));assert.throws(()=>createAccountCleanupLease({...f.opts,leaseMs:0}));
});
test("AD5.1 concurrent acquisition has one owner and preserves job",async()=>{
 const f=fixture(),before=structuredClone(f.state.get(job));
 const results=await Promise.all([f.api.acquire(uid),createAccountCleanupLease(f.opts).acquire(uid)]);
 assert.equal(results.filter(Boolean).length,1);assert.equal(await f.check(results.find(Boolean)),true);
 assert.deepEqual(f.state.get(job),before);assert.equal(await f.api.acquire(uid),null);
});
test("AD5.1 expired lease can be replaced and old ticket cannot authorize writes",async()=>{
 const f=fixture(),first=await f.api.acquire(uid);
 f.time(11000);await assert.rejects(f.check(first),/cleanup-lease-lost/);
 const next=await f.api.acquire(uid);assert.notEqual(next.id,first.id);
 await assert.rejects(f.check(first),/cleanup-lease-lost/);assert.equal(await f.check(next),true);
});
test("AD5.1 missing flag, malformed pair or pending admission deny acquisition",async()=>{
 for(const mode of ["flag","marker","job","admission"]){
  const f=fixture();
  if(mode==="flag")f.state.delete(FLAG);
  if(mode==="marker")f.state.set(marker,{});
  if(mode==="job")f.state.set(job,{...f.state.get(job),uid:"foreign"});
  if(mode==="admission")f.state.set(ADMISSIONS+"/"+uid,{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]});
  await assert.rejects(f.api.acquire(uid),/cleanup-unavailable|invalid-cleanup-job|provider-drain-pending/);assert.equal(f.state.has(lease),false);
 }
});
test("AD5.1 current lease rechecks drain, flag, scope and clock",async()=>{
 const f=fixture(),ticket=await f.api.acquire(uid);
 await assert.rejects(f.check({...ticket,uid:"foreign"}),/invalid-cleanup-job/);
 f.state.set(ADMISSIONS+"/"+uid,{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]});
 await assert.rejects(f.check(ticket),/provider-drain-pending/);
 f.state.delete(ADMISSIONS+"/"+uid);f.time(9999);await assert.rejects(f.check(ticket),/invalid-cleanup-lease/);
 f.time(10000);f.state.delete(FLAG);await assert.rejects(f.check(ticket),/cleanup-unavailable/);
});
