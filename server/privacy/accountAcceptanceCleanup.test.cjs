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
 const db={projectId,doc:path=>({path}),collection:path=>({path,where(key,op,value){assert.equal(op,"==");this.filter=[key,value];return this;},orderBy(){return this;},startAfter(id){this.after=id;return this;},limit(n){this.n=n;return this;}}),
 runTransaction(fn){const task=tail.then(async()=>{
 const writes=[];const result=await fn({get:async ref=>{assert.equal(writes.length,0);if(ref.n)return {docs:[...rows.keys()].filter(k=>k.startsWith(ref.path+"/")&&!k.slice(ref.path.length+1).includes("/")).sort().filter(k=>(!ref.after||k.split("/").pop()>ref.after)&&(!ref.filter||rows.get(k)?.[ref.filter[0]]===ref.filter[1])).slice(0,ref.n).map(k=>({id:k.split("/").pop(),ref:{path:k},data:()=>rows.get(k)}))};return {exists:rows.has(ref.path),data:()=>rows.get(ref.path)};},set:(r,v)=>writes.push(()=>rows.set(r.path,v)),create:(r,v)=>{assert.equal(rows.has(r.path),false);writes.push(()=>rows.set(r.path,v));},delete:r=>writes.push(()=>rows.delete(r.path))});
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

const receipt=ROOT+"/"+uid+"/acceptanceReceipts/"+sid;
test("AD5.4c.5 receipt survives takeover, empty replay and late documents",async()=>{
 const f=fixture(),first=await f.lease.acquire(uid);
 for(let i=0;i<27;i++)f.rows.set(path+"/a"+String(i).padStart(2,"0"),{synthetic:true});
 await f.api.runBatch(first,sid);
 assert.deepEqual(f.rows.get(receipt),{schemaVersion:1,uid,sessionId:sid,batches:1,deleted:25,status:"pending"});
 f.time(11000);const second=await f.lease.acquire(uid),api=createAccountAcceptanceCleanup(f.opts);
 await assert.rejects(api.runBatch(first,sid),/cleanup-lease-lost/);
 await api.runBatch(second,sid);await api.runBatch(second,sid);
 const saved={schemaVersion:1,uid,sessionId:sid,batches:2,deleted:27,status:"direct-collection-empty"};
 assert.deepEqual(f.rows.get(receipt),saved);
 await api.runBatch(second,sid);assert.deepEqual(f.rows.get(receipt),saved);
 f.rows.set(path+"/late",{synthetic:true});await api.runBatch(second,sid);
 assert.deepEqual(f.rows.get(receipt),{...saved,batches:3,deleted:28,status:"pending"});
});
test("AD5.4c.5 rollback preserves prior receipt and documents",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);
 f.rows.set(path+"/a",{synthetic:true});await f.api.runBatch(ticket,sid);
 const before=structuredClone(f.rows.get(receipt));f.rows.set(path+"/b",{synthetic:true});
 f.abort();await assert.rejects(f.api.runBatch(ticket,sid),/synthetic-rollback/);
 assert.deepEqual(f.rows.get(receipt),before);assert.ok(f.rows.has(path+"/b"));
});
test("AD5.4c.5 corrupt receipt denies mutation",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);f.rows.set(path+"/a",{synthetic:true});
 const valid={schemaVersion:1,uid,sessionId:sid,batches:1,deleted:1,status:"pending"};
 for(const patch of [{uid:"bob"},{deleted:26},{batches:-1},{status:"complete"},{extra:true}]){
  f.rows.set(receipt,{...valid,...patch});await assert.rejects(f.api.runBatch(ticket,sid),/invalid-acceptance-receipt/);
  assert.ok(f.rows.has(path+"/a"));
 }
});

const base=ROOT+"/"+uid,control=base+"/control/acceptancePass";
function seal(f,ids){
 f.rows.set(base,{schemaVersion:2,uid,stream:"legacy-sessions",revision:1,pageToken:null,scanned:ids.length,status:"exhausted"});
 f.rows.set(base+"/control/enqueue",{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,seen:ids.length,unique:ids.length});
 for(const id of ids)f.rows.set(base+"/targets/"+id,{schemaVersion:1,uid,stream:"legacy-sessions",sessionId:id});
}
test("AD5.4c.6 sealed queue advances only after empty observation and resumes",async()=>{
 const f=fixture(),first=await f.lease.acquire(uid);seal(f,["s1","s2"]);
 f.rows.set(path+"/a",{synthetic:true});
 assert.deepEqual(await f.api.runNext(first),{deleted:1,status:"batch-deleted",visited:0});
 assert.equal(f.rows.has(control),false);
 assert.deepEqual(await f.api.runNext(first),{deleted:0,status:"direct-collection-empty",visited:1});
 f.time(11000);const second=await f.lease.acquire(uid);
 await assert.rejects(f.api.runNext(first),/cleanup-lease-lost/);
 assert.deepEqual(await createAccountAcceptanceCleanup(f.opts).runNext(second),{deleted:0,status:"direct-collection-empty",visited:2});
 assert.deepEqual(await f.api.runNext(second),{status:"pass-observed-empty",visited:2,deleted:0});
});
test("AD5.4c.6 unsealed queue and count mismatch fail closed",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);
 await assert.rejects(f.api.runNext(ticket),/acceptance-queue-not-sealed/);
 seal(f,["s1","s2"]);f.rows.delete(base+"/targets/s2");
 await f.api.runNext(ticket);
 await assert.rejects(f.api.runNext(ticket),/acceptance-target-count-mismatch/);
});
test("AD5.4c.6 rollback preserves empty receipt and frontier",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);seal(f,["s1"]);
 f.abort();await assert.rejects(f.api.runNext(ticket),/synthetic-rollback/);
 assert.equal(f.rows.has(control),false);assert.equal(f.rows.has(receipt),false);
});
test("AD5.4c.6 concurrent calls advance distinct targets without skipping",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);seal(f,["s1","s2"]);
 const results=await Promise.all([f.api.runNext(ticket),f.api.runNext(ticket)]);
 assert.deepEqual(results.map(r=>r.visited),[1,2]);
 assert.equal(f.rows.get(control).after,"s2");
});

