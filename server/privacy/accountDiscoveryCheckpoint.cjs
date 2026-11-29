"use strict";
// AD5.4a: durable discovery checkpoint for the existing owner session stream.
// No document deletion and no inference of account cleanup completion.
const {createAccountCleanupLease}=require("./accountCleanupLease.cjs");
const ROOT="_reflectAiPrivate/reflect-8fdc8/accountCleanupProgress";
const TARGET_ROOT=ROOT;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const MAX_PAGES=10000,MAX_PAGE=25;
const exact=(v,keys)=>v!==null&&typeof v==="object"&&Object.getPrototypeOf(v)===Object.prototype&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const tokenOk=t=>t===null||(typeof t==="string"&&t.length>0&&Buffer.byteLength(t,"utf8")<=4096);
function createAccountDiscoveryCheckpoint(options={}){
 const lease=createAccountCleanupLease(options);
 if(!lease)return null;
 const {db}=options;
 function ref(ticket){
  if(!ticket||typeof ticket.uid!=="string"||!ID.test(ticket.uid))throw Error("invalid-discovery-scope");
  return db.doc(ROOT+"/"+ticket.uid);
 }
 function initial(uid){return {schemaVersion:2,uid,stream:"legacy-sessions",revision:0,pageToken:null,scanned:0,status:"pending"};}
 async function read(tx,ticket){
  const snap=await tx.get(ref(ticket));
  if(snap.exists===false)return initial(ticket.uid);
  const p=snap.data();
  if(snap.exists!==true||!exact(p,Object.keys(initial(ticket.uid)))||p.schemaVersion!==2||p.uid!==ticket.uid||p.stream!=="legacy-sessions"||
   !Number.isSafeInteger(p.revision)||p.revision<1||p.revision>MAX_PAGES||!Number.isSafeInteger(p.scanned)||p.scanned<0||p.scanned>p.revision*MAX_PAGE||
   !tokenOk(p.pageToken)||!["pending","exhausted"].includes(p.status)||(p.status==="exhausted")!==(p.pageToken===null))throw Error("invalid-discovery-checkpoint");
  return p;
 }
 async function load(ticket){
  return db.runTransaction(async tx=>{
   const p=await read(tx,ticket);
   await lease.requireCurrent(tx,ticket);
   return Object.freeze({...p});
  });
 }
 // Trusted server adapter output only; never expose this API to a client.
 async function advance(ticket,{expectedRevision,pageToken,targets,nextPageToken}={}){
  const target=ref(ticket);
  if(!Number.isSafeInteger(expectedRevision)||expectedRevision<0||expectedRevision>=MAX_PAGES||!tokenOk(pageToken)||!tokenOk(nextPageToken)||
   (nextPageToken!==null&&nextPageToken===pageToken)||!Array.isArray(targets)||targets.length>MAX_PAGE||
   targets.some(t=>!exact(t,["uid","sessionId"])||t.uid!==ticket.uid||typeof t.sessionId!=="string"||!ID.test(t.sessionId))||
   new Set(targets.map(t=>t.sessionId)).size!==targets.length)throw Error("invalid-discovery-page");
  const ids=targets.map(t=>t.sessionId);
  const count=ids.length;
  return db.runTransaction(async tx=>{
   const p=await read(tx,ticket);
   if(p.status!=="pending"||p.revision!==expectedRevision||p.pageToken!==pageToken)throw Error("stale-discovery-page");
   // Durable page records are create-only and committed with the cursor.
   // Preserve duplicates across pages for later reconciliation, never overwrite.
   const pageRef=db.doc(TARGET_ROOT+"/"+ticket.uid+"/pages/"+String(p.revision+1).padStart(5,"0"));
   const existing=await tx.get(pageRef);
   if(existing.exists!==false)throw Error("invalid-discovery-page-state");
   await lease.requireCurrent(tx,ticket);
   const next={...p,revision:p.revision+1,pageToken:nextPageToken,scanned:p.scanned+count,status:nextPageToken===null?"exhausted":"pending"};
   tx.create(pageRef,{schemaVersion:1,uid:ticket.uid,stream:"legacy-sessions",revision:next.revision,sessionIds:ids});
   tx.set(target,next);
   return Object.freeze({...next});
  });
 }
 // Read one immutable page at a time, with no caller-controlled document path.
 // This is inspection only: reading a page is not processing or deletion.
 async function readPage(ticket,revision){
  if(!Number.isSafeInteger(revision)||revision<1||revision>MAX_PAGES)throw Error("invalid-discovery-revision");
  const target=ref(ticket);
  return db.runTransaction(async tx=>{
   const p=await read(tx,ticket);
   if(revision>p.revision)throw Error("discovery-page-not-ready");
   const snap=await tx.get(db.doc(target.path+"/pages/"+String(revision).padStart(5,"0")));
   const row=snap.data();
   if(snap.exists!==true||!exact(row,["schemaVersion","uid","stream","revision","sessionIds"])||
    row.schemaVersion!==1||row.uid!==ticket.uid||row.stream!=="legacy-sessions"||row.revision!==revision||
    !Array.isArray(row.sessionIds)||row.sessionIds.length>MAX_PAGE||
    row.sessionIds.some(id=>typeof id!=="string"||!ID.test(id))||
    new Set(row.sessionIds).size!==row.sessionIds.length||row.sessionIds.length>p.scanned)
     throw Error("invalid-discovery-page-state");
   await lease.requireCurrent(tx,ticket);
   return Object.freeze({revision,sessionIds:Object.freeze([...row.sessionIds])});
  });
 }
 return Object.freeze({load,advance,readPage});
}
module.exports={createAccountDiscoveryCheckpoint,ROOT,MAX_PAGES,MAX_PAGE};
