"use strict";

// AD5.19a: bind a fresh semantic replay to a completed version census.
// Demo-only read-only verifier. Historical observation, NOT a snapshot,
// persisted semantic frontier, completeness proof, or deletion authority.
const {createHash}=require("node:crypto");
const {isDeepStrictEqual:equal}=require("node:util");
const {ROOT:TRAVERSAL}=require("./ownerTreeTraversal.cjs");
const {ROOT:CHECKPOINTS,BATCH}=require("./ownerTreeAuditCheckpoint.cjs");
const {createOwnerTreeAuditReplay}=require("./ownerTreeAuditReplay.cjs");
const {createAccountCleanupLease}=require("./accountCleanupLease.cjs");
const {classifyOwnerDocument,DISPOSITIONS}=require("./ownerTreeDisposition.cjs");
const SOURCE_ROOTS=Object.freeze({
 owner:"artifacts/reflect-8fdc8/users",
 attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners",
 grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants"
});
const PROJECT="demo-reflect-r139";
const STREAMS=Object.freeze(["pages","tasks","identities","tokens"]);
const exact=(v,keys)=>v!==null&&typeof v==="object"&&
 Object.getPrototypeOf(v)===Object.prototype&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const hex=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const validId=v=>typeof v==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(v);
function invalid(){throw Error("invalid-owner-bound-replay");}
function stale(){throw Error("owner-bound-replay-stale");}
function version(s){
 const v=s?.updateTime;
 if(!v||!Number.isSafeInteger(v.seconds)||v.seconds<0||
  !Number.isInteger(v.nanoseconds)||v.nanoseconds<0||v.nanoseconds>=1000000000)invalid();
 return [v.seconds,v.nanoseconds];
}
function requireSnapshot(s,path){
 if(typeof s?.exists!=="boolean"||s.ref?.path!==path)invalid();
 if(!s.exists)throw Error("owner-bound-replay-not-ready");
}
function anchorOf(uid,state,stamp){
 return hash([uid,state.schemaVersion,state.revision,state.head,state.tail,state.status,stamp]);
}

