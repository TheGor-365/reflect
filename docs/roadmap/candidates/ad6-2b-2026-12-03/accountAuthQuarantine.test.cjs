"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const {createDemoAccountAuthQuarantine,ROOT,FLAG}=require("./accountAuthQuarantine.cjs");
const {createAccountIdentityBinding,ROOT:BINDINGS}=require("./accountIdentityBinding.cjs");
const {ROOT:MARKERS}=require("./accountRevocationFence.cjs");
const {ROOT:JOBS}=require("./accountDrainCoordinator.cjs");
const uid="synthetic-owner",project="demo-reflect-r139",key=Buffer.alloc(32,19),started=1700000000000;
const path=ROOT+"/"+uid,m=MARKERS+"/"+uid,j=JOBS+"/"+uid,b=BINDINGS+"/"+uid;
function fixture({guest=false}={}){
 let now=started+10000,failDisable=false,failRevoke=false,failCommit=false;
 let user={uid,disabled:false,metadata:{creationTime:new Date(started-86400000).toUTCString()},
  providerData:guest?[]:[{providerId:"password",uid:"fixture@example.invalid"}],
  ...(guest?{}:{email:"fixture@example.invalid",emailVerified:false})};
 const identity=createAccountIdentityBinding({key});
 const binding=identity.record(uid,started,identity.observe(user,{uid,provider:guest?"anonymous":"password",authTime:started/1000,email:user.email}));
 const state=new Map([[FLAG,{enabled:true}],[m,{schemaVersion:1,uid,revokedAtMs:started}],
  [j,{schemaVersion:1,uid,createdAtMs:started,status:"waiting-drain"}],[b,binding]]);
 const events=[];
 const db={projectId:project,doc:p=>({path:p}),async runTransaction(fn){
  const pending=new Map(state);
  const result=await fn({get:async r=>({exists:pending.has(r.path),data:()=>structuredClone(pending.get(r.path))}),
   create(r,d){assert.equal(pending.has(r.path),false);pending.set(r.path,structuredClone(d));},
   set(r,d){pending.set(r.path,structuredClone(d));}});
  if(failCommit&&pending.get(path)?.phase!==state.get(path)?.phase){failCommit=false;throw Error("private firestore failure");}
  state.clear();for(const [k,v] of pending)state.set(k,v);return result;
 }};
 const auth={app:{options:{projectId:project}},async getUser(id){assert.equal(id,uid);return structuredClone(user);},
  async updateUser(id,delta){assert.equal(id,uid);assert.deepEqual(delta,{disabled:true});assert.equal(state.get(path).phase,"disable-pending");
   events.push("disable");user.disabled=true;if(failDisable){failDisable=false;throw Error("private transport failure");}},
  async revokeRefreshTokens(id){assert.equal(id,uid);assert.equal(user.disabled,true);assert.equal(state.get(path).phase,"revoke-pending");
   events.push("revoke");user.tokensValidAfterTime=new Date(Math.floor(now/1000)*1000).toUTCString();if(failRevoke){failRevoke=false;throw Error("private revoke failure");}}};
 const env={GCLOUD_PROJECT:project,REFLECT_R139_EMULATOR:"1",FIRESTORE_EMULATOR_HOST:"127.0.0.1:19381",FIREBASE_AUTH_EMULATOR_HOST:"127.0.0.1:19399"};
 const opts={db,auth,key,locallyEnabled:true,env,clock:()=>now};
 return {state,events,opts,auth,api:createDemoAccountAuthQuarantine(opts),change:d=>{user={...user,...d};},tick:()=>{now+=2000;},failDisable:()=>{failDisable=true;},failRevoke:()=>{failRevoke=true;},failCommit:()=>{failCommit=true;}};
}
const attention={message:"account-quarantine-attention"};
test("AD6.2b default off and demo scope enforced before IO",async()=>{
 assert.equal(createDemoAccountAuthQuarantine(),null);
 const f=fixture();
 for(const opts of [{...f.opts,env:{...f.opts.env,GCLOUD_PROJECT:"reflect-ai-staging"}},
  {...f.opts,env:{...f.opts.env,GOOGLE_APPLICATION_CREDENTIALS:"unexpected"}},{...f.opts,auth:{...f.auth,app:{options:{projectId:"reflect-ai-staging"}}}}])
  assert.throws(()=>createDemoAccountAuthQuarantine(opts),/unsafe-account-quarantine/);
 f.opts.env.REFLECT_R139_EMULATOR="0";await assert.rejects(f.api.advance(uid),attention);
 assert.deepEqual(f.events,[]);assert.equal(f.state.has(path),false);
});
test("AD6.2b guest and password durable quarantine steps preserve intake",async()=>{
 for(const guest of [false,true]){
  const f=fixture({guest});const before=[m,j,b].map(p=>structuredClone(f.state.get(p)));
  assert.deepEqual(await f.api.advance(uid),{status:"disable-pending"});assert.deepEqual(f.events,[]);
  f.tick();assert.deepEqual(await f.api.advance(uid),{status:"revoke-pending"});assert.deepEqual(f.events,["disable"]);
  f.tick();assert.deepEqual(await f.api.advance(uid),{status:"auth-quarantined"});assert.deepEqual(f.events,["disable","revoke"]);
  const receipt=structuredClone(f.state.get(path));assert.equal(receipt.phase,"quarantined");assert.equal(JSON.stringify(receipt).includes("fixture@example.invalid"),false);
  assert.deepEqual(await f.api.advance(uid),{status:"auth-quarantined"});assert.deepEqual(f.state.get(path),receipt);assert.deepEqual(f.events,["disable","revoke"]);
  assert.deepEqual([m,j,b].map(p=>f.state.get(p)),before);
 }
});
test("AD6.2b ambiguous disable and revoke retry without false completion",async()=>{
 const f=fixture();await f.api.advance(uid);
 f.failDisable();await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.get(path).phase,"disable-pending");
 await f.api.advance(uid);assert.deepEqual(f.events,["disable"]);assert.equal(f.state.get(path).phase,"revoke-pending");
 f.failRevoke();await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.get(path).phase,"revoke-pending");
 f.tick();assert.deepEqual(await f.api.advance(uid),{status:"auth-quarantined"});assert.deepEqual(f.events,["disable","revoke","revoke"]);
});
test("AD6.2b failed receipt write recovers after confirmed external operation",async()=>{
 const f=fixture();f.failCommit();await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.has(path),false);assert.deepEqual(f.events,[]);
 await f.api.advance(uid);f.failCommit();await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.get(path).phase,"disable-pending");
 await f.api.advance(uid);assert.deepEqual(f.events,["disable"]);
 f.failCommit();await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.get(path).phase,"revoke-pending");
 f.tick();await f.api.advance(uid);assert.deepEqual(f.events,["disable","revoke","revoke"]);
});
test("AD6.2b missing binding disabled flag malformed job and changed identity fail closed",async()=>{
 for(const mode of ["legacy","flag","job","changed","disabled","wrong-key"]){
  const f=fixture();
  if(mode==="legacy")f.state.delete(b);
  if(mode==="flag")f.state.set(FLAG,{enabled:false});
  if(mode==="job")f.state.set(j,{...f.state.get(j),extra:true});
  if(mode==="changed")f.change({emailVerified:true});
  if(mode==="disabled")f.change({disabled:true});
  const api=mode==="wrong-key"?createDemoAccountAuthQuarantine({...f.opts,key:Buffer.alloc(32,20)}):f.api;
  await assert.rejects(api.advance(uid),attention);assert.equal(f.state.has(path),false);assert.deepEqual(f.events,[]);
 }
});
test("AD6.2b changed identity or authority after intent blocks external calls",async()=>{
 for(const mode of ["linked","flag","receipt"]){
  const f=fixture({guest:true});await f.api.advance(uid);
  if(mode==="linked")f.change({email:"linked@example.invalid",providerData:[{providerId:"password",uid:"linked@example.invalid"}],emailVerified:false});
  if(mode==="flag")f.state.set(FLAG,{enabled:false});
  if(mode==="receipt")f.state.set(path,{...f.state.get(path),extra:true});
  await assert.rejects(f.api.advance(uid),attention);assert.deepEqual(f.events,[]);assert.equal(f.state.get(path).phase,"disable-pending");
 }
});
test("AD6.2b stale revocation evidence and later reenabled identity never report quarantine",async()=>{
 const f=fixture();await f.api.advance(uid);await f.api.advance(uid);
 f.auth.revokeRefreshTokens=async()=>{f.events.push("revoke-without-evidence");};
 await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.get(path).phase,"revoke-pending");
 f.auth.revokeRefreshTokens=async()=>{f.change({tokensValidAfterTime:new Date(started+10000).toUTCString()});};
 await f.api.advance(uid);f.change({disabled:false});
 await assert.rejects(f.api.advance(uid),attention);assert.equal(f.state.get(path).phase,"quarantined");
});
test("AD6.2b duplicate in-process invocation does not overlap external calls",async()=>{
 const f=fixture();await f.api.advance(uid);
 let release,entered;const wait=new Promise(r=>{release=r;});const ready=new Promise(r=>{entered=r;});
 const update=f.auth.updateUser;f.auth.updateUser=async(...args)=>{entered();await wait;return update(...args);};
 const pending=f.api.advance(uid);await ready;
 assert.deepEqual(await f.api.advance(uid),{status:"busy"});release();
 assert.deepEqual(await pending,{status:"revoke-pending"});assert.deepEqual(f.events,["disable"]);
});
