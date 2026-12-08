"use strict";
// A2 isolated candidate, composed by the explicit in-process runtime profile.
// Hosted entry remains provider-free; explicit emulator composition is separate.
// The caller supplies trusted SDK clients, not arbitrary route handlers.
const {createAccountRuntimeTrust}=require("./accountRuntimeTrust.cjs");
const {createRequestListener,createRuntimeDispatcher,createRailwayReplyHandlers}=require("./index.cjs");
const {createMemoryReplyHandler}=require("../ai/memoryReply.cjs");
const {createProviderOwnerCheck}=require("../ai/hostedHandler.cjs");
const {createAiTurnRecovery,validateStatusBody}=require("../ai/aiTurnRecovery.cjs");
const {createContextConsentStore}=require("../privacy/contextConsent.cjs");
const {createConsentHttpListener}=require("../privacy/contextConsentHttp.cjs");
const {createPreviewQuota}=require("../privacy/contextPreviewQuota.cjs");
const {createSessionContextPreview}=require("../privacy/sessionContextPreview.cjs");
const {createPreviewHttpListener}=require("../privacy/contextPreviewHttp.cjs");
const {createSessionMemoryAdapter}=require("../ai/sessionMemory.cjs");
const {createSessionMemoryPreviewHttpListener}=require("../ai/sessionMemoryPreviewHttp.cjs");
const {createGoalAcceptanceComposition}=require("../ai/goalAcceptanceComposition.cjs");
const {createSessionDeletionComposition}=require("../privacy/provenanceRetentionDeletionHttp.cjs");
function composeAccountRuntime({locallyEnabled=false,projectId,appId,origin,db,auth,appCheck,deleteField,provenance,clock=Date.now}={},fixture=null){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-runtime-candidate");
 if(!locallyEnabled)return null;
 // A3 remains open. Only the explicit emulator entry supplies a fixture;
 // the hosted candidate never receives provider options.
 const trust=createAccountRuntimeTrust({locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock});
 const shared={db,projectId,clock,accountFenceEnabled:true};
 const {verifyAuth,verifyAppCheck,authorizeAccount}=trust;
 const fixtureUid=fixture?.syntheticScope?.uid;
 const aiTrust={verifyAuth,verifyAppCheck,authorizeAccount:fixture?
  principal=>principal?.uid===fixtureUid?authorizeAccount(principal):false:authorizeAccount};
 const denyProvider=()=>{throw Error("candidate-provider-disabled");};
 const consentStore=createContextConsentStore(shared);
 const quota=createPreviewQuota(shared);
 const memory=createSessionMemoryAdapter({...shared,consentStore});
 const bounded=createSessionContextPreview({...shared,consentStore});
 const recovery=createAiTurnRecovery({...shared,provenance});
 // Reuse the protected factories only in the offline fixture branch.
 const providerOptions=fixture?{...shared,appId,provenance,
  readSecret:()=> "xai-"+"X".repeat(40),transport:fixture.transport,syntheticScope:fixture.syntheticScope}:null;
 const handlers=providerOptions?createRailwayReplyHandlers({...providerOptions,
  interactionEnabled:true,attemptRecoveryEnabled:true}):
  {handleReply:denyProvider,handleRecoveryReply:denyProvider};
 const handleContextReply=providerOptions?createMemoryReplyHandler({...providerOptions,consentStore}):denyProvider;
 const consentRoute=createConsentHttpListener({...aiTrust,execute:(command,principal)=>consentStore.execute(command,principal),list:principal=>consentStore.list(principal)});
 const previewRoute=createPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>bounded.preview(args)});
 const memoryPreviewRoute=createSessionMemoryPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>memory.preview(args)});
 const goalRoute=createGoalAcceptanceComposition({...shared,...aiTrust,locallyEnabled:true,provenance});
 const deletionRoute=createSessionDeletionComposition({...shared,locallyEnabled:true,isolateDerivedMemory:true,deleteField,verifyAuth,verifyAppCheck,authorizeAccount:trust.authorizePrivacyAccount});
 const aiRoute=createRequestListener({...aiTrust,requireDeliveryActive:createProviderOwnerCheck(shared),ready:()=>true,allowProvider:()=>fixture!==null,checkRuntime:async()=>fixture!==null&&(await db.doc("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai").get()).data()?.enabled===true,checkProvider:async()=>"provider-disabled",...handlers,handleContextReply,contextReplyEnabled:true,attemptRecoveryEnabled:true,handleAttemptStatus:(data,uid)=>recovery.status({...validateStatusBody(data),uid})});
 return createRuntimeDispatcher({aiRoute,consentRoute,previewRoute,memoryPreviewRoute,goalRoute,deletionRoute});
}
function createAccountRuntimeCandidate(options){
 return composeAccountRuntime(options);
}
// Explicit in-process emulator harness only. Not reachable from CLI or
// createRuntime(prototypeOptions). Never reads a real provider credential.
function createAccountRuntimeOfflineCandidate({emulatorDb,fixtureTransport,syntheticScope,...options}={}){
 if(process.env.GCLOUD_PROJECT!=="demo-reflect-r139"||
    process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
    process.env.REFLECT_R139_EMULATOR!=="1"||
    process.env.GOOGLE_APPLICATION_CREDENTIALS!==undefined||
    process.env.REFLECT_XAI_KEY!==undefined||
    emulatorDb?.projectId!=="demo-reflect-r139"||
    typeof fixtureTransport!=="function"||!syntheticScope||
    Object.hasOwn(options,"db")||options.locallyEnabled!==true)
  throw Error("unsafe-offline-runtime-candidate");
 const db={projectId:options.projectId,doc:p=>emulatorDb.doc(p),
  collection:p=>emulatorDb.collection(p),batch:()=>emulatorDb.batch(),
  runTransaction:(...args)=>emulatorDb.runTransaction(...args)};
 return composeAccountRuntime({...options,db},{transport:fixtureTransport,syntheticScope});
}
module.exports={createAccountRuntimeCandidate,createAccountRuntimeOfflineCandidate};
