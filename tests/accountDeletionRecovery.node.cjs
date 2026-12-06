"use strict";
const test=require("node:test"),assert=require("node:assert/strict");
const load=import("../src/security/accountDeletionRecovery.mjs");
const owner="fixture-owner",foreign="fixture-other";
async function fixture(){
 const {createAccountDeletionRecovery,ACCOUNT_DELETION_RECOVERY_KEY:key}=await load;
 const data=new Map();
 const storage={getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v)};
 const create=()=>createAccountDeletionRecovery({storage});
 return {api:create(),create,data,storage,key};
}
const start=(api,uid=owner)=>api.begin({ownerUid:uid,currentUid:uid,confirmed:true});
const observe=(api,operation,httpStatus,body,uid=owner)=>api.observeResponse({ownerUid:uid,operation,httpStatus,body});
const attention=/account-deletion-recovery-attention/;
test("AD6.3b idle and explicit same-owner intent before dispatch",async()=>{
 const f=await fixture();assert.deepEqual(f.api.inspect(),{status:"idle",suppressAutomaticGuest:false,canCheckStatus:false,canExplicitRetry:false});
 for(const input of [{ownerUid:owner,currentUid:foreign,confirmed:true},{ownerUid:owner,currentUid:owner,confirmed:false},{ownerUid:"bad/path",currentUid:"bad/path",confirmed:true}])assert.throws(()=>f.api.begin(input),attention);
 assert.equal(f.data.size,0);
 assert.deepEqual(start(f.api),{status:"unconfirmed",mayDispatch:true});
 assert.deepEqual(JSON.parse(f.data.get(f.key)),{schemaVersion:1,uid:owner,phase:"unconfirmed"});
 assert.deepEqual(start(f.api),{status:"unconfirmed",mayDispatch:false});
});
test("AD6.3b ambiguous response survives reload and Auth loss without guest recreation",async()=>{
 const f=await fixture();start(f.api);
 const reloaded=f.create();
 assert.deepEqual(reloaded.inspect(),{status:"unconfirmed",suppressAutomaticGuest:true,canCheckStatus:false,canExplicitRetry:false});
 assert.deepEqual(reloaded.inspect(owner),{status:"unconfirmed",suppressAutomaticGuest:true,canCheckStatus:true,canExplicitRetry:true});
 for(const [op,code,body] of [["intake",503,{error:"unavailable"}],["intake",401,{error:"unauthenticated"}],["status",401,{error:"reauthentication-required"}],["status",200,{status:"not-requested"}],["intake",null,null]]){
  assert.equal(observe(reloaded,op,code,body),"unconfirmed");
 }
 assert.equal(f.create().inspect().status,"unconfirmed");
});
test("AD6.3b only exact accepted response establishes accepted local evidence",async()=>{
 const f=await fixture();start(f.api);
 for(const [op,code,body] of [["intake",200,{status:"accepted"}],["status",202,{status:"accepted"}],["intake",202,{status:"accepted",uid:owner}],["status",200,{status:"completed"}],["intake",202,["accepted"]],["intake",202,{error:"accepted"}]]){
  assert.equal(observe(f.api,op,code,body),"unconfirmed");
 }
 assert.equal(observe(f.api,"intake",202,{status:"accepted"}),"accepted");
 assert.equal(f.create().inspect().status,"accepted");
});
test("AD6.3b authenticated status can recover acceptance without retry",async()=>{
 const f=await fixture();start(f.api);
 assert.equal(observe(f.api,"status",200,{status:"accepted"}),"accepted");
 assert.deepEqual(f.create().inspect(owner),{status:"accepted",suppressAutomaticGuest:true,canCheckStatus:false,canExplicitRetry:false});
 assert.deepEqual(start(f.api),{status:"accepted",mayDispatch:false});
});
test("AD6.3b acceptance never downgrades or claims completion after Auth loss",async()=>{
 const f=await fixture();start(f.api);observe(f.api,"intake",202,{status:"accepted"});
 const saved=f.data.get(f.key);
 for(const [op,code,body] of [["status",401,{error:"unauthenticated"}],["status",403,{error:"permission-denied"}],["status",200,{status:"not-requested"}],["status",200,{status:"completed"}],["intake",503,null]]){
  assert.equal(observe(f.create(),op,code,body),"accepted");assert.equal(f.data.get(f.key),saved);
 }
 assert.equal(f.create().inspect().status,"accepted");
});
test("AD6.3b different owner cannot read details replace or acknowledge pending state",async()=>{
 const f=await fixture();start(f.api);const saved=f.data.get(f.key);
 assert.deepEqual(f.api.inspect(foreign),{status:"other-owner",suppressAutomaticGuest:true,canCheckStatus:false,canExplicitRetry:false});
 assert.throws(()=>start(f.api,foreign),attention);
 assert.throws(()=>observe(f.api,"intake",202,{status:"accepted"},foreign),attention);
 assert.equal(f.data.get(f.key),saved);
});
test("AD6.3b missing intent cannot be fabricated by response",async()=>{
 const f=await fixture();assert.throws(()=>observe(f.api,"status",200,{status:"accepted"}),attention);assert.equal(f.data.size,0);
 assert.throws(()=>observe(f.api,"unknown",202,{status:"accepted"}),attention);
});
test("AD6.3b malformed or future schema fails closed without overwriting",async()=>{
 const f=await fixture();
 for(const raw of ["{",JSON.stringify({schemaVersion:2,uid:owner,phase:"accepted"}),JSON.stringify({schemaVersion:1,uid:owner,phase:"completed"}),JSON.stringify({schemaVersion:1,uid:owner,phase:"accepted",token:"unexpected"}),JSON.stringify(null),"x".repeat(513)]){
  f.data.set(f.key,raw);
  assert.equal(f.api.inspect().status,"attention");assert.equal(f.api.inspect().suppressAutomaticGuest,true);
  assert.throws(()=>start(f.api),attention);assert.equal(f.data.get(f.key),raw);
 }
});
test("AD6.3b storage blocked or nonpersistent prevents new dispatch",async()=>{
 const {createAccountDeletionRecovery}=await load;
 for(const storage of [undefined,{getItem(){throw Error("blocked");},setItem(){}},{getItem:()=>null,setItem(){throw Error("quota");}},{getItem:()=>null,setItem(){}}]){
  const api=createAccountDeletionRecovery({storage});assert.throws(()=>start(api),attention);
 }
});
test("AD6.3b recovery persists minimal metadata and nothing from response errors",async()=>{
 const f=await fixture();f.data.set("unrelated-preference","keep");start(f.api);
 observe(f.api,"intake",503,{error:"private fixture data",token:"never-persist"});
 observe(f.api,"status",200,{status:"accepted"});
 assert.deepEqual(JSON.parse(f.data.get(f.key)),{schemaVersion:1,uid:owner,phase:"accepted"});
 assert.equal(f.data.get("unrelated-preference"),"keep");assert.equal(f.data.size,2);
});


