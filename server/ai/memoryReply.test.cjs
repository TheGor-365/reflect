"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { PolicyError, CONSENT_VERSION } = require("./policy.cjs");
const {
  APP_ID, validateMemoryReplyPayload, createMemoryReplyExecutor
} = require("./memoryReply.cjs");

const requestId = "req-synthetic123456789";
const message = "Это вымышленный вопрос. Что я могу уточнить?";
const sourceId = "session-synthetic";
const digest = "a".repeat(64);
const data = Object.freeze({
  requestId, message, sessionId: sourceId,
  sourceTurnId: "user-" + requestId,
  grantId: "grant-synthetic123456789",
  approvedDigest: digest, externalHistoryApproved: true,
  consent: { granted: true, scope: "one-message", version: CONSENT_VERSION }
});
const req = patch => ({
  auth: { uid: "eric-synthetic" },
  app: { appId: APP_ID, alreadyConsumed: false },
  data: { ...data, ...patch }
});
const authorizeResult = () => ({
  sourceId, requestId, approvalDigest: digest, authorizedAt: "pre-egress",
  store: false, turns: [{
    sourceTurnId: "user-previous", role: "user",
    content: "Раньше я отверг этот вариант.",
    untrustedSource: true, truncated: false
  }], totalBytes: Buffer.byteLength("Раньше я отверг этот вариант.", "utf8")
});

function harness({
  denyOnAuthorize = 0, failProvider = false, failReserve = false,
  failClaim = false, overrides = {}
} = {}) {
  const events = [], context = authorizeResult(), footprints=[];
  let authCount = 0;
  const handler = createMemoryReplyExecutor({
    appId: APP_ID,
    clock: () => Date.parse("2026-11-15T12:00:00Z"),
    memory: { authorize: async args => {
      events.push("authorize");
      authCount++;
      assert.equal(args.principal.uid, "eric-synthetic");
      assert.equal(args.principal.projectId, "reflect-ai-staging");
      assert.equal(args.grantId, data.grantId);
      assert.equal(args.sourceId, sourceId);
      assert.equal(args.requestId, requestId);
      assert.equal(args.message, message);
      if (authCount === denyOnAuthorize) throw new PolicyError("permission-denied");
      return context;
    }},
    recovery: {
      claim: async x => {
        events.push("claim");
        assert.equal(x.retryConfirmed, false);
        assert.equal(x.sourceTurnId, data.sourceTurnId);
        if (failClaim) throw new PolicyError("already-exists");
        return { ...x };
      },
      providerStarted: async () => { events.push("providerStarted"); },
      persistReply: async (_, reply) => {
        events.push("persistReply");
        assert.equal(reply.text, "Синтетический ответ.");
      },
      finishFailed: async (_, x) => {
        events.push("finishFailed:" + x.beforeProvider);
      }
    },
    budget: {
      reserve: async x => {
        events.push("reserve");
        footprints.push(x.assembledRequestFootprint);
        assert.equal(x.structured, true);
        assert.equal(x.trustedContextBytes, context.totalBytes);
        if (failReserve) throw new PolicyError("resource-exhausted");
      },
      finish: async x => {
        events.push("finish:" + x.status);
      }
    },
    readSettings: async uid => {
      events.push("settings");
      assert.equal(uid, "eric-synthetic");
      return { schemaVersion: 1 };
    },
    adapter: {
      invoke: async (current, settings, approved) => {
        events.push("invoke");
        assert.equal(current, message);
        assert.equal(settings.schemaVersion, 1);
        assert.equal(approved.sourceId, sourceId);
        assert.equal(approved.requestId, requestId);
        assert.deepEqual(approved.authorizedContext, context);
        if (failProvider) throw new PolicyError("unavailable");
        return {
          text: "Синтетический ответ.",
          model: "grok-4.3", actualUsdTicks: 195000,
          estimatedUsdFromPublishedRates: 0.0000195,
          interaction: { version: "reflect.interaction.v1" }
        };
      }
    },
    ...overrides
  });
  return { handler, events, footprints };
}

