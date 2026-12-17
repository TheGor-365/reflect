"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const vm=require("node:vm");
const path=require("node:path");
const source=fs.readFileSync(path.join(__dirname,"../hosted/functions/index.cjs"),"utf8");
test("retired callable cannot be enabled by legacy flags or valid-looking request",async()=>{
 for(const env of [{},{REFLECT_AI_ENABLED:"yes",REFLECT_ACCOUNT_FENCE_ENABLED:"no",GCLOUD_PROJECT:"reflect-ai-staging",REFLECT_AI_APPROVED_PROJECT:"reflect-ai-staging",REFLECT_AI_APP_CHECK_APP_ID:"1:123:web:abc"}]){
  const exports={},imports=[];
  class HttpsError extends Error{constructor(code,message){super(message);this.code=code;}}
  vm.runInNewContext(source,{exports,process:{env},require(name){
   imports.push(name);assert.equal(name,"firebase-functions/v2/https");
   return {HttpsError,onCall(options,handler){assert.equal(options.enforceAppCheck,true);assert.equal(options.consumeAppCheckToken,true);assert.equal(Object.hasOwn(options,"secrets"),false);return handler;}};
  }});
  assert.deepEqual(imports,["firebase-functions/v2/https"]);
  await assert.rejects(exports.reflectAiReply({auth:{uid:"owner-fixture"},app:{appId:"1:123:web:abc",alreadyConsumed:false},data:{message:"synthetic"}}),{code:"failed-precondition",message:"Reflect AI is disabled."});
  await assert.rejects(exports.reflectAiReply({}),{code:"failed-precondition"});
 }
});
