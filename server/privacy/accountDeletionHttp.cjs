"use strict";
// Isolated candidate only: not registered in any runtime.
const {createAccountDeletionJob}=require("./accountDeletionJob.cjs");
const {ORIGIN}=require("./provenanceRetentionDeletionHttp.cjs");
const PATH="/v1/privacy/account-deletion";
const STATUS_PATH=PATH+"/status";
const MAX_BYTES=256;
function reply(res,status,body,cors=true){
 res.writeHead(status,{"content-type":"application/json; charset=utf-8","cache-control":"no-store, private","x-content-type-options":"nosniff",vary:"Origin",...(cors?{"access-control-allow-origin":ORIGIN,"access-control-allow-methods":"POST, OPTIONS","access-control-allow-headers":"Authorization, X-Firebase-AppCheck, Content-Type"}:{})});
 res.end(status===204?"":JSON.stringify(body));
}
async function readBody(req,statusOnly=false){
 const type=req.headers["content-type"],length=req.headers["content-length"];
 if(typeof type!=="string"||type.split(";")[0].trim().toLowerCase()!=="application/json"||
 (length!==undefined&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES)))throw Error("invalid-body");
 let size=0;const chunks=[];
 for await(const part of req){const chunk=Buffer.from(part);size+=chunk.length;if(size>MAX_BYTES)throw Error("invalid-body");chunks.push(chunk);}
 if(length!==undefined&&Number(length)!==size)throw Error("invalid-body");
 const body=JSON.parse(Buffer.concat(chunks).toString("utf8"));
 if(!body||Object.getPrototypeOf(body)!==Object.prototype||(statusOnly?Object.keys(body).length!==0:(Object.keys(body).join(",")!=="confirmed"||body.confirmed!==true)))throw Error("invalid-body");
 return body;
}
function createAccountDeletionHttp(options={}){
 const job=createAccountDeletionJob(options);
 if(!job)return null;
 return async(req,res)=>{
  if(req.headers.origin!==ORIGIN)return reply(res,403,{error:"forbidden"},false);
  if(![PATH,STATUS_PATH].includes(req.url)||!["POST","OPTIONS"].includes(req.method))return reply(res,404,{error:"not-found"});
  if(req.method==="OPTIONS")return reply(res,204,{});
  const bearer=req.headers.authorization,appCheckToken=req.headers["x-firebase-appcheck"];
  if(typeof bearer!=="string"||!bearer.startsWith("Bearer ")||bearer.length<30||bearer.length>8192||
    typeof appCheckToken!=="string"||appCheckToken.length<20||appCheckToken.length>8192)return reply(res,401,{error:"unauthenticated"});
  const statusOnly=req.url===STATUS_PATH;
  let body;try{body=await readBody(req,statusOnly); }catch{return reply(res,400,{error:"invalid-argument"});}
  try{
   const input={body:statusOnly?{confirmed:true}:body,idToken:bearer.slice(7),appCheckToken};
   if(statusOnly){
    const result=await job.status(input);
    if(!["accepted","not-requested"].includes(result?.status))throw Error("invalid-result");
    return reply(res,200,{status:result.status});
   }
   const result=await job.request(input);
   if(result?.status!=="accepted")throw Error("invalid-result");
   return reply(res,202,{status:"accepted"});
  }catch(error){
   switch(error?.message){
    case "invalid-account-deletion-request":return reply(res,400,{error:"invalid-argument"});
    case "account-deletion-unauthenticated":return reply(res,401,{error:"unauthenticated"});
    case "account-deletion-reauthentication-required":return reply(res,401,{error:"reauthentication-required"});
    case "account-deletion-permission-denied":
    case "account-deletion-guest-policy-required":return reply(res,403,{error:"permission-denied"});
    default:return reply(res,503,{error:"unavailable"});
   }
  }
 };
}
module.exports={createAccountDeletionHttp,PATH,STATUS_PATH};