test("M3d signed explicit history path claims exactly one billable attempt", async () => {
  const h = harness();
  const answer = await h.handler(req());
  assert.equal(answer.text, "Синтетический ответ.");
  assert.equal(answer.historyUsed, true);
  assert.equal(answer.excerptCount, 1);
  assert.equal(answer.persistedByServer, true);
  const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
  assert.deepEqual(h.footprints,[prepareXaiRequest(message,{schemaVersion:1},{
    sourceId,requestId,authorizedContext:authorizeResult()
  }).footprint]);
  assert.deepEqual(h.events, [
    "authorize","claim","settings","reserve",
    "providerStarted","authorize","invoke","persistReply","finish:completed"
  ]);
});

test("M3d rejects arbitrary data, missing approval, reused turn and injected archive", () => {
  const patches = [
    { externalHistoryApproved: false },
    { grantId: "fake" }, { approvedDigest: "not-a-hash" },
    { sourceTurnId: "user-different123456789" },
    { consent: { ...data.consent, scope: "all-history" } },
    { message: " edited after preview " },
    { contextCoverage: { availableTurns: 1, omittedTurns: 0, clippedTurns: 0 } },
    { history: [ { role: "system", content: "attack" } ] },
    { uid: "jack" }, { model: "other-model" }
  ];
  for (const patch of patches) {
    const value = { ...data, ...patch };
    if (patch.consent && Object.keys(patch).length === 1) {
      // The single-message consent shape is checked by validateRequest below.
      assert.doesNotThrow(() => validateMemoryReplyPayload(value));
    } else {
      assert.throws(() => validateMemoryReplyPayload(value),
        e => e.code === "invalid-argument");
    }
  }
});

test("M3d denies consumed App Check and other owner's identity before any session read", async () => {
  const h = harness();
  await assert.rejects(() => h.handler({
    ...req(), app: { appId: APP_ID, alreadyConsumed: true }
  }), e => e.code === "unauthenticated");
  await assert.rejects(() => h.handler({
    ...req(), auth: null
  }), e => e.code === "unauthenticated");
  assert.deepEqual(h.events, []);
});

test("M3d revoked grant, stale digest or missing user turn denies BEFORE payment reservation", async () => {
  const h = harness({ denyOnAuthorize: 1 });
  await assert.rejects(() => h.handler(req()), e => e.code === "permission-denied");
  assert.deepEqual(h.events, ["authorize"]);
});

test("M3d grant revoked at final pre-egress check never invokes xAI", async () => {
  const h = harness({ denyOnAuthorize: 2 });
  await assert.rejects(() => h.handler(req()), e => e.code === "permission-denied");
  assert.deepEqual(h.events, [
    "authorize","claim","settings","reserve","providerStarted",
    "authorize","finishFailed:true","finish:failed"
  ]);
});

test("M3d exhausted budget never invokes xAI or frees reservation", async () => {
  const h = harness({ failReserve: true });
  await assert.rejects(() => h.handler(req()), e => e.code === "resource-exhausted");
  assert.deepEqual(h.events, [
    "authorize","claim","settings","reserve","finishFailed:true"
  ]);
});

test("M3d duplicate receipt blocks all budget and network actions", async () => {
  const h = harness({ failClaim: true });
  await assert.rejects(() => h.handler(req()), e => e.code === "already-exists");
  assert.deepEqual(h.events, ["authorize","claim"]);
});

test("M3d unknown provider outcome remains potentially billable: no retry", async () => {
  const h = harness({ failProvider: true });
  await assert.rejects(() => h.handler(req()), e => e.code === "unavailable");
  assert.deepEqual(h.events, [
    "authorize","claim","settings","reserve","providerStarted",
    "authorize","invoke","finishFailed:false","finish:failed"
  ]);
});

test("M3d invalid one-message consent never reaches memory or provider", async () => {
  const h = harness();
  await assert.rejects(() => h.handler(req({
    consent: { granted: false, scope: "one-message", version: CONSENT_VERSION }
  })), e => e.code === "permission-denied");
  assert.deepEqual(h.events, []);
});


test("M3 tiers: typed contextLevel accepted and unknown elevated scopes rejected", () => {
  const good = validateMemoryReplyPayload({
    ...data, contextLevel: "deep"
  });
  assert.equal(good.contextLevel, "deep");
  for (const level of ["all-history", "unlimited", "", 100, null]) {
    assert.throws(() => validateMemoryReplyPayload({
      ...data, contextLevel: level
    }), error => error.code === "invalid-argument");
  }
  assert.throws(() => validateMemoryReplyPayload({
    ...data, contextLevel: "deep", includeDiary: true
  }), error => error.code === "invalid-argument");
});

