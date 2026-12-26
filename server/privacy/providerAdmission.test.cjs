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

const {createXaiProviderAdapter,hasTransportBoundary}=require("../ai/xaiProviderAdapter.cjs");
const {createHostedHandler,createAdmittedExecution,createProviderOwnerCheck}=require("../ai/hostedHandler.cjs");
const {PolicyError,CONSENT_VERSION}=require("../ai/policy.cjs");
const {MODEL}=require("../ai/xaiContract.cjs");
const fakeKey="xai-"+"A".repeat(40);
const syntheticReply=()=>new Response(JSON.stringify({
 model:MODEL,status:"completed",output:[{type:"message",role:"assistant",
 content:[{type:"output_text",text:"Synthetic answer."}]}],
 usage:{input_tokens:10,output_tokens:10}
}),{status:200,headers:{"content-type":"application/json"}});
function admittedAdapter(f,options={}){
 const run=createAdmittedExecution({...f.options,accountFenceEnabled:true});
 const adapter=createXaiProviderAdapter({
  requireOwnerActive:createProviderOwnerCheck({...f.options,accountFenceEnabled:true}),
  readSecret:()=>fakeKey,transport:()=>syntheticReply(),...options
 });
 return {adapter,invoke:()=>run(uid,async life=>{
  const reply=await adapter.invoke("Synthetic",null,null,null,uid,()=>life.markDispatched());
  life.markCompleted();return reply;
 })};
}
test("AD5.22a real adapter pre-transport revocation and secret failure release admission",async()=>{
 for(const stage of ["revoked","bad-secret","secret-timeout"]){
  const f=fixture();let calls=0;
  const a=admittedAdapter(f,{timeoutMs:stage==="secret-timeout"?50:2000,readSecret:async()=>{
   if(stage==="revoked"){await f.revoke();return fakeKey;}
   if(stage==="bad-secret")return "invalid-fixture";
   return new Promise(()=>{});
  },transport:()=>{calls++;throw Error("unexpected");}});
  assert.equal(hasTransportBoundary(a.adapter),true);
  await assert.rejects(a.invoke(),{code:stage==="revoked"?"permission-denied":"unavailable"});
  assert.equal(calls,0);
  if(stage!=="revoked")await f.revoke();
  assert.equal(await f.drain(),true);
 }
});
test("AD5.22a actual transport invocation with ambiguous failure retains admission",async()=>{
 for(const stage of ["sync","async","revoked-after-start"]){
  const f=fixture();let calls=0;
  const a=admittedAdapter(f,{transport:()=>{
   calls++;
   if(stage==="sync")throw Error("synthetic unknown");
   if(stage==="async")return Promise.reject(Error("synthetic unknown"));
   return f.revoke().then(()=>syntheticReply());
  }});
  await assert.rejects(a.invoke(),{code:stage==="revoked-after-start"?"permission-denied":"unavailable"});
  assert.equal(calls,1);await f.revoke();
  await assert.rejects(f.drain(),/provider-drain-pending/);
  assert.equal(f.state.get(ROOT+"/"+uid).active.length,1);
 }
});
test("AD5.22a actual completed invocation releases only after local settlement",async()=>{
 const f=fixture();const run=createAdmittedExecution({...f.options,accountFenceEnabled:true});
 const adapter=createXaiProviderAdapter({requireOwnerActive:async()=>true,readSecret:()=>fakeKey,
  transport:()=>syntheticReply()});
 await run(uid,async life=>{
  await adapter.invoke("Synthetic",null,null,null,uid,()=>life.markDispatched());
  life.markCompleted();await f.revoke();await assert.rejects(f.drain(),/provider-drain-pending/);
 });
 assert.equal(await f.drain(),true);
});
test("AD5.22a transport callback marks both legacy and fenced dispatch, never before validation",async()=>{
 let keys=0,calls=0,marks=0;
 const deps={readSecret:()=>{keys++;return fakeKey;},transport:()=>{calls++;return syntheticReply();}};
 const plain=createXaiProviderAdapter(deps);
 await assert.rejects(plain.invoke("Synthetic",null,null,null,undefined,true),{code:"unsafe-environment"});
 const guarded=createXaiProviderAdapter({...deps,requireOwnerActive:async()=>true});
 await assert.rejects(guarded.invoke("Synthetic",null,null,null,uid,true),{code:"unsafe-environment"});
 assert.equal(hasTransportBoundary({invoke:guarded.invoke}),false);
 assert.equal(keys,0);assert.equal(calls,0);assert.equal(marks,0);
 await plain.invoke("Synthetic",null,null,null,undefined,()=>marks++);
 assert.equal(marks,1);assert.equal(calls,1);
 await guarded.invoke("Synthetic",null,null,null,uid,()=>marks++);
 assert.equal(marks,2);assert.equal(calls,2);
});
function hostedFixture(){
 const f=fixture(),db=f.db;
 db.collection=path=>({doc:key=>({...db.doc(path+"/"+key),collection:kind=>db.collection(path+"/"+key+"/"+kind)})});
 // Keep the same serialized commit discipline as admission fixture.
 let tail=Promise.resolve();
 db.runTransaction=fn=>{
  const execute=async()=>{
   const pending=new Map(),get=async ref=>({exists:f.state.has(ref.path),data:()=>structuredClone(f.state.get(ref.path))});
   const set=(ref,value)=>pending.set(ref.path,structuredClone(value));
   const result=await fn({get,set,
    create(ref,value){assert.ok(!f.state.has(ref.path));set(ref,value);},
    update(ref,value){assert.ok(f.state.has(ref.path));set(ref,{...f.state.get(ref.path),...value});}});
   for(const [path,value] of pending)f.state.set(path,value);
   return result;
  };
  const next=tail.then(execute);tail=next.catch(()=>{});return next;
 };
 const requestId="request-fixture-0001",sessionId="session-fixture",message="Synthetic question.";
 const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId;
 const appId="1:599679789981:web:d4d8743dbff0fe40af1d74";
 f.state.set(session,{ownerUid:uid,chatHistory:[{id:"user-"+requestId,role:"user",content:message}]});
 f.state.set("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai",{enabled:true});
 const request={auth:{uid},app:{appId,alreadyConsumed:false},data:{requestId,sessionId,sourceTurnId:"user-"+requestId,
  message,consent:{granted:true,scope:"one-message",version:CONSENT_VERSION}}};
 return {...f,session,request,options:{db,projectId,appId,clock:()=>1795900000000,accountFenceEnabled:true,attemptRecoveryEnabled:true}};
}
test("AD5.22a actual hosted handler revocation during secret read does not leave false drain ticket",async()=>{
 const f=hostedFixture();const original=structuredClone(f.state.get(f.session));let calls=0,keys=0;
 const handle=createHostedHandler({...f.options,readSecret:async()=>{keys++;await f.revoke();return fakeKey;},
  transport:()=>{calls++;throw Error("unexpected");}});
 await assert.rejects(handle(f.request),{code:"permission-denied"});
 assert.equal(keys,1);assert.equal(calls,0);assert.deepEqual(f.state.get(f.session),original);
 assert.equal(await f.drain(),true);
});
test("AD5.22a actual hosted handler transport error conservatively blocks drain",async()=>{
 const f=hostedFixture();let calls=0;
 const handle=createHostedHandler({...f.options,readSecret:()=>fakeKey,transport:()=>{calls++;throw Error("synthetic unknown");}});
 await assert.rejects(handle(f.request),{code:"unavailable"});
 assert.equal(calls,1);await f.revoke();await assert.rejects(f.drain(),/provider-drain-pending/);
});

