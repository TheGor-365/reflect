"use strict";

// AD5.15c.1: bounded independent metadata replay.
// Demo-only read-only inventory. Never authorizes deletion.

const {createHash}=require("node:crypto");
const {isDeepStrictEqual:equal}=require("node:util");

const {
 ROOT:TRAVERSAL
}=require("./ownerTreeTraversal.cjs");

const {
 LIMIT,
 MAX_RELATIVE_SEGMENTS
}=require("./ownerTreePageAdapter.cjs");

const {
 classifyOwnerDocument,
 DISPOSITIONS
}=require("./ownerTreeDisposition.cjs");

const {
 createAccountCleanupLease
}=require("./accountCleanupLease.cjs");

const PROJECT="demo-reflect-r139";
const AUDIT_LIMIT=200;

const ROOTS=Object.freeze({
 owner:"artifacts/reflect-8fdc8/users",
 attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners",
 grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants"
});

const ROOT_NAMES=Object.freeze(Object.keys(ROOTS));

const METADATA=Object.freeze([
 "tasks","pages","identities","tokens"
]);

const indexId=n=>String(n).padStart(5,"0");

const digest=value=>createHash("sha256")
 .update(JSON.stringify(value))
 .digest("hex");

function exact(value,keys){
 return value!==null&&
  typeof value==="object"&&
  Object.getPrototypeOf(value)===Object.prototype&&
  Object.keys(value).length===keys.length&&
  keys.every(k=>Object.hasOwn(value,k));
}

function validId(value){
 return typeof value==="string"&&
  value.length>=1&&value.length<=128&&
  !/[^A-Za-z0-9_-]/.test(value);
}

function validToken(value){
 return value===null||(
  typeof value==="string"&&
  value.length>0&&
  value.isWellFormed()&&
  Buffer.byteLength(value,"utf8")<=4096
 );
}

function invalid(){
 throw Error("invalid-owner-tree-audit");
}

function validateState(state,uid){

 if(
  !validId(uid)||
  !exact(state,[
   "schemaVersion","uid","revision",
   "head","tail","status"
  ])||
  state.schemaVersion!==1||
  state.uid!==uid||
  !Number.isSafeInteger(state.revision)||
  !Number.isSafeInteger(state.head)||
  !Number.isSafeInteger(state.tail)||
  state.revision<0||
  state.head<0||
  state.tail<3||
  state.head>state.tail||
  state.head>state.revision||
  state.tail>3+state.revision*LIMIT||
  !["pending","traversal-exhausted"]
   .includes(state.status)||
  (state.status==="traversal-exhausted")!==
   (state.head===state.tail)
 )invalid();

 if(
  state.tail>AUDIT_LIMIT||
  state.revision>AUDIT_LIMIT
 )throw Error("owner-tree-audit-limit");

 if(state.status!=="traversal-exhausted")
  throw Error("owner-tree-audit-not-ready");
}

function replayOwnerTreeMetadata({
 uid,state,tasks,pages,identities,tokens
}={}){

 validateState(state,uid);

 for(const map of [tasks,pages,identities,tokens]){

  if(!(map instanceof Map))invalid();

  if(map.size>AUDIT_LIMIT)
   throw Error("owner-tree-audit-limit");
 }

 if(
  tasks.size!==state.tail||
  identities.size!==state.tail||
  pages.size!==state.revision
 )invalid();

 const queue=[];
 const expectedIdentities=new Map();
 const expectedTokens=new Map();

 function append(root,relativePath){

  if(
   !Object.hasOwn(ROOTS,root)||
   relativePath.length>MAX_RELATIVE_SEGMENTS||
   !Array.from(relativePath).every(validId)||
   queue.length>=state.tail
  )invalid();

  const index=queue.length;

  const identityKey=digest([
   root,relativePath
  ]);

  if(expectedIdentities.has(identityKey))
   invalid();

  const task={
   schemaVersion:1,
   uid,
   index,
   root,
   relativePath:[...relativePath],
   pageToken:null
  };

  expectedIdentities.set(identityKey,{
   schemaVersion:1,
   uid,
   index,
   root,
   relativePath:[...relativePath]
  });

  queue.push(task);
 }

 for(const root of ROOT_NAMES)
  append(root,[]);

 let head=0;

 // Replay every revision in chronological order.
 // Expected tasks are derived from pages, not trusted
 // from the persisted task collection.
 for(let revision=1;revision<=state.revision;revision++){

  const task=queue[head];

  if(!task)invalid();

  const page=pages.get(indexId(revision));

  const kind=task.relativePath.length%2===0
   ?"collections"
   :"documents";

  if(
   !exact(page,[
    "schemaVersion","uid","revision",
    "taskIndex","root","relativePath",
    "kind","pageToken","ids","nextPageToken"
   ])||
   page.schemaVersion!==1||
   page.uid!==uid||
   page.revision!==revision||
   page.taskIndex!==head||
   page.root!==task.root||
   !equal(page.relativePath,task.relativePath)||
   page.kind!==kind||
   page.pageToken!==task.pageToken||
   !validToken(page.nextPageToken)||
   !Array.isArray(page.ids)||
   page.ids.length>LIMIT||
   !Array.from(page.ids).every(validId)||
   new Set(page.ids).size!==page.ids.length
  )invalid();

  if(
   task.relativePath.length===MAX_RELATIVE_SEGMENTS&&
   (page.ids.length!==0||page.nextPageToken!==null)
  )invalid();

  for(const id of page.ids)
   append(task.root,[...task.relativePath,id]);

  const next=page.nextPageToken;

  if(next!==null){

   const tokenKey=digest([
    task.index,next
   ]);

   if(
    next===task.pageToken||
    expectedTokens.has(tokenKey)
   )invalid();

   expectedTokens.set(tokenKey,{
    schemaVersion:1,
    uid,
    index:task.index,
    tokenDigest:digest(next)
   });

   task.pageToken=next;

  }else{

   // Match traversal's persisted cursor semantics:
   // exhausted tasks retain their last non-null token.
   head++;
  }
 }

 if(
  head!==queue.length||
  head!==state.head||
  queue.length!==state.tail
 )invalid();

 const expectedTasks=new Map(
  queue.map(task=>[
   indexId(task.index),task
  ])
 );

 if(
  !equal(tasks,expectedTasks)||
  !equal(identities,expectedIdentities)||
  !equal(tokens,expectedTokens)
 )invalid();

 const documents=queue
  .filter(task=>task.relativePath.length%2===0)
  .map(task=>Object.freeze({
   root:task.root,
   relativePath:Object.freeze([
    ...task.relativePath
   ]),
   disposition:classifyOwnerDocument({
    root:task.root,
    relativePath:task.relativePath
   })
  }));

 return Object.freeze({
  status:"metadata-replayed",
  taskCount:queue.length,
  pageCount:state.revision,
  tokenCount:expectedTokens.size,
  collectionCount:queue.length-documents.length,
  documents:Object.freeze(documents)
 });
}