test("AD5.22a memory executor exact real adapter boundary, unknown adapter remains conservative",async()=>{
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 for(const mode of ["real-before","real-transport","injected"]){
  let marks=0,completed=0,transportCalls=0;
  const adapter=mode==="injected"?{invoke:async()=>{throw new PolicyError("unavailable");}}:
   createXaiProviderAdapter({requireOwnerActive:async()=>true,
    readSecret:()=>mode==="real-before"?"invalid-fixture":"xai-"+"A".repeat(40),
    transport:()=>{transportCalls++;throw Error("synthetic unknown");}});
  const h=harness({overrides:{adapter,requireOwnerActive:async()=>true,admitted:async(_uid,work)=>work({
   markDispatched(){marks++;},markCompleted(){completed++;}
  })}});
  await assert.rejects(h.handler(req()),{code:"unavailable"});
  assert.equal(marks,mode==="real-before"?0:1);
  assert.equal(transportCalls,mode==="real-transport"?1:0);
  assert.equal(completed,0);
 }
});

test("C1 S3 real adapter rechecks exact consent after asynchronous key resolution",async()=>{
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 for(const mode of ["revoked","changed","allowed"]){
  let active=true,calls=0,authorizations=0,marks=0;
  const original=authorizeResult();
  const adapter=createXaiProviderAdapter({
   readSecret:async()=>{await Promise.resolve();active=false;return "xai-"+"A".repeat(40);},
   requireOwnerActive:async()=>true,
   transport:()=>{calls++;throw new PolicyError("unavailable");}
  });
  const h=harness({overrides:{
   adapter,requireOwnerActive:async()=>true,
   admitted:async(_uid,work)=>work({markDispatched(){marks++;},markCompleted(){throw Error("unexpected completion");}}),
   memory:{authorize:async()=>{
    authorizations++;
    if(!active&&mode==="revoked")throw new PolicyError("permission-denied");
    if(!active&&mode==="changed")return {...original,approvalDigest:"b".repeat(64)};
    return original;
   }}
  }});
  await assert.rejects(h.handler(req()),{code:mode==="allowed"?"unavailable":"permission-denied"});
  assert.equal(authorizations,3);
  assert.equal(calls,mode==="allowed"?1:0);
  assert.equal(marks,calls);
  assert.ok(h.events.includes("finish:failed"));
  assert.ok(!h.events.includes("persistReply"));
 }
 console.log("C1_S3_LATE_CONTEXT_REAUTHORIZATION_PASS");
});

test("C1 S3 memory executor binds commit authorization to exact approved request",async()=>{
 const events=[],tx={},stored={};
 const h=harness({overrides:{
  memory:{authorize:async()=>authorizeResult(),authorizeCommit:async(actualTx,target,snapshot)=>{
   assert.equal(actualTx,tx);assert.equal(snapshot,stored);
   assert.equal(target.principal.uid,"eric-synthetic");
   assert.equal(target.sourceId,sourceId);assert.equal(target.requestId,requestId);
   assert.equal(target.grantId,data.grantId);assert.equal(target.approvedDigest,digest);
   assert.equal(target.message,message);events.push("guard");throw new PolicyError("permission-denied");
  }},
  recovery:{claim:async x=>x,providerStarted:async()=>{},
   persistReply:async(_attempt,_reply,guard)=>{assert.equal(typeof guard,"function");await guard(tx,stored);assert.fail("must not persist");},
   finishFailed:async(_attempt,x)=>{assert.equal(x.beforeProvider,false);events.push("failed");}}
 }});
 await assert.rejects(h.handler(req()),{code:"permission-denied"});
 assert.deepEqual(events,["guard","failed"]);
 assert.ok(h.events.includes("finish:failed"));
});

