"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {readOwnerSettings}=require("./hostedHandler.cjs");
const projectId="reflect-ai-staging",uid="owner-fixture";
const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;
const prefs="artifacts/reflect-8fdc8/users/"+uid+"/aiSettings/preferences";
function fixture({revoked=false,missing=false,failPath=null}={}){
 const reads=[],raw={schemaVersion:1,interactionMode:"reflective",tone:"neutral"};
 const db={projectId,doc:path=>({path}),async runTransaction(fn){
  return fn({async get(ref){reads.push(ref.path);if(ref.path===failPath)throw Error("PRIVATE_FIXTURE");
   if(ref.path===marker)return {exists:revoked};
   assert.equal(ref.path,prefs);return {exists:!missing,data:()=>raw};
  }});
 }};
 return {db,reads,raw};
}
const options={projectId,accountFenceEnabled:true};
test("fenced settings read marker and exact owner preferences in same transaction",async()=>{
 const f=fixture();assert.deepEqual(await readOwnerSettings(f.db,uid,options),f.raw);
 assert.deepEqual(f.reads,[marker,prefs]);
});
test("missing settings use conservative defaults only for active account",async()=>{
 const f=fixture({missing:true});assert.deepEqual(await readOwnerSettings(f.db,uid,options),{});
 assert.deepEqual(f.reads,[marker,prefs]);
});
test("revoked owner never reads preferences or falls back to defaults",async()=>{
 const f=fixture({revoked:true});await assert.rejects(readOwnerSettings(f.db,uid,options),{code:"permission-denied"});
 assert.deepEqual(f.reads,[marker]);
});
test("marker or preferences outage fails closed without private error",async()=>{
 for(const failPath of [marker,prefs]){
  const f=fixture({failPath});await assert.rejects(readOwnerSettings(f.db,uid,options),error=>error.code==="unavailable"&&!error.message.includes("PRIVATE_FIXTURE"));
  assert.deepEqual(f.reads,failPath===marker?[marker]:[marker,prefs]);
 }
});
test("foreign project and invalid scope cannot read preferences",async()=>{
 const f=fixture();await assert.rejects(readOwnerSettings(f.db,uid,{...options,projectId:"foreign"}));
 await assert.rejects(readOwnerSettings(f.db,"../foreign",options),{code:"unavailable"});
 assert.deepEqual(f.reads,[]);
});
test("legacy defaults remain unchanged when fence is off",async()=>{
 assert.deepEqual(await readOwnerSettings({},uid),{});
});