function createOwnerTreeAudit({
 db,
 locallyEnabled=false,
 env=process.env,
 clock=Date.now,
 leaseMs=30000,
 sweepClaim=null
}={}){

 if(typeof locallyEnabled!=="boolean")
  throw Error("unsafe-owner-tree-audit");

 if(!locallyEnabled)return null;

 function requireDemo(){

  if(
   db?.projectId!==PROJECT||
   typeof db.doc!=="function"||
   typeof db.collection!=="function"||
   typeof db.runTransaction!=="function"||
   env.GCLOUD_PROJECT!==PROJECT||
   env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||
   env.GOOGLE_APPLICATION_CREDENTIALS
  )throw Error("unsafe-owner-tree-audit");
 }

 requireDemo();

 const facade={
  projectId:"reflect-ai-staging",
  doc:db.doc.bind(db),
  runTransaction:db.runTransaction.bind(db)
 };

 const lease=createAccountCleanupLease({
  db:facade,
  projectId:"reflect-ai-staging",
  locallyEnabled:true,
  clock,
  leaseMs,
  sweepClaim
 });

 async function readMetadata(tx,path){

  const query=db.collection(path)
   .limit(AUDIT_LIMIT+1);

  const result=await tx.get(query);

  if(!Array.isArray(result?.docs))
   invalid();

  if(result.docs.length>AUDIT_LIMIT)
   throw Error("owner-tree-audit-limit");

  const rows=new Map();

  for(const snap of result.docs){

   if(
    snap.exists!==true||
    typeof snap.id!=="string"||
    snap.ref?.path!==path+"/"+snap.id||
    rows.has(snap.id)
   )invalid();

   rows.set(snap.id,snap.data());
  }

  return rows;
 }

 async function inspect(ticket){

  requireDemo();

  if(!validId(ticket?.uid))
   throw Error("invalid-owner-tree-ticket");

  return db.runTransaction(async tx=>{

   requireDemo();

   await lease.requireCurrent(tx,ticket);

   const base=TRAVERSAL+"/"+ticket.uid;
   const snapshot=await tx.get(db.doc(base));

   if(snapshot.exists!==true)
    throw Error("owner-tree-audit-not-ready");

   const state=snapshot.data();

   validateState(state,ticket.uid);

   const metadata={};

   for(const name of METADATA)
    metadata[name]=await readMetadata(
     tx,base+"/"+name
    );

   const replay=replayOwnerTreeMetadata({
    uid:ticket.uid,state,...metadata
   });

   const counters=Object.fromEntries(
    DISPOSITIONS.map(category=>[
     category,{present:0,absent:0}
    ])
   );

   let present=0;
   let absent=0;

   // Point-in-time existence observations.
   // SDK snapshots may contain fields; do not inspect them.
   for(const doc of replay.documents){

    const path=[
     ROOTS[doc.root],
     ticket.uid,
     ...doc.relativePath
    ].join("/");

    const snap=await tx.get(db.doc(path));

    if(typeof snap?.exists!=="boolean")
     invalid();

    if(snap.exists)present++;
    else absent++;

    counters[doc.disposition][
     snap.exists?"present":"absent"
    ]++;
   }

   await lease.requireCurrent(tx,ticket);

   requireDemo();

   for(const category of DISPOSITIONS)
    Object.freeze(counters[category]);

   // Aggregate only: no paths, UIDs or source payloads.
   return Object.freeze({
    status:"inventory-observed",
    taskCount:replay.taskCount,
    pageCount:replay.pageCount,
    tokenCount:replay.tokenCount,
    collectionCount:replay.collectionCount,
    documentCount:replay.documents.length,
    present,
    absent,
    dispositions:Object.freeze(counters),
    deletionAuthorized:false
   });
  });
 }

 return Object.freeze({inspect});
}

module.exports={
 replayOwnerTreeMetadata,
 createOwnerTreeAudit,
 AUDIT_LIMIT
};
