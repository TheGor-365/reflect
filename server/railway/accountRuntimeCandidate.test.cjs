"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {createAccountRuntimeCandidate}=require("./accountRuntimeCandidate.cjs");
const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
function fixture(){
 const app={options:{projectId}},uid="owner-fixture",now=1700000000000;
 const records=new Map(),reads=[],writes=[];
 const db={projectId,doc:path=>({path}),batch(){throw Error("unexpected batch");},
 collection(path){return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};},
 async runTransaction(fn){return fn({async get(ref){reads.push(ref.path);return {exists:records.has(ref.path),data:()=>records.get(ref.path)};},create(ref,data){writes.push(ref.path);records.set(ref.path,data);}});}};
 const auth={app,async verifyIdToken(token,revoked){assert.equal(revoked,true);return {uid};},async getUser(){return {uid,disabled:false,emailVerified:true,email:"fixture@example.invalid"};}};
 const appCheck={app,async verifyToken(token,opts){assert.equal(opts.consume,true);return {appId,alreadyConsumed:false,token:{exp:now/1000+60}};}};
 const opts={locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock:()=>now,deleteField:()=>null,provenance:{activeKeyId:"fixture",keys:[{keyId:"fixture",key:Buffer.alloc(32,7)}]}};
 return {opts,uid,records,reads,writes,now};
}
async function request(dispatch,url,{method="OPTIONS",body={},token="synthetic-app-check-token-0001",requestOrigin=origin}={}){
 const payload=Buffer.from(JSON.stringify(body),"utf8");
 const req=Readable.from([payload]);
 Object.assign(req,{url,method,headers:{origin:requestOrigin,"content-type":"application/json","content-length":String(payload.length),authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":token}});
 const res={writeHead(status){this.status=status;},end(raw){this.body=raw==null||raw.length===0?null:JSON.parse(raw);}};
 await dispatch(req,res);return res;
}
test("candidate default off and strict staging metadata",()=>{
 assert.equal(createAccountRuntimeCandidate(),null);
 assert.throws(()=>createAccountRuntimeCandidate({locallyEnabled:"yes"}));
 const {opts}=fixture();assert.throws(()=>createAccountRuntimeCandidate({...opts,projectId:"foreign"}));
});
test("candidate registers exact routes and preflight does not touch owner data",async()=>{
 const {opts,reads,writes}=fixture();const dispatch=createAccountRuntimeCandidate(opts);
 for(const path of ["/v1/ai/reply","/v1/ai/session-memory-reply","/v1/ai/attempt-status","/v1/privacy/context-consent","/v1/privacy/context-preview","/v1/ai/session-memory-preview","/v1/ai/goal-acceptance","/v1/privacy/session-deletion"]){
  assert.equal((await request(dispatch,path)).status,204,path);
  assert.equal((await request(dispatch,path+"?x=1")).status,404,path);
  assert.equal((await request(dispatch,path,{requestOrigin:"https://example.invalid"})).status,403,path);
 }
 assert.deepEqual(reads,[]);assert.deepEqual(writes,[]);
});
test("candidate provider remains disabled and cross-route token replay fails closed",async()=>{
 const {opts,reads,writes}=fixture();const dispatch=createAccountRuntimeCandidate(opts);
 const first=await request(dispatch,"/v1/ai/reply",{method:"POST"});
 assert.equal(first.status,503);assert.equal(first.body.error,"provider-disabled");
 const replay=await request(dispatch,"/v1/privacy/session-deletion",{method:"POST",body:{confirmed:true,sessionId:"session-fixture"}});
 assert.equal(replay.status,401);assert.deepEqual(replay.body,{error:"unauthenticated"});
 assert.equal(writes.length,1);assert.match(writes[0],/appCheckReplayTokens/);
 assert.ok(reads.every(path=>path.includes("appCheckReplayTokens")));
});
test("revoked account blocked from goal, receipt and session deletion routes",async()=>{
 const {opts,uid,records,reads,writes}=fixture();const dispatch=createAccountRuntimeCandidate(opts);
 const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;records.set(marker,{});
 const cases=[
 ["/v1/ai/goal-acceptance",{sessionId:"s1",sourceTurnId:"user-request-fixture-0001",assistantTurnId:"assistant-request-fixture-0001",candidateIndex:0,confirmed:true,goalTitle:"Synthetic",goalPurpose:"",goalStep:"Step",goalCriteria:"Criteria"}],
 ["/v1/ai/attempt-status",{}],
 ["/v1/privacy/session-deletion",{confirmed:true,sessionId:"session-fixture"}]
 ];
 for(const [i,[path,body]] of cases.entries()){
  const result=await request(dispatch,path,{method:"POST",body,token:"synthetic-app-check-token-revoked-"+i});
  assert.equal(result.status,403,path);assert.deepEqual(result.body,{error:"permission-denied"});
 }
 assert.ok(reads.includes(marker));assert.ok(reads.every(path=>path===marker||path.includes("appCheckReplayTokens")));assert.ok(writes.every(path=>path.includes("appCheckReplayTokens")));
});
