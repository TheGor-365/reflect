"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {createAccountDeletionHttp,PATH,STATUS_PATH}=require("./accountDeletionHttp.cjs");
const {createAccountDeletionJob,FLAG}=require("./accountDeletionJob.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const {APP_ID,ORIGIN}=require("./provenanceRetentionDeletionHttp.cjs");
const projectId="reflect-ai-staging",now=1700000000000,uid="alice";
const marker=MARKERS+"/"+uid,job=JOBS+"/"+uid;
function fixture(){
 const state=new Map([[FLAG,{enabled:true}]]),app={options:{projectId}};
 let queue=Promise.resolve(),abort=false;
 const db={projectId,doc:path=>({path}),collection:()=>({where:()=>({limit:()=>({get:async()=>({empty:true})})})}),batch:()=>({delete(){},async commit(){}}),
 runTransaction(fn){
 const task=queue.then(async()=>{
 const pending=new Map(state);
 const result=await fn({get:async ref=>({exists:pending.has(ref.path),data:()=>pending.get(ref.path)}),
 create(ref,data){assert.equal(pending.has(ref.path),false);pending.set(ref.path,data);},
 update(ref,data){pending.set(ref.path,{...pending.get(ref.path),...data});}});
 if(abort&&pending.has(job)&&!state.has(job))throw Error("synthetic-rollback");
 state.clear();for(const [k,v] of pending)state.set(k,v);return result;
 });queue=task.catch(()=>{});return task;
 }};
 const auth={app,verifyIdToken:async(_,revoked)=>{assert.equal(revoked,true);return {uid,auth_time:now/1000,firebase:{sign_in_provider:"password"}};},getUser:async()=>({uid,disabled:false})};
 const appCheck={app,verifyToken:async(_,opts)=>{assert.equal(opts.consume,true);return {appId:APP_ID,alreadyConsumed:false,token:{exp:now/1000+60}};}};
 const opts={db,projectId,auth,appCheck,locallyEnabled:true,clock:()=>now};
 let i=0;const input=()=>({body:{confirmed:true},idToken:"i".repeat(30),appCheckToken:"synthetic-token-"+String(++i).padStart(20,"0")});
 return {state,opts,input,api:createAccountDeletionJob(opts),abort:()=>{abort=true;}};
}

async function send(handler,{body={confirmed:true},method="POST",url=PATH,origin=ORIGIN,token="synthetic-token-"+require("node:crypto").randomUUID(),authorization="Bearer "+"i".repeat(30),headers={}}={}){
 const payload=Buffer.from(JSON.stringify(body)),req=Readable.from([payload]);
 Object.assign(req,{url,method,headers:{origin,authorization,"x-firebase-appcheck":token,"content-type":"application/json","content-length":String(payload.length),...headers}});
 const res={writeHead(status,headers){this.status=status;this.headers=headers;},end(raw){this.body=raw?JSON.parse(raw):null;}};
 await handler(req,res);return res;
}
test("AD4.4 default off, exact route, method, origin and preflight",async()=>{
 assert.equal(createAccountDeletionHttp(),null);
 const f=fixture(),handler=createAccountDeletionHttp(f.opts);
 assert.equal((await send(handler,{method:"OPTIONS"})).status,204);
 assert.equal((await send(handler,{url:PATH+"?x=1"})).status,404);
 assert.equal((await send(handler,{method:"GET"})).status,404);
 const denied=await send(handler,{origin:"https://foreign.invalid"});assert.equal(denied.status,403);assert.equal(denied.headers["access-control-allow-origin"],undefined);
 assert.equal(f.state.size,1);
});
test("AD4.4 rejects forged owner, malformed length and oversized request before storage",async()=>{
 const f=fixture(),handler=createAccountDeletionHttp(f.opts);
 for(const input of [{body:{confirmed:true,uid:"bob"}},{body:{confirmed:false}},{body:{confirmed:true,padding:"x".repeat(300)}},{headers:{"content-length":"-1"}},{headers:{"content-length":"1"}}]){
  const result=await send(handler,input);assert.equal(result.status,400);assert.deepEqual(result.body,{error:"invalid-argument"});
 }
 assert.equal((await send(handler,{authorization:"invalid"})).status,401);assert.equal(f.state.size,1);
});
test("AD4.4 accepted response, replay denial and fresh-token idempotency",async()=>{
 const f=fixture(),handler=createAccountDeletionHttp(f.opts),token="synthetic-token-fixed-0001";
 const result=await send(handler,{token});assert.equal(result.status,202);assert.deepEqual(result.body,{status:"accepted"});assert.equal(result.headers["cache-control"],"no-store, private");
 const before=structuredClone(f.state.get(job));
 assert.equal((await send(handler,{token})).status,401);
 assert.equal((await send(handler)).status,202);
 assert.deepEqual(f.state.get(job),before);
});
test("AD4.4 disabled flag and rollback redact internal failure",async()=>{
 for(const mode of ["disabled","rollback"]){
  const f=fixture(),handler=createAccountDeletionHttp(f.opts);if(mode==="disabled")f.state.set(FLAG,{enabled:false});else f.abort();
  const result=await send(handler);assert.equal(result.status,503);assert.deepEqual(result.body,{error:"unavailable"});assert.equal(f.state.has(marker),false);assert.equal(f.state.has(job),false);
 }
});

test("AD4.5 status is read-only for owner, including disabled intake flag",async()=>{
 const f=fixture(),handler=createAccountDeletionHttp(f.opts);
 const status=()=>send(handler,{url:STATUS_PATH,body:{}});
 assert.deepEqual((await status()).body,{status:"not-requested"});
 assert.equal(f.state.has(marker),false);assert.equal(f.state.has(job),false);
 assert.equal((await send(handler)).status,202);
 const before=structuredClone(f.state.get(job));
 f.state.set(FLAG,{enabled:false});
 const result=await status();assert.equal(result.status,200);assert.deepEqual(result.body,{status:"accepted"});
 assert.deepEqual(f.state.get(job),before);
});
test("AD4.5 status rejects caller UID, replay, revoked auth and partial state",async()=>{
 const f=fixture(),handler=createAccountDeletionHttp(f.opts),token="synthetic-status-fixed-0001";
 assert.equal((await send(handler,{url:STATUS_PATH,body:{uid:"bob"}})).status,400);
 assert.equal((await send(handler,{url:STATUS_PATH,body:{},token})).status,200);
 assert.equal((await send(handler,{url:STATUS_PATH,body:{},token})).status,401);
 f.state.set(marker,{schemaVersion:1,uid,revokedAtMs:now});
 assert.equal((await send(handler,{url:STATUS_PATH,body:{}})).status,503);
 f.opts.auth.verifyIdToken=async()=>{throw Error("auth/id-token-revoked");};
 assert.equal((await send(handler,{url:STATUS_PATH,body:{}})).status,401);
 assert.equal(f.state.has(job),false);
});
