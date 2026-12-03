"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createOwnerTreeAuditCheckpoint,ROOT,BATCH}=require("./ownerTreeAuditCheckpoint.cjs");
const {ROOT:TRAVERSAL}=require("./ownerTreeTraversal.cjs");
const {ROOT:LEASES,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const uid="fixture-census-owner",project="demo-reflect-r139";
const base=TRAVERSAL+"/"+uid,target=ROOT+"/"+uid;
const hash=v=>createHash("sha256").update(String(v)).digest("hex");
const env={GCLOUD_PROJECT:project,FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",REFLECT_R139_EMULATOR:"1"};
const id=n=>String(n).padStart(5,"0");
function fixture(n=254){
 const rows=new Map();
 let serial=0,now=10000,queue=Promise.resolve(),rollback=false,hook=null;
 let queries=0,maxQuery=0,writes=0;
 function put(path,data){rows.set(path,{data:structuredClone(data),updateTime:{seconds:100,nanoseconds:++serial}});}
 put(CLEANUP,{enabled:true});
 put(MARKERS+"/"+uid,{schemaVersion:1,uid,revokedAtMs:1000});
 put(JOBS+"/"+uid,{schemaVersion:1,uid,status:"drained",createdAtMs:1000,drainedAtMs:2000});
 const ticket={uid,id:"fixture-lease"};
 put(LEASES+"/"+uid,{schemaVersion:1,uid,id:ticket.id,issuedAtMs:10000,expiresAtMs:11000});
 put(base,{schemaVersion:1,uid,revision:n,head:n,tail:n,status:"traversal-exhausted"});
 // Deliberately opaque payloads: this gate checks versions, not semantic validity.
 for(let i=0;i<n;i++){
  put(base+"/pages/"+id(i+1),{opaque:true});
  put(base+"/tasks/"+id(i),{opaque:true});
  put(base+"/identities/"+hash(i),{opaque:true});
 }
 for(let i=0;i<3;i++)put(base+"/tokens/"+hash(i),{opaque:true});
 function snap(path,metadata=false){
  const row=rows.get(path);
  return {exists:!!row,id:path.split("/").at(-1),ref:{path},updateTime:row?.updateTime,
   data(){if(metadata)throw Error("metadata payload read forbidden");return structuredClone(row?.data);}};
 }
 const db={projectId:project,doc:path=>({path}),
  collection:path=>({orderBy(field){
   assert.equal(field,"__name__");
   const q={path,query:true,cursor:null,startAfter(cursor){this.cursor=cursor;return this;},
    limit(n){this.n=n;return this;}};return q;
  }}),
  runTransaction(fn){
   const work=queue.then(async()=>{
    let pending=null;
    const result=await fn({
     async get(ref){
      assert.equal(pending,null);
      if(!ref.query)return snap(ref.path);
      assert.equal(ref.n,BATCH);queries++;
      const prefix=ref.path+"/";
      const paths=[...rows.keys()].filter(p=>p.startsWith(prefix)&&
       !p.slice(prefix.length).includes("/")&&
       (ref.cursor===null||p.slice(prefix.length)>ref.cursor)).sort().slice(0,ref.n);
      maxQuery=Math.max(maxQuery,paths.length);
      if(hook)await hook();
      return {docs:paths.map(p=>snap(p,true))};
     },
     create(ref,data){assert.equal(ref.path,target);assert.ok(!rows.has(target));pending=data;},
     set(ref,data){assert.equal(ref.path,target);assert.ok(rows.has(target));pending=data;},
     update(){throw Error("unexpected update");},delete(){throw Error("unexpected delete");}
    });
    if(pending){if(rollback)throw Error("synthetic rollback");put(target,pending);writes++;}
    return result;
   });
   queue=work.catch(()=>{});return work;
  }};
 const make=(extra={})=>createOwnerTreeAuditCheckpoint({db,locallyEnabled:true,env:{...env},clock:()=>now,leaseMs:1000,...extra});
 return {rows,put,make,ticket,db,queries:()=>queries,maxQuery:()=>maxQuery,writes:()=>writes,
  rollback:v=>{rollback=v;},hook:v=>{hook=v;},time:v=>{now=v;}};
}
async function until(f,status,max=200){
 for(let i=0;i<max;i++){
  // Fresh factory per invocation simulates process restart.
  const before=f.queries(),result=await f.make().runOnce(f.ticket);
  assert.ok(f.queries()-before<=1);
  if(result.status===status)return result;
 }
 throw Error("fixture did not finish");
}
test("AD5.18a default off and strict demo binding",()=>{
 const f=fixture(3);
 assert.equal(createOwnerTreeAuditCheckpoint(),null);
 assert.throws(()=>f.make({db:{...f.db,projectId:"reflect-ai-staging"}}),/unsafe-owner-audit-checkpoint/);
 assert.throws(()=>f.make({env:{...env,GOOGLE_APPLICATION_CREDENTIALS:"fixture"}}),/unsafe-owner-audit-checkpoint/);
 assert.equal(f.queries(),0);
});
test("AD5.18a durable two-pass census above old cap, restart and exact read bound",async()=>{
 const f=fixture(),before=structuredClone(f.rows);
 const result=await until(f,"historical-scans-matched");
 assert.deepEqual(result,{status:"historical-scans-matched",pass:2,stream:4,rowsObserved:765,
  semanticReplayVerified:false,pointInTimeVerified:false,deletionAuthorized:false});
 assert.equal(f.maxQuery(),BATCH);
 assert.ok(!JSON.stringify(result).includes(uid));
 for(const [path,value] of before)assert.deepEqual(f.rows.get(path),value);
 const saved=structuredClone(f.rows),writes=f.writes();
 assert.deepEqual(await f.make().runOnce(f.ticket),result);
 assert.deepEqual(f.rows,saved);assert.equal(f.writes(),writes);
});
test("AD5.18a exact full page requires terminal empty query",async()=>{
 const f=fixture(BATCH);
 await f.make().runOnce(f.ticket);
 await f.make().runOnce(f.ticket);
 assert.equal(f.rows.get(target).data.stream,0);
 assert.equal(f.rows.get(target).data.cursor,id(BATCH));
 await f.make().runOnce(f.ticket);
 assert.equal(f.rows.get(target).data.stream,1);
});
test("AD5.18a changed row version between passes rejected without overwrite",async()=>{
 const f=fixture(30);
 await until(f,"first-scan-complete");
 f.put(base+"/tasks/"+id(0),{opaque:true});
 await assert.rejects(until(f,"historical-scans-matched"),/owner-audit-checkpoint-stale/);
 const saved=structuredClone(f.rows);
 await assert.rejects(f.make().runOnce(f.ticket),/owner-audit-checkpoint-stale/);
 assert.deepEqual(f.rows,saved);
});
test("AD5.18a state rewrite invalidates checkpoint even with identical content",async()=>{
 const f=fixture(3);
 await f.make().runOnce(f.ticket);
 f.put(base,f.rows.get(base).data);
 const saved=structuredClone(f.rows);
 await assert.rejects(f.make().runOnce(f.ticket),/owner-audit-checkpoint-stale/);
 assert.deepEqual(f.rows,saved);
});
test("AD5.18a missing and extra records fail closed",async()=>{
 for(const mutate of [f=>f.rows.delete(base+"/pages/"+id(2)),f=>f.put(base+"/pages/"+id(4),{opaque:true})]){
  const f=fixture(3);mutate(f);
  await f.make().runOnce(f.ticket);const saved=structuredClone(f.rows);
  await assert.rejects(f.make().runOnce(f.ticket),/invalid-owner-audit-checkpoint/);
  assert.deepEqual(f.rows,saved);
 }
});
test("AD5.18a transactional rollback and concurrent invocation preserve cursor",async()=>{
 const f=fixture(30);
 f.rollback(true);await assert.rejects(f.make().runOnce(f.ticket),/synthetic rollback/);
 assert.ok(!f.rows.has(target));f.rollback(false);
 await f.make().runOnce(f.ticket);
 f.rollback(true);const saved=structuredClone(f.rows);
 await assert.rejects(f.make().runOnce(f.ticket),/synthetic rollback/);
 assert.deepEqual(f.rows,saved);f.rollback(false);
 await Promise.all([f.make().runOnce(f.ticket),f.make().runOnce(f.ticket)]);
 assert.equal(f.rows.get(target).data.stream,1);
 assert.equal(f.rows.get(target).data.counts[0],30);
});
test("AD5.18a flag or lease loss during batch prevents checkpoint advance",async()=>{
 for(const lose of [f=>f.put(CLEANUP,{enabled:false}),f=>f.time(11000),
  f=>f.put(ADMISSIONS+"/"+uid,{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]})]){
  const f=fixture(3);await f.make().runOnce(f.ticket);
  const saved=structuredClone(f.rows.get(target));
  f.hook(()=>lose(f));
  await assert.rejects(f.make().runOnce(f.ticket),/cleanup-unavailable|cleanup-lease-lost|provider-drain-pending/);
  assert.deepEqual(f.rows.get(target),saved);
 }
});
test("AD5.18a malformed checkpoint and foreign ticket denied",async()=>{
 const f=fixture(3);
 await f.make().runOnce(f.ticket);
 f.put(target,{...f.rows.get(target).data,stream:7});
 const saved=structuredClone(f.rows);
 await assert.rejects(f.make().runOnce(f.ticket),/invalid-owner-audit-checkpoint/);
 await assert.rejects(f.make().runOnce({...f.ticket,uid:"foreign"}));
 assert.deepEqual(f.rows,saved);
});

const checkpointVersion=f=>{
 const v=f.rows.get(target).updateTime;return [v.seconds,v.nanoseconds];
};
test("AD5.20a explicit CAS restart after traversal version change",async()=>{
 const f=fixture(3);
 await until(f,"historical-scans-matched");
 const old=checkpointVersion(f);
 f.put(base,f.rows.get(base).data);
 await assert.rejects(f.make().runOnce(f.ticket),/owner-audit-checkpoint-stale/);
 const before=structuredClone(f.rows),q=f.queries();
 const restarted=await f.make().restart(f.ticket,old);
 assert.equal(restarted.status,"checkpoint-restarted");
 assert.equal(restarted.rowsObserved,0);assert.equal(restarted.deletionAuthorized,false);
 assert.equal(f.queries(),q);assert.notDeepEqual(checkpointVersion(f),old);
 for(const [path,row] of before)if(path!==target)assert.deepEqual(f.rows.get(path),row);
 assert.equal((await until(f,"historical-scans-matched")).status,"historical-scans-matched");
 await assert.rejects(f.make().restart(f.ticket,old),/owner-audit-checkpoint-version-conflict/);
});
test("AD5.20a restart recovers from row-version mismatch without accepting stale evidence",async()=>{
 const f=fixture(30);
 await until(f,"first-scan-complete");
 f.put(base+"/tasks/"+id(0),{opaque:true});
 await assert.rejects(until(f,"historical-scans-matched"),/owner-audit-checkpoint-stale/);
 await f.make().restart(f.ticket,checkpointVersion(f));
 assert.equal((await until(f,"historical-scans-matched")).rowsObserved,93);
});
test("AD5.20a checkpoint restart rollback and concurrent CAS",async()=>{
 const f=fixture(3);await f.make().runOnce(f.ticket);
 const initial=structuredClone(f.rows);
 assert.equal((await f.make().restart(f.ticket,checkpointVersion(f))).status,"checkpoint-current");
 assert.deepEqual(f.rows,initial);
 await f.make().runOnce(f.ticket);
 const old=checkpointVersion(f),before=structuredClone(f.rows);
 f.rollback(true);await assert.rejects(f.make().restart(f.ticket,old),/synthetic rollback/);
 assert.deepEqual(f.rows,before);f.rollback(false);
 const results=await Promise.allSettled([f.make().restart(f.ticket,old),f.make().restart(f.ticket,old)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.match(results.find(x=>x.status==="rejected").reason.message,/version-conflict/);
});
test("AD5.20a checkpoint restart rejects missing, malformed and foreign evidence or lost lease",async()=>{
 const f=fixture(3);
 await assert.rejects(f.make().restart(f.ticket,[100,1]),/owner-audit-checkpoint-not-ready/);
 await f.make().runOnce(f.ticket);
 await assert.rejects(f.make().restart(f.ticket,[100,-1]),/invalid-owner-audit-checkpoint/);
 f.put(target,{...f.rows.get(target).data,uid:"foreign"});
 const saved=structuredClone(f.rows);
 await assert.rejects(f.make().restart(f.ticket,checkpointVersion(f)),/invalid-owner-audit-checkpoint/);
 assert.deepEqual(f.rows,saved);
 f.time(11000);
 await assert.rejects(f.make().restart(f.ticket,checkpointVersion(f)),/cleanup-lease-lost/);
 assert.deepEqual(f.rows,saved);
});
