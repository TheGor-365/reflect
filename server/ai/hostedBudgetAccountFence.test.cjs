"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHostedBudget,ordinaryMoneyLimits,ORDINARY_ACCOUNTING_VERSION}=require("./hostedBudget.cjs");
const {estimateReservationTicks}=require("./xaiCost.cjs");
const projectId="reflect-ai-staging",uid="alice",nowMs=1795900000000;
const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
const flag="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai";
const input={uid,requestId:"request-fixture-0001",message:"synthetic",nowMs};
function fixture(enabled=true,quotaEnv={},verifySettlementEvidence=null){
 const docs=new Map([[flag,{enabled:true}]]),reads=[];
 let tail=Promise.resolve(),failCommit=false;
 const db={projectId,doc:path=>({path}),collection(path){
   return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};
 },runTransaction(fn){
   const execute=async()=>{
   const writes=[];
   const result=await fn({async get(ref){reads.push(ref.path);return {exists:docs.has(ref.path),data:()=>docs.get(ref.path)};},
    set(ref,data,opts){writes.push(()=>docs.set(ref.path,opts?.merge?{...docs.get(ref.path),...data}:data));},
    create(ref,data){writes.push(()=>{assert.equal(docs.has(ref.path),false);docs.set(ref.path,data);});},
    update(ref,data){writes.push(()=>{assert.equal(docs.has(ref.path),true);docs.set(ref.path,{...docs.get(ref.path),...data});});}});
   if(failCommit){failCommit=false;throw Error("synthetic-commit-failure");}
   writes.forEach(write=>write());return result;
   };
   const next=tail.then(execute,execute);tail=next.catch(()=>{});return next;
 }};
 return {docs,reads,failNextCommit(){failCommit=true;},api:createHostedBudget(db,projectId,{accountFenceEnabled:enabled,quotaEnv,verifySettlementEvidence})};
}
test("revoked account cannot reserve new budget",async()=>{
 const f=fixture();f.docs.set(marker,{});const before=structuredClone(f.docs);
 await assert.rejects(f.api.reserve(input),/account-revoked/);
 assert.deepEqual(f.reads,[marker]);assert.deepEqual(f.docs,before);
});
test("existing reservation settles after revocation without new reservation or refund",async()=>{
 const f=fixture();await f.api.reserve(input);
 const key=[...f.docs.keys()].find(k=>k.includes("/requestLedger/"));
 assert.ok(key);f.docs.set(marker,{});
 const before=structuredClone(f.docs);
 await f.api.finish({uid,requestId:input.requestId,status:"completed",nowMs,actualUsdTicks:1});
 assert.equal(f.docs.get(key).status,"completed");
 assert.equal(f.docs.get(key).actualUsdTicks,1);
 for(const [k,v] of before)if(k!==key)assert.deepEqual(f.docs.get(k),v);
 assert.equal(f.docs.size,before.size);
 await assert.rejects(f.api.reserve({...input,requestId:"request-fixture-0002"}),/account-revoked/);
 const settled=structuredClone(f.docs);
 await assert.rejects(f.api.finish({uid,requestId:"missing-request-0001",status:"failed",nowMs}),{name:"PolicyError",code:"missing-reservation",message:"AI request rejected by server policy."});
 assert.deepEqual(f.docs,settled);
});
test("default off retains compatibility and foreign owner marker does not block active owner",async()=>{
 const legacy=fixture(false);legacy.docs.set(marker,{});await legacy.api.reserve(input);
 assert.equal(legacy.reads.includes(marker),false);
 const active=fixture();active.docs.set(marker.replace("/alice","/bob"),{});
 await active.api.reserve(input);assert.equal(active.reads[0],marker);
});

test("ordinary assembled footprint reserves full estimated tokens and estimated cost",async()=>{
 const f=fixture(), footprint={estimator:"wire-utf8-div2-v1",serializedBytes:3201,
  estimatedInputTokens:1601,maxOutputTokens:1024,estimatedTotalTokens:2625};
 await f.api.reserve({...input,structured:true,trustedContextBytes:10,assembledRequestFootprint:footprint});
 const key=[...f.docs.keys()].find(k=>k.includes("/requestLedger/"));
 assert.deepEqual(f.docs.get(key).assembledRequestFootprint,footprint);
 assert.equal(f.docs.get(key).reservedTokens,2625);
 assert.equal(f.docs.get(key).reservedUsdTicks,45612500);
 assert.equal(f.docs.get(key).accountingVersion,ORDINARY_ACCOUNTING_VERSION);
 const other=fixture();
 const bad=[{...footprint,body:"private"},{...footprint,estimatedInputTokens:1},{...footprint,maxOutputTokens:512}];
 for(const value of bad)await assert.rejects(other.api.reserve({...input,structured:true,trustedContextBytes:10,
  assembledRequestFootprint:value}),{code:"invalid-argument"});
 assert.deepEqual(other.reads,[]);
 assert.equal(other.docs.size,1);
});

