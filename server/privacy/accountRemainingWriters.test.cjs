"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createStagingEntitlementVerifier}=require("../ai/stagingEntitlement.cjs");
const {createSessionDeletionRuntime,QUOTA_ROOT}=require("./provenanceRetentionDeletionRuntime.cjs");
const {createProvenanceRetention,DELETION_FLAG,JOB_ROOT,jobId}=require("./provenanceRetention.cjs");
const projectId="reflect-ai-staging",uid="owner-fixture",sid="session-fixture",now=1795900000000;
const root="_reflectAiPrivate/reflect-8fdc8",marker=root+"/accountRevocations/"+uid;
const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sid;
const entitlement=root+"/entitlements/"+uid;
function fixture(enabled=true){
 const state=new Map([[DELETION_FLAG,{enabled:true}],[session,{title:"synthetic"}],[entitlement,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+10000}}]]);
 const reads=[],writes=[];
 const db={projectId,doc(path){return {path,async get(){reads.push(path);return {exists:state.has(path),data:()=>state.get(path)};}};},
 collection(path){return {doc(id){return {...db.doc(path+"/"+id),collection(name){return db.collection(path+"/"+id+"/"+name);}};}};},
 async runTransaction(fn){const pending=[];const result=await fn({get:r=>r.get(),set(r,v,o){pending.push(()=>{writes.push(r.path);state.set(r.path,o?.merge?{...state.get(r.path),...v}:v);});},delete(r){pending.push(()=>{writes.push(r.path);state.delete(r.path);});}});pending.forEach(f=>f());return result;}};
 const options={db,projectId,clock:()=>now,accountFenceEnabled:enabled};
 return {state,reads,writes,db,authorize:createStagingEntitlementVerifier({...options,getUser:async id=>({uid:id,emailVerified:true,email:"fixture@example.invalid"})}),quota:createSessionDeletionRuntime({...options,locallyEnabled:true}),retention:createProvenanceRetention({...options,deleteField:()=>null,requireDeletionFlag:true})};
}
const auth={uid,firebase:{sign_in_provider:"password"}},body={sessionId:sid,confirmed:true};
test("revoked owner denied entitlement before entitlement read",async()=>{
 const f=fixture();f.state.set(marker,{});
 assert.equal(await f.authorize(auth),false);assert.deepEqual(f.reads,[marker]);assert.deepEqual(f.writes,[]);
});
test("active entitlement succeeds and default off preserves legacy behavior",async()=>{
 const f=fixture();f.state.set(root+"/accountRevocations/other",{});assert.equal(await f.authorize(auth),true);assert.deepEqual(f.reads,[marker,entitlement]);
 const legacy=fixture(false);legacy.state.set(marker,{});assert.equal(await legacy.authorize(auth),true);assert.deepEqual(legacy.reads,[entitlement]);
});
test("revoked account cannot consume deletion quota or delete session",async()=>{
 const f=fixture();f.state.set(marker,{revoked:false});
 await assert.rejects(f.quota.rateLimit(uid),/account-revoked/);
 await assert.rejects(f.retention.revokeAndDeleteSession(body,{uid}),/account-revoked/);
 assert.deepEqual(f.reads,[marker,marker]);assert.deepEqual(f.writes,[]);assert.equal(f.state.has(session),true);
 assert.equal(f.state.has(QUOTA_ROOT+"/"+uid),false);assert.equal(f.state.has(JOB_ROOT+"/"+jobId(uid,sid)),false);
});
test("active quota and session deletion succeed, later replay denied",async()=>{
 const f=fixture();assert.equal(await f.quota.rateLimit(uid),true);
 assert.deepEqual(await f.retention.revokeAndDeleteSession(body,{uid}),{revoked:true,retentionStatus:"pending",derivedDataStatus:"not-scheduled",providerSettlement:"unverified"});
 assert.equal(f.state.has(session),false);assert.equal(f.state.get(JOB_ROOT+"/"+jobId(uid,sid)).status,"pending");
 f.state.set(marker,{});const count=f.writes.length;
 await assert.rejects(f.retention.revokeAndDeleteSession(body,{uid}),/account-revoked/);assert.equal(f.writes.length,count);
});
test("default off preserves session deletion and quota behavior",async()=>{
 const f=fixture(false);f.state.set(marker,{});await f.quota.rateLimit(uid);await f.retention.revokeAndDeleteSession(body,{uid});
 assert.equal(f.reads.includes(marker),false);assert.equal(f.state.has(session),false);
});
test("fence storage outage denies entitlement and both deletion operations",async()=>{
 const f=fixture();const doc=f.db.doc;f.db.doc=path=>path===marker?{path,async get(){throw Error("private failure");}}:doc(path);
 assert.equal(await f.authorize(auth),false);await assert.rejects(f.quota.rateLimit(uid),/account-fence-unavailable/);await assert.rejects(f.retention.revokeAndDeleteSession(body,{uid}),/account-fence-unavailable/);assert.deepEqual(f.writes,[]);
});