test("C1 recovery notifies same-storage observers only after readback, without payload",async()=>{
 const f=await fixture(), other=f.create(), phases=[], payloadSizes=[], unrelated=await fixture();
 let foreignNotifications=0;
 const off=other.subscribe((...args)=>{payloadSizes.push(args.length);phases.push(other.inspect().status);});
 const unrelatedOff=unrelated.api.subscribe(()=>{foreignNotifications++;});
 start(f.api);start(f.api);
 observe(f.api,"status",200,{status:"not-requested"});
 observe(f.api,"intake",202,{status:"accepted"});
 observe(f.api,"status",200,{status:"accepted"});
 assert.deepEqual(phases,["unconfirmed","accepted"]);
 assert.deepEqual(payloadSizes,[0,0]);
 assert.equal(foreignNotifications,0);
 off();off();unrelatedOff();
});
test("C1 throwing observer cannot alter durable intent or suppress another observer",async()=>{
 const f=await fixture(),phases=[];
 const off=f.api.subscribe(()=>{throw Error("synthetic observer");});
 const off2=f.create().subscribe(()=>phases.push(f.api.inspect().status));
 assert.equal(start(f.api).mayDispatch,true);
 assert.deepEqual(phases,["unconfirmed"]);
 off();off2();
 observe(f.api,"intake",202,{status:"accepted"});
 assert.deepEqual(phases,["unconfirmed"]);
});