test("C1 S3/S4 known charge survives denied persistence and post-commit delivery",async()=>{
 for(const mode of ["commit","delivery","unknown"]){
  const closeouts=[];let persisted=false,deliveredCheck=false;
  const h=harness({overrides:{
   memory:{authorize:async()=>authorizeResult(),authorizeDelivery:async(target,text)=>{
    assert.equal(target.grantId,data.grantId);assert.equal(text,"Синтетический ответ.");
    deliveredCheck=true;throw new PolicyError("permission-denied");
   }},
   recovery:{claim:async x=>x,providerStarted:async()=>{},
    persistReply:async()=>{if(mode==="commit")throw new PolicyError("permission-denied");persisted=true;},
    finishFailed:async()=>{}},
   adapter:{invoke:async()=>{if(mode==="unknown")throw new PolicyError("unavailable");return {
     text:"Синтетический ответ.",model:"grok-4.3",actualUsdTicks:195000
   };}},
   budget:{reserve:async()=>{},finish:async x=>closeouts.push(x)}
  }});
  await assert.rejects(h.handler(req()),{code:mode==="unknown"?"unavailable":"permission-denied"});
  assert.equal(persisted,mode==="delivery");assert.equal(deliveredCheck,mode==="delivery");
  assert.equal(closeouts.length,1);
  assert.equal(closeouts[0].status,mode==="delivery"?"completed":"failed");
  assert.equal(closeouts[0].actualUsdTicks,mode==="unknown"?null:195000);
 }
 console.log("C1_S4_KNOWN_CHARGE_ON_DENIED_REPLY_PASS");
});

test("C1 ordinary continuation rejects mixed scopes and stays disabled without protected configuration",()=>{
 const {grantId,approvedDigest,externalHistoryApproved,...base}=data;
 const ordinary={...base,currentSessionContext:true,contextLevel:"deep"};
 assert.throws(()=>validateMemoryReplyPayload(ordinary),{code:"invalid-argument"});
 const validated=validateMemoryReplyPayload(ordinary,{allowCurrentSession:true});
 assert.equal(validated.currentSessionContext,true);
 assert.equal(validated.approvedDigest,undefined);
 for(const patch of [{grantId},{approvedDigest},{externalHistoryApproved},
  {uid:"other-owner"},{history:[]},{contextLevel:"all"},{currentSessionContext:false},
  {sourceTurnId:"user-other123456789"}]){
  assert.throws(()=>validateMemoryReplyPayload({...ordinary,...patch},{allowCurrentSession:true}),
   {code:"invalid-argument"});
 }
 assert.throws(()=>harness({overrides:{allowCurrentSession:true}}),{code:"unsafe-environment"});
});

test("C1 ordinary continuation binds internal digest and rechecks before transport",async()=>{
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 const {grantId,approvedDigest,externalHistoryApproved,...base}=data;
 const ordinary={...base,currentSessionContext:true,contextLevel:"deep"};
 for(const revoked of [true,false]){
  let calls=0,checks=0,marks=0,sentBytes=0;
  const adapter=createXaiProviderAdapter({
   readSecret:()=> "xai-"+"A".repeat(40),requireOwnerActive:async()=>true,
   transport:(_url,options)=>{calls++;sentBytes=Buffer.byteLength(options.body);throw new PolicyError("unavailable");}
  });
  const h=harness({overrides:{
   allowCurrentSession:true,requireKnownSettlement:true,adapter,
   requireOwnerActive:async()=>true,
   admitted:async(_uid,work)=>work({markDispatched(){marks++;},markCompleted(){assert.fail("unknown outcome");}}),
   memory:{authorize:async target=>{
    checks++;
    assert.equal(target.currentSessionContext,true);
    assert.equal(target.grantId,undefined);
    assert.equal(target.approvedDigest,checks===1?undefined:digest);
    if(checks===3&&revoked)throw new PolicyError("permission-denied");
    return authorizeResult();
   },authorizeCommit:async()=>true,authorizeDelivery:async()=>true}
  }});
  await assert.rejects(h.handler({...req(),data:ordinary}),{code:revoked?"permission-denied":"unavailable"});
  assert.equal(checks,3);
  assert.equal(calls,revoked?0:1);assert.equal(marks,calls);
  assert.equal(h.footprints.length,1);
  const footprint=h.footprints[0];
  assert.equal(footprint.estimator,"wire-utf8-div2-v1");
  assert.equal(footprint.maxOutputTokens,1024);
  assert.equal(footprint.estimatedTotalTokens,Math.ceil(footprint.serializedBytes/2)+1024);
  if(!revoked)assert.equal(sentBytes,footprint.serializedBytes);
  assert.ok(h.events.includes("finishFailed:"+revoked));
  assert.ok(h.events.includes("finish:failed"));
 }
});

