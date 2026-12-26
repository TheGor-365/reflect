"use strict";
// A2 isolated candidate, composed by the explicit in-process runtime profile.
// The isolated entry stays provider-free. Explicit scoped hosted and emulator entries are separate.
// The caller supplies trusted SDK clients, not arbitrary route handlers.
const {createAccountRuntimeTrust}=require("./accountRuntimeTrust.cjs");
const {createRequestListener,createRuntimeDispatcher,createRailwayReplyHandlers,isSyntheticAiLaunchApproval}=require("./index.cjs");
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
const {createSessionDeletionComposition,createSessionDirectoryComposition}=require("../privacy/provenanceRetentionDeletionHttp.cjs");
function composeAccountRuntime({locallyEnabled=false,projectId,appId,origin,db,auth,appCheck,deleteField,provenance,clock=Date.now}={},fixture=null,accountDeletionRoute=null){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-runtime-candidate");
 if(!locallyEnabled)return null;
 // A3 remains open. Only explicit scoped entries supply provider options.
 const trust=createAccountRuntimeTrust({locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock,
  durableOwnerUid:fixture?.ownerUid});
 const shared={db,projectId,clock,accountFenceEnabled:true};
 const {verifyAuth,verifyAppCheck,authorizeAccount}=trust;
 const fixtureUid=fixture?.syntheticScope?.uid??fixture?.ownerUid;
 const providerAvailable=()=>fixture!==null&&(fixture.syntheticScope?clock()<fixture.syntheticScope.expiresAtMs:typeof fixture.ownerUid==="string");
 const aiTrust={verifyAuth,verifyAppCheck,authorizeAccount:fixture?
  principal=>principal?.uid===fixtureUid?authorizeAccount(principal):false:authorizeAccount};
 const denyProvider=()=>{throw Error("candidate-provider-disabled");};
 const consentStore=createContextConsentStore(shared);
 const quota=createPreviewQuota(shared);
 const memory=createSessionMemoryAdapter({...shared,consentStore});
 const bounded=createSessionContextPreview({...shared,consentStore});
 const recovery=createAiTurnRecovery({...shared,provenance});
 // Both explicit scoped entries reuse the protected factories.
 const providerOptions=fixture?{...shared,appId,provenance,
  readSecret:fixture.readSecret,transport:fixture.transport,requireRuntimeEnabled:fixture.requireRuntimeEnabled===true,syntheticScope:fixture.syntheticScope??null,requireKnownSettlement:true}:null;
 const handlers=providerOptions?createRailwayReplyHandlers({...providerOptions,
  interactionEnabled:true,attemptRecoveryEnabled:true}):
  {handleReply:denyProvider,handleRecoveryReply:denyProvider};
 // Default same-session context belongs only to the durable owner profile.
 const handleContextReply=providerOptions?createMemoryReplyHandler({...providerOptions,consentStore,
  allowCurrentSession:typeof fixture.ownerUid==="string"&&fixture.syntheticScope===undefined}):denyProvider;
 const consentRoute=createConsentHttpListener({...aiTrust,execute:(command,principal)=>consentStore.execute(command,principal),list:principal=>consentStore.list(principal)});
 const previewRoute=createPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>bounded.preview(args)});
 const memoryPreviewRoute=createSessionMemoryPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>memory.preview(args)});
 const goalRoute=createGoalAcceptanceComposition({...shared,...aiTrust,locallyEnabled:true,provenance});
 const deletionRoute=createSessionDeletionComposition({...shared,locallyEnabled:true,isolateDerivedMemory:true,deleteField,verifyAuth,verifyAppCheck,authorizeAccount:trust.authorizePrivacyAccount});
 const directoryRoute=createSessionDirectoryComposition({...shared,locallyEnabled:true,deleteField,verifyAuth,verifyAppCheck,authorizeAccount:trust.authorizePrivacyAccount});
 const aiRoute=createRequestListener({...aiTrust,requireDeliveryActive:createProviderOwnerCheck(shared),ready:()=>true,allowProvider:providerAvailable,checkRuntime:async()=>providerAvailable()&&(await db.doc("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai").get()).data()?.enabled===true,checkProvider:async()=>"provider-disabled",...handlers,handleContextReply,contextReplyEnabled:true,attemptRecoveryEnabled:true,handleAttemptStatus:(data,uid)=>recovery.status({...validateStatusBody(data),uid})});
 return createRuntimeDispatcher({aiRoute,consentRoute,previewRoute,memoryPreviewRoute,goalRoute,deletionRoute,accountDeletionRoute,directoryRoute});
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
    process.env.REFLECT_XAI_KEY!==undefined||Object.hasOwn(process.env,"REFLECT_SYNTHETIC_AI_XAI_KEY")||
    emulatorDb?.projectId!=="demo-reflect-r139"||
    typeof fixtureTransport!=="function"||!syntheticScope||
    Object.hasOwn(options,"db")||options.locallyEnabled!==true)
  throw Error("unsafe-offline-runtime-candidate");
 const db={projectId:options.projectId,doc:p=>emulatorDb.doc(p),
  collection:p=>emulatorDb.collection(p),batch:()=>emulatorDb.batch(),
  runTransaction:(...args)=>emulatorDb.runTransaction(...args)};
 return composeAccountRuntime({...options,db},{readSecret:()=> "xai-"+"X".repeat(40),transport:fixtureTransport,syntheticScope});
}
// Explicit demo-only privacy composition. No hosted entry, worker scheduler,
// Auth mutation, provider credential or synthetic transport activation.
// Keep account intake independent of AI entitlement, preserve identity binding.
function createAccountDeletionDemoRuntime({emulatorDb,emulatorAuth,fixtureAppCheck,identityBindingKey,provenance,clock=Date.now}={}){
 const demo="demo-reflect-r139";
 if(process.env.GCLOUD_PROJECT!==demo||process.env.REFLECT_R139_EMULATOR!=="1"||
    process.env.FIRESTORE_EMULATOR_HOST!=="127.0.0.1:19381"||
    process.env.FIREBASE_AUTH_EMULATOR_HOST!=="127.0.0.1:19399"||
    Object.hasOwn(process.env,"GOOGLE_APPLICATION_CREDENTIALS")||
    Object.hasOwn(process.env,"REFLECT_XAI_KEY")||Object.hasOwn(process.env,"REFLECT_SYNTHETIC_AI_XAI_KEY")||
    emulatorDb?.projectId!==demo||emulatorAuth?.app?.options?.projectId!==demo||
    typeof fixtureAppCheck!=="function"||!Buffer.isBuffer(identityBindingKey)||identityBindingKey.length!==32)
   throw Error("unsafe-account-deletion-demo-runtime");
 const {APP_ID:appId,ORIGIN:origin}=require("../privacy/provenanceRetentionDeletionHttp.cjs");
 const projectId="reflect-ai-staging",app={options:{projectId}};
 const db={projectId,doc:p=>emulatorDb.doc(p),collection:p=>emulatorDb.collection(p),
  batch:()=>emulatorDb.batch(),runTransaction:(...args)=>emulatorDb.runTransaction(...args)};
 const auth={app,verifyIdToken:(token,check)=>emulatorAuth.verifyIdToken(token,check),getUser:uid=>emulatorAuth.getUser(uid)};
 const appCheck={app,verifyToken:fixtureAppCheck};
 const options={locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock,
  deleteField:()=>require("firebase-admin/firestore").FieldValue.delete(),provenance};
 const accountDeletionRoute=require("../privacy/accountDeletionHttp.cjs").createAccountDeletionHttp({
  ...options,allowGuest:true,identityBindingEnabled:true,identityBindingKey
 });
 return composeAccountRuntime(options,null,accountDeletionRoute);
}
// Only the explicit launch verifier can issue an in-process approval.
// No caller-injected secret reader, transport, clock or provider endpoint.
function createAccountRuntimeHostedCandidate(options,approval){
 if(!isSyntheticAiLaunchApproval(approval)||options?.locallyEnabled!==true||
    Object.keys(options).some(k=>!["locallyEnabled","projectId","appId","origin","db","auth","appCheck","deleteField","provenance"].includes(k)))
   throw Error("unsafe-hosted-runtime-candidate");
 const scope=approval.scope;
 const onDemand=scope.mode==="owner-on-demand-v1";
 const withinScope=()=>onDemand||Date.now()<scope.expiresAtMs;
 const enabled=async()=>{
   if(!withinScope())return false;
   return (await options.db.doc("_reflectAiPrivate/reflect-8fdc8/runtimeFlags/ai").get()).data()?.enabled===true;
 };
 const readSecret=async()=>{
   if(!await enabled()||!withinScope())throw Error("provider-disabled");
   return process.env.REFLECT_SYNTHETIC_AI_XAI_KEY;
 };
 const transport=(url,request)=>{
   if(url!==require("../ai/xaiContract.cjs").ENDPOINT||request?.method!=="POST"||request.redirect!=="error"||
      typeof request.body!=="string"||(!onDemand&&!scope.bodySha256.includes(require("node:crypto").createHash("sha256").update(request.body,"utf8").digest("hex")))||
      !withinScope()||request.signal?.aborted!==false)
      throw Error("provider-disabled");
   // Fixed upstream, no redirect/fallback. The final hosted authorization reads the flag
   // and source in one transaction before this synchronous invocation.
   // That observation is not atomic with the remote receipt.
   return fetch(url,request);
 };
 return composeAccountRuntime(options,{readSecret,transport,requireRuntimeEnabled:true,...(onDemand?{ownerUid:scope.uid}:{syntheticScope:scope})});
}
module.exports={createAccountRuntimeCandidate,createAccountRuntimeOfflineCandidate,createAccountRuntimeHostedCandidate,createAccountDeletionDemoRuntime};