test("ordinary full envelope over capacity fails before transactional writes",async()=>{
 const f=fixture();
 const footprint={estimator:"wire-utf8-div2-v1",serializedBytes:40000,estimatedInputTokens:20000,
  maxOutputTokens:1024,estimatedTotalTokens:21024};
 await assert.rejects(f.api.reserve({...input,structured:true,trustedContextBytes:10,
  assembledRequestFootprint:footprint}),{code:"context-capacity-exceeded"});
 assert.deepEqual(f.reads,[]);assert.equal(f.docs.size,1);
});

test("A3 ordinary budget accepts larger authorized excerpts while legacy stays bounded",async()=>{
 const f=fixture(),footprint={estimator:"wire-utf8-div2-v1",serializedBytes:18000,
  estimatedInputTokens:9000,maxOutputTokens:1024,estimatedTotalTokens:10024};
 await f.api.reserve({...input,structured:true,trustedContextBytes:5000,assembledRequestFootprint:footprint});
 const key=[...f.docs.keys()].find(k=>k.includes("/requestLedger/"));
 assert.equal(f.docs.get(key).reservedTokens,10024);
 const legacy=fixture();
 await assert.rejects(legacy.api.reserve({...input,structured:true,trustedContextBytes:5000}),{code:"invalid-argument"});
 assert.equal(legacy.reads.length,0);
});

const ordinaryFootprint=Object.freeze({estimator:"wire-utf8-div2-v1",serializedBytes:3201,
 estimatedInputTokens:1601,maxOutputTokens:1024,estimatedTotalTokens:2625});
const ordinaryInput={...input,structured:true,trustedContextBytes:10,assembledRequestFootprint:ordinaryFootprint};
const records=f=>({
 ledger:[...f.docs.keys()].find(k=>k.includes("/requestLedger/")),
 owner:[...f.docs.keys()].find(k=>k.includes("/ownerDays/")),
 global:[...f.docs.keys()].find(k=>k.includes("/globalDays/"))
});
const receipt=(patch={})=>({uid,requestId:input.requestId,status:"completed",nowMs,
 actualUsdTicks:195000,actualUsage:{inputTokens:200,outputTokens:100},...patch});
