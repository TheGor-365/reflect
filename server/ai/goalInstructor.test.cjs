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
const assessment={version:"reflect.goal-assessment.v1",criterionStatus:"unconfirmed",outcome:"Поступление не подтверждено.",nextAction:"Проверьте счёт.",evidenceRefs:[]};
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
 const result={version:VERSION,answer:"Шаг отмечен. Проверьте поступление.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:["Поступление не подтверждено"],sourceRefs:[],safetyFlags:[],goalAssessment:assessment};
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
 const raw={version:v2.VERSION,answer:"Проверьте фактическое поступление.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:[],sourceRefs:[],safetyFlags:[],evidenceClaims:[],clarificationSlot:"none",goalAssessment:assessment};
 const context={message,sourceTurnId:command.id,evidence:evidenceSnapshot(session)};
 assert.doesNotThrow(()=>v2.parseInteraction(JSON.stringify(raw),built.settings,built.classification,context));
 assert.throws(()=>v2.parseInteraction(JSON.stringify({...raw,evidenceClaims:[{quote:message,sourceRef:"current-message"}]}),built.settings,built.classification,context),{code:"invalid-provider-response"});
});

test("instructor request schema and parser share all constrained fields, not session analyst slots",async()=>{
 const {adapter}=harness();
 const authorizedContext=await adapter.authorize(request);
 const v2=require("./interactionEvidenceV2.cjs");
 const {evidenceSnapshot}=require("./ownerEvidenceV2.cjs");
 const base=buildRequest(message,{}, {sourceId,requestId,authorizedContext});
 const built=v2.buildRequest(message,{}, {sourceId,requestId,authorizedContext});
 const props=built.body.text.format.schema.properties;
 assert.match(base.body.input[0].content,/reflect\.interaction\.v1/);
 assert.match(built.body.input[0].content,/reflect\.interaction\.v2/);
 assert.doesNotMatch(built.body.input[0].content,/Правила M5b/);
 assert.deepEqual(props.intent.enum,["plan"]);
 assert.deepEqual(props.stage.enum,["synthesize"]);
 assert.equal(props.clarifyingQuestion.const,"");
 for(const key of ["insights","sourceRefs","recommendationCandidates","goalCandidates","evidenceClaims"])assert.equal(props[key].maxItems,0);
 assert.deepEqual(props.clarificationSlot.enum,["none"]);
 const raw={version:v2.VERSION,answer:"Шаг выполнен. Проверьте поступление; если его нет, уточните время перевода.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:["Поступление не подтверждено"],sourceRefs:[],safetyFlags:[],evidenceClaims:[],clarificationSlot:"none",goalAssessment:assessment};
 const context={message,sourceTurnId:command.id,evidence:evidenceSnapshot(session)};
 assert.doesNotThrow(()=>v2.parseInteraction(JSON.stringify(raw),built.settings,built.classification,context));
 for(const invalid of [{intent:"understand"},{stage:"clarify",clarifyingQuestion:"Когда поступит перевод?",clarificationSlot:"circumstances"},{sourceRefs:["current-message"]},{insights:["Возможно, клиент занят"]},{clarificationSlot:"constraints"},{version:VERSION}]){
   assert.throws(()=>v2.parseInteraction(JSON.stringify({...raw,...invalid}),built.settings,built.classification,context),{code:"invalid-provider-response"});
 }
 const analyst=v2.buildRequest(message,{});
 assert.equal(analyst.classification.goalInstructor,undefined);
 assert.match(analyst.body.input[0].content,/Правила M5b/);
 assert(analyst.body.text.format.schema.properties.clarificationSlot.enum.includes("circumstances"));
});

test("structured instructor assessment requires snapshot-local evidence, never verified completion",async()=>{
 const {adapter,docs}=harness();
 const v2=require("./interactionEvidenceV2.cjs");
 const {evidenceSnapshot}=require("./ownerEvidenceV2.cjs");
 const context={message,sourceTurnId:command.id,evidence:evidenceSnapshot(session)};
 for(const contract of [{VERSION,buildRequest,parseInteraction},v2]){
  const auth=await adapter.authorize(request);
  const built=contract.buildRequest(message,{}, {sourceId,requestId,authorizedContext:auth});
  const schema=built.body.text.format.schema;
  assert.ok(schema.required.includes("goalAssessment"));
  assert.equal(schema.properties.goalAssessment.properties.evidenceRefs.maxItems,0);
  const raw={version:contract.VERSION,answer:"Поступление не подтверждено.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",
   insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:["Поступление"],sourceRefs:[],safetyFlags:[],
   goalAssessment:assessment,...(contract===v2?{evidenceClaims:[],clarificationSlot:"none"}:{})};
  const parse=x=>contract.parseInteraction(JSON.stringify(x),built.settings,built.classification,context);
  assert.deepEqual(parse(raw).goalAssessment,{...assessment,sources:[]});
  for(const invalid of [{...assessment,criterionStatus:"verified"},{...assessment,criterionStatus:"owner-reported-met"},
    {...assessment,evidenceRefs:["observation-1"]},{...assessment,nextAction:""},{...assessment,closeGoal:true}]){
   assert.throws(()=>parse({...raw,goalAssessment:invalid}),{code:"invalid-provider-response"});
  }
  const {goalAssessment,...missing}=raw;
  assert.throws(()=>parse(missing),{code:"invalid-provider-response"});
  assert.equal(contract.buildRequest(message,{}).body.text.format.schema.properties.goalAssessment,undefined);
 }
 docs.set(source,{...session,returnCheckIns:[{id:"visit-1",type:"return-check-in",author:"user",goalId:"g1",text:"Проверил счёт, поступления нет.",nextStep:"Уточнить перевод.",recordedAtClient:new Date("2026-12-11T10:00:00Z")},
  {type:"return-check-in",author:"user",goalId:"other",text:"Получена оплата по другой цели."}]});
 const auth=await adapter.authorize(request);
 const built=buildRequest(message,{}, {sourceId,requestId,authorizedContext:auth});
 assert.deepEqual(built.classification.instructorEvidenceRefs,["observation-1"]);
 const snapshot=JSON.parse(built.body.input.at(-2).content);
 assert.deepEqual(snapshot.evidenceRefs,["observation-1"]);
 assert.equal(snapshot.observations.length,1);
 const raw={version:VERSION,answer:"Вы сообщили, что поступления нет.",intent:"plan",stage:"synthesize",clarifyingQuestion:"",
  insights:[],recommendationCandidates:[],goalCandidates:[],unknowns:[],sourceRefs:[],safetyFlags:[],
  goalAssessment:{...assessment,criterionStatus:"owner-reported-not-met",evidenceRefs:["observation-1"]}};
 const parsed=parseInteraction(JSON.stringify(raw),built.settings,built.classification).goalAssessment;
 assert.equal(parsed.criterionStatus,"owner-reported-not-met");
 assert.deepEqual(parsed.sources,[{ref:"observation-1",recordId:"visit-1",recordedAt:"2026-12-11T10:00:00.000Z"}]);
 assert.equal(JSON.stringify(built.body).includes("visit-1"),false);
 assert.throws(()=>parseInteraction(JSON.stringify({...raw,goalAssessment:{...raw.goalAssessment,sources:parsed.sources}}),built.settings,built.classification),{code:"invalid-provider-response"});
 const changed=docs.get(source);
 docs.set(source,{...changed,returnCheckIns:[...changed.returnCheckIns,{...changed.returnCheckIns[0],goalId:"other"}]});
 const duplicate=await adapter.authorize(request);
 assert.deepEqual(buildRequest(message,{}, {sourceId,requestId,authorizedContext:duplicate}).classification.instructorEvidenceRefs,[]);
 for(const refs of [["observation-2"],["observation-1","observation-1"],["current-message"]]){
  assert.throws(()=>parseInteraction(JSON.stringify({...raw,goalAssessment:{...raw.goalAssessment,evidenceRefs:refs}}),built.settings,built.classification),{code:"invalid-provider-response"});
 }
});