const {requestLedgerPath}=require("../ai/hostedBudget.cjs");
const {createHash}=require("node:crypto");
function singleRefs(f){
 const {sessionId,sourceTurnId,requestId}=f.request.data;
 const guard="_reflectAiPrivate/reflect-8fdc8/attemptOwners/"+uid+"/sessions/"+sessionId;
 return {guard,receipt:guard+"/turns/"+sourceTurnId,ledger:requestLedgerPath(uid,requestId)};
}
function chargedReply(){
 return new Response(JSON.stringify({model:MODEL,status:"completed",output:[{type:"message",role:"assistant",
  content:[{type:"output_text",text:"Synthetic answer."}]}],usage:{input_tokens:10,output_tokens:10,cost_in_usd_ticks:1000}}),
  {status:200,headers:{"content-type":"application/json"}});
}
test("C1 S3 ordinary saved source and exact receipt rechecked after secret resolution",async()=>{
 for(const change of ["delete","archive","edit","receipt","edit-and-rebind","reply-exists"]){
  const f=hostedFixture(),{guard,receipt,ledger}=singleRefs(f);let calls=0,keys=0;
  const handle=createHostedHandler({...f.options,requireKnownSettlement:true,readSecret:async()=>{
   keys++;
   const source=f.state.get(f.session),saved=source.chatHistory[0];
   if(change==="delete"){f.state.set(guard,{provenanceRevoked:true});f.state.delete(f.session);}
   if(change==="archive")source.archivedAt=new Date();
   if(change==="edit"||change==="edit-and-rebind")saved.content="Changed synthetic question.";
   if(change==="receipt")f.state.get(receipt).sessionId="other-session";
   if(change==="edit-and-rebind")f.state.get(receipt).sourceFingerprint=createHash("sha256")
    .update(JSON.stringify([saved.id,saved.content,null,null])).digest("hex");
   if(change==="reply-exists")source.chatHistory.push({id:"assistant-other",role:"assistant",sourceTurnId:saved.id,content:"Existing answer."});
   return fakeKey;
  },transport:()=>{calls++;return chargedReply();}});
  await assert.rejects(handle(f.request),{code:"permission-denied"},change);
  assert.equal(keys,1,change);assert.equal(calls,0,change);
  assert.equal(f.state.get(receipt).status,"failed_before_provider",change);
  assert.equal(f.state.get(receipt).noDispatchConfirmed,true,change);
  assert.equal(f.state.get(ledger).settlementState,"not-dispatched",change);
  assert.equal(f.state.get(ledger).actualUsdTicks,0,change);
  assert.equal(f.state.get(ROOT+"/"+uid).active.length,0,change);
 }
});
test("C1 S3 source deletion during transport cancels local delivery without declaring zero charge",async()=>{
 const f=hostedFixture(),{guard,receipt,ledger}=singleRefs(f);let calls=0,aborted=false;
 const handle=createHostedHandler({...f.options,requireKnownSettlement:true,readSecret:()=>fakeKey,transport:(_url,{signal})=>{
  calls++;f.state.set(guard,{provenanceRevoked:true});f.state.delete(f.session);
  return new Promise((resolve,reject)=>{signal.addEventListener("abort",()=>{aborted=true;reject(Error("local cancellation"));},{once:true});});
 }});
 await assert.rejects(handle(f.request),{code:"permission-denied"});
 assert.equal(calls,1);assert.equal(aborted,true);assert.equal(f.state.has(f.session),false);
 assert.equal(f.state.get(receipt).status,"failed_after_provider");
 assert.equal(f.state.get(receipt).billedPossible,true);
 assert.equal(f.state.get(ledger).actualUsdTicks,null);
 assert.equal(f.state.get(ledger).settlementState,"unknown-hold");
 assert.equal(f.state.get(ROOT+"/"+uid).active.length,1);
});
test("C1 S3 deletion or answer replacement after persistence prevents HTTP answer but preserves known charge",async()=>{
 for(const change of ["delete","replace-answer"]){
  const f=hostedFixture(),{guard,receipt,ledger}=singleRefs(f);let calls=0,changed=false;
  const transaction=f.db.runTransaction.bind(f.db);
  f.db.runTransaction=async fn=>{
   const result=await transaction(fn);
   if(!changed&&f.state.get(receipt)?.status==="persisted_reply"){
    changed=true;
    if(change==="delete"){f.state.set(guard,{provenanceRevoked:true});f.state.delete(f.session);}
    else f.state.get(f.session).chatHistory[1].content="Changed answer.";
   }
   return result;
  };
  const handle=createHostedHandler({...f.options,requireKnownSettlement:true,readSecret:()=>fakeKey,
   transport:()=>{calls++;return chargedReply();}});
  await assert.rejects(handle(f.request),{code:"permission-denied"},change);
  assert.equal(changed,true);assert.equal(calls,1);
  assert.equal(f.state.get(receipt).status,"persisted_reply");
  assert.equal(f.state.get(ledger).actualUsdTicks,1000);
  assert.equal(f.state.get(ledger).settlementState,"actual-settled");
  assert.equal(f.state.get(ROOT+"/"+uid).active.length,0);
  if(change==="delete")assert.equal(f.state.has(f.session),false);
 }
});
test("C1 S3 active exact single source persists and delivers once with known settlement",async()=>{
 const f=hostedFixture(),{guard,receipt,ledger}=singleRefs(f);let calls=0;
 f.state.set(guard,{provenanceRevoked:false});
 const handle=createHostedHandler({...f.options,requireKnownSettlement:true,readSecret:()=>fakeKey,
  transport:()=>{calls++;return chargedReply();}});
 const result=await handle(f.request);
 assert.equal(result.text,"Synthetic answer.");assert.equal(result.persistedByServer,true);assert.equal(calls,1);
 assert.equal(f.state.get(f.session).chatHistory.length,2);
 assert.equal(f.state.get(receipt).status,"persisted_reply");
 assert.equal(f.state.get(ledger).settlementState,"actual-settled");
 assert.equal(f.state.get(ROOT+"/"+uid).active.length,0);
 await assert.rejects(handle(f.request),{code:"already-exists"});assert.equal(calls,1);
});

