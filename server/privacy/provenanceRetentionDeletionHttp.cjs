"use strict";
// Isolated listener; not registered in any runtime.
const PATH="/v1/privacy/session-deletion";
const DIRECTORY_PATH="/v1/privacy/session-directory";
const ORIGIN="https://reflect-ai-staging.web.app";
const APP_ID="1:599679789981:web:d4d8743dbff0fe40af1d74";
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const MAX_BYTES=1024;
const {createProvenanceRetention,DIRECTORY_PAGE_SIZE}=require("./provenanceRetention.cjs");
const {createSessionDeletionRuntime}=require("./provenanceRetentionDeletionRuntime.cjs");
function respond(res,status,data,cors=false){
  res.writeHead(status,{"content-type":"application/json; charset=utf-8",
    "cache-control":"no-store, private","x-content-type-options":"nosniff",vary:"Origin",
    ...(cors?{"access-control-allow-origin":ORIGIN,"access-control-allow-methods":"POST, OPTIONS",
      "access-control-allow-headers":"Authorization, X-Firebase-AppCheck, Content-Type"}:{})});
  res.end(status===204?"":JSON.stringify(data));
}
async function readBody(req,directory=false){
  if(req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase()!=="application/json"||
    Number(req.headers["content-length"])>MAX_BYTES) throw Error("invalid-body");
  const chunks=[];let size=0;
  for await(const part of req){
    const chunk=Buffer.from(part);size+=chunk.length;
    if(size>MAX_BYTES) throw Error("invalid-body");
    chunks.push(chunk);
  }
  const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if(directory){
    if(!body||Object.getPrototypeOf(body)!==Object.prototype||Object.keys(body).join(",")!=="after"||
       !(body.after===null||(typeof body.after==="string"&&ID.test(body.after))))throw Error("invalid-body");
    return body;
  }
  if(!body||Object.getPrototypeOf(body)!==Object.prototype||
    Object.keys(body).sort().join(",")!=="confirmed,sessionId"||
    body.confirmed!==true||typeof body.sessionId!=="string"||!ID.test(body.sessionId))
    throw Error("invalid-body");
  return body;
}
function createSessionPrivacyListener({verifyAuth,verifyAppCheck,authorizeAccount,rateLimit,execute},directory){
  if(![verifyAuth,verifyAppCheck,authorizeAccount,rateLimit,execute].every(f=>typeof f==="function"))
    throw Error("unsafe-deletion-environment");
  return async(req,res)=>{
    if(req.headers.origin!==ORIGIN) return respond(res,403,{error:"forbidden"});
    if(req.url!==(directory?DIRECTORY_PATH:PATH)||!["POST","OPTIONS"].includes(req.method)) return respond(res,404,{error:"not-found"},true);
    if(req.method==="OPTIONS") return respond(res,204,{},true);
    const token=req.headers.authorization, appToken=req.headers["x-firebase-appcheck"];
    if(typeof token!=="string"||!token.startsWith("Bearer ")||token.length<30||token.length>8192||
      typeof appToken!=="string"||appToken.length<20||appToken.length>8192)
      return respond(res,401,{error:"unauthenticated"},true);
    let body,principal,app;
    try{body=await readBody(req,directory);}catch{return respond(res,400,{error:"invalid-argument"},true);}
    try{
      principal=await verifyAuth(token.slice(7));
      app=await verifyAppCheck(appToken);
    }catch{return respond(res,401,{error:"unauthenticated"},true);}
    if(typeof principal?.uid!=="string"||!ID.test(principal.uid)||app?.appId!==APP_ID||app?.alreadyConsumed!==false)
      return respond(res,401,{error:"unauthenticated"},true);
    try{
      if(await authorizeAccount(principal)!==true) return respond(res,403,{error:"permission-denied"},true);
      await rateLimit(principal.uid);
      const result=await execute(body,{uid:principal.uid});
      if(directory){
        const ids=result?.ids,next=result?.nextAfter;
        if(!Array.isArray(ids)||ids.length>DIRECTORY_PAGE_SIZE||ids.some(id=>typeof id!=="string"||!ID.test(id))||
           new Set(ids).size!==ids.length||!(next===null||(ids.length>0&&next===ids.at(-1))))throw Error("invalid-result");
        return respond(res,200,{ids,nextAfter:next},true);
      }
      if(result?.revoked!==true||
         !["pending","complete","attention"].includes(result.retentionStatus)||
         !["fenced-unverified","not-scheduled"].includes(result.derivedDataStatus)||
         result.providerSettlement!=="unverified") throw Error("invalid-result");
      return respond(res,200,{
        status:"revoked",
        retentionStatus:result.retentionStatus,
        derivedDataStatus:result.derivedDataStatus,
        providerSettlement:result.providerSettlement
      },true);
    }catch(error){
      if(error?.message==="account-revoked") return respond(res,403,{error:"permission-denied"},true);
      if(error?.code==="resource-exhausted") return respond(res,429,{error:"resource-exhausted"},true);
      if(!directory&&error?.message==="archived-session-deletion-blocked") return respond(res,409,{error:"archived-session"},true);
      if(!directory&&error?.message==="session-not-found") return respond(res,404,{error:"session-not-found"},true);
      return respond(res,503,{error:"unavailable"},true);
    }
  };
}
function createSessionDeletionListener({revoke,...trust}){
  return createSessionPrivacyListener({...trust,execute:revoke},false);
}
function createSessionDirectoryListener({list,...trust}){
  return createSessionPrivacyListener({...trust,execute:list},true);
}
// Auth must check revocation; App Check must consume tokens. Authorization is
// privacy-specific, not a paid AI entitlement. No route or secret loading.
function createSessionDeletionComposition({db,projectId,deleteField,locallyEnabled=false,
  verifyAuth,verifyAppCheck,authorizeAccount,clock=Date.now,accountFenceEnabled=false,demoMemoryCleanup=false,isolateDerivedMemory=false}={}){
  if(projectId!=="reflect-ai-staging"||typeof locallyEnabled!=="boolean"||typeof demoMemoryCleanup!=="boolean"||typeof isolateDerivedMemory!=="boolean") throw Error("unsafe-deletion-environment");
  if(!locallyEnabled) return null;
  // Every trusted deletion writer must atomically fence all derived memory.
  // An individual source tombstone alone cannot protect shared topic/checkpoint reads.
  // Hosted/trusted deletion must be account-fenced and source-isolated.
  // The alternate demo cleanup harness is emulator-only and deliberately
  // uses its own demo project identity, so it cannot compose that fence.
  if(demoMemoryCleanup
    ? accountFenceEnabled!==false||isolateDerivedMemory!==false
    : accountFenceEnabled!==true||isolateDerivedMemory!==true)
    throw Error("unsafe-deletion-memory-isolation");
  const retention=createProvenanceRetention({db,projectId,deleteField,requireDeletionFlag:true,accountFenceEnabled,demoMemoryCleanup,isolateDerivedMemory});
  const runtime=createSessionDeletionRuntime({db,projectId,locallyEnabled,clock,accountFenceEnabled});
  return createSessionDeletionListener({verifyAuth,verifyAppCheck,authorizeAccount,rateLimit:runtime.rateLimit,
    revoke:retention.revokeAndDeleteSession});
}
// Use the same privacy trust and existing retention read primitive. No
// deletion flag, paid AI entitlement or provider path is involved.
function createSessionDirectoryComposition({db,projectId,deleteField,locallyEnabled=false,
  verifyAuth,verifyAppCheck,authorizeAccount,clock=Date.now,accountFenceEnabled=false}={}){
  if(projectId!=="reflect-ai-staging"||typeof locallyEnabled!=="boolean"||accountFenceEnabled!==true)
    throw Error("unsafe-directory-environment");
  if(!locallyEnabled)return null;
  const retention=createProvenanceRetention({db,projectId,deleteField,accountFenceEnabled:true});
  const quota=require("./contextPreviewQuota.cjs").createPreviewQuota({db,projectId,clock,accountFenceEnabled:true,purpose:"session-directory"});
  return createSessionDirectoryListener({verifyAuth,verifyAppCheck,authorizeAccount,rateLimit:uid=>quota.consume(uid),list:retention.listReadableSessionIds});
}
module.exports={PATH,DIRECTORY_PATH,ORIGIN,APP_ID,createSessionDeletionListener,createSessionDeletionComposition,createSessionDirectoryListener,createSessionDirectoryComposition};
