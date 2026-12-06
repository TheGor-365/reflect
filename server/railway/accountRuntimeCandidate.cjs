"use strict";
// A2 isolated candidate. Never invoked by createRuntime or an env switch.
// The caller supplies trusted SDK clients, not arbitrary route handlers.
const {createAccountRuntimeTrust}=require("./accountRuntimeTrust.cjs");
const {createRequestListener,createRuntimeDispatcher}=require("./index.cjs");
const {createHostedHandler,createProviderOwnerCheck}=require("../ai/hostedHandler.cjs");
const {createAiTurnRecovery,validateStatusBody}=require("../ai/aiTurnRecovery.cjs");
const {createContextConsentStore}=require("../privacy/contextConsent.cjs");
const {createConsentHttpListener}=require("../privacy/contextConsentHttp.cjs");
const {createPreviewQuota}=require("../privacy/contextPreviewQuota.cjs");
const {createSessionContextPreview}=require("../privacy/sessionContextPreview.cjs");
const {createPreviewHttpListener}=require("../privacy/contextPreviewHttp.cjs");
const {createSessionMemoryAdapter}=require("../ai/sessionMemory.cjs");
const {createSessionMemoryPreviewHttpListener}=require("../ai/sessionMemoryPreviewHttp.cjs");
const {createMemoryReplyHandler}=require("../ai/memoryReply.cjs");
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
 const aiOptions={...shared,appId,provenance,readSecret:denyProvider,transport:denyProvider};
 const consentStore=createContextConsentStore(shared);
 const quota=createPreviewQuota(shared);
 const memory=createSessionMemoryAdapter({...shared,consentStore});
 const bounded=createSessionContextPreview({...shared,consentStore});
 const recovery=createAiTurnRecovery({...shared,provenance});
 // The fenced candidate must never construct an unfenced legacy handler.
 // Keep legacy blocked and the recovery handler owner-fenced; egress stays OFF.
 const handleReply=denyProvider;
 const handleRecoveryReply=createHostedHandler({...aiOptions,interactionEnabled:true,attemptRecoveryEnabled:true});
 const handleContextReply=createMemoryReplyHandler({...aiOptions,consentStore});
 const consentRoute=createConsentHttpListener({...aiTrust,execute:(command,principal)=>consentStore.execute(command,principal),list:principal=>consentStore.list(principal)});
 const previewRoute=createPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>bounded.preview(args)});
 const memoryPreviewRoute=createSessionMemoryPreviewHttpListener({...aiTrust,rateLimit:uid=>quota.consume(uid),preview:args=>memory.preview(args)});
 const goalRoute=createGoalAcceptanceComposition({...shared,...aiTrust,locallyEnabled:true,provenance});
 const deletionRoute=createSessionDeletionComposition({...shared,locallyEnabled:true,isolateDerivedMemory:true,deleteField,verifyAuth,verifyAppCheck,authorizeAccount:trust.authorizePrivacyAccount});
 const aiRoute=createRequestListener({...aiTrust,requireDeliveryActive:createProviderOwnerCheck(shared),ready:()=>true,allowProvider:()=>false,checkRuntime:async()=>false,checkProvider:async()=>"provider-disabled",handleReply,handleRecoveryReply,handleContextReply,contextReplyEnabled:true,attemptRecoveryEnabled:true,handleAttemptStatus:(data,uid)=>recovery.status({...validateStatusBody(data),uid})});
 return createRuntimeDispatcher({aiRoute,consentRoute,previewRoute,memoryPreviewRoute,goalRoute,deletionRoute});
}
module.exports={createAccountRuntimeCandidate};
