"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const modules=Promise.all([import("../src/security/accountDeletionRecovery.mjs"),import("../src/api/accountDeletionTransport.mjs")]);
const owner="fixture-owner",foreign="fixture-other",origin="http://127.0.0.1:19380",id="fixture-id-token-".repeat(3),app="fixture-app-check-".repeat(3);
const input={ownerUid:owner,confirmed:true};
async function fixture(){
 const [r,t]=await modules, data=new Map(),calls=[],tokenCalls=[];
 const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 const recovery=r.createAccountDeletionRecovery({storage});
 const user={uid:owner,async getIdToken(force){tokenCalls.push(force);return id;}};
 const auth={currentUser:user};
 let reply=async()=>({status:202,json:async()=>({status:"accepted"})});
 const opts={enabled:true,origin,auth,recovery,getLimitedUseToken:async()=>({token:app}),fetchImpl:async(u,o)=>{calls.push([u,o]);return reply(u,o);}};
 return {api:t.createDemoAccountDeletionTransport(opts),factory:t.createDemoAccountDeletionTransport,opts,storage,recovery,user,auth,calls,tokenCalls,reply:f=>{reply=f;},data};
}
const response=(status,body)=>async()=>({status,json:async()=>body});
test("AD6.4a default off and loopback-only configuration",async()=>{
 const f=await fixture();assert.equal(f.factory(),null);
 for(const origin of ["https://example.invalid","http://localhost:19380","http://127.0.0.1:19380/path","http://127.0.0.1:19380/","http://127.0.0.1"])assert.throws(()=>f.factory({...f.opts,origin}),/unsafe-account-deletion-transport/);
 assert.equal(f.calls.length,0);
});
test("AD6.4a explicit intake persists intent before exact authenticated dispatch",async()=>{
 const f=await fixture();f.reply(async(u,o)=>{
  assert.equal(f.recovery.inspect(owner).status,"unconfirmed");
  assert.equal(u,origin+"/v1/privacy/account-deletion");
  assert.equal(o.method,"POST");assert.equal(o.credentials,"omit");assert.equal(o.redirect,"error");assert.equal(o.cache,"no-store");
  assert.deepEqual(JSON.parse(o.body),{confirmed:true});
  assert.equal(o.headers.Authorization,"Bearer "+id);assert.equal(o.headers["X-Firebase-AppCheck"],app);
  return {status:202,json:async()=>({status:"accepted"})};
 });
 assert.deepEqual(await f.api.start(input),{outcome:"accepted",status:"accepted"});
 assert.deepEqual(f.tokenCalls,[true]);assert.equal(f.calls.length,1);
 assert.equal(f.recovery.inspect().status,"accepted");
 assert.equal((await f.api.start(input)).outcome,"not-sent");
 assert.equal((await f.api.retry(input)).outcome,"not-sent");assert.equal(f.calls.length,1);
});
test("AD6.4a confirmation and current UID required before tokens or network",async()=>{
 const f=await fixture();
 for(const a of [{ownerUid:owner,confirmed:false},{ownerUid:foreign,confirmed:true},{}])assert.equal((await f.api.start(a)).outcome,"not-sent");
 assert.equal(f.calls.length,0);assert.equal(f.tokenCalls.length,0);assert.equal(f.recovery.inspect().status,"idle");
});
test("AD6.4a token failure or identity switch before dispatch leaves no new intent",async()=>{
 const f=await fixture();
 f.user.getIdToken=async()=>{throw Error("private token failure");};
 assert.equal((await f.api.start(input)).outcome,"not-sent");
 f.user.getIdToken=async()=>{f.auth.currentUser={uid:owner};return id;};
 assert.equal((await f.api.start(input)).outcome,"not-sent");
 assert.equal(f.calls.length,0);assert.equal(f.recovery.inspect().status,"idle");
});
test("AD6.4a storage failure blocks dispatch",async()=>{
 const f=await fixture();f.storage.setItem=()=>{throw Error("quota");};
 assert.equal((await f.api.start(input)).outcome,"not-sent");assert.equal(f.calls.length,0);
});
test("AD6.4a lost response remains pending and explicit status recovers without mutation",async()=>{
 const f=await fixture();f.reply(async()=>{throw Error("lost");});
 assert.deepEqual(await f.api.start(input),{outcome:"unknown",status:"unconfirmed"});
 assert.equal(f.calls.length,1);
 assert.equal((await f.api.start(input)).outcome,"not-sent");
 f.reply(response(200,{status:"accepted"}));
 assert.deepEqual(await f.api.checkStatus({ownerUid:owner}),{outcome:"accepted",status:"accepted"});
 assert.equal(f.calls[1][0],origin+"/v1/privacy/account-deletion/status");
 assert.equal(f.calls[1][1].body,"{}");
 assert.equal(f.calls.length,2);
});
test("AD6.4a not-requested and denied status retain uncertainty with explicit retry only",async()=>{
 const f=await fixture();f.reply(response(503,{error:"unavailable"}));await f.api.start(input);
 f.reply(response(200,{status:"not-requested"}));
 assert.deepEqual(await f.api.checkStatus({ownerUid:owner}),{outcome:"observed-not-requested",status:"unconfirmed"});
 f.reply(response(401,{error:"reauthentication-required"}));
 assert.deepEqual(await f.api.checkStatus({ownerUid:owner}),{outcome:"rejected",status:"unconfirmed",code:"reauthentication-required"});
 assert.equal((await f.api.retry({ownerUid:owner,confirmed:false})).outcome,"not-sent");
 f.reply(response(202,{status:"accepted"}));assert.equal((await f.api.retry(input)).outcome,"accepted");
 assert.equal(f.calls.length,4);
});
test("AD6.4a Auth loss or different user after dispatch cannot attribute response",async()=>{
 for(const next of [null,{uid:foreign},{uid:owner}]){
  const f=await fixture();f.reply(async()=>{f.auth.currentUser=next;return {status:202,json:async()=>({status:"accepted"})};});
  assert.equal((await f.api.start(input)).outcome,"unknown");
  assert.equal(f.recovery.inspect().status,"unconfirmed");assert.equal(f.calls.length,1);
 }
});
test("AD6.4a unknown response shape and dependency errors cannot fabricate acceptance",async()=>{
 for(const [status,body] of [[200,{status:"accepted"}],[202,{status:"accepted",uid:owner}],[202,{status:"completed"}],[503,{status:"accepted"}],[401,{error:"unauthenticated",extra:true}]]){
  const f=await fixture();f.reply(response(status,body));assert.equal((await f.api.start(input)).outcome,"unknown");assert.equal(f.recovery.inspect().status,"unconfirmed");
 }
 const f=await fixture();f.reply(async()=>{throw Object.assign(Error("fake"),{outcome:"accepted",status:"completed"});});
 assert.equal((await f.api.start(input)).outcome,"unknown");assert.equal(f.recovery.inspect().status,"unconfirmed");
});
test("AD6.4a timeout after dispatch preserves intent and never retries automatically",async()=>{
 const f=await fixture();f.reply(()=>new Promise(()=>{}));
 const api=f.factory({...f.opts,timeoutMs:10});
 assert.equal((await api.start(input)).outcome,"unknown");assert.equal(f.calls.length,1);
 assert.equal(f.calls[0][1].signal.aborted,true);assert.equal(f.recovery.inspect().status,"unconfirmed");
});
test("AD6.4a duplicate in-flight request and foreign recovery blocked",async()=>{
 const f=await fixture();let release,entered;
 const ready=new Promise(r=>{entered=r;});
 f.reply(()=>{entered();return new Promise(r=>{release=r;});});
 const p=f.api.start(input);await ready;
 assert.equal((await f.api.retry(input)).code,"busy");release({status:503,json:async()=>({error:"unavailable"})});
 await p;f.auth.currentUser={uid:foreign,getIdToken:async()=>id};
 assert.equal((await f.api.checkStatus({ownerUid:foreign})).outcome,"not-sent");
 assert.equal((await f.api.start({ownerUid:foreign,confirmed:true})).outcome,"not-sent");assert.equal(f.calls.length,1);
});


test("AD6.5c.4 concurrent local accepted marker cannot turn ambiguous response into correlated acceptance",async()=>{
 const f=await fixture();
 const [r]=await modules;
 f.reply(async()=>{
  f.storage.setItem(r.ACCOUNT_DELETION_RECOVERY_KEY,JSON.stringify({schemaVersion:1,uid:owner,phase:"accepted"}));
  return {status:503,json:async()=>({error:"unavailable"})};
 });
 assert.deepEqual(await f.api.start(input),{outcome:"unknown",status:"unconfirmed"});
 assert.equal(f.calls.length,1);
});
test("AD6.5c.4 principal replacement during accepted notification suppresses transport success",async()=>{
 const f=await fixture();
 const off=f.recovery.subscribe(()=>{
  if(f.recovery.inspect(owner).status==="accepted")f.auth.currentUser={...f.user};
 });
 assert.equal((await f.api.start(input)).outcome,"unknown");
 assert.equal(f.recovery.inspect(owner).status,"accepted");
 assert.equal(f.calls.length,1);off();
});
