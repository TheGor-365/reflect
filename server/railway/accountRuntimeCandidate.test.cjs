"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {Readable}=require("node:stream");
const {createAccountRuntimeCandidate}=require("./accountRuntimeCandidate.cjs");
const {createRuntime,PROTOTYPE_RUNTIME_PROFILE}=require("./index.cjs");
const projectId="reflect-ai-staging",appId="1:599679789981:web:d4d8743dbff0fe40af1d74",origin="https://reflect-ai-staging.web.app";
function fixture(){
 const app={options:{projectId}},uid="owner-fixture",now=1700000000000;
 const records=new Map(),reads=[],writes=[];
 const snapshot=path=>({exists:records.has(path),data:()=>records.get(path)});
 const db={projectId,doc:path=>({path,async get(){reads.push(path);return snapshot(path);}}),batch(){throw Error("unexpected batch");},
 collection(path){return {doc(id){return {path:path+"/"+id,collection(name){return db.collection(path+"/"+id+"/"+name);}};}};},
 async runTransaction(fn){const pending=new Map(records),changed=[];const result=await fn({async get(ref){reads.push(ref.path);return snapshot(ref.path);},set(ref,data,options){changed.push(ref.path);pending.set(ref.path,options?.merge?{...pending.get(ref.path),...data}:data);},delete(ref){changed.push(ref.path);pending.delete(ref.path);},create(ref,data){assert.equal(pending.has(ref.path),false);changed.push(ref.path);pending.set(ref.path,data);},update(ref,data){assert.equal(pending.has(ref.path),true);changed.push(ref.path);pending.set(ref.path,{...pending.get(ref.path),...data});}});for(const path of changed){if(pending.has(path))records.set(path,pending.get(path));else records.delete(path);writes.push(path);}return result;}};
 const auth={app,async verifyIdToken(token,revoked){assert.equal(revoked,true);return {uid};},async getUser(){return {uid,disabled:false,emailVerified:true,email:"fixture@example.invalid"};}};
 const appCheck={app,async verifyToken(token,opts){assert.equal(opts.consume,true);return {appId,alreadyConsumed:false,token:{exp:now/1000+60}};}};
 const opts={locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock:()=>now,deleteField:()=>null,provenance:{activeKeyId:"fixture",keys:[{keyId:"fixture",key:Buffer.alloc(32,7)}]}};
 return {opts,uid,records,reads,writes,now};
}
async function request(dispatch,url,{method="OPTIONS",body={},token="synthetic-app-check-token-0001",requestOrigin=origin}={}){
 const payload=Buffer.from(JSON.stringify(body),"utf8");
 const req=Readable.from([payload]);
 Object.assign(req,{url,method,headers:{origin:requestOrigin,"content-type":"application/json","content-length":String(payload.length),authorization:"Bearer "+"a".repeat(40),"x-firebase-appcheck":token}});
 const res={writeHead(status){this.status=status;},end(raw){this.body=raw==null||raw.length===0?null:JSON.parse(raw);}};
 await dispatch(req,res);return res;
}
test("candidate default off and strict staging metadata",()=>{
 assert.equal(createAccountRuntimeCandidate(),null);
 assert.throws(()=>createAccountRuntimeCandidate({locallyEnabled:"yes"}));
 const {opts,reads,writes}=fixture();assert.throws(()=>createAccountRuntimeCandidate({...opts,projectId:"foreign"}));
 assert.throws(()=>createRuntime({profile:"unknown"}),/unknown-runtime-profile/);
 assert.throws(()=>createRuntime({prototypeOptions:opts}),/unknown-runtime-profile/);
 assert.throws(()=>createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE}),/unsafe-prototype-runtime-options/);
 assert.throws(()=>createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:{...opts,locallyEnabled:false}}),/unsafe-prototype-runtime-options/);
 assert.throws(()=>createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:{...opts,transport:()=>assert.fail("network")}}),/unsafe-prototype-runtime-options/);
 assert.throws(()=>createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:{...opts,projectId:"foreign"}}),/unsafe-runtime-trust/);
 const key="REFLECT_XAI_OUTBOUND_ENABLED",old=process.env[key];
 try {
  process.env[key]="yes";
  assert.throws(()=>createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:opts}),/conflicting-prototype-runtime-environment/);
 } finally {if(old===undefined)delete process.env[key];else process.env[key]=old;}
 assert.deepEqual(reads,[]);assert.deepEqual(writes,[]);
});
test("explicit runtime profile registers exact routes and preflight does not touch owner data",async()=>{
 const {opts,reads,writes}=fixture();const dispatch=createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:opts});
 for(const path of ["/v1/ai/reply","/v1/ai/reply-recovery","/v1/ai/session-memory-reply","/v1/ai/attempt-status","/v1/privacy/context-consent","/v1/privacy/context-preview","/v1/ai/session-memory-preview","/v1/ai/goal-acceptance","/v1/privacy/session-deletion","/v1/privacy/session-directory"]){
  assert.equal((await request(dispatch,path)).status,204,path);
  assert.equal((await request(dispatch,path+"?x=1")).status,404,path);
  assert.equal((await request(dispatch,path,{requestOrigin:"https://example.invalid"})).status,403,path);
 }
 assert.deepEqual(reads,[]);assert.deepEqual(writes,[]);
});
test("explicit runtime profile provider remains disabled and cross-route token replay fails closed",async()=>{
 const {opts,reads,writes}=fixture();const dispatch=createRuntime({profile:PROTOTYPE_RUNTIME_PROFILE,prototypeOptions:opts});
 const first=await request(dispatch,"/v1/ai/reply",{method:"POST"});
 assert.equal(first.status,503);assert.equal(first.body.error,"provider-disabled");
 const replay=await request(dispatch,"/v1/privacy/session-deletion",{method:"POST",body:{confirmed:true,sessionId:"session-fixture"}});
 assert.equal(replay.status,401);assert.deepEqual(replay.body,{error:"unauthenticated"});
 const directoryReplay=await request(dispatch,"/v1/privacy/session-directory",{method:"POST",body:{after:null}});
 assert.equal(directoryReplay.status,401);assert.deepEqual(directoryReplay.body,{error:"unauthenticated"});
 assert.equal(writes.length,1);assert.match(writes[0],/appCheckReplayTokens/);
 assert.ok(reads.every(path=>path.includes("appCheckReplayTokens")));
});
test("revoked account blocked from goal, receipt and session deletion routes",async()=>{
 const {opts,uid,records,reads,writes}=fixture();const dispatch=createAccountRuntimeCandidate(opts);
 const marker="_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid;records.set(marker,{});
 const cases=[
 ["/v1/ai/goal-acceptance",{sessionId:"s1",sourceTurnId:"user-request-fixture-0001",assistantTurnId:"assistant-request-fixture-0001",candidateIndex:0,confirmed:true,goalTitle:"Synthetic",goalPurpose:"",goalStep:"Step",goalCriteria:"Criteria"}],
 ["/v1/ai/attempt-status",{}],
 ["/v1/privacy/session-deletion",{confirmed:true,sessionId:"session-fixture"}],
 ["/v1/privacy/session-directory",{after:null}]
 ];
 for(const [i,[path,body]] of cases.entries()){
  const result=await request(dispatch,path,{method:"POST",body,token:"synthetic-app-check-token-revoked-"+i});
  assert.equal(result.status,403,path);assert.deepEqual(result.body,{error:"permission-denied"});
 }
 assert.ok(reads.includes(marker));assert.ok(reads.every(path=>path===marker||path.includes("appCheckReplayTokens")));assert.ok(writes.every(path=>path.includes("appCheckReplayTokens")));
});