function createOwnerTreeBoundReplay({
 db,locallyEnabled=false,env=process.env,clock=Date.now,leaseMs=30000,sweepClaim=null
}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-owner-bound-replay");
 if(!locallyEnabled)return null;
 function demo(){
  if(db?.projectId!==PROJECT||typeof db.doc!=="function"||
   typeof db.collection!=="function"||typeof db.runTransaction!=="function"||
   env.GCLOUD_PROJECT!==PROJECT||env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||env.GOOGLE_APPLICATION_CREDENTIALS)
   throw Error("unsafe-owner-bound-replay");
 }
 demo();
 const lease=createAccountCleanupLease({
  db:{projectId:"reflect-ai-staging",doc:db.doc.bind(db),runTransaction:db.runTransaction.bind(db)},
  projectId:"reflect-ai-staging",locallyEnabled:true,clock,leaseMs,sweepClaim
 });

 async function run(input,observeSources){
  demo();
  if(!validId(input?.uid)||!validId(input?.id))invalid();
  const ticket=Object.freeze({uid:input.uid,id:input.id});
  const base=TRAVERSAL+"/"+ticket.uid,checkpoint=CHECKPOINTS+"/"+ticket.uid;

  async function readAnchor(tx){
   const s=await tx.get(db.doc(base));requireSnapshot(s,base);
   const state=s.data();
   createOwnerTreeAuditReplay({uid:ticket.uid,state});
   const stateVersion=version(s),anchor=anchorOf(ticket.uid,state,stateVersion);
   const c=await tx.get(db.doc(checkpoint));requireSnapshot(c,checkpoint);
   const p=c.data();
   if(!exact(p,["schemaVersion","uid","anchor","pass","stream","cursor","counts","digest","first"])||
    p.schemaVersion!==1||p.uid!==ticket.uid||!hex(p.anchor)||!hex(p.digest))invalid();
   if(p.anchor!==anchor)stale();
   if(p.pass!==2||p.stream!==4||p.cursor!==null)throw Error("owner-bound-replay-not-ready");
   if(!Array.isArray(p.counts)||p.counts.length!==4||
    !Array.from(p.counts).every(n=>Number.isSafeInteger(n)&&n>=0)||
    p.counts[0]!==state.revision||p.counts[1]!==state.tail||p.counts[2]!==state.tail||
    p.counts[3]>state.revision||
    !exact(p.first,["digest","counts"])||p.first.digest!==p.digest||
    !equal(p.first.counts,p.counts))invalid();
   return {state:structuredClone(state),stateVersion,checkpointVersion:version(c),
    anchor,digest:p.digest,counts:[...p.counts]};
  }
  async function guardedRead(expected,read){
   return db.runTransaction(async tx=>{
    demo();await lease.requireCurrent(tx,ticket);
    const current=await readAnchor(tx);
    if(expected&&!equal(current,expected))stale();
    const result=await read(tx,current);
    await lease.requireCurrent(tx,ticket);demo();
    return result;
   });
  }

  const pinned=await guardedRead(null,async(_tx,current)=>current);
  const replay=createOwnerTreeAuditReplay({uid:ticket.uid,state:pinned.state});
  let digest=hash(["owner-audit-version-census-v1",pinned.anchor]);
  let batches=0;
  const documents=[];
  for(let i=0;i<STREAMS.length;i++){
   const kind=STREAMS[i],path=base+"/"+kind,expected=pinned.counts[i];
   let cursor=null,count=0;
   // Includes terminal empty query for a full final page; no unbounded loops.
   const limit=Math.floor(expected/BATCH)+1;
   let exhausted=false;
   for(let k=0;k<limit;k++){
    const rows=await guardedRead(pinned,async tx=>{
     let query=db.collection(path).orderBy("__name__");
     if(cursor!==null)query=query.startAfter(cursor);
     const result=await tx.get(query.limit(BATCH));
     if(!Array.isArray(result?.docs)||result.docs.length>BATCH)invalid();
     let last=cursor;
     return result.docs.map(s=>{
      const id=s?.id;
      if(typeof id!=="string"||
       !(i<2?/^[0-9]{5}$/.test(id):hex(id))||
       (last!==null&&id<=last))invalid();
      requireSnapshot(s,path+"/"+id);last=id;
      return {id,version:version(s),data:structuredClone(s.data())};
     });
    });
    // Side effects on the in-memory replay happen only after the transaction
    // resolves successfully, never inside a retryable transaction callback.
    batches++;
    for(const row of rows){
     if(++count>expected)stale();
     digest=hash([digest,kind,row.id,row.version]);
     if(i===0)replay.acceptPage(row.id,row.data);
     else{
      replay.acceptMetadata(kind,row.id,row.data);
      // Only exact independently reconstructed task rows may contribute.
      // No source read until ALL metadata has passed digest and semantic checks.
      if(observeSources&&kind==="tasks"&&row.data.relativePath.length%2===0){
       const {root,relativePath}=row.data;
       const disposition=classifyOwnerDocument({root,relativePath});
       documents.push({root,relativePath:[...relativePath],disposition});
      }
     }
     cursor=row.id;
    }
    if(rows.length<BATCH){exhausted=true;break;}
   }
   if(!exhausted||count!==expected)stale();
   if(i===0)replay.sealPages();
  }
  if(digest!==pinned.digest)stale();
  const semantic=replay.finish();
  if(semantic.taskCount!==pinned.counts[1]||
   semantic.pageCount!==pinned.counts[0]||
   semantic.tokenCount!==pinned.counts[3])invalid();
  await guardedRead(pinned,async()=>true);
  if(observeSources){
   if(documents.length!==semantic.documentCount)invalid();
   const inventory=Object.fromEntries(DISPOSITIONS.map(k=>[k,0]));
   for(const doc of documents)inventory[doc.disposition]++;
   if(!equal(inventory,semantic.dispositions))invalid();

   // Two independent historical scans. No per-document evidence stored or
   // returned; no source payload access. A later mutation or transient
   // insert/delete may escape detection. Not an atomic snapshot.
   async function scan(){
    let sourceDigest=hash(["owner-source-observations-v1",pinned.anchor,
     pinned.digest,pinned.checkpointVersion]);
    const counts=Object.fromEntries(DISPOSITIONS.map(k=>[k,{present:0,absent:0}]));
    let sourceBatches=0;
    for(let offset=0;offset<documents.length;offset+=BATCH){
     const batch=documents.slice(offset,offset+BATCH);
     const observations=await guardedRead(pinned,async tx=>{
      const values=[];
      for(const doc of batch){
       const path=[SOURCE_ROOTS[doc.root],ticket.uid,...doc.relativePath].join("/");
       const s=await tx.get(db.doc(path));
       if(typeof s?.exists!=="boolean"||s.ref?.path!==path)invalid();
       values.push({exists:s.exists,version:s.exists?version(s):null});
      }
      return values;
     });
     sourceBatches++;
     // Retryable callbacks must not mutate the rolling accumulator.
     for(let j=0;j<batch.length;j++){
      const doc=batch[j],v=observations[j];
      counts[doc.disposition][v.exists?"present":"absent"]++;
      sourceDigest=hash([sourceDigest,doc.root,doc.relativePath,doc.disposition,v.exists,v.version]);
     }
    }
    return {sourceDigest,counts,sourceBatches};
   }
   const first=await scan(),second=await scan();
   if(!equal(first,second))throw Error("owner-source-observations-stale");
   await guardedRead(pinned,async()=>true);
   const counts=Object.freeze(Object.fromEntries(DISPOSITIONS.map(k=>[k,Object.freeze({...second.counts[k]})])));
   const present=Object.values(counts).reduce((n,v)=>n+v.present,0);
   const absent=Object.values(counts).reduce((n,v)=>n+v.absent,0);
   if(present+absent!==documents.length)invalid();
   return Object.freeze({...semantic,status:"version-bound-source-observations-matched",
    metadataVersionMatch:true,semanticReplayVerified:true,
    sourceObservationsMatched:true,present,absent,sourceDispositions:counts,
    batches,rowsObserved:pinned.counts.reduce((a,b)=>a+b,0),
    sourceBatches:first.sourceBatches+second.sourceBatches,
    pointInTimeVerified:false,deletionAuthorized:false});
  }
  return Object.freeze({...semantic,status:"version-bound-metadata-replayed",
   metadataVersionMatch:true,semanticReplayVerified:true,batches,
   rowsObserved:pinned.counts.reduce((a,b)=>a+b,0),
   pointInTimeVerified:false,deletionAuthorized:false});
 }
 return Object.freeze({
  verify(input){return run(input,false);},
  observeSources(input){return run(input,true);}
 });
}
module.exports={createOwnerTreeBoundReplay};
