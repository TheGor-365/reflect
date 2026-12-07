"use strict";
// A2 isolated candidate, composed by the explicit in-process runtime profile.
// No CLI/environment-only activation and no paid handler construction.
// The caller supplies trusted SDK clients, not arbitrary route handlers.
const {createAccountRuntimeTrust}=require("./accountRuntimeTrust.cjs");
const {createRequestListener,createRuntimeDispatcher}=require("./index.cjs");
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
function createAccountRuntimeCandidate({locallyEnabled=false,projectId,appId,origin,db,auth,appCheck,deleteField,provenance,clock=Date.now}={}){
 if(typeof locallyEnabled!=="boolean")throw Error("unsafe-runtime-candidate");
 if(!locallyEnabled)return null;
 // A3 is not closed. This candidate deliberately cannot contact a provider,
 // even when a private runtime flag is enabled. No injected network callback.
 const trust=createAccountRuntimeTrust({locallyEnabled:true,projectId,appId,origin,db,auth,appCheck,clock});
 const shared={db,projectId,clock,accountFenceEnabled:true};
 const {verifyAuth,verifyAppCheck,authorizeAccount}=trust;
 const aiTrust={verifyAuth,verifyAppCheck,authorizeAccount};
 const denyProvider=()=>{throw Error("candidate-provider-disabled");};
 const consentStore=createContextConsentStore(shared);
 const quota=createPreviewQuota(shared);
 const memory=createSessionMemoryAdapter({...shared,consentStore});
 const bounded=createSessionContextPreview({...shared,consentStore});
 const recovery=createAiTurnRecovery({...shared,provenance});
 // No paid handler factory or secret/network callback is constructed. Keep
 // exact routes registered so callers receive the existing provider-disabled
 // response, not a silent fallback or ambiguous missing endpoint.
 const handleReply=denyProvider;
 const handleRecoveryReply=denyProvider;
 const handleContextReply=denyProvider;
 const consentRoute=createConsentHttpListener({...aiTrust,execute:(command,principal)=>consentStore.execute(command,principal),list:principal=>consentStore.list(principal)});
 const previewRoute=createPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>bounded.preview(args)});
 const memoryPreviewRoute=createSessionMemoryPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>memory.preview(args)});
 const goalRoute=createGoalAcceptanceComposition({...shared,...aiTrust,locallyEnabled:true,provenance});
 const deletionRoute=createSessionDeletionComposition({...shared,locallyEnabled:true,isolateDerivedMemory:true,deleteField,verifyAuth,verifyAppCheck,authorizeAccount:trust.authorizePrivacyAccount});
 const aiRoute=createRequestListener({...aiTrust,requireDeliveryActive:createProviderOwnerCheck(shared),ready:()=>true,allowProvider:()=>false,checkRuntime:async()=>false,checkProvider:async()=>"provider-disabled",handleReply,handleRecoveryReply,handleContextReply,contextReplyEnabled:true,attemptRecoveryEnabled:true,handleAttemptStatus:(data,uid)=>recovery.status({...validateStatusBody(data),uid})});
 return createRuntimeDispatcher({aiRoute,consentRoute,previewRoute,memoryPreviewRoute,goalRoute,deletionRoute});
}
module.exports={createAccountRuntimeCandidate};