test("active owner consent, bounded preview and revoke through shared dispatcher",async()=>{
 const {opts,uid,records,reads,writes,now}=fixture();
 const {SCOPE,CONSENT_VERSION,TTL_MS}=require("../privacy/contextConsent.cjs");
 const root="_reflectAiPrivate/reflect-8fdc8/";
 const sourceId="session-fixture",grantId="grant-fixture-0001";
 const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sourceId;
 const foreign="artifacts/reflect-8fdc8/users/foreign-fixture/sessions/"+sourceId;
 records.set(root+"entitlements/"+uid,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+60000}});
 records.set(root+"accountRevocations/foreign-fixture",{});
 records.set(session,{ownerUid:uid,chatHistory:[{role:"user",content:"Synthetic question"},{role:"assistant",content:"Synthetic reply"}],privateProfile:"PRIVATE_PROFILE_FIXTURE"});
 records.set(foreign,{ownerUid:"foreign-fixture",chatHistory:[{role:"user",content:"FOREIGN_FIXTURE"}]});
 const dispatch=createAccountRuntimeCandidate(opts);
 let i=0;
 const post=(path,body)=>request(dispatch,path,{method:"POST",body,token:"active-fixture-app-check-token-"+(++i)});
 const grant=await post("/v1/privacy/context-consent",{action:"grant",grantId,sourceId,scope:SCOPE,consentVersion:CONSENT_VERSION});
 assert.equal(grant.status,200);assert.deepEqual(grant.body,{status:"active",expiresAtMs:now+TTL_MS});
 const preview=await post("/v1/privacy/context-preview",{grantId,sourceId,scope:SCOPE});
 assert.equal(preview.status,200);assert.equal(preview.body.providerDispatchAllowed,false);
 assert.equal(preview.body.disclosureRequired,true);assert.match(preview.body.previewHash,/^[a-f0-9]{64}$/);
 assert.deepEqual(preview.body.turns.map(t=>t.content),["Synthetic question","Synthetic reply"]);
 assert.ok(preview.body.turns.every(t=>t.untrustedSource===true));
 assert.doesNotMatch(JSON.stringify(preview.body),/PRIVATE_PROFILE_FIXTURE|FOREIGN_FIXTURE|owner-fixture/);
 // Revoking consent must not require a current paid entitlement.
 records.delete(root+"entitlements/"+uid);
 const revoked=await post("/v1/privacy/context-consent",{action:"revoke",grantId});
 assert.equal(revoked.status,200);assert.deepEqual(revoked.body,{status:"revoked"});
 records.set(root+"entitlements/"+uid,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+60000}});
 reads.length=0;
 const denied=await post("/v1/privacy/context-preview",{grantId,sourceId,scope:SCOPE});
 assert.equal(denied.status,403);assert.deepEqual(denied.body,{error:"permission-denied"});
 assert.ok(!reads.includes(session)&&!reads.includes(foreign));
 assert.equal(records.get(root+"contextConsentQuotas/"+uid).issuedCount,1);
 assert.equal(records.get(root+"contextPreviewQuotas/"+uid).count,2);
 assert.ok(writes.every(path=>path.startsWith(root)));
});