const retryPath=base+"/control/acceptanceRetry";
test("AD5.5 managed failure reserves durable backoff and takeover resumes",async()=>{
 const f=fixture(),first=await f.lease.acquire(uid);
 await assert.rejects(f.api.runManaged(first),/acceptance-queue-not-sealed/);
 assert.deepEqual(f.rows.get(retryPath),{schemaVersion:1,uid,sequence:1,retry:{failures:1,notBeforeMs:70000}});
 seal(f,["s1"]);f.rows.set(path+"/a",{synthetic:true});
 f.time(11000);const second=await f.lease.acquire(uid);
 assert.deepEqual(await f.api.runManaged(second),{status:"backoff",notBeforeMs:70000});
 await assert.rejects(f.api.runNext(second),/acceptance-managed-attempt-required/);
 f.time(70000);const third=await f.lease.acquire(uid);
 assert.deepEqual(await createAccountAcceptanceCleanup(f.opts).runManaged(third),{deleted:1,status:"batch-deleted",visited:0});
 assert.deepEqual(f.rows.get(retryPath),{schemaVersion:1,uid,sequence:2,retry:{failures:0,notBeforeMs:0}});
 assert.deepEqual(await f.api.runManaged(third),{deleted:0,status:"direct-collection-empty",visited:1});
});
test("AD5.5 five failed managed attempts reach attention without resetting on takeover",async()=>{
 const f=fixture();let now=10000,ticket;
 for(let i=0;i<5;i++){
  f.time(now);ticket=await f.lease.acquire(uid);
  await assert.rejects(f.api.runManaged(ticket),/acceptance-queue-not-sealed/);
  if(i<4)now=f.rows.get(retryPath).retry.notBeforeMs;
 }
 assert.deepEqual(f.rows.get(retryPath).retry,{failures:5,notBeforeMs:0});
 f.time(now+1000);ticket=await f.lease.acquire(uid);seal(f,["s1"]);
 assert.deepEqual(await f.api.runManaged(ticket),{status:"attention"});
 assert.equal(f.rows.has(control),false);
});
test("AD5.5 malformed retry state denies managed execution",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);seal(f,["s1"]);
 f.rows.set(retryPath,{schemaVersion:1,uid:"foreign",sequence:1,retry:{failures:0,notBeforeMs:0}});
 await assert.rejects(f.api.runManaged(ticket),/invalid-acceptance-retry/);
 assert.equal(f.rows.has(receipt),false);
});

const cyclePath=base+"/control/acceptanceCycle";
test("AD5.5c managed reconciliation revisits earlier targets and preserves cumulative counts",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);seal(f,["s1","s2"]);
 const api=createAccountAcceptanceCleanup({...f.opts,managedOnly:true});
 assert.deepEqual(Object.keys(api),["runManaged"]);
 await api.runManaged(ticket);await api.runManaged(ticket);
 assert.deepEqual(await api.runManaged(ticket),{status:"pass-observed-empty",visited:2,deleted:0});
 assert.deepEqual(f.rows.get(cyclePath),{schemaVersion:1,uid,revision:1,passes:1});
 assert.equal(f.rows.get(control).after,null);assert.equal(f.rows.get(control).visited,0);
 f.rows.set(path+"/late",{synthetic:true});
 assert.deepEqual(await api.runManaged(ticket),{status:"batch-deleted",deleted:1,visited:0});
 assert.equal(f.rows.get(receipt).deleted,1);
 await api.runManaged(ticket);await api.runManaged(ticket);await api.runManaged(ticket);
 assert.equal(f.rows.get(cyclePath).passes,2);assert.equal(f.rows.get(receipt).deleted,1);
});
test("AD5.5c low-level batch cannot bypass existing managed retry",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);
 await assert.rejects(f.api.runManaged(ticket),/acceptance-queue-not-sealed/);
 f.rows.set(path+"/a",{synthetic:true});
 await assert.rejects(f.api.runBatch(ticket,sid),/acceptance-managed-attempt-required/);
 assert.ok(f.rows.has(path+"/a"));
 assert.throws(()=>createAccountAcceptanceCleanup({...f.opts,managedOnly:"true"}),/unsafe-acceptance-cleanup/);
});
test("AD5.5c malformed cycle blocks reset and retains completed frontier",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);seal(f,["s1"]);
 await f.api.runManaged(ticket);
 const before=structuredClone(f.rows.get(control));
 f.rows.set(cyclePath,{schemaVersion:1,uid:"foreign",revision:1,passes:1});
 await assert.rejects(f.api.runManaged(ticket),/invalid-acceptance-cycle/);
 assert.deepEqual(f.rows.get(control),before);
 assert.equal(f.rows.get(retryPath).retry.failures,1);
});

