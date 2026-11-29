"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createProviderAdmission,ROOT,LIMIT}=require("./providerAdmission.cjs");
const projectId="reflect-ai-staging",uid="owner-fixture",marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
function fixture(){
 const state=new Map();let tail=Promise.resolve(),now=1000;
 const db={projectId,doc:path=>({path}),runTransaction(work){
  const execute=async()=>{const pending=new Map();const result=await work({get:async ref=>({exists:state.has(ref.path),data:()=>state.get(ref.path)}),set:(ref,value)=>pending.set(ref.path,value)});for(const [path,value] of pending)state.set(path,value);return result;};
  const next=tail.then(execute);tail=next.catch(()=>{});return next;
 }};
 const options={db,projectId,locallyEnabled:true,clock:()=>now};
 const revoke=()=>db.runTransaction(async tx=>tx.set(db.doc(marker),{}));
 const api=createProviderAdmission(options);
 return {state,db,api,options,revoke,advance:()=>{now+=86400000;},drain:()=>db.runTransaction(tx=>api.requireDrained(tx,uid))};
}
test("admission defaults off and foreign metadata rejected",()=>{
 assert.equal(createProviderAdmission(),null);const f=fixture();assert.throws(()=>createProviderAdmission({...f.options,projectId:"foreign"}));
});
test("replicas share bounded admission and cannot admit after revocation",async()=>{
 const f=fixture(),other=createProviderAdmission(f.options);
 const tickets=await Promise.all(Array.from({length:LIMIT},(_,i)=>(i%2?other:f.api).admit(uid)));
 assert.equal(new Set(tickets.map(t=>t.id)).size,LIMIT);
 await assert.rejects(other.admit(uid),/admission-capacity/);
 await f.revoke();await assert.rejects(f.api.admit(uid),/account-revoked/);
 await assert.rejects(f.drain(),/provider-drain-pending/);
 for(const t of tickets)assert.equal(await other.release(t),true);
 assert.equal(await f.drain(),true);
});
test("revocation and admission serialize with no late admission",async()=>{
 const f=fixture();const admitted=f.api.admit(uid);const revoked=f.revoke();const late=f.api.admit(uid);
 const outcomes=await Promise.allSettled([admitted,revoked,late]);
 assert.equal(outcomes[0].status,"fulfilled");assert.equal(outcomes[2].status,"rejected");
 await assert.rejects(f.drain(),/provider-drain-pending/);
});
test("crashed ticket never expires into false drain",async()=>{
 const f=fixture();await f.api.admit(uid);await f.revoke();f.advance();
 await assert.rejects(f.drain(),/provider-drain-pending/);
});
test("release is exact and idempotent; drain requires account marker",async()=>{
 const f=fixture(),ticket=await f.api.admit(uid);
 assert.equal(await f.api.release({...ticket,id:"foreign-ticket"}),false);
 assert.equal(await f.api.release(ticket),true);assert.equal(await f.api.release(ticket),false);
 await assert.rejects(f.drain(),/account-not-revoked/);await f.revoke();assert.equal(await f.drain(),true);
});
test("malformed admission state fails closed for drain and settlement",async()=>{
 const f=fixture();const ticket=await f.api.admit(uid);f.state.set(ROOT+"/"+uid,{schemaVersion:1,active:null});
 await assert.rejects(f.api.release(ticket),/invalid-admission-state/);await f.revoke();await assert.rejects(f.drain(),/invalid-admission-state/);
});

test("admitted handler retains ticket through settlement and releases after revocation",async()=>{
 const f=fixture();
 const {createAdmittedExecution}=require("../ai/hostedHandler.cjs");
 const run=createAdmittedExecution({...f.options,accountFenceEnabled:true});
 await run(uid,async life=>{
  life.markDispatched();
  await f.revoke();
  await assert.rejects(f.drain(),/provider-drain-pending/);
  life.markCompleted();
  await assert.rejects(f.drain(),/provider-drain-pending/);
 });
 assert.equal(await f.drain(),true);
 await assert.rejects(run(uid,()=>assert.fail("unexpected work")),{code:"permission-denied"});
});
test("pre-dispatch failure releases ticket but ambiguous provider failure retains it",async()=>{
 const f=fixture();
 const {createAdmittedExecution}=require("../ai/hostedHandler.cjs");
 const run=createAdmittedExecution({...f.options,accountFenceEnabled:true});
 await assert.rejects(run(uid,()=>{throw Error("synthetic preflight");}),/synthetic preflight/);
 assert.equal(f.state.get(ROOT+"/"+uid).active.length,0);
 await assert.rejects(run(uid,life=>{life.markDispatched();throw Error("synthetic unknown");}),/synthetic unknown/);
 await f.revoke();assert.equal(f.state.get(ROOT+"/"+uid).active.length,1);
 await assert.rejects(f.drain(),/provider-drain-pending/);
});

test("A3.8 inspection requires revoked owner and never mutates or expires tickets",async()=>{
 const f=fixture(),ticket=await f.api.admit(uid);
 await assert.rejects(f.api.inspectRevoked(uid),/account-not-revoked/);
 await f.revoke();f.advance();const before=structuredClone(f.state);
 const result=await f.api.inspectRevoked(uid);
 assert.deepEqual(result,{status:"attention",pendingCount:1,tickets:[{id:ticket.id,admittedAtMs:1000}]});
 assert.deepEqual(f.state,before);assert.ok(Object.isFrozen(result.tickets[0]));
 await assert.rejects(f.drain(),/provider-drain-pending/);
 await f.api.release(ticket);
 assert.deepEqual(await f.api.inspectRevoked(uid),{status:"drained",pendingCount:0,tickets:[]});
});
test("A3.8 inspection denies invalid scope and corrupt state",async()=>{
 const f=fixture();await f.revoke();
 await assert.rejects(f.api.inspectRevoked("../foreign"),/invalid-admission-scope/);
 f.state.set(ROOT+"/"+uid,{schemaVersion:1,active:null});
 await assert.rejects(f.api.inspectRevoked(uid),/invalid-admission-state/);
});