test("A4 ordinary known lower/equal/higher actual cost and usage reconcile atomically",async()=>{
 for(const [cost,tokens,state] of [[195000,300,"actual-settled"],[45612500,2625,"actual-settled"],
  [600000000,30000,"actual-exceeds-reserve"]]){
  const f=fixture();await f.api.reserve(ordinaryInput);const k=records(f);
  const x=receipt({actualUsdTicks:cost,actualUsage:{inputTokens:tokens-100,outputTokens:100}});
  await f.api.finish(x);
  for(const key of [k.owner,k.global]){
   assert.equal(f.docs.get(key).moneyTicks,cost);
   assert.equal(f.docs.get(key).reservedTokens,tokens);
  }
  const entry=f.docs.get(k.ledger);
  assert.equal(entry.reservedUsdTicks,45612500);assert.equal(entry.reservedTokens,2625);
  assert.equal(entry.actualUsdTicks,cost);assert.equal(entry.settlementState,state);
  assert.equal(entry.overReserved,cost>45612500);assert.equal(entry.overReservedTokens,tokens>2625);
  assert.deepEqual(f.docs.get(flag),{enabled:true});
  assert.equal(f.docs.get(k.owner).count,1);
  const settled=structuredClone(f.docs);
  await f.api.finish(x);assert.deepEqual(f.docs,settled);
  await assert.rejects(f.api.finish({...x,actualUsdTicks:cost+1}),{code:"already-exists"});
  await assert.rejects(f.api.finish({...x,actualUsage:{...x.actualUsage,outputTokens:101}}),{code:"already-exists"});
  await assert.rejects(f.api.finish({...x,status:"failed"}),{code:"already-exists"});
  assert.deepEqual(f.docs,settled);
  if(state==="actual-exceeds-reserve")await assert.rejects(f.api.reserve({...ordinaryInput,
   requestId:"request-fixture-0002",nowMs:nowMs+61000}),{code:"resource-exhausted"});
 }
});
test("A4 unknown cost holds both aggregates, known cost without usage keeps token hold",async()=>{
 for(const cost of [null,0]){
  const f=fixture();await f.api.reserve(ordinaryInput);const k=records(f);
  await f.api.finish(receipt({status:"failed",actualUsdTicks:cost,actualUsage:cost===null?{inputTokens:200,outputTokens:100}:null}));
  for(const key of [k.owner,k.global]){
   assert.equal(f.docs.get(key).moneyTicks,cost===null?45612500:0);
   assert.equal(f.docs.get(key).reservedTokens,2625);
  }
  assert.equal(f.docs.get(k.ledger).settlementState,cost===null?"unknown-hold":"actual-settled");
  assert.equal(f.docs.get(k.owner).count,1);
 }
});
test("A4 settlement uses reservation day, survives revocation, preserves another day's counters",async()=>{
 const f=fixture();await f.api.reserve(ordinaryInput);const k=records(f);
 const nextDay=nowMs+86400000;
 await f.api.reserve({...ordinaryInput,requestId:"request-fixture-0002",nowMs:nextDay});
 const oldDay=f.docs.get(k.ledger).day;
 const other=[...f.docs.entries()].filter(([key,value])=>key!==flag&&value.day!==oldDay);
 f.docs.set(marker,{});
 await f.api.finish(receipt({nowMs:nextDay}));
 assert.equal(f.docs.get(k.owner).moneyTicks,195000);
 assert.equal(f.docs.get(k.global).reservedTokens,300);
 for(const [key,value] of other)assert.deepEqual(f.docs.get(key),value);
 assert.equal(f.docs.get(k.ledger).day,oldDay);
 await assert.rejects(f.api.reserve({...ordinaryInput,requestId:"request-fixture-0003",nowMs:nextDay}),/account-revoked/);
});
test("A4 concurrent reserves and settlement preserve other holds and replay fence",async()=>{
 const f=fixture();const second={...ordinaryInput,requestId:"request-fixture-0002"};
 const result=await Promise.allSettled([f.api.reserve(ordinaryInput),f.api.reserve(second),f.api.reserve(ordinaryInput)]);
 assert.equal(result.filter(x=>x.status==="fulfilled").length,2);
 assert.equal(result[2].reason.code,"already-exists");
 const k=records(f);assert.equal(f.docs.get(k.owner).moneyTicks,91225000);
 await Promise.all([f.api.finish(receipt()),f.api.finish(receipt())]);
 assert.equal(f.docs.get(k.owner).moneyTicks,45612500+195000);
 assert.equal(f.docs.get(k.global).reservedTokens,2625+300);
 assert.equal(f.docs.get(k.owner).count,2);
 await assert.rejects(f.api.reserve({...ordinaryInput,nowMs:nowMs+86400000}),{code:"already-exists"});
});
test("A4 failed settlement transaction leaves all holds, retry applies once; corrupted day fails closed",async()=>{
 const f=fixture();await f.api.reserve(ordinaryInput);const k=records(f);
 const initial=structuredClone(f.docs);f.failNextCommit();
 await assert.rejects(f.api.finish(receipt()),/synthetic-commit-failure/);
 assert.deepEqual(f.docs,initial);
 f.docs.set(k.owner,{...f.docs.get(k.owner),moneyTicks:1});
 const corrupt=structuredClone(f.docs);
 await assert.rejects(f.api.finish(receipt()),{code:"invalid-budget-state"});
 assert.deepEqual(f.docs,corrupt);
 f.docs.set(k.owner,initial.get(k.owner));
 await f.api.finish(receipt());assert.equal(f.docs.get(k.global).moneyTicks,195000);
 const other=fixture();await other.api.reserve(ordinaryInput);const o=records(other);
 other.docs.set(o.owner,{...other.docs.get(o.owner),day:"2026-01-01"});
 const mismatched=structuredClone(other.docs);
 await assert.rejects(other.api.reserve({...ordinaryInput,requestId:"request-fixture-0002"}),{code:"invalid-budget-state"});
 assert.deepEqual(other.docs,mismatched);
});
test("A4 historical unversioned ordinary ledger is not retroactively refunded",async()=>{
 const f=fixture();await f.api.reserve(ordinaryInput);const k=records(f);
 const {accountingVersion,...old}=f.docs.get(k.ledger);
 f.docs.set(k.ledger,old);
 const before=structuredClone(f.docs);
 await f.api.finish(receipt());
 assert.equal(f.docs.get(k.ledger).actualUsdTicks,195000);
 for(const key of [k.owner,k.global,flag])assert.deepEqual(f.docs.get(key),before.get(key));
});
test("A4 ordinary money limits are server-configured with bounded ordering",()=>{
 assert.deepEqual(ordinaryMoneyLimits({}),{maxPerRequestTicks:237800000,maxOwnerDayTicks:500000000,maxGlobalDayTicks:2000000000});
 assert.deepEqual(ordinaryMoneyLimits({REFLECT_AI_MAX_REQUEST_TICKS:"50000000",REFLECT_AI_MAX_OWNER_DAY_TICKS:"100000000",REFLECT_AI_MAX_PROJECT_DAY_TICKS:"200000000"}),
  {maxPerRequestTicks:50000000,maxOwnerDayTicks:100000000,maxGlobalDayTicks:200000000});
 for(const invalid of ["0","1e8","-1","1.5","9007199254740992","600000000"])
  assert.throws(()=>ordinaryMoneyLimits({REFLECT_AI_MAX_REQUEST_TICKS:invalid}),{code:"unsafe-environment"});
});

