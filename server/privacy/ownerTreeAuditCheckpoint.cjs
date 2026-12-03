"use strict";

// AD5.18a: durable, bounded two-pass metadata version census.
// Demo only. No source data reads, semantic replay, deletion or runtime registration.
// Matching observations are historical evidence, NOT a consistent snapshot.
const {createHash}=require("node:crypto");
const {isDeepStrictEqual:equal}=require("node:util");
const {ROOT:TRAVERSAL,MAX_TASKS,MAX_PAGES}=require("./ownerTreeTraversal.cjs");
const {createOwnerTreeAuditReplay}=require("./ownerTreeAuditReplay.cjs");
const {createAccountCleanupLease}=require("./accountCleanupLease.cjs");
const PROJECT="demo-reflect-r139";
const ROOT="_reflectAiPrivate/reflect-8fdc8/ownerTreeAuditCheckpoints";
const STREAMS=Object.freeze(["pages","tasks","identities","tokens"]);
const BATCH=25;
const exact=(v,keys)=>v!==null&&typeof v==="object"&&
 Object.getPrototypeOf(v)===Object.prototype&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const idOk=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const indexId=n=>String(n).padStart(5,"0");
function invalid(){throw Error("invalid-owner-audit-checkpoint");}
function version(s){
 const v=s?.updateTime;
 if(!v||!Number.isSafeInteger(v.seconds)||v.seconds<0||
  !Number.isInteger(v.nanoseconds)||v.nanoseconds<0||v.nanoseconds>=1000000000)invalid();
 return [v.seconds,v.nanoseconds];
}
function snapshot(s,path){
 if(typeof s?.exists!=="boolean"||s.ref?.path!==path)invalid();
}
function rowId(kind,id){
 return typeof id==="string"&&
  (kind==="pages"||kind==="tasks"?/^[0-9]{5}$/.test(id):hex(id));
}

