"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHostedHandler}=require("../ai/hostedHandler.cjs");
const {createMemoryReplyHandler,APP_ID}=require("../ai/memoryReply.cjs");
const {createSessionDeletionComposition,ORIGIN,PATH}=require("../privacy/provenanceRetentionDeletionHttp.cjs");
const {createRuntime}=require("./index.cjs");
const {Readable}=require("node:stream");
const projectId="reflect-ai-staging",uid="owner-fixture";
const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
function fixture(){
 const reads=[];
 const db={projectId,doc:path=>({path}),collection(path){return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};},async runTransaction(fn){return fn({async get(ref){reads.push(ref.path);assert.equal(ref.path,marker);return {exists:true};}});}};
 const options={db,projectId,appId:APP_ID,readSecret:()=>{throw Error("unexpected secret");},transport:()=>{throw Error("unexpected transport");},accountFenceEnabled:true};
 return {db,reads,options};
}
test("hosted fence requires recovery and denies admission before claim, provider or budget",async()=>{
 const {options,reads}=fixture();
 assert.throws(()=>createHostedHandler(options),{code:"unsafe-environment"});
 const handle=createHostedHandler({...options,attemptRecoveryEnabled:true});
 const requestId="request-fixture-0001";
 await assert.rejects(handle({auth:{uid},app:{appId:APP_ID,alreadyConsumed:false},data:{requestId,message:"synthetic",consent:{granted:true,version:"2026-11-07",scope:"one-message"},sessionId:"session-fixture",sourceTurnId:"user-"+requestId}}),{name:"PolicyError",code:"permission-denied",message:"AI request rejected by server policy."});
 assert.deepEqual(reads,[marker]);
});
test("memory reply uses trusted fenced consent instead of injected permissive store",async()=>{
 const {options,reads}=fixture();
 let calls=0;
 const handle=createMemoryReplyHandler({...options,consentStore:{check:async()=>{calls++;return true;}}});
 const requestId="request-fixture-0001";
 await assert.rejects(handle({auth:{uid},app:{appId:APP_ID,alreadyConsumed:false},data:{requestId,message:"synthetic",consent:{granted:true,version:"2026-11-07",scope:"one-message"},sessionId:"session-fixture",sourceTurnId:"user-"+requestId,grantId:"grant-fixture-0001",approvedDigest:"a".repeat(64),externalHistoryApproved:true}}),{code:"permission-denied"});
 assert.equal(calls,0);assert.deepEqual(reads,[marker]);
});
test("session deletion composition returns redacted 403 before quota writes",async()=>{
 const {db,reads}=fixture();
 const listener=createSessionDeletionComposition({db,projectId,locallyEnabled:true,accountFenceEnabled:true,deleteField:()=>null,verifyAuth:async()=>({uid}),verifyAppCheck:async()=>({appId:APP_ID,alreadyConsumed:false}),authorizeAccount:async()=>true});
 const req=Readable.from([JSON.stringify({confirmed:true,sessionId:"session-fixture"})]);
 Object.assign(req,{url:PATH,method:"POST",headers:{origin:ORIGIN,"content-type":"application/json",authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":"b".repeat(40)}});
 let status,body;
 await listener(req,{writeHead(s){status=s;},end(b){body=JSON.parse(b);}});
 assert.equal(status,403);assert.deepEqual(body,{error:"permission-denied"});assert.deepEqual(reads,[marker]);
});
test("live account fence activation is blocked before credentials",()=>{
 const key="REFLECT_ACCOUNT_FENCE_ENABLED",old=process.env[key];
 try{process.env[key]="yes";assert.throws(()=>createRuntime(),/activation blocked/);}
 finally{if(old===undefined)delete process.env[key];else process.env[key]=old;}
});
