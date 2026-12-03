"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createOwnerTreeBoundReplay}=require("./ownerTreeBoundReplay.cjs");
const {createOwnerTreeAuditCheckpoint,ROOT:CHECKPOINTS,BATCH}=require("./ownerTreeAuditCheckpoint.cjs");
const {ROOT:TRAVERSAL}=require("./ownerTreeTraversal.cjs");
const {ROOT:LEASES,FLAG:CLEANUP}=require("./accountCleanupLease.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const uid="bound-fixture",project="demo-reflect-r139",base=TRAVERSAL+"/"+uid,target=CHECKPOINTS+"/"+uid;
const env={GCLOUD_PROJECT:project,FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",REFLECT_R139_EMULATOR:"1"};
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const id=n=>String(n).padStart(5,"0");
const clone=structuredClone;
function fixture(width=30){
 const rows=new Map(),queue=[];
 let serial=0,now=10000,queryCount=0,maxRows=0,hook=null,retry=false;
 function put(path,data){rows.set(path,{data:clone(data),updateTime:{seconds:100,nanoseconds:++serial}});}
 put(CLEANUP,{enabled:true});
 put(MARKERS+"/"+uid,{schemaVersion:1,uid,revokedAtMs:1000});
 put(JOBS+"/"+uid,{schemaVersion:1,uid,createdAtMs:1000,status:"drained",drainedAtMs:2000});
 const ticket={uid,id:"fixture-lease"};
 put(LEASES+"/"+uid,{schemaVersion:1,uid,id:ticket.id,issuedAtMs:10000,expiresAtMs:11000});
 function add(root,path){
  const identity={schemaVersion:1,uid,index:queue.length,root,relativePath:path};
  queue.push({...identity,pageToken:null});put(base+"/identities/"+hash([root,path]),identity);
 }
 for(const root of ["owner","attempts","grants"])add(root,[]);
 let revision=0;
 for(let head=0;head<queue.length;head++){
  const task=queue[head];
  const children=task.root==="owner"&&task.relativePath.length===0?["goals"]:
   task.root==="owner"&&task.relativePath.length===1?
    Array.from({length:width},(_,i)=>"g"+i):[];
  let offset=0;
  do{
   const ids=children.slice(offset,offset+25),next=offset+25<children.length?"page-"+(offset+25):null;
   revision++;
   put(base+"/pages/"+id(revision),{schemaVersion:1,uid,revision,taskIndex:head,
    root:task.root,relativePath:task.relativePath,kind:task.relativePath.length%2===0?"collections":"documents",
    pageToken:task.pageToken,ids,nextPageToken:next});
   for(const child of ids)add(task.root,[...task.relativePath,child]);
   if(next!==null){
    put(base+"/tokens/"+hash([head,next]),{schemaVersion:1,uid,index:head,tokenDigest:hash(next)});
    task.pageToken=next;
   }
   offset+=25;
  }while(offset<children.length);
  put(base+"/tasks/"+id(head),task);
 }
 put(base,{schemaVersion:1,uid,revision,head:queue.length,tail:queue.length,status:"traversal-exhausted"});
 function snap(path){
  const row=rows.get(path);
  return {id:path.split("/").at(-1),exists:!!row,ref:{path},updateTime:row&&clone(row.updateTime),
   data:()=>clone(row?.data)};
 }
 const db={projectId:project,
  doc(path){
   assert.ok(path===base||path===target||path===CLEANUP||
    [MARKERS,JOBS,ADMISSIONS,LEASES].some(root=>path===root+"/"+uid));
   return {path};
  },
  collection(path){
   assert.ok(["pages","tasks","identities","tokens"].some(k=>path===base+"/"+k));
   return {orderBy(field){assert.equal(field,"__name__");return {query:true,path,cursor:null,
    startAfter(v){this.cursor=v;return this;},limit(n){this.n=n;return this;}};}};
  },
  async runTransaction(fn){
   async function attempt(){
    let write=null,queries=0;
    const result=await fn({
     async get(ref){
      assert.equal(write,null);
      if(!ref.query)return snap(ref.path);
      assert.equal(++queries,1);assert.equal(ref.n,BATCH);
      queryCount++;
      const prefix=ref.path+"/";
      const paths=[...rows.keys()].filter(p=>p.startsWith(prefix)&&!p.slice(prefix.length).includes("/")&&
       (ref.cursor===null||p.slice(prefix.length)>ref.cursor)).sort().slice(0,ref.n);
      const docs=paths.map(snap);maxRows=Math.max(maxRows,docs.length);
      if(hook)await hook(ref);
      return {docs};
     },
     create(ref,data){assert.equal(ref.path,target);assert.ok(!rows.has(target));write=data;},
     set(ref,data){assert.equal(ref.path,target);write=data;},
     delete(){throw Error("unexpected delete");},update(){throw Error("unexpected update");}
    });
    return {result,write};
   }
   if(retry)await attempt(); // discarded callback result, simulates SDK retry
   const {result,write}=await attempt();
   if(write)put(target,write);
   return result;
  }};
 const opts={db,locallyEnabled:true,env,clock:()=>now,leaseMs:1000};
 const make=extra=>createOwnerTreeBoundReplay({...opts,...extra});
 async function census(){
  const api=createOwnerTreeAuditCheckpoint(opts);
  for(let i=0;i<200;i++)if((await api.runOnce(ticket)).status==="historical-scans-matched")return;
  throw Error("census not complete");
 }
 return {rows,put,ticket,make,census,db,maxRows:()=>maxRows,queries:()=>queryCount,
  hook:v=>{hook=v;},retry:v=>{retry=v;},time:v=>{now=v;}};
}
test("AD5.19a default off and demo guards",()=>{
 const f=fixture();
 assert.equal(createOwnerTreeBoundReplay(),null);
 assert.throws(()=>f.make({db:{...f.db,projectId:"reflect-ai-staging"}}),/unsafe-owner-bound-replay/);
 assert.throws(()=>f.make({env:{...env,GOOGLE_APPLICATION_CREDENTIALS:"fixture"}}),/unsafe-owner-bound-replay/);
 assert.equal(f.queries(),0);
});
test("AD5.19a completed census plus semantic replay above old cap, read-only",async()=>{
 const f=fixture(250);await f.census();const before=clone(f.rows);
 const result=await f.make().verify(f.ticket);
 assert.equal(result.status,"version-bound-metadata-replayed");
 assert.equal(result.taskCount,254);assert.equal(result.pageCount,263);
 assert.equal(result.tokenCount,9);assert.equal(result.documentCount,253);
 assert.equal(result.rowsObserved,780);assert.equal(result.batches,34);
 assert.equal(result.dispositions["delete-candidate"],250);
 assert.equal(result.metadataVersionMatch,true);assert.equal(result.semanticReplayVerified,true);
 assert.equal(result.pointInTimeVerified,false);assert.equal(result.deletionAuthorized,false);
 assert.equal(f.maxRows(),25);assert.ok(!JSON.stringify(result).includes(uid));
 assert.deepEqual(f.rows,before);assert.deepEqual(await f.make().verify(f.ticket),result);
});
test("AD5.19a missing, unfinished or corrupt census denied",async()=>{
 const f=fixture(3);
 await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-not-ready/);
 await createOwnerTreeAuditCheckpoint({db:f.db,locallyEnabled:true,env,clock:()=>10000,leaseMs:1000}).runOnce(f.ticket);
 await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-not-ready/);
 await f.census();f.put(target,{...f.rows.get(target).data,counts:[1,1,1,1]});
 await assert.rejects(f.make().verify(f.ticket),/invalid-owner-bound-replay/);
});
test("AD5.19a matching version census alone cannot certify corrupt semantic rows",async()=>{
 const f=fixture(3);const path=base+"/pages/"+id(1);
 f.put(path,{...f.rows.get(path).data,uid:"foreign"});
 await f.census();const saved=clone(f.rows);
 await assert.rejects(f.make().verify(f.ticket),/invalid-owner-tree-stream-audit/);
 assert.deepEqual(f.rows,saved);
});
test("AD5.19a semantically identical rewrite after census denied by digest",async()=>{
 const f=fixture();await f.census();const path=base+"/tasks/"+id(0);
 f.put(path,f.rows.get(path).data);const saved=clone(f.rows);
 await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-stale/);
 assert.deepEqual(f.rows,saved);
});
test("AD5.19a state or checkpoint rewrite between batches invalidates pinned evidence",async()=>{
 for(const path of [base,target]){
  const f=fixture();await f.census();let once=false;
  f.hook(()=>{if(!once){once=true;f.put(path,f.rows.get(path).data);}});
  await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-stale/);
 }
});
test("AD5.19a extra or missing metadata denied",async()=>{
 for(const change of [
  f=>f.put(base+"/tokens/"+hash("extra"),{opaque:true}),
  f=>f.rows.delete(base+"/identities/"+hash(["owner",[]]))
 ]){
  const f=fixture();await f.census();change(f);
  await assert.rejects(f.make().verify(f.ticket),/owner-bound-replay-stale|invalid-owner-tree-stream-audit/);
 }
});
test("AD5.19a transaction retries never duplicate semantic replay input",async()=>{
 const f=fixture();await f.census();const before=clone(f.rows);
 const expected=await f.make().verify(f.ticket);f.retry(true);
 assert.deepEqual(await f.make().verify(f.ticket),expected);
 assert.deepEqual(f.rows,before);
});
test("AD5.19a lease, flag and drain loss during batch deny result",async()=>{
 for(const lose of [f=>f.time(11000),f=>f.put(CLEANUP,{enabled:false}),
  f=>f.put(ADMISSIONS+"/"+uid,{schemaVersion:1,active:[{id:"pending",admittedAtMs:1000}]})]){
  const f=fixture();await f.census();const saved=clone(f.rows.get(target));
  f.hook(()=>lose(f));
  await assert.rejects(f.make().verify(f.ticket),/cleanup-lease-lost|cleanup-unavailable|provider-drain-pending/);
  assert.deepEqual(f.rows.get(target),saved);
 }
});
