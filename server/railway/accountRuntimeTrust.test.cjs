"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createAccountRuntimeTrust}=require("./accountRuntimeTrust.cjs");
const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
function fixture(){
 const app={options:{projectId}},uid="owner-fixture",now=1700000000000;
 const records=new Map(),reads=[],calls=[];
 const db={projectId,doc:path=>({path}),batch(){throw Error("unexpected batch");},
 collection(path){return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};},
 async runTransaction(fn){return fn({async get(ref){reads.push(ref.path);return {exists:records.has(ref.path),data:()=>records.get(ref.path)};},create(ref,data){records.set(ref.path,data);}});}};
 const auth={app,async verifyIdToken(token,revoked){calls.push(revoked);return {uid};},async getUser(){return {uid,disabled:false,emailVerified:true,email:"fixture@example.invalid"};}};
 const appCheck={app,async verifyToken(token,opts){assert.equal(opts.consume,true);return {appId,alreadyConsumed:false,token:{exp:now/1000+60}};}};
 const opts={locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock:()=>now};
 return {opts,uid,records,reads,calls,now};
}
test("default off is lazy and enabled requires exact shared trust metadata",()=>{
 assert.equal(createAccountRuntimeTrust(),null);
 assert.throws(()=>createAccountRuntimeTrust({locallyEnabled:"yes"}));
 const {opts}=fixture();
 for(const patch of [{projectId:"other"},{appId:"other"},{origin:"https://example.invalid"},{appCheck:{...opts.appCheck,app:{options:{projectId}}}}])assert.throws(()=>createAccountRuntimeTrust({...opts,...patch}));
});
test("shared trust verifies revoked auth and rejects repeated app check token",async()=>{
 const {opts,calls,uid}=fixture();const trust=createAccountRuntimeTrust(opts);
 assert.equal((await trust.verifyAuth("fixture")).uid,uid);assert.deepEqual(calls,[true]);
 const token="synthetic-app-check-token-0001";
 await trust.verifyAppCheck(token);await assert.rejects(trust.verifyAppCheck(token),{name:"PolicyError",code:"unauthenticated"});
});
test("AI entitlement is fenced while privacy authorization remains independent",async()=>{
 const {opts,uid,records,reads,now}=fixture();const trust=createAccountRuntimeTrust(opts);
 const root="_reflectAiPrivate/reflect-8fdc8/";
 records.set(root+"entitlements/"+uid,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+60000}});
 assert.equal(await trust.authorizeAccount({uid}),true);
 records.set(root+"accountRevocations/"+uid,{});
 reads.length=0;
 assert.equal(await trust.authorizeAccount({uid}),false);
 assert.deepEqual(reads,[root+"accountRevocations/"+uid]);
 assert.equal(await trust.authorizePrivacyAccount({uid}),true);
});

test("SDK consumed marker is typed denial; SDK outage is not typed denial",async()=>{
 const {opts}=fixture();
 const token="synthetic-app-check-token-0002";
 opts.appCheck.verifyToken=async()=>({appId,alreadyConsumed:true});
 await assert.rejects(createAccountRuntimeTrust(opts).verifyAppCheck(token),{name:"PolicyError",code:"unauthenticated"});
 opts.appCheck.verifyToken=async()=>{throw Error("synthetic-sdk-outage");};
 await assert.rejects(createAccountRuntimeTrust(opts).verifyAppCheck(token),{message:"synthetic-sdk-outage"});
});

test("durable private entitlement is explicit, owner-bound, revocable and requires the account fence",async()=>{
 const {opts,uid,records,reads,now}=fixture();
 const root="_reflectAiPrivate/reflect-8fdc8/",path=root+"entitlements/"+uid;
 const owner=createAccountRuntimeTrust({...opts,durableOwnerUid:uid});
 const finite=createAccountRuntimeTrust(opts);
 const foreign=createAccountRuntimeTrust({...opts,durableOwnerUid:"foreign-fixture"});
 const base={enabled:true,role:"staging_tester",model:"grok-4.3"};
 const expired={...base,expiresAt:{toMillis:()=>now-1}};
 records.set(path,expired);
 assert.equal(await owner.authorizeAccount({uid}),false);
 const durable={...expired,accessMode:"owner-on-demand-v1"};
 records.set(path,durable);
 assert.equal(await owner.authorizeAccount({uid}),true);
 assert.equal(await finite.authorizeAccount({uid}),false);
 assert.equal(await foreign.authorizeAccount({uid}),false);
 records.set(path,{...base,accessMode:"owner-on-demand-v1"});
 assert.equal(await owner.authorizeAccount({uid}),true);
 for(const patch of [{enabled:false},{role:"client"},{model:"other"},{accessMode:null},{accessMode:"unlimited"}]){
  records.set(path,{...durable,...patch});assert.equal(await owner.authorizeAccount({uid}),false);
 }
 records.set(path,durable);
 assert.equal(await owner.authorizeAccount({uid,firebase:{sign_in_provider:"anonymous"}}),false);
 for(const account of [{disabled:true,emailVerified:true,email:"fixture@example.invalid"},{emailVerified:false,email:"fixture@example.invalid"},{emailVerified:true,email:null}]){
  const denied=createAccountRuntimeTrust({...opts,durableOwnerUid:uid,auth:{...opts.auth,getUser:async()=>({uid,...account})}});
  assert.equal(await denied.authorizeAccount({uid}),false);
 }
 records.set(root+"accountRevocations/"+uid,{});reads.length=0;
 assert.equal(await owner.authorizeAccount({uid}),false);
 assert.deepEqual(reads,[root+"accountRevocations/"+uid]);
 const {createStagingEntitlementVerifier}=require("../ai/stagingEntitlement.cjs");
 assert.throws(()=>createStagingEntitlementVerifier({db:opts.db,projectId,getUser:opts.auth.getUser,durableOwnerUid:uid}),/unsafe-durable-owner/);
 assert.throws(()=>createAccountRuntimeTrust({...opts,durableOwnerUid:""}),/unsafe-durable-owner/);
});
