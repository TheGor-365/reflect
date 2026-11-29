"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createAccountAcceptanceCleanup,FLAG,LIMIT}=require("./accountAcceptanceCleanup.cjs");
const {createAccountCleanupLease,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT}=require("./accountDiscoveryCheckpoint.cjs");
const uid="alice",sid="s1",projectId="reflect-ai-staging";
const path="_reflectAiPrivate/reflect-8fdc8/attemptOwners/alice/sessions/s1/acceptances";
const target=ROOT+"/"+uid+"/targets/"+sid;
function fixture(){
 let now=10000,abort=false,tail=Promise.resolve();
 const rows=new Map([[FLAG,{enabled:true}],[CLEANUP,{enabled:true}],[MARKERS+"/"+uid,{schemaVersion:1,uid,revokedAtMs:1000}],[JOBS+"/"+uid,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000}],[target,{schemaVersion:1,uid,stream:"legacy-sessions",sessionId:sid}]]);
 const db={projectId,doc:path=>({path}),collection:path=>({path,orderBy(){return this;},limit(n){this.n=n;return this;}}),
 runTransaction(fn){const task=tail.then(async()=>{
 const writes=[];const result=await fn({get:async ref=>{assert.equal(writes.length,0);if(ref.n)return {docs:[...rows.keys()].filter(k=>k.startsWith(ref.path+"/")&&!k.slice(ref.path.length+1).includes("/")).sort().slice(0,ref.n).map(k=>({id:k.split("/").pop(),ref:{path:k}}))};return {exists:rows.has(ref.path),data:()=>rows.get(ref.path)};},set:(r,v)=>writes.push(()=>rows.set(r.path,v)),delete:r=>writes.push(()=>rows.delete(r.path))});
 if(abort)throw Error("synthetic-rollback");writes.forEach(w=>w());return result;});tail=task.catch(()=>{});return task;}};
 const opts={db,projectId,locallyEnabled:true,clock:()=>now,leaseMs:1000};
 return {rows,opts,lease:createAccountCleanupLease(opts),api:createAccountAcceptanceCleanup(opts),time:n=>{now=n;},abort:()=>{abort=true;}};
}
test("AD5.4c.4 default off and bounded direct collection deletion preserve unrelated records",async()=>{
 assert.equal(createAccountAcceptanceCleanup(),null);
 const f=fixture(),ticket=await f.lease.acquire(uid);
 for(let i=0;i<LIMIT+2;i++)f.rows.set(path+"/a"+String(i).padStart(2,"0"),{synthetic:true});
 const retained=[path+"/a00/nested/x",path.replace("/alice/","/bob/")+"/a00",path.replace("/acceptances","/turns")+"/t1",target,MARKERS+"/"+uid,JOBS+"/"+uid];
 for(const p of retained)if(!f.rows.has(p))f.rows.set(p,{synthetic:true});
 const before=retained.map(p=>structuredClone(f.rows.get(p)));
 assert.deepEqual(await f.api.runBatch(ticket,sid),{deleted:25,status:"batch-deleted"});
 assert.deepEqual(await f.api.runBatch(ticket,sid),{deleted:2,status:"batch-deleted"});
 assert.deepEqual(await f.api.runBatch(ticket,sid),{deleted:0,status:"direct-collection-empty"});
 assert.deepEqual(retained.map(p=>f.rows.get(p)),before);
});
test("AD5.4c.4 independent flag and missing or forged target deny deletes",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);f.rows.set(path+"/a",{synthetic:true});
 f.rows.delete(FLAG);await assert.rejects(f.api.runBatch(ticket,sid),/acceptance-cleanup-disabled/);
 f.rows.set(FLAG,{enabled:true});f.rows.delete(target);await assert.rejects(f.api.runBatch(ticket,sid),/invalid-acceptance-target/);
 f.rows.set(target,{schemaVersion:1,uid:"bob",stream:"legacy-sessions",sessionId:sid});await assert.rejects(f.api.runBatch(ticket,sid),/invalid-acceptance-target/);
 await assert.rejects(f.api.runBatch(ticket,"../s1"),/invalid-acceptance-scope/);
 assert.ok(f.rows.has(path+"/a"));
});
test("AD5.4c.4 expired lease and transaction rollback preserve data",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);f.rows.set(path+"/a",{synthetic:true});
 f.time(11000);await assert.rejects(f.api.runBatch(ticket,sid),/cleanup-lease-lost/);
 const next=await f.lease.acquire(uid);f.abort();await assert.rejects(f.api.runBatch(next,sid),/synthetic-rollback/);
 assert.ok(f.rows.has(path+"/a"));
});