const cadencePath=base+"/control/acceptanceCadence";
test("AD5.6 bounded cadence waits between passes and stops at review threshold",async()=>{
 const f=fixture();seal(f,["s1"]);let ticket=await f.lease.acquire(uid);
 const api=createAccountAcceptanceCleanup({...f.opts,managedOnly:true,boundedCadence:true});
 for(let i=0;i<3;i++){
  assert.equal((await api.runManaged(ticket)).status,"direct-collection-empty");
  assert.equal((await api.runManaged(ticket)).status,"pass-observed-empty");
  const saved=structuredClone(f.rows.get(cadencePath));
  assert.equal(saved.passes,i+1);assert.equal(saved.steps,(i+1)*2);
  if(i<2){
   assert.deepEqual(await api.runManaged(ticket),{status:"cadence-wait",notBeforeMs:saved.notBeforeMs});
   assert.deepEqual(f.rows.get(cadencePath),saved);
   f.time(saved.notBeforeMs);ticket=await f.lease.acquire(uid);
  }
 }
 const before=structuredClone(f.rows.get(cadencePath));
 assert.deepEqual(await api.runManaged(ticket),{status:"review-required"});
 assert.deepEqual(f.rows.get(cadencePath),before);
 await assert.rejects(f.api.runManaged(ticket),/acceptance-bounded-cadence-required/);
});
test("AD5.6 attempt budget persists after failure and blocks execution at cap",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);
 const api=createAccountAcceptanceCleanup({...f.opts,managedOnly:true,boundedCadence:true});
 f.rows.set(cadencePath,{schemaVersion:1,uid,steps:9999,passes:0,notBeforeMs:0});
 await assert.rejects(api.runManaged(ticket),/acceptance-queue-not-sealed/);
 assert.equal(f.rows.get(cadencePath).steps,10000);
 f.time(70000);const next=await f.lease.acquire(uid);seal(f,["s1"]);
 assert.deepEqual(await api.runManaged(next),{status:"review-required"});
 assert.equal(f.rows.has(receipt),false);
});
test("AD5.6 malformed cadence and unsafe factory options deny execution",async()=>{
 const f=fixture(),ticket=await f.lease.acquire(uid);seal(f,["s1"]);
 assert.throws(()=>createAccountAcceptanceCleanup({...f.opts,boundedCadence:true}),/unsafe-acceptance-cleanup/);
 const api=createAccountAcceptanceCleanup({...f.opts,managedOnly:true,boundedCadence:true});
 f.rows.set(cadencePath,{schemaVersion:1,uid:"foreign",steps:1,passes:0,notBeforeMs:0});
 await assert.rejects(api.runManaged(ticket),/invalid-acceptance-cadence/);
 assert.equal(f.rows.has(retryPath),false);assert.equal(f.rows.has(receipt),false);
});

