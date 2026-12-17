"use strict";

// AD5.13a: bounded read-only owner-tree acquisition.
// Demo emulator only. No deletion, scheduler or public route.
// Unknown IDs and unsupported depth fail closed.

const PROJECT="demo-reflect-r139";

const RESOURCE=
 "projects/"+PROJECT+"/databases/(default)/documents/";

const BASE="http://127.0.0.1:19381/v1/"+RESOURCE;

const LIMIT=25;
const MAX_RELATIVE_SEGMENTS=16;

const ROOTS=Object.freeze({
 owner:"artifacts/reflect-8fdc8/users",
 attempts:"_reflectAiPrivate/reflect-8fdc8/attemptOwners",
 grants:"_reflectAiPrivate/reflect-8fdc8/contextGrants"
});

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

function scopedPath({
 uid,root,relativePath=[],pageToken=null
 }={},kind){

 if(!validId(uid)||
    typeof root!=="string"||
    !Object.hasOwn(ROOTS,root)||
    !Array.isArray(relativePath)||
    relativePath.length>MAX_RELATIVE_SEGMENTS||
    Array.from(relativePath).some(id=>!validId(id))||
    !validToken(pageToken))
  throw Error("invalid-owner-tree-scope");

 const expectedParity=kind==="collections"?0:1;

 if(relativePath.length%2!==expectedParity)
  throw Error("invalid-owner-tree-scope");

 return {
  path:[ROOTS[root],uid,...relativePath].join("/"),
  depth:relativePath.length,
  pageToken
 };
}

function validateBody(body,key){
 if(!body||
    Object.getPrototypeOf(body)!==Object.prototype||
    Object.keys(body).some(k=>
     k!==key&&k!=="nextPageToken"
    ))
  throw Error("invalid-owner-tree-response");
}

function nextToken(body,previous){
 const token=body.nextPageToken===undefined||
  body.nextPageToken===""
  ?null
  :body.nextPageToken;

 if(!validToken(token)||
    (token!==null&&token===previous))
  throw Error("invalid-owner-tree-token");

 return token;
}

function validateIds(ids){
 if(!Array.isArray(ids)||
    ids.length>LIMIT||
    Array.from(ids).some(id=>!validId(id))||
    new Set(ids).size!==ids.length)
  throw Error("invalid-owner-tree-ids");

 return Object.freeze([...ids]);
}

function createOwnerTreePageAdapter({
 locallyEnabled=false,
 env=process.env,
 transport=fetch
 }={}){

 if(typeof locallyEnabled!=="boolean")
  throw Error("unsafe-owner-tree-adapter");

 if(!locallyEnabled)return null;

 function requireDemo(){
  if(
   env.GCLOUD_PROJECT!==PROJECT||
   env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
   env.REFLECT_R139_EMULATOR!=="1"||
   env.GOOGLE_APPLICATION_CREDENTIALS||
   typeof transport!=="function"
  )throw Error("unsafe-owner-tree-adapter");
 }

 requireDemo();

 async function request(url,options){
  const response=await transport(url,{
   ...options,
   redirect:"error",
   signal:AbortSignal.timeout(10000)
  });

  if(!response.ok)
   throw Error("owner-tree-storage");

  return response.json();
 }

 async function readCollections(input){
  requireDemo();

  const scope=scopedPath(input,"collections");

  try{
   const payload={pageSize:LIMIT};

   if(scope.pageToken!==null)
    payload.pageToken=scope.pageToken;

   const body=await request(
    BASE+scope.path+":listCollectionIds",
    {
     method:"POST",
     headers:{
      Authorization:"Bearer owner",
      "Content-Type":"application/json"
     },
     body:JSON.stringify(payload)
    }
   );

   validateBody(body,"collectionIds");

   const ids=validateIds(
    body.collectionIds===undefined
    ?[]
    :body.collectionIds
   );

   const token=nextToken(body,scope.pageToken);

   // Do not mistake the supported depth limit for exhaustion.
   if(scope.depth===MAX_RELATIVE_SEGMENTS&&
      (ids.length>0||token!==null))
    throw Error("owner-tree-depth-limit");

   return Object.freeze({
    collectionIds:ids,
    nextPageToken:token
   });

  }catch{
   throw Error("owner-tree-page-unavailable");
  }
 }

 async function readDocuments(input){
  requireDemo();

  const scope=scopedPath(input,"documents");

  try{
   const url=new URL(BASE+scope.path);

   url.searchParams.set("showMissing","true");
   url.searchParams.set("pageSize",String(LIMIT));
   url.searchParams.set("mask.fieldPaths","__name__");

   if(scope.pageToken!==null)
    url.searchParams.set("pageToken",scope.pageToken);

   const body=await request(url.toString(),{
    method:"GET",
    headers:{Authorization:"Bearer owner"}
   });

   validateBody(body,"documents");

   const docs=body.documents===undefined
    ?[]
    :body.documents;

   if(!Array.isArray(docs)||docs.length>LIMIT)
    throw Error("invalid-owner-tree-documents");

   const prefix=RESOURCE+scope.path+"/";

   const ids=validateIds(Array.from(docs,doc=>{
    if(typeof doc?.name!=="string"||
       !doc.name.startsWith(prefix))
     throw Error("invalid-owner-tree-document");

    return doc.name.slice(prefix.length);
   }));

   return Object.freeze({
    documentIds:ids,
    nextPageToken:nextToken(body,scope.pageToken)
   });

  }catch{
   throw Error("owner-tree-page-unavailable");
  }
 }

 return Object.freeze({
  readCollections,
  readDocuments
 });
}

module.exports={
 createOwnerTreePageAdapter,
 LIMIT,
 MAX_RELATIVE_SEGMENTS
};