test("C1 S3 structured single-message exact dispatch identity is required through delivery",async()=>{
 for(const tamper of [false,true]){
  const f=hostedFixture(),{receipt,ledger}=singleRefs(f);let calls=0;
  const handle=createHostedHandler({...f.options,requireKnownSettlement:true,interactionEnabled:true,
   readSecret:async()=>{
    if(tamper)f.state.get(receipt).executionDispatchDigest="a".repeat(64);
    return fakeKey;
   },
   transport:()=>{
    calls++;
    const answer={version:"reflect.interaction.v1",answer:"Synthetic answer.",intent:"understand",stage:"synthesize",
      clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],
      sourceRefs:["current-message"],unknowns:[],safetyFlags:["none"]};
    return new Response(JSON.stringify({model:MODEL,status:"completed",output:[{type:"message",role:"assistant",
     content:[{type:"output_text",text:JSON.stringify(answer)}]}],usage:{input_tokens:10,output_tokens:10,cost_in_usd_ticks:1000}}),
     {status:200,headers:{"content-type":"application/json"}});
   }});
  if(tamper){
   await assert.rejects(handle(f.request),{code:"permission-denied"});
   assert.equal(calls,0);assert.equal(f.state.get(ledger).settlementState,"not-dispatched");
  }else{
   const result=await handle(f.request);assert.equal(calls,1);
   assert.equal(result.interaction.version,"reflect.interaction.v1");
   assert.deepEqual(f.state.get(f.session).chatHistory[1].interaction,result.interaction);
   assert.equal(f.state.get(receipt).executionIdentity.promptVersion,"reflect.interaction.v1");
   assert.equal(f.state.get(ledger).settlementState,"actual-settled");
  }
 }
});