const {createAccountAcceptanceWorker,LIMIT:JOB_LIMIT}=require("./accountAcceptanceWorker.cjs");
test("AD5.7 worker defaults off, validates cursor and does not mutate when disabled",async()=>{
 assert.equal(createAccountAcceptanceWorker(),null);
 const f=fixture(),worker=createAccountAcceptanceWorker(f.opts);
 assert.deepEqual(Object.keys(worker),["runPage"]);
 assert.throws(()=>createAccountAcceptanceWorker({...f.opts,projectId:"foreign"}));
 await assert.rejects(worker.runPage({after:"bad/path"}),/invalid-acceptance-worker-cursor/);
 f.rows.delete(FLAG);const before=structuredClone(f.rows);
 const result=await worker.runPage();
 assert.equal(result.status,"disabled");assert.equal(result.scanned,0);assert.deepEqual(f.rows,before);
});
test("AD5.7 worker waits for discovery, enqueues one page and executes only managed cadence",async()=>{
 const f=fixture(),worker=createAccountAcceptanceWorker(f.opts);
 // This scenario starts before discovery/enqueue: the shared low-level fixture
 // otherwise supplies a target that was never counted by the enqueue frontier.
 f.rows.delete(target);
 assert.equal((await worker.runPage()).health.waitingDiscovery,1);
 assert.equal(f.rows.has(retryPath),false);
 f.rows.set(base,{schemaVersion:2,uid,stream:"legacy-sessions",revision:1,pageToken:null,scanned:1,status:"exhausted"});
 f.rows.set(base+"/pages/00001",{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,sessionIds:["s1"]});
 f.rows.set(path+"/a",{synthetic:true});
 f.time(11000);
 assert.equal((await worker.runPage()).health.enqueued,1);
 assert.deepEqual(f.rows.get(target),{schemaVersion:1,uid,stream:"legacy-sessions",sessionId:sid});
 assert.deepEqual(f.rows.get(base+"/control/enqueue"),{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,seen:1,unique:1});
 assert.equal(f.rows.has(retryPath),false);assert.ok(f.rows.has(path+"/a"));
 assert.equal((await worker.runPage()).health.busy,1);
 f.time(12000);
 const result=await createAccountAcceptanceWorker(f.opts).runPage();
 assert.equal(result.health.invalidOrStorageFailure,0);
 assert.equal(result.health.batchDeleted,1);assert.equal(result.deleted,1);
 assert.equal(f.rows.get(cadencePath).steps,1);assert.equal(f.rows.has(path+"/a"),false);
 assert.equal(result.nextCursor,null);
});
test("AD5.7 bounded job page advances past malformed identities with aggregate diagnostics",async()=>{
 const f=fixture();seal(f,["s1"]);f.rows.set(path+"/a",{synthetic:true});
 for(let i=0;i<JOB_LIMIT;i++)f.rows.set(JOBS+"/a"+i,{status:"drained",uid:"foreign",secret:"raw-private-fixture"});
 f.rows.set(JOBS+"/a00waiting",{status:"waiting-drain"});
 const worker=createAccountAcceptanceWorker(f.opts),first=await worker.runPage();
 assert.equal(first.scanned,JOB_LIMIT);assert.equal(first.health.invalidOrStorageFailure,JOB_LIMIT);
 assert.equal(first.nextCursor,"a4");assert.ok(f.rows.has(path+"/a"));
 assert.ok(!JSON.stringify(first).includes("raw-private-fixture"));
 const second=await worker.runPage({after:first.nextCursor});
 assert.equal(second.scanned,1);assert.equal(second.deleted,1);assert.equal(second.nextCursor,null);
});
test("AD5.7 worker never deletes for a drained job with pending provider admission",async()=>{
 const f=fixture();seal(f,["s1"]);f.rows.set(path+"/a",{synthetic:true});
 const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
 f.rows.set(ADMISSIONS+"/"+uid,{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]});
 const result=await createAccountAcceptanceWorker(f.opts).runPage();
 assert.equal(result.health.invalidOrStorageFailure,1);assert.equal(result.deleted,0);
 assert.ok(f.rows.has(path+"/a"));assert.equal(f.rows.has(retryPath),false);
});

test("AD5.7a repair inconsistent preexisting target fails closed without deletion",async()=>{
 const f=fixture(),worker=createAccountAcceptanceWorker(f.opts);
 // Preserve the preseeded target, but omit any matching enqueue frontier.
 f.rows.set(base,{schemaVersion:2,uid,stream:"legacy-sessions",revision:1,pageToken:null,scanned:1,status:"exhausted"});
 f.rows.set(base+"/pages/00001",{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,sessionIds:["s1"]});
 f.rows.set(path+"/a",{synthetic:true});
 assert.equal((await worker.runPage()).health.enqueued,1);
 assert.deepEqual(f.rows.get(base+"/control/enqueue"),{schemaVersion:1,uid,stream:"legacy-sessions",revision:1,seen:1,unique:0});
 f.time(11000);
 const result=await worker.runPage();
 assert.equal(result.health.invalidOrStorageFailure,1);
 assert.equal(result.deleted,0);
 assert.ok(f.rows.has(path+"/a"));
 assert.equal(f.rows.has(receipt),false);
 assert.equal(f.rows.has(control),false);
 assert.equal(f.rows.get(retryPath).retry.failures,1);
});