function createOwnerTreeAuditCheckpoint({
 db,locallyEnabled=false,env=process.env,clock=Date.now,leaseMs=30000,sweepClaim=null
}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-owner-audit-checkpoint");
 if(!locallyEnabled)return null;
 function demo(){
  if(db?.projectId!==PROJECT||typeof db.doc!=="function"||
   typeof db.collection!=="function"||typeof db.runTransaction!=="function"||
   env.GCLOUD_PROJECT!==PROJECT||env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||env.GOOGLE_APPLICATION_CREDENTIALS)
   throw Error("unsafe-owner-audit-checkpoint");
 }
 demo();
 const lease=createAccountCleanupLease({
  db:{projectId:"reflect-ai-staging",doc:db.doc.bind(db),runTransaction:db.runTransaction.bind(db)},
  projectId:"reflect-ai-staging",locallyEnabled:true,clock,leaseMs,sweepClaim
 });
 function bounds(state){return [state.revision,state.tail,state.tail,state.revision];}
 function completeCount(state,i,n){return i===3?n<=state.revision:n===bounds(state)[i];}
 function validCounts(c,state){
  return Array.isArray(c)&&c.length===4&&Array.from(c).every((n,i)=>
   Number.isSafeInteger(n)&&n>=0&&n<=bounds(state)[i]);
 }
 function check(p,uid,state,anchor){
  if(!exact(p,["schemaVersion","uid","anchor","pass","stream","cursor","counts","digest","first"])||
   p.schemaVersion!==1||p.uid!==uid||!hex(p.anchor)||
   ![1,2].includes(p.pass)||!Number.isInteger(p.stream)||p.stream<0||p.stream>4||
   !validCounts(p.counts,state)||!hex(p.digest))invalid();
  if(p.anchor!==anchor)throw Error("owner-audit-checkpoint-stale");
  if(p.pass===1?p.first!==null||p.stream===4:
   !exact(p.first,["digest","counts"])||!hex(p.first.digest)||
   !validCounts(p.first.counts,state)||
   !p.first.counts.every((n,i)=>completeCount(state,i,n)))invalid();
  for(let i=0;i<4;i++){
   if(i<p.stream&&!completeCount(state,i,p.counts[i]))invalid();
   if(i>p.stream&&p.counts[i]!==0)invalid();
  }
  if(p.stream===4){
   if(p.cursor!==null||p.pass!==2||p.digest!==p.first.digest||
    !equal(p.counts,p.first.counts))invalid();
  }else{
   const n=p.counts[p.stream],kind=STREAMS[p.stream];
   if(n===0?p.cursor!==null:
    !rowId(kind,p.cursor)||n%BATCH!==0||
    (kind==="pages"&&p.cursor!==indexId(n))||
    (kind==="tasks"&&p.cursor!==indexId(n-1)))invalid();
  }
  return p;
 }
 function summary(p,status){
  return Object.freeze({status,pass:p.pass,stream:p.stream,
   rowsObserved:p.counts.reduce((a,b)=>a+b,0),
   semanticReplayVerified:false,pointInTimeVerified:false,deletionAuthorized:false});
 }
 async function runOnce(input){
  demo();
  if(!idOk(input?.uid)||!idOk(input?.id))invalid();
  const ticket=Object.freeze({uid:input.uid,id:input.id});
  const base=TRAVERSAL+"/"+ticket.uid,targetPath=ROOT+"/"+ticket.uid;
  const target=db.doc(targetPath);
  return db.runTransaction(async tx=>{
   demo();
   await lease.requireCurrent(tx,ticket);
   const stateSnap=await tx.get(db.doc(base));
   snapshot(stateSnap,base);
   if(!stateSnap.exists)throw Error("owner-tree-audit-not-ready");
   const state=stateSnap.data();
   // Reuse the independently tested terminal-state validation only.
   createOwnerTreeAuditReplay({uid:ticket.uid,state});
   const anchor=hash([ticket.uid,state.schemaVersion,state.revision,state.head,state.tail,state.status,version(stateSnap)]);
   const seed=hash(["owner-audit-version-census-v1",anchor]);
   const stored=await tx.get(target);
   snapshot(stored,targetPath);
   if(!stored.exists){
    const initial={schemaVersion:1,uid:ticket.uid,anchor,pass:1,stream:0,
     cursor:null,counts:[0,0,0,0],digest:seed,first:null};
    await lease.requireCurrent(tx,ticket);demo();
    tx.create(target,initial);
    return summary(initial,"initialized");
   }
   const p=check(stored.data(),ticket.uid,state,anchor);
   if(p.stream===4){
    await lease.requireCurrent(tx,ticket);demo();
    return summary(p,"historical-scans-matched");
   }
   const kind=STREAMS[p.stream],path=base+"/"+kind;
   let query=db.collection(path).orderBy("__name__");
   if(p.cursor!==null)query=query.startAfter(p.cursor);
   const result=await tx.get(query.limit(BATCH));
   if(!Array.isArray(result?.docs)||result.docs.length>BATCH)invalid();
   const next={...p,counts:[...p.counts]};
   let last=p.cursor;
   for(const s of result.docs){
    const id=s?.id;
    if(!rowId(kind,id)||(last!==null&&id<=last))invalid();
    snapshot(s,path+"/"+id);
    if(!s.exists)invalid();
    const n=next.counts[p.stream];
    if((kind==="pages"&&id!==indexId(n+1))||
     (kind==="tasks"&&id!==indexId(n)))invalid();
    // Metadata identity and updateTime only: no row payload access.
    next.digest=hash([next.digest,kind,id,version(s)]);
    next.counts[p.stream]++;
    if(next.counts[p.stream]>bounds(state)[p.stream])invalid();
    last=id;
   }
   if(result.docs.length===BATCH)next.cursor=last;
   else{
    if(!completeCount(state,p.stream,next.counts[p.stream]))invalid();
    next.stream++;next.cursor=null;
   }
   let status="batch-observed";
   if(next.stream===4){
    if(next.pass===1){
     next.first={digest:next.digest,counts:[...next.counts]};
     next.pass=2;next.stream=0;next.counts=[0,0,0,0];next.digest=seed;
     status="first-scan-complete";
    }else{
     if(next.digest!==next.first.digest||!equal(next.counts,next.first.counts))
      throw Error("owner-audit-checkpoint-stale");
     status="historical-scans-matched";
    }
   }
   check(next,ticket.uid,state,anchor);
   await lease.requireCurrent(tx,ticket);demo();
   tx.set(target,next);
   return summary(next,status);
  });
 }
 // Explicit internal recovery only. CAS pins the exact observed checkpoint
 // version, so a stale retry cannot reset a newer generation. No automatic
 // reset on failure, no source writes, no claim that discarded evidence was valid.
 async function restart(input,expectedVersion){
  demo();
  if(!idOk(input?.uid)||!idOk(input?.id)||
   !Array.isArray(expectedVersion)||expectedVersion.length!==2||
   !Number.isSafeInteger(expectedVersion[0])||expectedVersion[0]<0||
   !Number.isInteger(expectedVersion[1])||expectedVersion[1]<0||expectedVersion[1]>=1000000000)invalid();
  const expected=[...expectedVersion],ticket=Object.freeze({uid:input.uid,id:input.id});
  const base=TRAVERSAL+"/"+ticket.uid,targetPath=ROOT+"/"+ticket.uid,target=db.doc(targetPath);
  return db.runTransaction(async tx=>{
   demo();await lease.requireCurrent(tx,ticket);
   const stateSnap=await tx.get(db.doc(base));snapshot(stateSnap,base);
   if(!stateSnap.exists)throw Error("owner-tree-audit-not-ready");
   const state=stateSnap.data();
   createOwnerTreeAuditReplay({uid:ticket.uid,state});
   const anchor=hash([ticket.uid,state.schemaVersion,state.revision,state.head,state.tail,state.status,version(stateSnap)]);
   const stored=await tx.get(target);snapshot(stored,targetPath);
   if(!stored.exists)throw Error("owner-audit-checkpoint-not-ready");
   if(!equal(version(stored),expected))throw Error("owner-audit-checkpoint-version-conflict");
   const p=stored.data();
   // Validate the old progress envelope even when its original state version
   // is no longer available. It is discarded, never treated as verified.
   const globalCounts=counts=>Array.isArray(counts)&&counts.length===4&&Array.from(counts).every((n,i)=>
    Number.isSafeInteger(n)&&n>=0&&n<=[MAX_PAGES,MAX_TASKS,MAX_TASKS,MAX_PAGES][i]);
   if(!exact(p,["schemaVersion","uid","anchor","pass","stream","cursor","counts","digest","first"])||
    p.schemaVersion!==1||p.uid!==ticket.uid||!hex(p.anchor)||!hex(p.digest)||
    ![1,2].includes(p.pass)||!Number.isInteger(p.stream)||p.stream<0||p.stream>4||
    !globalCounts(p.counts)||
    (p.pass===1?(p.first!==null||p.stream===4):
      (!exact(p.first,["digest","counts"])||!hex(p.first.digest)||!globalCounts(p.first.counts)))||
    (p.stream===4?(p.cursor!==null||p.pass!==2||p.digest!==p.first.digest||!equal(p.counts,p.first.counts)):
      (p.cursor!==null&&!rowId(STREAMS[p.stream],p.cursor))))invalid();
   if(p.anchor===anchor)check(p,ticket.uid,state,anchor);
   const initial={schemaVersion:1,uid:ticket.uid,anchor,pass:1,stream:0,
    cursor:null,counts:[0,0,0,0],digest:hash(["owner-audit-version-census-v1",anchor]),first:null};
   await lease.requireCurrent(tx,ticket);demo();
   // Firestore can treat an identical set as a no-op; never report a new
   // generation or rely on updateTime advancement for identical content.
   if(equal(p,initial))return summary(initial,"checkpoint-current");
   tx.set(target,initial);
   return summary(initial,"checkpoint-restarted");
  });
 }
 return Object.freeze({runOnce,restart});
}
module.exports={createOwnerTreeAuditCheckpoint,ROOT,BATCH};
