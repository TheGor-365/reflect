"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createHostedBudget}=require("./hostedBudget.cjs");
const projectId="reflect-ai-staging",uid="alice",nowMs=1795900000000;
const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
const flag="_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai";
const input={uid,requestId:"request-fixture-0001",message:"synthetic",nowMs};
function fixture(enabled=true){
 const docs=new Map([[flag,{enabled:true}]]),reads=[];
 const db={projectId,doc:path=>({path}),collection(path){
   return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};
 },async runTransaction(fn){
   const writes=[];
   const result=await fn({async get(ref){reads.push(ref.path);return {exists:docs.has(ref.path),data:()=>docs.get(ref.path)};},
    set(ref,data,opts){writes.push(()=>docs.set(ref.path,opts?.merge?{...docs.get(ref.path),...data}:data));},
    create(ref,data){writes.push(()=>{assert.equal(docs.has(ref.path),false);docs.set(ref.path,data);});},
    update(ref,data){writes.push(()=>{assert.equal(docs.has(ref.path),true);docs.set(ref.path,{...docs.get(ref.path),...data});});}});
   writes.forEach(write=>write());return result;
 }};
 return {docs,reads,api:createHostedBudget(db,projectId,{accountFenceEnabled:enabled})};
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

test("ordinary assembled footprint reserves full estimated tokens and retains provisional money reserve",async()=>{
 const f=fixture(), footprint={estimator:"wire-utf8-div2-v1",serializedBytes:3201,
  estimatedInputTokens:1601,maxOutputTokens:1024,estimatedTotalTokens:2625};
 await f.api.reserve({...input,structured:true,trustedContextBytes:10,assembledRequestFootprint:footprint});
 const key=[...f.docs.keys()].find(k=>k.includes("/requestLedger/"));
 assert.deepEqual(f.docs.get(key).assembledRequestFootprint,footprint);
 assert.equal(f.docs.get(key).reservedTokens,2625);
 assert.equal(f.docs.get(key).reservedUsdTicks,100000000);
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