const {createAccountAcceptanceScheduler,SWEEP_PATH,FLAG:SCHEDULER,POLL_DELAY_MS}=require("./accountAcceptanceScheduler.cjs");
const {randomUUID}=require("node:crypto");
test("AD5.8a scheduler defaults off, validates environment and all three runtime flags",async()=>{
 assert.equal(createAccountAcceptanceScheduler(),null);
 const f=fixture(),scheduler=createAccountAcceptanceScheduler(f.opts);
 assert.deepEqual(Object.keys(scheduler),["runOnce"]);
 assert.throws(()=>createAccountAcceptanceScheduler({...f.opts,projectId:"foreign"}));
 assert.throws(()=>createAccountAcceptanceScheduler({...f.opts,sweepLeaseMs:999}));
 for(const flag of [SCHEDULER,CLEANUP,FLAG]){
  f.rows.set(SCHEDULER,{enabled:true});f.rows.set(CLEANUP,{enabled:true});f.rows.set(FLAG,{enabled:true});f.rows.delete(flag);
  const before=structuredClone(f.rows);
  assert.deepEqual(await scheduler.runOnce(),{status:"disabled"});assert.deepEqual(f.rows,before);
 }
});
test("AD5.8a scheduler persists private cursor, throttles and wraps on a short page",async()=>{
 const f=fixture();seal(f,["s1"]);f.rows.set(path+"/a",{synthetic:true});f.rows.set(SCHEDULER,{enabled:true});
 for(let i=0;i<JOB_LIMIT;i++)f.rows.set(JOBS+"/a"+i,{status:"drained",uid:"foreign",secret:"private-test-data"});
 const first=await createAccountAcceptanceScheduler(f.opts).runOnce();
 assert.equal(first.status,"processed");assert.equal(first.scanned,5);assert.equal(first.health.invalidOrStorageFailure,5);
 assert.ok(!Object.hasOwn(first,"nextCursor"));assert.ok(!JSON.stringify(first).includes("private-test-data"));
 const saved=structuredClone(f.rows.get(SWEEP_PATH));
 assert.equal(saved.cursor,"a4");assert.equal(saved.leaseOwner,null);assert.equal(saved.fence,1);
 assert.deepEqual(await createAccountAcceptanceScheduler(f.opts).runOnce(),{status:"cadence-wait",notBeforeMs:10000+POLL_DELAY_MS});
 assert.deepEqual(f.rows.get(SWEEP_PATH),saved);
 f.time(10000+POLL_DELAY_MS);
 const second=await createAccountAcceptanceScheduler(f.opts).runOnce();
 assert.equal(second.status,"processed");assert.equal(second.deleted,1);assert.equal(second.scanned,1);
 assert.equal(f.rows.get(SWEEP_PATH).cursor,null);assert.equal(f.rows.get(SWEEP_PATH).fence,2);
 assert.equal(f.rows.has(path+"/a"),false);
});
test("AD5.8a expired sweep takeover fences old account lease before mutation",async()=>{
 const f=fixture();seal(f,["s1"]);f.rows.set(path+"/a",{synthetic:true});f.rows.set(SCHEDULER,{enabled:true});
 const owner=randomUUID(),replacement=randomUUID();
 f.rows.set(SWEEP_PATH,{schemaVersion:1,cursor:null,fence:1,leaseOwner:owner,leaseUntilMs:20000,notBeforeMs:0});
 const opts={...f.opts,sweepClaim:{owner,fence:1}};
 const ticket=await createAccountCleanupLease(opts).acquire(uid);
 f.rows.set(SWEEP_PATH,{...f.rows.get(SWEEP_PATH),fence:2,leaseOwner:replacement});
 const api=createAccountAcceptanceCleanup({...opts,managedOnly:true,boundedCadence:true});
 await assert.rejects(api.runManaged(ticket),/stale-acceptance-sweep/);
 assert.ok(f.rows.has(path+"/a"));assert.equal(f.rows.has(retryPath),false);
 const current={...f.opts,sweepClaim:{owner:replacement,fence:2}};
 f.rows.delete(SCHEDULER);
 await assert.rejects(createAccountAcceptanceCleanup({...current,managedOnly:true,boundedCadence:true}).runManaged(ticket),/stale-acceptance-sweep/);
 assert.ok(f.rows.has(path+"/a"));
});
test("AD5.8a scheduler interrupted after durable claim recovers after lease expiry",async()=>{
 const f=fixture();seal(f,["s1"]);f.rows.set(path+"/a",{synthetic:true});f.rows.set(SCHEDULER,{enabled:true});
 const original=f.opts.db.runTransaction;let interrupt=true;
 f.opts.db.runTransaction=async fn=>{
  const result=await original(fn);
  if(interrupt&&result&&Object.hasOwn(result,"fence")&&Object.hasOwn(result,"after")){interrupt=false;throw Error("private-interruption");}
  return result;
 };
 const opts={...f.opts,sweepLeaseMs:1000};
 await assert.rejects(createAccountAcceptanceScheduler(opts).runOnce(),/^Error: acceptance-scheduler-unavailable$/);
 assert.equal(f.rows.get(SWEEP_PATH).fence,1);assert.ok(f.rows.has(path+"/a"));
 assert.deepEqual(await createAccountAcceptanceScheduler(opts).runOnce(),{status:"busy"});
 f.time(11000);
 const result=await createAccountAcceptanceScheduler(opts).runOnce();
 assert.equal(result.status,"processed");assert.equal(result.deleted,1);assert.equal(f.rows.get(SWEEP_PATH).fence,2);
});
test("AD5.8a failed page retains cursor and malformed sweep fails closed",async()=>{
 const f=fixture();f.rows.set(SCHEDULER,{enabled:true});f.rows.set(SWEEP_PATH,{schemaVersion:1,cursor:"a4",fence:1,leaseOwner:null,leaseUntilMs:0,notBeforeMs:0});
 const original=f.opts.db.runTransaction;
 f.opts.db.runTransaction=async fn=>{const result=await original(fn);if(Array.isArray(result?.docs))throw Error("private-query-error");return result;};
 assert.deepEqual(await createAccountAcceptanceScheduler(f.opts).runOnce(),{status:"failed"});
 assert.equal(f.rows.get(SWEEP_PATH).cursor,"a4");assert.equal(f.rows.get(SWEEP_PATH).notBeforeMs,10000+POLL_DELAY_MS);
 f.rows.set(SWEEP_PATH,{...f.rows.get(SWEEP_PATH),cursor:"bad/path"});
 const before=structuredClone(f.rows);
 await assert.rejects(createAccountAcceptanceScheduler(f.opts).runOnce(),/acceptance-scheduler-unavailable/);
 assert.deepEqual(f.rows,before);
});


// AD5.12a: bounded discovery inside existing worker/scheduler.
// All network responses below are synthetic, never real provider traffic.