test("active owner memory preview and receipt status stay scoped and provider off",async()=>{
 const {opts,uid,records,reads,now}=fixture();
 const {SCOPE,CONSENT_VERSION}=require("../privacy/contextConsent.cjs");
 const root="_reflectAiPrivate/reflect-8fdc8/",sourceId="session-fixture",grantId="grant-fixture-0001",requestId="request-fixture-0001",sourceTurnId="user-"+requestId;
 const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sourceId;
 records.set(root+"entitlements/"+uid,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+60000}});
 records.set(session,{ownerUid:uid,chatHistory:[{id:sourceTurnId,role:"user",content:"Synthetic question"},{id:"assistant-"+requestId,role:"assistant",content:"Synthetic answer"}]});
 const dispatch=createAccountRuntimeCandidate(opts);
 let i=0;const post=(path,body)=>request(dispatch,path,{method:"POST",body,token:"memory-fixture-app-check-token-"+(++i)});
 assert.equal((await post("/v1/privacy/context-consent",{action:"grant",grantId,sourceId,scope:SCOPE,consentVersion:CONSENT_VERSION})).status,200);
 const memory=await post("/v1/ai/session-memory-preview",{grantId,sourceId,scope:SCOPE,requestId:"request-fixture-0002",message:"Next question"});
 assert.equal(memory.status,200);assert.match(memory.body.approvalDigest,/^[a-f0-9]{64}$/);
 assert.equal(memory.body.providerDispatchAllowed,false);assert.deepEqual(memory.body.turns.map(t=>t.sourceTurnId),[sourceTurnId,"assistant-"+requestId]);
 const receipt=await post("/v1/ai/attempt-status",{sessionId:sourceId,sourceTurnId});
 assert.equal(receipt.status,200);assert.equal(receipt.body.status,"reply_exists");assert.equal(receipt.body.canRetry,false);
 assert.doesNotMatch(JSON.stringify(receipt.body),/Synthetic question|Synthetic answer|owner-fixture/);
 assert.equal((await post("/v1/ai/session-memory-reply",{})).status,503);
 records.set(root+"accountRevocations/"+uid,{});
 reads.length=0;
 assert.equal((await post("/v1/ai/session-memory-preview",{grantId,sourceId,scope:SCOPE,requestId:"request-fixture-0002",message:"Next question"})).status,403);
 assert.ok(!reads.includes(session));
});
test("active owner signed goal acceptance is idempotent through dispatcher",async()=>{
 const {opts,uid,records,now}=fixture();
 const {createProvenanceKeyring}=require("../ai/recommendationProvenanceKeyring.cjs");
 const root="_reflectAiPrivate/reflect-8fdc8/",owner="artifacts/reflect-8fdc8/users/"+uid,sessionId="s1",requestId="request-fixture-0001",sourceTurnId="user-"+requestId,assistantTurnId="assistant-"+requestId;
 const source={id:sourceTurnId,role:"user",content:"Synthetic source"};
 const answer={id:assistantTurnId,role:"assistant",sourceTurnId,content:"Synthetic reply",interaction:{version:"reflect.interaction.v1",stage:"synthesize",clarifyingQuestion:"",unknowns:[],insights:[],recommendationCandidates:[{title:"First step",rationale:"Synthetic reason",sourceRefs:["current-message"]}]}};
 const privateSession=root+"attemptOwners/"+uid+"/sessions/"+sessionId;
 records.set(root+"entitlements/"+uid,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+60000}});
 records.set(root+"runtimeFlags/goalAcceptance",{enabled:true});
 records.set(owner+"/sessions/"+sessionId,{chatHistory:[source,answer]});
 records.set(privateSession+"/turns/"+sourceTurnId,{uid,sessionId,sourceTurnId,assistantTurnId,requestId,status:"persisted_reply",provenance:createProvenanceKeyring(opts.provenance).sign({projectId,uid,sessionId,sourceTurnId,assistantTurnId,sourceText:source.content,assistantText:answer.content,interaction:answer.interaction})});
 const dispatch=createAccountRuntimeCandidate(opts);
 const body={sessionId,sourceTurnId,assistantTurnId,candidateIndex:0,confirmed:true,goalTitle:"Owner goal",goalPurpose:"",goalStep:"Owner step",goalCriteria:"Owner criteria"};
 const post=i=>request(dispatch,"/v1/ai/goal-acceptance",{method:"POST",body,token:"goal-fixture-app-check-token-"+i});
 const first=await post(1);assert.equal(first.status,200);assert.equal(first.body.alreadyAccepted,false);
 const repeat=await post(2);assert.equal(repeat.status,200);assert.deepEqual(repeat.body,{...first.body,alreadyAccepted:true});
 assert.equal([...records.keys()].filter(p=>p.startsWith(owner+"/goals/")).length,1);
 assert.equal([...records.keys()].filter(p=>p.startsWith(privateSession+"/acceptances/")).length,1);
});
test("active owner session deletion independent of paid entitlement queues cleanup",async()=>{
 const {opts,uid,records}=fixture();
 const {DELETION_FLAG,JOB_ROOT,jobId}=require("../privacy/provenanceRetention.cjs");
 const sourceId="session-fixture",owner="artifacts/reflect-8fdc8/users/"+uid;
 const session=owner+"/sessions/"+sourceId,sourceFence=owner+"/memoryControl/sourceCleanup";
 const revision=owner+"/sessionDirectoryControl/revision";
 const foreign="artifacts/reflect-8fdc8/users/foreign-fixture/sessions/"+sourceId;
 const derived=owner+"/memoryEvents/e1",job=JOB_ROOT+"/"+jobId(uid,sourceId);
 records.set(DELETION_FLAG,{enabled:true});records.set(session,{title:"synthetic"});records.set(foreign,{title:"foreign"});
 records.set(derived,{sourceId,synthetic:true});
 const dispatch=createAccountRuntimeCandidate(opts);
 let i=0;
 const post=()=>request(dispatch,"/v1/privacy/session-deletion",{method:"POST",body:{confirmed:true,sessionId:sourceId},token:"isolation-fixture-app-check-token-"+(++i)});
 const invalid={schemaVersion:1,ownerId:"foreign-fixture",state:"source-cleanup-unverified"};
 records.set(sourceFence,invalid);
 const denied=await post();assert.equal(denied.status,503);
 assert.equal(records.has(session),true);assert.equal(records.has(job),false);
 assert.deepEqual(records.get(sourceFence),invalid);
 records.delete(sourceFence);
 records.set(revision,{version:"malformed"});
 assert.equal((await post()).status,503);
 assert.equal(records.has(session),true);assert.equal(records.has(job),false);
 records.set(revision,{version:7});
 const res=await post();
 assert.equal(res.status,200);assert.deepEqual(res.body,{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
 assert.equal(records.has(session),false);assert.equal(records.has(foreign),true);
 assert.deepEqual(records.get(sourceFence),{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
 assert.deepEqual(records.get(derived),{sourceId,synthetic:true});
 const pending={schemaVersion:1,uid,sessionId:sourceId,status:"pending",memoryCleanupRequired:true};
 assert.deepEqual(records.get(job),pending);
 assert.deepEqual(records.get(revision),{version:8});
 assert.deepEqual((await post()).body,{status:"revoked",retentionStatus:"pending",derivedDataStatus:"fenced-unverified",providerSettlement:"unverified"});
 assert.deepEqual(records.get(revision),{version:8});
 assert.deepEqual(records.get(job),pending);
 // Never relabel an old completed job as having verified derived cleanup.
 records.set(job,{...pending,status:"complete"});
 assert.equal((await post()).status,503);
 assert.equal(records.get(job).status,"complete");
 assert.deepEqual(records.get(sourceFence),{schemaVersion:1,ownerId:uid,state:"source-cleanup-unverified"});
});

test("A3.5 both real handler factories reject malformed signing configuration before IO",()=>{
 const {opts,reads,writes}=fixture();
 const {createHostedHandler}=require("../ai/hostedHandler.cjs");
 const {createMemoryReplyHandler}=require("../ai/memoryReply.cjs");
 const shared={...opts,accountFenceEnabled:true,readSecret:()=>assert.fail("secret"),transport:()=>assert.fail("transport"),provenance:{activeKeyId:"absent",keys:[]}};
 assert.throws(()=>createHostedHandler({...shared,interactionEnabled:true,attemptRecoveryEnabled:true}),{code:"unsafe-environment"});
 assert.throws(()=>createMemoryReplyHandler({...shared,consentStore:{check:async()=>true}}),{code:"unsafe-environment"});
 assert.throws(()=>createAccountRuntimeCandidate({...opts,provenance:shared.provenance}),{code:"unsafe-environment"});
 assert.deepEqual(reads,[]);assert.deepEqual(writes,[]);
});
test("A3.5 hosted reply persists receipt signed by same keyring as acceptance",async()=>{
 const {opts,uid,records}=fixture();
 const {createHostedHandler,CONSENT_VERSION}=require("../ai/hostedHandler.cjs");
 const {createProvenanceKeyring}=require("../ai/recommendationProvenanceKeyring.cjs");
 const root="_reflectAiPrivate/reflect-8fdc8/",sessionId="session-fixture",requestId="request-fixture-0001",sourceTurnId="user-"+requestId,message="Synthetic question";
 const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId;
 records.set(session,{ownerUid:uid,chatHistory:[{id:sourceTurnId,role:"user",content:message}]});
 records.set(root+"runtimeFlags/ai",{enabled:true});
 const interaction={version:"reflect.interaction.v1",answer:"Synthetic answer",intent:"understand",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],sourceRefs:["current-message"],unknowns:[],safetyFlags:[]};
 let calls=0;
 const handle=createHostedHandler({...opts,accountFenceEnabled:true,interactionEnabled:true,attemptRecoveryEnabled:true,readSecret:()=>"xai-"+"A".repeat(40),transport:async()=>{calls++;return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(interaction)}]}],usage:{input_tokens:210,output_tokens:28}}),{status:200,headers:{"content-type":"application/json"}});}});
 const result=await handle({auth:{uid},app:{appId,alreadyConsumed:false},data:{requestId,message,sessionId,sourceTurnId,consent:{granted:true,version:CONSENT_VERSION,scope:"one-message"}}});
 const receipt=records.get(root+"attemptOwners/"+uid+"/sessions/"+sessionId+"/turns/"+sourceTurnId);
 const reply=records.get(session).chatHistory[1];
 assert.equal(calls,1);assert.equal(result.persistedByServer,true);
 assert.equal(receipt.provenance.keyId,"fixture");
 assert.equal(createProvenanceKeyring(opts.provenance).verify({projectId,uid,sessionId,sourceTurnId,assistantTurnId:reply.id,sourceText:message,assistantText:reply.content,interaction:reply.interaction},receipt.provenance),true);
 assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0);
 assert.equal(result.provenance,undefined);
});

