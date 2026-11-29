"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createAccountDrainCoordinator,ROOT}=require("./accountDrainCoordinator.cjs");
const {createProviderAdmission,ROOT:ADMISSIONS}=require("./providerAdmission.cjs");
const projectId="reflect-ai-staging",uid="owner-fixture";
const job=ROOT+"/"+uid,marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
function fixture(){
 const state=new Map(),writes=[];let tail=Promise.resolve(),now=1000;
 const db={projectId,doc:path=>({path}),runTransaction(work){
  const execute=async()=>{const pending=new Map();let wrote=false;
   const result=await work({get:async ref=>{assert.equal(wrote,false,"reads before writes");return {exists:state.has(ref.path),data:()=>state.get(ref.path)};},set(ref,value){wrote=true;pending.set(ref.path,value);},update(ref,value){wrote=true;assert.ok(state.has(ref.path));pending.set(ref.path,{...state.get(ref.path),...value});}});
   for(const [path,value] of pending){state.set(path,value);writes.push(path);}return result;
  };const next=tail.then(execute);tail=next.catch(()=>{});return next;
 }};
 const options={db,projectId,locallyEnabled:true,clock:()=>now};
 const api=createAccountDrainCoordinator(options),admission=createProviderAdmission(options);
 const revoke=()=>db.runTransaction(async tx=>{tx.set(db.doc(marker),{});tx.set(db.doc(job),{schemaVersion:1,uid,status:"waiting-drain",createdAtMs:now});});
 return {state,writes,options,api,admission,revoke,advanceClock:()=>{now+=86400000;}};
}
test("drain coordinator default off and foreign project denied",()=>{
 assert.equal(createAccountDrainCoordinator(),null);
 const f=fixture();assert.throws(()=>createAccountDrainCoordinator({...f.options,projectId:"foreign"}));
});
test("missing job or revocation cannot authorize drain",async()=>{
 const f=fixture();await assert.rejects(f.api.advance(uid),/invalid-drain-job/);
 await f.revoke();f.state.delete(marker);f.writes.length=0;
 await assert.rejects(f.api.advance(uid),/account-not-revoked/);assert.deepEqual(f.writes,[]);
});
test("pending ticket blocks drain indefinitely; release permits exact job transition",async()=>{
 const f=fixture(),ticket=await f.admission.admit(uid);await f.revoke();f.writes.length=0;
 assert.deepEqual(await f.api.advance(uid),{status:"waiting-drain"});f.advanceClock();
 assert.deepEqual(await f.api.advance(uid),{status:"waiting-drain"});assert.deepEqual(f.writes,[]);
 await f.admission.release(ticket);f.writes.length=0;
 assert.deepEqual(await f.api.advance(uid),{status:"drained"});assert.deepEqual(f.writes,[job]);
 assert.equal(f.state.get(job).drainedAtMs,86401000);
});
test("two coordinators converge without overwriting drained timestamp",async()=>{
 const f=fixture();await f.revoke();f.writes.length=0;
 const second=createAccountDrainCoordinator(f.options);
 assert.deepEqual(await Promise.all([f.api.advance(uid),second.advance(uid)]),[{status:"drained"},{status:"drained"}]);
 assert.deepEqual(f.writes,[job]);f.advanceClock();await second.advance(uid);
 assert.equal(f.state.get(job).drainedAtMs,1000);assert.deepEqual(f.writes,[job]);
});
test("malformed or foreign job and corrupt admissions fail closed",async()=>{
 const f=fixture();await f.revoke();const original=f.state.get(job);f.writes.length=0;
 f.state.set(job,{...original,uid:"foreign-fixture"});await assert.rejects(f.api.advance(uid),/invalid-drain-job/);
 f.state.set(job,original);f.state.set(ADMISSIONS+"/"+uid,{schemaVersion:1,active:null});
 await assert.rejects(f.api.advance(uid),/invalid-admission-state/);assert.deepEqual(f.writes,[]);
});
test("drained checkpoint does not bypass renewed registry or marker check",async()=>{
 const f=fixture();await f.revoke();await f.api.advance(uid);f.writes.length=0;
 f.state.set(ADMISSIONS+"/"+uid,{schemaVersion:1,active:[{id:"fixture",admittedAtMs:1000}]});
 await assert.rejects(f.api.advance(uid),/provider-drain-pending/);
 f.state.delete(marker);await assert.rejects(f.api.advance(uid),/account-not-revoked/);
 assert.deepEqual(f.writes,[]);
});