function demoWorkerOptions(t,f){
 const values={
  GCLOUD_PROJECT:"demo-reflect-r139",
  FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",
  REFLECT_R139_EMULATOR:"1",
  GOOGLE_APPLICATION_CREDENTIALS:undefined
 };

 const previous={};

 for(const [key,value] of Object.entries(values)){
  previous[key]=process.env[key];
  if(value===undefined)delete process.env[key];
  else process.env[key]=value;
 }

 t.after(()=>{
  for(const [key,value] of Object.entries(previous)){
   if(value===undefined)delete process.env[key];
   else process.env[key]=value;
  }
 });

 return {
  ...f.opts,
  projectId:"demo-reflect-r139",
  db:{...f.opts.db,projectId:"demo-reflect-r139"},
  demoDiscovery:true
 };
}

function demoDiscoveryPage(ids,token=null){
 const prefix="projects/demo-reflect-r139/"+
  "databases/(default)/documents/"+
  "_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+
  uid+"/sessions/";

 return {
  ok:true,
  json:async()=>({
   documents:ids.map(id=>({name:prefix+id})),
   ...(token===null?{}:{nextPageToken:token})
  })
 };
}

test("AD5.12a opt-in rejects staging and unsafe demo configuration",t=>{
 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 assert.throws(
  ()=>createAccountAcceptanceWorker({
   ...f.opts,demoDiscovery:true
  }),
  /unsafe-acceptance-discovery/
 );

 assert.throws(
  ()=>createAccountAcceptanceScheduler({
   ...f.opts,demoDiscovery:true
  }),
  /unsafe-acceptance-discovery/
 );

 assert.throws(
  ()=>createAccountAcceptanceWorker({
   ...opts,demoDiscovery:"true"
  }),
  /unsafe-acceptance-discovery/
 );

 process.env.GCLOUD_PROJECT="reflect-ai-staging";

 assert.throws(
  ()=>createAccountAcceptanceScheduler(opts),
  /unsafe-legacy-page-adapter/
 );
});

test("AD5.12a worker discovers one page per cycle before enqueue or cleanup",async t=>{
 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(path+"/a",{synthetic:true});

 const calls=[];

 t.mock.method(globalThis,"fetch",async raw=>{
  const url=new URL(raw);

  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.port,"19381");
  assert.equal(url.searchParams.get("pageSize"),"25");

  calls.push(url.searchParams.get("pageToken"));

  return calls.length===1
   ?demoDiscoveryPage(["s1"],"opaque-next")
   :demoDiscoveryPage(["s2"]);
 });

 const first=await createAccountAcceptanceWorker(opts).runPage();

 assert.equal(first.health.discoveryAdvanced,1);
 assert.equal(first.health.enqueued,0);
 assert.equal(first.deleted,0);
 assert.equal(f.rows.get(base).status,"pending");
 assert.equal(f.rows.get(base).revision,1);
 assert.equal(calls.length,1);
 assert.equal(f.rows.has(target),false);

 f.time(11000);

 const second=await createAccountAcceptanceWorker(opts).runPage();

 assert.equal(second.health.discoveryAdvanced,1);
 assert.equal(second.health.enqueued,0);
 assert.equal(second.deleted,0);
 assert.equal(f.rows.get(base).status,"exhausted");
 assert.equal(f.rows.get(base).revision,2);
 assert.deepEqual(calls,[null,"opaque-next"]);

 assert.equal(f.rows.has(target),false);
 assert.equal(f.rows.has(retryPath),false);
 assert.ok(f.rows.has(path+"/a"));

 f.time(12000);

 const third=await createAccountAcceptanceWorker(opts).runPage();

 assert.equal(third.health.discoveryAdvanced,0);
 assert.equal(third.health.enqueued,1);
 assert.equal(third.deleted,0);
 assert.equal(calls.length,2);
 assert.ok(f.rows.has(target));
 assert.ok(f.rows.has(path+"/a"));
 assert.equal(f.rows.has(retryPath),false);
});

test("AD5.12a scheduler forwards demo option and aggregates discovery progress",async t=>{
 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(SCHEDULER,{enabled:true});
 f.rows.set(path+"/a",{synthetic:true});

 let reads=0;

 t.mock.method(globalThis,"fetch",async()=>{
  reads++;
  return demoDiscoveryPage(["s1"]);
 });

 const scheduler=createAccountAcceptanceScheduler(opts);

 const first=await scheduler.runOnce();

 assert.equal(first.status,"processed");
 assert.equal(first.scanned,1);
 assert.equal(first.deleted,0);
 assert.equal(first.health.discoveryAdvanced,1);

 assert.equal(
  Object.values(first.health).reduce((a,b)=>a+b,0),
  first.scanned
 );

 assert.equal(reads,1);
 assert.equal(f.rows.get(base).status,"exhausted");
 assert.equal(f.rows.has(target),false);
 assert.equal(f.rows.has(retryPath),false);
 assert.ok(f.rows.has(path+"/a"));
 assert.equal(Object.hasOwn(first,"nextCursor"),false);

 assert.deepEqual(await scheduler.runOnce(),{
  status:"cadence-wait",
  notBeforeMs:10000+POLL_DELAY_MS
 });

 assert.equal(reads,1);

 f.time(10000+POLL_DELAY_MS);

 const second=await scheduler.runOnce();

 assert.equal(second.status,"processed");
 assert.equal(second.health.enqueued,1);
 assert.equal(second.health.discoveryAdvanced,0);
 assert.equal(second.deleted,0);
 assert.equal(reads,1);
 assert.ok(f.rows.has(path+"/a"));
});