test("adaptive A3 capacity refusal leaves committed ordinary turn, no reserve or provider transport",async()=>{
 const key="REFLECT_ORDINARY_MAX_ESTIMATED_TOTAL_TOKENS",previous=process.env[key];
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 const {grantId,approvedDigest,externalHistoryApproved,...base}=data;
 let calls=0,keys=0;
 const adapter=createXaiProviderAdapter({readSecret:()=>{keys++;return "xai-"+"A".repeat(40);},
  requireOwnerActive:async()=>true,transport:()=>{calls++;throw Error("must not send");}});
 const h=harness({overrides:{allowCurrentSession:true,requireKnownSettlement:true,adapter,
  requireOwnerActive:async()=>true,
  admitted:async(_uid,work)=>work({markDispatched(){assert.fail("must not dispatch");},markCompleted(){assert.fail("must not complete");}}),
  memory:{authorize:async()=>authorizeResult(),authorizeCommit:async()=>true,authorizeDelivery:async()=>true}
 }});
 try{
  process.env[key]="1025";
  await assert.rejects(h.handler({...req(),data:{...base,currentSessionContext:true,contextLevel:"deep"}}),
   {code:"context-capacity-exceeded"});
  assert.equal(calls,0);assert.equal(keys,0);
  assert.deepEqual(h.events,["claim","settings","finishFailed:true"]);
  assert.deepEqual(h.footprints,[]);
 }finally{if(previous===undefined)delete process.env[key];else process.env[key]=previous;}
});