test("A3.5 memory handler signs actual approved-context reply and acceptance verifies it",async()=>{
 const {opts,uid,records,now}=fixture();
 const {createMemoryReplyHandler}=require("../ai/memoryReply.cjs");
 const {CONSENT_VERSION:MESSAGE_VERSION}=require("../ai/policy.cjs");
 const {SCOPE,CONSENT_VERSION}=require("../privacy/contextConsent.cjs");
 const {createProvenanceKeyring}=require("../ai/recommendationProvenanceKeyring.cjs");
 const root="_reflectAiPrivate/reflect-8fdc8/",owner="artifacts/reflect-8fdc8/users/"+uid,sessionId="session-fixture",requestId="request-fixture-0002",sourceTurnId="user-"+requestId,grantId="grant-fixture-0001",message="Планирую запустить MVP за десять дней.";
 const session=owner+"/sessions/"+sessionId;
 const history=[{id:"user-previous",role:"user",content:"Synthetic previous question"},{id:"assistant-previous",role:"assistant",content:"Synthetic previous answer"}];
 records.set(session,{ownerUid:uid,chatHistory:history});
 records.set(owner+"/aiSettings/preferences",{schemaVersion:1,responseDepth:"balanced",responseTone:"analytical",interactionMode:"coach",askClarifyingQuestions:true,recommendationsEnabled:true,recommendationFrequency:"rare",autoSaveRecommendations:false});
 records.set(root+"runtimeFlags/ai",{enabled:true});
 records.set(root+"runtimeFlags/goalAcceptance",{enabled:true});
 records.set(root+"entitlements/"+uid,{enabled:true,role:"staging_tester",model:"grok-4.3",expiresAt:{toMillis:()=>now+60000}});
 const dispatch=createAccountRuntimeCandidate(opts);
 let sequence=0;
 const post=(path,body)=>request(dispatch,path,{method:"POST",body,token:"signed-memory-fixture-token-"+(++sequence)});
 assert.equal((await post("/v1/privacy/context-consent",{action:"grant",grantId,sourceId:sessionId,scope:SCOPE,consentVersion:CONSENT_VERSION})).status,200);
 const preview=await post("/v1/ai/session-memory-preview",{grantId,sourceId:sessionId,scope:SCOPE,requestId,message});
 assert.equal(preview.status,200);
 records.set(session,{ownerUid:uid,chatHistory:[...history,{id:sourceTurnId,role:"user",content:message}]});
 const interaction={version:"reflect.interaction.v1",answer:"Вы можете проверить первый шаг.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[{title:"Проверить первый шаг",rationale:"Есть срок запуска",sourceRefs:["current-message"]}],goalCandidates:[],sourceRefs:["current-message"],unknowns:[],safetyFlags:[]};
 let calls=0;
 const handle=createMemoryReplyHandler({...opts,accountFenceEnabled:true,consentStore:{check:async()=>assert.fail("untrusted injected consent")},readSecret:()=>"xai-"+"A".repeat(40),transport:async(_url,options)=>{calls++;assert.match(options.body,/Synthetic previous question/);return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(interaction)}]}],usage:{input_tokens:210,output_tokens:28}}),{status:200,headers:{"content-type":"application/json"}});}});
 const result=await handle({auth:{uid},app:{appId,alreadyConsumed:false},data:{requestId,message,sessionId,sourceTurnId,grantId,approvedDigest:preview.body.approvalDigest,externalHistoryApproved:true,consent:{granted:true,version:MESSAGE_VERSION,scope:"one-message"}}});
 const receipt=records.get(root+"attemptOwners/"+uid+"/sessions/"+sessionId+"/turns/"+sourceTurnId);
 const reply=records.get(session).chatHistory.at(-1);
 assert.equal(calls,1);assert.equal(result.historyUsed,true);assert.equal(result.excerptCount,2);assert.equal(result.provenance,undefined);
 assert.equal(receipt.provenance.keyId,"fixture");
 assert.equal(createProvenanceKeyring(opts.provenance).verify({projectId,uid,sessionId,sourceTurnId,assistantTurnId:reply.id,sourceText:message,assistantText:reply.content,interaction:reply.interaction},receipt.provenance),true);
 assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0);
 const body={sessionId,sourceTurnId,assistantTurnId:reply.id,candidateIndex:0,confirmed:true,goalTitle:"Owner goal",goalPurpose:"",goalStep:"Owner step",goalCriteria:"Owner criteria"};
 const first=await post("/v1/ai/goal-acceptance",body);
 assert.equal(first.status,200);assert.equal(first.body.alreadyAccepted,false);
 const repeat=await post("/v1/ai/goal-acceptance",body);
 assert.equal(repeat.status,200);assert.deepEqual(repeat.body,{...first.body,alreadyAccepted:true});
 assert.equal([...records.keys()].filter(p=>p.startsWith(owner+"/goals/")).length,1);
});

