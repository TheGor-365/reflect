"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
const {createSessionMemoryAdapter}=require("./sessionMemory.cjs");
const {buildRequest,parseInteraction,VERSION}=require("./interactionContract.cjs");
const uid="synthetic-eric",sourceId="session-1",requestId="request-123456789012",message="Анализ цели";
const root="artifacts/reflect-8fdc8/users/"+uid,source=root+"/sessions/"+sourceId,goalPath=root+"/goals/g1",prefs=root+"/aiSettings/preferences";
const command={role:"user",id:"user-"+requestId,content:message,contextMode:"current-session",goalReview:{version:"reflect.goal-review.v1",goalId:"g1",sourceAssistantMessageId:"a1"}};
const history=[{role:"user",id:"u1",content:"Проверить оплату"},{role:"assistant",id:"a1",content:"Осталось 105 минут"},command];
const session={chatHistory:history,recommendationDecisions:{r:{status:"accepted",goalId:"g1",assistantMessageId:"a1"}}};
const goal={text:"Получить оплату",successCriteria:"Оплата получена",sourceType:"user-accepted-ai-recommendation",sessionId:sourceId,sourceRecommendationKey:"r",sourceAssistantMessageId:"a1",status:"active",subItems:[{text:"Напомнить",completed:true}]};
const request={principal:{uid,projectId:"reflect-ai-staging",appCheckVerified:true},sourceId,requestId,message,currentSessionContext:true,contextLevel:"optimal"};
function harness(){
 const docs=new Map([[source,session],[goalPath,goal],[prefs,{schemaVersion:1,contextLevel:"optimal",sessionContextEnabled:true}]]);
 const reads=[];
 const snapshot=path=>({exists:docs.has(path),data:()=>docs.get(path)});
 const tx={get:async path=>{reads.push(path);return snapshot(path);}};
 const db={projectId:"reflect-ai-staging",doc:path=>path,runTransaction:async fn=>fn(tx)};
 const adapter=createSessionMemoryAdapter({db,projectId:"reflect-ai-staging",consentStore:{check:async()=>false},accountFenceEnabled:true,allowCurrentSession:true});
 return {docs,reads,snapshot,tx,adapter};
}
test("Goal Instructor fresh linked state bound through pre-egress, commit and delivery",async()=>{
 const {docs,snapshot,tx,adapter}=harness();
 const approved=await adapter.authorize(request);
 assert.equal(approved.goalInstructor.version,"reflect.goal-instructor.v1");
 assert.deepEqual(approved.goalInstructor.snapshot.steps,[{text:"Напомнить",checked:true}]);
 const bound={...request,approvedDigest:approved.approvalDigest};
 assert.equal(await adapter.authorizeCommit(tx,bound,snapshot(source)),true);
 const saved={id:"assistant-"+requestId,role:"assistant",sourceTurnId:command.id,content:"Проверить поступление",contextCoverage:approved.coverage,goalInstructorVersion:"reflect.goal-instructor.v1"};
 docs.set(source,{...session,chatHistory:[...history,saved]});
 assert.equal(await adapter.authorizeDelivery(bound,saved.content),true);
 docs.set(source,{...session,chatHistory:[...history,{...saved,goalInstructorVersion:undefined}]});
 await assert.rejects(()=>adapter.authorizeDelivery(bound,saved.content),{code:"permission-denied"});
 docs.set(source,session);
 for(const changed of [{...goal,subItems:[{text:"Напомнить",completed:false}]},{...goal,archivedAt:1},{...goal,sessionId:"foreign"}]){
  docs.set(goalPath,changed);
  await assert.rejects(()=>adapter.authorize(bound),{code:"permission-denied"});
  await assert.rejects(()=>adapter.authorizeCommit(tx,bound,snapshot(source)),{code:"permission-denied"});
 }
 docs.delete(goalPath);await assert.rejects(()=>adapter.authorize(request),{code:"permission-denied"});
 docs.set(goalPath,goal);
 docs.set(source,{...session,recommendationDecisions:{r:{...session.recommendationDecisions.r,goalRemovedAt:1}}});
 await assert.rejects(()=>adapter.authorize(request),{code:"permission-denied"});
});
test("ordinary opt-out denies before goal read; bare prompt never selects instructor",async()=>{
 const {docs,reads,adapter}=harness();
 docs.set(prefs,{schemaVersion:1,contextLevel:"optimal",sessionContextEnabled:false});
 await assert.rejects(()=>adapter.authorize(request),{code:"permission-denied"});
 assert.equal(reads.includes(goalPath),false);
 assert.equal(buildRequest(message,{}).classification.goalInstructor,undefined);
});
test("authorized instructor prompt uses fresh checked step, suppresses generic goal/recommendation",async()=>{
 const {adapter}=harness();
 const authorizedContext=await adapter.authorize(request);
 const built=buildRequest(message,{}, {sourceId,requestId,authorizedContext});
 assert.equal(built.classification.goalInstructor,true);
 assert.match(built.body.input[0].content,/checked=true/);
 assert.match(built.body.input[0].content,/не являются текущим остатком времени/);
 assert.equal(built.body.text.format.schema.properties.recommendationCandidates.maxItems,0);
 assert.equal(built.body.text.format.schema.properties.goalCandidates.maxItems,0);
 const snapshot=JSON.parse(built.body.input.at(-2).content);
 assert.equal(snapshot.kind,"reflect.goal-instructor.snapshot.v1");
 assert.equal(snapshot.steps[0].checked,true);
 assert.equal(Object.hasOwn(snapshot,"goalId"),false);
 const result={version:VERSION,answer:"Шаг отмечен. Проверьте поступление.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:["Поступление не подтверждено"],sourceRefs:[],safetyFlags:[]};
 assert.doesNotThrow(()=>parseInteraction(JSON.stringify(result),built.settings,built.classification));
 assert.throws(()=>parseInteraction(JSON.stringify({...result,recommendationCandidates:[{title:"Новая цель",rationale:"Нет",sourceRefs:["current-message"]}]}),built.settings,built.classification),{code:"invalid-provider-response"});
});

test("instructor digest includes the exact linked snapshot even after context fitting",async()=>{
 const {adapter,docs}=harness();
 const first=await adapter.authorize(request);
 const fit={...request,initialDigest:first.approvalDigest,fitsOrdinaryContext:ctx=>ctx.totalBytes<=35};
 const fitted=await adapter.authorize(fit);
 assert.equal(fitted.goalInstructor.snapshot.steps[0].checked,true);
 assert(fitted.totalBytes<=35);
 const bound={...fit,approvedDigest:fitted.approvalDigest};
 assert.equal((await adapter.authorize(bound)).approvalDigest,fitted.approvalDigest);
 docs.set(goalPath,{...goal,successCriteria:"Иной критерий"});
 await assert.rejects(()=>adapter.authorize(bound),{code:"permission-denied"});
});
test("instructor V2 rejects generated command as owner-stated evidence",async()=>{
 const {adapter}=harness();
 const authorizedContext=await adapter.authorize(request);
 const v2=require("./interactionEvidenceV2.cjs");
 const {evidenceSnapshot}=require("./ownerEvidenceV2.cjs");
 const built=v2.buildRequest(message,{}, {sourceId,requestId,authorizedContext});
 assert.equal(built.classification.goalInstructor,true);
 assert.equal(built.body.text.format.schema.properties.recommendationCandidates.maxItems,0);
 assert.equal(built.body.text.format.schema.properties.goalCandidates.maxItems,0);
 const raw={version:v2.VERSION,answer:"Проверьте фактическое поступление.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:[],sourceRefs:[],safetyFlags:[],evidenceClaims:[],clarificationSlot:"none"};
 const context={message,sourceTurnId:command.id,evidence:evidenceSnapshot(session)};
 assert.doesNotThrow(()=>v2.parseInteraction(JSON.stringify(raw),built.settings,built.classification,context));
 assert.throws(()=>v2.parseInteraction(JSON.stringify({...raw,evidenceClaims:[{quote:message,sourceRef:"current-message"}]}),built.settings,built.classification,context),{code:"invalid-provider-response"});
});
