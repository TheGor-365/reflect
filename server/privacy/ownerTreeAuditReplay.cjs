"use strict";

// AD5.17a: independent streamed replay of traversal metadata.
// Pure in-memory candidate; no Firestore, source reads, writes or authority.
// One record per call. This is not a durable checkpoint or a snapshot proof.
const {createHash}=require("node:crypto");
const {isDeepStrictEqual:equal}=require("node:util");
const {LIMIT,MAX_RELATIVE_SEGMENTS}=require("./ownerTreePageAdapter.cjs");
const {MAX_TASKS,MAX_PAGES}=require("./ownerTreeTraversal.cjs");
const {classifyOwnerDocument,DISPOSITIONS}=require("./ownerTreeDisposition.cjs");

const ROOTS=Object.freeze(["owner","attempts","grants"]);
const indexId=n=>String(n).padStart(5,"0");
const digest=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const exact=(v,keys)=>v!==null&&typeof v==="object"&&
 Object.getPrototypeOf(v)===Object.prototype&&
 Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validId=v=>typeof v==="string"&&v.length>=1&&v.length<=128&&
 !/[^A-Za-z0-9_-]/.test(v);
const validToken=v=>v===null||(typeof v==="string"&&v.length>0&&
 v.isWellFormed()&&Buffer.byteLength(v,"utf8")<=4096);
function invalid(){throw Error("invalid-owner-tree-stream-audit");}

function createOwnerTreeAuditReplay({uid,state}={}){
 if(!validId(uid)||!exact(state,["schemaVersion","uid","revision","head","tail","status"])||
  state.schemaVersion!==1||state.uid!==uid||
  !Number.isSafeInteger(state.revision)||state.revision<3||state.revision>MAX_PAGES||
  !Number.isSafeInteger(state.tail)||state.tail<3||state.tail>MAX_TASKS||
  state.tail>3+state.revision*LIMIT||
  state.head!==state.tail||state.head>state.revision||
  state.status!=="traversal-exhausted")invalid();

 // Copy scalars; never trust mutable caller state across calls.
 const pageCount=state.revision, taskCount=state.tail;
 const queue=[], identities=new Map(), tokens=new Map(), tasks=new Map();
 const counters=Object.fromEntries(DISPOSITIONS.map(k=>[k,0]));
 let revision=0,head=0,phase="pages",documents=0,tokenCount=0;

 // Any error poisons the machine; no partial replay can later become PASS.
 function guarded(expected,fn){
  if(phase!==expected){phase="failed";invalid();}
  try{return fn();}catch(error){phase="failed";throw error;}
 }
 function append(root,relativePath){
  if(!ROOTS.includes(root)||relativePath.length>MAX_RELATIVE_SEGMENTS||
    !Array.from(relativePath).every(validId)||queue.length>=taskCount)invalid();
  const index=queue.length,key=digest([root,relativePath]);
  if(identities.has(key))invalid();
  const identity={schemaVersion:1,uid,index,root,relativePath:[...relativePath]};
  identities.set(key,identity);
  queue.push({...identity,relativePath:[...relativePath],pageToken:null});
 }
 for(const root of ROOTS)append(root,[]);

 function acceptPage(id,page){
  return guarded("pages",()=>{
   const nextRevision=revision+1,task=queue[head];
   if(nextRevision>pageCount||id!==indexId(nextRevision)||!task||
    !exact(page,["schemaVersion","uid","revision","taskIndex","root","relativePath","kind","pageToken","ids","nextPageToken"])||
    page.schemaVersion!==1||page.uid!==uid||page.revision!==nextRevision||
    page.taskIndex!==head||page.root!==task.root||
    !equal(page.relativePath,task.relativePath)||
    page.kind!==(task.relativePath.length%2===0?"collections":"documents")||
    page.pageToken!==task.pageToken||!validToken(page.nextPageToken)||
    !Array.isArray(page.ids)||page.ids.length>LIMIT||
    !Array.from(page.ids).every(validId)||new Set(page.ids).size!==page.ids.length||
    (task.relativePath.length===MAX_RELATIVE_SEGMENTS&&
      (page.ids.length!==0||page.nextPageToken!==null)))invalid();
   for(const child of page.ids)append(task.root,[...task.relativePath,child]);
   const next=page.nextPageToken;
   if(next!==null){
    const key=digest([task.index,next]);
    if(next===task.pageToken||tokens.has(key))invalid();
    tokens.set(key,{schemaVersion:1,uid,index:task.index,tokenDigest:digest(next)});
    task.pageToken=next;
   }else head++;
   revision=nextRevision;
   return Object.freeze({pagesReplayed:revision});
  });
 }
 function sealPages(){
  return guarded("pages",()=>{
   if(revision!==pageCount||head!==taskCount||queue.length!==taskCount)invalid();
   for(const task of queue){
    tasks.set(indexId(task.index),task);
    if(task.relativePath.length%2===0){
     counters[classifyOwnerDocument({root:task.root,relativePath:task.relativePath})]++;
     documents++;
    }
   }
   tokenCount=tokens.size;
   phase="metadata";
   return Object.freeze({pagesReplayed:revision});
  });
 }
 function acceptMetadata(kind,id,value){
  return guarded("metadata",()=>{
   const map=kind==="tasks"?tasks:kind==="identities"?identities:kind==="tokens"?tokens:null;
   if(!map||typeof id!=="string"||!map.has(id)||!equal(value,map.get(id)))invalid();
   map.delete(id);
  });
 }
 function finish(){
  return guarded("metadata",()=>{
   if(tasks.size||identities.size||tokens.size)invalid();
   phase="finished";
   return Object.freeze({
    status:"stream-metadata-replayed",taskCount,pageCount,tokenCount,
    collectionCount:taskCount-documents,documentCount:documents,
    dispositions:Object.freeze({...counters}),
    pointInTimeVerified:false,deletionAuthorized:false
   });
  });
 }
 return Object.freeze({acceptPage,sealPages,acceptMetadata,finish});
}
module.exports={createOwnerTreeAuditReplay};