test("AD5.12a failed acquisition and pending admission cannot advance discovery",async t=>{
 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(path+"/a",{synthetic:true});

 let reads=0;

 t.mock.method(globalThis,"fetch",async()=>{
  reads++;
  return {ok:false};
 });

 const worker=createAccountAcceptanceWorker(opts);

 const failed=await worker.runPage();

 assert.equal(failed.health.invalidOrStorageFailure,1);
 assert.equal(failed.health.discoveryAdvanced,0);
 assert.equal(failed.deleted,0);
 assert.equal(f.rows.has(base),false);
 assert.equal(f.rows.has(retryPath),false);

 f.time(11000);

 const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");

 f.rows.set(ADMISSIONS+"/"+uid,{
  schemaVersion:1,
  active:[{id:"pending",admittedAtMs:1000}]
 });

 const pending=await worker.runPage();

 assert.equal(pending.health.invalidOrStorageFailure,1);
 assert.equal(pending.deleted,0);
 assert.equal(reads,1);
 assert.equal(f.rows.has(base),false);
 assert.equal(f.rows.has(retryPath),false);
 assert.ok(f.rows.has(path+"/a"));
});

test("AD5.12a replaced scheduler sweep fences fetched discovery page",async t=>{
 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(SCHEDULER,{enabled:true});
 f.rows.set(path+"/a",{synthetic:true});

 const replacement=randomUUID();

 let reads=0;

 t.mock.method(globalThis,"fetch",async()=>{
  reads++;

  const old=f.rows.get(SWEEP_PATH);

  f.rows.set(SWEEP_PATH,{
   ...old,
   fence:old.fence+1,
   leaseOwner:replacement
  });

  return demoDiscoveryPage(["s1"]);
 });

 const result=await createAccountAcceptanceScheduler(opts).runOnce();

 assert.deepEqual(result,{status:"stale"});
 assert.equal(reads,1);
 assert.equal(f.rows.get(SWEEP_PATH).leaseOwner,replacement);

 assert.equal(f.rows.has(base),false);
 assert.equal(f.rows.has(base+"/pages/00001"),false);
 assert.equal(f.rows.has(target),false);
 assert.equal(f.rows.has(retryPath),false);
 assert.ok(f.rows.has(path+"/a"));
});


// AD5.12d.1: independent acceptance flag transaction fence.
// Synthetic fixtures only. No real network or provider traffic.

function discoveryMetadata(f){
 return structuredClone(
  new Map(
   [...f.rows].filter(([key])=>
    key===base||key.startsWith(base+"/")
   )
  )
 );
}

test("AD5.12d.1 disabled acceptance during initial REST fetch denies checkpoint writes",async t=>{

 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(path+"/a",{synthetic:true});

 const before=discoveryMetadata(f);

 let calls=0;

 t.mock.method(globalThis,"fetch",async()=>{

  calls++;

  // Worker has already passed the initial flag check.
  // Disable acceptance before the fetched page can commit.
  f.rows.set(FLAG,{enabled:false});

  return demoDiscoveryPage(["s1"]);
 });

 const worker=createAccountAcceptanceWorker(opts);

 const denied=await worker.runPage();

 assert.equal(calls,1);
 assert.equal(denied.health.invalidOrStorageFailure,1);
 assert.equal(denied.health.discoveryAdvanced,0);
 assert.equal(denied.health.enqueued,0);
 assert.equal(denied.deleted,0);

 assert.deepEqual(discoveryMetadata(f),before);

 assert.equal(f.rows.has(base),false);
 assert.equal(f.rows.has(base+"/pages/00001"),false);
 assert.equal(f.rows.has(target),false);
 assert.equal(f.rows.has(retryPath),false);

 assert.ok(f.rows.has(path+"/a"));

 assert.equal(
  (await worker.runPage()).status,
  "disabled"
 );

 assert.equal(calls,1);
});


test("AD5.12d.1 missing acceptance flag during continuation preserves durable cursor",async t=>{

 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(path+"/a",{synthetic:true});

 const calls=[];

 t.mock.method(globalThis,"fetch",async raw=>{

  const token=new URL(raw)
   .searchParams.get("pageToken");

  calls.push(token);

  if(calls.length===1)
   return demoDiscoveryPage(["s1"],"opaque-next");

  if(calls.length===2)
   f.rows.delete(FLAG);

  return demoDiscoveryPage(["s2"]);
 });

 const worker=createAccountAcceptanceWorker(opts);

 const first=await worker.runPage();

 assert.equal(first.health.discoveryAdvanced,1);
 assert.equal(f.rows.get(base).revision,1);
 assert.equal(f.rows.get(base).pageToken,"opaque-next");

 const before=discoveryMetadata(f);

 f.time(11000);

 const denied=await worker.runPage();

 assert.equal(denied.health.invalidOrStorageFailure,1);
 assert.equal(denied.health.discoveryAdvanced,0);
 assert.equal(denied.deleted,0);

 assert.deepEqual(discoveryMetadata(f),before);
 assert.equal(f.rows.has(base+"/pages/00002"),false);
 assert.equal(f.rows.has(target),false);
 assert.equal(f.rows.has(retryPath),false);

 // Re-enable only after a new account lease is available.
 f.rows.set(FLAG,{enabled:true});
 f.time(12000);

 const resumed=await worker.runPage();

 assert.equal(resumed.health.discoveryAdvanced,1);
 assert.equal(resumed.deleted,0);

 assert.deepEqual(
  calls,
  [null,"opaque-next","opaque-next"]
 );

 assert.deepEqual(f.rows.get(base),{
  schemaVersion:2,
  uid,
  stream:"legacy-sessions",
  revision:2,
  pageToken:null,
  scanned:2,
  status:"exhausted"
 });

 assert.deepEqual(
  f.rows.get(base+"/pages/00001"),
  before.get(base+"/pages/00001")
 );

 assert.equal(f.rows.has(target),false);
 assert.ok(f.rows.has(path+"/a"));
});