test("A3.7 HTTP reply and status suppress output after final observed revocation",async()=>{
 const {createRequestListener}=require("./index.cjs");
 const {createProviderOwnerCheck}=require("../ai/hostedHandler.cjs");
 for(const path of ["/v1/ai/reply","/v1/ai/reply-recovery","/v1/ai/session-memory-reply","/v1/ai/attempt-status"]){
  const {opts,uid,records}=fixture();
  let calls=0;
  const handler=async()=>{calls++;records.set("_reflectAiPrivate/reflect-8fdc8/accountRevocations/"+uid,{});return {text:"PRIVATE_FIXTURE"};};
  const dispatch=createRequestListener({ready:()=>true,allowProvider:()=>true,authorizeAccount:async()=>true,verifyAuth:async()=>({uid}),verifyAppCheck:async()=>({appId,alreadyConsumed:false}),checkRuntime:async()=>true,checkProvider:async()=>"ready",handleReply:handler,handleRecoveryReply:handler,contextReplyEnabled:true,handleContextReply:handler,attemptRecoveryEnabled:true,handleAttemptStatus:handler,requireDeliveryActive:createProviderOwnerCheck({...opts,accountFenceEnabled:true})});
  const res=await request(dispatch,path,{method:"POST"});
  assert.equal(calls,1);assert.equal(res.status,403);assert.deepEqual(res.body,{error:"permission-denied"});
 }
});
test("A3.7 final delivery check fails closed on storage error and permits active owner",async()=>{
 const {createRequestListener}=require("./index.cjs");
 const {createProviderOwnerCheck}=require("../ai/hostedHandler.cjs");
 const {opts,uid}=fixture();
 for(const broken of [false,true]){
  const db=broken?{...opts.db,runTransaction:async()=>{throw Error("PRIVATE_STORAGE");}}:opts.db;
  const dispatch=createRequestListener({ready:()=>true,allowProvider:()=>true,authorizeAccount:async()=>true,verifyAuth:async()=>({uid}),verifyAppCheck:async()=>({appId,alreadyConsumed:false}),checkRuntime:async()=>true,checkProvider:async()=>"ready",handleReply:async()=>({text:"Synthetic reply"}),requireDeliveryActive:createProviderOwnerCheck({...opts,db,accountFenceEnabled:true})});
  const res=await request(dispatch,"/v1/ai/reply",{method:"POST"});
  assert.equal(res.status,broken?503:200);
  assert.deepEqual(res.body,broken?{error:"unavailable"}:{text:"Synthetic reply"});
 }
});