test("A4 all live route modes share one versioned reserve and settlement",async()=>{
 const plainFootprint={estimator:"wire-utf8-div2-v1",serializedBytes:1601,
   estimatedInputTokens:801,maxOutputTokens:512,estimatedTotalTokens:1313};
 const cases=[
   {contextMode:"single-message",structured:false,trustedContextBytes:0,assembledRequestFootprint:plainFootprint},
   {contextMode:"single-message",structured:true,trustedContextBytes:0,assembledRequestFootprint:ordinaryFootprint},
   {contextMode:"consented-session",structured:true,trustedContextBytes:1200,assembledRequestFootprint:ordinaryFootprint},
   {contextMode:"current-session",structured:true,trustedContextBytes:10,assembledRequestFootprint:ordinaryFootprint}
 ];
 for(const route of cases){
   const f=fixture();await f.api.reserve({...input,...route});const k=records(f);
   const entry=f.docs.get(k.ledger),fp=route.assembledRequestFootprint;
   assert.equal(entry.accountingVersion,ORDINARY_ACCOUNTING_VERSION);
   assert.equal(entry.contextMode,route.contextMode);
   assert.equal(entry.reservedTokens,fp.estimatedTotalTokens);
   assert.equal(entry.reservedUsdTicks,estimateReservationTicks(fp.estimatedInputTokens,fp.maxOutputTokens));
   await f.api.finish(receipt());
   assert.equal(f.docs.get(k.owner).moneyTicks,195000);
   assert.equal(f.docs.get(k.global).reservedTokens,300);
   assert.equal(f.docs.get(k.ledger).settlementState,"actual-settled");
   assert.deepEqual(f.docs.get(flag),{enabled:true});
 }
 const f=fixture();
 for(const invalid of [{...cases[0],trustedContextBytes:1},{...cases[1],structured:false},
   {...cases[2],trustedContextBytes:1201},{...cases[3],trustedContextBytes:0},
   {...cases[0],contextMode:"all-history"},{...cases[1],assembledRequestFootprint:null}]){
   await assert.rejects(f.api.reserve({...input,...invalid}),{code:"invalid-argument"});
 }
 assert.deepEqual(f.reads,[]);assert.equal(f.docs.size,1);
});