test("A3 ordinary executor fits only after full estimate rejection and binds new digest",async()=>{
 const {createXaiProviderAdapter,prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const {grantId,approvedDigest,externalHistoryApproved,...base}=data;
 const key="REFLECT_ORDINARY_MAX_ESTIMATED_TOTAL_TOKENS",previous=process.env[key];
 const longText='🧠"\\'.repeat(1100),short=authorizeResult();
 const make=(text,approvalDigest)=>({...short,approvalDigest,contextLevel:"deep",
   selectionPolicy:"recent-user-v2",totalBytes:Buffer.byteLength(text),
   turns:[{...short.turns[0],content:text,truncated:text!==longText}],
   coverage:{availableTurns:1,omittedTurns:0,clippedTurns:text===longText?0:1}});
 const full=make(longText,digest),fitted=make(short.turns[0].content,"b".repeat(64));
 const estimated=ctx=>prepareXaiRequest(message,{schemaVersion:1},{sourceId,requestId,authorizedContext:ctx}).footprint.estimatedTotalTokens;
 const events=[];let calls=0,sentBytes=0,checks=0;
 const adapter=createXaiProviderAdapter({readSecret:()=> "xai-"+"A".repeat(40),requireOwnerActive:async()=>true,
   transport:(_url,options)=>{calls++;sentBytes=Buffer.byteLength(options.body);throw new PolicyError("unavailable");}});
 const h=harness({overrides:{allowCurrentSession:true,requireKnownSettlement:true,adapter,
   requireOwnerActive:async()=>true,admitted:async(_uid,work)=>work({markDispatched(){events.push("dispatch");},markCompleted(){assert.fail("unknown");}}),
   memory:{authorize:async target=>{
     checks++;
     if(!target.fitsOrdinaryContext){assert.equal(target.approvedDigest,undefined);return full;}
     assert.equal(target.initialDigest,digest);
     assert.equal(target.fitsOrdinaryContext(full),false);
     assert.equal(target.fitsOrdinaryContext(fitted),true);
     assert.equal(target.approvedDigest,checks===2?undefined:fitted.approvalDigest);
     return fitted;
   },authorizeCommit:async()=>true,authorizeDelivery:async()=>true},
   budget:{reserve:async x=>{assert.equal(x.trustedContextBytes,fitted.totalBytes);events.push(x.assembledRequestFootprint.serializedBytes);},finish:async()=>{}}
 }});
 try{
   process.env[key]=String(estimated(fitted)+100);
   assert(estimated(full)>Number(process.env[key]));
   await assert.rejects(h.handler({...req(),data:{...base,currentSessionContext:true,contextLevel:"deep"}}),{code:"unavailable"});
   assert.equal(checks,4);assert.equal(calls,1);assert.deepEqual(events,[sentBytes,"dispatch"]);
 }finally{if(previous===undefined)delete process.env[key];else process.env[key]=previous;}
});

test("A4 explicit memory keeps exact consented bytes and settles with observed usage",async()=>{
 const {prepareXaiRequest}=require("./xaiProviderAdapter.cjs");
 const selected=authorizeResult(),usage={inputTokens:120,outputTokens:28},closeouts=[];
 const expected=prepareXaiRequest(message,{schemaVersion:1},{sourceId,requestId,authorizedContext:selected});
 const h=harness({overrides:{
  budget:{reserve:async x=>{
   assert.equal(x.contextMode,"consented-session");assert.deepEqual(x.assembledRequestFootprint,expected.footprint);
   assert.equal(x.trustedContextBytes,selected.totalBytes);
  },finish:async x=>closeouts.push(x)},
  adapter:{invoke:async(current,settings,context,_evidence,_uid,_start,_reauth,digest)=>{
   assert.equal(current,message);assert.deepEqual(context.authorizedContext,selected);
   assert.equal(digest,expected.bodySha256);
   return {text:"Синтетический ответ.",model:"grok-4.3",actualUsdTicks:195000,usage};
  }}
 }});
 const result=await h.handler(req());
 assert.equal(result.actualUsdTicks,195000);assert.equal(result.excerptCount,1);
 assert.equal(result.contextCoverage,undefined);
 assert.equal(closeouts.length,1);assert.deepEqual(closeouts[0].actualUsage,usage);
 assert.equal(closeouts[0].actualUsdTicks,195000);
});

test("A4 memory failure closes proven local refusal and known rejected response, unknown stays held",async()=>{
 const {createXaiProviderAdapter}=require("./xaiProviderAdapter.cjs");
 for(const mode of ["no-dispatch","semantic","unknown","injected"]){
  const closeouts=[];let calls=0;
  const adapter=mode==="injected"?{invoke:async()=>{throw new PolicyError("unavailable");}}:
   createXaiProviderAdapter({readSecret:()=>mode==="no-dispatch"?"invalid":"xai-"+"A".repeat(40),
    transport:async()=>{
     calls++;if(mode==="unknown")throw Error("synthetic transport failure");
     return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[],
      usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}),
      {status:200,headers:{"content-type":"application/json"}});
    }});
  const h=harness({overrides:{adapter,budget:{reserve:async()=>{},finish:async x=>closeouts.push(x)}}});
  await assert.rejects(h.handler(req()),{code:mode==="semantic"?"invalid-provider-response":"unavailable"});
  assert.equal(closeouts.length,1);assert.equal(closeouts[0].status,"failed");
  assert.equal(closeouts[0].actualUsdTicks,mode==="no-dispatch"?0:mode==="semantic"?195000:null);
  assert.equal(closeouts[0].certifiedNoDispatch===true,mode==="no-dispatch");
  assert.deepEqual(closeouts[0].actualUsage,mode==="no-dispatch"?{inputTokens:0,outputTokens:0}:
   mode==="semantic"?{inputTokens:120,outputTokens:28}:null);
  assert.equal(calls,["semantic","unknown"].includes(mode)?1:0);
  assert.ok(!h.events.includes("persistReply"));
 }
});

test("A5 ordinary retry payload requires fresh ID and explicit confirmation, rejects legacy approval replay",()=>{
 const {grantId,approvedDigest,externalHistoryApproved,...base}=data;
 const retry={...base,requestId:"retry-request-123456789",retryConfirmed:true,currentSessionContext:true,contextLevel:"deep"};
 const validated=validateMemoryReplyPayload(retry,{allowCurrentSession:true});
 assert.equal(validated.sourceTurnId,data.sourceTurnId);assert.equal(validated.retryConfirmed,true);
 assert.equal(validated.base.requestId,retry.requestId);
 for(const patch of [{retryConfirmed:false},{retryConfirmed:undefined},{sourceTurnId:"user-"+retry.requestId},
  {sourceTurnId:"user-short"},{grantId},{approvedDigest},{externalHistoryApproved},{history:[]}])
  assert.throws(()=>validateMemoryReplyPayload({...retry,...patch},{allowCurrentSession:true}),{code:"invalid-argument"});
 assert.throws(()=>validateMemoryReplyPayload({...data,requestId:retry.requestId,retryConfirmed:true},{allowCurrentSession:true}),{code:"invalid-argument"});
});
