"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHash}=require("node:crypto");
const {createOwnerTreeAuditReplay}=require("./ownerTreeAuditReplay.cjs");
const {replayOwnerTreeMetadata}=require("./ownerTreeAudit.cjs");
const {MAX_PAGES,MAX_TASKS}=require("./ownerTreeTraversal.cjs");
const {LIMIT}=require("./ownerTreePageAdapter.cjs");
const uid="fixture-stream-owner";
const roots=["owner","attempts","grants"];
const id=n=>String(n).padStart(5,"0");
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const clone=v=>structuredClone(v);
const denied=/invalid-owner-tree-stream-audit/;

// Independent synthetic FIFO fixture, with continuation tokens on wide collections.
function fixture(width=3){
 const tasks=new Map(),pages=new Map(),identities=new Map(),tokens=new Map(),queue=[];
 function add(root,path){
  const identity={schemaVersion:1,uid,index:queue.length,root,relativePath:path};
  const task={...identity,pageToken:null};
  queue.push(task);tasks.set(id(task.index),task);
  identities.set(hash([root,path]),identity);
 }
 for(const root of roots)add(root,[]);
 for(let head=0;head<queue.length;head++){
  const t=queue[head];
  const children=t.root==="owner"&&t.relativePath.length===0?["goals"]:
   t.root==="owner"&&t.relativePath.length===1?
    Array.from({length:width},(_,i)=>"g"+i):[];
  let offset=0;
  do{
   const ids=children.slice(offset,offset+LIMIT);
   const next=offset+LIMIT<children.length?"page-"+(offset+LIMIT):null;
   const revision=pages.size+1;
   pages.set(id(revision),{schemaVersion:1,uid,revision,taskIndex:head,
    root:t.root,relativePath:[...t.relativePath],
    kind:t.relativePath.length%2===0?"collections":"documents",
    pageToken:t.pageToken,ids,nextPageToken:next});
   for(const child of ids)add(t.root,[...t.relativePath,child]);
   if(next!==null){
    tokens.set(hash([head,next]),{schemaVersion:1,uid,index:head,tokenDigest:hash(next)});
    t.pageToken=next;
   }
   offset+=LIMIT;
  }while(offset<children.length);
 }
 const state={schemaVersion:1,uid,revision:pages.size,head:tasks.size,
  tail:tasks.size,status:"traversal-exhausted"};
 return {uid,state,tasks,pages,identities,tokens};
}
function begin(f){return createOwnerTreeAuditReplay({uid,state:f.state});}
function pages(r,f){for(const [id,value] of f.pages)r.acceptPage(id,value);r.sealPages();}
function rows(r,f){for(const k of ["tasks","identities","tokens"])for(const [id,value] of f[k])r.acceptMetadata(k,id,value);}
function run(f){const r=begin(f);pages(r,f);rows(r,f);return r.finish();}

test("AD5.17a streamed replay matches existing independent replay for small inventory",()=>{
 const f=fixture(32),old=replayOwnerTreeMetadata(f),result=run(f);
 for(const k of ["taskCount","pageCount","tokenCount","collectionCount"])
  assert.equal(result[k],old[k]);
 assert.equal(result.documentCount,old.documents.length);
 for(const [k,n] of Object.entries(result.dispositions))
  assert.equal(n,old.documents.filter(d=>d.disposition===k).length);
 assert.equal(result.pointInTimeVerified,false);assert.equal(result.deletionAuthorized,false);
 assert.ok(!JSON.stringify(result).includes(uid));
});
test("AD5.17a accepts inventory above previous audit cap without relaxing old gate",()=>{
 const f=fixture(250);
 assert.throws(()=>replayOwnerTreeMetadata(f),/owner-tree-audit-limit/);
 const result=run(f);
 assert.equal(result.taskCount,254);assert.equal(result.pageCount,263);
 assert.equal(result.documentCount,253);assert.equal(result.tokenCount,9);
 assert.equal(result.dispositions["delete-candidate"],250);
});
test("AD5.17a invalid terminal state or traversal cap denied",()=>{
 const f=fixture();
 for(const change of [{uid:"foreign"},{status:"pending"},{revision:MAX_PAGES+1},{tail:MAX_TASKS+1},{head:1}]){
  assert.throws(()=>begin({...f,state:{...f.state,...change}}),denied);
 }
});
test("AD5.17a out-of-order, foreign and malformed pages poison replay",()=>{
 const f=fixture(),first=f.pages.get(id(1));
 for(const [key,value] of [[id(2),first],[id(1),{...first,uid:"foreign"}],[id(1),{...first,ids:["bad/path"]}]]){
  const r=begin(f);assert.throws(()=>r.acceptPage(key,value),denied);
  assert.throws(()=>r.acceptPage(id(1),first),denied);
 }
});
test("AD5.17a duplicate identities and cyclic continuation denied",()=>{
 const f=fixture(60);
 for(const mutation of [
  p=>({...p,ids:[...p.ids.slice(0,-1),p.ids[0]]}),
  p=>({...p,nextPageToken:p.pageToken})
 ]){
  const r=begin(f);
  for(const [key,p] of f.pages){
   if(p.pageToken!==null){assert.throws(()=>r.acceptPage(key,mutation(p)),denied);break;}
   r.acceptPage(key,p);
  }
 }
});
test("AD5.17a incomplete pages and metadata denied",()=>{
 const f=fixture(32),r=begin(f);r.acceptPage(id(1),f.pages.get(id(1)));
 assert.throws(()=>r.sealPages(),denied);assert.throws(()=>r.finish(),denied);
 const s=begin(f);pages(s,f);
 for(const [key,value] of f.tasks)s.acceptMetadata("tasks",key,value);
 assert.throws(()=>s.finish(),denied);
});
test("AD5.17a foreign, extra, duplicate and tampered metadata denied",()=>{
 const f=fixture(32),key=id(0),value=f.tasks.get(key);
 for(const operation of [
  r=>r.acceptMetadata("tasks",key,{...value,uid:"foreign"}),
  r=>r.acceptMetadata("tasks",id(999),value),
  r=>{r.acceptMetadata("tasks",key,value);r.acceptMetadata("tasks",key,value);},
  r=>r.acceptMetadata("other",key,value),
  r=>r.acceptMetadata("tasks",key,{...value,extra:true})
 ]){
  const r=begin(f);pages(r,f);assert.throws(()=>operation(r),denied);
  assert.throws(()=>r.finish(),denied);
 }
});
test("AD5.17a state input copied, summary frozen, no second completion",()=>{
 const f=fixture(),state=clone(f.state),r=begin({...f,state});
 state.tail=999;pages(r,f);rows(r,f);
 const result=r.finish();
 assert.equal(result.taskCount,f.tasks.size);
 assert.ok(Object.isFrozen(result)&&Object.isFrozen(result.dispositions));
 assert.throws(()=>r.finish(),denied);
});
