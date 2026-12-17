"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createAccountDeletionJob,FLAG}=require("./accountDeletionJob.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS,createAccountDrainCoordinator}=require("./accountDrainCoordinator.cjs");
const {APP_ID}=require("./provenanceRetentionDeletionHttp.cjs");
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
test("AD4 default off and foreign project",()=>{assert.equal(createAccountDeletionJob(),null);const f=fixture();assert.throws(()=>createAccountDeletionJob({...f.opts,projectId:"foreign"}));});
test("AD4 concurrent repeat creates exact pair once and integrates drain",async()=>{
 const f=fixture();assert.deepEqual(await Promise.all([f.api.request(f.input()),f.api.request(f.input())]),[{status:"accepted"},{status:"accepted"}]);
 assert.deepEqual(f.state.get(marker),{schemaVersion:1,uid,revokedAtMs:now});
 assert.deepEqual(f.state.get(job),{schemaVersion:1,uid,createdAtMs:now,status:"waiting-drain"});
 assert.equal(f.state.has(MARKERS+"/bob"),false);
 const drain=createAccountDrainCoordinator(f.opts);assert.deepEqual(await drain.advance(uid),{status:"drained"});
 assert.deepEqual(await f.api.request(f.input()),{status:"accepted"});assert.equal(f.state.get(job).status,"drained");
});
test("AD4 disabled flag, partial state and rollback never create pair",async()=>{
 for(const mode of ["disabled","partial","rollback"]){
 const f=fixture();if(mode==="disabled")f.state.set(FLAG,{enabled:false});if(mode==="partial")f.state.set(marker,{});if(mode==="rollback")f.abort();
 await assert.rejects(f.api.request(f.input()),/account-deletion-unavailable|invalid-account-deletion-state|synthetic-rollback/);
 assert.equal(f.state.has(job),false);assert.equal(f.state.has(marker),mode==="partial");
 }
});
test("AD4 rejects forged owner and replay, preserves existing job",async()=>{
 const f=fixture();await assert.rejects(f.api.request({...f.input(),body:{confirmed:true,uid:"bob"}}),/invalid-account-deletion-request/);
 const input=f.input();await f.api.request(input);await assert.rejects(f.api.request(input),/account-deletion-unauthenticated/);
 assert.equal(f.state.has(JOBS+"/bob"),false);
 f.state.set(job,{...f.state.get(job),uid:"bob"});await assert.rejects(f.api.request(f.input()),/invalid-account-deletion-state/);
});

test("AD4.3 expired authorization during transaction read never creates pair",async()=>{
 const f=fixture();let time=now;
 const original=f.opts.db.runTransaction;
 f.opts.db.runTransaction=fn=>original(tx=>fn({...tx,get:async ref=>{
  const result=await tx.get(ref);if(ref.path===job)time=now+301000;return result;
 }}));
 const api=createAccountDeletionJob({...f.opts,clock:()=>time});
 await assert.rejects(api.request(f.input()),/account-deletion-reauthentication-required/);
 assert.equal(f.state.has(marker),false);assert.equal(f.state.has(job),false);
});
test("AD4.3 transaction callback retry rechecks freshness without token replay",async()=>{
 const f=fixture();let time=now,checks=0;
 const original=f.opts.db.runTransaction;
 f.opts.db.runTransaction=fn=>original(async tx=>{
  // Simulate an aborted first attempt before writes; retry after expiry.
  const result=await fn({...tx,create(ref,data){if(ref.path!==marker&&ref.path!==job)tx.create(ref,data);}});
  if(result?.status==="accepted"){time=now+301000;return fn(tx);}
  return result;
 });
 const verify=f.opts.appCheck.verifyToken;
 f.opts.appCheck.verifyToken=async(...args)=>{checks++;return verify(...args);};
 const api=createAccountDeletionJob({...f.opts,clock:()=>time});
 await assert.rejects(api.request(f.input()),/account-deletion-reauthentication-required/);
 assert.equal(checks,1);assert.equal(f.state.has(marker),false);assert.equal(f.state.has(job),false);
});
test("AD4.3 rejects extra marker or job fields without rewriting either",async()=>{
 for(const path of [marker,job]){
  const f=fixture();await f.api.request(f.input());
  f.state.set(path,{...f.state.get(path),unexpected:true});
  const prior=structuredClone(f.state.get(path));
  await assert.rejects(f.api.request(f.input()),/invalid-account-deletion-state/);
  assert.deepEqual(f.state.get(path),prior);
 }
});

