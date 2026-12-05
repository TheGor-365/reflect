"use strict";

// AD5.14a: isolated demo-only durable owner-tree discovery.
// No source deletion, root existence proof or runtime registration.

const {createHash}=require("node:crypto");
const {isDeepStrictEqual:equal}=require("node:util");

const {
 createAccountCleanupLease
}=require("./accountCleanupLease.cjs");

const {
 createOwnerTreePageAdapter,
 LIMIT,
 MAX_RELATIVE_SEGMENTS
}=require("./ownerTreePageAdapter.cjs");

const PROJECT="demo-reflect-r139";

const ROOT=
 "_reflectAiPrivate/reflect-8fdc8/ownerTreeTraversal";

const ROOT_NAMES=Object.freeze([
 "owner","attempts","grants"
]);

const MAX_TASKS=10000;
const MAX_PAGES=10000;

function exact(value,keys){
 return value!==null&&
  typeof value==="object"&&
  Object.getPrototypeOf(value)===Object.prototype&&
  Object.keys(value).length===keys.length&&
  keys.every(key=>Object.hasOwn(value,key));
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

function validPath(value){
 return Array.isArray(value)&&
  value.length<=MAX_RELATIVE_SEGMENTS&&
  Array.from(value).every(validId);
}

function digest(value){
 return createHash("sha256")
  .update(JSON.stringify(value))
  .digest("hex");
}

function indexId(value){
 return String(value).padStart(5,"0");
}

function createOwnerTreeTraversal({
 db,
 locallyEnabled=false,
 env=process.env,
 transport=fetch,
 clock=Date.now,
 leaseMs=30000,
 sweepClaim=null
 }={}){

 if(typeof locallyEnabled!=="boolean")
  throw Error("unsafe-owner-tree-traversal");

 if(!locallyEnabled)return null;

 function requireDemo(){
  if(
   db?.projectId!==PROJECT||
   typeof db.doc!=="function"||
   typeof db.runTransaction!=="function"||
   env.GCLOUD_PROJECT!==PROJECT||
   env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||
   env.GOOGLE_APPLICATION_CREDENTIALS
  )throw Error("unsafe-owner-tree-traversal");
 }

 requireDemo();

 const adapter=createOwnerTreePageAdapter({
  locallyEnabled:true,env,transport
 });

 // Existing trusted lease contract, backed by the same demo DB.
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

 function base(ticket){
  if(!validId(ticket?.uid))
   throw Error("invalid-owner-tree-ticket");

  return ROOT+"/"+ticket.uid;
 }

 function refs(ticket){
  const path=base(ticket);

  return {
   state:db.doc(path),
   task:index=>db.doc(
    path+"/tasks/"+indexId(index)
   ),
   page:revision=>db.doc(
    path+"/pages/"+indexId(revision)
   ),
   identity:task=>db.doc(
    path+"/identities/"+
    digest([task.root,task.relativePath])
   ),
   token:(index,token)=>db.doc(
    path+"/tokens/"+digest([index,token])
   )
  };
 }

 function initial(uid){
  return {
   schemaVersion:1,
   uid,
   revision:0,
   head:0,
   tail:ROOT_NAMES.length,
   status:"pending"
  };
 }

 function taskValue(uid,index,root,relativePath=[]){
  return {
   schemaVersion:1,
   uid,
   index,
   root,
   relativePath:[...relativePath],
   pageToken:null
  };
 }

 function identityValue(task){
  return {
   schemaVersion:1,
   uid:task.uid,
   index:task.index,
   root:task.root,
   relativePath:[...task.relativePath]
  };
 }

 function tokenValue(uid,index,token){
  return {
   schemaVersion:1,
   uid,
   index,
   tokenDigest:digest(token)
  };
 }

 function validateState(state,uid){

  if(
   !exact(state,Object.keys(initial(uid)))||
   state.schemaVersion!==1||
   state.uid!==uid||
   !Number.isSafeInteger(state.revision)||
   state.revision<0||
   state.revision>MAX_PAGES||
   !Number.isSafeInteger(state.head)||
   state.head<0||
   state.head>state.revision||
   !Number.isSafeInteger(state.tail)||
   state.tail<ROOT_NAMES.length||
   state.tail>MAX_TASKS||
   state.tail>ROOT_NAMES.length+state.revision*LIMIT||
   state.head>state.tail||
   !["pending","traversal-exhausted"].includes(state.status)||
   (state.status==="traversal-exhausted")!==
    (state.head===state.tail)
  )throw Error("invalid-owner-tree-state");

  return state;
 }

 function validateTask(task,uid,index){

  if(
   !exact(task,[
    "schemaVersion","uid","index",
    "root","relativePath","pageToken"
   ])||
   task.schemaVersion!==1||
   task.uid!==uid||
   task.index!==index||
   !ROOT_NAMES.includes(task.root)||
   !validPath(task.relativePath)||
   !validToken(task.pageToken)||
   (
    index<ROOT_NAMES.length
    ?task.root!==ROOT_NAMES[index]||
     task.relativePath.length!==0
    :task.relativePath.length===0
   )
  )throw Error("invalid-owner-tree-task");

  return task;
 }

 async function requireAbsent(tx,ref,error){
  if((await tx.get(ref)).exists!==false)
   throw Error(error);
 }

 async function readCurrent(tx,ticket,r){

  const snap=await tx.get(r.state);

  if(snap.exists===false)return null;

  if(snap.exists!==true)
   throw Error("invalid-owner-tree-state");

  const state=validateState(
   snap.data(),ticket.uid
  );

  if(state.status==="traversal-exhausted")
   return {state,task:null};

  const taskSnap=await tx.get(
   r.task(state.head)
  );

  if(taskSnap.exists!==true)
   throw Error("invalid-owner-tree-task");

  const task=validateTask(
   taskSnap.data(),ticket.uid,state.head
  );

  const identity=await tx.get(
   r.identity(task)
  );

  if(identity.exists!==true||
     !equal(identity.data(),identityValue(task)))
   throw Error("invalid-owner-tree-identity");

  if(task.pageToken!==null){
   const token=await tx.get(
    r.token(task.index,task.pageToken)
   );

   if(token.exists!==true||
      !equal(token.data(),tokenValue(
       ticket.uid,task.index,task.pageToken
      )))
    throw Error("invalid-owner-tree-token-state");
  }

  return {state,task};
 }

 function summary(state,status=state.status){
  return Object.freeze({
   status,
   revision:state.revision,
   pending:state.tail-state.head
  });
 }

 async function prepare(ticket,r){

  return db.runTransaction(async tx=>{

   requireDemo();

   const current=await readCurrent(
    tx,ticket,r
   );

   if(current!==null){
    await lease.requireCurrent(tx,ticket);
    return current;
   }

   const state=initial(ticket.uid);

   const seeds=ROOT_NAMES.map(
    (root,index)=>taskValue(
     ticket.uid,index,root
    )
   );

   await requireAbsent(
    tx,r.page(1),"owner-tree-orphan-state"
   );

   for(const seed of seeds){
    await requireAbsent(
     tx,r.task(seed.index),
     "owner-tree-orphan-state"
    );

    await requireAbsent(
     tx,r.identity(seed),
     "owner-tree-orphan-state"
    );
   }

   await lease.requireCurrent(tx,ticket);

   for(const seed of seeds){
    tx.create(r.task(seed.index),seed);

    tx.create(
     r.identity(seed),
     identityValue(seed)
    );
   }

   tx.create(r.state,state);

   return {
    state,task:null,initialized:true
   };
  });
 }

 async function runOnce(ticket){

  requireDemo();

  const r=refs(ticket);

  const saved=await prepare(ticket,r);

  if(saved.initialized)
   return summary(saved.state,"initialized");

  if(saved.state.status==="traversal-exhausted")
   return summary(saved.state);

  if(saved.state.revision>=MAX_PAGES)
   throw Error("owner-tree-page-limit");

  const task=saved.task;

  const collectionPhase=
   task.relativePath.length%2===0;

  const input={
   uid:ticket.uid,
   root:task.root,
   relativePath:task.relativePath,
   pageToken:task.pageToken
  };

  // Exactly one REST page, outside the transaction.
  const page=collectionPhase
   ?await adapter.readCollections(input)
   :await adapter.readDocuments(input);

  const ids=collectionPhase
   ?page.collectionIds
   :page.documentIds;

  const nextToken=page.nextPageToken;

  if(
   !Array.isArray(ids)||
   ids.length>LIMIT||
   !Array.from(ids).every(validId)||
   new Set(ids).size!==ids.length||
   !validToken(nextToken)||
   (nextToken!==null&&nextToken===task.pageToken)||
   (ids.length>0&&
    task.relativePath.length>=MAX_RELATIVE_SEGMENTS)
  )throw Error("invalid-owner-tree-page");

  if(saved.state.tail+ids.length>MAX_TASKS)
   throw Error("owner-tree-task-limit");

  const children=ids.map((id,offset)=>
   taskValue(
    ticket.uid,
    saved.state.tail+offset,
    task.root,
    [...task.relativePath,id]
   )
  );

  return db.runTransaction(async tx=>{

   requireDemo();

   const current=await readCurrent(
    tx,ticket,r
   );

   if(!current||
      !equal(current.state,saved.state)||
      !equal(current.task,saved.task))
    throw Error("stale-owner-tree-page");

   const revision=current.state.revision+1;
   const pageRef=r.page(revision);

   await requireAbsent(
    tx,pageRef,"owner-tree-page-conflict"
   );

   // Repeated child paths across pages are not silently skipped.
   for(const child of children){

    await requireAbsent(
     tx,r.task(child.index),
     "owner-tree-task-conflict"
    );

    await requireAbsent(
     tx,r.identity(child),
     "owner-tree-task-conflict"
    );
   }

   // Detect token cycles across nonconsecutive pages.
   const continuation=nextToken===null
    ?null
    :r.token(task.index,nextToken);

   if(continuation){
    await requireAbsent(
     tx,continuation,
     "owner-tree-token-conflict"
    );
   }

   const head=current.state.head+
    (nextToken===null?1:0);

   const tail=current.state.tail+
    children.length;

   const next={
    ...current.state,
    revision,
    head,
    tail,
    status:head===tail
     ?"traversal-exhausted"
     :"pending"
   };

   validateState(next,ticket.uid);

   // Revalidate account lease and optional sweep fence.
   // All transaction reads precede all writes.
   await lease.requireCurrent(tx,ticket);

   requireDemo();

   tx.create(pageRef,{
    schemaVersion:1,
    uid:ticket.uid,
    revision,
    taskIndex:task.index,
    root:task.root,
    relativePath:[...task.relativePath],
    kind:collectionPhase
     ?"collections"
     :"documents",
    pageToken:task.pageToken,
    ids:[...ids],
    nextPageToken:nextToken
   });

   for(const child of children){
    tx.create(r.task(child.index),child);

    tx.create(
     r.identity(child),
     identityValue(child)
    );
   }

   if(continuation){

    tx.create(
     continuation,
     tokenValue(
      ticket.uid,task.index,nextToken
     )
    );

    tx.set(r.task(task.index),{
     ...task,
     pageToken:nextToken
    });
   }

   tx.set(r.state,next);

   return summary(
    next,
    next.status==="traversal-exhausted"
     ?next.status
     :"page-advanced"
   );
  });
 }

 return Object.freeze({runOnce});
}

module.exports={
 createOwnerTreeTraversal,
 ROOT,
 MAX_TASKS,
 MAX_PAGES
};