test("A4 aggregate quota protects owner and shared project rolling rate under concurrent reservations",async()=>{
 const f=fixture(true,{REFLECT_AI_OWNER_RPM:"1",REFLECT_AI_PROJECT_RPM:"2"});
 const a={...ordinaryInput},b={...ordinaryInput,uid:"bob",requestId:"request-fixture-0002"};
 const c={...ordinaryInput,uid:"carol",requestId:"request-fixture-0003"};
 const results=await Promise.allSettled([f.api.reserve(a),f.api.reserve(b),f.api.reserve(c)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,2);
 assert.equal(results[2].reason.code,"resource-exhausted");
 const k=records(f),before=structuredClone(f.docs);
 await assert.rejects(f.api.reserve({...a,requestId:"request-fixture-0004"}),{code:"resource-exhausted"});
 assert.deepEqual(f.docs,before);
 assert.equal(f.docs.get(k.global).rateTrackedCount,2);
 await f.api.finish(receipt());
 assert.equal(f.docs.get(k.global).rateTrackedCount,2);
 assert.equal(f.docs.get(k.global).rateRecent.length,2);
 await f.api.reserve({...c,nowMs:nowMs+60000});
 assert.equal(f.docs.get(k.global).rateTrackedCount,3);
 assert.equal(f.docs.get(k.global).rateRecent.length,1);
});
test("A4 rolling owner and project request windows cross midnight without moving daily aggregates",async()=>{
 const midnight=Date.parse("2026-12-01T00:00:00Z");
 for(const ownerBlocked of [true,false]){
  const f=fixture(true,{REFLECT_AI_OWNER_RPM:"1",REFLECT_AI_PROJECT_RPM:ownerBlocked?"2":"1"});
  const first={...ordinaryInput,nowMs:midnight-1000};
  const second={...ordinaryInput,uid:ownerBlocked?uid:"bob",requestId:"request-fixture-0002",nowMs:midnight+1000};
  await f.api.reserve(first);const k=records(f),before=structuredClone(f.docs);
  await assert.rejects(f.api.reserve(second),{code:"resource-exhausted"});
  assert.deepEqual(f.docs,before);
  await f.api.reserve({...second,nowMs:midnight+59000});
  for(const key of [k.owner,k.global,k.ledger])assert.deepEqual(f.docs.get(key),before.get(key));
  const globalNew=[...f.docs.keys()].find(key=>key.includes("/globalDays/2026-12-01"));
  assert.equal(f.docs.get(globalNew).rateTrackedCount,1);
 }
});
test("A4 configurable daily request and token bounds are independent of minute limits",async()=>{
 for(const [scope,env] of [
  ["owner",{REFLECT_AI_OWNER_REQUESTS_PER_DAY:"1"}],
  ["project",{REFLECT_AI_OWNER_REQUESTS_PER_DAY:"1",REFLECT_AI_PROJECT_REQUESTS_PER_DAY:"1"}],
  ["owner",{REFLECT_AI_OWNER_TOKENS_PER_DAY:"2625"}],
  ["project",{REFLECT_AI_OWNER_TOKENS_PER_DAY:"2625",REFLECT_AI_PROJECT_TOKENS_PER_DAY:"2625"}]
 ]){
  const f=fixture(true,env);
  await f.api.reserve(ordinaryInput);const before=structuredClone(f.docs);
  const next={...ordinaryInput,uid:scope==="project"?"bob":uid,requestId:"request-fixture-0002",nowMs:nowMs+61000};
  await assert.rejects(f.api.reserve(next),{code:"resource-exhausted"});
  assert.deepEqual(f.docs,before);
 }
});
test("A4 historical project totals retained and new rate tracking explicitly starts at first new reservation",async()=>{
 const f=fixture(true),day=new Date(nowMs).toISOString().slice(0,10);
 const key=flag.replace("runtimeFlags/ai","globalDays/"+day);
 f.docs.set(key,{day,reservedTokens:500,moneyTicks:200000});
 await f.api.reserve(ordinaryInput);
 const tracked=f.docs.get(key);
 assert.equal(tracked.rateTrackedSinceMs,nowMs);
 assert.equal(tracked.rateTrackedCount,1);
 assert.deepEqual(tracked.rateRecent,[nowMs]);
 assert.equal(tracked.reservedTokens,500+2625);
 assert.equal(tracked.moneyTicks,200000+45612500);
 await f.api.finish(receipt());
 assert.equal(f.docs.get(key).reservedTokens,800);
 assert.equal(f.docs.get(key).moneyTicks,395000);
 assert.equal(f.docs.get(key).rateTrackedCount,1);
 const {rateRecent,...corrupt}=f.docs.get(key);f.docs.set(key,corrupt);
 const before=structuredClone(f.docs);
 await assert.rejects(f.api.reserve({...ordinaryInput,requestId:"request-fixture-0002",nowMs:nowMs+61000}),{code:"invalid-quota-state"});
 assert.deepEqual(f.docs,before);
});
test("A4 invalid server rate configuration fails before transactional writes",async()=>{
 const f=fixture(true,{REFLECT_AI_OWNER_RPM:"101"});
 await assert.rejects(f.api.reserve(ordinaryInput),{code:"unsafe-environment"});
 assert.deepEqual(f.reads,[]);assert.equal(f.docs.size,1);
});

test("A4 certified no-dispatch releases exactly one hold without releasing request rate",async()=>{
 const {NO_DISPATCH_SETTLEMENT}=require("./xaiCost.cjs");
 const f=fixture();await f.api.reserve(ordinaryInput);const k=records(f);
 const zero=receipt({status:"failed",...NO_DISPATCH_SETTLEMENT});
 await f.api.finish(zero);
 assert.equal(f.docs.get(k.ledger).settlementState,"not-dispatched");
 assert.equal(f.docs.get(k.ledger).certifiedNoDispatch,true);
 for(const key of [k.owner,k.global]){
  assert.equal(f.docs.get(key).moneyTicks,0);assert.equal(f.docs.get(key).reservedTokens,0);
 }
 assert.equal(f.docs.get(k.owner).count,1);assert.equal(f.docs.get(k.global).rateTrackedCount,1);
 const after=structuredClone(f.docs);
 await f.api.finish(zero);assert.deepEqual(f.docs,after);
 await assert.rejects(f.api.finish({...zero,certifiedNoDispatch:false}),{code:"already-exists"});
 await assert.rejects(f.api.reserve(ordinaryInput),{code:"already-exists"});
 assert.deepEqual(f.docs,after);
 const other=fixture();await other.api.reserve(ordinaryInput);const before=structuredClone(other.docs);
 for(const invalid of [{...zero,status:"completed"},{...zero,actualUsdTicks:1},{...zero,actualUsage:null},
  {...zero,actualUsage:{inputTokens:1,outputTokens:0}},{...zero,certifiedNoDispatch:"yes"}])
  await assert.rejects(other.api.finish(invalid),{code:"invalid-argument"});
 assert.deepEqual(other.docs,before);
 const old=fixture();await old.api.reserve(input);
 await assert.rejects(old.api.finish(zero),{code:"invalid-budget-state"});
});

const reconcileInput={uid,requestId:input.requestId,nowMs:nowMs+86400000};
const evidenceFor=(target,patch={})=>({requestKey:target.requestKey,day:target.day,evidenceHash:"a".repeat(64),
 actualUsdTicks:195000,actualUsage:{inputTokens:200,outputTokens:100},...patch});
async function unknown(f,patch={}){
 await f.api.reserve(ordinaryInput);
 await f.api.finish(receipt({status:"failed",actualUsdTicks:null,actualUsage:null,...patch}));
 return records(f);
}
test("A4 unknown hold cannot be reconciled without a configured independent verifier",async()=>{
 const f=fixture();await unknown(f);const before=structuredClone(f.docs);
 await assert.rejects(f.api.reconcileUnknown(reconcileInput),{code:"unsafe-environment"});
 assert.deepEqual(f.docs,before);
});
test("A4 verified late receipt reconciles original day once after revocation, no count refund",async()=>{
 let reads=0;const f=fixture(true,{},async target=>{reads++;return evidenceFor(target);});
 const k=await unknown(f);const later={...ordinaryInput,requestId:"request-fixture-0002",nowMs:reconcileInput.nowMs};
 await f.api.reserve(later);const laterDay=new Date(later.nowMs).toISOString().slice(0,10);
 const other=[...f.docs.entries()].filter(([key,value])=>key!==flag&&value.day===laterDay);
 const original=f.docs.get(k.ledger);f.docs.set(marker,{});
 const outcomes=await Promise.all([f.api.reconcileUnknown(reconcileInput),f.api.reconcileUnknown(reconcileInput)]);
 assert.equal(outcomes.filter(x=>x.status==="reconciled").length,1);
 assert.equal(outcomes.filter(x=>x.status==="already-reconciled").length,1);assert.equal(reads,2);
 const row=f.docs.get(k.ledger);
 assert.equal(row.status,"failed");assert.equal(row.day,original.day);assert.equal(row.actualUsdTicks,195000);
 assert.equal(row.reservedUsdTicks,original.reservedUsdTicks);assert.deepEqual(row.finishedAt,original.finishedAt);
 assert.equal(row.settlementState,"actual-settled");assert.equal(row.reconciledEvidenceHash,"a".repeat(64));
 for(const key of [k.owner,k.global]){
  assert.equal(f.docs.get(key).moneyTicks,195000);assert.equal(f.docs.get(key).reservedTokens,300);
 }
 assert.equal(f.docs.get(k.owner).count,1);assert.equal(f.docs.get(k.global).rateTrackedCount,1);
 for(const [key,value] of other)assert.deepEqual(f.docs.get(key),value);
 const after=structuredClone(f.docs);
 await assert.rejects(f.api.finish(receipt({status:"failed",actualUsdTicks:null,actualUsage:null})),{code:"already-exists"});
 assert.deepEqual(f.docs,after);
});
test("A4 missing, wrong request/day, invalid charge, and conflicting usage do not release unknown holds",async()=>{
 for(const proof of [()=>null,t=>evidenceFor(t,{requestKey:"wrong"}),t=>evidenceFor(t,{day:"2020-01-01"}),
  t=>evidenceFor(t,{actualUsdTicks:null}),t=>evidenceFor(t,{actualUsdTicks:-1}),t=>evidenceFor(t,{evidenceHash:"bad"}),
  t=>evidenceFor(t,{extra:"private"})]){
  const f=fixture(true,{},proof);await unknown(f);const before=structuredClone(f.docs);
  await assert.rejects(f.api.reconcileUnknown(reconcileInput),{code:"permission-denied"});
  assert.deepEqual(f.docs,before);
 }
 const f=fixture(true,{},evidenceFor);await unknown(f,{actualUsage:{inputTokens:1,outputTokens:2}});
 const before=structuredClone(f.docs);
 await assert.rejects(f.api.reconcileUnknown(reconcileInput),{code:"already-exists"});
 assert.deepEqual(f.docs,before);
});
test("A4 late proof replay across distinct requests is blocked and failed transaction preserves hold",async()=>{
 let f;let failCommit=true;let charge=195000;
 f=fixture(true,{},target=>{if(failCommit){failCommit=false;f.failNextCommit();}return evidenceFor(target,{actualUsdTicks:charge});});
 const k=await unknown(f);const before=structuredClone(f.docs);
 await assert.rejects(f.api.reconcileUnknown(reconcileInput),/synthetic-commit-failure/);
 assert.deepEqual(f.docs,before);
 await f.api.reconcileUnknown(reconcileInput);
 charge++;const settled=structuredClone(f.docs);
 await assert.rejects(f.api.reconcileUnknown(reconcileInput),{code:"already-exists"});
 assert.deepEqual(f.docs,settled);
 const second={...ordinaryInput,uid:"bob",requestId:"request-fixture-0002"};
 await f.api.reserve(second);
 await f.api.finish(receipt({uid:second.uid,requestId:second.requestId,status:"failed",actualUsdTicks:null,actualUsage:null}));
 const beforeReplay=structuredClone(f.docs);
 await assert.rejects(f.api.reconcileUnknown({uid:second.uid,requestId:second.requestId,nowMs:nowMs+61000}),{code:"already-exists"});
 assert.deepEqual(f.docs,beforeReplay);
 assert.equal(f.docs.get(k.ledger).actualUsdTicks,195000);
});
test("A4 late known charge without token evidence preserves token hold and cannot refund historical/reserved entry",async()=>{
 const f=fixture(true,{},target=>evidenceFor(target,{actualUsdTicks:600000000,actualUsage:null}));
 const k=await unknown(f);
 await f.api.reconcileUnknown(reconcileInput);
 assert.equal(f.docs.get(k.ledger).settlementState,"actual-exceeds-reserve");
 assert.equal(f.docs.get(k.global).moneyTicks,600000000);
 assert.equal(f.docs.get(k.global).reservedTokens,2625);
 assert.equal(f.docs.get(flag).enabled,true);
 for(const legacy of [true,false]){
  const other=fixture(true,{},evidenceFor);
  await other.api.reserve(legacy?input:ordinaryInput);
  const before=structuredClone(other.docs);
  await assert.rejects(other.api.reconcileUnknown(reconcileInput),{code:"invalid-budget-state"});
  assert.deepEqual(other.docs,before);
 }
});