const {ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
const binding=BINDINGS+"/"+uid;
function boundFixture({guest=false}={}){
 const f=fixture();
 let user={uid,disabled:false,metadata:{creationTime:new Date(now-86400000).toUTCString()},
  providerData:guest?[]:[{providerId:"password",uid:"fixture@example.invalid"}],
  ...(guest?{}:{email:"fixture@example.invalid",emailVerified:false})};
 f.opts.auth.getUser=async()=>user;
 f.opts.auth.verifyIdToken=async(_,check)=>{
  assert.equal(check,true);
  return {uid,auth_time:now/1000,iat:now/1000,firebase:{sign_in_provider:guest?"anonymous":"password"},...(guest?{}:{email:"fixture@example.invalid"})};
 };
 const options={...f.opts,allowGuest:guest,identityBindingEnabled:true,identityBindingKey:Buffer.alloc(32,7)};
 return {...f,options,api:createAccountDeletionJob(options),change:delta=>{user={...user,...delta};}};
}
test("AD6.2a bound intake creates exact private triple and preserves v1 pair",async()=>{
 for(const guest of [false,true]){
  const f=boundFixture({guest});
  assert.deepEqual(await f.api.status(f.input()),{status:"not-requested"});
  assert.equal(f.state.has(binding),false);
  assert.deepEqual(await Promise.all([f.api.request(f.input()),f.api.request(f.input())]),[{status:"accepted"},{status:"accepted"}]);
  assert.deepEqual(f.state.get(marker),{schemaVersion:1,uid,revokedAtMs:now});
  assert.deepEqual(f.state.get(job),{schemaVersion:1,uid,createdAtMs:now,status:"waiting-drain"});
  const saved=structuredClone(f.state.get(binding));
  assert.deepEqual(Object.keys(saved).sort(),["identity","revokedAtMs","schemaVersion","uid"]);
  assert.equal(saved.identity.kind,guest?"guest":"password");
  assert.match(saved.identity.fingerprint,/^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(saved).includes("fixture@example.invalid"),false);
  assert.deepEqual(await f.api.status(f.input()),{status:"accepted"});
  assert.deepEqual(await f.api.request(f.input()),{status:"accepted"});
  assert.deepEqual(f.state.get(binding),saved);
 }
});
test("AD6.2a binding rolls back with intake and never backfills legacy or orphan state",async()=>{
 const f=boundFixture();f.abort();
 await assert.rejects(f.api.request(f.input()),/synthetic-rollback/);
 for(const p of [marker,job,binding])assert.equal(f.state.has(p),false);
 const legacy=boundFixture();
 await createAccountDeletionJob(legacy.opts).request(legacy.input());
 const before=structuredClone(legacy.state.get(job));
 await assert.rejects(legacy.api.request(legacy.input()),/account-identity-attention/);
 assert.equal(legacy.state.has(binding),false);assert.deepEqual(legacy.state.get(job),before);
 const orphan=boundFixture();orphan.state.set(binding,{});
 await assert.rejects(orphan.api.request(orphan.input()),/account-identity-attention/);
 assert.equal(orphan.state.has(marker),false);assert.equal(orphan.state.has(job),false);
});
test("AD6.2a changed identity, malformed binding or wrong key cannot overwrite intake",async()=>{
 for(const mode of ["recreated","email-verified","provider","bad-record","key"]){
  const f=boundFixture();await f.api.request(f.input());
  if(mode==="recreated")f.change({metadata:{creationTime:new Date(now-1000).toUTCString()}});
  if(mode==="email-verified")f.change({emailVerified:true});
  if(mode==="provider")f.change({providerData:[{providerId:"google.com",uid:"different"}]});
  if(mode==="bad-record")f.state.set(binding,{...f.state.get(binding),extra:true});
  const api=mode==="key"?createAccountDeletionJob({...f.options,identityBindingKey:Buffer.alloc(32,8)}):f.api;
  const before=[marker,job,binding].map(p=>structuredClone(f.state.get(p)));
  await assert.rejects(api.status(f.input()),/account-identity-attention/);
  await assert.rejects(api.request(f.input()),/account-identity-attention/);
  assert.deepEqual([marker,job,binding].map(p=>f.state.get(p)),before);
 }
});
test("AD6.2a guest linked during authorization observation fails closed before pair",async()=>{
 const f=boundFixture({guest:true});
 let reads=0;
 const get=f.opts.auth.getUser;
 f.opts.auth.getUser=async id=>{
  reads++;
  const user=await get(id);
  return reads>=3?{...user,email:"linked@example.invalid",providerData:[{providerId:"password",uid:"linked@example.invalid"}]}:user;
 };
 await assert.rejects(f.api.request(f.input()),/account-identity-attention/);
 assert.equal(reads,3);
 for(const p of [marker,job,binding])assert.equal(f.state.has(p),false);
});
test("AD6.2a identity binding opt-in requires dedicated key and current identity metadata",async()=>{
 const f=boundFixture();
 assert.throws(()=>createAccountDeletionJob({...f.options,identityBindingKey:null}),/unsafe-account-identity-binding/);
 assert.throws(()=>createAccountDeletionJob({...f.options,identityBindingEnabled:false}),/unsafe-account-identity-binding/);
 f.change({metadata:{}});
 await assert.rejects(f.api.request(f.input()),/account-identity-attention/);
 for(const p of [marker,job,binding])assert.equal(f.state.has(p),false);
});
