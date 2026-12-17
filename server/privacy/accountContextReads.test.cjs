"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createSessionMemoryAdapter}=require("../ai/sessionMemory.cjs");
const {createSessionContextPreview}=require("./sessionContextPreview.cjs");
const projectId="reflect-ai-staging",uid="owner-fixture",sourceId="session-fixture",grantId="grant-fixture-0001",requestId="request-fixture-0001";
const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
const source="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sourceId;
const args={principal:{uid,projectId,appCheckVerified:true},sourceId,grantId,requestId,message:"synthetic question",scope:"session-turns"};
function fixture(factory,{revoked=false,revokeOnRead=false,enabled=true}={}){
 const reads=[];
 const db={projectId,doc(path){return {path,async get(){
 reads.push(path);
 if(path===marker)return {exists:revoked};
 assert.equal(path,source);
 if(revokeOnRead)revoked=true;
 return {exists:true,data:()=>({ownerUid:uid,chatHistory:[{id:"prior-turn",role:"user",content:"synthetic context"}]})};
 }};},async runTransaction(fn){return fn({get:ref=>ref.get()});}};
 return {reads,api:factory({db,projectId,accountFenceEnabled:enabled,consentStore:{check:async()=>true}})};
}
for(const [name,factory] of [["memory",createSessionMemoryAdapter],["preview",createSessionContextPreview]]){
 test(name+" denies revoked owner before source read even with permissive consent",async()=>{
 const f=fixture(factory,{revoked:true});
 await assert.rejects(f.api.preview(args));
 assert.deepEqual(f.reads,[marker]);
 });
 test(name+" discards context if revoked during source read",async()=>{
 const f=fixture(factory,{revokeOnRead:true});
 await assert.rejects(f.api.preview(args),{code:"permission-denied"});
 assert.deepEqual(f.reads,[marker,source,marker]);
 });
 test(name+" active owner and default-off compatibility",async()=>{
 const f=fixture(factory);assert.equal((await f.api.preview(args)).turns[0].content,"synthetic context");
 assert.deepEqual(f.reads,[marker,source,marker]);
 const legacy=fixture(factory,{enabled:false,revoked:true});assert.equal((await legacy.api.preview(args)).turns[0].content,"synthetic context");
 assert.deepEqual(legacy.reads,[source]);
 });
}