test("protected local exact-scope rejection is not a potentially billed provider call",async()=>{
 const {opts,uid,records,now}=fixture();
 const {createHostedHandler,CONSENT_VERSION}=require("../ai/hostedHandler.cjs");
 const root="_reflectAiPrivate/reflect-8fdc8/",sessionId="session-fixture",requestId="request-fixture-0001",sourceTurnId="user-"+requestId,message="Different synthetic question";
 const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId;
 records.set(session,{ownerUid:uid,chatHistory:[{id:sourceTurnId,role:"user",content:message}]});
 records.set(root+"runtimeFlags/ai",{enabled:true});
 const handle=createHostedHandler({...opts,accountFenceEnabled:true,interactionEnabled:true,attemptRecoveryEnabled:true,
  syntheticScope:{uid,expiresAtMs:now+60000,bodySha256:["f".repeat(64)]},
  readSecret:()=>assert.fail("secret must not be read"),transport:()=>assert.fail("transport must not be called")});
 await assert.rejects(()=>handle({auth:{uid},app:{appId,alreadyConsumed:false},data:{requestId,message,sessionId,sourceTurnId,consent:{granted:true,version:CONSENT_VERSION,scope:"one-message"}}}),{code:"permission-denied"});
 const receipt=records.get(root+"attemptOwners/"+uid+"/sessions/"+sessionId+"/turns/"+sourceTurnId);
 assert.equal(receipt.status,"failed_before_provider");
 assert.equal(receipt.billedPossible,false);
 assert.equal(receipt.errorCode,"permission-denied");
 assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0);
 assert.equal(records.get(session).chatHistory.length,1);
});
test("owner on-demand hosted scope accepts distinct consented messages without a pilot digest; retains guards",async t=>{
 const {opts,uid,records}=fixture();
 let now=Date.now();
 t.mock.method(Date,"now",()=>now);
 const {verifySyntheticAiLaunch,createSyntheticAiHostedListener}=require("./index.cjs");
 const {createAccountRuntimeHostedCandidate}=require("./accountRuntimeCandidate.cjs");
 const {CONSENT_VERSION}=require("../ai/policy.cjs");
 const {SYNTHETIC_AI_FLAGS}=require("../../scripts/staging-release-guard.cjs");
 const fs=require("node:fs"),path=require("node:path"),crypto=require("node:crypto");
 const hash=data=>crypto.createHash("sha256").update(data).digest("hex");
 const repo=path.resolve(__dirname,"../.."),source="a".repeat(40);
 const rules="tests/staging/firestore.prototype-isolation.candidate.rules";
 const manifest={profile:"synthetic-ai-qa-v1",deployable:false,sourceHead:source,
  publicConfigKind:"owner-public-config",publicConfigSha256:"b".repeat(64),distSha256:"c".repeat(64),distFiles:5,
  toolchain:{node:"v22.23.5",npm:"10.9.9"},flags:SYNTHETIC_AI_FLAGS,rulesPath:rules,rulesConfigPath:"firebase.prototype-rules.json"};
 for(const [field,file] of Object.entries({rulesSha256:rules,rulesConfigSha256:"firebase.prototype-rules.json",
  hostingConfigSha256:"firebase.staging.json",railwayEntrySha256:"server/railway/index.cjs",
  railwayCandidateSha256:"server/railway/accountRuntimeCandidate.cjs",lockSha256:"package-lock.json",
  serverPackageSha256:"server/package.json",serverLockSha256:"server/package-lock.json"}))
  manifest[field]=hash(fs.readFileSync(path.join(repo,file)));
 const raw=JSON.stringify(manifest),manifestSha256=hash(raw);
 const scope=JSON.stringify({sourceHead:source,manifestSha256,uid,mode:"owner-on-demand-v1"});
 const key="REFLECT_SYNTHETIC_AI_XAI_KEY",old=process.env[key],fakeKey="xai-"+"X".repeat(40);
 process.env[key]=fakeKey;
 try{
 const approval=verifySyntheticAiLaunch({RAILWAY_GIT_COMMIT_SHA:source,
  REFLECT_SYNTHETIC_AI_RELEASE_APPROVED_SHA:source,REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST:raw,
  REFLECT_SYNTHETIC_AI_RELEASE_MANIFEST_SHA256:manifestSha256,REFLECT_SYNTHETIC_AI_LAUNCH_SCOPE:scope,
  REFLECT_SYNTHETIC_AI_APPROVED_SCOPE_SHA256:hash(scope),[key]:fakeKey,
  REFLECT_AI_APPROVED_PROJECT:projectId,REFLECT_AI_APP_CHECK_APP_ID:appId,REFLECT_AI_ALLOWED_ORIGIN:origin},"v22.23.5");
 const {clock,...hosted}=opts;
 const root="_reflectAiPrivate/reflect-8fdc8/",foreign="foreign-fixture";
 const entitlement={enabled:true,role:"staging_tester",model:"grok-4.3",accessMode:"owner-on-demand-v1",expiresAt:{toMillis:()=>Date.now()-60000}};
 records.set(root+"entitlements/"+uid,entitlement);
 records.set(root+"entitlements/"+foreign,entitlement);
 let principal=uid;
 hosted.auth={...opts.auth,verifyIdToken:async()=>({uid:principal}),getUser:async id=>({uid:id,disabled:false,emailVerified:true,email:"fixture@example.invalid"})};
 hosted.appCheck={...opts.appCheck,verifyToken:async()=>({appId,alreadyConsumed:false,token:{exp:Math.floor(Date.now()/1000)+60}})};
 let calls=0,lateProbe=false,lateAllow=false,lateFetches=0;
 const messages=["First synthetic question","Second distinct synthetic question","Corrected synthetic question"];
 const interaction={version:"reflect.interaction.v1",answer:"Synthetic answer",intent:"understand",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],sourceRefs:["current-message"],unknowns:[],safetyFlags:[]};
 t.mock.method(globalThis,"fetch",async(url,request)=>{
  assert.equal(url,"https://api.x.ai/v1/responses");
  if(lateProbe){
   lateFetches++;
   if(!lateAllow)return new Response(null,{status:503});
   return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(interaction)}]}],usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}),{status:200,headers:{"content-type":"application/json"}});
  }
  const body=JSON.parse(request.body);
  assert.equal(body.store,false);assert.equal(body.input.length,calls===2?3:2);
  if(calls===2){assert.match(body.input[1].content,/First synthetic question/);assert.doesNotMatch(body.input[1].content,/Second distinct synthetic question/);}
  assert.equal(body.input.at(-1).content,messages[calls++]);
  return new Response(JSON.stringify({model:"grok-4.3",status:"completed",output:[{type:"message",role:"assistant",content:[{type:"output_text",text:JSON.stringify(interaction)}]}],usage:{input_tokens:120,output_tokens:28,cost_in_usd_ticks:195000}}),{status:200,headers:{"content-type":"application/json"}});
 });
 const make=()=>createSyntheticAiHostedListener(createAccountRuntimeHostedCandidate(hosted,approval));
 let dispatch=make(),seq=0;
 const post=(url,body)=>request(dispatch,url,{method:"POST",body,token:"on-demand-fixture-token-"+(++seq)});
 assert.equal((await post("/v1/ai/diagnostics",{})).body.status,"runtime-disabled");
 records.set(root+"runtimeFlags/ai",{enabled:true});
 assert.equal((await post("/v1/ai/diagnostics",{})).body.status,"ready");
 principal=foreign;
 assert.equal((await post("/v1/ai/diagnostics",{})).status,403);
 principal=uid;
 for(const [i,message] of messages.slice(0,2).entries()){
  const requestId="request-fixture-000"+(i+1),sourceTurnId="user-"+requestId,sessionId="fixture-session-"+i;
  const session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId;
  records.set(session,{ownerUid:uid,chatHistory:[{id:sourceTurnId,role:"user",content:message}]});
  const result=await post("/v1/ai/reply-recovery",{requestId,message,sessionId,sourceTurnId,consent:{granted:true,version:CONSENT_VERSION,scope:"one-message"}});
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.actualUsdTicks,195000);
  assert.equal(records.get(session).chatHistory.length,2);
  assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0);
  dispatch=make();
 }
 const sessionId="fixture-session-0",session="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sessionId;
 const requestId="request-fixture-0003",sourceTurnId="user-"+requestId,message=messages[2];
 records.set(session,{...records.get(session),chatHistory:[...records.get(session).chatHistory,
  {id:sourceTurnId,role:"user",content:message,contextMode:"current-session"}]});
 const ordinary={requestId,message,sessionId,sourceTurnId,currentSessionContext:true,contextLevel:"optimal",
  consent:{granted:true,version:CONSENT_VERSION,scope:"one-message"}};
 const prefs="artifacts/reflect-8fdc8/users/"+uid+"/aiSettings/preferences";
 records.set(prefs,{schemaVersion:1,contextLevel:"optimal",sessionContextEnabled:false});
 assert.equal((await post("/v1/ai/session-memory-reply",ordinary)).status,403);
 assert.equal(calls,2);
 records.set(prefs,{schemaVersion:1,contextLevel:"optimal",sessionContextEnabled:true});
 // Respect the existing two-per-minute quota without consuming the new
 // committed turn's immutable receipt in a deliberately rejected attempt.
 now+=61_000;
 const continued=await post("/v1/ai/session-memory-reply",ordinary);
 assert.equal(continued.status,200,JSON.stringify(continued.body));
 assert.equal(continued.body.historyUsed,true);assert.equal(continued.body.excerptCount,2);
 assert.equal(continued.body.actualUsdTicks,195000);
 assert.equal(records.get(session).chatHistory.length,4);
 assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0);
 assert.equal(calls,3);
 // Regression: the old hosted transport performed a second async
 // runtime flag read after the source check. The final read must instead
 // share the source transaction before fetch can be invoked.
 const {requestLedgerPath}=require("../ai/hostedBudget.cjs");
 const originalDoc=hosted.db.doc;
 let flagReads=0,lateAction=null;
 t.mock.method(hosted.db,"doc",p=>{
  const ref=originalDoc(p);
  if(p===root+"runtimeFlags/ai"){
   const get=ref.get;
   ref.get=async()=>{
    const snapshot=await get.call(ref);
    if(lateAction&&++flagReads===2)lateAction();
    return snapshot;
   };
  }
  return ref;
 });
 const originalTransaction=hosted.db.runTransaction;
 t.mock.method(hosted.db,"runTransaction",fn=>originalTransaction(tx=>fn({...tx,
  async get(ref){
   // Ignore budget reservation's flag read, which precedes secret loading.
   if(ref.path===root+"runtimeFlags/ai"&&lateAction&&flagReads===1){
    flagReads++;lateAction();
   }
   return tx.get(ref);
  }
 })));
 lateProbe=true;
 for(const kind of ["single-source-revoke","memory-source-revoke","consented-source-revoke","runtime-disable","consented-active"]){
  now+=61_000;flagReads=0;lateFetches=0;
  const rid="request-fixture-late-"+kind,sid="session-late-"+kind,turn="user-"+rid;
  const saved="artifacts/reflect-8fdc8/users/"+uid+"/sessions/"+sid;
  const guard=root+"attemptOwners/"+uid+"/sessions/"+sid;
  const current=kind==="memory-source-revoke",external=kind.startsWith("consented-");
  lateAllow=kind==="consented-active";
  const text="Synthetic late-bound question",previous=records.get(session).chatHistory.slice(0,2);
  let context={};
  if(external){
   const {SCOPE,CONSENT_VERSION:CONTEXT_VERSION}=require("../privacy/contextConsent.cjs");
   const grantId="grant-fixture-late-"+kind;
   records.set(saved,{ownerUid:uid,chatHistory:previous});
   assert.equal((await post("/v1/privacy/context-consent",{action:"grant",grantId,sourceId:sid,scope:SCOPE,consentVersion:CONTEXT_VERSION})).status,200);
   const preview=await post("/v1/ai/session-memory-preview",{grantId,sourceId:sid,scope:SCOPE,requestId:rid,message:text});
   assert.equal(preview.status,200);
   context={grantId,approvedDigest:preview.body.approvalDigest,externalHistoryApproved:true};
  }
  records.set(saved,{ownerUid:uid,chatHistory:[...(current||external?previous:[]),
   {id:turn,role:"user",content:text,...(current?{contextMode:"current-session"}:{})}]});
  lateAction=lateAllow?null:()=>{
   if(kind==="runtime-disable")records.set(root+"runtimeFlags/ai",{enabled:false});
   else{records.set(guard,{provenanceRevoked:true});records.delete(saved);}
  };
  const envelope={requestId:rid,message:text,sessionId:sid,sourceTurnId:turn,
   consent:{granted:true,version:CONSENT_VERSION,scope:"one-message"},
   ...(current?{currentSessionContext:true,contextLevel:"optimal"}:context)};
  const result=await post(current||external?"/v1/ai/session-memory-reply":"/v1/ai/reply-recovery",envelope);
  lateAction=null;
  const receipt=records.get(guard+"/turns/"+turn);
  const ledger=records.get(requestLedgerPath(uid,rid));
  if(lateAllow){
   assert.equal(lateFetches,1,kind);
   assert.equal(result.status,200,JSON.stringify(result.body));
   assert.equal(result.body.historyUsed,true);
   assert.equal(receipt?.status,"persisted_reply",kind);
   assert.equal(ledger?.settlementState,"actual-settled",kind);
   assert.equal(ledger?.actualUsdTicks,195000,kind);
   assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0,kind);
   continue;
  }
  assert.equal(flagReads,2,kind);
  assert.equal(lateFetches,0,kind+" must never invoke remote fetch");
  assert.equal(result.status,kind==="runtime-disable"?503:403,kind);
  assert.equal(receipt?.status,"failed_before_provider",kind);
  assert.equal(receipt?.noDispatchConfirmed,true,kind);
  assert.equal(ledger?.settlementState,"not-dispatched",kind);
  assert.equal(ledger?.actualUsdTicks,0,kind);
  assert.equal(records.get(root+"providerAdmissions/"+uid).active.length,0,kind);
  records.set(root+"runtimeFlags/ai",{enabled:true});
 }
 lateProbe=false;
 records.set(root+"entitlements/"+uid,{...entitlement,enabled:false});
 assert.equal((await post("/v1/ai/diagnostics",{})).status,403);
 records.set(root+"entitlements/"+uid,entitlement);
 records.set(root+"accountRevocations/"+uid,{});
 assert.equal((await post("/v1/ai/diagnostics",{})).status,403);
 assert.equal(calls,3);
 }finally{if(old===undefined)delete process.env[key];else process.env[key]=old;}
});