test("AD5.12d.1 acceptance disabled after lease acquisition prevents REST fetch",async t=>{

 const f=fixture();
 const opts=demoWorkerOptions(t,f);

 f.rows.delete(target);
 f.rows.set(path+"/a",{synthetic:true});

 const before=discoveryMetadata(f);

 let calls=0;
 let interrupted=false;

 t.mock.method(globalThis,"fetch",async()=>{

  calls++;

  return demoDiscoveryPage(["s1"]);
 });

 const original=opts.db.runTransaction
  .bind(opts.db);

 opts.db.runTransaction=async fn=>{

  const result=await original(fn);

  // Lease acquisition committed successfully.
  if(!interrupted&&
     result?.uid===uid&&
     typeof result.id==="string"){

   interrupted=true;

   f.rows.set(FLAG,{enabled:false});
  }

  return result;
 };

 const denied=await createAccountAcceptanceWorker(opts)
  .runPage();

 assert.equal(interrupted,true);
 assert.equal(calls,0);

 assert.equal(denied.health.invalidOrStorageFailure,1);
 assert.equal(denied.health.discoveryAdvanced,0);
 assert.equal(denied.deleted,0);

 assert.deepEqual(discoveryMetadata(f),before);
 assert.ok(f.rows.has(path+"/a"));
});


for(const demo of [false,true]){

 test(
  "AD5.12d.1 flag disabled before enqueue blocks writes, demo="+demo,
  async t=>{

   const f=fixture();

   const opts=demo
    ?demoWorkerOptions(t,f)
    :f.opts;

   f.rows.delete(target);
   f.rows.set(path+"/a",{synthetic:true});

   // A valid exhausted discovery stream, not yet enqueued.
   f.rows.set(base,{
    schemaVersion:2,
    uid,
    stream:"legacy-sessions",
    revision:1,
    pageToken:null,
    scanned:1,
    status:"exhausted"
   });

   f.rows.set(base+"/pages/00001",{
    schemaVersion:1,
    uid,
    stream:"legacy-sessions",
    revision:1,
    sessionIds:["s1"]
   });

   const before=discoveryMetadata(f);

   let interrupted=false;
   let fetches=0;

   t.mock.method(globalThis,"fetch",async()=>{

    fetches++;

    throw Error("unexpected REST fetch");
   });

   const original=opts.db.runTransaction
    .bind(opts.db);

   opts.db.runTransaction=async fn=>{

    const result=await original(fn);

    // Checkpoint.load completed with an exhausted stream.
    // Interrupt before the independent enqueue transaction.
    if(!interrupted&&
       result?.stream==="legacy-sessions"&&
       result.status==="exhausted"){

     interrupted=true;

     // Invalid flag value must also fail closed.
     f.rows.set(FLAG,{enabled:"true"});
    }

    return result;
   };

   const worker=createAccountAcceptanceWorker(opts);

   const denied=await worker.runPage();

   assert.equal(interrupted,true);
   assert.equal(fetches,0);

   assert.equal(denied.health.invalidOrStorageFailure,1);
   assert.equal(denied.health.enqueued,0);
   assert.equal(denied.health.discoveryAdvanced,0);
   assert.equal(denied.deleted,0);

   assert.deepEqual(discoveryMetadata(f),before);

   assert.equal(f.rows.has(target),false);
   assert.equal(f.rows.has(base+"/control/enqueue"),false);
   assert.equal(f.rows.has(retryPath),false);
   assert.ok(f.rows.has(path+"/a"));

   // Recovery preserves the existing discovery page.
   f.rows.set(FLAG,{enabled:true});

   f.time(11000);

   const resumed=await worker.runPage();

   assert.equal(resumed.health.enqueued,1);
   assert.equal(resumed.health.invalidOrStorageFailure,0);
   assert.equal(resumed.deleted,0);
   assert.equal(fetches,0);

   assert.deepEqual(f.rows.get(target),{
    schemaVersion:1,
    uid,
    stream:"legacy-sessions",
    sessionId:"s1"
   });

   assert.deepEqual(f.rows.get(base+"/control/enqueue"),{
    schemaVersion:1,
    uid,
    stream:"legacy-sessions",
    revision:1,
    seen:1,
    unique:1
   });

   assert.deepEqual(
    f.rows.get(base+"/pages/00001"),
    before.get(base+"/pages/00001")
   );

   assert.equal(f.rows.has(retryPath),false);
   assert.ok(f.rows.has(path+"/a"));
  }
 );
}
